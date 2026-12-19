'use strict';
/* ============================================================
   Rewhats View cross-browser + mobile matrix (Playwright projects)
   ------------------------------------------------------------
   Runs under chromium, firefox, webkit, pixel-7 and iphone-14.
   Covers the user-facing flows (picker, chat, menu, search,
   redaction, Hide identities, jump-to-date) and audits the three required
   viewports for 44px touch targets and horizontal overflow.
   The deep offline suite remains tests/e2e/run.cjs.
   ============================================================ */

const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { test, expect } = require('playwright/test');

const ROOT = path.resolve(__dirname, '..', '..');
const DIST_URL = pathToFileURL(path.join(ROOT, 'dist', 'rewhats-view.html')).href;
const FIX = path.join(ROOT, 'target', 'fixtures');

const pageErrors = new Map();

test.beforeEach(async ({ page }) => {
  const list = [];
  pageErrors.set(page, list);
  page.on('pageerror', e => list.push('pageerror: ' + String((e && e.stack) || e)));
  page.on('console', m => {
    if (m.type() === 'error') list.push('console: ' + m.text());
  });
  page.on('request', r => {
    const u = r.url();
    if (!/^(file|blob|data):/.test(u)) list.push('network: ' + u);
  });
  page.on('dialog', async d => {
    list.push('dialog: ' + d.message());
    await d.dismiss();
  });
});

test.afterEach(async ({ page }) => {
  const list = pageErrors.get(page) || [];
  pageErrors.delete(page);
  expect(list, 'no page errors, console errors, dialogs or network requests').toEqual([]);
});

async function expectNoOverflow(page, label) {
  const wide = await page.evaluate(() => {
    const vw = window.innerWidth;
    const out = [];
    if (document.documentElement.scrollWidth > vw + 1)
      out.push({ el: 'html', scrollWidth: document.documentElement.scrollWidth, vw });
    if (document.body.scrollWidth > vw + 1)
      out.push({ el: 'body', scrollWidth: document.body.scrollWidth, vw });
    const containers = [
      '#landing:not(.hidden)', '#picker:not(.hidden)', '#txtPicker:not(.hidden)',
      '#chat.on', '#chatScroll', '#chatInner', '#searchPanel.on', '#mainMenu.on',
      '#jumpPop.on',
    ];
    for (const sel of containers) {
      for (const el of document.querySelectorAll(sel)) {
        if (el.scrollWidth > el.clientWidth + 1) {
          out.push({ el: sel, scrollWidth: el.scrollWidth, clientWidth: el.clientWidth });
        }
      }
    }
    return out;
  });
  expect(wide, label + ': horizontal overflow').toEqual([]);
}

async function expectTouchTargets(page, selectors, label) {
  const small = await page.evaluate(sels => {
    const out = [];
    for (const sel of sels) {
      for (const el of document.querySelectorAll(sel)) {
        const st = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        if (st.display === 'none' || st.visibility === 'hidden' ||
            r.width === 0 || r.height === 0) continue;
        if (r.width < 43.5 || r.height < 43.5) {
          out.push({
            sel, tag: el.tagName, id: el.id, cls: String(el.className),
            w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10,
          });
        }
      }
    }
    return out;
  }, selectors);
  expect(small, label + ': touch targets below 44px').toEqual([]);
}

async function expectInViewport(page, selector, label) {
  const r = await page.evaluate(sel => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const b = el.getBoundingClientRect();
    return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, vw: innerWidth, vh: innerHeight };
  }, selector);
  expect(r, label + ': ' + selector + ' exists').not.toBeNull();
  expect(r.left, label + ': ' + selector + ' left').toBeGreaterThanOrEqual(-0.5);
  expect(r.right, label + ': ' + selector + ' right').toBeLessThanOrEqual(r.vw + 0.5);
  expect(r.top, label + ': ' + selector + ' top').toBeGreaterThanOrEqual(-0.5);
  expect(r.bottom, label + ': ' + selector + ' bottom').toBeLessThanOrEqual(r.vh + 0.5);
}

test('offline boot, picker, chat, menu, redaction, identity hiding and search work', async ({ page }) => {
  await page.goto(DIST_URL);
  await expect(page.locator('#landing')).toBeVisible();
  await expect(page).toHaveTitle('Rewhats View');
  expect(await page.evaluate(() => [typeof Core.version, document.querySelector('meta[name="author"]').content])).toEqual(['undefined', 'Mo Zidan']);

  await page.setInputFiles('#fileInput', path.join(FIX, 'synthetic-ios.zip'));
  await page.waitForSelector('#picker:not(.hidden)');
  await expect(page.locator('#senderList label').first()).toBeVisible();
  await expectTouchTargets(page, ['#senderList label', '#btnContinue', '#btnPickerBack'], 'picker');
  await expectNoOverflow(page, 'picker');
  await page.locator('#senderList input').first().check();
  await page.click('#btnContinue');
  await expect(page.locator('#chat')).toHaveClass(/on/);
  await page.waitForSelector('#chatInner .row');

  // menu + whole-bubble redaction
  await page.click('#btnMenu');
  await expect(page.locator('#mainMenu')).toHaveClass(/on/);
  await page.click('#miRedact');
  await expect(page.locator('body')).toHaveClass(/redact-mode/);
  await expect(page.locator('#redactBanner')).toBeVisible();
  await page.locator('#chatInner .row:not(.sys):not(.call) .bubble').last().click();
  await expect(page.locator('#chatInner .redacted-placeholder')).toHaveCount(1);
  await page.click('#btnMenu');
  await page.click('#miRedact');
  await expect(page.locator('body')).not.toHaveClass(/redact-mode/);

  // search with Arabic folding
  await page.click('#btnSearch');
  await expect(page.locator('#searchPanel')).toHaveClass(/on/);
  await page.fill('#searchInput', 'احمد');
  await expect(page.locator('#searchCount')).not.toHaveText('');
  await expect(page.locator('#chatInner mark').first()).toBeVisible();
  await page.click('#btnSearchClose');
  await expect(page.locator('#searchPanel')).not.toHaveClass(/on/);

  // Hide identities: alias every sender, mask phones, and hide the title
  await page.click('#btnMenu');
  await page.click('#miIdentity');
  await expect(page).toHaveTitle('Chat · Rewhats View');
  await expect(page.locator('#chatTitle')).toHaveText('Chat');
  const hidden = await page.evaluate(() => document.body.textContent);
  expect(hidden).not.toMatch(/Layla Hassan|Omar Haddad|Alice Carter|Sara Nolan/);
  expect(hidden).toMatch(/Person 1/);
});

