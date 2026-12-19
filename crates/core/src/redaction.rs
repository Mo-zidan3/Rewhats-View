//! Redaction data model.
//!
//! A redaction is **offset based**: the message number plus UTF-16
//! `[start, end)` ranges into that message's original text. The text itself is
//! never stored, so an exported redaction file or a `localStorage` cache cannot
//! leak the secret it is meant to hide.
//!
//! The same JSON document is used for the `localStorage` cache and for the
//! `.json` file a user can keep next to the chat export (the file is the source
//! of truth, `localStorage` is only a cache — see `docs/REDACTION.md`).
//!
//! There is one file format: `{"format":1,...}`.

use crate::json::{self, Json};
use std::collections::BTreeMap;

pub const FORMAT: u32 = 1;

/// A UTF-16 half-open range `[start, end)` into a message's original text.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct Span {
    pub start: u32,
    pub end: u32,
}

impl Span {
    pub fn new(start: u32, end: u32) -> Self {
        Span { start, end }
    }
    pub fn is_empty(self) -> bool {
        self.start >= self.end
    }
    pub fn overlaps(self, start: u32, end: u32) -> bool {
        start < self.end && end > self.start
    }
}

#[derive(Default, Clone, Debug, PartialEq)]
pub struct RedactionSet {
    /// Message indices whose whole text is replaced by a fixed placeholder.
    pub whole_content: Vec<u32>,
    /// Message indices whose attachment is replaced by a plain box.
    pub whole_media: Vec<u32>,
    /// Message index → redacted UTF-16 ranges (sorted, merged, de-duplicated).
    pub partial: BTreeMap<u32, Vec<Span>>,
}

impl RedactionSet {
    /// Toggle a whole bubble / whole attachment. Returns the new state.
    pub fn toggle_whole(&mut self, idx: u32, media: bool) -> bool {
        let list = if media {
            &mut self.whole_media
        } else {
            &mut self.whole_content
        };
        if let Some(pos) = list.iter().position(|&i| i == idx) {
            list.remove(pos);
            false
        } else {
            list.push(idx);
            true
        }
    }

    /// Add one UTF-16 range. Overlapping/adjacent ranges are merged.
    pub fn add_partial(&mut self, idx: u32, start: u32, end: u32) -> bool {
        if start >= end {
            return false;
        }
        let entry = self.partial.entry(idx).or_default();
        if entry.iter().any(|r| r.start <= start && r.end >= end) {
            return false;
        }
        entry.push(Span::new(start, end));
        entry.sort();
        let mut merged: Vec<Span> = Vec::with_capacity(entry.len());
        for r in entry.drain(..) {
            if let Some(last) = merged.last_mut() {
                if r.start <= last.end {
                    last.end = last.end.max(r.end);
                    continue;
                }
            }
            merged.push(r);
        }
        *entry = merged;
        true
    }

    /// Remove one exact range (the one attached to a rendered redaction span).
    pub fn remove_partial(&mut self, idx: u32, start: u32, end: u32) -> bool {
        let Some(entry) = self.partial.get_mut(&idx) else {
            return false;
        };
        let before = entry.len();
        entry.retain(|r| !(r.start == start && r.end == end));
        let removed = entry.len() != before;
        if entry.is_empty() {
            self.partial.remove(&idx);
        }
        removed
    }

    pub fn ranges(&self, idx: u32) -> &[Span] {
        self.partial.get(&idx).map_or(&[], Vec::as_slice)
    }

    /// True when `[start, end)` overlaps any redacted range in this message.
    pub fn overlaps(&self, idx: u32, start: u32, end: u32) -> bool {
        self.ranges(idx).iter().any(|r| r.overlaps(start, end))
    }

    pub fn clear(&mut self) {
        self.whole_content.clear();
        self.whole_media.clear();
        self.partial.clear();
    }

    pub fn is_empty(&self) -> bool {
        self.whole_content.is_empty() && self.whole_media.is_empty() && self.partial.is_empty()
    }

    /// (whole text, whole media, partial ranges) — what the UI reports.
    pub fn counts(&self) -> (usize, usize, usize) {
        let partial = self.partial.values().map(Vec::len).sum();
        (self.whole_content.len(), self.whole_media.len(), partial)
    }

    pub fn total(&self) -> usize {
        let (a, b, c) = self.counts();
        a + b + c
    }

    /// The document written to `localStorage` and to the exported `.json`.
    /// The single format stores offsets only — no message text.
    pub fn to_json(&self, chat_key: &str, saved_at: &str) -> String {
        let mut out = String::with_capacity(128);
        out.push_str("{\"format\":");
        out.push_str(&FORMAT.to_string());
        out.push_str(",\"chatKey\":");
        json::escape_into(&mut out, chat_key);
        out.push_str(",\"savedAt\":");
        json::escape_into(&mut out, saved_at);
        out.push_str(",\"wholeContent\":");
        push_nums(&mut out, &self.whole_content);
        out.push_str(",\"wholeMedia\":");
        push_nums(&mut out, &self.whole_media);
        out.push_str(",\"partial\":[");
        for (n, (idx, spans)) in self.partial.iter().enumerate() {
            if n > 0 {
                out.push(',');
            }
            out.push_str("{\"idx\":");
            out.push_str(&idx.to_string());
            out.push_str(",\"ranges\":[");
            for (k, s) in spans.iter().enumerate() {
                if k > 0 {
                    out.push(',');
                }
                out.push('[');
                out.push_str(&s.start.to_string());
                out.push(',');
                out.push_str(&s.end.to_string());
                out.push(']');
            }
            out.push_str("]}");
        }
        out.push_str("]}");
        out
    }

