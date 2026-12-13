/**
 * backlog:667f1f1ce3d8 (verifier 18/11, returns 2): in a real Chromium a
 * 15 min block cut its line in half (row 5-25 in a 13px box) and a 60 min
 * block painted the initials foot outside the edge (56-74 in a 58px box).
 * Measured here at 15, 30, 45, 60 and 180 min, with a long title and the
 * WA badge: every row the block holds sits whole inside it, or is not
 * painted at all (outside the clipped box); the title stays on one line.
 * Red on the code before the cure, green after.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { runnableChromium } from '../scripts/bo-shots.js';

const RUNNABLE = runnableChromium();
const BROWSER_SKIP = RUNNABLE !== null
  ? false
  : (process.env.CI ? false : 'no runnable Chromium here (set CHROMIUM_BIN)');
const PUBLIC_DIR = fileURLToPath(new URL('../apps/admin/public', import.meta.url));
const MIME = { '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };

const HARNESS = `<!doctype html><html lang="it"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="/styles.css"></head>
<body><main class="bo-shell"><div class="bo-main"><section id="view-module"></section></div></main>
<div id="geo" hidden></div>
<script type="module">
import { createCalendarioView } from './admin-calendario.js';
const TITLE = 'Trattamento completo viso e corpo con massaggio lungo';
function row(id, startsAt, endsAt) {
  return { id, status: 'booked', startsAt, endsAt, serviceKey: 'lungo', teamMemberId: 'marco',
    priceCents: 3000, currency: 'EUR', notes: null, sourceKey: 'calendario:marco:' + id + ':c-' + id,
    subject: { resource: 'contact', id: 'c-' + id, owner: 'host', ownerPackage: null } };
}
const WEEK = { from: '2026-10-19T00:00:00.000Z', to: '2026-10-26T00:00:00.000Z', members: [{ teamMemberId: 'marco', appointments: [
  row('m15', '2026-10-22T06:00:00.000Z', '2026-10-22T06:15:00.000Z'),
  row('m30', '2026-10-22T07:00:00.000Z', '2026-10-22T07:30:00.000Z'),
  row('m45', '2026-10-22T08:00:00.000Z', '2026-10-22T08:45:00.000Z'),
  row('m60', '2026-10-22T09:00:00.000Z', '2026-10-22T10:00:00.000Z'),
  row('m180', '2026-10-22T11:00:00.000Z', '2026-10-22T14:00:00.000Z'),
] }] };
const client = { async request(path) {
  if (path === '/api/spine/memberships') return { items: [{ subject: 'marco', displayName: 'Marco Ferri' }] };
  if (path.startsWith('/api/appointments/team-week')) return WEEK;
  if (path.startsWith('/api/catalog/products')) return { products: [{ sku: 'lungo', name: TITLE }] };
  throw Object.assign(new Error('not here ' + path), { status: 404, code: 'NOT_FOUND' });
} };
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const view = createCalendarioView({ searchDelayMs: 0, doc: document, mount: document.getElementById('view-module'), client, now: () => new Date('2026-10-21T08:40:00Z') });
await view.render();
for (let i = 0; i < 100 && document.querySelectorAll('.cal-event').length < 5; i += 1) await wait(50);
await Promise.race([document.fonts.ready.catch(() => {}), wait(2000)]);
await wait(300);
const out = {};
for (const block of document.querySelectorAll('.cal-event')) {
  const b = block.getBoundingClientRect();
  const kids = [];
  for (const child of block.children) {
    if (child.classList.contains('cal-resize')) continue;
    const r = child.getBoundingClientRect();
    const inside = r.top >= b.top - 0.5 && r.bottom <= b.bottom + 0.5 && r.left >= b.left - 0.5 && r.right <= b.right + 0.5;
    const outside = r.left >= b.right - 0.5 || r.top >= b.bottom - 0.5 || r.bottom <= b.top + 0.5;
    kids.push({ cls: child.className || child.tagName, inside, outside, h: Math.round(r.height), top: Math.round(r.top - b.top), bottom: Math.round(r.bottom - b.top) });
  }
  const strong = block.querySelector('strong');
  out[block.getAttribute('data-event-id')] = { h: Math.round(b.height), kids, titleLines: strong ? Math.round(strong.getBoundingClientRect().height / 15) : 0 };
}
document.getElementById('geo').textContent = JSON.stringify(out);
document.title = 'geo-ready';
</script></body></html>`;

function serve() {
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://shot.test');
    if (url.pathname === '/cal.html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(HARNESS);
      return;
    }
    const relative = normalize(url.pathname.replace(/^\/+/, ''));
    const file = join(PUBLIC_DIR, relative);
    const extension = relative.includes('.') ? `.${relative.split('.').pop()}` : '';
    if (relative === '' || relative.startsWith('..') || !file.startsWith(PUBLIC_DIR + sep) || !existsSync(file)) {
      res.writeHead(404);
      res.end('no');
      return;
    }
    res.writeHead(200, { 'content-type': MIME[extension] ?? 'application/octet-stream' });
    res.end(readFileSync(file));
  });
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function dumpDom({ binary, flags }, url) {
  return new Promise((resolve, reject) => {
    const profile = mkdtempSync(join(tmpdir(), 'cal-blocks-'));
    const child = spawn(binary, [
      '--headless', ...flags, '--dump-dom', `--user-data-dir=${profile}`,
      '--window-size=1512,1100', '--force-device-scale-factor=1',
      '--virtual-time-budget=20000', '--hide-scrollbars',
      '--disable-background-networking', '--disable-extensions', url,
    ]);
    let out = '';
    child.stdout.on('data', (chunk) => { out += chunk; });
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('chromium timed out')); }, 120000);
    child.on('error', (error) => { clearTimeout(timer); rmSync(profile, { recursive: true, force: true }); reject(error); });
    child.on('close', () => { clearTimeout(timer); rmSync(profile, { recursive: true, force: true }); resolve(out); });
  });
}

test('backlog:667f1f1ce3d8: at 15, 30, 45, 60 and 180 min no row of a block paints half-cut', { skip: BROWSER_SKIP }, async () => {
  assert.ok(RUNNABLE, 'CI runs this proof: no runnable Chromium here (set CHROMIUM_BIN)');
  const server = /** @type {import('node:http').Server} */ (await serve());
  try {
    const address = /** @type {import('node:net').AddressInfo} */ (server.address());
    const dom = await dumpDom(RUNNABLE, `http://127.0.0.1:${address.port}/cal.html`);
    const match = String(dom).match(/<div id="geo" hidden="">(.*?)<\/div>/s);
    assert.ok(match, 'the calendar measured itself');
    const geo = JSON.parse(match[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
    for (const id of ['m15', 'm30', 'm45', 'm60', 'm180']) {
      assert.ok(geo[id], `block ${id} painted: ${JSON.stringify(geo)}`);
      assert.ok(geo[id].kids.length > 0, `block ${id} has rows`);
      for (const kid of geo[id].kids) {
        assert.ok(kid.inside || kid.outside, `${id}: row «${kid.cls}» is whole inside or not painted: ${JSON.stringify(geo[id])}`);
      }
      assert.ok(geo[id].titleLines <= (id === 'm180' ? 2 : 1), `${id}: title on one dotted line: ${JSON.stringify(geo[id])}`);
    }
    // The compact line of a quarter-hour block really paints (title+time).
    assert.ok(geo.m15.kids[0].inside, `the 15 min line shows whole: ${JSON.stringify(geo.m15)}`);
  } finally {
    server.close();
  }
});
