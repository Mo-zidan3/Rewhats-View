'use strict';
/* ============================================================
   Rewhats View — virtualised renderer
   ============================================================
   The chat is rendered as a sliding window over the parsed
   message array. It opens at the NEWEST messages (bottom) and
   grows older chunks as you scroll up — so even 170k-message
   chats stay perfectly smooth. */

const View = {
  first: 0, last: 0,          // current window [first, last)
  CHUNK: 60,
  MAX_ROWS: 700,
  nearBottom: true,
  building: false,
  anchorIdx: null,            // remembered position for print round-trips
};

const chatScroll = () => document.getElementById('chatScroll');
const chatInner = () => document.getElementById('chatInner');

/* ---------------- message classification helpers ---------------- */
function isSpecial(m) { return m.k === 'sys' || m.k === 'call'; }

function groupFlags(i) {
  const msgs = APP.raw.messages;
  const m = msgs[i];
  const prev = i > 0 ? msgs[i - 1] : null;
  const next = i + 1 < msgs.length ? msgs[i + 1] : null;
  const dayChange = !prev || isoDay(prev.d) !== isoDay(m.d);
  const first = !prev || dayChange || isSpecial(prev) || isSpecial(m) || prev.si !== m.si;
  const last = !next || isSpecial(next) || isSpecial(m) ||
    isoDay(next.d) !== isoDay(m.d) || next.si !== m.si;
  return { first, last, dayChange };
}

/* ---------------- message text formatting ---------------- */
const REDACT_PLACEHOLDER = '█'.repeat(24);
const REDACT_OPEN = '\uE000';
const REDACT_CLOSE = '\uE001';

const EMOJI_ONLY = /^[\s\p{Extended_Pictographic}\u{1F3FB}-\u{1F3FF}\u200D\uFE0F\u20E3]+$/u;
function isBigEmoji(t) { return EMOJI_ONLY.test(t) && [...t].length <= 8; }

