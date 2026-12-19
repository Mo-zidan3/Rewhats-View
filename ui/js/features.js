'use strict';
/* ============================================================
   Rewhats View — search, jump-to-date, redaction, theme, toast, lightbox
   ------------------------------------------------------------
   Search and the redaction model live in the Rust/WASM core.
   This file keeps the DOM side: it asks `Core` for match spans
   (UTF-16 offsets into the ORIGINAL text) and for the redaction
   state, mirrors that state for fast rendering, and persists it
   to localStorage as a cache plus optional export/import JSON.
   ============================================================ */

/* ---------------- toast ---------------- */
let toastTimer = 0;
function toast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('on'), 2200);
}

/* Yield between search batches (macrotask so typing events get a turn). */
const yieldSearch = () => new Promise(r => setTimeout(r, 0));

/* ---------------- doodle wallpaper (runtime-generated line-art SVG) ---------------- */
function doodleURL(mode) {
  // Monochrome line-art doodles, scattered across a tile
  const icons = [
    '<path d="M46 52c-7-9-19-7-19 3 0 10 12 17 19 24 7-7 19-14 19-24 0-10-12-12-19-3z"/>',                                  // heart
    '<path d="M120 34h46a9 9 0 0 1 9 9v22a9 9 0 0 1-9 9h-32l-12 11v-11h-2a9 9 0 0 1-9-9V43a9 9 0 0 1 9-9z"/>',                // chat bubble
    '<path d="M242 50V26l26-7v28"/><circle cx="236" cy="52" r="7"/><circle cx="262" cy="47" r="7"/>',                  // music note
    '<rect x="318" y="40" width="42" height="30" rx="6"/><circle cx="339" cy="55" r="8"/><path d="M330 40l5-7h9l5 7"/>', // camera
    '<path d="M424 32l5 13 14 1-11 10 3 14-11-7-11 7 3-14-11-10 14-1z"/>',                                                  // star
    '<rect x="52" y="150" width="38" height="30" rx="4"/><path d="M52 162h38M71 150v30M71 150c-15 0-17-15-6-15 7 0 6 15 6 15zm0 0c15 0 17-15 6-15-7 0-6 15-6 15z"/>', // gift
    '<circle cx="176" cy="162" r="11"/><path d="M176 140v-9M176 193v9M154 162h-9M207 162h9M160 146l-6-6M198 178l6 6M160 178l-6 6M198 146l6-6"/>', // sun
    '<path d="M276 150h32v17a16 16 0 0 1-32 0zM308 155h8a8 8 0 0 1 0 17h-8M270 196h44"/>',                                    // coffee
    '<rect x="356" y="150" width="42" height="28" rx="5"/><path d="M356 155l21 14 21-14"/>',                            // envelope
    '<path d="M86 246c0-11 9-20 20-20s20 9 20 20c0 15-20 34-20 34s-20-19-20-34z"/><circle cx="106" cy="246" r="6"/>',      // pin
    '<circle cx="196" cy="256" r="15"/><path d="M196 247v9l7 4"/>',                                                       // clock
    '<circle cx="296" cy="256" r="15"/><path d="M289 253v3M303 253v3M288 262c5 5 11 5 16 0"/>',                            // smiley
    '<path d="M392 236c23 0 36 13 36 36-23 0-36-13-36-36zM392 272c8-11 17-17 27-21"/>',                                        // leaf
    '<path d="M56 326l48-19-17 39-9-13zM84 346l33-33"/>',                                                                      // paper plane
    '<path d="M180 320c0-9 7-15 15-15s15 6 15 15v11l7 8h-44l7-8zM191 348a4 4 0 0 0 9 0"/>',                                    // bell
    '<path d="M300 318a19 19 0 1 0 15 30 23 23 0 0 1-15-30z"/>',                                                               // moon
    '<path d="M404 316c10-2 18 4 18 13 0 10-9 17-18 24-9-7-18-14-18-24 0-9 8-15 18-13z"/><path d="M404 322v14M397 329h14"/>', // battery-ish icon
    '<path d="M30 376c12 0 22 6 22 6s10-6 22-6"/><circle cx="30" cy="392" r="4"/><circle cx="52" cy="392" r="4"/>',   // misc
  ];
  const dark = mode === 'dark';
  const op = dark ? 0.05 : 0.2;
  const stroke = dark ? '#ffffff' : '#8d9a94';   // light mode needs darker doodles to show on beige
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="470" height="420">' +
    '<g fill="none" stroke="' + stroke + '" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" opacity="' + op + '">' +
    icons.join('') + '</g></svg>';
  return 'url("data:image/svg+xml,' + encodeURIComponent(svg) + '")';
}

