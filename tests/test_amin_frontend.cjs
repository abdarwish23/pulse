// Amin chat rendering tests: pure helpers only, no browser or npm deps.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const app = {innerHTML: ''}, readAll = {};
const context = vm.createContext({
  URL, console, setInterval: () => {}, addEventListener: () => {},
  document: {addEventListener: () => {}, querySelector: s => s === '#app' ? app : readAll,
             querySelectorAll: () => []},
});
vm.runInContext(fs.readFileSync(path.join(root, 'static/core.js'), 'utf8'), context);
vm.runInContext(fs.readFileSync(path.join(root, 'static/amin.js'), 'utf8'), context);
const evaluate = expression => vm.runInContext(expression, context);

// Empty thread: Amin's greeting, in his voice.
const empty = evaluate('aminThreadHtml([])');
assert.ok(empty.includes("I'm Amin — I watch your projects and decide in your place. Ask me anything."));
assert.ok(empty.includes('🦅'));

// A queued owner message is visibly pending; a completed pair reads in order.
const thread = evaluate(`aminThreadHtml([
  {id: 'r1', from: 'owner', text: 'Status?', ts: 1700000000, status: 'completed'},
  {id: 'r1/reply', from: 'amin', text: 'All quiet.', ts: 1700000300, status: 'completed'},
  {id: 'r2', from: 'owner', text: 'And now?', ts: 1700000400, status: 'queued'}])`);
assert.ok(thread.indexOf('Status?') < thread.indexOf('All quiet.'));
assert.ok(thread.indexOf('All quiet.') < thread.indexOf('And now?'));
assert.ok(thread.includes('Waiting for Amin…'));
assert.ok(thread.includes('chat-row me') && thread.includes('chat-row amin'));

// Message text is escaped: no markup injection from either side.
const evil = evaluate(`aminThreadHtml([{id: 'x', from: 'amin', text: '<script>bad</script>', ts: 1, status: 'completed'}])`);
assert.ok(!evil.includes('<script>'));
assert.ok(evil.includes('&lt;script&gt;'));

// Presence line distinguishes enrolled/offline/online.
assert.ok(evaluate(`aminPresence({enrolled: false, status: 'offline', last_seen: null})`).includes('Not enrolled yet'));
assert.ok(evaluate(`aminPresence({enrolled: true, status: 'ready', last_seen: 1})`).includes('Online'));
console.log('Amin chat frontend rendering checks passed.');
