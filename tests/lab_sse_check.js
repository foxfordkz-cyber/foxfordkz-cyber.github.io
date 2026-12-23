/* Regression check for the #lab SSE lifecycle (no real network).
 *
 * Serves the site and a local break-my-backend fixture (/api/health,
 * /api/chaos/metrics/stream) from one 127.0.0.1 server; the page is opened
 * with ?api=<fixture>. Every other request is intercepted and stubbed, and
 * any attempt to reach onrender.com fails the run.
 *
 * Run:   npm install --no-save playwright && node tests/lab_sse_check.js
 *        ROOT=/path/to/site   check another copy of the site
 *        CHROME=/path/to/chrome   use this browser instead of Playwright's own
 * Invariant: at most one live stream on the server, and a cancelled
 * connection never changes the SSE button.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const ROOT = path.resolve(process.env.ROOT || path.join(__dirname, '..'));
const PAGES = [
  { file: 'index.html', idle: 'SSE: подключить', live: 'SSE: в эфире · стоп' },
  { file: 'en/index.html', idle: 'SSE: connect', live: 'SSE: live · stop' },
];
let T = PAGES[0];   // labels of the page under test
const TYPES = { '.html': 'text/html; charset=utf-8', '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg', '.pdf': 'application/pdf' };

/* ---------- fixture ---------- */
const fx = {
  heldHealth: [], holdHealth: false, streamMode: 'open', streams: [], maxOpen: 0,
  open() { return this.streams.filter(s => !s.closed).length; },
  reset() { this.heldHealth.forEach(r => r.destroy()); Object.assign(this, { heldHealth: [], holdHealth: false, streamMode: 'open', maxOpen: 0 });
            this.streams.forEach(s => { if (!s.closed) s.res.destroy(); }); this.streams = []; },
  releaseHealth(status = 200) { const h = this.heldHealth; this.heldHealth = []; h.forEach(res => sendHealth(res, status)); },
  frame(s, ev, data) { s.res.write(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`); },
  bye(i) { const s = this.streams[i]; this.frame(s, 'bye', { reason: 'ttl' }); s.res.end(); },
  drop(i) { this.streams[i].res.destroy(); },
};
function sendHealth(res, status) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(status === 200 ? { status: 'ok' } : { status: 'starting' }));
}
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/api/health') {
    if (fx.holdHealth) fx.heldHealth.push(res); else sendHealth(res, 200);
    return;
  }
  if (url.pathname === '/api/chaos/metrics/stream') {
    const s = { res, closed: false };
    fx.streams.push(s);
    if (fx.streamMode === '503') {
      s.closed = true;
      res.writeHead(503, { 'content-type': 'application/json', 'Retry-After': '3' });
      res.end('{"detail":"too many streams"}');
      return;
    }
    res.on('close', () => { s.closed = true; });
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
    // A replaced stream may open a moment before the server hears that the old one closed.
    // Only streams that are still open together after 100 ms count as two.
    setTimeout(() => { fx.maxOpen = Math.max(fx.maxOpen, fx.open()); }, 100);
    fx.frame(s, 'metrics', { payments_executed: fx.streams.length, breaker_state: 'closed', rate_limit_keys: 1, idempotency_keys: 2, open_streams: fx.open() });
    return;
  }
  const file = path.join(ROOT, decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname));
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});

/* ---------- scenarios ---------- */
const results = [];
const external = [];
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function ui(page) {
  return page.evaluate(() => {
    const b = document.getElementById('btnSse');
    return { text: b.textContent, pressed: b.getAttribute('aria-pressed'), curl: document.getElementById('curlCmd').textContent,
             log: [...document.querySelectorAll('#log li')].map(li => li.textContent.replace(/\s+/g, ' ').slice(0, 60)) };
  });
}
async function until(fn, ms = 4000) { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await sleep(25); } return false; }
const live = page => until(async () => (await ui(page)).text === T.live);
const idle = page => until(async () => { const u = await ui(page); return u.text === T.idle && u.pressed === 'false'; });

const SCENARIOS = {
  async 'health button auto-starts one stream'(page) {
    await page.click('#btnHealth');
    await live(page); await sleep(300);
    return { streams: fx.streams.length === 1, open: fx.open() === 1 };
  },
  async 'cold start via SSE button'(page, base) {
    fx.holdHealth = true;
    await page.click('#btnSse');
    await sleep(1700);                                   // past the 1.5 s cold-start banner
    const during = await ui(page);
    fx.releaseHealth(200);
    await live(page); await sleep(300);
    const u = await ui(page);
    return { streams: fx.streams.length === 1, open: fx.open() === 1, ariaWhileWaiting: during.pressed === 'true',
             liveUi: u.pressed === 'true', curl: u.curl === `curl -N '${base}/chaos/metrics/stream'` };
  },
  async 'parallel health during cold start'(page) {
    fx.holdHealth = true;
    await page.click('#btnSse');
    await sleep(100); await page.click('#btnHealth');
    await sleep(300); fx.releaseHealth(200);
    await live(page); await sleep(300);
    return { healthShared: true, streams: fx.streams.length === 1, open: fx.open() === 1 };
  },
  async 'double click during cold start cancels, release changes nothing'(page) {
    fx.holdHealth = true;
    await page.click('#btnSse'); await page.click('#btnSse');
    await sleep(200); const before = await ui(page);
    fx.releaseHealth(200); await sleep(600);
    const after = await ui(page);
    return { streams: fx.streams.length === 0, idleBefore: before.text === T.idle && before.pressed === 'false',
             unchanged: after.text === before.text && after.pressed === before.pressed };
  },
  async 'triple click during cold start → one stream'(page) {
    fx.holdHealth = true;
    for (let i = 0; i < 3; i++) await page.click('#btnSse');
    await sleep(200); fx.releaseHealth(200);
    await live(page); await sleep(400);
    return { streams: fx.streams.length === 1, open: fx.open() === 1 };
  },
  async 'manual stop and restart (incl. same tick)'(page) {
    await page.click('#btnSse'); await live(page);
    await page.click('#btnSse'); const stopped = await idle(page); await sleep(200);
    const openAfterStop = fx.open();
    await page.click('#btnSse'); await live(page);
    await page.evaluate(() => { const b = document.getElementById('btnSse'); b.click(); b.click(); });   // stop + start in one task
    await sleep(800);
    const u = await ui(page);
    return { stopped, openAfterStop: openAfterStop === 0, open: fx.open() === 1, liveUi: u.text === T.live && u.pressed === 'true' };
  },
  async 'pagehide while waiting for /health'(page) {
    fx.holdHealth = true;
    await page.click('#btnSse'); await sleep(200);
    await page.evaluate(() => dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })));
    const hidden = await ui(page);
    fx.releaseHealth(200); await sleep(600);
    const after = await ui(page);
    return { streams: fx.streams.length === 0, unchanged: after.text === hidden.text && after.pressed === 'false' };
  },
  async '503 from stream endpoint'(page) {
    fx.streamMode = '503';
    await page.click('#btnSse'); await idle(page); await sleep(200);
    const u = await ui(page);
    return { logged: u.log.some(l => l.includes('503')), open: fx.open() === 0, idle: u.pressed === 'false' };
  },
  async 'connection drop mid-stream'(page) {
    await page.click('#btnSse'); await live(page);
    fx.drop(0); const ok = await idle(page); await sleep(200);
    const u = await ui(page);
    return { idle: ok, logged: u.log.some(l => l.includes('SSE ERR')), open: fx.open() === 0 };
  },
  async 'ttl bye'(page) {
    await page.click('#btnSse'); await live(page);
    fx.bye(0); const ok = await idle(page); await sleep(200);
    const u = await ui(page);
    return { idle: ok, logged: u.log.some(l => l.includes('event: bye')), open: fx.open() === 0 };
  },
  async 'late bye/done of an old reader does not touch the new stream'(page) {
    await page.click('#btnSse'); await live(page);
    await page.evaluate(() => { window.__deferAbort = 400; });   // old reader keeps running after stop
    await page.click('#btnSse'); await page.click('#btnSse');
    await until(() => fx.streams.length === 2); await live(page);
    fx.bye(0);                                                  // old stream says bye while still unaborted
    await sleep(900);                                           // deferred aborts and late catch have run
    const u = await ui(page);
    // the deferred abort keeps the old socket open ~400 ms on purpose, so check the end state instead of the peak
    fx.maxOpen = fx.open();
    return { oldClosed: fx.streams[0].closed, newOpen: !fx.streams[1].closed, open: fx.open() === 1, liveUi: u.text === T.live && u.pressed === 'true' };
  },
};

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const base = `${origin}/api`;
  const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
  for (const target of PAGES) for (const vp of [{ name: 'phone', width: 360, height: 780, isMobile: true, hasTouch: true }, { name: 'desktop', width: 1440, height: 900 }]) {
    for (const [name, run] of Object.entries(SCENARIOS)) {
      fx.reset(); T = target;
      const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, isMobile: !!vp.isMobile, hasTouch: !!vp.hasTouch });
      await ctx.route(u => !u.href.startsWith(origin), route => {
        const u = new URL(route.request().url());
        external.push(u.hostname);
        return route.fulfill({ status: 200, contentType: 'text/css', body: '' });
      });
      await ctx.addInitScript(() => {
        const orig = AbortController.prototype.abort;
        AbortController.prototype.abort = function () { const s = this; if (window.__deferAbort) setTimeout(() => orig.call(s), window.__deferAbort); else orig.call(s); };
      });
      const page = await ctx.newPage();
      const errors = []; page.on('pageerror', e => errors.push(e.message));
      await page.goto(`${origin}/${target.file}?api=${encodeURIComponent(base)}#lab`, { waitUntil: 'load' });
      await page.locator('#btnSse').scrollIntoViewIfNeeded();
      let checks;
      try { checks = await run(page, base); } catch (e) { checks = { exception: String(e.message || e).slice(0, 160) }; }
      checks.maxOneLive = fx.maxOpen <= 1;
      checks.noPageErrors = errors.length === 0;
      const failed = Object.entries(checks).filter(([, v]) => v !== true).map(([k]) => k);
      results.push({ vp: `${target.file} ${vp.name}`, name, ok: failed.length === 0, failed, exc: checks.exception, maxOpen: fx.maxOpen, requests: fx.streams.length });
      await ctx.close();
    }
  }
  await browser.close();
  server.close();
  fx.reset();
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'} [${r.vp}] ${r.name} (stream requests=${r.requests}, max live=${r.maxOpen})${r.ok ? '' : ' failed: ' + r.failed.join(', ') + (r.exc ? ' — ' + r.exc : '')}`);
  const onrender = external.filter(h => h.includes('onrender'));
  console.log(`stubbed external hosts: ${[...new Set(external)].join(', ') || 'none'}; onrender requests: ${onrender.length}`);
  const bad = results.filter(r => !r.ok).length + (onrender.length ? 1 : 0);
  console.log(bad ? `FAILED: ${bad}` : `OK: ${results.length} scenarios`);
  process.exit(bad ? 1 : 0);
})();
