# Rewhats View

**A single, self-contained HTML file that opens an exported WhatsApp chat in a
WhatsApp Web–style interface — offline, private, and powered by a Rust core
compiled to WebAssembly.**

Drop a WhatsApp `.zip` (or a bare `_chat.txt`), choose which sender is you, and
read from the newest message. Very large chats stay responsive thanks to
virtual scrolling and lazy streaming media. Redaction blanks out sensitive
content, and Hide identities replaces participant names and phone numbers with
aliases across the whole interface.

> **Disclaimer:** Rewhats View is an independent, unofficial viewer and is
> **not affiliated with, endorsed by, or sponsored by WhatsApp, Meta Platforms,
> Inc., or any of their affiliates**. “WhatsApp” is a trademark of its
> respective owner and is used only to describe the chat export format this
> viewer reads.

<p align="center">
  <img src="docs/screenshots/chat-light.png" alt="Rewhats View showing a synthetic WhatsApp chat in the WhatsApp Web style" width="900">
</p>

**One file. No install. No server. No network.** Open the
[live app](https://mo-zidan3.github.io/Rewhats-View/), or
[Download offline copy](https://mo-zidan3.github.io/Rewhats-View/rewhats-view.html)
and open it in a current Chrome, Edge, Firefox, or Safari. Minimum browser
releases, the tested browser/device matrix and known limitations are documented
in [docs/BROWSERS.md](docs/BROWSERS.md).

---

## Highlights

- **Rust parser in WebAssembly** — iPhone and Android export formats, 12/24-hour
  clocks, automatic format and date-order (D/M/Y vs M/D/Y) detection, multiline
  messages, system notices, deleted messages, calls, and attachments
  (`<attached: …>`, `… (file attached)`, `<Media omitted>`).
- **Arabic-aware search** — searching `احمد` also finds `أحمـــد`, `أَحْمَد`,
  `احمد`, etc. (hamza carriers, tashkeel, tatweel, `ى/ي`, `ة/ه` are folded),
  with results ranked around your current reading position, `Enter` /
  `Shift+Enter` navigation, highlighting of the **original** glyphs, and
  matches in message text, file names, and placeholders. While identities are
  hidden, search runs over masked text and never matches or echoes real names
  or phone numbers.
- **WhatsApp Web look** — doodle wallpaper, bubble tails, grouped consecutive
  messages, sender colours in group chats, blue double ticks, big emoji, RTL
  Arabic text, WhatsApp formatting (`*bold*`, `_italic_`, `~strike~`,
  ` ```mono``` ` and links), light/dark themes.
- **Large chats stay smooth** — the chat is a sliding window over the parsed
  message array (opens at the newest messages, loads older ones as you scroll
  up, trims distant rows), with a floating date chip, jump-to-date, and a
  jump-to-latest button.
- **Streaming ZIP reader** — no JSZip, no third-party JS. A small built-in
  reader reads the central directory (including ZIP64), slices entries out of
  your `File` on demand, and inflates deflate entries with the browser's
  `DecompressionStream('deflate-raw')`. Images, video, audio, PDFs and contact
  cards are mounted lazily near the viewport and cached up to 600 entries.
- **Redaction** — in Redact mode click a bubble or attachment to black it out
  wholly, or drag-select text to black out just that slice. The state lives in
  the WASM core, is cached per chat in `localStorage`, and can be exported as a
  small JSON file (format 1, offsets only — no message text) and imported on
  another device.
- **Hide identities** — mask every participant name with editable `Person N`
  aliases (per sender index), hide the chat/print title behind `Chat` or a
  custom label, and optionally mask phone-number sequences with `█`. Applies to
  bubbles, avatars/initials, system messages, `@mentions`, search, print/PDF
  and `document.title`; nothing real is persisted to `localStorage` or exports.
- **Progressive 4-up print packer** — lays out 4 A4 quadrants per sheet with
  year separators (two blank sheets between year groups), progress indicator,
  cancel, a time estimate, and exact reading-position restoration on exit.
  Redactions and hidden identities are honoured in print.
- **Strictly offline by construction** — no CDN, web fonts, analytics, or
  network calls; a strict Content-Security-Policy meta tag (`default-src
  'none'`, with no outbound-connection permission) and a Playwright test that
  fails on any non-`file:`/`blob:`/`data:` request.

## Screenshots

All screenshots are produced from the generator's **synthetic** fixtures
(`target/fixtures/synthetic-*.zip`, built by `cargo xtask fixtures`) — no real
chat data.

| | |
|---|---|
| ![Landing page](docs/screenshots/landing.png) Landing page | ![Search with Arabic folding](docs/screenshots/search.png) Search: `احمد` finds `أَحْمَد` |
| ![Redaction mode](docs/screenshots/redaction.png) Whole-bubble, partial-text and media redaction | ![Dark mode](docs/screenshots/chat-dark.png) Dark theme |
| ![4-up print layout](docs/screenshots/print.png) 4-up A4 print packer | |

## Use it

1. Export a chat from WhatsApp:
   - **iPhone:** open the chat → tap the contact/group name → scroll down →
     **Export Chat** → **Attach Media** → save the `.zip`.
   - **Android:** open the chat → menu **⋮** → **More** → **Export chat** →
     **Include Media** → save the `.zip`.
   - You can also drop a raw `_chat.txt` without media.
2. Open the [live app](https://mo-zidan3.github.io/Rewhats-View/), or
   [Download offline copy](https://mo-zidan3.github.io/Rewhats-View/rewhats-view.html)
   and open it in a current browser (it runs offline from `file://`).
3. Drop the `.zip` (or `.txt`) onto the landing page. Rewhats View detects
   iPhone vs Android, 12/24-hour clock, and date order, then asks which sender
   is you. Pick a name and **Continue**.
4. The chat opens on the **newest message**. Use the menu to enter Redact mode,
   toggle **Hide identities** / **Mask phone numbers**, edit aliases and the
   custom hidden chat label, print, or export/import redactions.

| Shortcut | Action |
|---|---|
| `Ctrl+F` / `Cmd+F` | Open search |
| `Enter` / `Shift+Enter` | Next / previous result |
| `Esc` | Close search, lightbox or menus |
| `R` | Redact the current text selection (in Redact mode) |

## Privacy & offline guarantees

- The archive is read locally in your browser; the parser, search index,
  redaction and identity models run in embedded WebAssembly. **Nothing is
  uploaded anywhere.**
- The app makes no network requests and runs no server; the single file loads
  no external resources. Its WebAssembly is instantiated synchronously from
  the inlined bytes (the wasm-bindgen glue's unused async loader is never
  called). The CSP meta tag is:
  `default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'unsafe-inline'; img-src blob: data:; media-src blob: data:; base-uri 'none'; form-action 'none'`.
- The only persisted browser data is:
  - `rewhatsview-theme` (light/dark preference);
  - `rewhatsview-redactions|<chatKey>` (offset-only redactions for that chat);
  - `rewhatsview-identity|<chatKey>` (flags, optional label and sender-indexed
    aliases only — never real names or phone numbers).
- When a chat opens, stale picker/busy/overlay DOM text is cleared; search
  status never echoes the typed query.
- You can still open links that exist in a chat as normal links
  (`target="_blank"` with `rel="noopener noreferrer"`), but Rewhats View itself
  never fetches anything.
- Never publish real chat exports, media, or personal data. See
  [SECURITY.md](SECURITY.md) and [CONTRIBUTING.md](CONTRIBUTING.md).

## Redaction files

**Export redactions** (menu → Export redactions) downloads a pretty-printed
JSON file; **Import redactions** restores it. Files use the single format 1 and
contain **only offsets — no message text and no attachment names**:

```json
{
  "format": 1,
  "chatKey": "e3f1…",
  "savedAt": "2026-12-18T12:00:00.000Z",
  "wholeContent": [247],
  "wholeMedia": [243],
  "partial": [
    { "idx": 236, "ranges": [[9, 16]] }
  ]
}
```

- `wholeContent`: message indices whose whole text bubble is replaced by a
  fixed-length (24-block) placeholder.
- `wholeMedia`: message indices whose attachment is replaced by a plain box —
  no filename, thumbnail or object URL is created.
- `partial`: message indices with UTF-16 `[start, end)` ranges into the sanitised
  raw message text. Ranges are applied before formatting/rendering, so hidden
  text never enters the DOM.
- `chatKey`: identifies the chat (file name, message count, first/last date);
  the local cache uses it, and importing works regardless of the current cache.
- Any other format value, missing `format`, free-text substring fields or
  malformed JSON are rejected with a toast and leave existing redactions
  intact. Exports never contain text fields.
- See [docs/REDACTION.md](docs/REDACTION.md) for the full model, sanitisation
  rules and Hide identities coverage/non-coverage (including the caveat that
  free-text first names in prose are not auto-detected).

## Build from source

Prerequisites:

- Rust (stable, MSRV **1.81**) and the `wasm32-unknown-unknown` target:
  `rustup target add wasm32-unknown-unknown`
- `wasm-bindgen` CLI `0.2.130` (matching the crate entry in `Cargo.lock`):
  `cargo install wasm-bindgen-cli --version 0.2.130 --locked`
- `wasm-opt` from [Binaryen](https://github.com/WebAssembly/binaryen) on `PATH`
  (or pass `--no-opt`)
- Node.js 20+ for the end-to-end tests

```bash
# 1. Generate the deterministic synthetic fixtures (seed 42) -> target/fixtures
cargo xtask fixtures

# 2. Build -> dist/rewhats-view.html  (cargo build + wasm-bindgen + wasm-opt + inline; not committed)
cargo xtask build

# Equivalent alias configured in .cargo/config.toml:
#   cargo xtask = cargo run --quiet --package xtask --
# Options: --debug (fast, unoptimised wasm), --no-opt (skip wasm-opt),
#          --no-wasm (re-inline the UI using the existing wasm output)

# 3. Rust tests (unit, golden parser, fixture parse, fuzz, xtask)
cargo test --workspace

# 4. Lint / format / supply chain
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo +1.81.0 test --workspace
cargo audit
cargo deny check

# 5. Browser E2E (headless Chromium, offline context, loads file://dist/rewhats-view.html)
npm ci
npx playwright install chromium firefox webkit
npm run test:e2e
npm run test:matrix   # chromium/firefox/webkit + Pixel 7/iPhone 14 projects

# 6. Refresh README screenshots (synthetic data only)
npm run screenshots
```

The build is driven by `crates/xtask` (no shell/PowerShell scripts needed).
`dist/` is a build artifact and is not committed. The Pages workflow builds the
app and publishes `dist/rewhats-view.html` as both `index.html` and
`rewhats-view.html` (plus `.nojekyll`) at
[https://mo-zidan3.github.io/Rewhats-View/](https://mo-zidan3.github.io/Rewhats-View/).
The current build output is **`dist/rewhats-view.html`**, containing the WASM
module (base64-inlined), the wasm-bindgen glue, all CSS and all JS.

## Tests

- **Rust:** 71 tests — 40 unit tests across `crates/core`, 22 golden parser
  tests, 4 fixture parse tests, 4 deterministic parser-fuzz tests and 1 xtask
  test. CI also runs `cargo fmt --check`, `clippy -D warnings`, the full suite
  on MSRV Rust 1.81, `cargo audit` and `cargo deny check`.
- **E2E:** `tests/e2e/run.cjs` runs 349 assertions against the built
  `dist/rewhats-view.html` in an **offline** Chromium context: static
  single-file/CSP checks; iOS M/D/Y, Android D/M/Y and iOS D/M/Y archives; a
  raw `_chat.txt`; formatting, links, big emoji, multiline,
  system/call/deleted rows; lazy streaming media; virtual scrolling; Arabic
  search folding and highlighting; offset-based format 1 redaction
  (whole/partial/media), import rejection of wrong formats, localStorage
  restore after reload, export → clear → import; 4-up print packing and exit;
  Hide identities across groups, 1:1 and Arabic chats (DOM, title, search
  status, print DOM/PDF text layer, localStorage, exported JSON, reload,
  custom aliases/label, phone toggle, partial redaction on masked text);
  sanitized sentinel offsets; hostile DOM fixture; crafted ZIP limits/CRC;
  unreadable-media download chips; WASM failure containment; jump-to-date;
  theme; hide images; reset. It asserts **zero external requests, zero console
  errors, zero page errors**, and all 248 messages per fixture parse.
- **Browser/mobile matrix:** `npm run test:matrix` (Playwright) runs 10 tests
  (two scenarios × five projects) covering user-facing flows and 360×740 /
  390×844 / 820×1180 touch-target and overflow audits across Chromium,
  Firefox, WebKit, Pixel 7 and iPhone 14 projects.
- Fixtures contain 248 messages each (240 generated + 8 anchor messages) in
  Arabic and English, for both export formats, plus a 7-message 1:1 chat and a
  hostile fixture. `docs/PERF.md` records the reproducible 200,000-message
  benchmark.

## Project layout

```
crates/core     Pure Rust core: parser, date order, Arabic normalisation, search,
                redaction model, identity masking, minimal JSON (no dependencies,
                no I/O) + tests
crates/wasm     Thin wasm-bindgen layer exposing Core.* to the page
crates/xtask    One-command build driver and single-file HTML inliner
tools/genchat   Deterministic synthetic chat/fixture generator
ui/             HTML shell, CSS modules, JS modules (zip, core, view, features,
                print, boot)
tests/e2e       Playwright E2E test, browser matrix, perf and screenshot helpers
target/fixtures Generated synthetic archives and transcripts (not committed)
dist/           Build output (generated by `cargo xtask build`, not committed)
docs/           REDACTION.md, BROWSERS.md, PERF.md and synthetic screenshots
```

## License

[MIT](LICENSE) © 2026 Mo Zidan (https://github.com/Mo-zidan3).

Rewhats View · Original developer: Mo Zidan · github.com/Mo-zidan3 · MIT

## Original developer

Original developer: Mo Zidan (https://github.com/Mo-zidan3). If you fork, modify,
redistribute or build on this project, you must keep the LICENSE copyright line
and the NOTICE file, and credit the original developer in your README and in
your About screen.

---

<div dir="rtl">

## بالعربية

**Rewhats View** هو **ملف HTML واحد** ([التطبيق المباشر](https://mo-zidan3.github.io/Rewhats-View/)
أو [تنزيل نسخة للعمل دون إنترنت](https://mo-zidan3.github.io/Rewhats-View/rewhats-view.html))
يفتح محادثة واتساب المصدَّرة بواجهة على نمط واتساب ويب، ويعمل محلياً بالكامل
وبخصوصية تامة، مع قلب مكتوب بلغة **Rust** يعمل داخل المتصفح عبر **WebAssembly**.

أسقط ملف `.zip` المصدَّر من واتساب (أو ملف `_chat.txt` نصّي فقط)، واختر من تكون
أنت من المرسلين، ثم اقرأ من أحدث رسالة. تبقى المحادثات الكبيرة سريعة بفضل
التمرير الافتراضي والوسائط المتدفّقة الكسولة. يتيح الحجب (Redaction) إخفاء
المحتوى الحسّاس، ويتيح «إخفاء الهويات» استبدال أسماء المشاركين وأرقام الهواتف
بأسماء مستعارة في كل الواجهة.

> **إخلاء المسؤولية:** Rewhats View أداة مستقلة وغير رسمية لعرض المحادثات
> المصدَّرة، وليست تابعة لواتساب أو Meta Platforms, Inc. ولا معتمدة أو مدعومة
> منها. «واتساب» علامة تجارية مسجَّلة لأصحابها وتُذكر هنا فقط للإشارة إلى صيغة
> التصدير التي يقرأها العارض.

**ملف واحد. بلا تثبيت. بلا سيرفر. بلا شبكة.** افتح
[التطبيق المباشر](https://mo-zidan3.github.io/Rewhats-View/)، أو
[نزّل نسخة للعمل دون إنترنت](https://mo-zidan3.github.io/Rewhats-View/rewhats-view.html)
وافتحها في متصفح حديث (Chrome أو Edge أو Firefox أو Safari). الحدود الدنيا
للمتصفحات ومصفوفة الاختبار وقائمة القيود موثّقة في
[docs/BROWSERS.md](docs/BROWSERS.md).

### المزايا

- **محلّل Rust/WASM:** يدعم تصدير الآيفون والأندرويد، بنظام 12 أو 24 ساعة،
  ويكتشف الصيغة وترتيب التاريخ (يوم/شهر أو شهر/يوم) تلقائياً، مع الرسائل
  المتعددة الأسطر والملاحظات النظامية والرسائل المحذوفة والمكالمات والمرفقات
  (`<attached: …>` و`… (file attached)` و`<Media omitted>`).
- **بحث عربي ذكي:** البحث عن «احمد» يجد أيضاً «أحمد» و«أحمـــد» و«أَحْمَد»
  (تجاهل الهمزات والحركات والتطويل وتوحيد ى/ي وة/ه)، والتمييز يلفّ النص
  الأصلي كما كُتب. يشمل البحث النصوص وأسماء الملفات والملاحظات. وعند إخفاء
  الهويات يجري البحث على النص المُقنَّع فلا يطابق الأسماء أو الأرقام الحقيقية
  ولا يعرضها في شريط النتائج.
- **واجهة واتساب ويب:** خلفية بنقوش، فقاعات بذيول، تجميع الرسائل المتتالية،
  ألوان المرسلين في المجموعات، علامات ✓✓ الزرقاء، الإيموجي الكبير، النصوص
  العربية RTL، تنسيقات واتساب (`*عريض*` و`_مائل_` و`~يتوسطه خط~` و
  ` ```أحادي``` ` والروابط)، والوضع الليلي/النهاري.
- **المحادثات الكبيرة سلسة:** نافذة عرض منزلقة على قائمة الرسائل (تفتح على
  الأحدث، وتحمّل الأقدم عند التمرير للأعلى، وتقتطع الصفوف البعيدة)، مع شريحة
  تاريخ عائمة والانتقال إلى تاريخ محدد وزر القفز إلى الأحدث.
- **قارئ ZIP متدفّق:** لا JSZip ولا مكتبات خارجية؛ يقرأ الفهرس المركزي (مع
  ZIP64) ويستخرج كل عنصر عند الطلب من ملفك مباشرة عبر
  `DecompressionStream('deflate-raw')`، وتُحمَّل الوسائط (صور، فيديو، صوت، PDF،
  جهات اتصال) بشكل كسول قرب موضع العرض مع ذاكرة مؤقتة تصل إلى 600 عنصر.
- **الحجب (Redaction):** في وضع الحجب انقر فقاعة أو مرفقاً لاسوداده بالكامل،
  أو حدّد نصاً لاسوداد ذلك الجزء فقط. تُحفظ الحالة في نواة WASM وتُخزَّن محلياً
  لكل محادثة في `localStorage`، ويمكن تصديرها كملف JSON صغير (الصيغة 1،
  إحداثيات فقط بلا أي نصوص) واستيرادها على جهاز آخر.
- **إخفاء الهويات:** استبدال أسماء المشاركين بأسماء مستعارة قابلة للتحرير
  (`Person 1` فما بعد، لكل مرسل بترتيب فهرسه)، وإخفاء عنوان المحادثة/الطباعة
  بعنوان «Chat» أو عنوان مخصص، مع خيار مستقل لقناع أرقام الهواتف بـ `█`.
  يُطبَّق ذلك على الفقاعات والصور الرمزية والأحرف الأولى والملاحظات النظامية
  والإشارات `@` والبحث والطباعة/PDF وعنوان المستند؛ ولا تُحفظ أسماء أو أرقام
  حقيقية في `localStorage` أو في ملفات التصدير.
- **طباعة 4-up تدريجية:** أربعة أرباع في ورقة A4 مع فواصل سنوية (ورقتان
  فارغتان بين كل سنتين)، وشريط تقدّم وإلغاء وتقدير زمني، واستعادة دقيقة لموضع
  القراءة عند الخروج، مع احترام الحجب وإخفاء الهويات في الطباعة.
- **دون اتصال بالتصميم:** لا CDN ولا خطوط ويب ولا تحليلات ولا أي طلب شبكة؛
  سياسة أمان المحتوى (CSP) صارمة (`default-src 'none'`) مع اختبار Playwright
  يفشل عند أي طلب لا يبدأ بـ `file:` أو `blob:` أو `data:`.

### لقطات الشاشة

كل اللقطات مولَّدة من بيانات **اصطناعية** ينتجها المولّد
(`target/fixtures/synthetic-*.zip` عبر `cargo xtask fixtures`) — لا بيانات
محادثات حقيقية.

| | |
|---|---|
| ![صفحة البداية](docs/screenshots/landing.png) صفحة البداية | ![بحث مع تطبيع عربي](docs/screenshots/search.png) البحث: `احمد` يجد `أَحْمَد` |
| ![وضع الحجب](docs/screenshots/redaction.png) حجب الفقاعة والنص الجزئي والوسائط | ![الوضع الليلي](docs/screenshots/chat-dark.png) الوضع الليلي |
| ![تخطيط الطباعة 4-up](docs/screenshots/print.png) طباعة A4 بأربعة أرباع | |

### الاستخدام

1. صدّر المحادثة من واتساب:
   - **آيفون:** افتح المحادثة → اضغط اسم الجهة/المجموعة → مرّر للأسفل →
     **Export Chat** → **Attach Media** → احفظ ملف `.zip`.
   - **أندرويد:** افتح المحادثة → القائمة **⋮** → **More** → **Export chat** →
     **Include Media** → احفظ ملف `.zip`.
   - يمكنك أيضاً إسقاط ملف `_chat.txt` نصّي فقط دون وسائط.
2. افتح [التطبيق المباشر](https://mo-zidan3.github.io/Rewhats-View/)، أو
   [نزّل نسخة للعمل دون إنترنت](https://mo-zidan3.github.io/Rewhats-View/rewhats-view.html)
   وافتحها في متصفح حديث (تعمل دون إنترنت من `file://`).
3. اسحب ملف `.zip` (أو `.txt`) إلى الصفحة. يكتشف Rewhats View الآيفون من
   الأندرويد ونظام الساعة وترتيب التاريخ، ثم يسألك من تكون أنت. اختر اسماً
   واضغط **Continue**.
4. تفتح المحادثة على **أحدث رسالة**. استخدم القائمة للدخول إلى وضع الحجب، أو
   تبديل **إخفاء الهويات** / **قناع أرقام الهواتف**، أو تحرير الأسماء المستعارة
   وعنوان المحادثة المخفي، أو الطباعة، أو تصدير/استيراد الحجب.

| الاختصار | الوظيفة |
|---|---|
| `Ctrl+F` / `Cmd+F` | فتح البحث |
| `Enter` / `Shift+Enter` | النتيجة التالية / السابقة |
| `Esc` | إغلاق البحث أو العارض أو القوائم |
| `R` | حجب النص المحدد (في وضع الحجب) |

### الخصوصية والضمانات دون اتصال

- يُقرأ الملف ويُحلَّل محلياً داخل متصفحك؛ المحلّل وفهرس البحث ونموذجا الحجب
  وإخفاء الهويات تعمل داخل WebAssembly مدمج. **لا يُرفع أي شيء إلى أي مكان.**
- لا يجري التطبيق أي طلب شبكة ولا يحتاج سيرفراً؛ والملف الواحد لا يحمّل أي
  موارد خارجية. يُشغَّل WebAssembly فوراً من البايتات المضمنة (لا يُستدعى محمّل
  wasm-bindgen غير المتزامن غير المستخدم). وسم CSP هو:
  `default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'unsafe-inline'; img-src blob: data:; media-src blob: data:; base-uri 'none'; form-action 'none'`.
- البيانات الوحيدة المحفوظة في المتصفح:
  - `rewhatsview-theme` (تفضيل الوضع الليلي/النهاري)؛
  - `rewhatsview-redactions|<chatKey>` (حجب تلك المحادثة بإحداثيات فقط)؛
  - `rewhatsview-identity|<chatKey>` (أعلام وعنوان مخصص اختياري وأسماء مستعارة
    بفهرس المرسل فقط — بلا أسماء أو أرقام حقيقية).
- عند فتح محادثة تُنظَّف نصوص العناصر المخفية القديمة (قائمة الاختيار وشاشة
  الانتظار والنوافذ)، وشريط نتائج البحث لا يعيد كتابة نص الاستعلام.
- ما زالت روابط المحادثة تُفتح كروابط عادية (`target="_blank"` مع
  `rel="noopener noreferrer"`) لكن Rewhats View نفسه لا يجلب أي شيء.
- لا تنشر أبداً ملفات محادثات حقيقية أو وسائط أو بيانات شخصية. راجع
  [SECURITY.md](SECURITY.md) و[CONTRIBUTING.md](CONTRIBUTING.md).

### ملفات الحجب

**تصدير الحجب** (القائمة → Export redactions) ينزّل ملف JSON منسّقاً؛
و**استيراد الحجب** يعيده. تستخدم الملفات الصيغة الوحيدة 1 وتحتوي **إحداثيات
فقط — بلا نصوص رسائل وبلا أسماء مرفقات**:

```json
{
  "format": 1,
  "chatKey": "e3f1…",
  "savedAt": "2026-12-18T12:00:00.000Z",
  "wholeContent": [247],
  "wholeMedia": [243],
  "partial": [
    { "idx": 236, "ranges": [[9, 16]] }
  ]
}
```

- `wholeContent`: فهارس الرسائل التي يُستبدل نص فقاعتها كاملة بعنصر ثابت الطول
  (24 مربعاً).
- `wholeMedia`: فهارس الرسائل التي يُستبدل مرفقها بمربع أسود — دون إنشاء اسم
  ملف أو صورة مصغّرة أو رابط كائن.
- `partial`: فهارس رسائل مع نطاقات `[start, end)` بوحدات UTF-16 في نص الرسالة
  الخام بعد التنقية. تُطبَّق النطاقات قبل التنسيق والعرض فلا يدخل النص المخفي
  إلى DOM.
- `chatKey`: معرّف ثابت للمحادثة (اسم الملف وعدد الرسائل وأول/آخر تاريخ)؛
  تستخدمه الذاكرة المحلية، ويعمل الاستيراد مهما كانت المحادثة المفتوحة.
- تُرفض أي قيمة `format` أخرى أو غياب `format` أو الحقول النصية أو JSON غير
  الصالح مع إشعار `Import failed` دون المساس بالحجب الحالي. ولا تحتوي ملفات
  التصدير على حقول نصية أبداً.
- راجع [docs/REDACTION.md](docs/REDACTION.md) للنموذج الكامل وقواعد التنقية
  وتغطية إخفاء الهويات وحدوده (ومنها أن أسماء الأشخاص المكتوبة نصاً حراً في
  الرسائل لا تُكتشف تلقائياً).

### البناء من المصدر

المتطلبات:

- Rust (stable، الحد الأدنى **1.81**) وهدف `wasm32-unknown-unknown`:
  `rustup target add wasm32-unknown-unknown`
- أداة `wasm-bindgen` CLI بإصدار `0.2.130` (مطابق لمدخل الحزمة في
  `Cargo.lock`): `cargo install wasm-bindgen-cli --version 0.2.130 --locked`
- `wasm-opt` من [Binaryen](https://github.com/WebAssembly/binaryen) في `PATH`
  (أو مرّر `--no-opt`)
- Node.js 20+ لاختبارات الطرف إلى الطرف

```bash
# 1. توليد البيانات الاصطناعية الحتمية (البذرة 42) -> target/fixtures
cargo xtask fixtures

# 2. البناء -> dist/rewhats-view.html (بناء cargo + wasm-bindgen + wasm-opt + تضمين؛ غير مُودَع)
cargo xtask build

# 3. اختبارات Rust (وحدة، ذهبية، تحليل البيانات، ضبابية، xtask)
cargo test --workspace

# 4. التنسيق والفحص وسلسلة التوريد
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo +1.81.0 test --workspace
cargo audit
cargo deny check

# 5. اختبار المتصفح (Chromium بلا واجهة، سياق دون شبكة، يفتح file://dist/rewhats-view.html)
npm ci
npx playwright install chromium firefox webkit
npm run test:e2e
npm run test:matrix

# 6. تحديث لقطات README (بيانات اصطناعية فقط)
npm run screenshots
```

البناء مدفوع عبر `crates/xtask` (بلا سكربتات shell). مجلد `dist/` ناتج بناء
وغير مُودَع. سير عمل Pages يبني التطبيق وينشر `dist/rewhats-view.html` باسمي
`index.html` و`rewhats-view.html` (مع `.nojekyll`) على
[https://mo-zidan3.github.io/Rewhats-View/](https://mo-zidan3.github.io/Rewhats-View/).
ناتج البناء الحالي هو **`dist/rewhats-view.html`** ويضم وحدة WASM (مضمّنة
بـ base64) ولاصق wasm-bindgen وكل CSS وJS.

### الاختبارات

- **Rust:** ‏71 اختباراً — 40 اختبار وحدة في `crates/core`، و22 اختباراً ذهبياً
  للمحلّل، و4 اختبارات تحليل بيانات، و4 اختبارات ضبابية حتمية للمحلّل، واختبار
  واحد لـ xtask. يشغّل CI أيضاً `cargo fmt --check` و`clippy -D warnings`
  والمجموعة كاملة على MSRV Rust 1.81 و`cargo audit` و`cargo deny check`.
- **الطرف إلى الطرف:** يشغّل `tests/e2e/run.cjs` ‏349 تأكيداً على
  `dist/rewhats-view.html` في سياق Chromium **دون شبكة**: فحوص الملف الواحد
  وCSP؛ تصدير iOS وAndroid وiOS-DMY؛ ملف `_chat.txt` خام؛ التنسيق والروابط
  والإيموجي والملاحظات والمكالمات والمحذوف؛ الوسائط المتدفّقة الكسولة؛ التمرير
  الافتراضي؛ البحث العربي وتلفيف التظليل؛ الحجب بالصيغة 1 (كلي/جزئي/وسائط)
  ورفض الصيغ الخاطئة والاستعادة بعد إعادة التحميل والتصدير ثم المسح ثم
  الاستيراد؛ طباعة 4-up والخروج؛ إخفاء الهويات في المجموعات والمحادثات الثنائية
  والعربية (DOM، العنوان، البحث، طباعة/PDF، التخزين المحلي، JSON المصدَّر،
  إعادة التحميل، الأسماء المستعارة والعنوان المخصص، تبديل الأرقام، الحجب الجزئي
  على نص مُقنَّع)؛ إزاحة المحارف المحيِّدة بعد التنقية؛ الملف العدائي؛ حدود
  ZIP/C RC؛ بدائل الوسائط غير المقروءة؛ فشل WASM؛ الانتقال للتاريخ؛ الوضع
  الليلي؛ إخفاء الصور؛ إعادة الضبط. ويؤكد **صفر طلبات خارجية وصفر أخطاء في
  الطرفية وصفر أخطاء صفحة** وأن كل 248 رسالة في كل ملف تُحلَّل.
- **مصفوفة المتصفحات والهواتف:** يشغّل `npm run test:matrix` (Playwright)
  ‏10 اختبارات (سيناريوهان × خمسة مشاريع) تغطي تدفقات المستخدم وتدقيق أهداف
  اللمس 44×44 والفيض الأفقي عند 360×740 و390×844 و820×1180 عبر Chromium
  وFirefox وWebKit وPixel 7 وiPhone 14.
- تحتوي البيانات الاصطناعية على 248 رسالة لكل ملف (240 مولَّدة + 8 رسائل
  مرجعية) بالعربية والإنجليزية ولصيغتي التصدير، إضافة إلى محادثة ثنائية من 7
  رسائل وملف عدائي. ويسجّل [docs/PERF.md](docs/PERF.md) قياسات مرجعية قابلة
  لإعادة التوليد على 200,000 رسالة.

### بنية المشروع

```
crates/core     نواة Rust خالصة: المحلّل، ترتيب التاريخ، التطبيع العربي، البحث،
                نموذج الحجب، إخفاء الهويات، JSON مصغّر (بلا اعتماديات ولا I/O) + اختبارات
crates/wasm     طبقة رقيقة بـ wasm-bindgen تكشف Core.* للصفحة
crates/xtask    مشغّل البناء وتضمين HTML في ملف واحد
tools/genchat   مولّد بيانات محادثات اصطناعية حتمي
ui/             هيكل HTML ووحدات CSS ووحدات JS (zip, core, view, features, print, boot)
tests/e2e       اختبار Playwright ومصفوفة المتصفحات وأدوات الأداء واللقطات
target/fixtures ملفات ZIP ونصوص اصطناعية مولَّدة (غير مُودَعة)
dist/           ناتج البناء (من `cargo xtask build`، غير مُودَع)
docs/           REDACTION.md وBROWSERS.md وPERF.md ولقطات اصطناعية
```

### الترخيص

[MIT](LICENSE) © 2026 Mo Zidan (https://github.com/Mo-zidan3).

Rewhats View · Original developer: Mo Zidan · github.com/Mo-zidan3 · MIT

### المطوّر الأصلي

المطوّر الأصلي: Mo Zidan (https://github.com/Mo-zidan3). عند نسخ المشروع أو
تعديله أو إعادة توزيعه أو البناء عليه، يجب الإبقاء على سطر حقوق النشر في
LICENSE وعلى ملف NOTICE، وذكر المطوّر الأصلي بوضوح في ملف README وفي شاشة
About الخاصة بنسختكم.

</div>
