// Order numbers are the Nigeria time (HHMM) plus a digit, so they stay
// unique through the day even after the server restarts. Also checks that a
// re-sent order is still caught after a restart in the middle of a call.
const test = require('node:test');
const assert = require('node:assert/strict');
const { mod, fakes, startServer, toolCall, quietConsole } = require('./helpers');

const order = (items, extra = {}) => ({ customerName: 'Ada Test', phoneNumber: '08031234567', items, ...extra });
const jollof = [{ name: 'Jollof Rice', quantity: 2 }];
const numberIn = (result) => result.match(/Order number: ([\d ]+)\./)[1].replace(/ /g, '');
// Lagos is UTC+1.
const at = (lagos) => Date.parse(`${lagos}+01:00`);

test('itemsKeyFromText reads the sheet back, even names with commas', () => {
  assert.equal(
    mod.itemsKeyFromText('2 x Jollof Rice, 1 x Okro, Fish and Assorted, 3 x Eba'),
    '1xOkro, Fish and Assorted|2xJollof Rice|3xEba',
  );
  assert.equal(mod.itemsKeyFromText(''), '');
  assert.equal(mod.itemsKeyFromText(undefined), '');
});

test('order numbers', async (t) => {
  quietConsole(t);
  const srv = await startServer();
  t.after(srv.close);
  t.beforeEach(() => { fakes.reset(); mod.forgetOrdersForTests(); });
  t.afterEach(() => t.mock.timers.reset());

  let seq = 0;
  const place = async (items, opts = {}) => {
    const r = await srv.post('/place-order', toolCall(order(items), { callId: `num-${++seq}`, ...opts }));
    return r.json.results[0].result;
  };

  await t.test('are the Nigeria time plus a digit for the 6-second slot', async () => {
    t.mock.timers.enable({ apis: ['Date'], now: at('2026-12-20T14:05:33') });
    const result = await place(jollof);
    assert.match(result, /^Order placed\. Order number: 1 4 0 5 5\./);
    assert.match(fakes.telegram[0].text, /^NEW ORDER #14055 \(pickup\)/);
    assert.equal(fakes.sheetRows[0].values[0], '14055');
  });

  await t.test('keep the leading zero after midnight', async () => {
    t.mock.timers.enable({ apis: ['Date'], now: at('2026-12-20T00:15:02') });
    assert.equal(numberIn(await place(jollof)), '00150');
    assert.equal(fakes.sheetRows[0].values[0], '00150');
  });

  await t.test('never repeat within a busy minute', async () => {
    t.mock.timers.enable({ apis: ['Date'], now: at('2026-12-20T19:30:59') });
    const seen = [];
    for (let i = 0; i < 12; i++) seen.push(numberIn(await place(jollof)));
    assert.deepEqual(seen.slice(0, 10), ['19309', '19300', '19301', '19302', '19303', '19304', '19305', '19306', '19307', '19308']);
    assert.deepEqual(seen.slice(10), ['193010', '193011']);
    assert.equal(new Set(seen).size, 12);
  });

  await t.test('stay unique across a restart later in the same minute', async () => {
    t.mock.timers.enable({ apis: ['Date'], now: at('2026-12-20T12:00:01') });
    const before = numberIn(await place(jollof));
    mod.forgetOrdersForTests(); // the server restarts
    t.mock.timers.setTime(at('2026-12-20T12:00:40'));
    const after = numberIn(await place(jollof));
    assert.equal(before, '12000');
    assert.equal(after, '12006');
  });

  await t.test('are different every minute of the day', () => {
    const seen = new Set();
    for (let m = 0; m < 24 * 60; m++) {
      const hhmm = `${String(Math.floor(m / 60)).padStart(2, '0')}${String(m % 60).padStart(2, '0')}`;
      seen.add(`${hhmm}0`);
    }
    assert.equal(seen.size, 1440);
  });
});

test('duplicate check after a restart in the middle of a call', async (t) => {
  quietConsole(t);
  const srv = await startServer();
  t.after(srv.close);
  t.beforeEach(() => { fakes.reset(); mod.forgetOrdersForTests(); });

  // A call that began before this server started (as after a restart).
  const OLD_CALL = '2020-01-01T00:00:00Z';
  const place = async (args, callId, createdAt) => {
    const r = await srv.post('/place-order', toolCall(args, { callId, createdAt }));
    return r.json.results[0].result;
  };

  await t.test('the same order sent again after a restart is not sent to the kitchen twice', async () => {
    const first = await place(order([...jollof, { name: 'Okro, Fish and Assorted', quantity: 1 }]), 'restart-1', OLD_CALL);
    mod.forgetOrdersForTests(); // the server restarts mid-call
    const again = await place(order([{ name: 'Okro, Fish and Assorted', quantity: 1 }, ...jollof]), 'restart-1', OLD_CALL);
    assert.equal(again, `This order was already placed as order number ${numberIn(first).split('').join(' ')}. Do not place it again. Tell the caller their order number. Only if the caller clearly asks for a second, separate order of the same items, confirm that with them, then call place_order again with repeatOrder set to true.`);
    assert.equal(fakes.telegram.length, 1);
    assert.equal(fakes.sheetReads, 2); // once before the restart, once after
  });

  await t.test('a new order after a restart is still marked as an add-on', async () => {
    const first = await place(order(jollof), 'restart-2', OLD_CALL);
    mod.forgetOrdersForTests();
    await place(order([{ name: 'Can Coke', quantity: 1 }]), 'restart-2', OLD_CALL);
    assert.match(fakes.telegram[1].text, new RegExp(` - ADD-ON to #${numberIn(first)}\\n`));
  });

  await t.test('the sheet is read once per call, not on every order', async () => {
    await place(order(jollof), 'restart-3', OLD_CALL);
    await place(order([{ name: 'Eba', quantity: 1 }]), 'restart-3', OLD_CALL);
    await place(order([{ name: 'Egusi', quantity: 1 }]), 'restart-3', OLD_CALL);
    assert.equal(fakes.sheetReads, 1);
  });

  await t.test('calls that began after the server started never read the sheet', async () => {
    await place(order(jollof), 'fresh-1', new Date().toISOString());
    await place(order(jollof), 'fresh-1', new Date().toISOString());
    assert.equal(fakes.sheetReads, 0);
    assert.equal(fakes.telegram.length, 1);
  });

  await t.test('only orders from the same call count', async () => {
    await place(order(jollof), 'other-call', OLD_CALL);
    mod.forgetOrdersForTests();
    const result = await place(order(jollof), 'restart-4', OLD_CALL);
    assert.match(result, /^Order placed/);
    assert.equal(fakes.telegram.length, 2);
  });

  await t.test('if the sheet cannot be read, the order still goes through', async () => {
    fakes.sheetOk = false;
    const result = await place(order(jollof), 'restart-5', OLD_CALL);
    assert.match(result, /^Order placed/);
    assert.equal(fakes.telegram.length, 1);
  });

  await t.test('with no call start time, it checks the sheet to be safe', async () => {
    const body = toolCall(order(jollof), { callId: 'no-start' });
    delete body.message.call.createdAt;
    await srv.post('/place-order', body);
    assert.equal(fakes.sheetReads, 1);
  });
});
