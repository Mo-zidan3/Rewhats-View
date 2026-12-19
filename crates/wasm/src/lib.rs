//! Thin `wasm-bindgen` layer over [`rewhatsview_core`].
//!
//! The module keeps the parsed chat, its search index and the redaction set in
//! a thread-local state so the browser never has to move the whole chat back
//! into wasm for every keystroke. Everything crossing the boundary is a small
//! JSON document.

use std::cell::RefCell;

use rewhatsview_core::identity::{self, IdentityConfig, MaskedText};
use rewhatsview_core::json::{self, Json};
use rewhatsview_core::normalize::{self, is_arabic};
use rewhatsview_core::parser::{self, Chat, Kind};
use rewhatsview_core::redaction::{self, RedactionSet};
use rewhatsview_core::search::SearchIndex;
use wasm_bindgen::prelude::*;

#[derive(Default)]
struct IdentityState {
    cfg: IdentityConfig,
    masked: Option<Vec<MaskedText>>,
    files: Option<Vec<String>>,
    index: Option<SearchIndex>,
}

impl IdentityState {
    fn reset(&mut self) {
        self.cfg = IdentityConfig::default();
        self.invalidate();
    }
    fn invalidate(&mut self) {
        self.masked = None;
        self.files = None;
        self.index = None;
    }
}

#[derive(Default)]
struct State {
    chat: Option<Chat>,
    index: Option<SearchIndex>,
    redact: RedactionSet,
    identity: IdentityState,
}

thread_local! {
    static STATE: RefCell<State> = RefCell::new(State::default());
}

#[wasm_bindgen(start)]
pub fn start() {}

// ---------------------------------------------------------------------------
// chat
// ---------------------------------------------------------------------------

fn num(out: &mut String, n: i64) {
    use std::fmt::Write;
    let _ = write!(out, "{n}");
}

fn chat_json(chat: &Chat) -> String {
    let mut out = String::with_capacity(64 + chat.messages.len() * 72);
    out.push_str("{\"ok\":true,\"format\":\"");
    out.push_str(chat.format.as_str());
    out.push_str("\",\"order\":\"");
    out.push_str(chat.order.as_str());
    out.push_str("\",\"count\":");
    num(&mut out, chat.messages.len() as i64);
    out.push_str(",\"firstDay\":");
    match chat.first_day() {
        Some(d) => json::escape_into(&mut out, &rewhatsview_core::date::iso_day(d)),
        None => out.push_str("null"),
    }
    out.push_str(",\"lastDay\":");
    match chat.last_day() {
        Some(d) => json::escape_into(&mut out, &rewhatsview_core::date::iso_day(d)),
        None => out.push_str("null"),
    }
    out.push_str(",\"senders\":[");
    for (i, s) in chat.senders.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        out.push_str("{\"name\":");
        json::escape_into(&mut out, &s.name);
        out.push_str(",\"count\":");
        num(&mut out, s.count as i64);
        out.push('}');
    }
    out.push_str("],\"msgs\":[");
    for (i, m) in chat.messages.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        out.push_str("{\"d\":");
        num(&mut out, m.day as i64);
        out.push_str(",\"t\":");
        json::escape_into(&mut out, &m.time);
        if let Some(s) = m.sender {
            out.push_str(",\"s\":");
            num(&mut out, s as i64);
        }
        if !m.text.is_empty() {
            out.push_str(",\"x\":");
            json::escape_into(&mut out, &m.text);
        }
        if let Some(f) = &m.file {
            out.push_str(",\"f\":");
            json::escape_into(&mut out, f);
        }
        if m.kind != Kind::Normal {
            out.push_str(",\"k\":\"");
            out.push_str(m.kind.as_str());
            out.push('"');
        }
        if m.omitted {
            out.push_str(",\"om\":1");
        }
        if m.missed {
            out.push_str(",\"miss\":1");
        }
        if m.secured {
            out.push_str(",\"sec\":1");
        }
        out.push('}');
    }
    out.push_str("]}");
    out
}

/// Parse an export (format + date order are detected) and keep it in memory.
/// Returns the chat document, or `{"ok":false,"error":"…"}`.
#[wasm_bindgen]
pub fn load_chat(text: &str) -> String {
    match parser::parse(text) {
        Ok(chat) => {
            let body = chat_json(&chat);
            STATE.with(|s| {
                let mut s = s.borrow_mut();
                s.index = None;
                s.identity.reset();
                s.chat = Some(chat);
            });
            body
        }
        Err(e) => {
            let mut out = String::from("{\"ok\":false,\"error\":");
            json::escape_into(&mut out, e.message());
            out.push('}');
            out
        }
    }
}

