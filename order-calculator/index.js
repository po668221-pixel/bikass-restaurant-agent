const express = require('express');
const app = express();
// Vapi tool calls are small. A tight limit stops oversized requests early.
app.use(express.json({ limit: '50kb' }));

// Single source of truth for prices. This table is hand-derived from
// restaurant_menu.xlsx / bikass_agent_system_prompt.md at the repo root.
// If the menu ever changes, this file, the xlsx, and the system prompt
// menu text all have to be updated together, or the agent will quote
// items/prices that this calculator doesn't recognize (or vice versa).
const PRICES = {
  "Beans": 1400,
  "Beef Sauce": 3500,
  "Banga Rice": 2500,
  "Basmati Rice": 2500,
  "Jollof Rice": 2000,
  "Yam": 800,
  "Yamarita": 2200,
  "Moimoi": 1600,
  "Dodo": 1000,
  "Catfish Peppersoup": 3000,
  "Porridge": 1500,
  "White Rice": 1900,
  "Unripe Plantain": 900,
  "Pepper Rice": 2500,
  "Egg Sauce": 1400,
  "Fish Sauce": 2700,
  "Assorted Peppersoup": 4200,
  "Fried Rice": 1800,
  "Stew": 1500,
  "Spaghetti": 1500,
  "Rice and Beans": 2200,
  "Coconut Rice": 2200,
  "Jollof Basmatti": 2500,
  "Garden Egg Sauce": 1700,
  "Pepper Rice and Beans": 2500,
  "Goatmeat Peppersoup": 4200,
  "Assorted": 1800,
  "Beef in Stew": 1400,
  "Big Chicken": 4800,
  "Big Croaker Fish": 12000,
  "Biggest Chicken": 5500,
  "Biggest Kpomo": 2000,
  "Boiled Egg": 600,
  "Chicken Feet": 1800,
  "Chicken Wings": 2000,
  "Cow Head": 5000,
  "Cow Leg": 5600,
  "Fish in Stew": 4700,
  "Fresh Fish Croaker": 6000,
  "Fried Beef": 1400,
  "Gizzard": 1500,
  "Goat Meat": 4200,
  "Isesea Fish": 2500,
  "Kpomo": 2000,
  "Kpomo in Stew": 2000,
  "Medium Croaker Fish": 9000,
  "Meluza Fish": 3000,
  "Snail": 3000,
  "Turkey in Stew": 6000,
  "Fried Turkey": 6000,
  "Amstel Malt": 1000,
  "Berry Blast": 2300,
  "Big Coke": 700,
  "Big Exotic": 2600,
  "Big Fanta": 700,
  "Big Hollandia": 2600,
  "Big Ice Tea": 2600,
  "Big Pulpy": 2300,
  "Big Sprite": 700,
  "Big Tigernut": 3500,
  "Big Wide Fire": 2500,
  "Black Bullet": 2700,
  "Blue Bullet": 2200,
  "Can Chivita": 1000,
  "Can Coke": 1200,
  "Can Exotic": 1000,
  "Can Fanta": 1200,
  "Can Fayrouz": 1200,
  "Can Ice Tea": 1000,
  "Can Sprite": 1000,
  "Chivita": 2600,
  "Desperados": 1200,
  "Double Black": 1800,
  "Guinness Malt": 1000,
  "Guinness Stout": 2000,
  "Heineken": 1200,
  "Hero": 1200,
  "Monster": 2000,
  "Nestle Water": 350,
  "Orange Juice": 3500,
  "Origin Bitter": 2500,
  "Pineapple Juice": 3500,
  "Power Horse": 2000,
  "Predator": 800,
  "Pure Heaven": 2500,
  "Action Bitters": 2500,
  "Pizza Roll": 2800,
  "Popcorn": 1600,
  "Fish Roll": 1700,
  "Fish Pie": 1600,
  "Meat Pie": 1600,
  "Hotdog": 1200,
  "Jam Doughnuts": 1100,
  "Plain Doughnut": 1000,
  "Jumbo Roll": 3000,
  "Sardine Bread": 2500,
  "Burger Bread": 1400,
  "Normal Bread": 1700,
  "Bole and Fish": 5000,
  "Cup Cake": 800,
  "Small Pizza": 12000,
  "Afang": 1400,
  "Banga and Catfish": 3200,
  "Banga Soup": 1200,
  "Black Soup": 1200,
  "Edekanikong": 1200,
  "Eforiro": 1200,
  "Egusi": 1200,
  "Ogbono Soup": 1200,
  "Oha Soup": 1200,
  "Okro and Assorted": 3200,
  "Okro and Fish": 3200,
  "Okro Soup": 1200,
  "Okro, Fish and Assorted": 4200,
  "Pondo": 700,
  "Starch": 700,
  "Eba": 700,
  "Wheat": 700,
  "Semo": 700,
  "Big Barbeque": 7000,
  "Big Celeb Cake": 30000,
  "Big Pizza": 17000,
  "Bole and Fish Large": 6000,
  "Celebration Cake": 10000,
  "Fruit Parfait": 5500,
  "Medium Barbeque": 6000,
  "Medium Pizza": 15000,
  "Milkshake": 5000,
  "Big Cake": 20000,
  "Biggest Cake": 25000,
  "Red Velvet Cake": 3500
};

