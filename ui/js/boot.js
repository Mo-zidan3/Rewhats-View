'use strict';
/* ============================================================
   Rewhats View — global wiring and boot
   ============================================================ */

const LANDING_TITLE = 'Rewhats View — Offline chat viewer';

function syncIdentityUI() {
  const mi = document.getElementById('miIdentity');
  const mp = document.getElementById('miPhones');
  if (mi) mi.classList.toggle('checked', !!Identity.hide);
  if (mp) mp.classList.toggle('checked', !!Identity.maskPhones);
}

function resetToLanding() {
  Media.destroy();
  Core.reset();                       // clears chat, search index & redaction model
  Identity.resetState();
  Redact.mirror(Core.redact_state());
  Redact.mode = false;
  document.body.classList.remove('redact-mode', 'print-mode', 'hide-images');
  const banner = document.getElementById('redactBanner'); if (banner) banner.remove();
  document.getElementById('miRedact').classList.remove('checked');
  document.getElementById('miHideImages').classList.remove('checked');
  syncIdentityUI();
  document.getElementById('identityDlg').classList.add('hidden');
  const ab = document.getElementById('aboutOverlay');
  if (ab) { ab.classList.add('hidden'); ab.replaceChildren(); }
  const sl = document.getElementById('senderList'); if (sl) sl.replaceChildren();
  const tl = document.getElementById('txtList'); if (tl) tl.replaceChildren();
  const al = document.getElementById('aliasList'); if (al) al.replaceChildren();
  const bt = document.getElementById('busyTitle'); if (bt) bt.textContent = '';
  const bs = document.getElementById('busySub'); if (bs) bs.textContent = '';
  APP.raw = null; APP.ownSender = null; APP.chatKey = null; APP.chatName = '';
  View.first = View.last = 0; View.anchorIdx = null; View.anchorOffset = null;
  chatInner().replaceChildren();
  document.getElementById('printView').replaceChildren();
  document.getElementById('chat').classList.remove('on');
  document.getElementById('searchPanel').classList.remove('on');
  document.getElementById('jumpPop').classList.remove('on');
  document.getElementById('dateChip').classList.remove('on');
  Search.active = false; Search.q = ''; Search.results = []; Search.pos = -1;
  document.getElementById('searchInput').value = '';
  document.getElementById('picker').classList.add('hidden');
  const tp = document.getElementById('txtPicker'); if (tp) tp.classList.add('hidden');
  document.getElementById('landing').classList.remove('hidden');
  document.getElementById('landingStatus').className = 'status';
  document.getElementById('fileInput').value = '';
  document.getElementById('chatScroll').scrollTop = 0;
  document.title = LANDING_TITLE;
}

function toggleHideImages(on) {
  document.body.classList.toggle('hide-images', !!on);
  document.getElementById('miHideImages').classList.toggle('checked', !!on);
}

/* ---------------- Hide identities dialog ---------------- */
function openIdentityDialog() {
  if (!APP.raw) return;
  const dlg = document.getElementById('identityDlg');
  document.getElementById('idHide').checked = Identity.hide;
  document.getElementById('idPhones').checked = Identity.maskPhones;
  document.getElementById('idLabel').value = Identity.label || '';
  const list = document.getElementById('aliasList');
  list.replaceChildren();
  APP.raw.senders.forEach((sender, i) => {
    if (!sender) return;
    const row = document.createElement('label');
    row.className = 'alias-row';
    const who = document.createElement('span');
    who.className = 'alias-who';
    who.textContent = 'Person ' + (i + 1);
    const inp = document.createElement('input');
    inp.type = 'text';
    inp.id = 'alias_' + i;
    inp.maxLength = 80;
    inp.autocomplete = 'off';
    inp.spellcheck = false;
    inp.value = Identity.hide ? Identity.alias(i) : 'Person ' + (i + 1);
    inp.setAttribute('aria-label', 'Alias for Person ' + (i + 1));
    row.append(who, inp);
    list.appendChild(row);
  });
  dlg.classList.remove('hidden');
  document.getElementById('idLabel').focus();
}

function closeIdentityDialog() {
  document.getElementById('identityDlg').classList.add('hidden');
  const list = document.getElementById('aliasList');
  if (list) list.replaceChildren();
}

