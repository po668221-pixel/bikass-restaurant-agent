const test = require('node:test');
const assert = require('node:assert/strict');
const { mod, fakes, startServer, toolCall, quietConsole } = require('./helpers');

// Lagos is UTC+1. Default manager hours are 09:00 to 20:30 Lagos time.
const AT = {
  morning: Date.parse('2026-12-20T09:00:00Z'), // 10:00 Lagos, managers in
  justBeforeClose: Date.parse('2026-12-20T19:29:00Z'), // 20:29 Lagos, managers in
  atClose: Date.parse('2026-12-20T19:30:00Z'), // 20:30 Lagos, managers gone
  night: Date.parse('2026-12-20T21:00:00Z'), // 22:00 Lagos
  early: Date.parse('2026-12-20T05:00:00Z'), // 06:00 Lagos
};

test('spokenTime', () => {
  assert.equal(mod.spokenTime('09:00'), '9 AM');
  assert.equal(mod.spokenTime('20:30'), '8:30 PM');
  assert.equal(mod.spokenTime('12:00'), '12 PM');
  assert.equal(mod.spokenTime('00:05'), '12:05 AM');
});

test('POST /manager-status', async (t) => {
  quietConsole(t);
  const srv = await startServer();
  t.after(srv.close);
  t.beforeEach(() => fakes.reset());
  t.afterEach(() => t.mock.timers.reset());

  let mgrSeq = 0;
  const ask = (callerNumber, callId = `mgr-call-${++mgrSeq}`) => srv.post('/manager-status',
    toolCall({ reason: 'complaint about delivery' }, { callId, callerNumber }));

  for (const when of ['morning', 'justBeforeClose']) {
    await t.test(`managers available (${when}): alerts them and logs the caller`, async () => {
      t.mock.timers.enable({ apis: ['Date'], now: AT[when] });
      const r = await ask('+2348031234567');
      assert.equal(r.status, 200);
      assert.match(r.json.results[0].result, /^MANAGER_AVAILABLE\./);
      assert.equal(fakes.telegram.length, 1);
      assert.equal(fakes.telegram[0].chatId, '-100manager');
      assert.match(fakes.telegram[0].text, /TRANSFER COMING NOW\nCaller: 08031234567\nReason: complaint about delivery/);
      assert.equal(fakes.sheetRows[0].tab, 'Callbacks');
      assert.equal(fakes.sheetRows[0].values[2], '08031234567');
      assert.match(fakes.sheetRows[0].values[5], /^mgr-call-\d+$/);
    });
  }

  await t.test('web call with no caller id still alerts managers', async () => {
    t.mock.timers.enable({ apis: ['Date'], now: AT.morning });
    await ask(undefined);
    assert.match(fakes.telegram[0].text, /Caller: unknown \(web call\)/);
  });

  await t.test('only one heads-up per call every 10 minutes', async () => {
    t.mock.timers.enable({ apis: ['Date'], now: AT.morning });
    for (let i = 0; i < 3; i++) {
      const r = await ask('+2348031234567', 'looping-call');
      assert.match(r.json.results[0].result, /^MANAGER_AVAILABLE\./);
    }
    assert.equal(fakes.telegram.length, 1);
    assert.equal(fakes.sheetRows.length, 1);
    t.mock.timers.setTime(AT.morning + 11 * 60 * 1000);
    await ask('+2348031234567', 'looping-call');
    assert.equal(fakes.telegram.length, 2);
  });

  for (const when of ['atClose', 'night', 'early']) {
    await t.test(`after hours (${when}): no transfer, nothing sent`, async () => {
      t.mock.timers.enable({ apis: ['Date'], now: AT[when] });
      const r = await ask('+2348031234567');
      assert.equal(r.json.results[0].result,
        "AFTER_HOURS. Managers take calls from 9 AM to 8:30 PM Nigeria time. Do not transfer. Take the caller's name and phone number and the reason, then call log_callback.");
      assert.equal(fakes.telegram.length, 0);
      assert.equal(fakes.sheetRows.length, 0);
    });
  }
});

test('POST /log-callback', async (t) => {
  quietConsole(t);
  const srv = await startServer();
  t.after(srv.close);
  t.beforeEach(() => fakes.reset());
  t.afterEach(() => t.mock.timers.reset());

  const log = (args, opts = {}) => srv.post('/log-callback', toolCall(args, { callId: 'cb-call', ...opts }));
  const args = { customerName: 'Bola', phoneNumber: '+234 805 000 1111', reason: 'wrong order' };

  await t.test('saves the callback and alerts the managers', async () => {
    t.mock.timers.enable({ apis: ['Date'], now: AT.morning });
    const r = await log(args);
    assert.equal(r.status, 200);
    assert.equal(r.json.results[0].result, 'Callback saved. Tell the caller a manager will call them back shortly.');
    assert.deepEqual(fakes.sheetRows, [{
      tab: 'Callbacks',
      values: ['2026-12-20 10:00', 'Bola', '08050001111', 'wrong order', 'To call back', 'cb-call'],
    }]);
    assert.equal(fakes.telegram[0].chatId, '-100manager');
    assert.match(fakes.telegram[0].text, /^CALLBACK REQUEST\nName: Bola\nPhone: 08050001111\nReason: wrong order\nTime: 2026-12-20 10:00 \(Nigeria\)$/);
  });

  await t.test('after closing it promises tomorrow morning', async () => {
    t.mock.timers.enable({ apis: ['Date'], now: AT.night });
    const r = await log(args);
    assert.equal(r.json.results[0].result, 'Callback saved. Tell the caller a manager will call them back tomorrow morning after 9 AM.');
  });

  await t.test('before opening it promises this morning', async () => {
    t.mock.timers.enable({ apis: ['Date'], now: AT.early });
    const r = await log(args);
    assert.equal(r.json.results[0].result, 'Callback saved. Tell the caller a manager will call them back this morning after 9 AM.');
  });

  await t.test("fills in 'not given' and falls back to the caller id", async () => {
    t.mock.timers.enable({ apis: ['Date'], now: AT.morning });
    await log({}, { callerNumber: '+2347011112222' });
    assert.deepEqual(fakes.sheetRows[0].values.slice(1, 4), ['not given', '07011112222', 'not given']);
  });

  await t.test('rejects a bad phone number and saves nothing', async () => {
    const r = await log({ ...args, phoneNumber: '12' });
    assert.match(r.json.results[0].result, /^Error: The phone number is not valid/);
    assert.equal(fakes.sheetRows.length, 0);
    assert.equal(fakes.telegram.length, 0);
  });

  await t.test('still saved when only one of sheet or Telegram works', async () => {
    fakes.sheetOk = false;
    const r = await log(args);
    assert.match(r.json.results[0].result, /^Callback saved\./);
  });

  await t.test('tells the caller to ring back when nothing could be saved', async () => {
    fakes.sheetOk = false;
    fakes.telegramOk = false;
    const r = await log(args);
    assert.equal(r.json.results[0].result, 'Error: The callback could not be saved. Apologise and ask the caller to call back during opening hours.');
  });
});