// Converts a whole number of naira into Nigerian-style spoken words, e.g.
// 14450 -> "fourteen thousand, four hundred and fifty naira". Exists so the
// agent never has to convert digits to words itself — it kept lapsing into
// clipped Western-style reading ("4 8 0 0") despite prompt instructions.
const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
  'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];

function threeDigitsToWords(n) {
  const parts = [];
  if (n >= 100) {
    parts.push(`${ONES[Math.floor(n / 100)]} hundred`);
    n %= 100;
    if (n > 0) parts.push('and');
  }
  if (n >= 20) {
    const tens = TENS[Math.floor(n / 10)];
    const rem = n % 10;
    parts.push(rem > 0 ? `${tens}-${ONES[rem]}` : tens);
  } else if (n > 0) {
    parts.push(ONES[n]);
  }
  return parts.join(' ');
}

function numberToWords(num) {
  if (num === 0) return 'zero';
  const millions = Math.floor(num / 1e6);
  const thousands = Math.floor((num % 1e6) / 1e3);
  const remainder = num % 1000;

  const parts = [];
  if (millions) parts.push(`${threeDigitsToWords(millions)} million`);
  if (thousands) parts.push(`${threeDigitsToWords(thousands)} thousand`);
  if (remainder) parts.push(threeDigitsToWords(remainder));

  return parts.join(', ');
}

function totalToNairaWords(total) {
  return `${numberToWords(total)} naira`;
}

function calculateTotal(items) {
  let total = 0;
  const lineItems = [];
  const unknown = [];

  for (const { name, quantity } of items) {
    const price = PRICES[name];
    if (price === undefined) {
      unknown.push(name);
      continue;
    }
    const qty = Number(quantity) || 0;
    const subtotal = price * qty;
    total += subtotal;
    lineItems.push({ name, quantity: qty, price, subtotal });
  }

  return { total, lineItems, unknown };
}

// Vapi's real tool-call payload shape has varied in practice between
// { id, arguments } and { id, function: { arguments } } depending on the
// model provider. This crashed in production (TypeError: Cannot read
// properties of undefined (reading 'items')) because only the flat shape
// was handled. We log the SHAPE of each request (not the raw body, which
// holds callers' names and phone numbers) so a future shape change still
// shows up in Render logs instead of a silent 500.
function logRequestShape(route, body) {
  const calls = body?.message?.toolCallList;
  const summary = {
    route,
    callId: body?.message?.call?.id || 'none',
    toolCalls: Array.isArray(calls) ? calls.length : 'missing',
    shapes: (Array.isArray(calls) ? calls : []).map((c) => {
      const raw = c?.arguments ?? c?.function?.arguments;
      return {
        argsAt: c?.arguments !== undefined ? 'arguments' : (c?.function?.arguments !== undefined ? 'function.arguments' : 'none'),
        argsType: typeof raw,
        itemCount: Array.isArray(raw?.items) ? raw.items.length : undefined,
      };
    }),
  };
  console.info('tool request:', JSON.stringify(summary));
}

// ---------------------------------------------------------------------------
// Item checks shared by calculate_total and place_order
// ---------------------------------------------------------------------------
// Prices always come from PRICES above. Nothing the model or caller sends
// (a price, a total, a fee) is ever used, only item names and quantities.
const MAX_QTY_PER_ITEM = 50;
// Vapi sends one tool call per request in practice; anything past this is ignored.
const MAX_TOOL_CALLS = 5;
const MAX_ORDER_LINES = 30;

// A quantity must be a whole number, sent as a number or as plain digits.
// "1.5", "two", "0x10", "1e1", true and null are all refused.
function parseQuantity(q) {
  if (typeof q === 'number') return Number.isInteger(q) ? q : NaN;
  if (typeof q === 'string' && /^\s*\d+\s*$/.test(q)) return Number(q);
  return NaN;
}

