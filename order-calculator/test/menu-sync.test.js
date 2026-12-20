// The price table in index.js is a hand copy of the menu in
// bikass_agent_system_prompt.md (see README "The menu-drift risk").
// This test fails if the two stop matching, so a price change made in one
// place and not the other shows up before it reaches a caller.
// It does not check restaurant_menu.xlsx, or the live prompt in Vapi.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mod } = require('./helpers');

function promptMenu() {
  const md = fs.readFileSync(path.join(__dirname, '..', '..', 'bikass_agent_system_prompt.md'), 'utf8');
  const parts = md.split(/^# THE MENU\s*$/m);
  assert.equal(parts.length, 2, 'expected one "# THE MENU" section in the system prompt');
  const section = parts[1].split(/^# (?!#)/m)[0];
  const menu = {};
  for (const line of section.split('\n')) {
    const m = line.match(/^(.+?) - (\d+)\s*$/);
    if (m) menu[m[1].trim()] = Number(m[2]);
  }
  return menu;
}

test('index.js prices match the menu in bikass_agent_system_prompt.md', () => {
  const menu = promptMenu();
  assert.ok(Object.keys(menu).length > 100, 'could not read the menu from the system prompt');
  assert.deepEqual(mod.PRICES, menu);
});
