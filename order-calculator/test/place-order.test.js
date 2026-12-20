const test = require('node:test');
const assert = require('node:assert/strict');
const { mod, fakes, startServer, toolCall, quietConsole } = require('./helpers');

// 10:00 AM in Lagos (UTC+1).
const MORNING = Date.parse('2026-12-20T09:00:00Z');

const goodOrder = {
  customerName: 'Ada Test',
  phoneNumber: '0803 123 4567',
  items: [{ name: 'Jollof Rice', quantity: 2 }, { name: 'Big Chicken', quantity: 1 }],
};

let callSeq = 0;
const newCallId = () => `call-${++callSeq}`;

test('normalisePhone', () => {
  const { normalisePhone } = mod;
  assert.equal(normalisePhone('0803 123 4567'), '08031234567');
  assert.equal(normalisePhone('+234 803 123 4567'), '08031234567');
  assert.equal(normalisePhone('803-123-4567'), '08031234567');
  assert.equal(normalisePhone('+966 55 123 4567'), '966551234567');
  assert.equal(normalisePhone('12345'), null);
  assert.equal(normalisePhone(''), null);
  assert.equal(normalisePhone(undefined), null);
});

test('tool secret', async (t) => {
  quietConsole(t);
  const srv = await startServer();
  t.after(srv.close);
  process.env.VAPI_TOOL_SECRET = 's3cret';
  t.after(() => { delete process.env.VAPI_TOOL_SECRET; });
  t.beforeEach(() => fakes.reset());

  for (const path of ['/calculate-total', '/place-order', '/manager-status', '/log-callback']) {
    await t.test(`${path} answers 401 without the secret and sends nothing`, async () => {
      const r = await srv.post(path, toolCall(goodOrder, { callId: newCallId() }));
      assert.equal(r.status, 401);
      assert.deepEqual(r.json, { error: 'unauthorized' });
      assert.equal(fakes.telegram.length, 0);
      assert.equal(fakes.sheetRows.length, 0);
    });

    await t.test(`${path} answers 401 with the wrong secret`, async () => {
      const r = await srv.post(path, toolCall(goodOrder, { callId: newCallId() }), { Authorization: 'Bearer wrong' });
      assert.equal(r.status, 401);
    });
  }

  await t.test('/place-order works with the right secret', async () => {
    const r = await srv.post('/place-order', toolCall(goodOrder, { callId: newCallId() }), { Authorization: 'Bearer s3cret' });
    assert.equal(r.status, 200);
    assert.match(r.json.results[0].result, /^Order placed\./);
  });
});