// Checks every item before any maths, so a misheard or missing quantity
// becomes a question for the caller instead of a wrong total. The same name
// twice is merged into one line ("1 Jollof" + "1 Jollof" = "2 Jollof"), so
// a re-sent order is still spotted as a duplicate and the 50 limit can't be
// dodged by splitting a line.
// Returns { items } or { error: { kind, name } }.
function normaliseItems(items) {
  if (!Array.isArray(items) || items.length === 0) return { error: { kind: 'empty' } };
  if (items.length > MAX_ORDER_LINES) return { error: { kind: 'tooMany' } };
  const merged = new Map();
  for (const it of items) {
    if (!it || typeof it !== 'object' || typeof it.name !== 'string' || !it.name.trim()) {
      return { error: { kind: 'noName' } };
    }
    const name = it.name.trim();
    const q = parseQuantity(it.quantity);
    if (!Number.isInteger(q) || q < 1 || q > MAX_QTY_PER_ITEM) return { error: { kind: 'quantity', name } };
    merged.set(name, (merged.get(name) || 0) + q);
  }
  for (const [name, q] of merged) {
    if (q > MAX_QTY_PER_ITEM) return { error: { kind: 'quantity', name } };
  }
  return { items: [...merged].map(([name, quantity]) => ({ name, quantity })) };
}

const TOTAL_ERRORS = {
  empty: () => 'Error: no items received. Confirm the order with the caller and try again.',
  tooMany: () => `Error: this order has more than ${MAX_ORDER_LINES} different items. Confirm the order with the caller, or offer to pass them to a manager.`,
  noName: () => 'Error: an item is missing its name. Confirm the order with the caller and try again.',
  quantity: (name) => `Error: the quantity for ${name} is not clear. Confirm it with the caller before giving a total.`,
};

const ORDER_ERRORS = {
  empty: () => 'No items received. Confirm the order with the caller and try again.',
  tooMany: () => `This order has more than ${MAX_ORDER_LINES} different items. Confirm the order with the caller, or offer to pass them to a manager.`,
  noName: () => 'An item is missing its name. Confirm the order with the caller, then call place_order again.',
  quantity: (name) => `The quantity for ${name} is not clear. Confirm it with the caller.`,
};

// Free text from the call (names, notes, reasons) goes to Telegram and the
// sheet. Newlines are flattened so it can't add fake lines such as
// "TOTAL: ₦500" to a kitchen message, and it is cut to a sane length.
function cleanText(value, max) {
  let t = String(value ?? '').replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (t.length > max) t = `${t.slice(0, max - 1)}…`;
  return t;
}

// The sheet is written RAW, so a formula is stored as text. This also stops
// it running if the sheet is ever exported to CSV and opened in Excel.
function sheetSafe(value) {
  return typeof value === 'string' && /^[=+\-@]/.test(value) ? `'${value}` : value;
}

app.post('/calculate-total', requireVapiSecret, (req, res) => {
  logRequestShape('calculate-total', req.body);

  const list = req.body?.message?.toolCallList;
  const toolCalls = (Array.isArray(list) ? list : []).filter((c) => c && typeof c === 'object').slice(0, MAX_TOOL_CALLS);

  const results = toolCalls.map((call) => {
    const rawArgs = call.arguments ?? call.function?.arguments;

    let args;
    try {
      args = typeof rawArgs === 'string' ? JSON.parse(rawArgs) : rawArgs;
    } catch (e) {
      return { toolCallId: call.id, result: `Error: could not parse tool arguments (${e.message}).` };
    }

    if (!args || !Array.isArray(args.items)) {
      return { toolCallId: call.id, result: 'Error: no items array received in tool call.' };
    }

    const checked = normaliseItems(args.items);
    if (checked.error) {
      return { toolCallId: call.id, result: TOTAL_ERRORS[checked.error.kind](checked.error.name) };
    }

    const { total, lineItems, unknown } = calculateTotal(checked.items);

    if (unknown.length > 0) {
      return {
        toolCallId: call.id,
        result: `Error: these items are not on the menu: ${unknown.join(', ')}. Ask the caller to clarify before continuing.`,
      };
    }

    return {
      toolCallId: call.id,
      result: JSON.stringify({ total, totalWords: totalToNairaWords(total), lineItems }),
    };
  });

  res.json({ results });
});