function fmtInline(escaped) {
  return escaped
    .replace(/```([^`]+)```/g, '<span class="mono">$1</span>')
    .replace(/\*([^*\n]+)\*/g, '<b>$1</b>')
    .replace(/(^|[\s(])_([^_\n]+)_(?=$|[\s).,!?])/g, '$1<i>$2</i>')
    .replace(/~([^~\n]+)~/g, '<s>$1</s>');
}

function buildTextHTML(raw) {
  // split raw text into url / non-url segments, escape & format the rest.
  // Arabic letters/punctuation are excluded from URL tails so a link glued
  // to Arabic text (….com/abcمرحبا) doesn't swallow the Arabic word.
  const parts = raw.split(/(https?:\/\/[^\s<>"')\]\u0600-\u06FF\u060C\u061B\u061F]+)/gi);
  let out = '';
  for (const p of parts) {
    if (!p) continue;
    if (/^https?:\/\//i.test(p)) {
      out += '<a href="' + escapeHtml(p) + '" target="_blank" rel="noopener noreferrer">' + escapeHtml(p) + '</a>';
    } else {
      out += fmtInline(escapeHtml(p));
    }
  }
  return out;
}

/* ---------------- media builders ---------------- */
const ICONS = {
  image: '<svg viewBox="0 0 24 24"><path d="M21 19V5c0-1.1-.9-2-2-2H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2zM8.5 13.5l2.5 3.01L14.5 12l4.5 6H5l3.5-4.5z"/></svg>',
  video: '<svg viewBox="0 0 24 24"><path d="M17 10.5V7c0-.55-.45-1-1-1H4c-.55 0-1 .45-1 1v10c0 .55.45 1 1 1h12c.55 0 1-.45 1-1v-3.5l4 4v-11l-4 4z"/></svg>',
  audio: '<svg viewBox="0 0 24 24"><path d="M12 3v10.55c-.59-.34-1.27-.55-2-.55-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4V7h4V3h-6z"/></svg>',
  doc: '<svg viewBox="0 0 24 24"><path d="M14 2H6c-1.1 0-2 .9-2 2v16c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V8l-6-6zm2 16H8v-2h8v2zm0-4H8v-2h8v2zm-3-5V3.5L18.5 9H13z"/></svg>',
  contact: '<svg viewBox="0 0 24 24"><path d="M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z"/></svg>',
  block: '<svg viewBox="0 0 24 24"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zM4 12c0-4.42 3.58-8 8-8 1.85 0 3.55.63 4.9 1.69L5.69 16.9A7.902 7.902 0 0 1 4 12zm8 8c-1.85 0-3.55-.63-4.9-1.69L18.31 7.1A7.902 7.902 0 0 1 20 12c0 4.42-3.58 8-8 8z"/></svg>',
  lock: '<svg viewBox="0 0 24 24"><path d="M18 8h-1V6c0-2.76-2.24-5-5-5S7 3.24 7 6v2H6c-1.1 0-2 .9-2 2v10c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V10c0-1.1-.9-2-2-2zm-6 9c-1.1 0-2-.9-2-2s.9-2 2-2 2 .9 2 2-.9 2-2 2zm3.1-9H8.9V6c0-1.71 1.39-3.1 3.1-3.1s3.1 1.39 3.1 3.1v2z"/></svg>',
  phone: '<svg viewBox="0 0 24 24"><path d="M6.62 10.79c1.44 2.83 3.76 5.14 6.59 6.59l2.2-2.2c.27-.27.67-.36 1.02-.24 1.12.37 2.33.57 3.57.57.55 0 1 .45 1 1V20c0 .55-.45 1-1 1-9.39 0-17-7.61-17-17 0-.55.45-1 1-1h3.5c.55 0 1 .45 1 1 0 1.25.2 2.45.57 3.57.11.35.03.74-.25 1.02l-2.2 2.2z"/></svg>',
};
const TICKS = '<svg class="ticks" viewBox="0 0 16 11" aria-hidden="true"><path d="M15.01 3.316l-.478-.372a.365.365 0 0 0-.51.063L8.666 9.879a.32.32 0 0 1-.484.033l-.358-.325a.319.319 0 0 0-.484.032l-.378.483a.418.418 0 0 0 .036.541l1.32 1.266c.143.14.361.125.484-.033l6.272-8.048a.366.366 0 0 0-.064-.512zm-4.1 0l-.478-.372a.365.365 0 0 0-.51.063L4.566 9.879a.32.32 0 0 1-.484.033L1.891 7.769a.366.366 0 0 0-.515.006l-.423.433a.364.364 0 0 0 .006.514l3.258 3.185c.143.14.361.125.484-.033l6.272-8.048a.365.365 0 0 0-.063-.51z"/></svg>';

/** Download chip shown when a mounted image/video/audio cannot be decoded. */
function buildMediaFallback(name, rec, reason) {
  const chip = document.createElement('div');
  chip.className = 'doc-chip media-failed';
  chip.appendChild(template(ICONS.doc));
  const info = document.createElement('div');
  info.className = 'doc-info';
  const link = document.createElement('a');
  link.className = 'doc-name';
  link.href = rec.url;
  link.download = name;
  link.dir = 'auto';
  link.textContent = name;
  const sub = document.createElement('span');
  sub.className = 'doc-sub';
  sub.textContent = reason;
  info.appendChild(link);
  info.appendChild(sub);
  chip.appendChild(info);
  return chip;
}

/** Swap a broken media element for a chip linking to the original bytes. */
function onMediaError(media, container, name, rec, reason) {
  media.addEventListener('error', () => {
    if (!container.isConnected) return;
    container.replaceWith(buildMediaFallback(name, rec, reason));
  }, { once: true });
}

function buildMediaNode(name, rec) {
  const el = document.createElement('div');
  if (rec.type === 'image') {
    el.className = 'media-box';
    const img = document.createElement('img');
    img.src = rec.url; img.alt = name; img.loading = 'lazy'; img.decoding = 'async';
    onMediaError(img, el, name, rec, 'Image failed to load · click to download');
    el.appendChild(img);
  } else if (rec.type === 'video') {
    el.className = 'media-box';
    const v = document.createElement('video');
    v.src = rec.url; v.controls = true; v.preload = 'metadata';
    onMediaError(v, el, name, rec, 'Video failed to play · click to download');
    el.appendChild(v);
  } else if (rec.type === 'audio') {
    el.className = 'audio-chip';
    el.appendChild(template(ICONS.audio));
    const info = document.createElement('div');
    info.className = 'doc-info';
    const audio = document.createElement('audio');
    audio.controls = true; audio.preload = 'metadata'; audio.src = rec.url;
    onMediaError(audio, el, name, rec, 'Audio failed to play · click to download');
    info.appendChild(audio);
    el.appendChild(info);
  } else {
    el.className = 'doc-chip';
    el.appendChild(template(rec.type === 'contact' ? ICONS.contact : ICONS.doc));
    const info = document.createElement('div');
    info.className = 'doc-info';
    const a = document.createElement('a');
    a.className = 'doc-name';
    a.href = rec.url;
    a.download = name;
    a.dir = 'auto';
    a.textContent = name;
    const sub = document.createElement('span');
    sub.className = 'doc-sub';
    sub.textContent = rec.type === 'contact' ? 'Contact card' : 'Document · click to download';
    info.appendChild(a);
    info.appendChild(sub);
    el.appendChild(info);
  }
  return el;
}

function buildMediaBox(m, i) {
  // A redacted attachment never touches the ZIP, the DOM or an object URL:
  // no filename, no alt/title/download, no blob. Just a black box.
  if (Redact.media.has(i)) return Redact.mediaNode();
  const rawName = m.f;
  const shownName = Identity.file(i);
  // media referenced by the export but not present in the zip
  if (!Media.has(rawName)) {
    const box = document.createElement('div');
    box.className = 'media-omitted';
    box.appendChild(template(ICONS.doc));
    const label = document.createElement('span');
    label.textContent = shownName;
    label.dir = 'auto';
    box.appendChild(label);
    return box;
  }
  const box = document.createElement('div');
  const type = Media.typeOf(rawName);
  box.className = 'media-skeleton';
  // Keep the raw key on a JS property only: no raw filename in an attribute.
  box._mediaKey = rawName;
  box._mediaShown = shownName;
  const icon = { image: ICONS.image, video: ICONS.video, audio: ICONS.audio, contact: ICONS.contact }[type] || ICONS.doc;
  box.appendChild(template(icon));
  const label = document.createElement('span');
  label.className = 'sk-name';
  label.dir = 'auto';
  label.textContent = shownName;
  box.appendChild(label);
  box.classList.add('shimmer');
  Media.track(rawName);
  Media.observer.observe(box);
  return box;
}

function template(svgStr) {
  const t = document.createElement('template');
  t.innerHTML = svgStr;
  return t.content.firstChild;
}

/* ---------------- row rendering ---------------- */
function renderRow(i) {
  const m = APP.raw.messages[i];
  const { first, last } = groupFlags(i);
  const own = m.si !== null && m.si !== undefined && m.si === APP.ownSender;

  if (m.k === 'sys') {
    const row = document.createElement('div');
    row.className = 'row sys';
    row.dataset.idx = i;
    row.dataset.day = isoDay(m.d);
    const chip = document.createElement('div');
    chip.className = 'sys-chip' + (m.sec ? ' sec' : '');
    if (m.sec) chip.appendChild(template(ICONS.lock));
    const span = document.createElement('span');
    span.dir = 'auto';
    span.textContent = Identity.maskString(m.x);
    chip.appendChild(span);
    const t = document.createElement('span');
    t.className = 't';
    t.textContent = m.t;
    chip.appendChild(t);
    row.appendChild(chip);
    return row;
  }

  if (m.k === 'call') {
    const row = document.createElement('div');
    row.className = 'row call';
    row.dataset.idx = i;
    row.dataset.day = isoDay(m.d);
    const chip = document.createElement('div');
    chip.className = 'call-chip ' + (m.miss ? 'missed' : 'ok');
    chip.appendChild(template(ICONS.phone));
    const span = document.createElement('span');
    span.dir = 'auto';
    span.textContent = (m.miss ? 'Missed ' : '') + (/video/i.test(m.x) ? 'video call' : 'voice call');
    chip.appendChild(span);
    const t = document.createElement('span');
    t.className = 't';
    t.textContent = m.t;
    chip.appendChild(t);
    row.appendChild(chip);
    return row;
  }

  const row = document.createElement('div');
  row.className = 'row' + (own ? ' own' : '') +
    (first ? ' first tail' : ' cont');
  row.dataset.idx = i;
  row.dataset.day = isoDay(m.d);

  const bubble = document.createElement('div');
  bubble.className = 'bubble';

  if (!own && m.s && first && APP.isGroup) {
    const sn = document.createElement('span');
    sn.className = 'sender-name';
    sn.style.color = senderColor(m.s);
    sn.dir = 'auto';
    sn.textContent = Identity.senderName(m.si);
    bubble.appendChild(sn);
  }

  const hasMedia = m.f || m.om;
  if (m.om) {
    if (Redact.media.has(i)) {
      bubble.appendChild(Redact.mediaNode());
    } else {
      const box = document.createElement('div');
      box.className = 'media-omitted';
      box.appendChild(template(ICONS.image));
      const label = document.createElement('span');
      label.textContent = 'Media omitted from export';
      box.appendChild(label);
      bubble.appendChild(box);
    }
  } else if (m.f) {
    bubble.appendChild(buildMediaBox(m, i));
  }

  if (m.k === 'del') {
    const d = document.createElement('span');
    d.className = 'msg-deleted';
    d.appendChild(template(ICONS.block));
    const label = document.createElement('span');
    label.dir = 'auto';
    label.textContent = Redact.content.has(i) ? REDACT_PLACEHOLDER : Identity.row(i).text;
    d.appendChild(label);
    bubble.appendChild(d);
  } else if (Redact.content.has(i)) {
    const txt = document.createElement('span');
    txt.className = 'msg-text redacted redacted-placeholder';
    txt.dir = 'auto';
    txt.textContent = REDACT_PLACEHOLDER;
    bubble.appendChild(txt);
  } else if (m.x) {
    const txt = document.createElement('span');
    txt.className = 'msg-text';
    if (isBigEmoji(Identity.row(i).text)) txt.classList.add('big-emoji');
    txt.dir = 'auto';
    txt.innerHTML = buildTextHTML(Redact.textFor(i));
    Redact.wrapSentinels(txt, i);
    bubble.appendChild(txt);
  }

  const meta = document.createElement('span');
  meta.className = 'meta';
  meta.textContent = m.t;
  if (own) meta.appendChild(template(TICKS));
  bubble.appendChild(meta);

  if (hasMedia && !m.x && m.k !== 'del') bubble.classList.add('media-only');

  row.appendChild(bubble);
  return row;
}

function renderDayDivider(m) {
  const div = document.createElement('div');
  div.className = 'day-divider';
  div.dataset.day = isoDay(m.d);
  const span = document.createElement('span');
  span.textContent = dayLabel(m.d);
  div.appendChild(span);
  return div;
}

/* Redactions & search highlights are applied post-render (they
   wrap raw text nodes), so re-rendering a row keeps them in sync. */
function decorateRow(row) {
  const i = +row.dataset.idx;
  if (isNaN(i)) return;
  Redact.decorate(row, i);
  Search.decorate(row, i);
}

function renderRange(from, to) {
  const msgs = APP.raw.messages;
  const frag = document.createDocumentFragment();
  let prev = from > 0 ? msgs[from - 1] : null;
  for (let i = from; i < to; i++) {
    const m = msgs[i];
    if (!prev || isoDay(prev.d) !== isoDay(m.d)) frag.appendChild(renderDayDivider(m));
    const row = renderRow(i);
    decorateRow(row);
    frag.appendChild(row);
    prev = m;
  }
  return frag;
}

function rerenderRow(i) {
  const old = chatInner().querySelector('.row[data-idx="' + i + '"]');
  if (!old) return;
  Media.untrack(old);
  const fresh = renderRow(i);
  decorateRow(fresh);
  old.replaceWith(fresh);
}

function refreshDecorations() {
  for (const row of chatInner().querySelectorAll('.row[data-idx]')) {
    const i = +row.dataset.idx;
    Media.untrack(row);
    const fresh = renderRow(i);
    decorateRow(fresh);
    row.replaceWith(fresh);
  }
}

/* ---------------- window management ---------------- */
function initWindow(atEnd) {
  const len = APP.raw.messages.length;
  View.firstDay = null;
  View.nearBottom = !!atEnd;
  chatInner().replaceChildren();
  if (atEnd) {
    View.first = Math.max(0, len - View.CHUNK);
    View.last = len;
  } else if (View.anchorIdx != null) {
    const idx = Math.min(Math.max(View.anchorIdx, 0), Math.max(0, len - 1));
    View.first = Math.max(0, idx - 30);
    View.last = Math.min(len, View.first + View.CHUNK * 3);
  } else {
    View.first = 0; View.last = Math.min(len, View.CHUNK);
  }
  chatInner().appendChild(renderRange(View.first, View.last));
  if (atEnd) {
    requestAnimationFrame(() => { chatScroll().scrollTop = chatScroll().scrollHeight; View.nearBottom = true; });
  }
}

function prependChunk() {
  if (!APP.raw || !APP.raw.messages || View.first <= 0 || View.building) return;
  View.building = true;
  const el = chatScroll();
  const prevHeight = el.scrollHeight;
  const prevTop = el.scrollTop;
  const newFirst = Math.max(0, View.first - View.CHUNK);
  chatInner().insertBefore(renderRange(newFirst, View.first), chatInner().firstChild);
  View.first = newFirst;
  el.scrollTop = prevTop + (el.scrollHeight - prevHeight);
  trimFarSide('bottom');
  View.building = false;
}

function appendChunk() {
  if (!APP.raw || !APP.raw.messages) return;
  const len = APP.raw.messages.length;
  if (View.last >= len || View.building) return;
  View.building = true;
  const newLast = Math.min(len, View.last + View.CHUNK);
  chatInner().appendChild(renderRange(View.last, newLast));
  View.last = newLast;
  trimFarSide('top');
  View.building = false;
}

function trimFarSide(farSide) {
  const count = View.last - View.first;
  if (count <= View.MAX_ROWS) return;
  const n = count - View.MAX_ROWS;
  const inner = chatInner();
  if (farSide === 'bottom') {
    // remove oldest-from-the-bottom rows (we are scrolling up): safe, no shift
    const rows = inner.querySelectorAll('.row[data-idx]');
    let removed = 0;
    for (let k = rows.length - 1; k >= 0 && removed < n; k--) {
      const r = rows[k];
      Media.untrack(r);
      r.remove();
      removed++;
    }
    // also drop trailing day dividers
    while (inner.lastElementChild && !inner.lastElementChild.matches('.row[data-idx]')) inner.lastElementChild.remove();
    // recompute View.last from remaining rows
    const remaining = inner.querySelectorAll('.row[data-idx]');
    if (remaining.length) View.last = +remaining[remaining.length - 1].dataset.idx + 1;
  } else {
    // remove top rows (we are scrolling down): compensate scrollTop exactly
    const el = chatScroll();
    const before = el.scrollHeight;
    const rows = inner.querySelectorAll('.row[data-idx]');
    let removed = 0, firstKept = null;
    for (let k = 0; k < rows.length && removed < n; k++) {
      const r = rows[k];
      if (firstKept === null) firstKept = +r.dataset.idx;
      Media.untrack(r);
      r.remove();
      removed++;
    }
    while (inner.firstElementChild && !inner.firstElementChild.matches('.row[data-idx]')) {
      inner.firstElementChild.remove();
    }
    if (firstKept !== null) View.first = firstKept;
    const after = el.scrollHeight;
    el.scrollTop = Math.max(0, el.scrollTop - (before - after));
  }
}

Media.untrack = function (row) {
  row.querySelectorAll('.media-skeleton').forEach(el => {
    if (el._mediaKey) this.inUse.delete(el._mediaKey);
  });
};

/* ---------------- scrolling ---------------- */
let scrollRAF = 0;
function onScroll() {
  if (scrollRAF) return;
  scrollRAF = requestAnimationFrame(() => {
    scrollRAF = 0;
    if (!APP.raw || !APP.raw.messages || document.body.classList.contains('print-mode')) return;
    const el = chatScroll();
    const maxScroll = el.scrollHeight - el.clientHeight;
    const top = el.scrollTop;
    View.nearBottom = maxScroll - top < 140;
    document.getElementById('scrollBottom').classList.toggle('on', !View.nearBottom && maxScroll > 400);
    if (top < 600) prependChunk();
    if (maxScroll - top < 600) appendChunk();
    updateDateChip();
  });
}

/* keep pinned to bottom when media loads & grows the list */
const pinObserver = new ResizeObserver(() => {
  if (View.rebuilding) return;
  if (View.nearBottom && !document.body.classList.contains('print-mode')) {
    chatScroll().scrollTop = chatScroll().scrollHeight;
  }
});

function updateDateChip() {
  const chip = document.getElementById('dateChip');
  const el = chatScroll();
  const inner = chatInner();
  if (!inner.children.length) { chip.classList.remove('on'); return; }
  const top = el.scrollTop + 8;
  let day = null;
  // children are ordered; binary-search-ish linear scan from top
  for (const child of inner.children) {
    if (child.offsetTop > top) break;
    const d = child.dataset.day;
    if (d) day = d;
  }
  if (!day) { chip.classList.remove('on'); return; }
  if (View.firstDay === day) return; // avoid layout thrash
  View.firstDay = day;
  chip.textContent = dayLabel(new Date(day + 'T00:00:00Z'));
  chip.classList.add('on');
}

function flashRow(row) {
  const bubble = row.querySelector('.bubble');
  if (!bubble) return;
  bubble.style.transition = 'none';
  bubble.style.boxShadow = '0 0 0 3px #25d366';
  requestAnimationFrame(() => {
    bubble.style.transition = 'box-shadow 1.2s ease';
    bubble.style.boxShadow = '';
    setTimeout(() => { bubble.style.transition = ''; }, 1300);
  });
}

async function ensureVisible(idx, opts = {}) {
  const { flash = true, block = 'center' } = opts;
  const len = APP.raw.messages.length;
  idx = Math.min(Math.max(idx, 0), len - 1);
  if (idx < View.first || idx >= View.last) {
    // rebuild the window around the target message.
    // suppress the bottom-pinner while we do, or it would fight the jump.
    View.rebuilding = true;
    View.nearBottom = false;
    View.anchorIdx = idx;
    const from = Math.max(0, idx - 30);
    const to = Math.min(len, from + View.CHUNK * 3);
    View.first = from; View.last = to;
    const inner = chatInner();
    inner.replaceChildren();
    inner.appendChild(renderRange(from, to));
    await new Promise(r => requestAnimationFrame(r));
    requestAnimationFrame(() => { View.rebuilding = false; });
  }
  await new Promise(r => requestAnimationFrame(r));
  const target = chatInner().querySelector('.row[data-idx="' + idx + '"]');
  if (!target) return;
  // An explicit jump must win over the "stay pinned to the newest message"
  // resize observer: a media row that finishes loading right after the jump
  // would otherwise scroll the target out of view before it mounts.
  View.nearBottom = idx >= len - 2;
  target.scrollIntoView({ block, behavior: 'auto' });
  if (flash) flashRow(target);
}

/* jump instantly to the newest messages (chat behaviour
   for the scroll-to-bottom button: no rendering of everything
   in between — the window is simply rebuilt at the end) */
function scrollToLatest() {
  View.anchorIdx = null;
  initWindow(true);
  toast('Jumped to latest messages');
}