function saveIdentityDialog() {
  if (!APP.raw) { closeIdentityDialog(); return; }
  const aliases = {};
  APP.raw.senders.forEach((sender, i) => {
    if (!sender) return;
    const inp = document.getElementById('alias_' + i);
    if (inp) aliases[i] = inp.value;
  });
  const opts = {
    hide: document.getElementById('idHide').checked,
    maskPhones: document.getElementById('idPhones').checked,
    label: document.getElementById('idLabel').value,
    aliases,
  };
  closeIdentityDialog();
  Identity.apply(opts);
  toast('Identity settings applied');
}

/* ---------------- About dialog (createElement/textContent only) ---------------- */
function openAbout() {
  const overlay = document.getElementById('aboutOverlay');
  overlay.replaceChildren();
  const card = document.createElement('div');
  card.className = 'about-card';
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-modal', 'true');
  card.setAttribute('aria-label', 'About Rewhats View');

  const title = document.createElement('h2');
  title.textContent = 'Rewhats View';
  const line = document.createElement('p');
  line.className = 'about-line';
  line.textContent = 'Rewhats View · Original developer: Mo Zidan · github.com/Mo-zidan3 · MIT';
  const body = document.createElement('p');
  body.textContent = 'A single self-contained HTML file that opens a chat export offline. Parsing, Arabic-aware search, redaction and identity hiding run in an embedded Rust/WebAssembly core. Nothing is uploaded and no network request is made.';
  const privacy = document.createElement('p');
  privacy.className = 'about-privacy';
  privacy.textContent = 'Private by design: the archive is read only in this browser tab. Only your own redaction marks, theme and identity-hiding settings (flags and sender-index-keyed alias labels) are stored locally.';
  const disclaimer = document.createElement('p');
  disclaimer.textContent = 'Not affiliated with or endorsed by WhatsApp or Meta.';
  const close = document.createElement('button');
  close.className = 'btn';
  close.type = 'button';
  close.textContent = 'Close';
  close.addEventListener('click', () => overlay.classList.add('hidden'));

  card.append(title, line, body, privacy, disclaimer, close);
  overlay.appendChild(card);
  overlay.classList.remove('hidden');
  close.focus();
}