/// Number of messages currently loaded.
#[wasm_bindgen]
pub fn chat_len() -> u32 {
    STATE.with(|s| {
        s.borrow()
            .chat
            .as_ref()
            .map_or(0, |c| c.messages.len() as u32)
    })
}

/// Drop everything (used by "load a different chat").
#[wasm_bindgen]
pub fn reset() {
    STATE.with(|s| {
        let mut s = s.borrow_mut();
        s.chat = None;
        s.index = None;
        s.identity.reset();
        s.redact.clear();
    });
}

// ---------------------------------------------------------------------------
// search
// ---------------------------------------------------------------------------

/// Search the loaded chat. Returns `{"indices":[…],"arabic":bool}`.
/// While identity hiding or phone masking is active the index is rebuilt over
/// the masked display text, so real names and numbers are never searchable.
#[wasm_bindgen]
pub fn search(query: &str) -> String {
    STATE.with(|s| {
        let mut s = s.borrow_mut();
        if s.chat.is_none() {
            return "{\"indices\":[],\"arabic\":false}".to_string();
        }
        let arabic = is_arabic(query);
        let active = s.identity.cfg.active();

        let indices: Vec<u32> = if active {
            if s.identity.index.is_none() {
                let mut st = std::mem::take(&mut s.identity);
                {
                    let chat = s.chat.as_ref().unwrap();
                    ensure_masked(&mut st, chat);
                }
                let masked = st.masked.as_ref().unwrap();
                let texts: Vec<String> = masked.iter().map(|m| m.text.clone()).collect();
                let files = st.files.as_ref().unwrap();
                st.index = Some(SearchIndex::build_parts(&texts, files));
                s.identity = st;
            }
            let candidates = s.identity.index.as_ref().unwrap().query(query);
            let masked = s.identity.masked.as_ref().unwrap();
            let files = s.identity.files.as_ref().unwrap();
            let red = &s.redact;
            candidates
                .into_iter()
                .filter(|&i| {
                    let idx = i as usize;
                    let mut text_visible = false;
                    if !red.whole_content.contains(&i) {
                        if let Some(mt) = masked.get(idx) {
                            if !mt.text.is_empty() {
                                for (a, b) in normalize::match_spans(&mt.text, query, arabic) {
                                    let raws = mt.raw_spans_for(a, b);
                                    if raws.is_empty()
                                        || raws.iter().any(|&(rs, re)| !red.overlaps(i, rs, re))
                                    {
                                        text_visible = true;
                                        break;
                                    }
                                }
                            }
                        }
                    }
                    let file_visible = !red.whole_media.contains(&i)
                        && files.get(idx).is_some_and(|f| {
                            !f.is_empty() && !normalize::match_spans(f, query, arabic).is_empty()
                        });
                    text_visible || file_visible
                })
                .collect()
        } else {
            if s.index.is_none() {
                let chat = s.chat.as_ref().unwrap();
                s.index = Some(SearchIndex::build(&chat.messages));
            }
            let candidates = s.index.as_ref().unwrap().query(query);
            let chat = s.chat.as_ref().unwrap();
            let red = &s.redact;
            candidates
                .into_iter()
                .filter(|&i| {
                    let m = &chat.messages[i as usize];
                    if red.whole_content.contains(&i) {
                        return false;
                    }
                    let text_visible = !m.text.is_empty()
                        && normalize::match_spans(&m.text, query, arabic)
                            .iter()
                            .any(|&(a, b)| !red.overlaps(i, a, b));
                    let file_visible = !red.whole_media.contains(&i)
                        && m.file
                            .as_ref()
                            .is_some_and(|f| !normalize::match_spans(f, query, arabic).is_empty());
                    text_visible || file_visible
                })
                .collect()
        };
        let mut out = String::with_capacity(indices.len() * 7 + 32);
        out.push_str("{\"indices\":[");
        for (i, n) in indices.iter().enumerate() {
            if i > 0 {
                out.push(',');
            }
            num(&mut out, *n as i64);
        }
        out.push_str("],\"arabic\":");
        out.push_str(if arabic { "true" } else { "false" });
        out.push('}');
        out
    })
}

// ---------------------------------------------------------------------------
// identity hiding / phone masking
// ---------------------------------------------------------------------------

/// Configure identity hiding. `config` is a small JSON document:
/// `{"enabled":bool,"maskPhones":bool,"aliases":{"0":"Person 1",…}}`.
/// Only sender-index-keyed alias labels and flags are stored here.
#[wasm_bindgen]
pub fn identity_set(config: &str) -> String {
    let parsed = json::parse(config);
    let Ok(v) = parsed else {
        return "{\"ok\":false}".to_string();
    };
    let mut cfg = IdentityConfig {
        hide_names: v.get("enabled").and_then(Json::as_bool).unwrap_or(false),
        mask_phones: v.get("maskPhones").and_then(Json::as_bool).unwrap_or(false),
        ..Default::default()
    };
    if let Some(Json::Obj(pairs)) = v.get("aliases") {
        for (k, val) in pairs {
            if let (Ok(idx), Some(label)) = (k.parse::<u16>(), val.as_str()) {
                cfg.aliases.insert(idx, label.to_string());
            }
        }
    }
    STATE.with(|s| {
        let mut s = s.borrow_mut();
        s.identity.cfg = cfg;
        s.identity.invalidate();
        s.index = None;
    });
    "{\"ok\":true}".to_string()
}