const VIEWPORTS = [
  { width: 360, height: 740 },
  { width: 390, height: 844 },
  { width: 820, height: 1180 },
];

test('responsive audit at 360x740, 390x844 and 820x1180', async ({ page }) => {
  for (const vp of VIEWPORTS) {
    const label = vp.width + 'x' + vp.height;
    await page.setViewportSize(vp);
    await page.goto(DIST_URL);
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await expect(page.locator('#landing')).toBeVisible();
    expect(await page.evaluate(() => [innerWidth, innerHeight])).toEqual([vp.width, vp.height]);

    // Landing
    await expectNoOverflow(page, label + ' landing');
    await expectTouchTargets(page, ['#dropZone', '.landing-card details summary'], label + ' landing');

    // Sender picker
    await page.setInputFiles('#fileInput', path.join(FIX, 'synthetic-ios.zip'));
    await page.waitForSelector('#picker:not(.hidden)');
    await expectNoOverflow(page, label + ' picker');
    await expectTouchTargets(page, ['#senderList label', '#btnContinue', '#btnPickerBack'], label + ' picker');
    await page.locator('#senderList input').first().check();
    await page.click('#btnContinue');
    await expect(page.locator('#chat')).toHaveClass(/on/);
    await page.waitForSelector('#chatInner .row');

    // Chat header + menu
    await expectNoOverflow(page, label + ' chat');
    await expectTouchTargets(page,
      ['#btnSearch', '#btnJump', '#btnTheme', '#btnMenu', '#scrollBottom'],
      label + ' chat header');
    await page.click('#btnMenu');
    await expect(page.locator('#mainMenu')).toHaveClass(/on/);
    await expectNoOverflow(page, label + ' menu');
    await expectInViewport(page, '#mainMenu', label + ' menu');
    await expectTouchTargets(page, ['#mainMenu .menu-item'], label + ' menu');

    // Redact mode + selection floating action
    await page.click('#miRedact');
    await expect(page.locator('body')).toHaveClass(/redact-mode/);
    await expect(page.locator('#redactBanner')).toBeVisible();
    await expectNoOverflow(page, label + ' redact banner');
    const selected = await page.evaluate(() => {
      // Pick a message that is actually inside the viewport: selecting an
      // off-screen row can be dropped by the browser when lazy media changes
      // layout in the same frame.
      const el = [...document.querySelectorAll('#chatInner .msg-text')]
        .reverse()
        .find(e => {
          const r = e.getBoundingClientRect();
          return e.textContent.trim().length > 8 && r.top >= 0 && r.bottom <= innerHeight;
        });
      if (!el) return null;
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      const node = walker.nextNode();
      if (!node) return null;
      const range = document.createRange();
      range.setStart(node, 0);
      range.setEnd(node, Math.min(3, node.nodeValue.length));
      const sel = getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
      return node.nodeValue.slice(0, 3);
    });
    expect(selected, label + ' selectable message text').toBeTruthy();
    await page.waitForSelector('#redactFloat.on', { timeout: 8000 });
    await expectInViewport(page, '#redactFloat', label + ' redact float');
    await expectTouchTargets(page, ['#redactFloat'], label + ' redaction');
    await page.click('#redactFloat');
    await page.waitForFunction(() =>
      document.querySelectorAll('#chatInner .redacted-inline, #chatInner .redacted-placeholder').length > 0);
    await page.click('#btnMenu');
    await page.click('#miRedact');
    await expect(page.locator('body')).not.toHaveClass(/redact-mode/);

    // Search panel
    await page.click('#btnSearch');
    await expect(page.locator('#searchPanel')).toHaveClass(/on/);
    await expectNoOverflow(page, label + ' search');
    await expectTouchTargets(page,
      ['#btnSearchClose', '#searchInput', '#searchClear', '#btnSearchUp', '#btnSearchDown'],
      label + ' search');
    const searchBox = await page.evaluate(() => {
      const r = document.getElementById('searchInput').getBoundingClientRect();
      return { w: r.width, h: r.height };
    });
    expect(searchBox.h).toBeGreaterThanOrEqual(43.5);
    await page.fill('#searchInput', 'احمد');
    await expect(page.locator('#searchCount')).not.toHaveText('');
    await page.click('#btnSearchClose');
    await expect(page.locator('#searchPanel')).not.toHaveClass(/on/);

    // Jump-to-date popover
    await page.click('#btnJump');
    await expect(page.locator('#jumpPop')).toHaveClass(/on/);
    await expectNoOverflow(page, label + ' jump');
    await expectInViewport(page, '#jumpPop', label + ' jump');
    await expectTouchTargets(page, ['#jumpDate', '#btnJumpGo'], label + ' jump');
    await page.keyboard.press('Escape');
    await expect(page.locator('#jumpPop')).not.toHaveClass(/on/);
  }
});
