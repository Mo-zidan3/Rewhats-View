# Redaction and identity-hiding model

Rewhats View has two complementary privacy tools that hide sensitive material
while reading, searching, printing or sharing a printed PDF:

1. **Redactions** blank out chosen message bubbles, attachments or selected
   text slices.
2. **Hide identities** replaces participant names with editable aliases,
   replaces the chat/print title, and masks phone numbers in message text.

Both are **viewer-side only**: the original export ZIP or text file on disk is
never modified.

## Redaction files (format 1)

A redaction set is stored as message indices and UTF-16 half-open ranges. It
contains **no message text and no attachment names**:

```json
{
  "format": 1,
  "chatKey": "af1…",
  "savedAt": "2026-12-18T12:00:00.000Z",
  "wholeContent": [247],
  "wholeMedia": [243],
  "partial": [{ "idx": 233, "ranges": [[9, 16]] }]
}
```

* `format` — always the number `1`. Any other value, any missing `format`, any
  non-JSON content, or a document carrying free-text substring fields is
  rejected on import with an `Import failed` toast; existing redactions stay
  untouched.
* `wholeContent` — message indices whose bubble text is replaced by a
  fixed-length 24-block (`█`) placeholder.
* `wholeMedia` — message indices whose attachment is replaced by a plain box;
  no filename, alt text, title, download name, thumbnail or blob URL is
  created in the DOM.
* `partial` — one or more `[start, end)` UTF-16 ranges into the **raw**
  (sanitised) message text. Adjacent/overlapping ranges are merged in Rust
  (`crates/core/src/redaction.rs`). Offsets are UTF-16 so they match
  JavaScript strings exactly, including surrogate pairs (emoji) and Arabic.
* `chatKey` — a stable hash identifying the chat; the local cache uses it, and
  importing works regardless of the currently open chat.

The same document is written to the per-chat `localStorage` cache
(`rewhatsview-redactions|<chatKey>`) and to the exported `.json` file.

## Rendering rules

1. Partial ranges are applied in Rust before `buildTextHTML()` formats or
   linkifies the text. Redacted slices are replaced with block characters; the
   original substring is never passed to the HTML writer.
2. The rendered DOM therefore contains no hidden copy of a redacted message,
   partial slice or attachment filename. It is not a CSS overlay.
3. Whole-text placeholders have a fixed length (24 blocks) so the size of the
   hidden message is not inferred from the number of blocks.
4. Search runs in Rust over the parsed messages and filters out:
   * whole-text-redacted messages;
   * matches whose spans overlap any partial redaction;
   * attachment matches for whole-media-redacted messages.
   Existing search marks are also filtered before wrapping.
5. Print mode builds its own DOM from the same redaction-aware renderer and the
   browser's PDF output inherits the redacted text layer — `pdftotext` finds
   none of the hidden strings.
6. Selection mapping: a browser selection is measured in *rendered* text
   coordinates. `Redact.visibleMap()` maps those offsets back to raw-message
   offsets (accounting for removed formatting markers, links and already
   redacted blocks) before calling `Core.redact_add_partial()`. Selecting a
   word inside `*bold*` stores the raw range, including the marker offset.
   When identities are hidden, offsets in the masked text map back to the raw
   ranges they replaced.

## Input sanitisation

The Rust parser sanitises every message text and sender name before it is
stored or indexed. It removes:

* Unicode private-use characters U+E000–U+F8FF;
* ASCII control characters except newline (`\n`) and tab (`\t`);
* bidi override/embedding controls U+202D and U+202E;
* non-characters U+FFFE and U+FFFF.

Legitimate directional marks such as U+200E, U+200F and isolate controls are
kept. Attachment filenames use the same rule by mirroring it in the UI media
index. All redaction and identity offsets are measured against the sanitised
text, so removed sentinel characters can never shift a range onto the wrong
characters.

## Hide identities

