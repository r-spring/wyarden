/* Wyarden: the demo story, played by **Wyarden 3D Monitor: Show Demo** in the editor and on the website.
 *
 * Invented work, written in the monitor's own event vocabulary (media/model.js) and delivered through its normal
 * host feed, so the page draws it exactly as it draws real sessions. Nothing here is drawn by hand.
 *
 * Five sessions in three editor windows find, fix and verify a checkout bug in 44 seconds:
 *   storefront   Claude Code (two subagents, a question, a pull request) and Codex (a failed test, an approval, a retry)
 *   help-center  Grok Build (the runbook, an issue comment, an interrupted turn)
 *   mobile-app   Antigravity (browser MCP, a smoke test) and a second Claude Code session that starts late and ends
 */
window.WyScenario = (() => {
  'use strict';
  const WS = {
    store: { key: '5d1e0c7a9b21', name: 'storefront', apps: ['VS Code'], folders: ['storefront'] },
    docs: { key: '2b9d41f0a6c3', name: 'help-center', apps: ['VS Code'], folders: ['help-center'] },
    app: { key: '8f3a62c4d0e7', name: 'mobile-app', apps: ['VSCodium'], folders: ['mobile-app', 'payments-sdk'] }
  };
  const WHO = {
    claude: { agent: 'claude', session: 'wy-claude-01', ws: 'store', title: 'Fix the checkout total', model: 'claude-opus-5-5', effort: 'xhigh', name: 'Claude Code' },
    codex: { agent: 'codex', session: 'wy-codex-02', ws: 'store', title: 'Verify the checkout fix', model: 'gpt-6.2-astra', effort: 'max', name: 'Codex' },
    grok: { agent: 'grok', session: 'wy-grok-03', ws: 'docs', title: 'Update the checkout runbook', model: 'grok-4.7-build-fast', effort: 'high', name: 'Grok Build' },
    anti: { agent: 'antigravity', session: 'wy-anti-04', ws: 'app', title: 'Check checkout on a phone', model: 'gemini-4-carbon-high', name: 'Antigravity' },
    sdk: { agent: 'claude', session: 'wy-claude-05', ws: 'app', title: 'Bump the payments SDK', model: 'claude-sonnet-5-5', effort: 'high', name: 'Claude Code' }
  };
  const DURATION = 44;                       // seconds; the story then starts again
  const key = who => WHO[who].agent + ':' + WHO[who].session;
  const agentId = who => 'a:' + key(who);
  const subId = (who, sub) => 's:' + key(who) + ':' + sub;

  /* ---------- the events ---------- */

  const timeline = [];                       // { at (s), who, e }
  const calls = new Map();                   // call id -> { who, tool, by, start, end, ok }
  let serial = 0;
  const say = (at, who, e) => timeline.push({ at, who, e: Object.assign({ grade: 'exact', src: 'hook:PreToolUse' }, e) });
  /** One call: started, its touches a moment later, ended after `dur` unless it stays open. */
  function call(at, who, tool, cls, o = {}) {
    const id = o.id || 'call_' + String(++serial).padStart(3, '0'), dur = o.dur ?? .6;
    calls.set(id, { who, tool, by: o.by || '', start: at, end: at + dur, ok: o.ok !== false });
    say(at, who, Object.assign({ ev: 'tool.start', call: id, tool, class: cls }, o.by && { by: o.by }));
    (o.touch || []).forEach((r, i) => say(at + .06 + i * .04, who, Object.assign({ ev: 'resource.touch', call: id, grade: 'derived', src: 'args:' + tool }, r, o.by && { by: o.by })));
    say(at + dur, who, Object.assign({ ev: 'tool.end', src: o.ok === false ? 'hook:PostToolUseFailure' : 'hook:PostToolUse', call: id, tool, ok: o.ok !== false,
      ms: Math.round(dur * 1000), msGrade: 'exact' }, o.ok === false && { error: o.error || 'exit 1' }, o.by && { by: o.by }));
    return id;
  }
  function mcp(at, who, server, tool, o = {}) {
    const id = o.id || 'call_' + String(++serial).padStart(3, '0'), dur = o.dur ?? 1.2;
    calls.set(id, { who, tool: server + ' / ' + tool, by: '', start: at, end: at + dur, ok: true, server });
    say(at, who, { ev: 'mcp.start', call: id, server, tool });
    say(at + dur, who, { ev: 'mcp.end', src: 'hook:PostToolUse', call: id, server, tool, ok: true, ms: Math.round(dur * 1000), msGrade: 'exact' });
    return id;
  }
  const file = (path, op = 'read') => ({ kind: 'file', op, path });
  const dir = path => ({ kind: 'dir', op: 'search', path });
  function begin(at, who) {
    const w = WHO[who];
    say(at, who, Object.assign({ ev: 'session.start', src: 'hook:SessionStart', root: { name: WS[w.ws].name }, space: WS[w.ws].name, title: w.title, model: w.model }, w.effort && { effort: w.effort }));
  }
  const turn = (at, who, id) => say(at, who, { ev: 'turn.start', src: 'hook:UserPromptSubmit', turn: id });
  const done = (at, who, id, outcome = 'done') => say(at, who, { ev: 'turn.end', src: 'hook:Stop', turn: id, outcome });

  const TOTAL = 'src/cart/total.js', TEST = 'test/cart/total.test.js', RUNBOOK = 'docs/checkout-runbook.md', SMOKE = 'e2e/checkout.spec.ts';

  // Claude Code in storefront: finds the bug with an Explore subagent, asks one question, fixes, opens the pull request.
  begin(.3, 'claude'); turn(.8, 'claude', 'p1');
  call(1.0, 'claude', 'Read', 'read', { id: 'c-read-total', dur: .5, touch: [file(TOTAL)] });
  call(1.8, 'claude', 'Grep', 'search', { id: 'c-grep', dur: 1.1, touch: [dir('src/cart/')] });
  call(2.9, 'claude', 'Glob', 'search', { id: 'c-glob', dur: .4, touch: [dir('test/')] });
  call(3.9, 'claude', 'Agent', 'agent', { id: 'c-agent-explore', dur: 3.6 });
  say(3.95, 'claude', { ev: 'subagent.start', src: 'hook:SubagentStart', sub: 'explore-tax', type: 'Explore', parentCall: 'c-agent-explore' });
  call(4.3, 'claude', 'Read', 'read', { id: 'x-read-tax', dur: .5, by: 'explore-tax', touch: [file('src/cart/tax.js')] });
  call(4.9, 'claude', 'Grep', 'search', { id: 'x-grep', dur: 1.3, by: 'explore-tax', touch: [dir('src/cart/')] });
  call(6.4, 'claude', 'Read', 'read', { id: 'x-read-discounts', dur: .6, by: 'explore-tax', touch: [file('src/cart/discounts.js')] });
  say(7.4, 'claude', { ev: 'subagent.stop', src: 'hook:SubagentStop', sub: 'explore-tax', type: 'Explore', calls: 3, ms: 3450 });
  call(7.8, 'claude', 'WebFetch', 'fetch', { id: 'c-fetch', dur: 1.6, touch: [{ kind: 'url', op: 'read', url: 'https://docs.example.com/tax/rounding' }] });
  call(8.3, 'claude', 'TodoWrite', 'other', { id: 'c-todo', dur: .2 });
  call(9.6, 'claude', 'WebSearch', 'fetch', { id: 'c-search', dur: 1.5, touch: [{ kind: 'search', op: 'search' }] });
  call(10.2, 'claude', 'Edit', 'edit', { id: 'c-edit-tax', dur: .9, touch: [file(TOTAL, 'write')] });
  call(11.6, 'claude', 'Agent', 'agent', { id: 'c-agent-review', dur: 2.6 });
  say(11.65, 'claude', { ev: 'subagent.start', src: 'hook:SubagentStart', sub: 'review-totals', type: 'Review', parentCall: 'c-agent-review' });
  call(12.0, 'claude', 'Read', 'read', { id: 'r-read-test', dur: .6, by: 'review-totals', touch: [file(TEST)] });
  call(12.8, 'claude', 'Read', 'read', { id: 'r-read-total', dur: .5, by: 'review-totals', touch: [file(TOTAL)] });
  say(14.1, 'claude', { ev: 'subagent.stop', src: 'hook:SubagentStop', sub: 'review-totals', type: 'Review', calls: 2, ms: 2450 });
  say(14.6, 'claude', { ev: 'tool.start', call: 'c-ask', tool: 'AskUserQuestion', class: 'ask' });
  say(14.65, 'claude', { ev: 'wait.start', grade: 'derived', why: 'question', tool: 'AskUserQuestion' });
  say(18.4, 'claude', { ev: 'wait.end', grade: 'derived', src: 'hook:PostToolUse', why: 'question', answer: 'answered' });
  say(18.45, 'claude', { ev: 'tool.end', src: 'hook:PostToolUse', call: 'c-ask', tool: 'AskUserQuestion', ok: true, ms: 3850, msGrade: 'exact' });
  calls.set('c-ask', { who: 'claude', tool: 'AskUserQuestion', by: '', start: 14.6, end: 18.45, ok: true });
  call(18.8, 'claude', 'Edit', 'edit', { id: 'c-edit-round', dur: .8, touch: [file(TOTAL, 'write')] });
  call(19.9, 'claude', 'Write', 'edit', { id: 'c-write-test', dur: .7, touch: [file(TEST, 'write')] });
  call(20.9, 'claude', 'Bash', 'execute', { id: 'c-diffstat', dur: .6 });
  mcp(21.8, 'claude', 'github', 'get_pull_request', { id: 'c-pr-get', dur: 1.1 });
  done(23.4, 'claude', 'p1');
  turn(29.5, 'claude', 'p2');
  call(29.8, 'claude', 'Bash', 'execute', { id: 'c-commit', dur: .8 });
  mcp(31.0, 'claude', 'github', 'create_pull_request', { id: 'c-pr-open', dur: 1.8 });
  done(33.2, 'claude', 'p2');

  // Codex in storefront: a failing test, an approval, a patch to the same test file, a green run.
  begin(1.6, 'codex'); turn(2.0, 'codex', 't1');
  call(2.4, 'codex', 'Bash', 'execute', { id: 'k-scripts', dur: .8 });
  call(5.6, 'codex', 'Bash', 'execute', { id: 'k-test-red', dur: 3.4, ok: false });
  say(11.4, 'codex', { ev: 'wait.start', src: 'hook:PermissionRequest', why: 'permission', tool: 'apply_patch' });
  say(16.5, 'codex', { ev: 'wait.end', grade: 'derived', src: 'hook:PostToolUse', why: 'permission', answer: 'allowed' });
  call(16.7, 'codex', 'apply_patch', 'edit', { id: 'k-patch', dur: .8, touch: [file(TEST, 'write')] });
  call(20.6, 'codex', 'Bash', 'execute', { id: 'k-test-green', dur: 2.6 });
  done(23.8, 'codex', 't1');
  turn(27.0, 'codex', 't2');
  call(27.4, 'codex', 'Bash', 'execute', { id: 'k-suite', dur: 4.0 });
  done(31.8, 'codex', 't2');

  // Grok Build in help-center: the runbook and the issue. Its last turn is interrupted.
  begin(3.0, 'grok'); turn(3.4, 'grok', 'g1');
  call(3.6, 'grok', 'read_file', 'read', { id: 'g-read', dur: .6, touch: [file(RUNBOOK)] });
  mcp(5.2, 'grok', 'github', 'get_issue', { id: 'g-issue', dur: 1.3 });
  call(6.8, 'grok', 'grep', 'search', { id: 'g-grep', dur: 1.0, touch: [dir('docs/')] });
  call(9.9, 'grok', 'list_dir', 'search', { id: 'g-list', dur: .5, touch: [dir('docs/img/')] });
  call(12.5, 'grok', 'search_replace', 'edit', { id: 'g-edit', dur: 1.1, touch: [file(RUNBOOK, 'write')] });
  call(19.0, 'grok', 'run_terminal_command', 'execute', { id: 'g-lint', dur: 2.2 });
  mcp(22.0, 'grok', 'github', 'add_issue_comment', { id: 'g-comment', dur: 1.5 });
  done(24.6, 'grok', 'g1');
  turn(30.5, 'grok', 'g2');
  call(30.8, 'grok', 'read_file', 'read', { id: 'g-read-notes', dur: .5, touch: [file('docs/release-notes.md')] });
  call(31.6, 'grok', 'search_replace', 'edit', { id: 'g-edit-notes', dur: .9, touch: [file('docs/release-notes.md', 'write')] });
  say(33.0, 'grok', { ev: 'turn.end', src: 'hook:StopCancelled', turn: 'g2', outcome: 'interrupted' });

  // Antigravity in mobile-app: the browser, through MCP, then a smoke test.
  begin(4.4, 'anti'); say(4.8, 'anti', { ev: 'turn.start', grade: 'derived', src: 'hook:PreInvocation', turn: 'i1' });
  call(5.0, 'anti', 'view_file', 'read', { id: 'a-view', dur: .6, touch: [file(SMOKE)] });
  mcp(6.2, 'anti', 'browser', 'navigate', { id: 'a-nav', dur: 1.6 });
  mcp(8.0, 'anti', 'browser', 'snapshot', { id: 'a-snap', dur: 1.4 });
  call(10.5, 'anti', 'run_command', 'execute', { id: 'a-smoke-red', dur: 4.6, ok: false });
  mcp(15.8, 'anti', 'browser', 'click', { id: 'a-click', dur: .9 });
  call(24.2, 'anti', 'write_to_file', 'edit', { id: 'a-write', dur: 1.0, touch: [file('e2e/checkout.mobile.spec.ts', 'write')] });
  call(25.4, 'anti', 'run_command', 'execute', { id: 'a-smoke-green', dur: 3.0 });
  say(28.8, 'anti', { ev: 'turn.end', grade: 'derived', src: 'hook:PostInvocation', turn: 'i1', outcome: 'done' });

  // A second Claude Code session opens in mobile-app, does one small job and ends.
  begin(26.0, 'sdk'); turn(26.4, 'sdk', 'p1');
  call(26.6, 'sdk', 'Read', 'read', { id: 's-read', dur: .4, touch: [file('package.json')] });
  call(27.2, 'sdk', 'Bash', 'execute', { id: 's-outdated', dur: 1.8 });
  call(29.2, 'sdk', 'Edit', 'edit', { id: 's-edit', dur: .6, touch: [file('package.json', 'write')] });
  call(30.0, 'sdk', 'Bash', 'execute', { id: 's-test', dur: 3.4 });
  done(33.8, 'sdk', 'p1');
  say(35.2, 'sdk', { ev: 'session.end', src: 'hook:SessionEnd', reason: 'prompt_input_exit' });
  const drops = [{ at: 40.5, who: 'sdk' }];   // the hub lets an ended session linger, then drops it

  timeline.sort((a, b) => a.at - b.at);

  /* ---------- what the inspector reads: conversations, commands, call details, thinking, file history ---------- */

  const talk = {
    claude: [
      [.8, 'user', 'The checkout total is too high on discounted carts. Find out why and fix it.'],
      [3.9, 'assistant', 'I’ve read the total. It adds tax in two places, so I’m sending an Explore subagent to trace where cart.tax is set.'],
      [7.6, 'assistant', 'Found it. discounts.js already stores the calculated tax on the cart, and checkoutTotal adds that stored value a second time. I’m removing the duplicate.'],
      [14.6, 'assistant', 'The review turned up a rounding edge case: a fractional tax gives 1001.16 minor units. One question before I change it.'],
      [18.5, 'user', 'Nearest cent.'],
      [20.8, 'assistant', 'Done. The total adds tax once and rounds to the nearest cent, with a regression test for the fractional case. Codex is running the suite.'],
      [29.5, 'user', 'Tests are green. Open the PR.'],
      [33.0, 'assistant', 'Opened pull request #318, “Fix duplicate tax in checkout total”, with the two edits and the new test.']
    ],
    codex: [
      [2.0, 'user', 'Run the cart tests against the discounted fixture and report what fails.'],
      [5.4, 'assistant', 'The project uses Node’s test runner. Running the focused cart suite now.'],
      [9.2, 'assistant', 'One failure: “applies tax once” expected 1080 and received 1160. The discounted cart is taxed twice.'],
      [11.4, 'assistant', 'I want to add an assertion for the rounding case to the same test file. That needs your approval.'],
      [23.6, 'assistant', 'All six cart tests pass, including the new rounding case.'],
      [27.0, 'user', 'Run the whole suite before the PR.'],
      [31.6, 'assistant', '212 tests, 212 passed, in 3.9 s.']
    ],
    grok: [
      [3.4, 'user', 'Update the checkout runbook with the fix and how to verify it.'],
      [6.6, 'assistant', 'Issue #42 has a reproducible cart and the expected total. The runbook only says “check the order summary”.'],
      [13.8, 'assistant', 'The runbook now lists the cart test, the expected 1080 minor units and the browser check.'],
      [23.7, 'assistant', 'Commented on issue #42 with the test counts and the corrected $10.80 total.'],
      [30.5, 'user', 'Add a line to the release notes too.']
    ],
    anti: [
      [4.8, 'user', 'Open the checkout on a phone viewport and check the displayed total.'],
      [9.6, 'assistant', 'The browser shows subtotal $10.00, tax $0.80 and a total of $11.60. That reproduces the bug.'],
      [15.4, 'assistant', 'The smoke test fails against the current build, as expected. Waiting for the fix to land.'],
      [28.6, 'assistant', 'Both mobile checks pass. The page now shows $10.80 with a single tax line.']
    ],
    sdk: [
      [26.4, 'user', 'Bump the payments SDK to the latest patch release.'],
      [33.6, 'assistant', 'payments-sdk is now 4.2.1. 96 tests pass.']
    ],
    'explore-tax': [
      [3.95, 'user', 'Trace every place that sets or reads cart.tax in src/cart.'],
      [7.3, 'assistant', 'discounts.js line 14 stores cart.tax after applying a coupon. total.js line 21 adds cart.tax again after calling calculateTax. tax.js itself is correct.']
    ],
    'review-totals': [
      [11.65, 'user', 'Review the total and its fixtures for rounding problems.'],
      [14.0, 'assistant', 'A subtotal of 927 at 8 % gives 74.16 in tax and an unrounded total of 1001.16. The total should round to 1001, and there is no test for it.']
    ]
  };
  const thinking = {
    claude: [
      [3.5, 'Two tax terms in one return statement. Either calculateTax is the new path and cart.tax is a leftover, or the reverse. I need to see who writes cart.tax before touching anything.'],
      [7.5, 'Explore confirms it: the coupon path caches the tax on the cart. The fix is one line, but the fixture only covers whole-cent totals. Worth a review pass on rounding.'],
      [14.4, 'Round half up or always down? The docs page describes both and the codebase does not pick one. That is a product decision, so ask.']
    ],
    grok: [[6.4, 'The issue gives a concrete cart. Use its numbers in the runbook so support can reproduce it.']]
  };

  const taxPatch = { oldStart: 18, oldLines: 5, newStart: 18, newLines: 5, lines: [
    ' export function checkoutTotal(cart) {', '   const subtotal = sumLines(cart.lines) - cart.discount;', '   const tax = calculateTax(subtotal, cart.taxRate);',
    '-  return subtotal + tax + cart.tax;', '+  return subtotal + tax;', ' }'] };
  const roundPatch = { oldStart: 18, oldLines: 5, newStart: 18, newLines: 5, lines: [
    ' export function checkoutTotal(cart) {', '   const subtotal = sumLines(cart.lines) - cart.discount;', '   const tax = calculateTax(subtotal, cart.taxRate);',
    '-  return subtotal + tax;', '+  return Math.round(subtotal + tax);', ' }'] };
  const testPatch = { oldStart: 31, oldLines: 2, newStart: 31, newLines: 6, lines: [
    ' });', '', '+test(\'rounds to the nearest cent\', () => {', '+  const cart = { lines: [927], discount: 0, taxRate: 0.08 };', '+  assert.equal(checkoutTotal(cart), 1001);', '+});'] };
  const codexPatch = '*** Begin Patch\n*** Update File: test/cart/total.test.js\n@@ test(\'applies tax once\', () => {\n   assert.equal(checkoutTotal(discountedCart), 1080);\n+  assert.equal(discountedCart.tax, 80);\n });\n*** End Patch';
  const runbookBefore = 'Check the order summary.';
  const runbookAfter = 'Run `node --test test/cart/total.test.js` in storefront.\nThe discounted sample cart must total 1080 minor units ($10.80).\nOpen the checkout on a phone viewport and compare the summary.';
  const RED = '▶ checkoutTotal\n  ✔ sums the lines (1.2ms)\n  ✔ applies a coupon (0.4ms)\n  ✖ applies tax once (0.9ms)\n    AssertionError: expected 1080, received 1160\n        at TestContext.<anonymous> (test/cart/total.test.js:27:12)\n  ✔ ignores an empty cart (0.2ms)\nℹ tests 5\nℹ pass 4\nℹ fail 1';
  const GREEN = '▶ checkoutTotal\n  ✔ sums the lines (1.1ms)\n  ✔ applies a coupon (0.4ms)\n  ✔ applies tax once (0.5ms)\n  ✔ rounds to the nearest cent (0.3ms)\n  ✔ ignores an empty cart (0.2ms)\n  ✔ keeps the stored tax in step (0.2ms)\nℹ tests 6\nℹ pass 6\nℹ fail 0';
  const question = { question: 'A fractional tax gives 1001.16. How should the total round?', header: 'Rounding',
    options: [{ label: 'Nearest cent (Recommended)' }, { label: 'Always round down' }, { label: 'Leave it unrounded' }] };

  /** What the provider would have recorded for one call: the fields lib/inspection.js turns into the inspector's sections. */
  const recorded = {
    'c-read-total': { input: { file_path: TOTAL }, output: 'export function checkoutTotal(cart) {\n  const subtotal = sumLines(cart.lines) - cart.discount;\n  const tax = calculateTax(subtotal, cart.taxRate);\n  return subtotal + tax + cart.tax;\n}' },
    'c-grep': { input: { pattern: 'cart\\.tax', path: 'src/cart' }, output: 'src/cart/total.js:21:  return subtotal + tax + cart.tax;\nsrc/cart/discounts.js:14:  cart.tax = calculateTax(subtotal, cart.taxRate);' },
    'c-glob': { input: { pattern: 'test/**/total*.js' }, output: 'test/cart/total.test.js' },
    'c-agent-explore': { input: { description: 'Trace cart.tax', subagent_type: 'Explore', prompt: 'Trace every place that sets or reads cart.tax in src/cart.' }, output: 'discounts.js stores cart.tax; total.js adds it again.' },
    'x-read-tax': { input: { file_path: 'src/cart/tax.js' }, output: 'export function calculateTax(amount, rate) {\n  return amount * rate;\n}' },
    'x-grep': { input: { pattern: 'cart\\.tax\\s*=', path: 'src/cart' }, output: 'src/cart/discounts.js:14:  cart.tax = calculateTax(subtotal, cart.taxRate);' },
    'x-read-discounts': { input: { file_path: 'src/cart/discounts.js', offset: 10, limit: 8 }, output: 'export function applyCoupon(cart, code) {\n  cart.discount = lookup(code).amount;\n  const subtotal = sumLines(cart.lines) - cart.discount;\n  cart.tax = calculateTax(subtotal, cart.taxRate);\n  return cart;\n}' },
    'c-fetch': { input: { url: 'https://docs.example.com/tax/rounding', prompt: 'How should a tax amount be rounded?' }, output: 'Round the final total, not each line, to the smallest currency unit. Half rounds up.' },
    'c-todo': { input: { todos: '1. Remove the duplicate tax  2. Check rounding  3. Add a regression test' }, output: 'Todos updated.' },
    'c-search': { input: { query: 'round order total to minor units half up tax' }, output: 'Three results on rounding totals to the smallest currency unit.', native: { results: [
      { title: 'Rounding totals and tax', url: 'https://docs.example.com/tax/rounding', snippet: 'Round once, at the end, to the smallest currency unit.' },
      { title: 'Minor units by currency', url: 'https://docs.example.com/money/minor-units', snippet: 'Most currencies use two decimal places; a few use none or three.' },
      { title: 'Why totals drift by a cent', url: 'https://example.org/blog/rounding-drift', snippet: 'Rounding each line separately is the usual cause.' }] } },
    'c-edit-tax': { input: { file_path: TOTAL, old_string: '  return subtotal + tax + cart.tax;', new_string: '  return subtotal + tax;' }, output: 'The file src/cart/total.js has been updated.', native: { filePath: TOTAL, structuredPatch: [taxPatch] } },
    'c-agent-review': { input: { description: 'Review rounding', subagent_type: 'Review', prompt: 'Review the total and its fixtures for rounding problems.' }, output: 'Fractional tax is not rounded. No test covers it.' },
    'r-read-test': { input: { file_path: TEST }, output: 'const discountedCart = { lines: [1200], discount: 200, taxRate: 0.08 };\n\ntest(\'applies tax once\', () => {\n  assert.equal(checkoutTotal(discountedCart), 1080);\n});' },
    'r-read-total': { input: { file_path: TOTAL }, output: 'export function checkoutTotal(cart) {\n  const subtotal = sumLines(cart.lines) - cart.discount;\n  const tax = calculateTax(subtotal, cart.taxRate);\n  return subtotal + tax;\n}' },
    'c-ask': { input: { questions: [question] }, output: 'Nearest cent (Recommended)', native: { answers: { [question.question]: 'Nearest cent (Recommended)' } } },
    'c-edit-round': { input: { file_path: TOTAL, old_string: '  return subtotal + tax;', new_string: '  return Math.round(subtotal + tax);' }, output: 'The file src/cart/total.js has been updated.', native: { filePath: TOTAL, structuredPatch: [roundPatch] } },
    'c-write-test': { input: { file_path: TEST, old_string: '});', new_string: '});\n\ntest(\'rounds to the nearest cent\', () => { … });' }, output: 'The file test/cart/total.test.js has been updated.', native: { filePath: TEST, structuredPatch: [testPatch] } },
    'c-diffstat': { shell: true, command: 'git diff --stat', output: ' src/cart/total.js       | 2 +-\n test/cart/total.test.js | 5 +++++\n 2 files changed, 6 insertions(+), 1 deletion(-)' },
    'c-pr-get': { input: { owner: 'demo', repo: 'storefront', pull_number: 317 }, output: '#317 “Coupon rounding” is merged. No open pull request touches src/cart/total.js.' },
    'c-commit': { shell: true, command: 'git commit -am "Fix duplicate tax in checkout total"', output: '[fix/checkout-total 4c1d9e2] Fix duplicate tax in checkout total\n 2 files changed, 6 insertions(+), 1 deletion(-)' },
    'c-pr-open': { input: { owner: 'demo', repo: 'storefront', title: 'Fix duplicate tax in checkout total', head: 'fix/checkout-total', base: 'main' }, output: 'Created pull request #318.' },
    'k-scripts': { shell: true, command: 'node -p "require(\'./package.json\').scripts.test"', output: 'node --test' },
    'k-test-red': { shell: true, command: 'node --test test/cart/total.test.js', output: RED },
    'k-patch': { input: codexPatch, output: 'Success. Updated the following files:\nM test/cart/total.test.js' },
    'k-test-green': { shell: true, command: 'node --test test/cart/total.test.js', output: GREEN },
    'k-suite': { shell: true, command: 'npm test', output: '> storefront@2.8.0 test\n> node --test\n\nℹ tests 212\nℹ suites 31\nℹ pass 212\nℹ fail 0\nℹ duration_ms 3912' },
    'g-read': { input: { path: RUNBOOK }, output: '## Verify checkout\n' + runbookBefore },
    'g-issue': { input: { owner: 'demo', repo: 'storefront', issue_number: 42 }, output: '#42 Discounted cart is taxed twice\nSample cart: subtotal $10.00, tax $0.80, observed total $11.60. Expected $10.80.' },
    'g-grep': { input: { pattern: 'checkout', path: 'docs/' }, output: 'docs/checkout-runbook.md:8:## Verify checkout\ndocs/release-notes.md:3:- Checkout: coupon rounding' },
    'g-list': { input: { path: 'docs/img/' }, output: 'checkout-summary.png\ncheckout-mobile.png' },
    'g-edit': { input: { file_path: RUNBOOK, old_string: runbookBefore, new_string: runbookAfter }, output: 'Applied 1 replacement.' },
    'g-lint': { shell: true, command: 'npm run docs:lint', output: '> help-center@1.4.0 docs:lint\n> markdownlint docs\n\n14 files checked, 0 problems.' },
    'g-comment': { input: { owner: 'demo', repo: 'storefront', issue_number: 42, body: 'Fixed in #318. Cart tests 6/6, mobile smoke 2/2. The sample cart now totals $10.80.' }, output: 'Comment added to #42.' },
    'g-read-notes': { input: { path: 'docs/release-notes.md' }, output: '## Unreleased\n- Checkout: coupon rounding' },
    'g-edit-notes': { input: { file_path: 'docs/release-notes.md', old_string: '- Checkout: coupon rounding', new_string: '- Checkout: coupon rounding\n- Checkout: discounted carts are taxed once' }, output: 'Applied 1 replacement.' },
    'a-view': { input: { AbsolutePath: SMOKE }, output: 'test(\'checkout shows the right total\', async ({ page }) => {\n  await page.goto(\'/checkout?cart=discounted\');\n  await expect(page.getByTestId(\'total\')).toHaveText(\'$10.80\');\n});' },
    'a-nav': { input: { url: 'http://localhost:4173/checkout?cart=discounted', viewport: '390x844' }, output: '200 OK. Cart summary is visible.' },
    'a-snap': { input: { selector: '[data-testid="summary"]', format: 'text' }, output: 'Subtotal $10.00\nTax $0.80\nTotal $11.60' },
    'a-smoke-red': { shell: true, command: 'npx playwright test e2e/checkout.spec.ts --project=mobile', output: 'Running 2 tests using 1 worker\n\n  ✘ checkout shows the right total (2.1s)\n    Expected: "$10.80"\n    Received: "$11.60"\n  ✓ checkout shows one tax line (1.4s)\n\n  1 failed, 1 passed (4.4s)' },
    'a-click': { input: { selector: 'button[name="refresh-cart"]' }, output: 'Clicked. The summary reloaded.' },
    'a-write': { input: { TargetFile: 'e2e/checkout.mobile.spec.ts', CodeContent: 'test(\'mobile checkout rounds to the cent\', async ({ page }) => {\n  await page.goto(\'/checkout?cart=fractional\');\n  await expect(page.getByTestId(\'total\')).toHaveText(\'$10.01\');\n});' }, output: 'Created e2e/checkout.mobile.spec.ts.' },
    'a-smoke-green': { shell: true, command: 'npx playwright test e2e --project=mobile', output: 'Running 3 tests using 1 worker\n\n  ✓ checkout shows the right total (1.9s)\n  ✓ checkout shows one tax line (1.3s)\n  ✓ mobile checkout rounds to the cent (1.1s)\n\n  3 passed (4.6s)' },
    's-read': { input: { file_path: 'package.json' }, output: '"dependencies": {\n  "payments-sdk": "4.2.0"\n}' },
    's-outdated': { shell: true, command: 'npm outdated payments-sdk', output: 'Package       Current  Wanted  Latest\npayments-sdk    4.2.0   4.2.1   4.2.1' },
    's-edit': { input: { file_path: 'package.json', old_string: '"payments-sdk": "4.2.0"', new_string: '"payments-sdk": "4.2.1"' }, output: 'The file package.json has been updated.', native: { filePath: 'package.json', structuredPatch: [{ oldStart: 12, oldLines: 1, newStart: 12, newLines: 1, lines: ['-    "payments-sdk": "4.2.0"', '+    "payments-sdk": "4.2.1"'] }] } },
    's-test': { shell: true, command: 'npm test', output: 'ℹ tests 96\nℹ pass 96\nℹ fail 0' }
  };
  /** The edits behind each file node's "Edit history": [session, path] -> the calls that wrote it. */
  const edits = [
    { who: 'claude', path: TOTAL, call: 'c-edit-tax', label: 'Edited', diff: hunk(taxPatch) },
    { who: 'claude', path: TOTAL, call: 'c-edit-round', label: 'Edited', diff: hunk(roundPatch) },
    { who: 'claude', path: TEST, call: 'c-write-test', label: 'Edited', diff: hunk(testPatch) },
    { who: 'codex', path: TEST, call: 'k-patch', label: 'Edited', diff: '@@ test(\'applies tax once\', () => {\n   assert.equal(checkoutTotal(discountedCart), 1080);\n+  assert.equal(discountedCart.tax, 80);\n });' },
    { who: 'grok', path: RUNBOOK, call: 'g-edit', label: 'Edited', diff: '@@ -8,2 +8,4 @@\n ## Verify checkout\n-' + runbookBefore + '\n+' + runbookAfter.split('\n').join('\n+') },
    { who: 'grok', path: 'docs/release-notes.md', call: 'g-edit-notes', label: 'Edited', diff: '@@ -2,2 +2,3 @@\n ## Unreleased\n - Checkout: coupon rounding\n+- Checkout: discounted carts are taxed once' },
    { who: 'anti', path: 'e2e/checkout.mobile.spec.ts', call: 'a-write', label: 'Written', diff: '@@ -0,0 +1,4 @@\n+test(\'mobile checkout rounds to the cent\', async ({ page }) => {\n+  await page.goto(\'/checkout?cart=fractional\');\n+  await expect(page.getByTestId(\'total\')).toHaveText(\'$10.01\');\n+});' },
    { who: 'sdk', path: 'package.json', call: 's-edit', label: 'Edited', diff: '@@ -12,1 +12,1 @@\n-    "payments-sdk": "4.2.0"\n+    "payments-sdk": "4.2.1"' }
  ];
  function hunk(h) { return '@@ -' + h.oldStart + ',' + h.oldLines + ' +' + h.newStart + ',' + h.newLines + ' @@\n' + h.lines.join('\n'); }

  /* ---------- the tour: a moment of the story, what is selected, and which readout is open ---------- */

  const resourceId = (who, path) => 'r:' + key(who) + ':file:' + path;
  const chapters = [
    { key: 'overview', at: 9.4, wide: true },
    { key: 'calls', at: 10.75, node: agentId('claude'), tab: 'tools' },
    { key: 'conversation', at: 21.2, node: agentId('claude'), tab: 'conversation', thinking: true },
    { key: 'terminal', at: 9.6, node: agentId('codex'), tab: 'terminal' },
    { key: 'needs', at: 15.6, node: agentId('codex'), tab: 'conversation' },
    { key: 'question', at: 15.8, node: agentId('claude'), tab: 'tools' },
    { key: 'subagent', at: 13.4, node: subId('claude', 'review-totals'), tab: 'conversation' },
    { key: 'diff', at: 20.2, node: resourceId('claude', TOTAL) },
    { key: 'clash', at: 20.75, node: resourceId('codex', TEST), pair: [agentId('claude'), agentId('codex')] },
    { key: 'mcp', at: 8.9, find: m => [...m.nodes.values()].find(n => n.cls === 'mcp' && n.server === 'browser')?.id },
    { key: 'search', at: 11.3, find: m => [...m.nodes.values()].find(n => n.cls === 'tool' && n.tool === 'WebSearch')?.id },
    { key: 'isolate', at: 20.2, node: agentId('claude'), tab: 'conversation', isolate: true },
    { key: 'separate', at: 20.2, wide: true, spread: true }
  ];

  return { WS, WHO, DURATION, timeline, drops, calls, talk, thinking, recorded, edits, chapters, key, agentId, subId, resourceId };
})();
