// Another extension (a password manager, autofill tool or writing assistant)
// adds its own frame to a form field. Chrome then detaches the AutoJob
// debugger from the tab although the tab stays open. Jev attaches the tab
// again: Playwright gets a fresh page for the same target, and the form keeps
// what was already typed.
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import http from 'node:http';
import {createRequire} from 'node:module';
import os from 'node:os';
import path from 'node:path';
import {ExtensionRelay} from '../app/jev/extension.mjs';
import {extensionPath} from './jev-extension-fixture.mjs';
const require = createRequire(import.meta.url),
  {chromium} = createRequire(require.resolve('@playwright/mcp/package.json'))('playwright');

const server = http.createServer((req, res) => {
  res.setHeader('Content-Type', 'text/html');
  res.end(
    '<form><input id="first" name="first"><input id="email" name="email">' +
      '<input id="note" name="note"></form>',
  );
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const directory = await mkdtemp(path.join(os.tmpdir(), 'jev-reattach-test-'));
// The other extension shows its own frame under a focused field, as inline
// password and autofill menus do.
const other = path.join(directory, 'other-extension');
await mkdir(other, {recursive: true});
await writeFile(
  path.join(other, 'manifest.json'),
  JSON.stringify({
    manifest_version: 3,
    name: 'Inline menu',
    version: '1.0.0',
    content_scripts: [{matches: ['http://127.0.0.1/*'], js: ['menu.js']}],
    web_accessible_resources: [{resources: ['menu.html'], matches: ['http://127.0.0.1/*']}],
  }),
);
await writeFile(path.join(other, 'menu.html'), '<p>menu</p>');
await writeFile(
  path.join(other, 'menu.js'),
  // Once per field: #email shows a menu that closes after a moment, #note
  // one that stays.
  `const shown = new Set();
  document.addEventListener('focusin', (event) => {
    const id = event.target.id;
    if (!['email', 'note'].includes(id) || shown.has(id)) return;
    shown.add(id);
    const frame = document.createElement('iframe');
    frame.src = chrome.runtime.getURL('menu.html');
    document.body.append(frame);
    if (id === 'email') setTimeout(() => frame.remove(), 1500);
  });`,
);
const context = await chromium.launchPersistentContext(path.join(directory, 'profile'), {
  channel: 'chromium',
  ...(process.env.JEV_TEST_CHROME ? {executablePath: process.env.JEV_TEST_CHROME} : {}),
  headless: true,
  args: [
    `--disable-extensions-except=${extensionPath},${other}`,
    `--load-extension=${extensionPath},${other}`,
  ],
});
const relay = await ExtensionRelay.listen();
let browser;
try {
  const transport = await relay.connect({
    open: async (url) => {
      const page = await context.newPage();
      await page.goto(url).catch(() => {});
    },
  });
  const lost = [],
    reattached = [];
  transport.onTargetLost = (id, info) => lost.push([id, info]);
  transport.onTargetReattached = (id) => reattached.push(id);
  browser = await chromium.connectOverCDP(transport, {timeout: 30000, noDefaults: true});
  const jev = browser.contexts()[0];
  const pageUrl = `http://127.0.0.1:${server.address().port}/`;
  const page = await jev.newPage();
  await page.goto(pageUrl);
  const targetId = [...transport.owned].at(-1);
  // A background tab does not render; the app selects the tab it works in.
  await transport.activate(targetId);
  await page.fill('#first', 'Ada');
  const next = jev.waitForEvent('page', {timeout: 30000});
  // Focusing the second field shows the other extension's frame; Chrome
  // detaches the debugger and refuses it until the menu closes.
  await page.focus('#email').catch(() => {});
  const again = await next;
  assert.ok(page.isClosed(), 'Chrome detached the debugger when the other frame appeared');
  assert.deepEqual(lost, [], JSON.stringify(lost));
  assert.deepEqual(reattached, [targetId], 'the open tab was attached again');
  await again.waitForLoadState();
  assert.equal(await again.evaluate(() => location.href), pageUrl);
  assert.equal(await again.inputValue('#first'), 'Ada', 'what was typed stays in the form');
  await again.fill('#email', 'ada@example.test');
  assert.equal(await again.inputValue('#email'), 'ada@example.test');
  // A frame that stays: Chrome keeps refusing, and the tab is reported as
  // blocked rather than closed.
  transport.reattachTries = 3;
  await again.focus('#note').catch(() => {});
  for (let i = 0; i < 100 && !lost.length; i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal(lost.length, 1);
  assert.equal(lost[0][0], targetId);
  assert.equal(lost[0][1].blocked, true, JSON.stringify(lost));
  assert.match(lost[0][1].error, /chrome-extension/);
  console.log('PASS smoke-jev-reattach');
} finally {
  await browser?.close().catch(() => {});
  relay.close();
  await context.close().catch(() => {});
  server.close();
  await rm(directory, {recursive: true, force: true}).catch(() => {});
}
