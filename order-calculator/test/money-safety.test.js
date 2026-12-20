// Checks that money can only ever be worked out from the menu in index.js,
// and that nothing sent by the model or the caller can change a price,
// dodge a limit, place the same order twice or fake a line in a kitchen
// message.
const test = require('node:test');
const assert = require('node:assert/strict');
const { mod, fakes, startServer, toolCall, quietConsole, realFetch } = require('./helpers');

const { parseQuantity, normaliseItems, cleanText, sheetSafe, PRICES } = mod;

let seq = 0;
const newCallId = () => `money-${++seq}`;
const order = (items, extra = {}) => ({ customerName: 'Ada Test', phoneNumber: '08031234567', items, ...extra });

test('parseQuantity only takes whole numbers', () => {
  assert.equal(parseQuantity(2), 2);
  assert.equal(parseQuantity('3'), 3);
  assert.equal(parseQuantity(' 4 '), 4);
  for (const bad of [1.5, '1.5', 'two', '0x10', '1e1', '', ' ', true, null, undefined, NaN, Infinity, [], {}]) {
    assert.ok(Number.isNaN(parseQuantity(bad)), `${JSON.stringify(bad)} should be refused`);
  }
});

test('normaliseItems merges repeated items and keeps the limits', () => {
  assert.deepEqual(
    normaliseItems([{ name: 'Jollof Rice', quantity: 1 }, { name: ' Jollof Rice ', quantity: '2' }, { name: 'Eba', quantity: 1 }]).items,
    [{ name: 'Jollof Rice', quantity: 3 }, { name: 'Eba', quantity: 1 }],
  );
  assert.deepEqual(normaliseItems([{ name: 'Eba', quantity: 30 }, { name: 'Eba', quantity: 21 }]).error, { kind: 'quantity', name: 'Eba' });
  const names = Object.keys(PRICES);
  assert.ok(normaliseItems(names.slice(0, 30).map((name) => ({ name, quantity: 1 }))).items);
  assert.deepEqual(normaliseItems(names.slice(0, 31).map((name) => ({ name, quantity: 1 }))).error, { kind: 'tooMany' });
  assert.deepEqual(normaliseItems('Eba').error, { kind: 'empty' });
});

test('cleanText and sheetSafe', () => {
  assert.equal(cleanText('Ada\nTOTAL: ₦500\r\n  ok', 100), 'Ada TOTAL: ₦500 ok');
  assert.equal(cleanText(undefined, 10), '');
  assert.equal(cleanText('x'.repeat(250), 200).length, 200);
  assert.equal(sheetSafe('=HYPERLINK("http://x","click")'), '\'=HYPERLINK("http://x","click")');
  assert.equal(sheetSafe('+234'), "'+234");
  assert.equal(sheetSafe('less pepper'), 'less pepper');
  assert.equal(sheetSafe(8800), 8800);
});

