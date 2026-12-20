const test = require('node:test');
const assert = require('node:assert/strict');
const { mod, startServer, toolCall, quietConsole } = require('./helpers');

const { calculateTotal, numberToWords, totalToNairaWords, PRICES } = mod;

test('numberToWords reads amounts the Nigerian way', () => {
  assert.equal(numberToWords(0), 'zero');
  assert.equal(numberToWords(350), 'three hundred and fifty');
  assert.equal(numberToWords(1000), 'one thousand');
  assert.equal(numberToWords(4800), 'four thousand, eight hundred');
  assert.equal(numberToWords(14450), 'fourteen thousand, four hundred and fifty');
  assert.equal(numberToWords(21015), 'twenty-one thousand, fifteen');
  assert.equal(numberToWords(1000000), 'one million');
  assert.equal(numberToWords(1250300), 'one million, two hundred and fifty thousand, three hundred');
  assert.equal(totalToNairaWords(2500), 'two thousand, five hundred naira');
});

test('calculateTotal multiplies price by quantity and adds lines', () => {
  const r = calculateTotal([
    { name: 'Jollof Rice', quantity: 2 },
    { name: 'Big Chicken', quantity: 1 },
    { name: 'Can Coke', quantity: 3 },
  ]);
  assert.equal(r.total, 2 * 2000 + 4800 + 3 * 1200);
  assert.deepEqual(r.unknown, []);
  assert.deepEqual(r.lineItems[0], { name: 'Jollof Rice', quantity: 2, price: 2000, subtotal: 4000 });
});

test('calculateTotal accepts quantity as a string and lists unknown items', () => {
  const r = calculateTotal([
    { name: 'Moimoi', quantity: '3' },
    { name: 'Shawarma', quantity: 1 },
  ]);
  assert.equal(r.total, 4800);
  assert.deepEqual(r.unknown, ['Shawarma']);
});

test('item names must match the menu exactly', () => {
  assert.equal(PRICES['jollof rice'], undefined);
  const r = calculateTotal([{ name: 'jollof rice', quantity: 1 }]);
  assert.deepEqual(r.unknown, ['jollof rice']);
});

test('POST /calculate-total', async (t) => {
  quietConsole(t);
  const srv = await startServer();
  t.after(srv.close);

  await t.test('returns the total, the spoken total and the lines', async () => {
    const r = await srv.post('/calculate-total', toolCall({
      items: [{ name: 'Fried Rice', quantity: 2 }, { name: 'Nestle Water', quantity: 1 }],
    }, { id: 'tc1' }));
    assert.equal(r.status, 200);
    assert.equal(r.json.results[0].toolCallId, 'tc1');
    const out = JSON.parse(r.json.results[0].result);
    assert.equal(out.total, 3950);
    assert.equal(out.totalWords, 'three thousand, nine hundred and fifty naira');
    assert.equal(out.lineItems.length, 2);
  });

  await t.test('accepts arguments nested under function, as a JSON string', async () => {
    const r = await srv.post('/calculate-total', toolCall(
      { items: [{ name: 'Yam', quantity: 3 }] },
      { nested: true, asString: true },
    ));
    assert.equal(JSON.parse(r.json.results[0].result).total, 2400);
  });

  await t.test('rejects an item that is not on the menu', async () => {
    const r = await srv.post('/calculate-total', toolCall({ items: [{ name: 'Pounded Yam', quantity: 1 }] }));
    assert.equal(r.status, 200);
    assert.match(r.json.results[0].result, /^Error: these items are not on the menu: Pounded Yam/);
  });

  await t.test('reports arguments that are not valid JSON', async () => {
    const body = { message: { toolCallList: [{ id: 'x', arguments: '{not json' }] } };
    const r = await srv.post('/calculate-total', body);
    assert.match(r.json.results[0].result, /^Error: could not parse tool arguments/);
  });

  await t.test('reports a call with no items array', async () => {
    const r = await srv.post('/calculate-total', toolCall({ foo: 1 }));
    assert.equal(r.json.results[0].result, 'Error: no items array received in tool call.');
  });

  await t.test('answers every tool call in one request', async () => {
    const body = {
      message: {
        toolCallList: [
          { id: 'a', arguments: { items: [{ name: 'Eba', quantity: 1 }] } },
          { id: 'b', arguments: { items: [{ name: 'Egusi', quantity: 2 }] } },
        ],
      },
    };
    const r = await srv.post('/calculate-total', body);
    assert.deepEqual(r.json.results.map((x) => x.toolCallId), ['a', 'b']);
    assert.equal(JSON.parse(r.json.results[1].result).total, 2400);
  });

  await t.test('rejects an empty order', async () => {
    const r = await srv.post('/calculate-total', toolCall({ items: [] }));
    assert.equal(r.json.results[0].result, 'Error: no items received. Confirm the order with the caller and try again.');
  });

  for (const quantity of [0, -2, 1.5, 51, 'two', '', null, undefined]) {
    await t.test(`rejects quantity ${JSON.stringify(quantity) ?? 'missing'} and gives no total`, async () => {
      const r = await srv.post('/calculate-total', toolCall({
        items: [{ name: 'Eba', quantity: 1 }, { name: 'Jollof Rice', quantity }],
      }));
      assert.equal(r.status, 200);
      assert.equal(r.json.results[0].result,
        'Error: the quantity for Jollof Rice is not clear. Confirm it with the caller before giving a total.');
    });
  }

  await t.test('accepts whole-number quantities sent as text', async () => {
    const r = await srv.post('/calculate-total', toolCall({ items: [{ name: 'Eba', quantity: '50' }] }));
    assert.equal(JSON.parse(r.json.results[0].result).total, 35000);
  });

  for (const item of [null, 'Eba', {}, { name: '  ', quantity: 1 }, { name: 5, quantity: 1 }]) {
    await t.test(`rejects item ${JSON.stringify(item)} instead of crashing`, async () => {
      const r = await srv.post('/calculate-total', toolCall({ items: [item] }));
      assert.equal(r.status, 200);
      assert.equal(r.json.results[0].result,
        'Error: an item is missing its name. Confirm the order with the caller and try again.');
    });
  }

  await t.test('needs the tool secret when one is set', async () => {
    process.env.VAPI_TOOL_SECRET = 's3cret';
    t.after(() => { delete process.env.VAPI_TOOL_SECRET; });
    const body = toolCall({ items: [{ name: 'Eba', quantity: 1 }] });
    assert.equal((await srv.post('/calculate-total', body)).status, 401);
    assert.equal((await srv.post('/calculate-total', body, { Authorization: 'Bearer wrong' })).status, 401);
    const ok = await srv.post('/calculate-total', body, { Authorization: 'Bearer s3cret' });
    assert.equal(ok.status, 200);
    assert.equal(JSON.parse(ok.json.results[0].result).total, 700);
  });
});