/* ---------------- theme ---------------- */
function applyTheme(mode) {
  const root = document.documentElement;
  root.dataset.theme = mode;
  root.style.setProperty('--doodle', doodleURL(mode));
  const btn = document.getElementById('btnTheme');
  if (btn) btn.title = mode === 'dark' ? 'Switch to light mode' : 'Switch to dark mode';
  try { localStorage.setItem('rewhatsview-theme', mode); } catch (e) {}
}

function initTheme() {
  let mode = 'light';
  try { mode = localStorage.getItem('rewhatsview-theme') ||
    (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'); }
  catch (e) {}
  applyTheme(mode);
}

/* ============================================================
   Search (familiar messaging layout) — powered by the Rust index
   ============================================================ */
const Search = {
  q: '', results: [], pos: -1, active: false, token: 0,

  open() {
    this.active = true;
    document.getElementById('searchPanel').classList.add('on');
    document.getElementById('btnSearch').classList.add('active');
    const inp = document.getElementById('searchInput');
    inp.focus();
    if (inp.value) this.run(inp.value);
  },

  close() {
    this.active = false; this.q = '';
    document.getElementById('searchPanel').classList.remove('on');
    document.getElementById('btnSearch').classList.remove('active');
    document.getElementById('searchInput').blur();
    this.clearMarks();
    this.updateUI();
  },

  clearMarks() {
    document.querySelectorAll('#chatInner mark').forEach(mk => {
      const p = mk.parentNode;
      while (mk.firstChild) p.insertBefore(mk.firstChild, mk);
      p.removeChild(mk); p.normalize();
    });
  },

  decorate(row, i) {
    if (!this.active || !this.q) return;
    const txt = row.querySelector('.msg-text, .doc-chip .doc-name, .media-skeleton .sk-name');
    if (txt) this.markNodes(txt, i);
  },

  markNodes(root, rowIdx) {
    if (!this.active || !this.q) return;
    const isCur = rowIdx === this.results[this.pos];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: n => (n.parentElement && n.parentElement.closest('mark, .redacted-inline'))
        ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
    });
    const nodes = [];
    let n; while ((n = walker.nextNode())) nodes.push(n);
    for (const node of nodes) {
      const raw = node.nodeValue;
      if (!raw) continue;
      // Spans come back from Rust as UTF-16 offsets into the ORIGINAL text,
      // so wrapping always shows exactly what the user wrote (hamza forms,
      // diacritics and tatweel included) even though matching was folded.
      let spans;
      try { spans = JSON.parse(Core.match_spans(raw, this.q)); }
      catch (e) { return; }
      if (!spans || !spans.length) continue;
      const frag = document.createDocumentFragment();
      let at = 0;
      for (let k = 0; k + 1 < spans.length; k += 2) {
        const s = spans[k], e = spans[k + 1];
        if (s > at) frag.appendChild(document.createTextNode(raw.slice(at, s)));
        const mk = document.createElement('mark');
        if (isCur) mk.className = 'cur';
        mk.appendChild(document.createTextNode(raw.slice(s, e)));
        frag.appendChild(mk);
        at = e;
      }
      if (at < raw.length) frag.appendChild(document.createTextNode(raw.slice(at)));
      node.parentNode.replaceChild(frag, node);
    }
  },

  async run(q) {
    const token = ++this.token;
    q = q.trim();
    this.q = q;
    if (!q) { this.results = []; this.pos = -1; this.clearMarks(); this.updateUI(); return; }
    if (!APP.raw) { this.results = []; this.pos = -1; this.updateUI(); return; }
    const msgs = APP.raw.messages;

    if (msgs.length > 30000) {
      document.getElementById('searchCount').textContent = 'Searching…';
      await yieldSearch();
      if (token !== this.token) return; // superseded by a newer keystroke
    }

    let hits;
    try { hits = JSON.parse(Core.search(q)).indices || []; }
    catch (e) { hits = []; }
    if (token !== this.token) return;
    this.results = hits;

    /* start from the result nearest the current reading position
       (at the bottom this is the newest hit) */
    if (hits.length) {
      const mid = Math.floor((View.first + View.last) / 2);
      let best = hits.length - 1, bestDist = Infinity;
      for (let i = 0; i < hits.length; i++) {
        const d = Math.abs(hits[i] - mid);
        if (d <= bestDist) { bestDist = d; best = i; }   // ties prefer the newer hit
      }
      this.pos = best;
      this.remarkWindow();
      this.goto(this.pos, false);
    } else {
      this.pos = -1;
      this.remarkWindow();
    }
    this.updateUI();
  },

  remarkWindow() {
    this.clearMarks();
    if (!this.q) return;
    for (const row of document.querySelectorAll('#chatInner .row[data-idx]')) {
      this.decorate(row, +row.dataset.idx);
    }
  },

  async goto(pos, flash = true) {
    if (!this.results.length) return;
    this.pos = (pos + this.results.length) % this.results.length;
    const idx = this.results[this.pos];
    await ensureVisible(idx, { flash });
    this.remarkWindow();
    const cur = document.querySelector('#chatInner mark.cur');
    if (cur) cur.scrollIntoView({ block: 'center' });
    this.updateUI();
  },

  next() { if (this.results.length) this.goto(this.pos + 1); },
  prev() { if (this.results.length) this.goto(this.pos - 1); },

  updateUI() {
    const count = document.getElementById('searchCount');
    const posEl = document.getElementById('searchPos');
    const up = document.getElementById('btnSearchUp');
    const down = document.getElementById('btnSearchDown');
    const n = this.results.length;
    if (!this.q) { count.textContent = 'Type to search the whole chat'; posEl.textContent = ''; up.disabled = down.disabled = true; return; }
    if (!n) { count.textContent = 'No matching messages'; posEl.textContent = '0 / 0'; up.disabled = down.disabled = true; return; }
    count.textContent = n.toLocaleString() + ' result' + (n === 1 ? '' : 's');
    posEl.textContent = (this.pos + 1) + ' / ' + n.toLocaleString();
    up.disabled = down.disabled = false;
  },
};

