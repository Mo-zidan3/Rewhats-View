'use strict';
/* ============================================================
   Rewhats View — progressive 4-up print packer
   ============================================================ */

const QUAD_FILL_PX_FRACTION = 0.94;
const BLANKS_BETWEEN_YEARS = 2;

const Print = {
  running: false,
  cancel: false,

  async enter() {
    if (this.running) return;
    const msgs = APP.raw.messages;
    const estimate = Math.ceil(msgs.length / 3.2 / 4) + 2;
    if (!confirmPrintHint(msgs.length, estimate)) return;
    this.running = true; this.cancel = false;

    // remember where we were — row index AND pixel offset, so exit()
    // can restore the exact reading position (not just the window)
    View.anchorIdx = View.first;
    const _sc = chatScroll();
    const _anchorRow = chatInner().querySelector('.row[data-idx="' + View.first + '"]');
    View.anchorOffset = _anchorRow ? _anchorRow.getBoundingClientRect().top - _sc.getBoundingClientRect().top : 0;

    const printView = document.getElementById('printView');
    printView.replaceChildren();

    const bar = document.createElement('div');
    bar.id = 'printBar';
    const mkButton = (id, label) => {
      const b = document.createElement('button');
      b.id = id;
      b.textContent = label;
      return b;
    };
    const exitBtn = mkButton('pbExit', 'Back to chat');
    const printBtn = mkButton('pbPrint', 'Print');
    const cancelBtn = mkButton('pbCancel', 'Cancel');
    cancelBtn.style.display = 'none';
    const infoEl = document.createElement('span');
    infoEl.className = 'info';
    infoEl.id = 'pbInfo';
    const progress = document.createElement('div');
    progress.className = 'progress';
    const progressBar = document.createElement('div');
    progressBar.id = 'pbBar';
    progress.appendChild(progressBar);
    bar.append(exitBtn, printBtn, cancelBtn, infoEl, progress);
    printView.appendChild(bar);
    exitBtn.onclick = () => Print.exit();
    printBtn.onclick = () => window.print();
    cancelBtn.onclick = () => { Print.cancel = true; };

    document.body.classList.add('print-mode');
    const info = document.getElementById('pbInfo');
    const prog = document.getElementById('pbBar');
    const t0 = performance.now();

    try {
      const stats = await this.build(printView, prog, info);
      if (this.cancel) { this.exit(); return; }
      const ms = Math.round(performance.now() - t0);
      info.textContent = stats.quads.toLocaleString() + ' quadrants · ' +
        stats.sheets.toLocaleString() + ' A4 sheets · packed in ' + (ms / 1000).toFixed(1) + 's';
    } catch (err) {
      console.error(err);
      info.textContent = 'Packing failed: ' + err.message;
    } finally {
      this.running = false;
      // pbCancel may already be gone (exit() clears #printView) — guard it,
      // the cancel path used to throw a TypeError here right after exiting
      const cbtn = document.getElementById('pbCancel');
      if (cbtn) cbtn.style.display = 'none';
    }
  },

  /* Build rows in batches, measure each batch inside a hidden
     .quad, pack into quadrants, then assemble year-grouped
     sheets. Yields to the UI so nothing ever freezes. */
  async build(printView, prog, info) {
    const msgs = APP.raw.messages;
    const measurer = document.createElement('div');
    measurer.className = 'quad';
    measurer.style.cssText = 'position:absolute;left:-9999px;top:0;width:93mm;height:auto;overflow:visible;visibility:hidden;';
    document.body.appendChild(measurer);

    // capacity probe
    const probe = document.createElement('div');
    probe.className = 'sheet';
    probe.style.cssText = 'position:absolute;left:-9999px;top:0;visibility:hidden;';
    const ph = document.createElement('div'); ph.className = 'sheet-header'; ph.textContent = 'x'; probe.appendChild(ph);
    for (let i = 0; i < 4; i++) { const q = document.createElement('div'); q.className = 'quad'; probe.appendChild(q); }
    const f = document.createElement('div'); f.className = 'sheet-footer'; f.textContent = 'x'; probe.appendChild(f);
    document.body.appendChild(probe);
    const probeQuad = probe.querySelector('.quad');
    const cell = probeQuad.getBoundingClientRect();
    const cs = getComputedStyle(probeQuad);
    const capPx = (cell.height - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom)) * QUAD_FILL_PX_FRACTION;
    probe.remove();

    const quads = [];           // [{el, year}]
    let cur = null, curH = 0, curYear = null;

    const closeQuad = () => { if (cur) { quads.push(cur); cur = null; } };

    const BATCH = 300;
    for (let start = 0; start < msgs.length; start += BATCH) {
      if (this.cancel) break;
      const end = Math.min(msgs.length, start + BATCH);
      measurer.replaceChildren();
      const kids = [];
      let prev = start > 0 ? msgs[start - 1] : null;
      for (let i = start; i < end; i++) {
        const m = msgs[i];
        if (!prev || isoDay(prev.d) !== isoDay(m.d)) kids.push(renderDayDivider(m));
        const row = renderRow(i);
        Redact.decorate(row, i);   // redactions print; search marks do not
        kids.push(row);
        prev = m;
      }
      for (const k of kids) measurer.appendChild(k);
      void measurer.offsetHeight; // force layout

      // measure heights via offsetTop deltas
      const heights = kids.map((el, i) => {
        const next = kids[i + 1];
        return next ? next.offsetTop - el.offsetTop : el.offsetHeight;
      });

      // pack this batch's nodes
      for (let i = 0; i < kids.length; i++) {
        const el = kids[i]; const h = heights[i];
        const day = el.dataset.day;
        const y = day ? day.slice(0, 4) : null;
        const overflow = curH + h > capPx;
        const yearBreak = y && curYear && y !== curYear;
        if ((overflow || yearBreak) && cur && cur.el.children.length) closeQuad();
        if (!cur) {
          const q = document.createElement('div'); q.className = 'quad';
          cur = { el: q, year: y }; curH = 0;
        }
        cur.el.appendChild(el);
        curH += h;
        if (y) { curYear = y; cur.year = y; }
      }

      prog.style.width = ((end / msgs.length) * 90).toFixed(1) + '%';
      info.textContent = 'Packing… ' + end.toLocaleString() + ' / ' + msgs.length.toLocaleString() + ' messages · ' + quads.length.toLocaleString() + ' quadrants';
      await yieldUI();
      if (this.cancel) break;
    }
    closeQuad();
    measurer.remove();

    // assemble year-grouped sheets
    let totalSheets = 0;
    const yearGroups = [];
    for (const q of quads) {
      const last = yearGroups[yearGroups.length - 1];
      if (!last || last.year !== q.year) yearGroups.push({ year: q.year, quads: [q.el] });
      else last.quads.push(q.el);
    }
    for (const g of yearGroups) totalSheets += Math.ceil(g.quads.length / 4);
    totalSheets += Math.max(0, yearGroups.length - 1) * BLANKS_BETWEEN_YEARS;

    const frag = document.createDocumentFragment();
    let sheetNum = 0, quadIdx = 0;
    for (let gi = 0; gi < yearGroups.length; gi++) {
      const g = yearGroups[gi];
      for (let i = 0; i < g.quads.length; i += 4) {
        sheetNum++;
        const sheet = document.createElement('div');
        sheet.className = 'sheet';
        const header = document.createElement('div');
        header.className = 'sheet-header';
        header.textContent = Identity.title();
        sheet.appendChild(header);
        const label = 'Sheet ' + sheetNum + ' / ' + totalSheets + (g.year ? ' · ' + g.year : '');
        for (let j = 0; j < 4; j++) {
          const quadEl = g.quads[i + j];
          if (quadEl) {
            quadIdx++;
            quadEl.setAttribute('data-quad-label', String(quadIdx));
            sheet.appendChild(quadEl);
          } else {
            const eq = document.createElement('div');
            eq.className = 'quad'; eq.setAttribute('data-quad-label', '');
            sheet.appendChild(eq);
          }
        }
        const footer = document.createElement('div');
        footer.className = 'sheet-footer'; footer.textContent = label;
        sheet.appendChild(footer);
        frag.appendChild(sheet);
        if (sheetNum % 24 === 0) {
          printView.appendChild(frag);   // appendChild moves (and empties) the fragment
          await yieldUI();
          if (this.cancel) break;
        }
      }
      if (this.cancel) break;
      if (gi < yearGroups.length - 1) {
        const nextYear = yearGroups[gi + 1].year || '';
        for (let b = 0; b < BLANKS_BETWEEN_YEARS; b++) {
          sheetNum++;
          const blank = document.createElement('div');
          blank.className = 'sheet sheet-blank';
          const bh = document.createElement('div');
          bh.className = 'sheet-header';
          bh.textContent = Identity.title();
          blank.appendChild(bh);
          const bl = 'Sheet ' + sheetNum + ' / ' + totalSheets + ' · year break → ' + nextYear;
          for (let j = 0; j < 4; j++) {
            const q = document.createElement('div');
            q.className = 'quad'; q.setAttribute('data-quad-label', '');
            blank.appendChild(q);
          }
          const bf = document.createElement('div');
          bf.className = 'sheet-footer'; bf.textContent = bl;
          blank.appendChild(bf);
          frag.appendChild(blank);
        }
      }
    }
    prog.style.width = '100%';
    printView.appendChild(frag);
    return { sheets: totalSheets, quads: quadIdx };
  },

  exit() {
    this.cancel = true;
    document.getElementById('printView').replaceChildren();
    document.body.classList.remove('print-mode');
    window.scrollTo(0, 0);
    // rebuild the media in-use set around the visible chat window
    Media.inUse.clear();
    chatInner().querySelectorAll('.media-skeleton').forEach(el => { if (el._mediaKey) Media.inUse.add(el._mediaKey); });
    // restore the chat window where the user left it — including the
    // exact vertical offset within the window saved on enter()
    const len = APP.raw.messages.length;
    if (View.anchorIdx == null || View.anchorIdx >= len) initWindow(true);
    else {
      initWindow(false);
      if (typeof View.anchorOffset === 'number') {
        const sc = chatScroll();
        const row = chatInner().querySelector('.row[data-idx="' + View.anchorIdx + '"]');
        if (row) {
          const dist = row.getBoundingClientRect().top - sc.getBoundingClientRect().top;
          sc.scrollTop += dist - View.anchorOffset;
        }
        const max = sc.scrollHeight - sc.clientHeight;
        View.nearBottom = max - sc.scrollTop < 140;
      }
    }
  },
};

function printTimeEstimate(n) {
  if (n < 20000) return 'under a minute';
  if (n < 80000) return '1–3 minutes';
  if (n < 200000) return '3–6 minutes';
  return '10+ minutes';
}

function confirmPrintHint(nMsgs, estimate) {
  if (nMsgs < 8000) return true;
  const approx = estimate > 900 ? Math.ceil(estimate / 100) * 100 + '+' : estimate;
  return window.confirm(
    'This chat has ' + nMsgs.toLocaleString() + ' messages.\n\n' +
    'The 4-up packer will build approximately ' + approx.toLocaleString() + ' A4 sheets. ' +
    'Estimated packing time: ' + printTimeEstimate(nMsgs) + '.\n' +
    'This can use a lot of memory.\n\n' +
    'Tip: enable "Hide images" first for a much faster and lighter print.\n\nContinue?'
  );
}
