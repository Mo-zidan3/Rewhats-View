# Security Policy

Rewhats View is a local, offline, single-file viewer. It has no server, no
telemetry, and no network code; the HTML is built with a strict
Content-Security-Policy (`default-src 'none'`, with no outbound connections
allowed).

## Reporting a vulnerability

Please **do not open a public issue** for security problems.

Use GitHub's private vulnerability reporting on this repository
(**Security → Report a vulnerability**) and include:

- a description of the issue and its impact,
- the browser and operating system used, and the source revision if known,
- minimal reproduction steps — ideally using synthetic data only,
- any suggested fix.

**Never attach real WhatsApp exports, real chat text, phone numbers, or
personal media.** If a reproduction requires a chat archive, build one with
`cargo xtask fixtures` or redact/replace all real content first.

We aim to acknowledge reports within a few days and to publish a fix and an
advisory once a fix is available.

## Scope

In scope:

- script injection / XSS through parsed chat content, sender names,
  filenames, attachments, metadata, or the redaction import/export path;
- bypass of the offline/CSP guarantees (any unintended network request,
  WebSocket, beacon, form submission, external resource load);
- sandbox escapes in the HTML parser / wasm bridge;
- malformed ZIP / ZIP64 / deflate handling bugs that cause code execution,
  unexpected file access, or denial of service (crashes/hangs on a small
  crafted archive are still interesting);
- unsafe deserialization of redaction JSON (localStorage or imported files);
- anything that leaks data between chats or persists beyond the documented
  localStorage keys (`rewhatsview-theme`,
  `rewhatsview-redactions|<chatKey>`, `rewhatsview-identity|<chatKey>`).

Out of scope:

- social engineering, phishing pages that merely reuse the app's look;
- issues that require the attacker to already control the user's browser,
  extensions, or local files;
- missing best-practice hardening that has no demonstrable impact;
- reports based on real user data (we cannot accept or keep it).

## Supported source

Only the current `main` branch receives security fixes.