test('POST /place-order', async (t) => {
  quietConsole(t);
  t.mock.timers.enable({ apis: ['Date'], now: MORNING });
  const srv = await startServer();
  t.after(srv.close);
  t.beforeEach(() => { fakes.reset(); mod.forgetOrdersForTests(); });

  const place = (args, opts = {}) => srv.post('/place-order', toolCall(args, { callId: newCallId(), ...opts }));
  const resultOf = (r) => r.json.results[0].result;

  await t.test('sends the order to the kitchen and the sheet', async () => {
    const callId = newCallId();
    const r = await place(goodOrder, { callId });
    assert.equal(r.status, 200);
    const result = resultOf(r);
    assert.match(result, /^Order placed\. Order number: 1 0 0 0 0\. Total: eight thousand, eight hundred naira\./);

    const orderNo = '10000';

    assert.equal(fakes.telegram.length, 1);
    const msg = fakes.telegram[0];
    assert.equal(msg.chatId, '-100kitchen');
    assert.match(msg.text, new RegExp(`^NEW ORDER #${orderNo} \\(pickup\\)\\n`));
    assert.match(msg.text, /Name: Ada Test/);
    assert.match(msg.text, /Phone: 08031234567/);
    assert.match(msg.text, /2 x Jollof Rice  ₦4,000/);
    assert.match(msg.text, /1 x Big Chicken  ₦4,800/);
    assert.match(msg.text, /TOTAL: ₦8,800/);
    assert.match(msg.text, /Time: 2026-12-20 10:00 \(Nigeria\)/);

    assert.deepEqual(fakes.sheetRows, [{
      tab: 'Orders',
      values: [orderNo, '2026-12-20 10:00', 'Ada Test', '08031234567',
        '2 x Jollof Rice, 1 x Big Chicken', 8800, 'New', '', callId],
    }]);
  });

  await t.test("uses the caller's number when no phone number is given", async () => {
    const r = await place({ ...goodOrder, phoneNumber: '' }, { callerNumber: '+2348099998888' });
    assert.match(resultOf(r), /^Order placed/);
    assert.equal(fakes.sheetRows[0].values[3], '08099998888');
  });

  await t.test('accepts arguments nested under function, as a JSON string', async () => {
    const r = await place(goodOrder, { nested: true, asString: true });
    assert.match(resultOf(r), /^Order placed/);
  });

  await t.test('rejects an order with no items', async () => {
    const r = await place({ ...goodOrder, items: [] });
    assert.equal(r.status, 200);
    assert.match(resultOf(r), /^Error: No items received/);
    assert.equal(fakes.telegram.length, 0);
    assert.equal(fakes.sheetRows.length, 0);
  });

  await t.test('rejects an order with no name', async () => {
    const r = await place({ ...goodOrder, customerName: '  ' });
    assert.match(resultOf(r), /^Error: Missing the caller's name/);
    assert.equal(fakes.telegram.length, 0);
  });

  await t.test('rejects a phone number that is too short when the caller id is missing', async () => {
    const r = await place({ ...goodOrder, phoneNumber: '0803' });
    assert.match(resultOf(r), /^Error: The phone number is not valid/);
    assert.equal(fakes.telegram.length, 0);
  });

  for (const quantity of [0, -1, 1.5, 51, 'two']) {
    await t.test(`rejects quantity ${JSON.stringify(quantity)}`, async () => {
      const r = await place({ ...goodOrder, items: [{ name: 'Jollof Rice', quantity }] });
      assert.match(resultOf(r), /^Error: The quantity for Jollof Rice is not clear/);
      assert.equal(fakes.telegram.length, 0);
    });
  }

  await t.test('rejects items that are not on the menu', async () => {
    const r = await place({ ...goodOrder, items: [{ name: 'Suya', quantity: 1 }] });
    assert.match(resultOf(r), /^Error: These items are not on the menu: Suya/);
    assert.equal(fakes.telegram.length, 0);
  });

  await t.test('does not send the same order twice in one call', async () => {
    const callId = newCallId();
    const first = resultOf(await place(goodOrder, { callId }));
    const orderNo = first.match(/Order number: ([\d ]+)\./)[1];
    // Same items in a different order still count as the same order.
    const again = { ...goodOrder, items: [...goodOrder.items].reverse() };
    const second = resultOf(await place(again, { callId }));
    assert.equal(second, `This order was already placed as order number ${orderNo}. Do not place it again. Tell the caller their order number. Only if the caller clearly asks for a second, separate order of the same items, confirm that with them, then call place_order again with repeatOrder set to true.`);
    assert.equal(fakes.telegram.length, 1);
    assert.equal(fakes.sheetRows.length, 1);
  });

  await t.test('marks a second, different order in the same call as an add-on', async () => {
    const callId = newCallId();
    const first = resultOf(await place(goodOrder, { callId }));
    const firstNo = first.match(/Order number: ([\d ]+)\./)[1].replace(/ /g, '');
    await place({ ...goodOrder, items: [{ name: 'Can Coke', quantity: 1 }], notes: 'no ice' }, { callId });
    assert.equal(fakes.telegram.length, 2);
    assert.match(fakes.telegram[1].text, new RegExp(` - ADD-ON to #${firstNo}\\n`));
    assert.equal(fakes.sheetRows[1].values[7], `no ice | ADD-ON to order #${firstNo}`);
  });

  await t.test('web and test calls are never treated as duplicates', async () => {
    await srv.post('/place-order', { message: { toolCallList: [{ id: 'w1', arguments: goodOrder }] } });
    await srv.post('/place-order', { message: { toolCallList: [{ id: 'w2', arguments: goodOrder }] } });
    assert.equal(fakes.telegram.length, 2);
    assert.equal(fakes.sheetRows[1].values[7], '');
  });

  await t.test('if the kitchen group fails, the managers get the order to pass on', async () => {
    fakes.telegramFailChats.add('-100kitchen');
    const r = await place(goodOrder);
    assert.match(resultOf(r), /^Order placed/);
    assert.equal(fakes.telegram.length, 1);
    assert.equal(fakes.telegram[0].chatId, '-100manager');
    assert.match(fakes.telegram[0].text, /^KITCHEN DID NOT GET THIS ORDER\./);
    assert.match(fakes.telegram[0].text, /NEW ORDER #\d+ \(pickup\)/);
    assert.equal(fakes.sheetRows[0].values[6], 'SENT TO MANAGERS ONLY - pass to kitchen');
  });

  await t.test('if no Telegram group gets it, the caller is not told it is placed', async () => {
    fakes.telegramOk = false;
    const r = await place(goodOrder);
    assert.match(resultOf(r), /^Error: The order could not be sent to the kitchen right now/);
    assert.doesNotMatch(resultOf(r), /Order number/);
    assert.equal(fakes.sheetRows[0].values[6], 'NOT SENT - call the customer back');
  });

  await t.test('an order that failed can be placed again once Telegram works', async () => {
    const callId = newCallId();
    fakes.telegramOk = false;
    await place(goodOrder, { callId });
    fakes.telegramOk = true;
    const r = await place(goodOrder, { callId });
    assert.match(resultOf(r), /^Order placed/);
    assert.equal(fakes.telegram.length, 1);
  });

  await t.test('a repeat of the same items needs repeatOrder before it is placed', async () => {
    const callId = newCallId();
    await place(goodOrder, { callId });
    const blocked = resultOf(await place(goodOrder, { callId }));
    assert.match(blocked, /call place_order again with repeatOrder set to true\.$/);
    assert.equal(fakes.telegram.length, 1);
    const second = resultOf(await place({ ...goodOrder, repeatOrder: true }, { callId }));
    assert.match(second, /^Order placed/);
    assert.equal(fakes.telegram.length, 2);
    assert.match(fakes.telegram[1].text, / - ADD-ON to #/);
    // repeatOrder must be exactly true, not "yes"
    const third = resultOf(await place({ ...goodOrder, repeatOrder: 'yes' }, { callId }));
    assert.match(third, /^This order was already placed/);
    assert.equal(fakes.telegram.length, 2);
  });

  await t.test('the same tool call sent twice gets the same answer and one kitchen message', async () => {
    const body = toolCall(goodOrder, { id: 'replayed', callId: newCallId() });
    const first = await srv.post('/place-order', body);
    const second = await srv.post('/place-order', body);
    assert.equal(second.json.results[0].result, first.json.results[0].result);
    assert.equal(fakes.telegram.length, 1);
    assert.equal(fakes.sheetRows.length, 1);
  });

  await t.test('still counts as placed when only the sheet fails', async () => {
    fakes.sheetOk = false;
    const r = await place(goodOrder);
    assert.match(resultOf(r), /^Order placed/);
    assert.equal(fakes.telegram.length, 1);
  });

  await t.test('gives no order number when both Telegram and the sheet fail', async () => {
    fakes.telegramOk = false;
    fakes.sheetOk = false;
    const r = await place(goodOrder);
    assert.equal(r.status, 200);
    assert.match(resultOf(r), /^Error: The order could not be sent to the kitchen right now/);
    assert.doesNotMatch(resultOf(r), /Order number/);
  });

  await t.test('a blank item is refused instead of crashing', async () => {
    const r = await place({ ...goodOrder, items: [null] });
    assert.equal(r.status, 200);
    assert.equal(resultOf(r), 'Error: An item is missing its name. Confirm the order with the caller, then call place_order again.');
    assert.equal(fakes.telegram.length, 0);
  });
});