// ---------------------------------------------------------------------------
// Orders to the kitchen + manager handoff (added Dec 2026)
// ---------------------------------------------------------------------------
// Env vars (set in Render -> your service -> Environment):
//   TELEGRAM_BOT_TOKEN        token from @BotFather
//   TELEGRAM_KITCHEN_CHAT_ID  id of the kitchen Telegram group (starts with -)
//   TELEGRAM_MANAGER_CHAT_ID  optional: managers' group for callbacks/transfers
//   GOOGLE_SERVICE_ACCOUNT_JSON  whole JSON key file of the service account
//   ORDERS_SHEET_ID           spreadsheet id (needs tabs "Orders" and "Callbacks")
//   VAPI_TOOL_SECRET          required: shared secret Vapi sends as a Bearer token
//                             on every tool (without it, tool routes answer 503)
//   ALLOW_OPEN_TOOLS=true     optional, local testing only: allow calls with no secret set
//   LARGE_ORDER_NAIRA         optional, default 100000: orders at or above this
//                             total are flagged for the kitchen to confirm by phone
//   MANAGER_OPEN / MANAGER_CLOSE  optional, default 09:00 / 20:30 (Nigeria time)
//   DRY_RUN=true              optional: print instead of sending (local testing)
const { JWT } = require('google-auth-library');
const crypto = require('node:crypto');

const TZ = 'Africa/Lagos';
const DRY_RUN = process.env.DRY_RUN === 'true';
const MANAGER_OPEN = process.env.MANAGER_OPEN || '09:00';
const MANAGER_CLOSE = process.env.MANAGER_CLOSE || '20:30';
// Orders at or above this total are marked LARGE ORDER for the kitchen to
// confirm by phone before cooking. They are still placed.
const LARGE_ORDER_NAIRA = Number(process.env.LARGE_ORDER_NAIRA) || 100000;

// --- helpers ---------------------------------------------------------------

// Every tool route needs the shared secret. If VAPI_TOOL_SECRET is missing
// the routes refuse calls (503) instead of quietly opening up, unless
// DRY_RUN=true or ALLOW_OPEN_TOOLS=true for local testing.
function requireVapiSecret(req, res, next) {
  const secret = process.env.VAPI_TOOL_SECRET;
  if (!secret) {
    if (DRY_RUN || process.env.ALLOW_OPEN_TOOLS === 'true') return next();
    console.error('VAPI_TOOL_SECRET is not set: refusing tool calls');
    return res.status(503).json({ error: 'not configured' });
  }
  const got = Buffer.from(req.get('authorization') || '');
  const want = Buffer.from(`Bearer ${secret}`);
  if (got.length === want.length && crypto.timingSafeEqual(got, want)) return next();
  return res.status(401).json({ error: 'unauthorized' });
}

// Same tolerant parsing as /calculate-total: arguments can arrive flat or
// under .function, and as an object or a JSON string.
function getToolCalls(body) {
  const list = body?.message?.toolCallList;
  return (Array.isArray(list) ? list : []).filter((c) => c && typeof c === 'object').slice(0, MAX_TOOL_CALLS).map((call) => {
    const raw = call.arguments ?? call.function?.arguments ?? {};
    let args = raw;
    if (typeof raw === 'string') {
      try { args = JSON.parse(raw || '{}'); } catch (e) { args = null; }
    }
    return { id: call.id, args };
  });
}

function callInfo(body) {
  const call = body?.message?.call || {};
  return {
    callId: call.id || 'web-or-test',
    callerId: call.customer?.number || '',
    callCreatedAt: call.createdAt || '',
  };
}

function nigeriaNow() {
  const d = new Date();
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hour12: false,
    }).formatToParts(d).map((p) => [p.type, p.value])
  );
  const hour = parts.hour === '24' ? '00' : parts.hour;
  return {
    stamp: `${parts.year}-${parts.month}-${parts.day} ${hour}:${parts.minute}`,
    minutes: Number(hour) * 60 + Number(parts.minute),
    hhmm: `${hour}${parts.minute}`,
    // Lagos is a whole number of hours from UTC, so the seconds match.
    seconds: d.getUTCSeconds(),
  };
}