function initWiring() {
  // ---- landing / picker ----
  const dropZone = document.getElementById('dropZone');
  const fileInput = document.getElementById('fileInput');
  fileInput.addEventListener('change', e => {
    const f = e.target.files[0];
    e.target.value = '';
    if (f) handleFile(f);
  });
  ['dragenter', 'dragover'].forEach(ev => dropZone.addEventListener(ev, e => {
    e.preventDefault(); e.stopPropagation(); dropZone.classList.add('drag-over');
  }));
  ['dragleave', 'drop'].forEach(ev => dropZone.addEventListener(ev, e => {
    e.preventDefault(); e.stopPropagation(); dropZone.classList.remove('drag-over');
  }));
  dropZone.addEventListener('drop', e => {
    const f = e.dataTransfer.files[0];
    if (f) handleFile(f);
  });

  document.getElementById('btnContinue').addEventListener('click', () => {
    const picked = document.querySelector('input[name="ownSender"]:checked');
    if (!picked) return;
    const idx = Number(picked.value);
    if (!Number.isInteger(idx)) return;
    APP.ownSender = idx;
    renderChat();
  });
  document.getElementById('btnPickerBack').addEventListener('click', () => {
    document.getElementById('picker').classList.add('hidden');
    document.getElementById('landing').classList.remove('hidden');
  });

  // ---- scrolling ----
  chatScroll().addEventListener('scroll', onScroll, { passive: true });
  document.getElementById('scrollBottom').addEventListener('click', scrollToLatest);

  // ---- search ----
  document.getElementById('btnSearch').addEventListener('click', () => {
    const panel = document.getElementById('searchPanel');
    if (panel.classList.contains('on')) Search.close();
    else Search.open();
  });
  document.getElementById('btnSearchClose').addEventListener('click', () => Search.close());
  document.getElementById('searchClear').addEventListener('click', () => {
    const inp = document.getElementById('searchInput');
    inp.value = ''; inp.focus(); Search.run('');
  });
  let searchDeb = 0;
  document.getElementById('searchInput').addEventListener('input', e => {
    clearTimeout(searchDeb);
    searchDeb = setTimeout(() => Search.run(e.target.value), 180);
  });
  document.getElementById('searchInput').addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); e.shiftKey ? Search.prev() : Search.next(); }
  });
  document.getElementById('btnSearchUp').addEventListener('click', () => Search.prev());
  document.getElementById('btnSearchDown').addEventListener('click', () => Search.next());

  // ---- jump to date ----
  const jumpPop = document.getElementById('jumpPop');
  document.getElementById('btnJump').addEventListener('click', e => {
    e.stopPropagation();
    jumpPop.classList.contains('on') ? jumpPop.classList.remove('on') : openJumpPop();
  });
  document.getElementById('btnJumpGo').addEventListener('click', () => {
    jumpToDate(document.getElementById('jumpDate').value);
  });
  document.getElementById('jumpDate').addEventListener('keydown', e => {
    if (e.key === 'Enter') jumpToDate(e.target.value);
  });

  // ---- theme ----
  document.getElementById('btnTheme').addEventListener('click', () => {
    applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
  });

  // ---- menu ----
  const menu = document.getElementById('mainMenu');
  document.getElementById('btnMenu').addEventListener('click', e => {
    e.stopPropagation();
    menu.classList.toggle('on');
  });
  document.addEventListener('click', e => {
    if (!e.target.closest('.menu-wrap')) menu.classList.remove('on');
    if (!e.target.closest('#jumpPop') && !e.target.closest('#btnJump')) jumpPop.classList.remove('on');
  });
  document.getElementById('miRedact').addEventListener('click', () => { Redact.toggleMode(); menu.classList.remove('on'); });
  document.getElementById('miPrint').addEventListener('click', () => { menu.classList.remove('on'); Print.enter(); });
  document.getElementById('miHideImages').addEventListener('click', () => {
    const on = !document.body.classList.contains('hide-images');
    toggleHideImages(on);
  });
  document.getElementById('miIdentity').addEventListener('click', () => {
    menu.classList.remove('on');
    Identity.toggleHide();
    toast(Identity.hide ? 'Identities hidden' : 'Identities shown');
  });
  document.getElementById('miPhones').addEventListener('click', () => {
    menu.classList.remove('on');
    Identity.togglePhones();
    toast(Identity.maskPhones ? 'Phone numbers masked' : 'Phone numbers shown');
  });
  document.getElementById('miAliases').addEventListener('click', () => {
    menu.classList.remove('on');
    openIdentityDialog();
  });
  document.getElementById('miAbout').addEventListener('click', () => {
    menu.classList.remove('on');
    openAbout();
  });
  document.getElementById('idCancel').addEventListener('click', closeIdentityDialog);
  document.getElementById('idSave').addEventListener('click', saveIdentityDialog);
  document.getElementById('identityDlg').addEventListener('click', e => {
    if (e.target === e.currentTarget) closeIdentityDialog();
  });
  document.getElementById('aboutOverlay').addEventListener('click', e => {
    if (e.target === e.currentTarget) e.currentTarget.classList.add('hidden');
  });
  document.getElementById('miExportRed').addEventListener('click', () => { Redact.exportJSON(); menu.classList.remove('on'); });
  document.getElementById('miImportRed').addEventListener('click', () => {
    menu.classList.remove('on');
    document.getElementById('fileImportRedactions').click();
  });
  document.getElementById('miClearRed').addEventListener('click', () => { Redact.clear(); menu.classList.remove('on'); });
  document.getElementById('miReset').addEventListener('click', () => { menu.classList.remove('on'); resetToLanding(); });

  document.getElementById('fileImportRedactions').addEventListener('change', function (e) {
    const f = e.target.files[0];
    if (!f) return;
    f.text().then(txt => {
      try { Redact.applyImported(txt); }
      catch (err) { toast('Import failed: ' + err.message); }
    });
    e.target.value = '';
  });

  // ---- redaction interactions ----
  document.getElementById('chatInner').addEventListener('click', e => {
    if (Redact.onClick(e)) return;
    const img = e.target.closest('.media-box img');
    if (img) { openLightbox(img.src, false); return; }
    const vid = e.target.closest('.media-box video');
    if (vid) { openLightbox(vid.currentSrc || vid.src, true); }
  });
  document.addEventListener('mouseup', () => {
    // Only a mouseup that happened while redact mode was already on can
    // finish a drag selection. Without this guard, the mouseup that turns
    // redact mode ON (from the menu) schedules a 0 ms callback that commits
    // the next programmatic/keyboard selection before the user sees it.
    if (!Redact.mode) return;
    setTimeout(() => { if (Redact.mode) Redact.onSelection(); }, 0);
  });
  let redactSelTimer = 0;
  document.addEventListener('selectionchange', () => {
    clearTimeout(redactSelTimer);
    redactSelTimer = setTimeout(() => Redact.onSelectionChange(), 180);
  });
  document.addEventListener('keydown', e => {
    if (Redact.mode && (e.key === 'r' || e.key === 'R')) {
      const tag = (document.activeElement && document.activeElement.tagName) || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      Redact.onSelection();
    }
    if ((e.ctrlKey || e.metaKey) && (e.key === 'f' || e.key === 'F')) {
      if (document.getElementById('chat').classList.contains('on')) {
        e.preventDefault();
        Search.open();
      }
    }
    if (e.key === 'Escape') {
      const dlg = document.getElementById('identityDlg');
      if (dlg && !dlg.classList.contains('hidden')) { closeIdentityDialog(); return; }
      const about = document.getElementById('aboutOverlay');
      if (about && !about.classList.contains('hidden')) { about.classList.add('hidden'); return; }
      const lb = document.getElementById('lightbox');
      if (lb.classList.contains('on')) { lb.classList.remove('on'); lb.replaceChildren(); return; }
      if (document.getElementById('mainMenu').classList.contains('on')) { document.getElementById('mainMenu').classList.remove('on'); return; }
      if (jumpPop.classList.contains('on')) { jumpPop.classList.remove('on'); return; }
      if (Search.active) Search.close();
    }
  });

  // ---- lightbox ----
  document.getElementById('lightbox').addEventListener('click', e => {
    if (e.target === e.currentTarget || e.target.closest('.lb-close')) {
      e.currentTarget.classList.remove('on');
      e.currentTarget.replaceChildren();
    }
  });

  // ---- print ----
  window.addEventListener('beforeprint', () => {
    document.body.dataset.redactWas = Redact.mode ? '1' : '';
    document.body.classList.remove('redact-mode');
  });
  window.addEventListener('afterprint', () => {
    if (document.body.dataset.redactWas === '1') document.body.classList.add('redact-mode');
    delete document.body.dataset.redactWas;
  });

  window.addEventListener('resize', () => { updateDateChip(); });

  // No debug file/URL loader: tests drive the real <input type=file>.
  // The production bundle exposes no network or programmatic-load entry point.
}

/* ============================================================
   Boot
   ============================================================ */
function showCoreFailure(detail) {
  document.body.dataset.coreError = '1';
  const status = document.getElementById('landingStatus');
  status.className = 'status error';
  status.textContent = detail + ' Reload the page to try again.';
  const input = document.getElementById('fileInput');
  if (input) input.disabled = true;
  const drop = document.getElementById('dropZone');
  if (drop) { drop.style.opacity = '0.55'; drop.style.pointerEvents = 'none'; }
  document.getElementById('landing').classList.remove('hidden');
}

(function boot() {
  const coreError = typeof REWHATSVIEW_CORE_ERROR !== 'undefined' ? REWHATSVIEW_CORE_ERROR : '';
  if (coreError || typeof Core === 'undefined' || !Core || typeof Core.load_chat !== 'function') {
    showCoreFailure(coreError || 'The built-in WebAssembly core failed to start.');
    return;
  }
  initTheme();
  initWiring();
  // The downloadable single-file copy exists only when the viewer is served
  // over http(s) (e.g. GitHub Pages); a file:// copy is already offline.
  if (location.protocol === 'http:' || location.protocol === 'https:') {
    const dl = document.getElementById('offlineDownload');
    if (dl) dl.classList.remove('hidden');
  }
})();
