'use strict';
/* ============================================================
   Rewhats View — Hide identities & phone masking bridge
   ------------------------------------------------------------
   The Rust core performs the matching (Arabic-aware exact
   participant names with word boundaries, plus phone-like
   sequences of at least seven digits). This file keeps the
   per-chat flags and editable alias labels keyed by SENDER
   INDEX — never by a real name or number — and maps redaction
   offsets between raw text and the masked display text.

   Persisted value (`rewhatsview-identity|<chatKey>`):
     {"hide":bool,"maskPhones":bool,"label":"…","aliases":{"0":"Person 1",…}}
   ============================================================ */

const Identity = {
  hide: false,
  maskPhones: false,
  label: '',
  aliases: {},
  _rows: new Map(),

  key() { return 'rewhatsview-identity|' + (APP.chatKey || 'default'); },
  active() { return this.hide || this.maskPhones; },

  resetState() {
    this.hide = false; this.maskPhones = false; this.label = ''; this.aliases = {};
    this._rows.clear();
  },

  ensureAliases() {
    const n = (APP.raw && APP.raw.senders) ? APP.raw.senders.length : 0;
    for (let i = 0; i < n; i++) {
      const cur = this.aliases[i];
      if (typeof cur !== 'string' || !cur.trim()) this.aliases[i] = 'Person ' + (i + 1);
    }
    for (const k of Object.keys(this.aliases)) {
      if (+k >= n) delete this.aliases[k];
    }
  },

  load() {
    this.resetState();
    if (!APP.raw) return;
    try {
      const raw = localStorage.getItem(this.key());
      if (raw) {
        const o = JSON.parse(raw);
        if (o && typeof o === 'object') {
          this.hide = !!o.hide;
          this.maskPhones = !!o.maskPhones;
          if (typeof o.label === 'string') this.label = o.label.trim().slice(0, 80);
          if (o.aliases && typeof o.aliases === 'object') {
            for (const [k, v] of Object.entries(o.aliases)) {
              if (/^\d+$/.test(k) && typeof v === 'string' && v.trim())
                this.aliases[+k] = v.trim().slice(0, 80);
            }
          }
        }
      }
    } catch (e) {}
    if (this.hide) { this.ensureAliases(); this.save(); }
    this.push();
  },

  configJSON() {
    return JSON.stringify({
      enabled: this.hide,
      maskPhones: this.maskPhones,
      aliases: this.aliases,
    });
  },

  push() {
    this._rows.clear();
    if (typeof Core !== 'undefined' && Core && typeof Core.identity_set === 'function') {
      try { Core.identity_set(this.configJSON()); } catch (e) {}
    }
  },

  save() {
    try {
      localStorage.setItem(this.key(), JSON.stringify({
        hide: this.hide,
        maskPhones: this.maskPhones,
        label: this.label,
        aliases: this.aliases,
      }));
    } catch (e) {}
  },

  alias(si) {
    const a = this.aliases[si];
    return (typeof a === 'string' && a.trim()) ? a : 'Person ' + (si + 1);
  },

  /** Apply a state change from the menu or the aliases dialog. */
  apply(opts) {
    if (opts) {
      if ('hide' in opts) this.hide = !!opts.hide;
      if ('maskPhones' in opts) this.maskPhones = !!opts.maskPhones;
      if ('label' in opts) this.label = String(opts.label == null ? '' : opts.label).trim().slice(0, 80);
      if ('aliases' in opts && opts.aliases && typeof opts.aliases === 'object') {
        const next = {};
        for (const [k, v] of Object.entries(opts.aliases)) {
          if (/^\d+$/.test(k) && typeof v === 'string' && v.trim())
            next[+k] = v.trim().slice(0, 80);
        }
        this.aliases = next;
      }
    }
    if (this.hide) this.ensureAliases();
    this.push();
    this.save();
    if (typeof syncIdentityUI === 'function') syncIdentityUI();
    if (typeof updateChatHeader === 'function') updateChatHeader();
    if (typeof refreshAfterIdentityChange === 'function') refreshAfterIdentityChange();
  },

  toggleHide() {
    // Hiding identities turns on phone masking too, so phone numbers do not
    // slip through by default. The separate Mask phone numbers toggle can
    // still show/hide numbers independently afterwards.
    if (!this.hide) this.apply({ hide: true, maskPhones: true });
    else this.apply({ hide: false, maskPhones: false });
  },
  togglePhones() { this.apply({ maskPhones: !this.maskPhones }); },

  /** Display name for a sender index. */
  senderName(si) {
    if (si === null || si === undefined || !APP.raw || !APP.raw.senders) return '';
    const s = APP.raw.senders[si];
    if (!s) return '';
    if (this.hide) return this.alias(si);
    if (this.maskPhones) {
      try { return Core.identity_sender(si); } catch (e) { return s.name; }
    }
    return s.name;
  },

  /** Masked text + segment map for one message. When inactive the plain
      text is returned with no segment map (identity offsets == raw). */
  row(i) {
    const m = APP.raw && APP.raw.messages ? APP.raw.messages[i] : null;
    if (!m) return { text: '', segs: null };
    if (!this.active()) return { text: m.x || '', segs: null };
    let r = this._rows.get(i);
    if (!r) {
      try {
        const parsed = JSON.parse(Core.identity_row(i));
        r = {
          text: String(parsed.text || ''),
          segs: Array.isArray(parsed.segs) && parsed.segs.length ? parsed.segs : null,
        };
      } catch (e) {
        r = { text: m.x || '', segs: null };
      }
      this._rows.set(i, r);
    }
    return r;
  },

  /** Masked display filename for message i's attachment. */
  file(i) {
    const m = APP.raw && APP.raw.messages ? APP.raw.messages[i] : null;
    if (!m || !m.f) return '';
    if (!this.active()) return m.f;
    try { return Core.identity_file(i); } catch (e) { return m.f; }
  },

  /** Mask an arbitrary string (system notices, chat title, …). */
  maskString(text) {
    if (!text) return '';
    if (!this.active()) return text;
    try { return Core.identity_mask_string(text); } catch (e) { return text; }
  },

  /** Chat title shown in the header, print header and document.title. */
  title() {
    const rawTitle = (APP.raw && APP.raw.chatName) ? APP.raw.chatName : 'Chat';
    if (this.hide) return this.label ? this.label : 'Chat';
    if (this.maskPhones) return this.maskString(rawTitle);
    return rawTitle;
  },

  /* ---------- offset mapping: masked text <-> raw message text ---------- */

  rawToMasked(i, rawRanges) {
    const row = this.row(i);
    if (!row.segs || !rawRanges || !rawRanges.length) return (rawRanges || []).map(r => [r[0], r[1]]);
    const out = [];
    for (const [rs, re] of rawRanges) {
      for (const seg of row.segs) {
        const ms = seg[0], me = seg[1], ss = seg[2], se = seg[3], rep = !!seg[4];
        const a = Math.max(rs, ss), b = Math.min(re, se);
        if (a >= b) continue;
        if (rep) out.push([ms, me]);
        else out.push([ms + (a - ss), ms + (b - ss)]);
      }
    }
    return Identity.mergeRanges(out);
  },

  mergeRanges(list) {
    const sorted = list.filter(r => r[1] > r[0]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const out = [];
    for (const r of sorted) {
      const last = out[out.length - 1];
      if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
      else out.push([r[0], r[1]]);
    }
    return out;
  },

  /** Map a masked-text UTF-16 offset to a raw-text offset. */
  maskedToRawPos(i, pos) {
    const row = this.row(i);
    if (!row.segs) return pos;
    for (const seg of row.segs) {
      const ms = seg[0], me = seg[1], rs = seg[2], se = seg[3], rep = !!seg[4];
      if (pos < ms || pos >= me) continue;
      return rep ? rs : rs + (pos - ms);
    }
    const last = row.segs[row.segs.length - 1];
    return last ? last[3] : pos;
  },

  /** A raw range selected through masked replacement characters expands to
      the complete raw range of those replaced names / phone sequences. */
  expandRaw(i, start, end) {
    const row = this.row(i);
    if (!row.segs) return { start, end };
    let s = start, e = end, changed = true;
    while (changed) {
      changed = false;
      for (const seg of row.segs) {
        if (!seg[4]) continue;
        const rs = seg[2], re = seg[3];
        if (s < re && e > rs) {
          if (rs < s) { s = rs; changed = true; }
          if (re > e) { e = re; changed = true; }
        }
      }
    }
    return { start: s, end: e };
  },
};