fn sender_names(chat: &Chat) -> Vec<String> {
    chat.senders.iter().map(|x| x.name.clone()).collect()
}

fn ensure_masked(st: &mut IdentityState, chat: &Chat) {
    if st.masked.is_some() {
        return;
    }
    let names = sender_names(chat);
    let mut masked = Vec::with_capacity(chat.messages.len());
    let mut files = Vec::with_capacity(chat.messages.len());
    for m in &chat.messages {
        masked.push(identity::mask_text(&m.text, &names, &st.cfg));
        files.push(match &m.file {
            Some(f) => identity::mask_text(f, &names, &st.cfg).text,
            None => String::new(),
        });
    }
    st.masked = Some(masked);
    st.files = Some(files);
}

fn masked_row_json(mt: &MaskedText) -> String {
    let mut out = String::with_capacity(mt.text.len() + mt.segments.len() * 24 + 32);
    out.push_str("{\"text\":");
    json::escape_into(&mut out, &mt.text);
    out.push_str(",\"segs\":[");
    for (i, seg) in mt.segments.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        out.push('[');
        num(&mut out, seg.masked.0 as i64);
        out.push(',');
        num(&mut out, seg.masked.1 as i64);
        out.push(',');
        num(&mut out, seg.raw.0 as i64);
        out.push(',');
        num(&mut out, seg.raw.1 as i64);
        out.push(',');
        out.push(if seg.replaced { '1' } else { '0' });
        out.push(']');
    }
    out.push_str("]}");
    out
}

/// Display text plus its masked↔raw UTF-16 mapping for one message:
/// `{"text":"…","segs":[[maskedStart,maskedEnd,rawStart,rawEnd,replaced],…]}`.
/// The UI needs the mapping to keep stored redaction offsets in raw-text
/// coordinates while the DOM shows the masked text.
#[wasm_bindgen]
pub fn identity_row(idx: u32) -> String {
    STATE.with(|s| {
        let mut s = s.borrow_mut();
        let Some(chat) = s.chat.clone() else {
            return "{\"text\":\"\",\"segs\":[]}".to_string();
        };
        let Some(m) = chat.messages.get(idx as usize) else {
            return "{\"text\":\"\",\"segs\":[]}".to_string();
        };
        if !s.identity.cfg.active() {
            let len = m.text.encode_utf16().count() as i64;
            let mut out = String::from("{\"text\":");
            json::escape_into(&mut out, &m.text);
            out.push_str(",\"segs\":[[0,");
            num(&mut out, len);
            out.push_str(",0,");
            num(&mut out, len);
            out.push_str(",0]]}");
            return out;
        }
        let mut st = std::mem::take(&mut s.identity);
        ensure_masked(&mut st, &chat);
        let out = masked_row_json(&st.masked.as_ref().unwrap()[idx as usize]);
        s.identity = st;
        out
    })
}

/// Masked display filename for one message's attachment.
#[wasm_bindgen]
pub fn identity_file(idx: u32) -> String {
    STATE.with(|s| {
        let s = s.borrow();
        let Some(chat) = s.chat.as_ref() else {
            return String::new();
        };
        let Some(m) = chat.messages.get(idx as usize) else {
            return String::new();
        };
        let Some(f) = m.file.as_deref() else {
            return String::new();
        };
        if !s.identity.cfg.active() {
            return f.to_string();
        }
        identity::mask_text(f, &sender_names(chat), &s.identity.cfg).text
    })
}

/// Display name for a sender index: per-chat alias when identity hiding is
/// on, phone-masked when only phone masking is on, otherwise the raw name.
#[wasm_bindgen]
pub fn identity_sender(index: u32) -> String {
    STATE.with(|s| {
        let s = s.borrow();
        let Some(chat) = s.chat.as_ref() else {
            return String::new();
        };
        let Some(sender) = chat.senders.get(index as usize) else {
            return String::new();
        };
        if s.identity.cfg.hide_names {
            s.identity.cfg.alias(index as u16)
        } else if s.identity.cfg.mask_phones {
            identity::mask_phone_only(&sender.name, true)
        } else {
            sender.name.clone()
        }
    })
}

