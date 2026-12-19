'use strict';
/* ============================================================
   Rewhats View — core: state, parsing bridge, streaming media manager
   ------------------------------------------------------------
   Parsing, date-order detection, Arabic-aware search, matching
   and the redaction model all run in the Rust/WebAssembly core
   (`Core`, exposed by the first inline script). This file keeps
   only the browser-side state and file/media handling.
   ============================================================ */

const APP = {
  raw: null,          // {fmt, order, messages, mediaMap, filename, zip}
  ownSender: null,
  chatKey: null,
  chatName: '',
  isGroup: false,
};

const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];
const SENDER_COLORS = ['#53bdeb','#e542a3','#f0b330','#7f66ff','#ff7f50','#6bcbef','#25d366','#eb6d6d','#02a698','#9a7af1'];

/* ---------------- tiny utils ---------------- */
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
function senderColor(name) {
  // 32-bit rolling hash. Math.imul keeps every intermediate exact in
  // int32 space; the >>> 0 BEFORE the modulo is mandatory — without it a
  // negative int32 would produce a negative index (JS % keeps the sign)
  // and SENDER_COLORS[-n] would be undefined.
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (Math.imul(h, 31) + name.charCodeAt(i)) >>> 0;
  return SENDER_COLORS[h % SENDER_COLORS.length];
}
function isoDay(d) {
  return d ? d.getUTCFullYear() + '-' + String(d.getUTCMonth()+1).padStart(2,'0') + '-' + String(d.getUTCDate()).padStart(2,'0') : '';
}
function dayLabel(d) {
  if (!d || isNaN(d)) return '';
  const now = new Date();
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const that = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  if (that === today) return 'Today';
  if (that === today - 86400000) return 'Yesterday';
  return MONTHS[d.getUTCMonth()] + ' ' + d.getUTCDate() + ', ' + d.getUTCFullYear();
}
const yieldUI = () => new Promise(r => setTimeout(r, 0));

function classifyMedia(filename) {
  const ext = (filename.split('.').pop() || '').toLowerCase();
  if (['jpg','jpeg','png','gif','webp','heic','bmp','avif'].includes(ext)) return 'image';
  if (['mp4','mov','webm','m4v','3gp','avi','mkv'].includes(ext)) return 'video';
  if (['opus','mp3','aac','wav','m4a','ogg','amr'].includes(ext)) return 'audio';
  if (ext === 'vcf') return 'contact';
  if (ext) return 'document';
  return 'unknown';
}

/* ---------------- lazy media manager ----------------
   Zip entries are indexed up-front but extracted only when a
   message scrolls near the viewport — opening even huge zips
   stays instant, and memory stays bounded. */
/** Mirror of the Rust parser's filename sanitation so archive entries whose
    names carry PUA sentinels, controls or bidi overrides still match the
    sanitized attachment filename. */
