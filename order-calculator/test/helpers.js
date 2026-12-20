// Shared setup for the tests. Nothing here touches the network:
// - Telegram: global fetch is swapped for a fake that records each message.
// - Google Sheets: JWT.prototype.request is swapped for a fake that records
//   each appended row, so no Google sign-in happens.
// Any other outgoing fetch throws, so a test can never call a real service.

process.env.TELEGRAM_BOT_TOKEN = 'test-bot-token';
process.env.TELEGRAM_KITCHEN_CHAT_ID = '-100kitchen';
process.env.TELEGRAM_MANAGER_CHAT_ID = '-100manager';
process.env.ORDERS_SHEET_ID = 'test-sheet-id';
process.env.GOOGLE_SERVICE_ACCOUNT_JSON = JSON.stringify({
  client_email: 'test@example.iam.gserviceaccount.com',
  private_key: 'not-a-real-key',
});
delete process.env.DRY_RUN;
// Tests run without a secret unless a test sets one.
process.env.ALLOW_OPEN_TOOLS = 'true';
delete process.env.LARGE_ORDER_NAIRA;
delete process.env.VAPI_TOOL_SECRET;
delete process.env.MANAGER_OPEN;
delete process.env.MANAGER_CLOSE;

const { JWT } = require('google-auth-library');

const realFetch = globalThis.fetch;

const fakes = {
  telegram: [], // messages Telegram accepted: { chatId, text }
  telegramAttempts: 0, // every request made, accepted or not
  telegramFailChats: new Set(), // chats whose messages Telegram refuses
  // Answers to use, in order, before the normal ones: 'refused' (connection
  // never opened), 'timeout', or a Telegram reply such as { ok: false, error_code: 500 }.
  telegramScript: [],
  sheetRows: [], // { tab, values }
  sheetReads: 0,
  telegramOk: true,
  sheetOk: true,
  reset() {
    this.telegram = [];
    this.telegramAttempts = 0;
    this.telegramFailChats = new Set();
    this.telegramScript = [];
    this.sheetRows = [];
    this.sheetReads = 0;
    this.telegramOk = true;
    this.sheetOk = true;
  },
};

globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (u.startsWith('https://api.telegram.org/')) {
    const body = JSON.parse(opts.body);
    fakes.telegramAttempts += 1;
    const next = fakes.telegramScript.shift();
    if (next === 'refused') throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
    if (next === 'timeout') throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    let reply = next;
    if (!reply) {
      const ok = fakes.telegramOk && !fakes.telegramFailChats.has(body.chat_id);
      reply = ok ? { ok: true } : { ok: false, error_code: 400, description: 'fake failure' };
    }
    if (reply.ok) fakes.telegram.push({ chatId: body.chat_id, text: body.text });
    return { status: reply.ok ? 200 : reply.error_code, json: async () => reply };
  }
  throw new Error(`Test tried to reach the network: ${u}`);
};

JWT.prototype.request = async function fakeRequest(opts) {
  if (opts.method === 'GET' && decodeURIComponent(opts.url).includes('/values/Orders!A:I')) {
    fakes.sheetReads += 1;
    if (!fakes.sheetOk) throw new Error('fake sheet failure');
    // The real API returns every cell as text.
    return { data: { values: fakes.sheetRows.filter((r) => r.tab === 'Orders').map((r) => r.values.map(String)) } };
  }
  const m = decodeURIComponent(opts.url).match(/\/values\/([^!]+)!A1:append/);
  if (!m) throw new Error(`Unexpected Google request in test: ${opts.url}`);
  if (!fakes.sheetOk) throw new Error('fake sheet failure');
  fakes.sheetRows.push({ tab: m[1], values: opts.data.values[0] });
  return { data: {} };
};

const mod = require('../index.js');

// Starts the app on a free port and returns a helper that POSTs a Vapi-style
// tool call to it.
async function startServer() {
  const server = await new Promise((resolve) => {
    const s = mod.app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  async function post(path, body, headers = {}) {
    const r = await realFetch(base + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch (e) { /* not JSON */ }
    return { status: r.status, json, text };
  }

  return { server, post, close: () => new Promise((r) => server.close(r)) };
}

// Builds the body Vapi sends: one tool call with the given args.
// Each call gets its own tool call id. createdAt defaults to now, as for a call that began after the server started.
let toolCallSeq = 0;
function toolCall(args, {
  id = `tc${++toolCallSeq}`, callId = 'call-1', callerNumber, nested = false, asString = false,
  createdAt = new Date().toISOString(),
} = {}) {
  const a = asString ? JSON.stringify(args) : args;
  const call = nested ? { id, function: { arguments: a } } : { id, arguments: a };
  return {
    message: {
      call: { id: callId, createdAt, customer: callerNumber ? { number: callerNumber } : undefined },
      toolCallList: [call],
    },
  };
}

// Silences the app's console output during a test, so expected errors
// (like "Telegram error") don't clutter the results.
function quietConsole(t) {
  for (const k of ['log', 'info', 'error']) t.mock.method(console, k, () => {});
}

module.exports = { mod, fakes, startServer, toolCall, quietConsole, realFetch };
