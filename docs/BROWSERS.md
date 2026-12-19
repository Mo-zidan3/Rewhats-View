# Browser support, minimum releases and known limitations

Rewhats View is a single static HTML file: HTML + CSS + JavaScript +
WebAssembly. Nothing is fetched at runtime (CSP `default-src 'none'`).

## Minimum browser releases

The hard runtime dependency is the Compression Streams API with the raw
deflate format, used to inflate media inside WhatsApp `.zip` exports:

```js
new DecompressionStream('deflate-raw')
```

| Engine | Minimum | Notes |
|---|---|---|
| Chromium (Chrome, Edge, Opera, Brave) | **111+** | 111 covers `color-mix()`; `DecompressionStream('deflate-raw')` and `:has()` are available earlier. |
| Firefox | **121+** | 121 is where `:has()` shipped; `DecompressionStream('deflate-raw')` works from 113. |
| WebKit / Safari (macOS, iPadOS, iOS) | **16.4+** | `DecompressionStream('deflate-raw')` shipped in 16.4. iOS/iPadOS 16.4 and macOS Ventura 13.3 or newer. |

Also required: WebAssembly, `Blob`/`URL.createObjectURL`, `Element.replaceChildren`,
and ES2020 syntax. Internet Explorer and pre-Chromium Edge are not supported.

A raw `_chat.txt` transcript, and ZIP media stored without compression
(method 0), still work in browsers that lack `DecompressionStream`; a deflated
archive in such a browser stops with a clear message on the landing screen
instead of failing silently. If WebAssembly cannot start (blocked by policy or
corrupt), the app shows a reload message, disables the file input, and leaves
the UI un-initialised.

## Tested matrix

Playwright 1.66 (`playwright.config.cjs`) runs `tests/e2e/matrix.spec.cjs`
against five projects:

| Project | Engine | Profile |
|---|---|---|
| `chromium` | Chromium **160.0.8195.19** | Desktop Chrome |
| `firefox` | Firefox **162.0** | Desktop Firefox |
| `webkit` | WebKit **27.2** | Desktop Safari |
| `pixel-7` | Chromium | Pixel 7 (412×915, touch, DPR 2.625) |
| `iphone-14` | WebKit | iPhone 14 (390×844, touch, DPR 3) |

The matrix runs two scenarios per project — offline user flows (boot, picker,
chat, menu, whole-bubble redaction, Hide identities, search) and a responsive
audit at **360×740**, **390×844** and **820×1180** — for 10 passing tests. The
audit verifies:

- no horizontal overflow of the landing page, picker, chat, menu, search panel,
  jump-to-date popover, banner or floating redaction button;
- every interactive control is at least **44×44 CSS px** (header icon buttons,
  menu items, sender rows, Continue/Start over, search field/clear/nav buttons,
  jump-to-date field/button, scroll-to-bottom, lightbox close, redaction
  floating button, details summary);
- the sender picker, chat, menu, redaction (whole bubble + partial selection
  through the floating button), search and jump-to-date popover are usable at
  each size.

The deeper offline suite (`tests/e2e/run.cjs`, 349 assertions) runs on
Chromium: static single-file/CSP checks, iOS/Android/raw transcripts, hostile
fixture, crafted ZIP limits/CRC, format 1 redaction persistence and import
rejection, Hide identities across groups, 1:1 and Arabic chats (DOM, title,
search, print/PDF, localStorage, export), reload persistence, 4-up print/PDF,
and the full fixture matrix.

```bash
npm ci
npx playwright install chromium firefox webkit
npm run test:e2e        # deep offline Chromium suite
npm run test:matrix     # chromium / firefox / webkit / pixel-7 / iphone-14
```

## Browser limitations and degraded paths

### Media codecs and formats

- Images decode through the browser's own image decoders. HEIC/AVIF support
  varies (HEIC is not decodable in Chrome/Firefox on all platforms). PDFs and
  vCards are deliberately **download chips**, not embedded viewers.
- Audio/video playback codecs depend on the browser and OS. WhatsApp MP4
  (H.264/AAC) and OGG/Opus play where the browser supports those codecs;
  WebKit/iPhone support is governed by the OS.
