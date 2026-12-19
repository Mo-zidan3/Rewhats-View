//! Rewhats View core — pure, I/O-free logic.
//!
//! * [`parser`] — chat export parser (iOS + Android, date-order detection,
//!   multiline messages, system notices, attachments, character sanitation).
//! * [`normalize`] — Arabic-aware folding and match spans.
//! * [`search`] — the in-memory search index.
//! * [`redaction`] — the index-based redaction model and its JSON document.
//! * [`identity`] — participant-name aliasing and phone-number masking.
//! * [`date`] — day-number <-> civil date conversion.
//! * [`json`] — the tiny JSON reader/writer used by the wasm layer.
//!
//! The crate compiles for `wasm32-unknown-unknown` and natively (tests, CLI).

pub mod date;
pub mod identity;
pub mod json;
pub mod normalize;
pub mod parser;
pub mod redaction;
pub mod search;

pub use parser::{parse, sanitize, Chat, DateOrder, Format, Kind, Message, ParseError, Sender};
pub use redaction::{chat_key, RedactionSet};
pub use search::SearchIndex;