function toMinutes(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

// "09:00" -> "9 AM", "20:30" -> "8:30 PM"
function spokenTime(hhmm) {
  let [h, m] = hhmm.split(':').map(Number);
  const ampm = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return m ? `${h}:${String(m).padStart(2, '0')} ${ampm}` : `${h} ${ampm}`;
}

function managerAvailable() {
  const now = nigeriaNow().minutes;
  return now >= toMinutes(MANAGER_OPEN) && now < toMinutes(MANAGER_CLOSE);
}

// Turns what the caller said into one format: 0803 123 4567 -> 08031234567,
// +234 803... -> 08031234567. Foreign numbers are kept as digits.
function normalisePhone(input) {
  let digits = String(input || '').replace(/\D/g, '');
  if (digits.startsWith('234') && digits.length === 13) digits = '0' + digits.slice(3);
  if (digits.length === 10 && /^[789]/.test(digits)) digits = '0' + digits;
  if (digits.length < 10 || digits.length > 15) return null;
  return digits;
}

function naira(n) {
  return '₦' + n.toLocaleString('en-NG');
}

function spokenDigits(s) {
  return String(s).split('').join(' ');
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const NEVER_CONNECTED = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN']);

// Sends one Telegram message, giving up by `deadline`. It tries a second
// time only when Telegram clearly did not send it (it answered with a rate
// limit or a server error, or the connection never opened). It never tries
// again after a timeout or a dropped connection, because the first message
// may have arrived, and a second copy could get an order cooked twice.
async function sendTelegram(chatId, text, { deadline = Date.now() + 10000 } = {}) {
  if (!chatId) return false;
  if (DRY_RUN) { console.log(`[DRY_RUN] Telegram to ${chatId}:\n${text}`); return true; }
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) { console.error('TELEGRAM_BOT_TOKEN is not set'); return false; }
  for (let attempt = 1; attempt <= 2; attempt++) {
    const timeLeft = deadline - Date.now();
    if (timeLeft < 1000) return false;
    let retry = false;
    try {
      const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text }),
        signal: AbortSignal.timeout(Math.min(5000, timeLeft)),
      });
      let data;
      try { data = await r.json(); } catch (e) { data = { ok: false, error_code: r.status }; }
      if (data.ok) return true;
      console.error('Telegram error:', JSON.stringify({ error_code: data.error_code, description: data.description }));
      retry = data.error_code === 429 || data.error_code >= 500;
      if (retry) await sleep(Math.min(1500, (Number(data.parameters?.retry_after) || 0.5) * 1000));
    } catch (e) {
      console.error('Telegram request failed:', e.message);
      retry = NEVER_CONNECTED.has(e.cause?.code);
      if (retry) await sleep(500);
    }
    if (!retry) return false;
  }
  return false;
}

let sheetsClient = null;
function getSheetsClient() {
  if (sheetsClient) return sheetsClient;
  const key = JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON);
  sheetsClient = new JWT({
    email: key.client_email,
    key: key.private_key,
    scopes: ['https://www.googleapis.com/auth/spreadsheets'],
  });
  return sheetsClient;
}

// RAW keeps phone numbers as text, so the leading 0 is not lost.
async function appendRow(tab, values, { timeoutMs = 6000 } = {}) {
  if (DRY_RUN) { console.log(`[DRY_RUN] Sheet row to ${tab}:`, JSON.stringify(values)); return true; }
  try {
    const sheetId = process.env.ORDERS_SHEET_ID;
    const range = encodeURIComponent(`${tab}!A1`);
    await getSheetsClient().request({
      url: `https://sheets.googleapis.com/v4/spreadsheets/${sheetId}/values/${range}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`,
      method: 'POST',
      data: { values: [values] },
      timeout: timeoutMs,
    });
    return true;
  } catch (e) {
    console.error(`Sheet append to ${tab} failed:`, e.message);
    return false;
  }
}

// Remembers orders per call for 3 hours, so if the model calls place_order
// twice with the same items, the kitchen only gets the order once.
const recentOrders = new Map(); // callId -> [{ orderNo, itemsKey, total }]
const usedOrderNos = new Map(); // orderNo -> time used
const sheetChecked = new Map(); // callId -> time its earlier orders were read from the sheet
const PROCESS_STARTED = Date.now();

// Order numbers are the Nigeria time of the order (HHMM) plus one digit,
// e.g. 14053 for an order at 2:05 PM. The clock keeps them unique through
// the day, even after a restart, without reading the sheet. The last digit
// starts at the 6-second slot within the minute (0-9) and moves on if that
// one is taken, so a clash needs two orders in the same 6 seconds on either
// side of a restart. Ten orders in one minute go on to two digits (100010).
function newOrderNo(now) {
  const cutoff = Date.now() - 12 * 60 * 60 * 1000;
  for (const [no, t] of usedOrderNos) if (t < cutoff) usedOrderNos.delete(no);
  const take = (no) => { usedOrderNos.set(no, Date.now()); return no; };
  const slot = Math.floor(now.seconds / 6);
  for (let i = 0; i < 10; i++) {
    const no = `${now.hhmm}${(slot + i) % 10}`;
    if (!usedOrderNos.has(no)) return take(no);
  }
  for (let i = 10; i < 100; i++) {
    const no = `${now.hhmm}${i}`;
    if (!usedOrderNos.has(no)) return take(no);
  }
  return take(`${now.hhmm}${100 + Math.floor(Math.random() * 900)}`);
}

function itemsKeyOf(lineItems) {
  return lineItems.map((l) => `${l.quantity}x${l.name}`).sort().join('|');
}