function sanitizeMediaName(s) {
  return String(s).replace(/[\uE000-\uF8FF\u202D\u202E\uFFFE\uFFFF\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');
}

const Media = {
  zip: null,
  index: new Map(),     // basename -> {path, type}
  cache: new Map(),     // basename -> {url, type}
  inUse: new Set(),     // basenames currently rendered
  observer: null,
  CAP: 600,

  init(zip) {
    this.zip = zip; this.cache.clear(); this.index.clear(); this.inUse.clear();
    zip.forEach((path, entry) => {
      if (entry.dir || /\.txt$/i.test(path)) return;
      const base = sanitizeMediaName(path.split('/').pop());
      if (!this.index.has(base)) this.index.set(base, { path, type: classifyMedia(base) });
    });
    if (this.observer) this.observer.disconnect();
    this.observer = new IntersectionObserver(entries => {
      for (const en of entries) {
        if (!en.isIntersecting) continue;
        this.observer.unobserve(en.target);
        this.mount(en.target);
      }
    }, { rootMargin: '600px 0px' });
  },

  has(name) { return this.index.has(name); },
  typeOf(name) { const e = this.index.get(name); return e ? e.type : classifyMedia(name); },

  track(name) { this.inUse.add(name); },

  async get(name) {
    if (this.cache.has(name)) return this.cache.get(name);
    const entry = this.index.get(name);
    if (!entry) return null;
    // Blob is produced by the streaming ZIP reader: only this one entry is
    // sliced from the File and decompressed on demand.
    const blob = await this.zip.blob(entry.path);
    const rec = {
      url: URL.createObjectURL(blob),
      type: entry.type,
      mime: blob.type,
      blob,
    };
    this.cache.set(name, rec);
    this.evict();
    return rec;
  },

  evict() {
    if (this.cache.size <= this.CAP) return;
    for (const [name, rec] of this.cache) {
      if (this.cache.size <= this.CAP) break;
      if (this.inUse.has(name)) continue;
      URL.revokeObjectURL(rec.url);
      this.cache.delete(name);
    }
  },

  async mount(el) {
    const name = el._mediaKey;
    if (!name || !el.isConnected) return;
    const row = el.closest('.row[data-idx]');
    const i = row ? +row.dataset.idx : -1;
    const shown = i >= 0 ? Identity.file(i) : (el._mediaShown || 'attachment');
    let rec;
    try { rec = await this.get(name); }
    catch (err) {
      console.error(err);
      el.classList.remove('shimmer');
      el.textContent = 'Could not read ' + shown;
      return;
    }
    if (!rec || !el.isConnected) return;
    // The skeleton class supplies placeholder sizing and the shimmer
    // animation; both must go once the real media is in place.
    el.classList.remove('media-skeleton', 'shimmer');
    el.replaceChildren(buildMediaNode(shown, rec));
    // re-apply search highlight / redaction on the freshly mounted media
    if (row) {
      Redact.decorate(row, i);
      Search.decorate(row, i);
    }
  },

  destroy() {
    if (this.observer) this.observer.disconnect();
    for (const { url } of this.cache.values()) URL.revokeObjectURL(url);
    this.cache.clear(); this.index.clear(); this.inUse.clear(); this.zip = null;
  },
};

/* ---------------- file loading ---------------- */
function wasmCrashed(err) {
  return !!err && (err.name === 'RuntimeError' ||
    (typeof WebAssembly !== 'undefined' && err instanceof WebAssembly.RuntimeError));
}
function errorMessage(err) {
  const msg = err && err.message ? err.message : String(err);
  return wasmCrashed(err)
    ? 'WebAssembly runtime error: ' + msg + '. Reload the page to try again.'
    : msg;
}

/** Ask which .txt entry to parse when a .zip contains more than one. */
function chooseTranscript(entries) {
  return new Promise(resolve => {
    const box = document.getElementById('txtPicker');
    const list = document.getElementById('txtList');
    const cancel = document.getElementById('btnTxtCancel');
    list.replaceChildren();
    let settled = false;
    const finish = choice => {
      if (settled) return;
      settled = true;
      box.classList.add('hidden');
      cancel.onclick = null;
      list.replaceChildren();
      resolve(choice);
    };
    for (const path of entries) {
      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'txt-choice';
      btn.dir = 'auto';
      btn.textContent = path || '(unnamed .txt)';
      btn.addEventListener('click', () => finish(path));
      li.appendChild(btn);
      list.appendChild(li);
    }
    cancel.onclick = () => finish(null);
    document.getElementById('landing').classList.add('hidden');
    box.classList.remove('hidden');
  });
}

async function handleFile(file) {
  const status = document.getElementById('landingStatus');
  const progressWrap = document.getElementById('landingProgress');
  const busy = document.getElementById('busy');
  const busyTitle = document.getElementById('busyTitle');
  const busySub = document.getElementById('busySub');
  const busyBar = document.getElementById('busyBar');

  const showBusy = (title, sub, pct) => {
    busyTitle.textContent = title;
    busySub.textContent = sub || '';
    busyBar.style.width = (pct || 0) + '%';
    busy.classList.add('on');
  };

  status.className = 'status';
  try {
    if (!/\.zip$/i.test(file.name) && !/\.txt$/i.test(file.name))
      throw new Error('Please choose a .zip export or a raw _chat.txt file.');

    let chatText = '';
    let zip = null;

    if (/\.txt$/i.test(file.name)) {
      showBusy('Reading transcript…', file.name, 30);
      await yieldUI();
      chatText = await file.text();
    } else {
      showBusy('Opening archive…', file.name, 10);
      await yieldUI();
      zip = await RewhatsViewZip.open(file);
      showBusy('Locating chat file…', '', 40);
      await yieldUI();
      const txtEntries = [];
      zip.forEach((path, entry) => {
        if (!entry.dir && /\.txt$/i.test(path)) txtEntries.push(path);
      });
      if (!txtEntries.length) throw new Error('No .txt chat file found inside the zip.');
      let chosen = txtEntries[0];
      if (txtEntries.length > 1) {
        busy.classList.remove('on');
        chosen = await chooseTranscript(txtEntries);
        if (chosen === null) {
          progressWrap.classList.remove('on');
          status.className = 'status';
          status.textContent = '';
          document.getElementById('landing').classList.remove('hidden');
          document.getElementById('fileInput').value = '';
          return;
        }
        showBusy('Reading transcript…', chosen, 45);
        await yieldUI();
      }
      chatText = await zip.text(chosen);
    }

    showBusy('Parsing messages…', 'Rust/WASM parser · auto-detecting format & date order', 60);
    await yieldUI();

    const doc = JSON.parse(Core.load_chat(chatText));
    if (!doc.ok) throw new Error(doc.error || 'No messages parsed from the file.');

    // Rebuild the message objects the view expects: a UTC-midnight Date and
    // the sender's display name. Everything else came straight from Rust.
    const messages = doc.msgs.map(m => ({
      d: new Date(m.d * 86400000),
      t: m.t,
      si: (m.s === undefined || m.s === null) ? null : m.s,
      s: (m.s === undefined || m.s === null) ? null : doc.senders[m.s].name,
      x: m.x || '',
      f: m.f || null,
      om: !!m.om,
      k: m.k || 'n',
      miss: !!m.miss,
      sec: !!m.sec,
    }));
    if (!messages.length) throw new Error('No messages parsed from the file.');

    busy.classList.remove('on');
    if (zip) Media.init(zip);

    const firstDate = messages.find(m => m.d && !isNaN(m.d))?.d;
    const lastDate = messages[messages.length - 1]?.d;
    APP.raw = {
      fmt: doc.format, order: doc.order, messages,
      senders: doc.senders,
      zip,
      filename: file.name,
      firstDate, lastDate,
    };
    APP.chatKey = Core.chat_key(
      file.name,
      messages.length,
      firstDate ? firstDate.toISOString() : '',
      lastDate && !isNaN(lastDate) ? lastDate.toISOString() : ''
    );

    status.className = 'status success';
    status.textContent = 'Parsed ' + messages.length.toLocaleString() + ' messages · ' +
      (doc.format === 'ios' ? 'iPhone' : 'Android') + ' export · ' +
      (doc.order === 'DMY' ? 'D/M/Y' : 'M/D/Y') + ' dates. Pick your name below.';
    showSenderPicker(messages);
  } catch (err) {
    console.error(err);
    busy.classList.remove('on');
    busyTitle.textContent = '';
    busySub.textContent = '';
    document.getElementById('txtList').replaceChildren();
    document.getElementById('txtPicker').classList.add('hidden');
    document.getElementById('landing').classList.remove('hidden');
    status.className = 'status error';
    status.textContent = "Couldn't process this file: " + errorMessage(err);
    progressWrap.classList.remove('on');
    document.getElementById('fileInput').value = '';
  }
}

/* ---------------- sender picker ---------------- */
function showSenderPicker(messages) {
  const counts = new Map();
  for (const m of messages) {
    if (m.si === null || m.si === undefined) continue;
    counts.set(m.si, (counts.get(m.si) || 0) + 1);
  }
  const senders = Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1] || a[0] - b[0]);
  const list = document.getElementById('senderList');
  list.replaceChildren();
  senders.forEach(([si, count], i) => {
    const raw = APP.raw && APP.raw.senders && APP.raw.senders[si];
    const name = raw ? raw.name : ('Person ' + (si + 1));
    const li = document.createElement('li');
    const label = document.createElement('label');
    const radio = document.createElement('input');
    radio.type = 'radio';
    radio.name = 'ownSender';
    radio.id = 'sender_' + i;
    radio.value = String(si);
    if (i === 0) radio.checked = true;
    const dot = document.createElement('span');
    dot.className = 'sender-dot';
    dot.style.background = senderColor(name);
    const nm = document.createElement('span');
    nm.className = 'name';
    nm.dir = 'auto';
    nm.textContent = name;
    const cnt = document.createElement('span');
    cnt.className = 'count';
    cnt.textContent = count.toLocaleString() + ' messages';
    label.append(radio, dot, nm, cnt);
    li.appendChild(label);
    list.appendChild(li);
  });
  document.getElementById('landing').classList.add('hidden');
  document.getElementById('picker').classList.remove('hidden');
}
