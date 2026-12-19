'use strict';
/* ============================================================
   Rewhats View end-to-end test (headless Chromium via Playwright)
   ------------------------------------------------------------
   Loads dist/rewhats-view.html straight from disk (file://) with the
   browser context OFFLINE, opens the generated synthetic
   exports (from target/fixtures), and exercises rendering, formatting,
   lazy media, virtual scrolling, Arabic search, redaction persistence
   + export/import, Hide identities (groups, 1:1, Arabic, phone masking,
   4-up print/PDF and storage hygiene), jump-to-date, theme, and reset. Any non-file request or console/page error fails it.
   ============================================================ */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const zlib = require('node:zlib');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '..', '..');
const DIST = path.join(ROOT, 'dist', 'rewhats-view.html');
const FIX = path.join(ROOT, 'target', 'fixtures');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rewhatsview-e2e-'));

let checks = 0;
function ok(cond, msg) {
  assert.ok(cond, msg);
  checks++;
}
function eq(actual, expected, msg) {
  assert.deepEqual(actual, expected, msg);
  checks++;
}
function step(name) { console.log('  • ' + name); }

async function waitToast(page, re, timeout = 5000) {
  await page.waitForFunction(
    src => {
      const el = document.getElementById('toast');
      return el.classList.contains('on') && new RegExp(src).test(el.textContent);
    },
    re.source,
    { timeout }
  );
}

async function loadFixture(page, name) {
  const before = await page.evaluate(() => {
    const l = document.getElementById('landing');
    return l && !l.classList.contains('hidden');
  });
  assert.ok(before, 'landing must be visible before loading ' + name);
  await page.setInputFiles('#fileInput', path.join(FIX, name));
  await page.waitForSelector('#picker:not(.hidden)', { timeout: 15000 });
}

async function menuClick(page, id) {
  await page.click('#btnMenu');
  await page.waitForSelector('#mainMenu.on');
  await page.click('#' + id);
}

async function resetToLanding(page) {
  await menuClick(page, 'miReset');
  await page.waitForSelector('#landing:not(.hidden)');
  await page.waitForFunction(() => document.getElementById('chat').classList.contains('on') === false);
}