/* ============================================================
   Redaction (index-based, survives virtual re-rendering)
   ------------------------------------------------------------
   The source of truth is the Rust `RedactionSet` held in wasm.
   The Sets/Maps below are a JS mirror refreshed from every
   mutating call, so rendering stays synchronous. localStorage
   is only a cache; an exported .json file can be imported on
   any device.
   ============================================================ */
const Redact = {
  content: new Set(),   // message idx -> whole text replaced by a fixed placeholder
  media: new Set(),     // message idx -> attachment replaced by a plain box
  partial: new Map(),   // message idx -> array of [start,end) UTF-16 ranges
  mode: false,
  pending: null,        // selection waiting for the floating touch button

  storageKey() { return 'rewhatsview-redactions|' + (APP.chatKey || 'default'); },

  mirror(source) {
    const s = typeof source === 'string' ? JSON.parse(source) : source;
    if (!s || typeof s !== 'object') return s;
    this.content = new Set(s.wholeContent || []);
    this.media = new Set(s.wholeMedia || []);
    this.partial = new Map((s.partial || []).map(entry => {
      // wasm state uses [idx, [[s,e],…]]; a redactions doc uses {idx,ranges}
      if (Array.isArray(entry)) {
        return [entry[0], (entry[1] || []).map(r => [+r[0], +r[1]])];
      }
      return [entry.idx, (entry.ranges || []).map(r => [+r[0], +r[1]])];
    }));
    return s;
  },

  ranges(i) { return this.partial.get(i) || []; },

  /** Redaction ranges translated to the currently displayed (identity-masked)
      text and clamped to its length; one range produces one sentinel pair. */
  mappedRanges(i) {
    const base = Identity.row(i).text;
    return Identity.rawToMasked(i, this.ranges(i))
      .map(([s, e]) => [
        Math.max(0, Math.min(s, base.length)),
        Math.max(0, Math.min(e, base.length)),
      ])
      .filter(([s, e]) => e > s);
  },

  total() {
    let n = this.content.size + this.media.size;
    for (const ranges of this.partial.values()) n += ranges.length;
    return n;
  },

  isRedacted(i, start, end) {
    return this.ranges(i).some(r => start < r[1] && end > r[0]);
  },

  /** Map every visible UTF-16 unit of the rendered message (after identity
      masking, redaction, links and formatting) back to its raw message
      offset. This keeps stored redaction ranges in raw-text coordinates even
      when Hide identities changes the display text or a selection sits inside
      *bold* / links / after an existing block. */
  visibleMap(i) {
    const row = Identity.row(i);
    const base = row.text;
    const ranges = this.mappedRanges(i);
    const units = [];
    const rawIdx = [];
    const pushChunk = (from, to) => {
      for (let k = 0; k < to - from; k++) {
        units.push(base.slice(from + k, from + k + 1));
        rawIdx.push(Identity.maskedToRawPos(i, from + k));
      }
    };
    let at = 0;
    for (const [rs, re] of ranges) {
      const s = Math.max(at, Math.min(rs, base.length));
      const e = Math.max(s, Math.min(re, base.length));
      if (s > at) pushChunk(at, s);
      if (e > s) {
        const blocks = Math.max(1, e - s);
        units.push(REDACT_OPEN); rawIdx.push(null);
        for (let k = 0; k < blocks; k++) {
          units.push('█');
          const mp = s + Math.min(k, Math.max(0, e - s - 1));
          rawIdx.push(Identity.maskedToRawPos(i, mp));
        }
        units.push(REDACT_CLOSE); rawIdx.push(null);
      }
      at = Math.max(at, e);
    }
    if (at < base.length) pushChunk(at, base.length);
    let text = units.join('');
    let map = rawIdx;

    const stripFormatting = (str, mp) => {
      const apply = (re, keep) => {
        const chars = [], mapped = [];
        let last = 0, m;
        re.lastIndex = 0;
        while ((m = re.exec(str)) !== null) {
          for (let j = last; j < m.index; j++) { chars.push(str[j]); mapped.push(mp[j]); }
          for (const [a, b] of keep(m)) {
            for (let j = m.index + a; j < m.index + b; j++) {
              chars.push(str[j]); mapped.push(mp[j]);
            }
          }
          last = m.index + m[0].length;
          if (m[0].length === 0) re.lastIndex++;
        }
        for (; last < str.length; last++) { chars.push(str[last]); mapped.push(mp[last]); }
        str = chars.join(''); mp = mapped;
      };
      // Same four rules, same order, as fmtInline() in view.js.
      apply(/```([^`]+)```/g, m => [[3, m[0].length - 3]]);
      apply(/\*([^*\n]+)\*/g, m => [[1, m[0].length - 1]]);
      apply(/(^|[\s(])_([^_\n]+)_(?=$|[\s).,!?])/g, m => {
        const lead = m[1] ? m[1].length : 0;
        return [[0, lead], [lead + 1, m[0].length - 1]];
      });
      apply(/~([^~\n]+)~/g, m => [[1, m[0].length - 1]]);
      return { str, mp };
    };

    const urlSplit = /(https?:\/\/[^\s<>"')\]\u0600-\u06FF\u060C\u061B\u061F]+)/gi;
    let outChars = [], outMap = [], pos = 0, m;
    while ((m = urlSplit.exec(text)) !== null) {
      if (m.index > pos) {
        const seg = stripFormatting(text.slice(pos, m.index), map.slice(pos, m.index));
        for (let j = 0; j < seg.str.length; j++) {
          outChars.push(seg.str[j]); outMap.push(seg.mp[j]);
        }
      }
      const u = text.slice(m.index, m.index + m[0].length);
      const um = map.slice(m.index, m.index + m[0].length);
      for (let j = 0; j < u.length; j++) { outChars.push(u[j]); outMap.push(um[j]); }
      pos = m.index + m[0].length;
    }
    if (pos < text.length) {
      const seg = stripFormatting(text.slice(pos), map.slice(pos));
      for (let j = 0; j < seg.str.length; j++) {
        outChars.push(seg.str[j]); outMap.push(seg.mp[j]);
      }
    }
    const chars = [], mapOut = [];
    for (let j = 0; j < outChars.length; j++) {
      if (outMap[j] === null || outMap[j] === undefined) continue;
      chars.push(outChars[j]); mapOut.push(outMap[j]);
    }
    return { text: chars.join(''), map: mapOut };
  },

  rawRangeFor(i, rStart, rEnd) {
    const vm = this.visibleMap(i);
    if (!vm.map.length) return null;
    const clamp = k => Math.max(0, Math.min(k, vm.map.length - 1));
    const a = clamp(rStart), b = clamp(rEnd - 1);
    let start = vm.map[a], end = vm.map[b];
    if (start > end) { const t = start; start = end; end = t; }
    return Identity.expandRaw(i, start, end + 1);
  },

  /** The string that is actually rendered. Redacted ranges are replaced
      before buildTextHTML, so the original text never reaches the DOM. */
  textFor(i) {
    if (this.content.has(i)) return REDACT_PLACEHOLDER;
    const base = Identity.row(i).text;
    const ranges = this.mappedRanges(i);
    if (!ranges.length) return base;
    let out = '', at = 0;
    for (const [rs, re] of ranges) {
      const s = Math.max(at, Math.min(rs, base.length));
      const e = Math.max(s, Math.min(re, base.length));
      if (s > at) out += base.slice(at, s);
      if (e > s) out += REDACT_OPEN + '█'.repeat(Math.max(1, e - s)) + REDACT_CLOSE;
      at = Math.max(at, e);
    }
    out += base.slice(at);
    return out;
  },

  /** Replace the internal sentinel pairs with clickable block spans. */
  wrapSentinels(root, i) {
    const mapped = this.mappedRanges(i);
    const rawRanges = this.ranges(i);
    if (!mapped.length) return;
    let rangePos = 0;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes = [];
    let n;
    while ((n = walker.nextNode())) nodes.push(n);
    const wrapNode = node => {
      if (!node || node.nodeType !== 3) return;
      const val = node.nodeValue || '';
      const a = val.indexOf(REDACT_OPEN);
      if (a < 0) return;
      const b = val.indexOf(REDACT_CLOSE, a + 1);
      if (b < 0) return;
      const before = val.slice(0, a);
      const blocks = val.slice(a + 1, b);
      const after = val.slice(b + 1);
      const span = document.createElement('span');
      span.className = 'redacted redacted-inline';
      span.dataset.idx = String(i);
      const m = mapped[rangePos++];
      let r = null;
      if (m) {
        r = rawRanges.find(([a, b]) => {
          const mappedOne = Identity.rawToMasked(i, [[a, b]]);
          return mappedOne.some(x => x[0] < m[1] && x[1] > m[0]);
        }) || null;
      }
      if (!r) r = rawRanges[rawRanges.length - 1];
      span.dataset.start = String(r[0]);
      span.dataset.end = String(r[1]);
      span.textContent = blocks;
      const frag = document.createDocumentFragment();
      if (before) frag.appendChild(document.createTextNode(before));
      frag.appendChild(span);
      let afterNode = null;
      if (after) { afterNode = document.createTextNode(after); frag.appendChild(afterNode); }
      node.parentNode.replaceChild(frag, node);
      if (afterNode) wrapNode(afterNode);
    };
    for (const node of nodes) wrapNode(node);
  },

  /** A redacted attachment is a plain box: no filename, alt, title, download
      attribute, object URL or blob anywhere in the DOM. */
  mediaNode() {
    const box = document.createElement('div');
    box.className = 'media-redacted redacted';
    box.setAttribute('role', 'img');
    box.setAttribute('aria-label', 'Redacted attachment');
    const span = document.createElement('span');
    span.textContent = '█'.repeat(10);
    box.appendChild(span);
    return box;
  },

  toggleMode() {
    this.mode = !this.mode;
    document.body.classList.toggle('redact-mode', this.mode);
    document.getElementById('miRedact').classList.toggle('checked', this.mode);
    let banner = document.getElementById('redactBanner');
    if (this.mode) {
      if (!banner) {
        banner = document.createElement('div');
        banner.id = 'redactBanner';
        banner.className = 'redact-banner';
        document.getElementById('chat').appendChild(banner);
      }
      banner.textContent = 'Redact mode — tap a bubble or attachment to black it out, or select text and tap “Redact selection”. Redaction hides content in this viewer and in what you print; it does not alter the original export.';
      banner.style.display = '';
      this.ensureFloat();
    } else if (banner) banner.style.display = 'none';
    if (!this.mode) this.hideFloat();
  },

  ensureFloat() {
    let btn = document.getElementById('redactFloat');
    if (!btn) {
      btn = document.createElement('button');
      btn.id = 'redactFloat';
      btn.className = 'redact-float';
      btn.type = 'button';
      btn.textContent = 'Redact selection';
      btn.addEventListener('click', e => { e.preventDefault(); this.commitSelection(); });
      document.getElementById('chat').appendChild(btn);
    }
  },

  showFloat() {
    this.ensureFloat();
    document.getElementById('redactFloat').classList.add('on');
  },

  hideFloat() {
    const btn = document.getElementById('redactFloat');
    if (btn) btn.classList.remove('on');
  },

  selectionInfo() {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
    const range = sel.getRangeAt(0);
    const startEl = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
    const endEl = range.endContainer.nodeType === 1 ? range.endContainer : range.endContainer.parentElement;
    if (!startEl || !endEl) return null;
    const scope = startEl.closest('.msg-text');
    if (!scope || !scope.contains(range.endContainer)) return null;
    const row = scope.closest('.row[data-idx]');
    if (!row) return null;
    const pre = document.createRange();
    pre.selectNodeContents(scope);
    pre.setEnd(range.startContainer, range.startOffset);
    const rStart = pre.toString().length;
    pre.setEnd(range.endContainer, range.endOffset);
    const rEnd = pre.toString().length;
    if (rStart >= rEnd) return null;
    const i = +row.dataset.idx;
    const rawRange = this.rawRangeFor(i, rStart, rEnd);
    if (!rawRange || rawRange.start >= rawRange.end) return null;
    return { i, start: rawRange.start, end: rawRange.end, text: sel.toString() };
  },

  onSelection() {
    if (!this.mode) return;
    const info = this.selectionInfo();
    if (!info) { this.pending = null; this.hideFloat(); return; }
    // Touch browsers can lose the selection when a button is tapped; the
    // floating button commits the saved range. Mouse users keep the old
    // drag-to-redact behaviour.
    if ((window.matchMedia && window.matchMedia('(pointer: coarse)').matches) ||
        (navigator.maxTouchPoints || 0) > 0) {
      this.pending = info;
      this.showFloat();
      return;
    }
    this.commit(info);
  },

  onSelectionChange() {
    if (!this.mode) { this.hideFloat(); return; }
    const info = this.selectionInfo();
    if (info) { this.pending = info; this.showFloat(); }
    else { this.pending = null; this.hideFloat(); }
  },

  commitSelection() {
    const info = this.pending || this.selectionInfo();
    if (!info) return;
    this.commit(info);
  },

  commit(info) {
    this.mirror(Core.redact_add_partial(info.i, info.start, info.end));
    const sel = window.getSelection();
    if (sel) sel.removeAllRanges();
    this.pending = null;
    this.hideFloat();
    rerenderRow(info.i);
    this.save();
    toast('Redacted ' + info.text.length + ' characters');
  },

  decorate(row, i) {
    const txt = row.querySelector('.msg-text');
    if (txt) this.wrapSentinels(txt, i);
  },

  onClick(e) {
    if (!this.mode) return false;
    const inline = e.target.closest('.redacted-inline');
    if (inline) {
      e.preventDefault(); e.stopPropagation();
      const row = inline.closest('.row[data-idx]');
      const i = +row.dataset.idx;
      this.mirror(Core.redact_remove_partial(i, +inline.dataset.start, +inline.dataset.end));
      rerenderRow(i); this.save();
      return true;
    }
    const media = e.target.closest('.media-redacted, .media-box, .media-skeleton, .media-omitted, .doc-chip, .audio-chip');
    const txtEl = e.target.closest('.msg-text');
    const bubble = e.target.closest('.bubble');
    const target = media || txtEl || bubble;
    if (!target) return false;
    e.preventDefault(); e.stopPropagation();
    const row = target.closest('.row[data-idx]');
    if (!row) return false;
    const i = +row.dataset.idx;
    this.mirror(Core.redact_toggle_whole(i, !!media));
    rerenderRow(i); this.save();
    return true;
  },

  clear() {
    this.mirror(Core.redact_clear());
    refreshDecorations();
    this.save();
    toast('All redactions cleared');
  },

  save() {
    try {
      localStorage.setItem(this.storageKey(),
        Core.redact_dump(APP.chatKey || '', new Date().toISOString()));
    } catch (e) {}
  },

  restore() {
    let ok = false;
    try {
      const raw = localStorage.getItem(this.storageKey());
      if (raw) {
        const res = JSON.parse(Core.redact_load(raw));
        if (res && res.ok) { this.mirror(res); ok = true; }
      }
    } catch (e) { ok = false; }
    if (!ok) {
      // no usable cache for this chat (or stale/invalid JSON): start empty
      this.mirror(Core.redact_clear());
      return;
    }
    const n = this.total();
    if (n) toast('Restored ' + n + ' saved redaction' + (n === 1 ? '' : 's'));
    refreshDecorations();
  },

  applyImported(src) {
    const text = typeof src === 'string' ? src : JSON.stringify(src);
    let res;
    try { res = JSON.parse(Core.redact_load(text)); }
    catch (e) { throw new Error('Not a redactions file'); }
    if (!res || !res.ok) {
      // a failed load leaves the wasm state untouched — resync the mirror
      this.mirror(Core.redact_state());
      throw new Error((res && res.error) || 'Not a redactions file');
    }
    this.mirror(res);
    refreshDecorations();
    this.save();
    const n = this.total();
    toast('Imported ' + n + ' redaction' + (n === 1 ? '' : 's'));
  },

  exportJSON() {
    const savedAt = new Date().toISOString();
    const dump = Core.redact_dump(APP.chatKey || '', savedAt);
    let body = dump;
    try { body = JSON.stringify(JSON.parse(dump), null, 2); } catch (e) {}
    const blob = new Blob([body], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = 'redactions-' + savedAt.slice(0, 10) + '.json';
    document.body.appendChild(a); a.click(); a.remove();
    URL.revokeObjectURL(url);
    const n = this.total();
    toast('Exported ' + n + ' redaction' + (n === 1 ? '' : 's'));
  },
};

/* ============================================================
   Jump to date
   ============================================================ */
function openJumpPop() {
  const pop = document.getElementById('jumpPop');
  const inp = document.getElementById('jumpDate');
  const { firstDate, lastDate } = APP.raw;
  if (firstDate) inp.min = isoDay(firstDate);
  if (lastDate) inp.max = isoDay(lastDate);
  document.getElementById('jumpRange').textContent =
    'Chat spans ' + dayLabel(firstDate) + ' → ' + dayLabel(lastDate);
  pop.classList.add('on');
  inp.focus();
}

function jumpToDate(value) {
  if (!value) return;
  const target = new Date(value + 'T00:00:00Z').getTime();
  const msgs = APP.raw.messages;
  // binary search: first message with date >= target
  let lo = 0, hi = msgs.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const raw = msgs[mid].d ? msgs[mid].d.getTime() : NaN;
    const t = isNaN(raw) ? -Infinity : raw;
    if (t < target) lo = mid + 1; else hi = mid;
  }
  const idx = Math.min(lo, msgs.length - 1);
  if (idx < 0) return;
  ensureVisible(idx, { block: 'start' });
  toast('Jumped to ' + dayLabel(msgs[idx].d));
  document.getElementById('jumpPop').classList.remove('on');
}

/* ============================================================
   Lightbox
   ============================================================ */
function openLightbox(src, isVideo) {
  const lb = document.getElementById('lightbox');
  const close = document.createElement('button');
  close.className = 'lb-close';
  close.title = 'Close (Esc)';
  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  const path = document.createElementNS(svgNS, 'path');
  path.setAttribute('d', 'M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z');
  svg.appendChild(path);
  close.appendChild(svg);
  lb.replaceChildren(close);
  if (isVideo) {
    const v = document.createElement('video');
    v.src = src; v.controls = true; v.autoplay = true;
    lb.appendChild(v);
  } else {
    const img = document.createElement('img');
    img.src = src; img.alt = '';
    lb.appendChild(img);
  }
  lb.classList.add('on');
}

/* ============================================================
   Chat bootstrap (after sender picked)
   ============================================================ */
function updateChatHeader() {
  if (!APP.raw) return;
  const title = Identity.title();
  document.getElementById('chatTitle').textContent = title;
  const first = [...title].find(ch => /\p{L}|\p{N}/u.test(ch));
  document.getElementById('chatAvatar').textContent = first || 'W';
  document.title = title + ' · Rewhats View';
}

/** Re-render every visible row after an identity/phone-masking change and
    refresh the active search against the rebuilt (masked) Rust index. */
function refreshAfterIdentityChange() {
  if (!APP.raw) return;
  const hadSearch = Search.active && !!Search.q;
  Search.clearMarks();
  if (hadSearch) { Search.results = []; Search.pos = -1; }
  refreshDecorations();
  if (hadSearch) Search.run(Search.q);
  else Search.updateUI();
}

function renderChat() {
  const { messages, filename } = APP.raw;

  let name = filename.replace(/\.(zip|txt)$/i, '');
  name = name.replace(/^WhatsApp Chat with\s*/i, '');
  APP.raw.chatName = name;

  // 1:1 chats hide sender names in bubbles; groups show them
  const participants = new Set();
  for (const m of messages) if (m.si !== null && m.si !== undefined) participants.add(m.si);
  APP.isGroup = participants.size > 2;

  // Per-chat identity flags and alias labels (keyed by sender index).
  Identity.load();
  updateChatHeader();
  syncIdentityUI();

  const { firstDate, lastDate } = APP.raw;
  document.getElementById('chatSubtitle').textContent =
    messages.length.toLocaleString() + ' messages · ' +
    (firstDate ? dayLabel(firstDate) : '') + ' → ' + (lastDate ? dayLabel(lastDate) : '');

  // Picker contents are no longer needed once the chat opens; clear them so
  // no real participant names linger in the DOM while identities are hidden.
  const senderList = document.getElementById('senderList');
  if (senderList) senderList.replaceChildren();
  const busyTitle = document.getElementById('busyTitle');
  const busySub = document.getElementById('busySub');
  if (busyTitle) busyTitle.textContent = '';
  if (busySub) busySub.textContent = '';

  document.getElementById('picker').classList.add('hidden');
  document.getElementById('landing').classList.add('hidden');
  document.getElementById('chat').classList.add('on');

  // open at the NEWEST messages
  initWindow(true);
  Redact.restore();

  // NOTE: pinObserver observes chatInner() ONCE — chatInner is never
  // replaced, only its children are.
  if (!pinObserver._on) {
    pinObserver.observe(chatInner());
    pinObserver._on = true;
  }
}