// Turns the sheet's items text ("2 x Jollof Rice, 1 x Okro, Fish and
// Assorted") back into the same key. Menu names can contain ", " but never
// ", <number> x ", so that is where one item ends.
function itemsKeyFromText(text) {
  const lines = [];
  for (const m of String(text || '').matchAll(/(\d+) x (.+?)(?=, \d+ x |$)/g)) {
    lines.push({ quantity: Number(m[1]), name: m[2] });
  }
  return lines.length ? itemsKeyOf(lines) : '';
}

function rememberOrder(callId, entry) {
  const list = recentOrders.get(callId) || [];
  list.push({ ...entry, at: Date.now() });
  recentOrders.set(callId, list);
  const cutoff = Date.now() - 3 * 60 * 60 * 1000;
  for (const [id, l] of recentOrders) if (l[l.length - 1].at < cutoff) recentOrders.delete(id);
  for (const [id, t] of sheetChecked) if (t < cutoff) sheetChecked.delete(id);
}

async function readOrderRows() {
  if (DRY_RUN) return [];
  try {
    const range = encodeURIComponent('Orders!A:I');
    const r = await getSheetsClient().request({
      url: `https://sheets.googleapis.com/v4/spreadsheets/${process.env.ORDERS_SHEET_ID}/values/${range}`,
      method: 'GET',
      timeout: 4000,
    });
    return r?.data?.values || [];
  } catch (e) {
    console.error('Reading earlier orders from the sheet failed:', e.message);
    return null;
  }
}

// A restart wipes the memory above. For a call that began before this
// server started, its earlier orders may be missing, so read them back from
// the Orders tab once, before placing its first order here. Calls that began
// after the start (nearly all of them) skip this and pay no extra time. If
// the sheet can't be read, the order still goes through.
async function recoverEarlierOrders(info) {
  if (info.callId === 'web-or-test' || recentOrders.has(info.callId) || sheetChecked.has(info.callId)) return;
  const began = Date.parse(info.callCreatedAt);
  if (Number.isFinite(began) && began >= PROCESS_STARTED) return;
  sheetChecked.set(info.callId, Date.now());
  const rows = await readOrderRows();
  for (const row of rows || []) {
    if (String(row[8] ?? '') !== info.callId) continue;
    const itemsKey = itemsKeyFromText(row[4]);
    if (itemsKey) rememberOrder(info.callId, { orderNo: String(row[0]), itemsKey, total: Number(row[5]) });
  }
}

// For tests: forget everything, as a restart would.
function forgetOrdersForTests() {
  recentOrders.clear();
  usedOrderNos.clear();
  sheetChecked.clear();
  answeredToolCalls.clear();
  managerAlerts.clear();
}

// --- tool: place_order ------------------------------------------------------

