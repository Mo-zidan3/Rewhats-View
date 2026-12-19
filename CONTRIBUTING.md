# Contributing to Rewhats View

Thanks for considering a contribution! Rewhats View is a small, strictly
offline single-file web app with a Rust/WebAssembly core. A few rules keep it
fast, private, and easy to audit.

## Ground rules

- **Never commit real chat data, real media, phone numbers, or personal
  information.** Use the deterministic synthetic fixtures
  (`cargo xtask fixtures`, written to `target/fixtures`) or add new synthetic
  ones to `tools/genchat`.
- **No network access at runtime.** No CDN scripts, web fonts, analytics,
  `fetch`/XHR/WebSocket calls, or remote images. The app must work from
  `file://` with the browser offline. The strict CSP in `ui/index.html` must
  stay as restrictive as it is.
- **No third-party runtime libraries in the HTML.** The single file contains
  only our own code: Rust→WASM core, hand-written ZIP reader, and UI modules.
  wasm-bindgen's generated glue is the only generated code.
- **Do not break the single-file/offline guarantees** to make a test pass.

## Development setup

Prerequisites:

- Rust (stable; MSRV **1.81** in `Cargo.toml`, the minimum required by
  `wasm-bindgen` 0.2.130), plus the `wasm32-unknown-unknown` target:
  `rustup target add wasm32-unknown-unknown`
- `wasm-bindgen` CLI matching the `wasm-bindgen` crate entry in `Cargo.lock`:
  `cargo install wasm-bindgen-cli --version 0.2.130 --locked` (CI installs the
  prebuilt binary via `taiki-e/install-action`)
- `wasm-opt` (Binaryen) on `PATH` — or run `cargo xtask build --no-opt`
- Node.js 20+ for the Playwright tests
- `rustfmt` and `clippy` components

## Build & test

```bash
# Generate the deterministic synthetic fixtures -> target/fixtures
cargo xtask fixtures

# Build the single-file app -> dist/rewhats-view.html
cargo xtask build

# Rust unit, golden, fixture and xtask tests
cargo test --workspace
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings

# Browser tests (offline Chromium + cross-browser/mobile matrix)
npm ci
npx playwright install chromium firefox webkit
npm run test:e2e
npm run test:matrix

# Supply-chain checks
cargo audit
cargo deny check

# Refresh README screenshots from synthetic data
node tests/e2e/screenshots.cjs
```

`cargo xtask build` accepts `--debug`, `--no-opt`, and `--no-wasm` (see
`crates/xtask/src/main.rs`). `dist/` is a **build artifact** and is not
committed; CI builds it and the Pages workflow publishes
`dist/rewhats-view.html` as both `index.html` and `rewhats-view.html`.

For a large-chat performance fixture, write it to a scratch directory so the
default fixtures stay at 248 messages:

```bash
cargo xtask fixtures --out /tmp/rewhatsview-perf --messages 200000
```

See `docs/PERF.md` for the measured numbers and methodology.

## Where things live

| Path | What |
|---|---|
| `crates/core` | Pure Rust core: parsers, normalisation, search, redaction, identity masking, JSON; unit + golden tests |
| `crates/wasm` | Thin `wasm-bindgen` exports (`Core.*`) |
| `crates/xtask` | Build driver + inliner |
| `tools/genchat` | Deterministic synthetic chat/fixture generator |
| `ui/` | HTML shell, CSS modules, JS modules (`zip`, `core`, `view`, `features`, `print`, `boot`) |
| `tests/e2e` | Playwright E2E tests, browser matrix, perf and screenshot generators |
| `target/fixtures/` | Generated synthetic `.zip` / `_chat.txt` fixtures (not committed) |
| `dist/` | Build output (not committed): `dist/rewhats-view.html` is published to Pages |
| `docs/` | Redaction model, browser support, performance measurements, screenshots |

## Pull requests

1. Open an issue first for anything non-trivial.
2. Keep commits small and in the conventional-commit style, e.g.
   `fix(parser): handle CRLF exports`, `feat(ui): ...`, `docs: ...`.
3. Make sure the full check list above passes (CI runs the same commands).
4. By contributing you agree your changes are licensed under the MIT license.
