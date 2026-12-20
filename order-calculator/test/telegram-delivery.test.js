// How an order reaches the kitchen when Telegram has trouble: one safe
// retry, never a retry that could send the order twice, and the managers'
// group as a backup.
const test = require('node:test');
const assert = require('node:assert/strict');
const { mod, fakes, startServer, toolCall, quietConsole } = require('./helpers');

const order = { customerName: 'Ada Test', phoneNumber: '08031234567', items: [{ name: 'Jollof Rice', quantity: 1 }] };

test('Telegram delivery', async (t) => {
  quietConsole(t);
  const srv = await startServer();
  t.after(srv.close);
  t.beforeEach(() => { fakes.reset(); mod.forgetOrdersForTests(); });

  let seq = 0;
  const place = async () => {
    const r = await srv.post('/place-order', toolCall(order, { callId: `tg-${++seq}` }));
    return r.json.results[0].result;
  };
  const status = () => fakes.sheetRows[0].values[6];

  await t.test('tries again when the connection never opened', async () => {
    fakes.telegramScript = ['refused'];
    assert.match(await place(), /^Order placed/);
    assert.equal(fakes.telegramAttempts, 2);
    assert.equal(fakes.telegram[0].chatId, '-100kitchen');
    assert.equal(status(), 'New');
  });

  await t.test('tries again when Telegram has a server error', async () => {
    fakes.telegramScript = [{ ok: false, error_code: 502 }];
    assert.match(await place(), /^Order placed/);
    assert.equal(fakes.telegram[0].chatId, '-100kitchen');
  });

  await t.test('tries again after a rate limit', async () => {
    fakes.telegramScript = [{ ok: false, error_code: 429, parameters: { retry_after: 1 } }];
    assert.match(await place(), /^Order placed/);
    assert.equal(fakes.telegram[0].chatId, '-100kitchen');
  });

  await t.test('never tries the kitchen again after a timeout (it may have arrived)', async () => {
    fakes.telegramScript = ['timeout'];
    assert.match(await place(), /^Order placed/);
    assert.equal(fakes.telegramAttempts, 2); // one to the kitchen, one to the managers
    assert.equal(fakes.telegram[0].chatId, '-100manager');
    assert.match(fakes.telegram[0].text, /check it is not already being cooked/);
    assert.equal(status(), 'SENT TO MANAGERS ONLY - pass to kitchen');
  });

  await t.test('does not retry a refused message, it goes to the managers', async () => {
    fakes.telegramScript = [{ ok: false, error_code: 400, description: 'chat not found' }];
    assert.match(await place(), /^Order placed/);
    assert.equal(fakes.telegramAttempts, 2);
    assert.equal(fakes.telegram[0].chatId, '-100manager');
  });

  await t.test('two failures on the kitchen group still reach the managers', async () => {
    fakes.telegramScript = ['refused', 'refused'];
    assert.match(await place(), /^Order placed/);
    assert.equal(fakes.telegramAttempts, 3);
    assert.equal(fakes.telegram[0].chatId, '-100manager');
  });

  await t.test('gives up without calling Telegram when there is no time left', async () => {
    const sent = await mod.sendTelegram('-100kitchen', 'hi', { deadline: Date.now() + 500 });
    assert.equal(sent, false);
    assert.equal(fakes.telegramAttempts, 0);
  });
});
