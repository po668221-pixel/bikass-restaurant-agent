# order-calculator

Computes the exact order total server-side, so the agent never does the
arithmetic itself. This is the single source of truth for order totals:
the same number this returns is what the agent speaks back to the caller
AND what gets logged to the order spreadsheet — never two separate
calculations that could drift apart.

## Run it locally

```bash
npm install
npm start
```

Listens on port 3000 (or `$PORT`) at `POST /calculate-total`.

Every tool route needs `VAPI_TOOL_SECRET`, sent by Vapi as
`Authorization: Bearer <secret>`. If it isn't set, the routes answer 503.
For local testing without a secret, start it with `DRY_RUN=true` or
`ALLOW_OPEN_TOOLS=true`. Never set `ALLOW_OPEN_TOOLS` on Render.

## Wiring into Vapi

Already deployed on Render (auto-deploys from `master`). In Vapi, the Ada
assistant uses five tools: `calculate_total` (`/calculate-total`),
`place_order` (`/place-order`), `check_manager_available`
(`/manager-status`), `log_callback` (`/log-callback`) and `transferCall`.
Each of the four server tools must send `Authorization: Bearer <VAPI_TOOL_SECRET>`.
The old Vapi Google Sheets tool `log_order` is no longer used: orders are
written to the sheet by `place_order`.

## The menu-drift risk (read this before editing the menu)

The price table in `index.js` is a copy of the menu, not a live read of
`restaurant_menu.xlsx` or `bikass_agent_system_prompt.md`. All three
currently agree exactly (131 items, same names, same prices) because they
were generated from one source in the same pass — but nothing enforces
that going forward. If you add, remove, rename, or re-price a menu item,
you have to update all three by hand:

- `restaurant_menu.xlsx`
- `bikass_agent_system_prompt.md` (the `# THE MENU` section)
- `order-calculator/index.js` (the `PRICES` object)

If the item name the agent says doesn't exactly match a key in `PRICES`,
`calculate_total` returns an error instead of a wrong number — so a drift
shows up as a broken call, not a silently wrong total. That's a safety
net, not a substitute for keeping the three in sync.

## Tests

```bash
npm install
npm test
```

The tests use Node's built-in test runner, so there are no extra packages.
They never reach the network: Telegram and Google Sheets are replaced with
fakes that record what would have been sent. They cover:

- `calculate_total`: the maths, the spoken naira words, unknown items,
  quantities that are zero, negative, not whole or over 50, and
  the different argument shapes Vapi sends.
- `place_order`: every validation error, the kitchen message and sheet row,
  duplicate and add-on orders, and what happens when Telegram, the sheet or
  both fail.
- `check_manager_available` and `log_callback`: manager hours (Nigeria time),
  callback wording, and phone number clean-up.
- The tool secret: all four tool endpoints
  answer 401 without `VAPI_TOOL_SECRET`.
- Money safety: prices and totals only ever come from `PRICES` (any price,
  total, fee or discount sent with a call is ignored), repeated items are
  merged so the 50 limit can't be dodged and re-sent orders are still
  caught, at most 30 different items per order, orders of ₦100,000 or more
  are flagged LARGE ORDER (`LARGE_ORDER_NAIRA`), and names, notes and
  reasons can't add fake lines to Telegram or run as formulas in the sheet.
- Order numbers: the Nigeria time (HHMM) plus a digit, e.g. `14055` for an
  order at 2:05 PM, unique through the day even across restarts. After a
  restart in the middle of a call, the call's earlier orders are read back
  from the Orders tab once, so a re-sent order is still caught.
- Getting orders to the kitchen: Telegram is tried a second time only when
  it clearly didn't send (connection never opened, rate limit, server
  error), never after a timeout, so an order can't arrive twice. If the
  kitchen group still fails, the managers' group gets it to pass on. If no
  group gets it, the caller is told a team member will call back instead of
  being given an order number. Every step has a time limit so Ada always
  gets an answer inside Vapi's 20 seconds.
- Repeats: the same tool call sent twice gets the same answer. The same
  items twice in one call need `repeatOrder: true` (after Ada confirms with
  the caller) before a second order is placed.
- Menu drift: the `PRICES` table must match the menu in
  `bikass_agent_system_prompt.md`, and every price spelled out there must
  match the server's words. It does not check the xlsx or the live prompt
  in Vapi.

`.claude/settings.json` at the repo root adds a Claude Code Stop hook that
runs these tests whenever Claude Code is about to finish. If a test fails,
Claude Code is sent back to fix it before it stops.