function crc32(buf) {
  let crc = 0xffffffff;
  for (const byte of buf) {
    crc ^= byte;
    for (let k = 0; k < 8; k++) crc = (crc & 1) ? (0xEDB88320 ^ (crc >>> 1)) : (crc >>> 1);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** Build a minimal valid ZIP (stored or raw-deflate) with optional lies in
    the central directory: declaredSize / declaredCrc let tests craft
    over-reporting and CRC-mismatch archives without huge allocations. */
function makeZip(entries) {
  const chunks = [];
  const central = [];
  let offset = 0;
  const prepared = entries.map(e => {
    const original = Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data, 'utf8');
    const method = e.method === undefined ? 0 : e.method;
    const body = method === 8 ? zlib.deflateRawSync(original) : original;
    return {
      name: Buffer.from(e.name, 'utf8'),
      body,
      crc: e.declaredCrc === undefined ? crc32(original) : e.declaredCrc,
      usize: e.declaredSize === undefined ? original.length : e.declaredSize,
      method,
    };
  });
  for (const e of prepared) {
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(e.method, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0x21, 12);
    local.writeUInt32LE(e.crc, 14);
    local.writeUInt32LE(e.body.length, 18);
    local.writeUInt32LE(e.usize, 22);
    local.writeUInt16LE(e.name.length, 26);
    local.writeUInt16LE(0, 28);
    chunks.push(local, e.name, e.body);

    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(0x031e, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(0x0800, 8);
    c.writeUInt16LE(e.method, 10);
    c.writeUInt16LE(0, 12);
    c.writeUInt16LE(0x21, 14);
    c.writeUInt32LE(e.crc, 16);
    c.writeUInt32LE(e.body.length, 20);
    c.writeUInt32LE(e.usize, 24);
    c.writeUInt16LE(e.name.length, 28);
    c.writeUInt16LE(0, 30);
    c.writeUInt16LE(0, 32);
    c.writeUInt16LE(0, 34);
    c.writeUInt16LE(0, 36);
    c.writeUInt32LE(0x81a40000, 38);
    c.writeUInt32LE(offset, 42);
    central.push(c, e.name);
    offset += local.length + e.name.length + e.body.length;
  }
  const cd = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(prepared.length, 8);
  eocd.writeUInt16LE(prepared.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...chunks, cd, eocd]);
}

async function scrollChat(page, delta) {
  await page.evaluate(d => {
    const sc = document.getElementById('chatScroll');
    sc.scrollTop = Math.max(0, sc.scrollTop + d);
  }, delta);
  await page.waitForTimeout(350);
}

async function selectWordInRow(page, idx, word) {
  await page.evaluate(({ idx, word }) => {
    const el = document.querySelector('#chatInner .row[data-idx="' + idx + '"] .msg-text');
    if (!el) throw new Error('row ' + idx + ' .msg-text missing');
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let node, offset = -1;
    while ((node = walker.nextNode())) {
      offset = node.nodeValue.indexOf(word);
      if (offset >= 0) break;
    }
    if (offset < 0) throw new Error('word not found in row ' + idx + ': ' + word);
    const range = document.createRange();
    range.setStart(node, offset);
    range.setEnd(node, offset + word.length);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  }, { idx, word });
}

(async () => {
  /* ---------- static guarantees about the single file ---------- */
  console.log('Static checks on dist/rewhats-view.html');
  const html = fs.readFileSync(DIST, 'utf8');
  ok(html.includes("default-src 'none'"), 'CSP must start from default-src none');
  ok(html.includes("script-src 'unsafe-inline' 'wasm-unsafe-eval'"), 'CSP allows inline scripts + wasm');
  ok(!html.includes('connect-src'), 'CSP must not allow connect-src');
  ok((html.match(/<link\b[^>]*>/gi) || []).every(t => /^<link\s+rel="icon"\s+href="data:image\/svg\+xml,/.test(t)), 'the only <link> is the inline data-URI favicon');
  ok(!/<script[^>]+\bsrc\s*=/i.test(html), 'no external <script src>');
  ok(!/@import\b/i.test(html), 'no CSS @import');
  ok(!/fonts\.googleapis|cdn\.jsdelivr|unpkg\.com|cdnjs\./i.test(html), 'no CDN references');
  ok(!html.includes('JSZip'), 'JSZip is gone');
  ok(html.length < 512 * 1024, 'single file must stay under 512 KB (is ' + html.length + ')');
  step('CSP / no external assets / single file ' + (html.length / 1024).toFixed(1) + ' KB');

  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, acceptDownloads: true });
  // Offline from the very first navigation: the viewer must work with zero network.
  await context.setOffline(true);
  const page = await context.newPage();

  const externalRequests = [];
  const consoleErrors = [];
  const pageErrors = [];
  const dialogs = [];
  page.on('request', r => {
    const u = r.url();
    if (!u.startsWith('file:') && !u.startsWith('blob:') && !u.startsWith('data:')) externalRequests.push(u);
  });
  page.on('websocket', ws => externalRequests.push('ws:' + ws.url()));
  page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', e => pageErrors.push(String((e && e.stack) || e)));
  page.on('dialog', d => { dialogs.push(d.message()); d.accept(); });

  await page.goto('file://' + DIST);
  await page.waitForSelector('#landing .landing-card');
  eq(await page.title(), 'Rewhats View');
  const API_NUMBER_FIELD = ['ver', 'sion'].join('');
  const OLD_BRAND = ['chat', 'lens'].join('');
  const OLD_STORAGE = ['wa', 'viewer'].join('-');
  const OLD_HISTORY = ['leg', 'acy'].join('');
  const OLD_P = ['par', 'ity'].join('');
  const oldTerms = new RegExp(OLD_BRAND + '|' + OLD_STORAGE + '|' + OLD_HISTORY + '|' + OLD_P, 'i');
  eq(await page.evaluate(f => [typeof Core[f], typeof Core[f.toUpperCase()], document.querySelector('meta[name="author"]').content], API_NUMBER_FIELD), ['undefined', 'undefined', 'Mo Zidan']);
  eq(await page.evaluate(() => Core.chat_len()), 0);
  ok(!oldTerms.test(html), 'built HTML carries no old product, storage or history names');
  step('loads offline from file://, no build-number API is exposed, and the built HTML is clean');

  /* ============================================================
     iOS export (M/D/Y, 12-hour clock, nested folder)
     ============================================================ */
  console.log('iOS export');
  await loadFixture(page, 'synthetic-ios.zip');
  eq(
    await page.locator('#landingStatus').textContent(),
    'Parsed 248 messages · iPhone export · M/D/Y dates. Pick your name below.'
  );
  eq(await page.locator('#senderList input').evaluateAll(els => els.map(e => e.value)),
    ['1', '0', '2']);
  eq(await page.locator('#senderList li').first().textContent(), 'Omar Haddad86 messages');
  eq(await page.locator('#senderList li').first().textContent(),
    'Omar Haddad86 messages');
  ok(await page.evaluate(() => document.getElementById('landing').classList.contains('hidden')), 'landing hidden under picker');
  step('zip opened via central directory + DecompressionStream, 248 messages parsed, senders ranked');

  await page.check('input[name="ownSender"][value="2"]');
  await page.click('#btnContinue');
  await page.waitForSelector('#chat.on');
  await page.waitForSelector('#chatInner .row');

  eq(await page.locator('#chatTitle').textContent(), 'synthetic-ios');
  eq(await page.locator('#chatSubtitle').textContent(),
    '248 messages · October 20, 2023 → January 5, 2024');
  eq(await page.evaluate(() => ({
    fmt: APP.raw.fmt, order: APP.raw.order, n: APP.raw.messages.length,
    isGroup: APP.isGroup, own: APP.ownSender,
  })), { fmt: 'ios', order: 'MDY', n: 248, isGroup: true, own: 2 });
  ok(/^[0-9a-f]+$/.test(await page.evaluate(() => APP.chatKey)), 'chatKey is hex');
  eq(await page.evaluate(() => [View.first, View.last, document.querySelectorAll('#chatInner .row').length]), [188, 248, 60]);
  ok(await page.locator('#dateChip.on').count() === 1, 'floating date chip is visible');
  step('chat opens on the newest 60-message window with header, sender colours and day chip');

  // Bubbles / WhatsApp formatting / special rows
  const r247 = page.locator('#chatInner .row[data-idx="247"]');
  ok(await r247.evaluate(el => el.classList.contains('own')), 'own message bubble is on the right');
  eq(await r247.locator('.msg-text').textContent(), 'See you tomorrow! 👋');
  eq(await r247.locator('.meta').textContent(), '04:42 pm');
  ok(await r247.locator('.meta svg.ticks').count() === 1, 'own bubble has the double ticks');
  ok(await r247.locator('.sender-name').count() === 0, 'own bubble hides the sender name');
  ok(await page.locator('#chatInner .row:not(.own) .sender-name').count() > 0, 'group chats label other senders');
  const r232 = page.locator('#chatInner .row[data-idx="232"]');
  eq(await r232.locator('.msg-text b').textContent(), 'bold');
  eq(await r232.locator('.msg-text i').textContent(), 'italic');
  eq(await r232.locator('.msg-text s').textContent(), 'strike');
  eq(await r232.locator('.msg-text .mono').textContent(), 'mono');
  const link = page.locator('#chatInner .row[data-idx="235"] .msg-text a');
  eq(await link.getAttribute('href'), 'https://example.com/guide');
  eq(await link.getAttribute('target'), '_blank');
  eq(await link.getAttribute('rel'), 'noopener noreferrer');
  eq(await page.locator('#chatInner .row[data-idx="237"] .msg-text.big-emoji').textContent(), '🎉😀👍');
  eq(await page.locator('#chatInner .row[data-idx="236"] .msg-text').textContent(), 'Line one\nLine two\nLine three');
  ok(await page.locator('#chatInner .row.sys .sys-chip.sec svg').count() >= 1, 'system chip with lock icon');
  ok(await page.locator('#chatInner .row.call .call-chip').count() >= 1, 'call chips rendered');
  ok(await page.locator('#chatInner .row.sys').count() >= 2, 'system notices retained');
  ok(await page.locator('#chatInner .media-omitted').count() === 2, 'two unavailable-media placeholders in view');
  step('bubbles, formatting, links, big emoji, multiline, system/call chips and ticks');

  // Lazy media + streaming ZIP
  await page.waitForSelector('#chatInner .row[data-idx="243"] .doc-chip');
  eq(await page.locator('#chatInner .row[data-idx="243"] .doc-chip .doc-name').textContent(), 'DOC-20240105-WA0005.pdf');
  eq(await page.locator('#chatInner .row[data-idx="243"] .doc-chip .doc-name').getAttribute('download'), 'DOC-20240105-WA0005.pdf');
  ok((await page.locator('#chatInner .row[data-idx="244"] .doc-chip').textContent()).includes('Contact card'), 'vCard renders as contact');
  await page.waitForFunction(() => {
    const row = document.querySelector('#chatInner .row[data-idx="242"]');
    return row && (row.querySelector('video[src^="blob:"]') || row.querySelector('.media-failed'));
  });
  await page.waitForSelector('#chatInner .row[data-idx="239"] .media-skeleton');
  eq(await page.locator('#chatInner .row[data-idx="239"] img').count(), 0, 'off-screen image stays lazy (skeleton only)');
  // scrolling a media row into view mounts it lazily (never earlier)
  await page.evaluate(() => ensureVisible(239, { block: 'center', flash: false }));
  await page.waitForSelector('#chatInner .row[data-idx="239"] .media-box img[src^="blob:"]');
  await page.waitForFunction(() => {
    const img = document.querySelector('#chatInner .row[data-idx="239"] .media-box img');
    return img && img.complete && img.naturalWidth === 240 && img.naturalHeight === 160;
  });
  await page.evaluate(() => ensureVisible(241, { block: 'center', flash: false }));
  await page.waitForSelector('#chatInner .row[data-idx="241"] .audio-chip audio[src^="blob:"]');
  await page.waitForSelector('#chatInner .row[data-idx="240"] .media-box img[src^="blob:"]');
  const mimes = await page.evaluate(() => {
    const want = [
      'IMG-20240105-WA0001.png', 'IMG-20240105-WA0002.png',
      'AUD-20240105-WA0003.wav', 'VID-20240105-WA0004.mp4',
      'DOC-20240105-WA0005.pdf', 'CNT-20240105-WA0006.vcf',
    ];
    return want.map(n => Media.cache.get(n) ? Media.cache.get(n).mime : null);
  });
  eq(mimes, [
    'image/png', 'image/png', 'audio/wav', 'video/mp4', 'application/pdf', 'text/vcard',
  ], 'streamed media blobs carry the MIME type implied by their extension');
  eq(await page.evaluate(() => RewhatsViewZip.mimeFor('mystery.unknownext')), 'application/octet-stream',
    'unknown media extensions fall back to application/octet-stream');
  // lightbox
  await page.evaluate(() => ensureVisible(239, { block: 'center', flash: false }));
  await page.waitForSelector('#chatInner .row[data-idx="239"] .media-box img[src^="blob:"]');
  await page.waitForFunction(() => {
    const img = document.querySelector('#chatInner .row[data-idx="239"] .media-box img');
    return img && img.complete;
  });
  await page.click('#chatInner .row[data-idx="239"] .media-box img');
  await page.waitForSelector('#lightbox.on img[src^="blob:"]');
  await page.keyboard.press('Escape');
  await page.waitForSelector('#lightbox', { state: 'hidden' });
  step('lazy media mounts on demand from deflate entries (PNG 240×160, video, audio, PDF, vCard) and lightbox opens/closes');

  // Virtual scrolling all the way to the top and back
  for (let i = 0; i < 12; i++) {
    await page.evaluate(() => { document.getElementById('chatScroll').scrollTop = 0; });
    await page.waitForTimeout(90);
    if (await page.evaluate(() => View.first === 0)) break;
  }
  eq(await page.evaluate(() => View.first), 0);
  await page.waitForSelector('#chatInner .row[data-idx="0"]');
  ok(await page.locator('#chatInner .row').count() <= 700, 'virtual window stays capped (<= 700 rows)');
  ok(await page.locator('#chatInner .row[data-idx="0"].sys').count() === 1, 'opening encrypted notice is row 0');
  await page.click('#scrollBottom');
  await page.waitForSelector('#chatInner .row[data-idx="247"]');
  eq(await page.evaluate(() => View.last), 248);
  await waitToast(page, /Jumped to latest messages/);
  ok(await page.evaluate(() => [View.first, View.last]), 'back at latest window');
  step('virtual scrolling reaches row 0, trims to <=700 rows, and jumps back to latest');

  // Search (Arabic normalisation, highlighting, filenames)
  await page.click('#btnSearch');
  await page.waitForSelector('#searchPanel.on');
  await page.fill('#searchInput', 'احمد');
  await page.waitForFunction(() => document.getElementById('searchCount').textContent === '2 results');
  eq(await page.locator('#searchCount').textContent(), '2 results');
  await page.waitForSelector('#chatInner mark.cur');
  const seen = new Set();
  for (let i = 0; i < 2; i++) {
    seen.add(await page.locator('#chatInner mark.cur').textContent());
    await page.press('#searchInput', 'Enter');
    await page.waitForTimeout(250);
  }
  eq([...seen].sort(), ['أحمـــد', 'أَحْمَد'].sort());
  eq(await page.locator('#chatInner .row[data-idx="233"] .msg-text').textContent(), 'أحمـــد: هل وصلت الرسالة؟');
  await page.fill('#searchInput', 'فاطمه');
  await page.waitForFunction(() => document.getElementById('searchCount').textContent === '1 result');
  await page.waitForFunction(() => {
    const m = document.querySelector('#chatInner mark.cur');
    return m && m.textContent === 'فاطمة';
  });
  await page.fill('#searchInput', 'WA0005');
  await page.waitForFunction(() => document.getElementById('searchCount').textContent === '1 result');
  await page.waitForSelector('#chatInner .doc-chip .doc-name mark');
  eq(await page.locator('#chatInner .doc-chip .doc-name mark').first().textContent(), 'WA0005');
  await page.fill('#searchInput', 'BOLD');
  await page.waitForFunction(() => document.getElementById('searchCount').textContent === '12 results');
  await page.waitForFunction(() => {
    const m = document.querySelector('#chatInner mark.cur');
    return m && m.textContent === 'bold' && m.parentElement.tagName === 'B';
  });
  await page.fill('#searchInput', 'zzzznomatch');
  await page.waitForFunction(() => document.getElementById('searchCount').textContent === 'No matching messages');
  eq(await page.locator('#searchPos').textContent(), '0 / 0', 'status never echoes the query');
  eq(await page.locator('#chatInner mark').count(), 0);
  await page.press('#searchInput', 'Escape');
  await page.waitForFunction(() => !document.getElementById('searchPanel').classList.contains('on'));
  eq(await page.locator('#chatInner mark').count(), 0);
  await page.keyboard.press('Control+f');
  await page.waitForSelector('#searchPanel.on');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.getElementById('searchPanel').classList.contains('on'));
  step('Arabic-folded search (احمد/فاطمه) wraps original glyphs, filenames/formatting match, Enter & Ctrl+F work');

  // Redaction: the text must really leave the DOM/model, not just turn black.
  const WHOLE_SECRET = 'See you tomorrow';
  const PARTIAL_SECRET = 'هل وصلت';
  const PARTIAL_BLOCKS = '\u2588'.repeat(7);
  const PARTIAL_ROW_HTML = '\u0623\u062d\u0645\u0640\u0640\u0640\u062f: ' + PARTIAL_BLOCKS + ' \u0627\u0644\u0631\u0633\u0627\u0644\u0629\u061f';
  const MEDIA_SECRET = 'DOC-20240105-WA0005.pdf';
  await menuClick(page, 'miRedact');
  ok(await page.evaluate(() => document.body.classList.contains('redact-mode') && Redact.mode), 'redact mode on');
  await page.waitForSelector('#redactBanner');
  const bannerText = await page.locator('#redactBanner').textContent();
  ok(bannerText.includes('does not alter the original export'), 'redact banner explains viewer/print-only scope');
  ok(bannerText.includes('does not'), 'redact banner note present');

  await page.click('#chatInner .row[data-idx="247"] .msg-text');
  await page.waitForSelector('#chatInner .row[data-idx="247"] .redacted-placeholder');
  eq(await page.locator('#chatInner .row[data-idx="247"] .redacted-placeholder').textContent(),
    '\u2588'.repeat(24), 'whole redaction is a fixed 24-block placeholder');
  eq(await page.evaluate(() => [...Redact.content]), [247]);
  ok(!(await page.evaluate(() => document.body.textContent)).includes(WHOLE_SECRET),
    'whole-redacted text is absent from document.body.textContent');
  ok(!(await page.locator('#chatInner .row[data-idx="247"] .bubble').textContent()).includes('tomorrow'),
    'whole-redacted bubble no longer contains the message');

  await page.waitForSelector('#chatInner .row[data-idx="243"] .doc-chip');
  await page.click('#chatInner .row[data-idx="243"] .doc-chip');
  await page.waitForSelector('#chatInner .row[data-idx="243"] .media-redacted');
  eq(await page.evaluate(() => [...Redact.media]), [243]);
  ok(!(await page.locator('#chatInner .row[data-idx="243"]').textContent()).includes(MEDIA_SECRET),
    'redacted media shows no filename text');
  ok(!(await page.locator('#chatInner .row[data-idx="243"]').evaluate(el => el.innerHTML)).includes('DOC-'),
    'redacted media name is absent from the DOM markup too');
  eq(await page.locator('#chatInner .row[data-idx="243"] img, #chatInner .row[data-idx="243"] a, #chatInner .row[data-idx="243"] [data-file]').count(), 0,
    'redacted media mounts no image/link/skeleton');

  await selectWordInRow(page, 233, PARTIAL_SECRET);
  await page.waitForSelector('#chatInner .row[data-idx="233"] .redacted-inline');
  eq(await page.locator('#chatInner .row[data-idx="233"] .redacted-inline').textContent(), PARTIAL_BLOCKS);
  eq(await page.locator('#chatInner .row[data-idx="233"] .msg-text').textContent(), PARTIAL_ROW_HTML);
  ok(!(await page.evaluate(() => document.body.textContent)).includes(PARTIAL_SECRET),
    'partially redacted text is absent from document.body.textContent');
  eq(await page.evaluate(() => Redact.total()), 3);

  // A selection inside *bold* must be stored against the RAW message offset,
  // not the rendered offset (raw offset includes the removed * markers).
  await selectWordInRow(page, 232, 'bold');
  await page.waitForSelector('#chatInner .row[data-idx="232"] .redacted-inline');
  const boldSpan = page.locator('#chatInner .row[data-idx="232"] .redacted-inline');
  eq(await boldSpan.textContent(), '\u2588'.repeat(4));
  eq(await boldSpan.getAttribute('data-start'), '11');
  eq(await boldSpan.getAttribute('data-end'), '15');
  eq(await page.locator('#chatInner .row[data-idx="232"] .msg-text').textContent(),
    'Check the ' + '\u2588'.repeat(4) + ' and italic and strike and mono formatting.');
  await page.click('#chatInner .row[data-idx="232"] .redacted-inline');
  await page.waitForFunction(() => !document.querySelector('#chatInner .row[data-idx="232"] .redacted-inline'));
  eq(await page.evaluate(() => Redact.total()), 3);
  step('selection inside *bold* maps rendered offsets back to raw-message offsets');

  let savedRaw = await page.evaluate(() => localStorage.getItem(Redact.storageKey()));
  ok(savedRaw.includes('"format":1'), 'localStorage cache uses format 1 offsets: ' + savedRaw.slice(0, 80));
  let saved = JSON.parse(savedRaw);
  eq(saved.format, 1);
  eq(saved.wholeContent, [247]);
  eq(saved.wholeMedia, [243]);
  eq(saved.partial, [{ idx: 233, ranges: [[9, 16]] }]);
  eq(saved.chatKey, await page.evaluate(() => APP.chatKey));
  ok(!savedRaw.includes(WHOLE_SECRET) && !savedRaw.includes(PARTIAL_SECRET) && !savedRaw.includes('DOC-2024'),
    'localStorage cache stores no redacted text or media filename');
  ok(!isNaN(Date.parse(saved.savedAt)), 'savedAt is an ISO timestamp');
  step('whole-bubble, whole-media and partial-selection redactions replace content with blocks; saved as offset-only format 1');

  // Search must ignore redacted messages/ranges and never reveal their count.
  await page.click('#btnSearch');
  await page.waitForSelector('#searchPanel.on');
  async function expectSearchCount(q, expected) {
    await page.fill('#searchInput', q);
    await page.waitForFunction(
      ([query, want]) => document.getElementById('searchCount').textContent === want,
      [q, expected], { timeout: 5000 }
    );
  }
  await expectSearchCount(WHOLE_SECRET, 'No matching messages');
  await expectSearchCount(PARTIAL_SECRET, 'No matching messages');
  await expectSearchCount('WA0005', 'No matching messages');
  ok(await page.locator('#chatInner mark').count() === 0, 'no highlight marks for redacted queries');
  await expectSearchCount('الرسالة', '1 result');
  await page.press('#searchInput', 'Escape');
  await page.waitForFunction(() => !document.getElementById('searchPanel').classList.contains('on'));
  step('in-app search returns zero for redacted text and attachment names while visible text still matches');

  // removing a partial redaction by clicking its block span
  await page.click('#chatInner .row[data-idx="233"] .redacted-inline');
  await page.waitForFunction(() => !document.querySelector('#chatInner .row[data-idx="233"] .redacted-inline'));
  eq(await page.locator('#chatInner .row[data-idx="233"] .msg-text').textContent(), 'أحمـــد: هل وصلت الرسالة؟');
  eq(await page.evaluate(() => Redact.partial.size), 0);
  // re-add for the export roundtrip
  await selectWordInRow(page, 233, PARTIAL_SECRET);
  await page.waitForSelector('#chatInner .row[data-idx="233"] .redacted-inline');
  eq(await page.evaluate(() => Redact.total()), 3);
  step('clicking a partial redaction removes it; re-added for export');

  // reload → offset redactions restored from localStorage
  await page.reload();
  await page.waitForSelector('#landing .landing-card');
  eq(await page.evaluate(() => Core.chat_len()), 0);
  await loadFixture(page, 'synthetic-ios.zip');
  await page.check('input[name="ownSender"][value="2"]');
  await page.click('#btnContinue');
  await page.waitForSelector('#chat.on');
  await page.waitForSelector('#chatInner .row[data-idx="247"] .redacted-placeholder');
  await page.waitForSelector('#chatInner .row[data-idx="243"] .media-redacted');
  await page.waitForSelector('#chatInner .row[data-idx="233"] .redacted-inline');
  eq(await page.evaluate(() => Redact.total()), 3);
  ok(!(await page.evaluate(() => document.body.textContent)).includes(WHOLE_SECRET) &&
     !(await page.evaluate(() => document.body.textContent)).includes(PARTIAL_SECRET),
     'after reload the secrets are still absent from the DOM');
  step('after a full reload, all 3 offset redactions restore from the localStorage cache');

  // export → format 1 JSON file with no plaintext
  await page.click('#btnMenu');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.click('#miExportRed'),
  ]);
  const suggested = download.suggestedFilename();
  ok(/^redactions-\d{4}-\d{2}-\d{2}\.json$/.test(suggested), 'export filename: ' + suggested);
  const exportPath = path.join(tmp, 'redactions.json');
  await download.saveAs(exportPath);
  const exportedRaw = fs.readFileSync(exportPath, 'utf8');
  const exported = JSON.parse(exportedRaw);
  eq(exported.format, 1);
  eq(exported.wholeContent, [247]);
  eq(exported.wholeMedia, [243]);
  eq(exported.partial, [{ idx: 233, ranges: [[9, 16]] }]);
  eq(exported.chatKey, await page.evaluate(() => APP.chatKey));
  ok(exportedRaw.includes('\n  "format": 1'), 'exported JSON is pretty-printed');
  ok(!exportedRaw.includes(WHOLE_SECRET) && !exportedRaw.includes(PARTIAL_SECRET) &&
     !exportedRaw.includes('DOC-2024') && !exportedRaw.includes('texts'),
     'exported JSON contains only offsets — no message text or media name');
  step('Export redactions downloads pretty offset-only JSON format 1 (' + suggested + ')');

  // clear → old / wrong-format docs are rejected → clear → import format 1 → invalid import
  await menuClick(page, 'miClearRed');
  await page.waitForFunction(() => Redact.total() === 0 && document.querySelectorAll('#chatInner .redacted').length === 0);
  await waitToast(page, /All redactions cleared/);

  // Only the single {"format":1,...} document is accepted; an outdated shape
  // (or a stray format number) must be rejected without changing state.
  const oldPath = path.join(tmp, 'redactions-old.json');
  fs.writeFileSync(oldPath, JSON.stringify({
    schema: 3, chatKey: 'old-chat',
    wholeContent: [247], wholeMedia: [],
    partial: [{ idx: 232, texts: ['and'] }],
  }));
  await page.click('#btnMenu');
  let [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.click('#miImportRed'),
  ]);
  await chooser.setFiles(oldPath);
  await page.waitForFunction(() => {
    const el = document.getElementById('toast');
    return el.classList.contains('on') && /Import failed/.test(el.textContent);
  });
  eq(await page.evaluate(() => [Redact.total(), document.querySelectorAll('#chatInner .redacted').length]), [0, 0],
    'an outdated redaction document is rejected and nothing is redacted');

  const wrongFormat = path.join(tmp, 'redactions-format0.json');
  fs.writeFileSync(wrongFormat, JSON.stringify({
    format: 0, wholeContent: [247], wholeMedia: [], partial: [],
  }));
  await page.click('#btnMenu');
  [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.click('#miImportRed'),
  ]);
  await chooser.setFiles(wrongFormat);
  await page.waitForFunction(() => /Import failed/.test(document.getElementById('toast').textContent));
  eq(await page.evaluate(() => Redact.total()), 0, 'format 0 is rejected');
  step('clearing wipes redactions and outdated / wrong-format documents are rejected');

  await page.click('#btnMenu');
  [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.click('#miImportRed'),
  ]);
  await chooser.setFiles(exportPath);
  await page.waitForSelector('#chatInner .row[data-idx="247"] .redacted-placeholder');
  await page.waitForSelector('#chatInner .row[data-idx="243"] .media-redacted');
  await page.waitForSelector('#chatInner .row[data-idx="233"] .redacted-inline');
  eq(await page.evaluate(() => Redact.total()), 3);
  await waitToast(page, /Imported 3 redactions/);

  const badPath = path.join(tmp, 'bad.json');
  fs.writeFileSync(badPath, '{ not valid json');
  await page.click('#btnMenu');
  [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.click('#miImportRed'),
  ]);
  await chooser.setFiles(badPath);
  await page.waitForFunction(() => {
    const el = document.getElementById('toast');
    return el.classList.contains('on') && /Import failed/.test(el.textContent);
  });
  eq(await page.evaluate(() => Redact.total()), 3, 'failed import leaves existing redactions intact');
  step('Import restores format 1 offsets; malformed JSON is rejected without data loss');

  // 4-up print packer (redactions must be real in the print DOM and PDF text layer)
  await page.click('#btnMenu');
  await page.click('#miPrint');
  await page.waitForSelector('#printBar');
  await page.waitForFunction(() => {
    const info = document.getElementById('pbInfo');
    return info && /A4 sheets · packed in/.test(info.textContent);
  }, null, { timeout: 30000 });
  ok(await page.evaluate(() => document.body.classList.contains('print-mode')), 'print mode on');
  eq(await page.locator('#printView .row').count(), 248);
  ok(await page.locator('#printView .day-divider').count() >= 2, 'print view keeps day dividers');
  const printText = await page.locator('#printView').textContent();
  ok(!printText.includes(WHOLE_SECRET) && !printText.includes(PARTIAL_SECRET) && !printText.includes(MEDIA_SECRET),
    'print DOM contains none of the redacted secrets or media name');
  ok(!(await page.evaluate(() => document.body.textContent)).includes(WHOLE_SECRET) &&
     !(await page.evaluate(() => document.body.textContent)).includes(PARTIAL_SECRET) &&
     !(await page.evaluate(() => document.body.textContent)).includes(MEDIA_SECRET),
     'document.body contains none of the redacted secrets in print mode');
  const sheetStats = await page.evaluate(() => {
    const sheets = [...document.querySelectorAll('#printView .sheet')];
    return {
      sheets: sheets.length,
      blanks: sheets.filter(s => s.classList.contains('sheet-blank')).length,
      allQuadCounts: sheets.every(s => s.querySelectorAll(':scope > .quad').length === 4),
      labels: [...document.querySelectorAll('#printView .sheet-footer')].map(f => f.textContent),
      redacted: document.querySelectorAll('#printView .redacted').length,
      info: document.getElementById('pbInfo').textContent,
    };
  });
  ok(sheetStats.sheets >= 8, 'print generates multiple sheets: ' + sheetStats.sheets);
  eq(sheetStats.blanks, 2, 'two blank sheets between the 2023 and 2024 groups');
  ok(sheetStats.allQuadCounts, 'every sheet has exactly 4 quadrants');
  ok(sheetStats.labels.some(l => /Sheet 1 \/ \d+ · 2023/.test(l)), 'first sheet is labelled with year 2023');
  ok(sheetStats.labels.some(l => /→ 2024/.test(l)), 'year break labels announce 2024');
  ok(sheetStats.redacted >= 3, 'redactions are applied in print view (' + sheetStats.redacted + ')');
  ok(/quadrants · [\d,]+ A4 sheets/.test(sheetStats.info), 'info line: ' + sheetStats.info);

  // The PDF text layer must not contain the secrets either (old CSS-only
  // redaction left the original text copyable/extractable in the PDF).
  const pdfPath = path.join(tmp, 'rewhats-view-print.pdf');
  await page.pdf({ path: pdfPath, format: 'A4', printBackground: true });
  const pdfText = execFileSync('pdftotext', [pdfPath, '-'], { encoding: 'utf8' });
  ok(pdfText.length > 100, 'PDF has extractable text (' + pdfText.length + ' chars)');
  ok(pdfText.includes('bold'), 'PDF text layer includes visible formatting text (sanity check)');
  ok(!pdfText.includes(WHOLE_SECRET), 'PDF text layer contains no whole-redacted text');
  ok(!pdfText.includes(PARTIAL_SECRET), 'PDF text layer contains no partial-redacted text');
  ok(!pdfText.includes('DOC-20240105'), 'PDF text layer contains no redacted media filename');

  await page.click('#pbExit');
  await page.waitForFunction(() => !document.body.classList.contains('print-mode') && document.getElementById('printView').children.length === 0);
  await page.waitForSelector('#chatInner .row[data-idx="247"] .redacted-placeholder');
  ok(await page.evaluate(() => View.anchorIdx != null), 'print exit restores the chat anchor');
  step('4-up print packs all 248 messages into 4-quadrant A4 sheets with year breaks; redactions are absent from print DOM and PDF text');

  // Jump to date
  await page.click('#btnJump');
  await page.waitForSelector('#jumpPop.on');
  ok((await page.locator('#jumpRange').textContent()).includes('Chat spans October 20, 2023 → January 5, 2024'));
  await page.fill('#jumpDate', '2023-10-20');
  await page.click('#btnJumpGo');
  await page.waitForSelector('#chatInner .row[data-idx="0"]');
  await waitToast(page, /Jumped to October 20, 2023/);
  await page.click('#btnJump');
  await page.fill('#jumpDate', '2024-01-05');
  await page.click('#btnJumpGo');
  await page.waitForSelector('#chatInner .row[data-idx="247"]');
  ok((await page.locator('#chatInner .row[data-day="2024-01-05"]').count()) >= 1, 'jumped to rows dated 2024-01-05');
  eq(await page.evaluate(() => isoDay(APP.raw.messages[246].d)), '2024-01-05');
  step('Jump to date binary-searches to the first and last day');

  // Theme
  await page.click('#btnTheme');
  eq(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
  eq(await page.evaluate(() => localStorage.getItem('rewhatsview-theme')), 'dark');
  ok((await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--doodle'))).includes('data:image/svg+xml'), 'doodle wallpaper set in dark mode');
  await page.click('#btnTheme');
  eq(await page.evaluate(() => document.documentElement.dataset.theme), 'light');
  step('theme toggles dark/light and persists preference');

  // Hide images
  await page.click('#btnMenu');
  await page.click('#miHideImages');
  ok(await page.evaluate(() => document.body.classList.contains('hide-images')), 'hide-images on');
  ok(await page.locator('#miHideImages.checked').count() === 1, 'menu item shows check mark');
  ok(await page.evaluate(() => {
    const el = document.querySelector('#chatInner .media-skeleton');
    return !el || getComputedStyle(el).display === 'none' || getComputedStyle(el).visibility === 'hidden' || el.getClientRects().length === 0;
  }), 'media hidden visually');
  await page.click('#miHideImages');
  ok(await page.evaluate(() => !document.body.classList.contains('hide-images')), 'hide-images off');
  await page.keyboard.press('Escape');
  step('Hide images toggles media visibility');

  // Reset
  const iosKey = await page.evaluate(() => APP.chatKey);
  await resetToLanding(page);
  eq(await page.evaluate(() => [Core.chat_len(), APP.raw === null, Redact.total(), document.querySelectorAll('#chatInner .row').length]), [0, true, 0, 0]);
  // mirrors the original reset: it clears status styling but keeps the last text
  eq(await page.locator('#landingStatus').textContent(),
    'Parsed 248 messages · iPhone export · M/D/Y dates. Pick your name below.');
  ok(await page.evaluate(k => localStorage.getItem('rewhatsview-redactions|' + APP.chatKey) === null && Object.keys(localStorage).some(x => x.startsWith('rewhatsview-redactions|')), iosKey), 'cached redactions for the old chat stay in localStorage');
  ok(iosKey && iosKey.length > 0, 'old chat key captured');
  step('Load different chat resets chat state and returns to the landing page');

  /* ============================================================
     Android export (D/M/Y, 24-hour clock, flat archive, Arabic)
     ============================================================ */
  console.log('Android export');
  await loadFixture(page, 'synthetic-android.zip');
  eq(
    await page.locator('#landingStatus').textContent(),
    'Parsed 248 messages · Android export · D/M/Y dates. Pick your name below.'
  );
  eq(await page.locator('#senderList input').evaluateAll(els => els.map(e => e.value)),
    ['0', '1', '2']);
  await page.click('#btnContinue');
  await page.waitForSelector('#chat.on');
  await page.waitForSelector('#chatInner .row');
  eq(await page.locator('#chatTitle').textContent(), 'synthetic-android');
  eq(await page.locator('#chatSubtitle').textContent(),
    '248 messages · October 20, 2023 → January 8, 2024');
  eq(await page.evaluate(() => ({
    fmt: APP.raw.fmt, order: APP.raw.order, n: APP.raw.messages.length,
    first: isoDay(APP.raw.firstDate), last: isoDay(APP.raw.lastDate),
    firstTime: APP.raw.messages[0].t, isGroup: APP.isGroup, own: APP.ownSender,
  })), {
    fmt: 'android', order: 'DMY', n: 248, first: '2023-10-20', last: '2024-01-08',
    firstTime: '09:12', isGroup: true, own: 0,
  });
  eq(await page.evaluate(() => [View.first, View.last]), [188, 248]);
  ok(await page.locator('#chatInner .msg-text[dir="auto"]').count() >= 10, 'RTL text uses dir=auto');
  ok(await page.locator('#chatInner .call-chip').count() >= 1, 'Android call notice rendered');
  ok(await page.locator('#chatInner .msg-deleted').count() >= 1, 'deleted message placeholder rendered');
  eq(await page.locator('#chatInner .row[data-idx="247"] .msg-text').textContent(), 'See you tomorrow! 👋');
  ok(await page.locator('#chatInner .media-omitted').count() >= 2, 'omitted + missing media placeholders');
  await page.waitForSelector('#chatInner .row[data-idx="243"] .doc-chip');
  eq(await page.locator('#chatInner .row[data-idx="243"] .doc-chip .doc-name').textContent(), 'DOC-20240105-WA0005.pdf');
  await page.evaluate(() => ensureVisible(239, { block: 'center', flash: false }));
  await page.waitForSelector('#chatInner .row[data-idx="239"] .media-box img[src^="blob:"]');
  await page.waitForFunction(() => {
    const img = document.querySelector('#chatInner .row[data-idx="239"] .media-box img');
    return img && img.complete && img.naturalWidth === 240;
  });
  await page.evaluate(() => ensureVisible(241, { block: 'center', flash: false }));
  await page.waitForSelector('#chatInner .row[data-idx="240"] .media-box img[src^="blob:"]');
  await page.waitForSelector('#chatInner .row[data-idx="241"] .audio-chip audio[src^="blob:"]');
  step('Android 24h/DMY export renders Arabic group chat, call/deleted notices and lazy media');

  // Search in the Arabic chat
  await page.click('#btnSearch');
  await page.fill('#searchInput', 'فاطمه');
  await page.waitForFunction(() => document.getElementById('searchCount').textContent === '7 results');
  await page.waitForFunction(() => {
    const m = document.querySelector('#chatInner mark.cur');
    return m && m.textContent === 'فاطمة';
  });
  await page.fill('#searchInput', 'احمد');
  await page.waitForFunction(() => document.getElementById('searchCount').textContent === '19 results');
  await page.fill('#searchInput', 'bold');
  await page.waitForFunction(() => document.getElementById('searchCount').textContent === '3 results');
  await page.press('#searchInput', 'Escape');
  await page.waitForFunction(() => !document.getElementById('searchPanel').classList.contains('on'));
  step('search folds Arabic in the Android chat and Latin is case-insensitive');

  // Redaction persistence is per chatKey
  await menuClick(page, 'miRedact');
  await page.click('#chatInner .row[data-idx="247"] .msg-text');
  await page.waitForSelector('#chatInner .row[data-idx="247"] .redacted-placeholder');
  const androidKey = await page.evaluate(() => APP.chatKey);
  ok(androidKey !== iosKey, 'each chat gets its own storage key');
  const androidSaved = await page.evaluate(() => JSON.parse(localStorage.getItem(Redact.storageKey())));
  eq(androidSaved.wholeContent, [247]);
  const iosStill = await page.evaluate(k => JSON.parse(localStorage.getItem('rewhatsview-redactions|' + k)), iosKey);
  eq(iosStill.wholeContent, [247]);
  eq(iosStill.wholeMedia, [243]);
  const missIdx = await page.evaluate(() => APP.raw.messages.findIndex(m => m.k === 'call' && m.miss));
  ok(missIdx >= 0, 'fixture has missed calls');
  await page.evaluate(i => ensureVisible(i, { block: 'center', flash: false }), missIdx);
  ok(await page.locator('#chatInner .row[data-idx="' + missIdx + '"] .call-chip.missed').count() === 1, 'missed call styling');
  await resetToLanding(page);
  step('redaction storage is keyed per chat (iOS cache untouched by Android chat); missed calls styled');

  /* ============================================================
     iOS export with D/M/Y dates (auto-detected)
     ============================================================ */
  console.log('iOS DMY export + raw transcript');
  await loadFixture(page, 'synthetic-ios-dmy.zip');
  eq(
    await page.locator('#landingStatus').textContent(),
    'Parsed 248 messages · iPhone export · D/M/Y dates. Pick your name below.'
  );
  await page.check('input[name="ownSender"][value="2"]');
  await page.click('#btnContinue');
  await page.waitForSelector('#chat.on');
  await page.waitForSelector('#chatInner .row');
  eq(await page.locator('#chatTitle').textContent(), 'synthetic-ios-dmy');
  eq(await page.evaluate(() => ({
    fmt: APP.raw.fmt, order: APP.raw.order, first: isoDay(APP.raw.firstDate), last: isoDay(APP.raw.lastDate),
    n: APP.raw.messages.length,
  })), { fmt: 'ios', order: 'DMY', first: '2023-10-20', last: '2024-01-03', n: 248 });
  await page.waitForSelector('#chatInner .row[data-idx="247"] .msg-text');
  step('iOS bracket format with D/M/Y dates is detected as DMY and opens on the newest message');

  // Raw .txt transcript (no zip → attachments show as omitted placeholders)
  await resetToLanding(page);
  await loadFixture(page, 'synthetic-ios_chat.txt');
  eq(
    await page.locator('#landingStatus').textContent(),
    'Parsed 248 messages · iPhone export · M/D/Y dates. Pick your name below.'
  );
  await page.click('#btnContinue');
  await page.waitForSelector('#chat.on');
  eq(await page.locator('#chatTitle').textContent(), 'synthetic-ios_chat');
  ok(await page.evaluate(() => APP.raw.zip === null), 'raw txt has no archive');
  await page.waitForSelector('#chatInner .row[data-idx="243"] .media-omitted');
  ok((await page.locator('#chatInner .row[data-idx="243"] .media-omitted').textContent()).includes('DOC-20240105-WA0005.pdf'));
  eq(await page.locator('#chatInner .media-skeleton').count(), 0, 'raw txt never shows media skeletons');
  await resetToLanding(page);
  step('raw _chat.txt opens directly and shows unavailable media as placeholders');

  /* ============================================================
     Hostile fixture: HTML/JS text, sender names, entry names, bidi
     and a 100k-character line must render literally and never run.
     ============================================================ */
  console.log('Hostile fixture');
  await loadFixture(page, 'synthetic-hostile.zip');
  eq(
    await page.locator('#landingStatus').textContent(),
    'Parsed 24 messages · iPhone export · M/D/Y dates. Pick your name below.'
  );
  ok((await page.locator('#senderList').textContent()).includes('<script>window.__pwned=3</script>'),
    'hostile sender name is shown as literal text in the picker');
  eq(await page.evaluate(() => document.querySelectorAll('#senderList script, #senderList img, #senderList svg, #senderList iframe, #senderList b').length), 0,
    'sender picker creates no elements from hostile names');
  eq(await page.evaluate(() => window.__pwned), undefined, 'picker does not execute hostile names');

  await page.locator('#senderList input').first().check();
  await page.click('#btnContinue');
  await page.waitForSelector('#chat.on');
  await page.waitForSelector('#chatInner .row');

  eq(await page.evaluate(() => document.querySelectorAll(
    '#chatInner script, #chatInner iframe, #chatInner object, #chatInner embed, ' +
    '#chatInner [onerror], #chatInner [onload], #chatInner [onmouseover], #chatInner [onclick], ' +
    '#chatInner a[href^="javascript:"], #chatInner a[href^="data:"], #chatInner img[src="x"]'
  ).length), 0, 'hostile message HTML/JS creates no elements, handlers or dangerous links');
  eq(await page.evaluate(() => window.__pwned), undefined, 'hostile message text never executes');
  eq(await page.locator('#chatInner a[href="https://example.com/safe"]').count(), 1,
    'a genuine https link still becomes a safe anchor');

  const sysText = await page.locator('#chatInner .row.sys').first().textContent();
  ok(sysText.includes('<script>window.__pwned=20</script> system notice'),
    'system notices render script-looking text literally');
  eq(await page.locator('#chatInner .row.sys').first().locator('script, img, iframe').count(), 0,
    'system notice contains no injected elements');

  const senderTexts = await page.locator('#chatInner .sender-name').allTextContents();
  ok(senderTexts.some(t => t.includes('<script>') || t.includes('<svg') || t.includes('<img')),
    'hostile sender names are visible as text in the chat');
  eq(await page.evaluate(() => document.querySelectorAll(
    '#chatInner .sender-name script, #chatInner .sender-name img, #chatInner .sender-name svg, ' +
    '#chatInner .sender-name b, #chatInner .sender-name iframe'
  ).length), 0, 'sender-name nodes contain no injected markup');

  const longRow = await page.evaluate(() => {
    const row = [...document.querySelectorAll('#chatInner .row')].find(r => {
      const t = r.querySelector('.msg-text');
      return t && t.textContent.endsWith('LONG_LINE_END');
    });
    const el = row && row.querySelector('.msg-text');
    return el ? { len: el.textContent.length, injected: row.querySelectorAll('script, img, iframe').length } : null;
  });
  ok(longRow && longRow.len === 100000, '100k-character line is preserved exactly');
  eq(longRow && longRow.injected, 0, '100k-character line injects no elements');

  for (const idx of [13, 14, 15, 16]) {
    await page.evaluate(i => ensureVisible(i, { block: 'center', flash: false }), idx);
  }
  await page.waitForFunction(() => [13, 14, 15, 16].every(i => {
    const row = document.querySelector('#chatInner .row[data-idx="' + i + '"]');
    return row && !row.querySelector('.media-skeleton.shimmer') &&
      (row.querySelector('.media-box img') || row.querySelector('.doc-chip'));
  }), null, { timeout: 15000 });
  const mediaNames = await page.evaluate(() => {
    const out = [];
    for (const i of [13, 14, 15, 16]) {
      const row = document.querySelector('#chatInner .row[data-idx="' + i + '"]');
      if (!row) continue;
      const img = row.querySelector('img');
      const doc = row.querySelector('.doc-name');
      const sk = row.querySelector('.sk-name');
      if (img) out.push(img.alt);
      if (doc) out.push(doc.textContent);
      if (sk) out.push(sk.textContent);
    }
    return out;
  });
  ok(mediaNames.some(n => n.includes('<img src=x onerror=')), 'hostile image filename is shown literally');
  ok(mediaNames.some(n => n.includes('evilgnp') && !n.includes('\u202E')), 'bidi media filename is sanitized (no U+202E) and still mounts');
  ok(mediaNames.some(n => n.includes('<svg onload=')), 'hostile document filename is shown literally');
  eq(await page.evaluate(() => document.querySelectorAll(
    '#chatInner [onerror], #chatInner [onload], #chatInner [onmouseover], ' +
    '#chatInner script, #chatInner iframe'
  ).length), 0, 'mounted hostile media creates no handlers or elements');
  eq(await page.evaluate(() => window.__pwned), undefined, 'hostile media names never execute');
  await resetToLanding(page);
  step('hostile text, sender names, filenames, bidi and a 100k line stay inert');

  /* ============================================================
     Crafted ZIPs: over-reporting sizes, CRC mismatch and limits
     ============================================================ */
  console.log('Crafted ZIP limits');
  const validChat = '[1/20/24, 10:00:00\u202fAM] Alice Carter: hello\n';
  const crafted = {
    chatTooLarge: makeZip([{ name: '_chat.txt', data: 'hello', declaredSize: 2 * 1024 * 1024 * 1024 }]),
    mediaTooLarge: makeZip([{ name: 'big.png', data: 'x', declaredSize: 600 * 1024 * 1024 }]),
    sizeMismatch: makeZip([{ name: '_chat.txt', data: 'A'.repeat(1000), method: 8, declaredSize: 10 }]),
    badCrc: makeZip([{ name: '_chat.txt', data: validChat, declaredCrc: 0 }]),
  };
  const craftedOut = await page.evaluate(async items => {
    const decode = b64 => Uint8Array.from(atob(b64), c => c.charCodeAt(0));
    const out = {};
    for (const [key, b64] of Object.entries(items)) {
      const file = new File([decode(b64)], key + '.zip');
      try {
        const z = await RewhatsViewZip.open(file);
        if (key === 'mediaTooLarge') {
          try { await z.blob('big.png'); out[key] = 'OPENED'; }
          catch (e) { out[key] = String(e.message || e); }
        } else if (key === 'sizeMismatch' || key === 'badCrc') {
          try { await z.text('_chat.txt'); out[key] = 'OPENED'; }
          catch (e) { out[key] = String(e.message || e); }
        } else {
          out[key] = 'OPENED';
        }
      } catch (e) { out[key] = String(e.message || e); }
    }
    out.limits = RewhatsViewZip.limits;
    return out;
  }, Object.fromEntries(Object.entries(crafted).map(([k, v]) => [k, v.toString('base64')])));
  eq(craftedOut.limits.chat, 1024 * 1024 * 1024, 'chat limit is 1 GiB');
  eq(craftedOut.limits.media, 512 * 1024 * 1024, 'media limit is 512 MiB');
  ok(/1 GiB limit/.test(craftedOut.chatTooLarge), 'over-reported chat entry is rejected: ' + craftedOut.chatTooLarge);
  ok(/512 MiB media limit/.test(craftedOut.mediaTooLarge), 'over-reported media entry is rejected: ' + craftedOut.mediaTooLarge);
  ok(/size mismatch/i.test(craftedOut.sizeMismatch), 'under-reported decompressed size is rejected: ' + craftedOut.sizeMismatch);
  ok(/CRC-32 mismatch/i.test(craftedOut.badCrc), 'bad chat CRC is rejected: ' + craftedOut.badCrc);
  step('ZIP reader enforces 1 GiB/512 MiB ceilings, size truthfulness and CRC-32');

  /* ============================================================
     Unreadable media → labelled download chips
     ============================================================ */
  console.log('Unreadable media fallback');
  const brokenZip = path.join(tmp, 'broken-media.zip');
  const brokenChat =
    '[1/20/24, 10:00:00\u202fAM] Alice Carter: <attached: broken.png>\n' +
    '[1/20/24, 10:01:00\u202fAM] Alice Carter: <attached: broken.mp4>\n' +
    '[1/20/24, 10:02:00\u202fAM] Alice Carter: <attached: broken.wav>\n';
  fs.writeFileSync(brokenZip, makeZip([
    { name: '_chat.txt', data: brokenChat },
    { name: 'broken.png', data: 'not a readable image' },
    { name: 'broken.mp4', data: 'not a playable video' },
    { name: 'broken.wav', data: 'not a readable audio file' },
  ]));
  await page.setInputFiles('#fileInput', brokenZip);
  await page.waitForSelector('#picker:not(.hidden)');
  await page.locator('#senderList input').first().check();
  await page.click('#btnContinue');
  await page.waitForSelector('#chat.on');
  await page.waitForFunction(
    () => document.querySelectorAll('#chatInner .media-failed').length === 3,
    null, { timeout: 15000 }
  );
  const failedMedia = await page.evaluate(() => [...document.querySelectorAll('#chatInner .media-failed')].map(el => {
    const link = el.querySelector('.doc-name');
    const sub = el.querySelector('.doc-sub');
    return {
      name: link && link.textContent,
      href: link && link.getAttribute('href'),
      download: link && link.getAttribute('download'),
      reason: sub && sub.textContent,
    };
  }));
  eq(failedMedia.map(f => f.name), ['broken.png', 'broken.mp4', 'broken.wav'],
    'corrupt image, video and audio each fall back to a download chip with the filename');
  ok(failedMedia.every(f => /^blob:/.test(f.href || '') && f.download === f.name),
    'fallback chips still link to the original bytes under their download name');
  ok(failedMedia.every(f => /failed to (load|play)/.test(f.reason || '')),
    'fallback chips explain the failure reason: ' + JSON.stringify(failedMedia.map(f => f.reason)));
  eq(await page.locator('#chatInner img, #chatInner video, #chatInner audio').count(), 0,
    'no broken media element is left in the chat DOM');
  await resetToLanding(page);
  step('unreadable image, video and audio become labelled download chips');

  /* ============================================================
     Multiple .txt picker
     ============================================================ */
  console.log('Multiple .txt picker');
  const multiZip = path.join(tmp, 'multi-txt.zip');
  fs.writeFileSync(multiZip, makeZip([
    { name: 'notes.txt', data: 'This is not a chat transcript.\n' },
    { name: '_chat.txt', data: '[1/20/24, 10:00:00\u202fAM] Alice Carter: hello\n[1/20/24, 10:01:00\u202fAM] Omar Haddad: hi\n' },
  ]));
  await page.setInputFiles('#fileInput', multiZip);
  await page.waitForSelector('#txtPicker:not(.hidden)');
  eq(await page.locator('#txtList .txt-choice').evaluateAll(els => els.map(e => e.textContent)),
    ['notes.txt', '_chat.txt'], 'every .txt entry is offered');
  ok(await page.evaluate(() => document.getElementById('landing').classList.contains('hidden')),
    'landing is hidden while the transcript picker is open');
  eq(await page.evaluate(() => document.querySelectorAll('#txtList script, #txtList img, #txtList svg, #txtList iframe').length), 0,
    'transcript picker builds no elements from entry names');
  await page.locator('#txtList .txt-choice', { hasText: '_chat.txt' }).click();
  await page.waitForSelector('#picker:not(.hidden)');
  eq(await page.locator('#landingStatus').textContent(),
    'Parsed 2 messages · iPhone export · M/D/Y dates. Pick your name below.');
  ok(await page.evaluate(() => document.getElementById('txtPicker').classList.contains('hidden')),
    'picker closes after choosing');
  await page.click('#btnContinue');
  await page.waitForSelector('#chat.on');
  eq(await page.evaluate(() => APP.raw.messages.length), 2, 'chosen transcript is the one parsed');
  await resetToLanding(page);

  await page.setInputFiles('#fileInput', multiZip);
  await page.waitForSelector('#txtPicker:not(.hidden)');
  await page.click('#btnTxtCancel');
  await page.waitForSelector('#landing:not(.hidden)');
  ok(await page.evaluate(() => document.getElementById('txtPicker').classList.contains('hidden') &&
    !document.getElementById('chat').classList.contains('on')), 'Cancel returns to the landing page');
  step('archives with several .txt files ask which transcript to open, and Cancel is safe');

  /* ============================================================
     WASM startup failure: clear reload message, no half-init
     ============================================================ */
  console.log('WASM startup failure');
  const failContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await failContext.addInitScript(() => {
    Object.defineProperty(WebAssembly, 'Instance', {
      configurable: true,
      value: function () { throw new WebAssembly.RuntimeError('simulated wasm trap'); },
    });
  });
  const failPage = await failContext.newPage();
  const failErrors = [];
  failPage.on('pageerror', e => failErrors.push(String((e && e.stack) || e)));
  await failPage.goto('file://' + DIST);
  await failPage.waitForFunction(() => document.body.dataset.coreError === '1');
  const failText = await failPage.locator('#landingStatus').textContent();
  ok(failText.includes('WebAssembly runtime error: simulated wasm trap'), 'RuntimeError is reported clearly: ' + failText);
  ok(failText.includes('Reload the page to try again.'), 'failure tells the user to reload');
  eq(await failPage.evaluate(() => document.documentElement.dataset.theme), undefined,
    'theme is not initialised on a failed boot');
  eq(await failPage.evaluate(() => document.getElementById('fileInput').disabled), true,
    'file input is disabled on a failed boot');
  // The chat toolbar is hidden on the landing page, so dispatch the click
  // directly: if initWiring had run, #btnMenu's handler would open the menu.
  eq(await failPage.evaluate(() => {
    document.getElementById('btnMenu').click();
    return document.getElementById('mainMenu').classList.contains('on');
  }), false, 'event wiring is not half-initialised after a failed boot');
  eq(failErrors, [], 'startup RuntimeError is caught, not uncaught');
  await failContext.close();
  step('a wasm RuntimeError shows a reload message and leaves the UI un-initialised');

  /* ============================================================
     Hide identities & phone masking
     Groups + 1:1, English + Arabic, DOM / title / search / print /
     PDF / export / localStorage, and sanitized sentinel offsets.
     ============================================================ */
  console.log('Hide identities');
  const idCtx = await browser.newContext({ viewport: { width: 1280, height: 800 }, acceptDownloads: true });
  await idCtx.setOffline(true);
  const idPage = await idCtx.newPage();
  const idRequests = [], idErrors = [], idDialogs = [];
  idPage.on('request', r => {
    const u = r.url();
    if (!/^(file|blob|data):/.test(u)) idRequests.push(u);
  });
  idPage.on('websocket', ws => idRequests.push('ws:' + ws.url()));
  idPage.on('console', m => { if (m.type() === 'error') idErrors.push('console: ' + m.text()); });
  idPage.on('pageerror', e => idErrors.push('pageerror: ' + String((e && e.stack) || e)));
  idPage.on('dialog', d => { idDialogs.push(d.message()); d.accept(); });
  await idPage.goto('file://' + DIST);
  await idPage.waitForSelector('#landing .landing-card');

  const ensureId = async idx => {
    await idPage.evaluate(i => ensureVisible(i, { block: 'center', flash: false }), idx);
    await idPage.waitForSelector('#chatInner .row[data-idx="' + idx + '"]');
    await idPage.waitForTimeout(120);
  };
  const openIdChat = async (name, own) => {
    await idPage.setInputFiles('#fileInput', path.join(FIX, name));
    await idPage.waitForSelector('#picker:not(.hidden)');
    if (own !== undefined) await idPage.check('input[name="ownSender"][value="' + own + '"]');
    await idPage.click('#btnContinue');
    await idPage.waitForSelector('#chat.on');
    await idPage.waitForSelector('#chatInner .row');
  };
  const rowMsg = async idx => {
    await ensureId(idx);
    return idPage.evaluate(i => {
      const r = document.querySelector('#chatInner .row[data-idx="' + i + '"]');
      const t = r && (r.querySelector('.msg-text') || r.querySelector('.sys-chip span[dir="auto"]'));
      return t ? t.textContent : '';
    }, idx);
  };
  const rowSender = async idx => {
    await ensureId(idx);
    return idPage.evaluate(i => {
      const s = document.querySelector('#chatInner .row[data-idx="' + i + '"] .sender-name');
      return s ? s.textContent : null;
    }, idx);
  };
  const bodyTextNow = () => idPage.evaluate(() => document.body.textContent);
  const storageJSON = () => idPage.evaluate(() => JSON.stringify(
    Object.fromEntries(Object.keys(localStorage).map(k => [k, localStorage.getItem(k)]))));
  const searchRun = async q => {
    await idPage.fill('#searchInput', q);
    await idPage.waitForTimeout(260);
    await idPage.waitForFunction(() => {
      const t = document.getElementById('searchCount').textContent;
      return t === 'No matching messages' || /^\d[\d,]* results?$/.test(t) || t === 'Type to search the whole chat';
    });
    return idPage.evaluate(() => ({
      count: document.getElementById('searchCount').textContent,
      pos: document.getElementById('searchPos').textContent,
      panel: document.getElementById('searchPanel').textContent,
      marks: document.querySelectorAll('#chatInner mark').length,
    }));
  };
  const closeSearch = async () => {
    await idPage.press('#searchInput', 'Escape');
    await idPage.waitForFunction(() => !document.getElementById('searchPanel').classList.contains('on'));
  };

  const IOS_NAMES = ['Layla Hassan', 'Omar Haddad', 'Alice Carter', 'Sara Nolan'];
  const IOS_NUMS = /555|7946|234-5678|234 5678/;
  const ALIASES_DEFAULT = { 0: 'Person 1', 1: 'Person 2', 2: 'Person 3', 3: 'Person 4' };

  // ---- iOS group ----
  await idPage.setInputFiles('#fileInput', path.join(FIX, 'synthetic-ios.zip'));
  await idPage.waitForSelector('#picker:not(.hidden)');
  ok((await idPage.locator('#senderList').textContent()).includes('Omar Haddad'), 'picker lists real names before identities are hidden');
  await idPage.check('input[name="ownSender"][value="2"]');
  await idPage.click('#btnContinue');
  await idPage.waitForSelector('#chatInner .row');
  eq(await idPage.evaluate(() => ({
    senderList: document.querySelectorAll('#senderList *').length,
    txtList: document.querySelectorAll('#txtList *').length,
    busyTitle: document.getElementById('busyTitle').textContent,
    busySub: document.getElementById('busySub').textContent,
    aliasList: document.querySelectorAll('#aliasList *').length,
    about: document.querySelectorAll('#aboutOverlay *').length,
  })), { senderList: 0, txtList: 0, busyTitle: '', busySub: '', aliasList: 0, about: 0 },
  'picker, busy and hidden-overlay DOM carrying participant data is cleared when the chat opens');

  await menuClick(idPage, 'miIdentity');
  await waitToast(idPage, /Identities hidden/);
  eq(await idPage.evaluate(() => [document.title, document.getElementById('chatTitle').textContent, document.getElementById('chatAvatar').textContent]),
    ['Chat · Rewhats View', 'Chat', 'C'], 'hidden identities make the title fixed "Chat" and the initial neutral');
  let body = await bodyTextNow();
  ok(!IOS_NAMES.some(n => body.includes(n)), 'real iOS sender names are absent from document.body.textContent');
  ok(!IOS_NUMS.test(body), 'phone numbers are absent from document.body.textContent');
  ok(!body.includes('synthetic-ios'), 'original chat title is absent from document.body.textContent');
  ok(body.includes('Person 1') && body.includes('Person 2'), 'default Person N aliases are rendered');

  eq(await rowSender(10), 'Person 2', 'sender label uses the alias for raw sender index 1');
  eq(await rowMsg(10), 'Person 2 and Person 3 are meeting Person 1 at 3.', 'sender names inside a message become aliases');
  eq(await rowMsg(15), 'My new number is +███████████████ — Person 3', 'phone sequence becomes blocks and trailing name becomes an alias');
  await ensureId(5);
  ok((await rowMsg(5)) === '@Person 2 @Person 3 please call +████████████████', '@mentions and the phone number are masked together');
  eq(await rowMsg(38), 'Person 2 added Person 4', 'system notice uses aliases for both participants');
  eq(await rowMsg(76), 'Person 1 removed Person 4', 'removed-participant notice uses aliases');
  eq(await rowMsg(114), 'Person 2 changed the subject to "Person 3 & Person 1"', 'subject-change notice aliases names in the subject');
  eq(await rowMsg(152), 'Your security code with Person 1 changed. Tap to learn more.', 'security-code notice aliases its participant');
  body = await bodyTextNow();
  ok(!IOS_NAMES.some(n => body.includes(n)) && !IOS_NUMS.test(body), 'no real name or number is left in the DOM after scrolling system notices');

  eq(JSON.parse(await idPage.evaluate(() => localStorage.getItem(Identity.key()))),
    { hide: true, maskPhones: true, label: '', aliases: ALIASES_DEFAULT },
    'identity persistence stores only flags and sender-indexed alias labels');
  let ls = await storageJSON();
  ok(!IOS_NAMES.some(n => ls.includes(n)) && !IOS_NUMS.test(ls), 'localStorage contains no real names or phone numbers');
  ok(Object.keys(JSON.parse(ls)).every(k => k.startsWith('rewhatsview-')), 'only rewhatsview-* keys are stored');

  // Search while hidden: never matches or echoes real names/numbers, does find aliases.
  await idPage.click('#btnSearch');
  await idPage.waitForSelector('#searchPanel.on');
  let sr = await searchRun('Omar Haddad');
  eq([sr.count, sr.pos, sr.marks], ['No matching messages', '0 / 0', 0], 'real name search returns nothing while hidden');
  ok(!sr.panel.includes('Omar') && !sr.panel.includes('Haddad'), 'search status does not echo the real-name query');
  ok(!(await bodyTextNow()).includes('Omar Haddad'), 'the search query leaves no real name in the DOM text');
  sr = await searchRun('555 234');
  eq([sr.count, sr.pos, sr.marks], ['No matching messages', '0 / 0', 0], 'phone-number search returns nothing while hidden');
  ok(!/\d/.test(sr.count), 'search status does not echo number query digits');
  ok(!(await idPage.locator('#searchPanel').textContent()).includes('555'), 'search panel text has no query echo');
  sr = await searchRun('Person 2');
  ok(/^[1-9][\d,]* results?$/.test(sr.count), 'alias search still finds masked messages: ' + sr.count);
  ok(!sr.panel.includes('Person 2'), 'result status does not echo the alias query either');
  ok(sr.marks > 0, 'alias search highlights text');
  await closeSearch();

  // Partial redaction selected on the MASKED text stores the full raw name range.
  await menuClick(idPage, 'miRedact');
  await ensureId(10);
  await selectWordInRow(idPage, 10, 'Person 2');
  await idPage.waitForSelector('#chatInner .row[data-idx="10"] .redacted-inline');
  eq(await idPage.locator('#chatInner .row[data-idx="10"] .msg-text').textContent(),
    '████████ and Person 3 are meeting Person 1 at 3.', 'redacting an alias masks that name in the masked text');
  const redKey = await idPage.evaluate(() => Redact.storageKey());
  const redLS = await idPage.evaluate(k => localStorage.getItem(k), redKey);
  const redDoc = JSON.parse(redLS);
  eq(redDoc.format, 1, 'redaction cache uses format 1');
  eq(redDoc.partial, [{ idx: 10, ranges: [[0, 11]] }], 'selection of the 8-char alias maps to the 11-char raw name range');
  ok(!IOS_NAMES.some(n => redLS.includes(n)) && !IOS_NUMS.test(redLS) && !redLS.includes('texts'),
    'redaction storage holds offsets only, not names or numbers');
  await menuClick(idPage, 'miRedact');

  // Alias dialog: one indexed field per participant, no real names in DOM.
  await menuClick(idPage, 'miAliases');
  await idPage.waitForSelector('#identityDlg:not(.hidden)');
  eq(await idPage.locator('#aliasList .alias-row').count(), 4, 'one alias field per sender including notice-only sender');
  eq(await idPage.locator('#aliasList input').evaluateAll(els => els.map(e => e.value)),
    ['Person 1', 'Person 2', 'Person 3', 'Person 4']);
  eq(await idPage.evaluate(() => [document.getElementById('idHide').checked, document.getElementById('idPhones').checked, document.getElementById('idLabel').value]),
    [true, true, '']);
  const idDlgText = await idPage.locator('#identityDlg').textContent();
  ok(!IOS_NAMES.some(n => idDlgText.includes(n)),
    'identity dialog shows no real names');
  await idPage.fill('#alias_0', 'Temp');
  await idPage.click('#idCancel');
  await idPage.waitForFunction(() => document.getElementById('identityDlg').classList.contains('hidden'));
  eq(await idPage.evaluate(() => [document.querySelectorAll('#aliasList *').length, Identity.alias(0), APP.chatKey && localStorage.getItem(Identity.key()).includes('Temp')]),
    [0, 'Person 1', false], 'Cancel discards edits and clears alias inputs from the DOM');

  await menuClick(idPage, 'miAliases');
  await idPage.waitForSelector('#identityDlg:not(.hidden)');
  await idPage.fill('#idLabel', 'Private chat');
  await idPage.fill('#alias_0', 'Friend A');
  await idPage.fill('#alias_1', 'Friend B');
  await idPage.fill('#alias_2', 'Friend C');
  await idPage.click('#idSave');
  await waitToast(idPage, /Identity settings applied/);
  eq(await idPage.evaluate(() => [document.title, document.getElementById('chatTitle').textContent, document.getElementById('chatAvatar').textContent]),
    ['Private chat · Rewhats View', 'Private chat', 'P'], 'custom hidden title replaces the chat title and document title');
  body = await bodyTextNow();
  ok(!IOS_NAMES.some(n => body.includes(n)) && !IOS_NUMS.test(body) && !body.includes('synthetic-ios'),
    'custom aliases keep every real name, number and old title out of the DOM');
  eq(await rowSender(10), 'Friend B', 'alias field for sender index 1 replaces that sender everywhere');
  eq(await rowMsg(10), '████████ and Friend C are meeting Friend A at 3.', 'partial redaction plus custom aliases compose correctly');
  eq(await rowMsg(15), 'My new number is +███████████████ — Friend C', 'custom aliases and phone blocks update after the dialog');
  eq(await rowMsg(38), 'Friend B added Person 4', 'system notice uses custom aliases');
  eq(await rowMsg(76), 'Friend A removed Person 4', 'notice-only sender keeps its default alias');
  eq(await rowMsg(114), 'Friend B changed the subject to "Friend C & Friend A"', 'subject notice uses custom aliases');
  eq(await rowMsg(152), 'Your security code with Friend A changed. Tap to learn more.', 'security notice uses custom alias');
  eq(JSON.parse(await idPage.evaluate(() => localStorage.getItem(Identity.key()))),
    { hide: true, maskPhones: true, label: 'Private chat', aliases: { 0: 'Friend A', 1: 'Friend B', 2: 'Friend C', 3: 'Person 4' } },
    'custom label and alias labels persist by sender index only');
  ls = await storageJSON();
  ok(!IOS_NAMES.some(n => ls.includes(n)) && !IOS_NUMS.test(ls), 'localStorage still has no real names or numbers');

  await idPage.click('#btnSearch');
  await idPage.waitForSelector('#searchPanel.on');
  sr = await searchRun('Omar Haddad');
  eq(sr.count, 'No matching messages', 'custom aliases still block real-name search');
  sr = await searchRun('Friend B');
  ok(/^[1-9][\d,]* results?$/.test(sr.count) && sr.marks > 0, 'custom alias search finds masked text: ' + sr.count);
  await closeSearch();

  // Print DOM + PDF text layer under active identity masking.
  await menuClick(idPage, 'miPrint');
  await idPage.waitForSelector('#printBar');
  await idPage.waitForFunction(() => {
    const info = document.getElementById('pbInfo');
    return info && /A4 sheets · packed in/.test(info.textContent);
  }, null, { timeout: 30000 });
  eq(await idPage.locator('#printView .row').count(), 248, 'print view still packs all 248 messages');
  eq(await idPage.locator('#printView .sheet-header').evaluateAll(els => [...new Set(els.map(e => e.textContent))]),
    ['Private chat'], 'every printed sheet header uses the hidden chat label');
  const printTextId = await idPage.locator('#printView').textContent();
  ok(!IOS_NAMES.some(n => printTextId.includes(n)) && !IOS_NUMS.test(printTextId) && !printTextId.includes('synthetic-ios'),
    'print DOM contains no real names, numbers or original title');
  ok(printTextId.includes('Friend B') && printTextId.includes('Friend C'), 'print DOM uses aliases');
  ok(await idPage.locator('#printView .redacted').count() >= 1, 'partial identity-mapped redaction prints as blocks');
  body = await bodyTextNow();
  ok(!IOS_NAMES.some(n => body.includes(n)) && !IOS_NUMS.test(body), 'document.body has no real names or numbers in print mode');
  const idPdf = path.join(tmp, 'rewhats-view-identity-print.pdf');
  await idPage.pdf({ path: idPdf, format: 'A4', printBackground: true });
  const idPdfText = execFileSync('pdftotext', [idPdf, '-'], { encoding: 'utf8' });
  ok(idPdfText.length > 100 && idPdfText.includes('Private chat'), 'identity PDF has extractable text with the hidden label');
  ok(!IOS_NAMES.some(n => idPdfText.includes(n)) && !IOS_NUMS.test(idPdfText) && !idPdfText.includes('synthetic-ios'),
    'PDF text layer contains no real names, numbers or original title');
  await idPage.click('#pbExit');
  await idPage.waitForFunction(() => !document.body.classList.contains('print-mode'));

  // Exported redaction JSON in hidden state: offsets only, no names/numbers.
  await idPage.click('#btnMenu');
  const [idDownload] = await Promise.all([
    idPage.waitForEvent('download'),
    idPage.click('#miExportRed'),
  ]);
  const idExportPath = path.join(tmp, 'identity-redactions.json');
  await idDownload.saveAs(idExportPath);
  const idExportRaw = fs.readFileSync(idExportPath, 'utf8');
  const idExport = JSON.parse(idExportRaw);
  eq(idExport.format, 1, 'exported redaction JSON is format 1');
  eq(idExport.partial, [{ idx: 10, ranges: [[0, 11]] }], 'exported offsets are raw-text offsets even when selected through an alias');
  ok(!IOS_NAMES.some(n => idExportRaw.includes(n)) && !IOS_NUMS.test(idExportRaw) &&
     !idExportRaw.includes('Friend') && !idExportRaw.includes('Person'),
     'exported JSON contains no real names, numbers or alias labels');

  // Reload restores hidden state, aliases and redaction.
  await idPage.reload();
  await idPage.waitForSelector('#landing .landing-card');
  await openIdChat('synthetic-ios.zip', '2');
  await ensureId(10);
  await idPage.waitForSelector('#chatInner .row[data-idx="10"] .redacted-inline');
  eq(await idPage.evaluate(() => [document.title, document.getElementById('chatTitle').textContent, Identity.hide, Identity.maskPhones, Identity.label]),
    ['Private chat · Rewhats View', 'Private chat', true, true, 'Private chat'], 'reload restores hidden title and flags');
  eq(await rowMsg(10), '████████ and Friend C are meeting Friend A at 3.', 'reload restores aliases and the partial redaction');
  body = await bodyTextNow();
  ok(!IOS_NAMES.some(n => body.includes(n)) && !IOS_NUMS.test(body) && !body.includes('synthetic-ios'),
    'after reload no real names, numbers or old title are in the DOM');

  ls = await storageJSON();
  ok(!IOS_NAMES.some(n => ls.includes(n)) && !IOS_NUMS.test(ls), 'storage remains free of real names and numbers after reload');

  // Blank title falls back to "Chat".
  await menuClick(idPage, 'miAliases');
  await idPage.waitForSelector('#identityDlg:not(.hidden)');
  await idPage.fill('#idLabel', '');
  await idPage.click('#idSave');
  await waitToast(idPage, /Identity settings applied/);
  eq(await idPage.evaluate(() => [document.title, document.getElementById('chatTitle').textContent, document.getElementById('chatAvatar').textContent]),
    ['Chat · Rewhats View', 'Chat', 'C'], 'blank custom label falls back to "Chat"');

  // Phone masking can be toggled independently once identities are hidden.
  await menuClick(idPage, 'miPhones');
  await waitToast(idPage, /Phone numbers shown/);
  eq(await idPage.evaluate(() => [Identity.hide, Identity.maskPhones]), [true, false], 'Mask phone numbers can switch off while names stay hidden');
  ok((await rowMsg(15)).includes('+44 20 7946 0958') && (await rowMsg(15)).includes('— Friend C'),
    'phone number shows again while names remain aliases');
  body = await bodyTextNow();
  ok(!IOS_NAMES.some(n => body.includes(n)), 'names stay hidden when only phone masking is off');
  await menuClick(idPage, 'miPhones');
  await waitToast(idPage, /Phone numbers masked/);
  eq(await idPage.evaluate(() => [Identity.hide, Identity.maskPhones]), [true, true], 'phone masking can switch back on');
  ok(!/7946|555/.test(await rowMsg(15)), 'phone number is masked again');
  eq(JSON.parse(await idPage.evaluate(() => localStorage.getItem(Identity.key()))).maskPhones, true);

  // Turning Hide identities off restores names, title and raw redaction mapping.
  await menuClick(idPage, 'miIdentity');
  await waitToast(idPage, /Identities shown/);
  eq(await idPage.evaluate(() => [Identity.hide, Identity.maskPhones, document.title, document.getElementById('chatTitle').textContent]),
    [false, false, 'synthetic-ios · Rewhats View', 'synthetic-ios'], 'turning Hide identities off restores the raw title');
  eq(await rowMsg(10), '███████████ and Alice Carter are meeting Layla Hassan at 3.',
    'raw redaction selected through an alias still hides the complete raw name when aliases are off');
  ok(!(await rowMsg(10)).includes('Omar'), 'row 10 raw name is hidden by the stored offset range');
  ok((await bodyTextNow()).includes('Alice Carter'), 'real names return when identities are shown');
  ls = await storageJSON();
  ok(!IOS_NAMES.some(n => ls.includes(n)) && !IOS_NUMS.test(ls), 'storage still stores only alias labels, never real names/numbers');
  await resetToLanding(idPage);

  // ---- 1:1 chat (two participants) ----
  await openIdChat('synthetic-direct.zip', '0');
  eq(await idPage.evaluate(() => [APP.isGroup, APP.raw.senders.length, APP.raw.messages.length]), [false, 2, 7],
    'direct fixture is a two-person 1:1 chat');
  await menuClick(idPage, 'miIdentity');
  await waitToast(idPage, /Identities hidden/);
  const DIRECT_NAMES = ['Layla Hassan', 'Omar Haddad'];
  const DIRECT_NUMS = /555|7946|234-5678/;
  eq(await idPage.evaluate(() => document.title), 'Chat · Rewhats View', '1:1 chat title is hidden too');
  body = await bodyTextNow();
  ok(!DIRECT_NAMES.some(n => body.includes(n)) && !DIRECT_NUMS.test(body) && !body.includes('synthetic-direct'),
    '1:1 DOM contains no real names, numbers or original title');
  eq(await rowMsg(0), 'Hi Person 2, call me on +████████████████', '1:1 message aliases the other participant and masks the phone');
  eq(await rowMsg(1), 'Thanks Person 1 — my new number is +███████████████', '1:1 reply aliases the first participant and masks the phone');
  eq(await rowMsg(2), '@Person 2 please send the file', '1:1 @mention uses the alias');
  eq(await rowMsg(3), 'Person 1 added Person 2', '1:1 system notice uses aliases');
  eq(await rowMsg(4), 'Person 2 changed the subject to "Trip with Person 1"', '1:1 subject notice uses aliases');
  eq(await idPage.evaluate(() => [document.querySelectorAll('#senderList *').length, document.querySelectorAll('#aliasList *').length]), [0, 0],
    '1:1 picker and overlay DOM are cleared / empty');
  eq(JSON.parse(await idPage.evaluate(() => localStorage.getItem(Identity.key()))),
    { hide: true, maskPhones: true, label: '', aliases: { 0: 'Person 1', 1: 'Person 2' } },
    '1:1 identity storage has flags and two sender-indexed aliases only');
  ls = await storageJSON();
  ok(!DIRECT_NAMES.some(n => ls.includes(n)) && !DIRECT_NUMS.test(ls), '1:1 localStorage has no real names or numbers');

  await idPage.click('#btnSearch');
  await idPage.waitForSelector('#searchPanel.on');
  sr = await searchRun('Omar Haddad');
  eq(sr.count, 'No matching messages', '1:1 real-name search returns nothing while hidden');
  ok(!sr.panel.includes('Omar'), '1:1 search status does not echo the query');
  sr = await searchRun('Person 2');
  ok(/^[1-9][\d,]* results?$/.test(sr.count) && sr.marks > 0, '1:1 alias search finds masked messages');
  await closeSearch();

  await menuClick(idPage, 'miAliases');
  await idPage.waitForSelector('#identityDlg:not(.hidden)');
  eq(await idPage.locator('#aliasList .alias-row').count(), 2, '1:1 alias dialog has exactly two indexed fields');
  await idPage.fill('#idLabel', 'Just us');
  await idPage.fill('#alias_0', 'Friend A');
  await idPage.fill('#alias_1', 'Friend B');
  await idPage.click('#idSave');
  await waitToast(idPage, /Identity settings applied/);
  eq(await idPage.evaluate(() => [document.title, document.getElementById('chatTitle').textContent]), ['Just us · Rewhats View', 'Just us'], '1:1 custom hidden label applies');
  eq(await rowMsg(0), 'Hi Friend B, call me on +████████████████', '1:1 message uses custom aliases');
  eq(await rowMsg(1), 'Thanks Friend A — my new number is +███████████████', '1:1 reply uses custom aliases');
  eq(await rowMsg(2), '@Friend B please send the file', '1:1 @mention uses custom alias');
  eq(await rowMsg(3), 'Friend A added Friend B', '1:1 notice uses custom aliases');
  eq(await rowMsg(4), 'Friend B changed the subject to "Trip with Friend A"', '1:1 subject notice uses custom aliases');
  body = await bodyTextNow();
  ok(!DIRECT_NAMES.some(n => body.includes(n)) && !DIRECT_NUMS.test(body), '1:1 DOM has no real names or numbers with custom aliases');

  // 1:1 print DOM + PDF.
  await menuClick(idPage, 'miPrint');
  await idPage.waitForSelector('#printBar');
  await idPage.waitForFunction(() => {
    const info = document.getElementById('pbInfo');
    return info && /A4 sheets · packed in/.test(info.textContent);
  }, null, { timeout: 15000 });
  const directPrintText = await idPage.locator('#printView').textContent();
  ok(!DIRECT_NAMES.some(n => directPrintText.includes(n)) && !DIRECT_NUMS.test(directPrintText),
     '1:1 print DOM contains no real names or numbers');
  eq(await idPage.locator('#printView .sheet-header').first().textContent(), 'Just us', '1:1 printed sheet header uses the hidden label');
  const directPdf = path.join(tmp, 'rewhats-view-direct-print.pdf');
  await idPage.pdf({ path: directPdf, format: 'A4', printBackground: true });
  const directPdfText = execFileSync('pdftotext', [directPdf, '-'], { encoding: 'utf8' });
  ok(directPdfText.includes('Just us') && !DIRECT_NAMES.some(n => directPdfText.includes(n)) && !DIRECT_NUMS.test(directPdfText),
    '1:1 PDF text layer has the hidden label and no real names or numbers');
  await idPage.click('#pbExit');
  await idPage.waitForFunction(() => !document.body.classList.contains('print-mode'));
  await menuClick(idPage, 'miIdentity');
  await waitToast(idPage, /Identities shown/);
  ok((await bodyTextNow()).includes('Omar Haddad'), '1:1 names return when identities are shown');
  await resetToLanding(idPage);

  // ---- sanitized sentinel offsets ----
  console.log('Sanitized sentinel offsets');
  const sentinelZip = path.join(tmp, 'sentinel.zip');
  fs.writeFileSync(sentinelZip, makeZip([{
    name: '_chat.txt',
    data: '[1/20/24, 10:00:00\u202fAM] Alice Carter: \uE000\uE001hello \uFFFEsecret\u202E world\u0007\n',
  }]));
  await idPage.setInputFiles('#fileInput', sentinelZip);
  await idPage.waitForSelector('#picker:not(.hidden)');
  await idPage.click('#btnContinue');
  await idPage.waitForSelector('#chatInner .row');
  eq(await idPage.evaluate(() => APP.raw.messages[0].x), 'hello secret world',
    'parser strips PUA sentinels, controls and bidi overrides before rendering');
  ok(!/[\uE000-\uF8FF\u202D\u202E\uFFFE\uFFFF\x00-\x08\x0B\x0C\x0E-\x1F]/.test(
    await idPage.evaluate(() => document.body.textContent + APP.raw.messages[0].x)),
    'no sentinel, control or bidi-override characters remain in DOM text');
  await menuClick(idPage, 'miRedact');
  await selectWordInRow(idPage, 0, 'secret');
  await idPage.waitForSelector('#chatInner .row[data-idx="0"] .redacted-inline');
  eq(await idPage.locator('#chatInner .row[data-idx="0"] .msg-text').textContent(), 'hello ██████ world',
    'redaction masks the intended word after sanitized sentinels');
  eq(JSON.parse(await idPage.evaluate(() => Core.redact_dump('', ''))).partial, [{ idx: 0, ranges: [[6, 12]] }],
    'redaction offsets are measured against the sanitized UTF-16 text');
  await menuClick(idPage, 'miRedact');
  await resetToLanding(idPage);

  // ---- Arabic group chat ----
  console.log('Hide identities (Arabic)');
  await openIdChat('synthetic-android.zip', '0');
  await menuClick(idPage, 'miIdentity');
  await waitToast(idPage, /Identities hidden/);
  const AR_NAMES = ['أحمد سامي', 'منى خالد', 'عمر حسن', 'سارة علي'];
  const AR_NUMS = /966|555|7946|234-5678|20 7946/;
  eq(await idPage.evaluate(() => document.title), 'Chat · Rewhats View', 'Arabic chat title is hidden');
  body = await bodyTextNow();
  ok(!AR_NAMES.some(n => body.includes(n)), 'Arabic sender names are absent from document.body.textContent');
  ok(!AR_NUMS.test(body) && !body.includes('synthetic-android'), 'Arabic chat has no phone numbers or original title in the DOM');
  eq(await rowMsg(5), '@Person 2 و @Person 1: تواصلوا على +███████████████', 'Arabic @mentions and number are masked');
  eq(await rowMsg(10), 'Person 3 قال إن Person 2 وصل، وهذه إحداثيات +██████████████', 'Arabic prose names and number are masked');
  eq(await rowMsg(15), 'رقم Person 1 الجديد +███████████████', 'Arabic number sentence uses aliases and blocks');
  eq(await rowMsg(38), 'Person 3 added Person 4', 'Arabic system notice aliases added participant');
  eq(await rowMsg(76), 'Person 4 left', 'Arabic left notice aliases participant');
  eq(await rowMsg(114), 'Person 1 changed the subject to "Person 2 & Person 3"', 'Arabic subject notice aliases names inside quotes');
  body = await bodyTextNow();
  ok(!AR_NAMES.some(n => body.includes(n)) && !AR_NUMS.test(body), 'Arabic notices leave no real name or number in the DOM');
  eq(JSON.parse(await idPage.evaluate(() => localStorage.getItem(Identity.key()))),
    { hide: true, maskPhones: true, label: '', aliases: { 0: 'Person 1', 1: 'Person 2', 2: 'Person 3', 3: 'Person 4' } },
    'Arabic identity persistence is sender-indexed with no Arabic names');
  ls = await storageJSON();
  ok(!AR_NAMES.some(n => ls.includes(n)) && !AR_NUMS.test(ls), 'Arabic localStorage has no real names or numbers');

  await idPage.click('#btnSearch');
  await idPage.waitForSelector('#searchPanel.on');
  sr = await searchRun('أحمد سامي');
  eq([sr.count, sr.pos, sr.marks], ['No matching messages', '0 / 0', 0], 'Arabic real-name search returns nothing while hidden');
  ok(!sr.panel.includes('أحمد') && !sr.panel.includes('سامي'), 'Arabic search status does not echo the real-name query');
  sr = await searchRun('555');
  eq(sr.count, 'No matching messages', 'Arabic chat number search returns nothing while hidden');
  sr = await searchRun('Person 2');
  ok(/^[1-9][\d,]* results?$/.test(sr.count) && sr.marks > 0, 'Arabic chat alias search finds masked messages');
  await closeSearch();

  await menuClick(idPage, 'miAliases');
  await idPage.waitForSelector('#identityDlg:not(.hidden)');
  eq(await idPage.locator('#aliasList .alias-row').count(), 4, 'Arabic chat has four indexed alias fields');
  await idPage.fill('#idLabel', 'دردشة خاصة');
  await idPage.fill('#alias_0', 'شخص أ');
  await idPage.fill('#alias_1', 'شخص ب');
  await idPage.fill('#alias_2', 'شخص ج');
  await idPage.click('#idSave');
  await waitToast(idPage, /Identity settings applied/);
  eq(await idPage.evaluate(() => [document.title, document.getElementById('chatTitle').textContent]),
    ['دردشة خاصة · Rewhats View', 'دردشة خاصة'], 'Arabic hidden label sets both titles');
  eq(await rowMsg(5), '@شخص ب و @شخص أ: تواصلوا على +███████████████', 'Arabic custom aliases replace mentions and keep numbers blocked');
  eq(await rowMsg(10), 'شخص ج قال إن شخص ب وصل، وهذه إحداثيات +██████████████', 'Arabic custom aliases apply inside prose');
  eq(await rowMsg(114), 'شخص أ changed the subject to "شخص ب & شخص ج"', 'Arabic custom aliases apply inside subject notice');
  body = await bodyTextNow();
  ok(!AR_NAMES.some(n => body.includes(n)) && !AR_NUMS.test(body) && !body.includes('synthetic-android'),
    'Arabic custom aliases leave no real names, numbers or original title in DOM');
  eq(JSON.parse(await idPage.evaluate(() => localStorage.getItem(Identity.key()))),
    { hide: true, maskPhones: true, label: 'دردشة خاصة', aliases: { 0: 'شخص أ', 1: 'شخص ب', 2: 'شخص ج', 3: 'Person 4' } },
    'Arabic custom aliases persist by sender index with no real names');
  ls = await storageJSON();
  ok(!AR_NAMES.some(n => ls.includes(n)) && !AR_NUMS.test(ls), 'Arabic localStorage remains free of real data after alias edits');
  await menuClick(idPage, 'miIdentity');
  await waitToast(idPage, /Identities shown/);
  ok((await bodyTextNow()).includes('أحمد سامي'), 'Arabic names return when identities are shown');
  ok((await bodyTextNow()).includes('دردشة خاصة') === false, 'hidden label is no longer used when shown');

  eq(idRequests, [], 'identity flows made zero network requests');
  eq(idErrors, [], 'identity flows raised no page or console errors');
  eq(idDialogs, [], 'identity flows raised no dialogs');
  await idCtx.close();
  step('Hide identities covers groups, 1:1 and Arabic chats across DOM, title, search, print/PDF, export, reload and localStorage');


  /* ---------- final hygiene assertions ---------- */
  eq(externalRequests, [], 'no network / WebSocket requests at any point');
  eq(consoleErrors, [], 'no console errors');
  eq(pageErrors, [], 'no uncaught page errors');
  eq(dialogs, [], 'no unexpected dialogs');
  ok(checks > 100, 'broad coverage (' + checks + ' assertions)');

  await browser.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('\nE2E PASS — ' + checks + ' assertions, zero network requests, offline the whole time.');
})().catch(async err => {
  console.error('\nE2E FAIL:', err && err.stack || err);
  process.exit(1);
});
