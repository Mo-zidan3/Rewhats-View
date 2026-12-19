# Performance measurements

These are real measurements taken on the repository's deterministic fixture
generator and current build, not estimates. They give a reproducible baseline
for large chats and a sanity check for regressions.

## Environment

| | |
|---|---|
| Host | Linux 6.8.0-155-generic x86_64, 4 vCPU (AMD EPYC), 7.8 GiB RAM |
| Rust | rustc/cargo 1.100.1 (stable), release profile |
| Browser | Playwright 1.66.0, headless Chromium 160.0.8195.19 |
| Node.js | 22.24.0 |
| App build | `dist/rewhats-view.html`, 389,578 bytes (WASM module 145,996 bytes raw) |

All test data is synthetic (`tools/genchat`, seed 42). The generated 200k
fixtures went to `/tmp/rewhatsview-perf` and are not committed.

## Generating the 200,000-message fixture

`cargo xtask fixtures` builds `genchat` in release mode because fixture
generation is dominated by synthetic PNG/zip work.

```bash
cargo xtask fixtures --out /tmp/rewhatsview-perf --messages 200000
```

| Metric | Result |
|---|---|
| Wall time | **69.98 s** (62.34 s user, 7.08 s system) |
| Peak RSS | **2,191,580 KiB ≈ 2.09 GiB** |
| Parsed messages per chat | **205,406** (200,000 loop iterations plus extra security/system notices) |
| `synthetic-ios.zip` | **351,366,117 bytes** (335.1 MiB) |
| `synthetic-android.zip` | **246,820,418 bytes** (235.4 MiB) |
| `synthetic-ios-dmy.zip` | **357,014,984 bytes** (340.5 MiB) |
| `synthetic-ios_chat.txt` | **14,293,656 bytes** (13.63 MiB) |
| `synthetic-android_chat.txt` | **15,572,467 bytes** (14.85 MiB) |

The iOS archive contains ~14k synthetic attachments (PNG, WAV, MP4, PDF,
vCard), which explains its size versus the 13.63 MiB raw transcript.

## Native parser + search (Rust, release)

```bash
cargo run --release -p rewhatsview-core --example perf -- /tmp/rewhatsview-perf/synthetic-ios_chat.txt
```

Three runs, each with 5 repetitions per query:

| Measurement | Run 1 | Run 2 | Run 3 | Median |
|---|---:|---:|---:|---:|
| Parse 14.29 MB / 205,406 messages | 540.0 ms | 573.1 ms | 688.4 ms | **573.1 ms** |
| Build search index | 199.9 ms | 235.1 ms | 199.3 ms | **199.9 ms** |
| Query `احمد` (2 hits), avg | 7.75 ms | 8.00 ms | 8.49 ms | **8.00 ms** |
| Query `الاجتماع` (0 hits), avg | 9.95 ms | 10.05 ms | 10.21 ms | **10.05 ms** |
| Query `Alice` (4 hits), avg | 8.80 ms | 9.13 ms | 9.05 ms | **9.05 ms** |
| Query `zzzznomatch` (0 hits), avg | 9.64 ms | 9.10 ms | 9.52 ms | **9.52 ms** |

The native parser is a linear scan over lines; queries scan the pre-normalised
message text/file arrays (no regex, no per-keystroke re-normalisation). The
parse step includes input sanitisation of message text and sender names.

## Browser: cold load, WASM search and UI (Chromium, offline)

The browser harness loads the built single-file app from `file://`, imports
the transcript through the real `<input type=file>`, waits for the sender
picker, runs queries through `Core.search`, opens the chat and runs the UI
search box. Each run uses a fresh browser context with cleared localStorage:

```bash
cargo xtask build
node tests/e2e/perf.cjs /tmp/rewhatsview-perf/synthetic-ios_chat.txt
node tests/e2e/perf.cjs /tmp/rewhatsview-perf/synthetic-ios.zip
```

### Raw `_chat.txt` (14,293,656 bytes)

| Metric | Run 1 | Run 2 | Run 3 | Median |
|---|---:|---:|---:|---:|
| File input → sender picker ready | 2,020.6 ms | 1,659.2 ms | 1,842.0 ms | **1,842.0 ms** |
| JS heap after load | 104 MiB | 104 MiB | 104 MiB | **104 MiB** |
| Continue → chat visible (sliding window) | 386.5 ms | 299.3 ms | 357.0 ms | **357.0 ms** |
| UI search (`احمد`, includes debounce) | 486.1 ms | 558.5 ms | 515.0 ms | **515.0 ms** |

### `synthetic-ios.zip` (351,366,117 bytes, deflated entries)

| Metric | Run 1 | Run 2 | Run 3 | Median |
|---|---:|---:|---:|---:|
| File input → sender picker ready | 2,072.1 ms | 2,082.5 ms | 1,970.0 ms | **2,072.1 ms** |
| JS heap after load | 110.6 MiB | 110.6 MiB | 110.6 MiB | **110.6 MiB** |
| Continue → chat visible | 403.4 ms | 589.3 ms | 483.1 ms | **483.1 ms** |
| UI search (`احمد`, includes debounce) | 471.1 ms | 498.6 ms | 499.2 ms | **498.6 ms** |

### WASM query timing

The first `Core.search` call builds the search index lazily inside WASM; in
these runs it took **249–294 ms** for `احمد` (including the index build).
Subsequent queries took **17.6–24.8 ms** for the 2-hit `احمد`, no-match and
`Alice` queries. The UI search box adds its fixed input debounce, so the
471–559 ms UI median includes debounce, first-query index construction and
rendering the result highlights.

### Notes

- Only the transcript is parsed during load; media entries are indexed by
  name/path but not extracted or decoded until near the viewport. This is why
  opening the 335 MiB archive costs about the same as the raw 14 MB transcript.
- The chat view is virtualised: after opening, only the visible row window
  exists in the DOM, keeping heap around 104–111 MiB even for 205k messages.
- Measurements are single-machine and single-run burst samples; filesystem
  cache, CPU frequency scaling and background load will move absolute numbers.
