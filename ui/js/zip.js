'use strict';
/* ============================================================
   Rewhats View — minimal streaming ZIP reader (no third-party ZIP library, no network)
   ------------------------------------------------------------
   Reads only the central directory up front; entry data stays
   in the user's File and is sliced on demand. Deflate entries
   are decompressed with the browser's native
   DecompressionStream('deflate-raw').
   ============================================================ */

const RewhatsViewZip = (() => {
  const SIG_EOCD = 0x06054b50;
  const SIG_EOCD64_LOC = 0x07064b50;
  const SIG_EOCD64 = 0x06064b50;
  const SIG_CENTRAL = 0x02014b50;
  const SIG_LOCAL = 0x04034b50;
  const utf8 = new TextDecoder('utf-8');
  const MAX_EOCD_SEARCH = 0xffff + 22;
  // Hard ceilings on decompressed data. They are checked both against the
  // declared size and while streaming so a crafted archive cannot make us
  // allocate more than this (nor lie about its size).
  const CHAT_LIMIT = 1024 * 1024 * 1024;       // 1 GiB transcript
  const MEDIA_LIMIT = 512 * 1024 * 1024;       // 512 MiB one attachment
  // Attachment extensions WhatsApp actually exports. The Blob gets a real
  // MIME type so <img>/<video>/<audio> and download chips see the right kind
  // of file instead of an untyped byte stream.
  const MIME = {
    jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif',
    webp: 'image/webp', heic: 'image/heic', bmp: 'image/bmp', avif: 'image/avif',
    mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm',
    m4v: 'video/x-m4v', '3gp': 'video/3gpp', avi: 'video/x-msvideo',
    mkv: 'video/x-matroska',
    opus: 'audio/ogg', mp3: 'audio/mpeg', aac: 'audio/aac', wav: 'audio/wav',
    m4a: 'audio/mp4', ogg: 'audio/ogg', amr: 'audio/amr',
    pdf: 'application/pdf', vcf: 'text/vcard', txt: 'text/plain',
    json: 'application/json',
  };
  function mimeFor(name) {
    const base = String(name).split('/').pop();
    const dot = base.lastIndexOf('.');
    const ext = dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
    return MIME[ext] || 'application/octet-stream';
  }
  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      t[n] = c >>> 0;
    }
    return t;
  })();
  function crc32Update(crc, bytes) {
    for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    return crc;
  }

  function u64(dv, off) {
    // ZIP64 sizes are within Number.MAX_SAFE_INTEGER for any real archive
    const lo = dv.getUint32(off, true);
    const hi = dv.getUint32(off + 4, true);
    return hi * 0x100000000 + lo;
  }

  function readExtra(extra, need) {
    // need: {usize, csize, offset, disk} — flags for fields that overflowed
    const out = {};
    const dv = new DataView(extra.buffer, extra.byteOffset, extra.byteLength);
    let p = 0;
    while (p + 4 <= dv.byteLength) {
      const id = dv.getUint16(p, true);
      const size = dv.getUint16(p + 2, true);
      const start = p + 4;
      if (start + size > dv.byteLength) break;
      if (id === 0x0001) {
        let q = start;
        const take = (n) => {
          if (q + n > start + size) return null;
          const v = n === 8 ? u64(dv, q) : dv.getUint32(q, true);
          q += n;
          return v;
        };
        if (need.usize) { const v = take(8); if (v != null) out.usize = v; }
        if (need.csize) { const v = take(8); if (v != null) out.csize = v; }
        if (need.offset) { const v = take(8); if (v != null) out.offset = v; }
        if (need.disk) { const v = take(4); if (v != null) out.disk = v; }
        return out;
      }
      p = start + size;
    }
    return out;
  }

  function findEocd(tail) {
    const dv = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
    for (let p = dv.byteLength - 22; p >= 0; p--) {
      if (dv.getUint32(p, true) === SIG_EOCD) {
        const commentLen = dv.getUint16(p + 20, true);
        if (p + 22 + commentLen <= dv.byteLength) return p;
      }
    }
    return -1;
  }

  async function open(file) {
    const size = file.size;
    if (size < 22) throw new Error('Not a valid .zip archive (too small).');
    const tailStart = Math.max(0, size - MAX_EOCD_SEARCH);
    const tail = new Uint8Array(await file.slice(tailStart, size).arrayBuffer());
    const eocdAt = findEocd(tail);
    if (eocdAt < 0) throw new Error('Not a valid .zip archive (no end-of-central-directory record).');
    const edv = new DataView(tail.buffer, tail.byteOffset + eocdAt, tail.byteLength - eocdAt);

    let totalEntries = edv.getUint16(10, true);
    let cdSize = edv.getUint32(12, true);
    let cdOffset = edv.getUint32(16, true);

    if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
      // ZIP64: the locator sits immediately before the classic EOCD
      const locAbs = tailStart + eocdAt - 20;
      if (locAbs >= 0) {
        const loc = new Uint8Array(await file.slice(locAbs, locAbs + 20).arrayBuffer());
        const ldv = new DataView(loc.buffer);
        if (ldv.getUint32(0, true) === SIG_EOCD64_LOC) {
          const z64Off = u64(ldv, 8);
          const z = new Uint8Array(await file.slice(z64Off, z64Off + 56).arrayBuffer());
          const zdv = new DataView(z.buffer);
          if (zdv.getUint32(0, true) === SIG_EOCD64) {
            totalEntries = u64(zdv, 32);
            cdSize = u64(zdv, 40);
            cdOffset = u64(zdv, 48);
          }
        }
      }
    }

    if (!Number.isSafeInteger(cdOffset) || !Number.isSafeInteger(cdSize) ||
        cdOffset < 0 || cdSize < 0 || cdOffset + cdSize > size) {
      throw new Error('Corrupt .zip archive (central directory is out of range).');
    }
    const cd = new Uint8Array(await file.slice(cdOffset, cdOffset + cdSize).arrayBuffer());
    const dv = new DataView(cd.buffer, cd.byteOffset, cd.byteLength);
    const entries = [];
    const byPath = new Map();
    let p = 0;
    while (p + 46 <= dv.byteLength && entries.length < totalEntries) {
      if (dv.getUint32(p, true) !== SIG_CENTRAL) break;
      const flags = dv.getUint16(p + 8, true);
      const method = dv.getUint16(p + 10, true);
      const crc = dv.getUint32(p + 16, true);
      let csize = dv.getUint32(p + 20, true);
      let usize = dv.getUint32(p + 24, true);
      const nameLen = dv.getUint16(p + 28, true);
      const extraLen = dv.getUint16(p + 30, true);
      const commentLen = dv.getUint16(p + 32, true);
      const diskStart = dv.getUint16(p + 34, true);
      const external = dv.getUint32(p + 38, true);
      let offset = dv.getUint32(p + 42, true);
      const nameStart = p + 46;
      const extraStart = nameStart + nameLen;
      const next = extraStart + extraLen + commentLen;
      if (next > dv.byteLength) break;

      const nameBytes = cd.subarray(nameStart, extraStart);
      const path = utf8.decode(nameBytes).replace(/\\/g, '/');

      const need = {
        usize: usize === 0xffffffff,
        csize: csize === 0xffffffff,
        offset: offset === 0xffffffff,
        disk: diskStart === 0xffff,
      };
      if (need.usize || need.csize || need.offset || need.disk) {
        const z = readExtra(cd.subarray(extraStart, extraStart + extraLen), need);
        if (z.usize != null) usize = z.usize;
        if (z.csize != null) csize = z.csize;
        if (z.offset != null) offset = z.offset;
      }

      const unixMode = (external >>> 16) & 0xf000;
      const dir = path.endsWith('/') || unixMode === 0x4000;
      if (!dir) {
        if (!Number.isSafeInteger(usize) || usize < 0) {
          throw new Error('Corrupt .zip archive: invalid uncompressed size for ' + path);
        }
        if (usize > CHAT_LIMIT) {
          throw new Error('ZIP entry "' + path + '" declares an uncompressed size above the 1 GiB limit.');
        }
      }
      const entry = {
        path, dir, flags, method, crc, csize, usize, offset,
        encrypted: !!(flags & 1),
      };
      entries.push(entry);
      if (!byPath.has(path)) byPath.set(path, entry);
      p = next;
    }
    if (!entries.length) throw new Error('This .zip archive has no entries.');
    return new ZipReader(file, entries, byPath);
  }

  class ZipReader {
    constructor(file, entries, byPath) {
      this.file = file;
      this.entries = entries;
      this.byPath = byPath;
    }

    forEach(cb) {
      for (const e of this.entries) cb(e.path, e);
    }

    get(path) { return this.byPath.get(path) || null; }

    async _dataBlob(entry) {
      if (entry.encrypted) throw new Error('Encrypted .zip entries are not supported: ' + entry.path);
      if (entry.offset + 30 > this.file.size) throw new Error('Truncated .zip entry: ' + entry.path);
      const lh = new Uint8Array(await this.file.slice(entry.offset, entry.offset + 30).arrayBuffer());
      if (lh.length < 30) throw new Error('Truncated .zip entry: ' + entry.path);
      const ldv = new DataView(lh.buffer);
      if (ldv.getUint32(0, true) !== SIG_LOCAL) throw new Error('Corrupt .zip local header: ' + entry.path);
      const nameLen = ldv.getUint16(26, true);
      const extraLen = ldv.getUint16(28, true);
      const start = entry.offset + 30 + nameLen + extraLen;
      const end = start + entry.csize;
      if (!Number.isSafeInteger(end) || end > this.file.size) {
        throw new Error('Truncated .zip entry data: ' + entry.path);
      }
      return this.file.slice(start, end);
    }

    async _consume(entry, limit, verifyCrc) {
      if (entry.usize > limit) {
        throw new Error('ZIP entry "' + entry.path + '" exceeds the ' +
          (limit === CHAT_LIMIT ? '1 GiB chat text' : '512 MiB media') + ' limit.');
      }
      const raw = await this._dataBlob(entry);
      let stream;
      if (entry.method === 0) stream = raw.stream();
      else if (entry.method === 8) {
        if (typeof DecompressionStream === 'undefined') {
          throw new Error('This browser lacks DecompressionStream("deflate-raw"). Use a current Chrome, Edge, Firefox or Safari.');
        }
        stream = raw.stream().pipeThrough(new DecompressionStream('deflate-raw'));
      } else {
        throw new Error('Unsupported .zip compression method ' + entry.method + ' for ' + entry.path);
      }
      // Read through a reader rather than Response(stream) so our own
      // limit / size / CRC errors keep their message instead of being
      // flattened into a generic "Failed to fetch".
      const reader = stream.getReader();
      const chunks = [];
      let total = 0;
      let crc = 0xFFFFFFFF;
      const limitName = limit === CHAT_LIMIT ? '1 GiB' : '512 MiB';
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value || !value.byteLength) continue;
          total += value.byteLength;
          if (total > limit) {
            await reader.cancel().catch(() => {});
            throw new Error('Uncompressed data in "' + entry.path + '" exceeds the ' +
              limitName + ' limit.');
          }
          if (verifyCrc) crc = crc32Update(crc, value);
          chunks.push(value);
        }
      } finally {
        try { reader.releaseLock(); } catch (_) { /* already released */ }
      }
      if (total !== entry.usize) {
        throw new Error('Uncompressed size mismatch for "' + entry.path +
          '" (declared ' + entry.usize + ' bytes, got ' + total + ').');
      }
      if (verifyCrc) {
        const actual = (crc ^ 0xFFFFFFFF) >>> 0;
        if (actual !== entry.crc) {
          throw new Error('CRC-32 mismatch for "' + entry.path + '".');
        }
      }
      return chunks;
    }

    /** Decompress an entry into a Blob (browser-managed, off-heap). */
    async blob(path, limit = MEDIA_LIMIT) {
      const entry = typeof path === 'string' ? this.get(path) : path;
      if (!entry) throw new Error('Missing file in archive: ' + path);
      if (entry.dir) throw new Error('ZIP entry is a directory: ' + entry.path);
      // Media styles are decoded to a Blob; they still must obey the limit
      // and the size declared in the central directory.
      return new Blob(await this._consume(entry, limit, false), { type: mimeFor(entry.path) });
    }

    async text(path) {
      const entry = typeof path === 'string' ? this.get(path) : path;
      if (!entry) throw new Error('Missing file in archive: ' + path);
      if (entry.dir) throw new Error('ZIP entry is a directory: ' + entry.path);
      return new Blob(await this._consume(entry, CHAT_LIMIT, true)).text();
    }
  }

  const api = { open, limits: { chat: CHAT_LIMIT, media: MEDIA_LIMIT }, mimeFor };
  return api;
})();