/// Mask an arbitrary string (system text, chat title, filename) with the
/// loaded chat's participants and the active identity configuration.
#[wasm_bindgen]
pub fn identity_mask_string(text: &str) -> String {
    STATE.with(|s| {
        let s = s.borrow();
        if !s.identity.cfg.active() {
            return text.to_string();
        }
        match s.chat.as_ref() {
            Some(chat) => identity::mask_text(text, &sender_names(chat), &s.identity.cfg).text,
            None => identity::mask_phone_only(text, s.identity.cfg.mask_phones),
        }
    })
}

/// UTF-16 spans of every match of `query` inside one DOM text node, so the UI
/// can wrap the original characters (never the normalised ones).
#[wasm_bindgen]
pub fn match_spans(text: &str, query: &str) -> String {
    let spans = normalize::match_spans(text, query, is_arabic(query));
    let mut out = String::with_capacity(spans.len() * 12 + 2);
    out.push('[');
    for (i, (s, e)) in spans.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        num(&mut out, *s as i64);
        out.push(',');
        num(&mut out, *e as i64);
    }
    out.push(']');
    out
}

/// The per-chat storage key (FNV-1a of name|count|first|last).
#[wasm_bindgen]
pub fn chat_key(filename: &str, count: usize, first_day: &str, last_day: &str) -> String {
    redaction::chat_key(filename, count, first_day, last_day)
}

// ---------------------------------------------------------------------------
// redactions
// ---------------------------------------------------------------------------

fn redact_state_json(set: &RedactionSet) -> String {
    let mut out = String::with_capacity(64 + set.total() * 16);
    out.push_str("{\"wholeContent\":[");
    for (i, n) in set.whole_content.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        num(&mut out, *n as i64);
    }
    out.push_str("],\"wholeMedia\":[");
    for (i, n) in set.whole_media.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        num(&mut out, *n as i64);
    }
    out.push_str("],\"partial\":[");
    for (i, (idx, spans)) in set.partial.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        out.push('[');
        num(&mut out, *idx as i64);
        out.push_str(",[");
        for (k, span) in spans.iter().enumerate() {
            if k > 0 {
                out.push(',');
            }
            out.push('[');
            num(&mut out, span.start as i64);
            out.push(',');
            num(&mut out, span.end as i64);
            out.push(']');
        }
        out.push_str("]]");
    }
    out.push(']');
    let (a, b, c) = set.counts();
    out.push_str(",\"counts\":[");
    num(&mut out, a as i64);
    out.push(',');
    num(&mut out, b as i64);
    out.push(',');
    num(&mut out, c as i64);
    out.push_str("]}");
    out
}

#[wasm_bindgen]
pub fn redact_state() -> String {
    STATE.with(|s| redact_state_json(&s.borrow().redact))
}

#[wasm_bindgen]
pub fn redact_toggle_whole(idx: u32, media: bool) -> String {
    STATE.with(|s| {
        let mut s = s.borrow_mut();
        s.redact.toggle_whole(idx, media);
        redact_state_json(&s.redact)
    })
}

#[wasm_bindgen]
pub fn redact_add_partial(idx: u32, start: u32, end: u32) -> String {
    STATE.with(|s| {
        let mut s = s.borrow_mut();
        s.redact.add_partial(idx, start, end);
        redact_state_json(&s.redact)
    })
}

#[wasm_bindgen]
pub fn redact_remove_partial(idx: u32, start: u32, end: u32) -> String {
    STATE.with(|s| {
        let mut s = s.borrow_mut();
        s.redact.remove_partial(idx, start, end);
        redact_state_json(&s.redact)
    })
}

#[wasm_bindgen]
pub fn redact_clear() -> String {
    STATE.with(|s| {
        let mut s = s.borrow_mut();
        s.redact.clear();
        redact_state_json(&s.redact)
    })
}

/// Load a `{"format":1,...}` redactions document. Returns `{"ok":bool,…}`
/// with the state on success or an `error` string.
#[wasm_bindgen]
pub fn redact_load(src: &str) -> String {
    let parsed = RedactionSet::from_json(src);
    match parsed {
        Ok(set) => STATE.with(|s| {
            let mut s = s.borrow_mut();
            s.redact = set;
            let mut out = String::from("{\"ok\":true,");
            let state = redact_state_json(&s.redact);
            // splice: {"ok":true,"wholeContent":…}
            out.push_str(&state[1..]);
            out
        }),
        Err(e) => {
            let mut out = String::from("{\"ok\":false,\"error\":");
            json::escape_into(&mut out, &e);
            out.push('}');
            out
        }
    }
}

/// Serialise the current redactions for `localStorage` / file export.
#[wasm_bindgen]
pub fn redact_dump(chat_key: &str, saved_at: &str) -> String {
    STATE.with(|s| s.borrow().redact.to_json(chat_key, saved_at))
}