Menu → **Hide identities** toggles identity masking for the open chat. Turning
it on enables both name hiding and **Mask phone numbers**; the phone-masking
option can then be switched independently while names stay hidden. Turning
Hide identities off clears both flags.

### What is covered

* **Participant names** — every parsed sender name, including people who only
  appear in a system notice (for example `X added Y`, `X removed Y`, `Y
  left`, subject changes, security-code notices). Matching is exact,
  case-insensitive for Latin and Arabic-folding-aware (hamza carriers, tashkeel,
  tatweel, `ى/ي`, `ة/ه`), with word boundaries for Latin names so `Ali` does
  not match `Alina` or `Bobby`. Names are matched in message text, system
  notices, `@mentions`, attachment captions, sender labels, avatars/initials,
  search results and the print/PDF view.
* **Aliases** — the default label for sender index `i` is `Person N`. Menu →
  **Hide identities & aliases…** edits all raw senders (including notice-only
  senders with zero messages), each field keyed by sender index rather than
  real name. Custom aliases apply everywhere names appear.
* **Chat title** — while hidden, the header title, `document.title` and printed
  sheet headers use a custom label if set, otherwise `Chat`. The real chat
  filename is not shown.
* **Phone numbers** — with Mask phone numbers active, sequences containing a
  `+`, digit separators (`space`, `-`, `.`, `(`, `)`) and at least 7 digits are
  replaced by `█` blocks. Names win over numbers when a sender name itself
  looks numeric.
* **Search** — `Core.search()` builds a masked search index while identities
  are hidden and filters raw-index hits that overlap masked spans. Queries
  containing real names or phone numbers therefore return
  `No matching messages`; aliases and remaining visible text still match
  normally. Search status text never echoes the typed query.
* **Persistence and exports** — `localStorage` stores only the key
  `rewhatsview-identity|<chatKey>` with flags, the optional custom label and
  sender-indexed alias labels, for example
  `{"hide":true,"maskPhones":true,"label":"","aliases":{"0":"Person 1"}}`.
  Real names and phone numbers are never written there. Exported redaction
  JSON likewise contains only indices/offsets.
* **Stale DOM cleanup** — when a chat opens, any hidden picker/busy/alias/about
  overlay content carrying participant or file data is cleared, and reopening
  the alias dialog rebuilds rows from sender indices with alias labels only.

### What is not covered

* **Free-text names in ordinary message text** — if a message mentions only a
  first name (`Alice`) or a name that is not one of the parsed sender names,
  it is not detected and is left visible. The parser masks parsed participant
  names, not arbitrary personal names written in prose.
* **Photos, avatars, quoted reply previews or media pixels** — images and
  thumbnails are shown as-is; only text and filenames are masked. Whole-media
  redaction is the way to hide an attachment.
* **The original archive** — the `.zip` or `_chat.txt` on disk, and the parsed
  raw chat held in browser memory, still contain the real data. Share the
  redacted print/PDF or screenshots, not the original archive.

## Interaction

* Toolbar menu → **Redact** enters redaction mode.
* Click a message bubble, attachment placeholder or media item to toggle whole
  redaction; click a black inline block to remove that partial redaction.
* Drag-select text (desktop: release commits; `R` commits a keyboard
  selection). On touch/coarse-pointer devices `selectionchange` shows a
  floating **Redact selection** button so the OS selection handles are not
  lost before the action is committed.
* A banner explains that redaction only affects this viewer and what it
  prints, and does not alter the original export.

## Limits

* Redaction and identity hiding are viewer/printer aids, not DRM. Anyone with
  the original export file still has the original data; Rewhats View never
  uploads or edits it.
* Redacted and masked text is removed from the DOM, but browser memory (the
  decoded chat in WASM/JS) still holds the parsed message needed for offset
  mapping until the chat is reset.
* Range units are UTF-16 code units. Ranges are validated against the message
  text when rendered; out-of-range spans are clamped.