async function placeOrder(args, info) {
  const started = Date.now();
  const checked = normaliseItems(args?.items);
  if (checked.error) return { error: ORDER_ERRORS[checked.error.kind](checked.error.name) };

  const name = cleanText(args.customerName, 60);
  if (!name) return { error: "Missing the caller's name. Ask for it, then call place_order again." };

  const phone = normalisePhone(args.phoneNumber) || normalisePhone(info.callerId);
  if (!phone) return { error: 'The phone number is not valid. Ask the caller to repeat it slowly, then call place_order again.' };

  const { total, lineItems, unknown } = calculateTotal(checked.items);
  if (unknown.length > 0) {
    return { error: `These items are not on the menu: ${unknown.join(', ')}. Ask the caller to clarify, then call place_order again.` };
  }

  const itemsKey = itemsKeyOf(lineItems);
  await recoverEarlierOrders(info);
  const earlier = recentOrders.get(info.callId) || [];
  if (info.callId !== 'web-or-test') {
    const dup = earlier.find((o) => o.itemsKey === itemsKey);
    // The same items again in one call is almost always the model sending
    // the order twice. A caller who really wants a second, separate order of
    // the same items can still get it: Ada confirms, then sends repeatOrder.
    if (dup && args.repeatOrder !== true) {
      return {
        ok: `This order was already placed as order number ${spokenDigits(dup.orderNo)}. Do not place it again. ` +
          'Tell the caller their order number. Only if the caller clearly asks for a second, separate order of ' +
          'the same items, confirm that with them, then call place_order again with repeatOrder set to true.',
      };
    }
  }
  const addOnTo = info.callId !== 'web-or-test' && earlier.length ? earlier[earlier.length - 1].orderNo : '';

  const now = nigeriaNow();
  const orderNo = newOrderNo(now);
  const when = now.stamp;
  const large = total >= LARGE_ORDER_NAIRA;
  const notes = [
    cleanText(args.notes, 200),
    addOnTo ? `ADD-ON to order #${addOnTo}` : '',
    large ? 'LARGE ORDER - confirm by phone' : '',
  ].filter(Boolean).join(' | ');
  const itemsText = lineItems.map((l) => `${l.quantity} x ${l.name}`).join(', ');

  const telegramText = [
    `NEW ORDER #${orderNo} (pickup)${addOnTo ? ` - ADD-ON to #${addOnTo}` : ''}`,
    large ? `LARGE ORDER (${naira(total)}): call the customer to confirm before cooking.` : null,
    `Name: ${name}`,
    `Phone: ${phone}`,
    '',
    ...lineItems.map((l) => `${l.quantity} x ${l.name}  ${naira(l.subtotal)}`),
    '',
    `TOTAL: ${naira(total)}`,
    notes ? `Notes: ${notes}` : null,
    `Time: ${when} (Nigeria)`,
  ].filter((line) => line !== null).join('\n');

  // Vapi waits 20 seconds for an answer. Each step gets a share of that,
  // so the caller always hears back, and the sheet is always tried.
  const sendBy = started + 15000;
  let delivered = await sendTelegram(process.env.TELEGRAM_KITCHEN_CHAT_ID, telegramText, { deadline: sendBy - 4000 });
  let status = 'New';
  if (!delivered) {
    // The kitchen group didn't get it: ask the managers to pass it on.
    delivered = await sendTelegram(process.env.TELEGRAM_MANAGER_CHAT_ID,
      `KITCHEN DID NOT GET THIS ORDER. Please pass it to the kitchen now (check it is not already being cooked).\n\n${telegramText}`,
      { deadline: sendBy });
    status = delivered ? 'SENT TO MANAGERS ONLY - pass to kitchen' : 'NOT SENT - call the customer back';
  }
  const logged = await appendRow('Orders',
    [orderNo, when, sheetSafe(name), phone, itemsText, total, status, sheetSafe(notes), info.callId],
    { timeoutMs: Math.max(1500, Math.min(6000, started + 18500 - Date.now())) });

  // Nobody who cooks or manages saw it, so the caller must not be told the
  // order is placed. The sheet row (or, failing that, this log line) lets a
  // team member call them back.
  if (!delivered) {
    if (!logged) console.error('ORDER NOT DELIVERED ANYWHERE:', JSON.stringify({ orderNo, when, name, phone, itemsText, total, notes }));
    return { error: 'The order could not be sent to the kitchen right now. Apologise and tell the caller a team member will call them back shortly to confirm the order. Do not give an order number.' };
  }

  rememberOrder(info.callId, { orderNo, itemsKey, total });
  return {
    ok: `Order placed. Order number: ${spokenDigits(orderNo)}. Total: ${totalToNairaWords(total)}. ` +
      'Tell the caller their order number, that it is a pickup order, and that they pay on pickup.',
  };
}

// If Vapi ever sends the same tool call twice (same id), it gets the first
// answer back and nothing is sent to the kitchen again.
const answeredToolCalls = new Map(); // toolCallId -> { result, at }

app.post('/place-order', requireVapiSecret, async (req, res) => {
  logRequestShape('place-order', req.body);
  const info = callInfo(req.body);
  const results = [];
  const cutoff = Date.now() - 3 * 60 * 60 * 1000;
  for (const [id, a] of answeredToolCalls) if (a.at < cutoff) answeredToolCalls.delete(id);
  for (const call of getToolCalls(req.body)) {
    const seen = call.id && answeredToolCalls.get(call.id);
    if (seen) { results.push({ toolCallId: call.id, result: seen.result }); continue; }
    let out;
    try { out = await placeOrder(call.args, info); }
    catch (e) { console.error('place-order crashed:', e); out = { error: 'Something went wrong placing the order. Tell the caller a team member will call them back shortly.' }; }
    // Errors go in `result` with an "Error:" prefix, the same way /calculate-total
    // does it, because that is the format already tested on live calls.
    const result = out.error ? `Error: ${out.error}` : out.ok;
    if (call.id) answeredToolCalls.set(call.id, { result, at: Date.now() });
    results.push({ toolCallId: call.id, result });
  }
  res.status(200).json({ results }); // Vapi ignores anything that is not 200
});

// --- tool: check_manager_available -------------------------------------------
// Called before any transfer. During manager hours it gives the managers a
// heads-up on Telegram and logs the caller, so a missed transfer can still be
// called back.

const managerAlerts = new Map(); // callId -> time of last heads-up

