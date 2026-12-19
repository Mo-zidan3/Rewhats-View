'use strict';
/* ============================================================
   Load/parse/search timing harness for a real transcript.
   Usage:
     node tests/e2e/perf.cjs target/fixtures/synthetic-ios_chat.txt
   Requires a built dist/rewhats-view.html and Playwright Chromium.
   Prints one JSON line per cold run (default 3 runs).
   ============================================================ */
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');

const file = process.argv[2];
if (!file) {
  console.error('usage: node tests/e2e/perf.cjs <transcript.txt>');
  process.exit(2);
}
const ROOT = path.resolve(__dirname, '..', '..');
const DIST = pathToFileURL(path.join(ROOT, 'dist', 'rewhats-view.html')).href;
const RUNS = Number(process.env.PERF_RUNS || 3);

(async () => {
  const browser = await chromium.launch({ headless: true });
  const sizeBytes = fs.statSync(file).size;
  try {
    for (let run = 1; run <= RUNS; run++) {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await ctx.newPage();
      const errors = [];
      page.on('pageerror', e => errors.push(String(e)));
      page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
      await page.goto(DIST);
      await page.evaluate(() => localStorage.clear());
      await page.reload();

      const t0 = performance.now();
      await page.setInputFiles('#fileInput', file);
      await page.waitForSelector('#picker:not(.hidden)', { timeout: 180000 });
      const loadMs = performance.now() - t0;

      const loaded = await page.evaluate(() => ({
        messages: APP.raw ? APP.raw.messages.length : 0,
        status: document.getElementById('landingStatus').textContent,
        heapBytes: performance.memory ? performance.memory.usedJSHeapSize : null,
      }));

      const queries = await page.evaluate(() => {
        const out = {};
        for (const q of ['احمد', 'الاجتماع', 'Alice', 'zzzznomatch']) {
          const t = performance.now();
          const res = JSON.parse(Core.search(q));
          out[q] = { hits: res.indices.length, ms: performance.now() - t };
        }
        return out;
      });

      await page.locator('#senderList input').first().check();
      const t1 = performance.now();
      await page.click('#btnContinue');
      await page.waitForSelector('#chat.on');
      await page.waitForSelector('#chatInner .row');
      const openChatMs = performance.now() - t1;

      await page.click('#btnSearch');
      const t2 = performance.now();
      await page.fill('#searchInput', 'احمد');
      await page.waitForFunction(() => /result/.test(document.getElementById('searchCount').textContent));
      const uiSearchMs = performance.now() - t2;

      console.log(JSON.stringify({
        run, file: path.basename(file), sizeBytes,
        messages: loaded.messages, loadMs: +loadMs.toFixed(1),
        heapMiB: loaded.heapBytes == null ? null : +(loaded.heapBytes / (1024 * 1024)).toFixed(1),
        queries: Object.fromEntries(Object.entries(queries).map(([q, v]) => [q, {
          hits: v.hits, ms: +v.ms.toFixed(2),
        }])),
        openChatMs: +openChatMs.toFixed(1),
        uiSearchMs: +uiSearchMs.toFixed(1),
        errors,
      }));
      await ctx.close();
    }
  } finally {
    await browser.close();
  }
})().catch(err => { console.error(err); process.exit(1); });