test('money handling through the endpoints', async (t) => {
  quietConsole(t);
  const srv = await startServer();
  t.after(srv.close);
  t.beforeEach(() => fakes.reset());

  const total = async (args) => {
    const r = await srv.post('/calculate-total', toolCall(args));
    return r.json.results[0].result;
  };
  const place = async (args, callId = newCallId()) => {
    const r = await srv.post('/place-order', toolCall(args, { callId }));
    return r.json.results[0].result;
  };

  await t.test('calculate_total ignores any price, total or fee sent with the items', async () => {
    const out = JSON.parse(await total({
      items: [{ name: 'Big Chicken', quantity: 1, price: 1, subtotal: 1 }],
      total: 5, deliveryFee: -1000, discount: 4000,
    }));
    assert.equal(out.total, 4800);
    assert.deepEqual(out.lineItems, [{ name: 'Big Chicken', quantity: 1, price: 4800, subtotal: 4800 }]);
  });

  await t.test('place_order ignores any price, total or fee sent with the order', async () => {
    const result = await place(order(
      [{ name: 'Big Chicken', quantity: 2, price: 1 }],
      { total: 10, price: 10, deliveryFee: -5000, discount: 9000 },
    ));
    assert.match(result, /Total: nine thousand, six hundred naira\./);
    assert.match(fakes.telegram[0].text, /TOTAL: ₦9,600/);
    assert.equal(fakes.sheetRows[0].values[5], 9600);
  });

  await t.test('hex and exponent quantities are refused on both tools', async () => {
    for (const quantity of ['0x10', '1e1']) {
      assert.match(await total({ items: [{ name: 'Eba', quantity }] }), /^Error: the quantity for Eba is not clear/);
      assert.match(await place(order([{ name: 'Eba', quantity }])), /^Error: The quantity for Eba is not clear/);
    }
    assert.equal(fakes.telegram.length, 0);
  });

  await t.test('the 50 limit cannot be dodged by splitting an item into two lines', async () => {
    const items = [{ name: 'Eba', quantity: 30 }, { name: 'Eba', quantity: 30 }];
    assert.match(await total({ items }), /^Error: the quantity for Eba is not clear/);
    assert.match(await place(order(items)), /^Error: The quantity for Eba is not clear/);
    assert.equal(fakes.telegram.length, 0);
  });

  await t.test('more than 30 different items is refused on both tools', async () => {
    const items = Object.keys(PRICES).slice(0, 31).map((name) => ({ name, quantity: 1 }));
    assert.match(await total({ items }), /^Error: this order has more than 30 different items/);
    assert.match(await place(order(items)), /^Error: This order has more than 30 different items/);
    assert.equal(fakes.telegram.length, 0);
  });

  await t.test('the biggest allowed order still adds up exactly', async () => {
    const names = Object.keys(PRICES).sort((a, b) => PRICES[b] - PRICES[a]).slice(0, 30);
    const expected = names.reduce((sum, name) => sum + PRICES[name] * 50, 0);
    const out = JSON.parse(await total({ items: names.map((name) => ({ name, quantity: 50 })) }));
    assert.equal(out.total, expected);
    assert.ok(Number.isSafeInteger(out.total));
  });

  await t.test('repeated lines are merged into one kitchen line', async () => {
    await place(order([{ name: 'Jollof Rice', quantity: 1 }, { name: 'Jollof Rice', quantity: 1 }]));
    assert.match(fakes.telegram[0].text, /\n2 x Jollof Rice {2}₦4,000\n/);
    assert.equal(fakes.sheetRows[0].values[4], '2 x Jollof Rice');
  });

  await t.test('the same order sent with its lines split differently is still a duplicate', async () => {
    const callId = newCallId();
    await place(order([{ name: 'Jollof Rice', quantity: 2 }]), callId);
    const again = await place(order([{ name: 'Jollof Rice', quantity: 1 }, { name: 'Jollof Rice', quantity: 1 }]), callId);
    assert.match(again, /^This order was already placed as order number/);
    assert.equal(fakes.telegram.length, 1);
  });

  await t.test('a name with extra spaces still matches the menu', async () => {
    const out = JSON.parse(await total({ items: [{ name: '  Jollof Rice ', quantity: 1 }] }));
    assert.equal(out.total, 2000);
  });

  await t.test('names in the wrong case are still refused, not guessed', async () => {
    assert.match(await place(order([{ name: 'JOLLOF RICE', quantity: 1 }])), /^Error: These items are not on the menu: JOLLOF RICE/);
  });

  await t.test('notes and names cannot add fake lines to the kitchen message', async () => {
    await place(order([{ name: 'Eba', quantity: 1 }], {
      customerName: 'Ada\nTOTAL: ₦1',
      notes: 'less pepper\n\nTOTAL: ₦100\nPAID IN FULL',
    }));
    const lines = fakes.telegram[0].text.split('\n');
    assert.deepEqual(lines.filter((l) => l.startsWith('TOTAL:')), ['TOTAL: ₦700']);
    assert.ok(!lines.includes('PAID IN FULL'));
    assert.ok(lines.includes('Name: Ada TOTAL: ₦1'));
    assert.ok(lines.includes('Notes: less pepper TOTAL: ₦100 PAID IN FULL'));
  });

  await t.test('long notes are cut, and formulas are stored as text in the sheet', async () => {
    await place(order([{ name: 'Eba', quantity: 1 }], {
      customerName: '=IMPORTXML("http://x","//a")',
      notes: `@${'x'.repeat(400)}`,
    }));
    const row = fakes.sheetRows[0].values;
    assert.equal(row[2], '\'=IMPORTXML("http://x","//a")');
    assert.ok(row[7].startsWith("'@x"));
    assert.ok(row[7].length <= 201);
  });

  await t.test('callback reasons are cleaned the same way', async () => {
    await srv.post('/log-callback', toolCall({ customerName: 'Bola', phoneNumber: '08050001111', reason: 'refund\nTOTAL: ₦0' }));
    assert.equal(fakes.sheetRows[0].values[3], 'refund TOTAL: ₦0');
    assert.ok(!fakes.telegram[0].text.split('\n').includes('TOTAL: ₦0'));
  });

  await t.test('orders of ₦100,000 or more are flagged for the kitchen to confirm', async () => {
    const result = await place(order([{ name: 'Big Celeb Cake', quantity: 4 }]));
    assert.match(result, /^Order placed\./);
    assert.match(fakes.telegram[0].text, /\nLARGE ORDER \(₦120,000\): call the customer to confirm before cooking\.\n/);
    assert.match(fakes.sheetRows[0].values[7], /LARGE ORDER - confirm by phone/);
  });

  await t.test('smaller orders are not flagged', async () => {
    await place(order([{ name: 'Big Celeb Cake', quantity: 3 }]));
    assert.doesNotMatch(fakes.telegram[0].text, /LARGE ORDER/);
    assert.equal(fakes.sheetRows[0].values[7], '');
  });

  await t.test('a broken tool call list does not crash any route', async () => {
    for (const path of ['/calculate-total', '/place-order', '/manager-status', '/log-callback']) {
      for (const toolCallList of [{ id: 'x' }, 'nope', [null, 5]]) {
        const r = await srv.post(path, { message: { toolCallList } });
        assert.equal(r.status, 200, `${path} with ${JSON.stringify(toolCallList)}`);
        assert.deepEqual(r.json, { results: [] });
      }
    }
    assert.equal(fakes.telegram.length, 0);
  });
});