app.post('/manager-status', requireVapiSecret, async (req, res) => {
  const cutoff = Date.now() - 60 * 60 * 1000;
  for (const [id, t] of managerAlerts) if (t < cutoff) managerAlerts.delete(id);
  const info = callInfo(req.body);
  const when = nigeriaNow().stamp;
  const results = [];
  for (const call of getToolCalls(req.body)) {
    const reason = cleanText(call.args?.reason, 200) || 'not given';
    if (managerAvailable()) {
      const caller = normalisePhone(info.callerId) || 'unknown (web call)';
      // One heads-up per call every 10 minutes, so a looping call can't
      // flood the managers' group or the sheet.
      const last = managerAlerts.get(info.callId);
      const fresh = info.callId === 'web-or-test' || !last || Date.now() - last > 10 * 60 * 1000;
      if (fresh) managerAlerts.set(info.callId, Date.now());
      if (fresh) await Promise.all([
        sendTelegram(process.env.TELEGRAM_MANAGER_CHAT_ID,
          `TRANSFER COMING NOW\nCaller: ${caller}\nReason: ${reason}\nIf you miss it, please call them back.`),
        appendRow('Callbacks', [when, '', caller, sheetSafe(reason), 'Transferred - call back if missed', info.callId]),
      ]);
      results.push({ toolCallId: call.id, result: 'MANAGER_AVAILABLE. Tell the caller you are connecting them to a manager now, then use the transferCall tool.' });
    } else {
      results.push({ toolCallId: call.id, result: `AFTER_HOURS. Managers take calls from ${spokenTime(MANAGER_OPEN)} to ${spokenTime(MANAGER_CLOSE)} Nigeria time. Do not transfer. Take the caller's name and phone number and the reason, then call log_callback.` });
    }
  }
  res.status(200).json({ results });
});

// --- tool: log_callback --------------------------------------------------------

app.post('/log-callback', requireVapiSecret, async (req, res) => {
  const info = callInfo(req.body);
  const now = nigeriaNow();
  const results = [];
  for (const call of getToolCalls(req.body)) {
    const a = call.args || {};
    const name = cleanText(a.customerName, 60) || 'not given';
    const phone = normalisePhone(a.phoneNumber) || normalisePhone(info.callerId);
    if (!phone) {
      results.push({ toolCallId: call.id, result: 'Error: The phone number is not valid. Ask the caller to repeat it slowly, then call log_callback again.' });
      continue;
    }
    const reason = cleanText(a.reason, 200) || 'not given';
    const [logged, alerted] = await Promise.all([
      appendRow('Callbacks', [now.stamp, sheetSafe(name), phone, sheetSafe(reason), 'To call back', info.callId]),
      sendTelegram(process.env.TELEGRAM_MANAGER_CHAT_ID,
        `CALLBACK REQUEST\nName: ${name}\nPhone: ${phone}\nReason: ${reason}\nTime: ${now.stamp} (Nigeria)`),
    ]);
    if (!logged && !alerted) {
      console.error('CALLBACK NOT SAVED:', JSON.stringify({ name, phone, reason }));
      results.push({ toolCallId: call.id, result: 'Error: The callback could not be saved. Apologise and ask the caller to call back during opening hours.' });
      continue;
    }
    const open = spokenTime(MANAGER_OPEN);
    let whenText = 'shortly';
    if (now.minutes >= toMinutes(MANAGER_CLOSE)) whenText = `tomorrow morning after ${open}`;
    else if (now.minutes < toMinutes(MANAGER_OPEN)) whenText = `this morning after ${open}`;
    results.push({ toolCallId: call.id, result: `Callback saved. Tell the caller a manager will call them back ${whenText}.` });
  }
  res.status(200).json({ results });
});

// Lightweight target for an external keep-alive pinger (e.g. cron-job.org)
// hitting this every ~10-14 minutes, so Render's free-tier instance doesn't
// fully spin down between real calls and cause a cold-start timeout on
// /calculate-total (observed live: a 20000ms webhook timeout mid-call).
app.get('/health', (req, res) => res.status(200).send('ok'));

// Only listen when run directly (npm start / Render). When the tests
// require() this file they get the app without opening a port.
if (require.main === module) {
  const PORT = process.env.PORT || 3000;
  app.listen(PORT, () => console.log(`order-calculator listening on ${PORT}`));
}

module.exports = {
  app,
  PRICES,
  calculateTotal,
  normaliseItems,
  parseQuantity,
  cleanText,
  sheetSafe,
  itemsKeyFromText,
  forgetOrdersForTests,
  sendTelegram,
  numberToWords,
  totalToNairaWords,
  normalisePhone,
  spokenTime,
};