    /// Parse a redactions document. The only accepted format is
    /// `{"format":1,...}` with UTF-16 offset ranges; it works without the chat.
    pub fn from_json(src: &str) -> Result<Self, String> {
        let v = json::parse(src).map_err(|e| format!("Not a redactions file: {e}"))?;
        let format = v
            .get("format")
            .and_then(Json::as_f64)
            .ok_or_else(|| "Not a redactions file".to_string())?;
        if format != FORMAT as f64 {
            return Err("Not a redactions file".to_string());
        }
        let mut set = RedactionSet::default();
        if let Some(arr) = v.get("wholeContent").and_then(Json::as_arr) {
            for it in arr {
                if let Some(n) = it.as_u32() {
                    if !set.whole_content.contains(&n) {
                        set.whole_content.push(n);
                    }
                }
            }
        }
        if let Some(arr) = v.get("wholeMedia").and_then(Json::as_arr) {
            for it in arr {
                if let Some(n) = it.as_u32() {
                    if !set.whole_media.contains(&n) {
                        set.whole_media.push(n);
                    }
                }
            }
        }
        if let Some(arr) = v.get("partial").and_then(Json::as_arr) {
            for it in arr {
                let Some(idx) = it.get("idx").and_then(Json::as_u32) else {
                    continue;
                };
                if let Some(ranges) = it.get("ranges").and_then(Json::as_arr) {
                    for r in ranges {
                        let Some(pair) = r.as_arr() else { continue };
                        if pair.len() != 2 {
                            continue;
                        }
                        if let (Some(s), Some(e)) = (pair[0].as_u32(), pair[1].as_u32()) {
                            set.add_partial(idx, s, e);
                        }
                    }
                }
            }
        }
        Ok(set)
    }
}

fn push_nums(out: &mut String, nums: &[u32]) {
    out.push('[');
    for (i, n) in nums.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        out.push_str(&n.to_string());
    }
    out.push(']');
}

/// FNV-1a hash over UTF-16 code units, used to key per-chat caches.
pub fn chat_key(filename: &str, count: usize, first_day: &str, last_day: &str) -> String {
    let seed = format!("{}|{}|{}|{}", filename, count, first_day, last_day);
    let mut h: u32 = 2166136261;
    for unit in seed.encode_utf16() {
        h ^= unit as u32;
        h = h.wrapping_mul(16777619);
    }
    format!("{:x}", h)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn toggle_and_counts() {
        let mut r = RedactionSet::default();
        assert!(r.toggle_whole(3, false));
        assert!(r.toggle_whole(5, true));
        assert!(r.add_partial(7, 0, 6));
        assert!(!r.add_partial(7, 0, 6)); // de-duplicated
        assert_eq!(r.counts(), (1, 1, 1));
        assert!(!r.toggle_whole(3, false)); // toggled back off
        assert_eq!(r.counts(), (0, 1, 1));
    }

    #[test]
    fn ranges_merge_and_remove() {
        let mut r = RedactionSet::default();
        assert!(r.add_partial(2, 10, 20));
        assert!(r.add_partial(2, 18, 25));
        assert_eq!(r.ranges(2), &[Span::new(10, 25)]);
        assert!(!r.add_partial(2, 12, 14));
        assert!(r.remove_partial(2, 10, 25));
        assert!(r.partial.is_empty());
    }

    #[test]
    fn roundtrip_json_is_offset_only() {
        let mut r = RedactionSet::default();
        r.toggle_whole(1, false);
        r.toggle_whole(2, true);
        r.add_partial(9, 4, 9);
        r.add_partial(9, 12, 15);
        let s = r.to_json("abc", "2026-01-02T03:04:05.000Z");
        let back = RedactionSet::from_json(&s).unwrap();
        assert_eq!(r, back);
        assert!(s.starts_with("{\"format\":1,\"chatKey\":\"abc\""));
        assert!(s.contains("\"ranges\":[[4,9],[12,15]]"));
        assert!(!s.contains("محمد"));
        assert!(!s.contains("secret"));
        assert!(!s.contains("\"version\""));
    }

    #[test]
    fn accepts_format_1_without_chat() {
        let f1 = r#"{"format":1,"chatKey":"k","partial":[{"idx":4,"ranges":[[2,6]]}]}"#;
        let set = RedactionSet::from_json(f1).unwrap();
        assert_eq!(set.ranges(4), &[Span::new(2, 6)]);
    }

    #[test]
    fn rejects_other_formats_and_text_formats() {
        assert!(RedactionSet::from_json("{}").is_err());
        assert!(RedactionSet::from_json("[]").is_err());
        assert!(RedactionSet::from_json("not json").is_err());
        assert!(RedactionSet::from_json(r#"{"format":0}"#).is_err());
        assert!(RedactionSet::from_json(r#"{"format":2}"#).is_err());
        assert!(
            RedactionSet::from_json(r#"{"version":1,"partial":[{"idx":0,"text":"x"}]}"#).is_err()
        );
        assert!(
            RedactionSet::from_json(r#"{"format":1,"partial":[{"idx":0,"texts":["x"]}]}"#).is_ok()
        );
    }

    #[test]
    fn chat_key_is_stable() {
        assert_eq!(chat_key("a.zip", 1, "2024-01-01", "2024-01-02"), "5694937b");
    }
}