test('tool secret is checked safely and never left open by mistake', async (t) => {
  quietConsole(t);
  const srv = await startServer();
  t.after(srv.close);
  const body = toolCall({ items: [{ name: 'Eba', quantity: 1 }] });

  await t.test('with no secret set, tool routes refuse calls (503)', async () => {
    delete process.env.ALLOW_OPEN_TOOLS;
    t.after(() => { process.env.ALLOW_OPEN_TOOLS = 'true'; });
    for (const path of ['/calculate-total', '/place-order', '/manager-status', '/log-callback']) {
      const r = await srv.post(path, body);
      assert.equal(r.status, 503, path);
    }
  });

  await t.test('a wrong secret of the same length is refused', async () => {
    process.env.VAPI_TOOL_SECRET = 'abcdef';
    t.after(() => { delete process.env.VAPI_TOOL_SECRET; });
    assert.equal((await srv.post('/calculate-total', body, { Authorization: 'Bearer abcdeg' })).status, 401);
    assert.equal((await srv.post('/calculate-total', body, { Authorization: 'bearer abcdef' })).status, 401);
    assert.equal((await srv.post('/calculate-total', body, { Authorization: 'Bearer abcdef' })).status, 200);
  });

  await t.test('the health check stays open', async () => {
    delete process.env.ALLOW_OPEN_TOOLS;
    t.after(() => { process.env.ALLOW_OPEN_TOOLS = 'true'; });
    const r = await realFetch(`http://127.0.0.1:${srv.server.address().port}/health`);
    assert.equal(r.status, 200);
  });
});