- If an image, video or audio element fails to load/decode, Rewhats View
  replaces it with a **download chip** listing the filename and the reason
  (`Image failed to load · click to download`, etc.). The original bytes remain
  available through the blob URL so the attachment can still be saved.
- Autoplay is never attempted; audio/video need a tap to play.
- Lazy media mounts only near the viewport and cached blob URLs are capped at
  600 entries (oldest unused URLs are revoked). Scrolling far and back
  re-creates them.

### Printing

- Printing uses the browser's `window.print()` dialog. The 4-up packer lays out
  A4 sheets; choose A4 paper, enable **background graphics** for the WhatsApp
  colours, and disable browser headers/footers for an exact layout. On mobile
  browsers the print/PDF dialog may expose fewer options.
- Text selection/extraction of the resulting PDF depends on the browser's print
  engine. Redacted and masked content is never placed in the print DOM, so it
  cannot leak into the print output regardless of the print engine.
- Very large chats print proportionally slower and need more memory; printing
  is progressive with progress and Cancel.

### Files and downloads

- Desktop Chrome/Edge/Firefox/Safari can open `file://dist/rewhats-view.html`
  directly. Drag-and-drop is desktop-only; mobile uses the file picker.
- Some Android file managers and iOS Files/Quick Look previews do not execute
  JavaScript or WebAssembly for local HTML files. Open the file in a real
  browser tab (or use the hosted HTTPS page) in that case.
- "Export redactions" and download chips use `<a download>`. On iOS Safari this
  may open a share sheet or a new tab instead of saving directly; use the
  share/save action. Import uses the JSON file picker.
- `localStorage` is a best-effort per-chat cache. Private browsing, storage
  disabled by policy, quota limits, or clearing site data can remove it. Keep
  the exported `.json` redaction file as the durable backup. The theme
  preference and identity flags/aliases are also stored in `localStorage`
  (`rewhatsview-theme`, `rewhatsview-identity|<chatKey>`).

### Memory and size limits

- The ZIP reader rejects an uncompressed transcript above **1 GiB** and any
  single media entry above **512 MiB**, validates declared sizes while
  streaming and checks the transcript's CRC-32. These are hard safety ceilings,
  not a promise that a phone can hold that much data; the chat text, search
  index and all currently rendered rows live in the tab's memory.
- Virtual scrolling bounds the DOM to a sliding window (and trims to at most
  ~700 rows), so a large message count does not mean a large DOM.
- A browser tab can still be closed or fail to allocate on an exceptionally
  large archive. Use a desktop browser for multi-hundred-megabyte exports.

### Redaction and identity-hiding guarantees

- Partial and whole-message redactions are applied before formatting/rendering;
  the hidden text is not in the DOM. Whole-media redaction never creates an
  object URL or exposes the filename, alt text, title or download attribute.
- Search, export, localStorage and print use the same offset model (format 1,
  UTF-16 offsets into the sanitised raw message), so redacted text does not
  come back through any of those paths.
- With Hide identities active, real participant names and phone numbers are
  replaced in bubbles, sender labels, avatars/initials, system notices,
  `@mentions`, search, localStorage, exported redactions, print DOM/PDF and the
  chat title. Raw names/numbers can still exist in memory and in the original
  archive; free-text first names that are not parsed sender names are not
  guessed. See [REDACTION.md](REDACTION.md).
- The parser strips private-use characters, ASCII controls (except newline and
  tab), bidi overrides U+202D/U+202E and non-characters U+FFFE/U+FFFF from text
  and sender names so sentinel input cannot shift redaction offsets.
- The original export file is never modified; redaction and identity masking
  affect this viewer's display, search, print and exported JSON only.
- On touch devices, select text in Redact mode and tap the floating
  **Redact selection** button; on pointer devices a drag selection is committed
  on release. The floating button is hidden when there is no valid selection.

### Network and CSP

- There is no network code and the CSP forbids connections
  (`default-src 'none'`, no `connect-src`). WASM is instantiated synchronously
  from inlined bytes; no `fetch` or streaming compilation is used.
- `img-src`/`media-src` allow `blob:` and `data:` only, for in-memory
  attachments.
