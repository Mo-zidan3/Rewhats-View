//! Hide identities and phone-number masking.
//!
//! When identity hiding is enabled, every participant name found in message
//! text, system notices, mentions or attachment names is replaced with that
//! sender's per-chat alias (keyed by sender index, never by the name itself).
//! Participant names and phone-like sequences are matched in the Rust core
//! with Arabic-aware folding and word boundaries. Phone masking replaces
//! phone-like sequences (`+`, separators, at least seven digits) with block
//! characters.

use std::collections::BTreeMap;

use crate::normalize;

/// Block character used for masked phone-like sequences.
pub const BLOCK: char = '\u{2588}';

#[derive(Clone, Debug, Default)]
pub struct IdentityConfig {
    pub hide_names: bool,
    pub mask_phones: bool,
    /// Alias labels keyed by sender index. Missing/empty entries fall back to
    /// `Person N` (1-based, first-appearance order).
    pub aliases: BTreeMap<u16, String>,
}

impl IdentityConfig {
    pub fn active(&self) -> bool {
        self.hide_names || self.mask_phones
    }

    pub fn alias(&self, index: u16) -> String {
        if let Some(label) = self.aliases.get(&index) {
            if !label.is_empty() {
                return label.clone();
            }
        }
        format!("Person {}", index as u32 + 1)
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Segment {
    /// UTF-16 range in the masked text.
    pub masked: (u32, u32),
    /// UTF-16 range in the raw text.
    pub raw: (u32, u32),
    /// True when the segment is an alias or block replacement.
    pub replaced: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct MaskedText {
    pub text: String,
    pub segments: Vec<Segment>,
}

impl MaskedText {
    /// Map a UTF-16 range in the masked text back to raw-text ranges.
    pub fn raw_spans_for(&self, start: u32, end: u32) -> Vec<(u32, u32)> {
        let mut out = Vec::new();
        for seg in &self.segments {
            let a = start.max(seg.masked.0);
            let b = end.min(seg.masked.1);
            if a >= b {
                continue;
            }
            if seg.replaced {
                out.push(seg.raw);
            } else {
                let ds = a - seg.masked.0;
                let de = b - seg.masked.0;
                out.push((seg.raw.0 + ds, seg.raw.0 + de));
            }
        }
        out
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Kind {
    Name(u16),
    Phone,
}

#[derive(Clone, Copy, Debug)]
struct Hit {
    start: u32,
    end: u32,
    byte_start: usize,
    kind: Kind,
}

fn is_word(c: char) -> bool {
    c.is_alphanumeric() || c == '_'
}

fn char_before_utf16(text: &str, off: u32) -> Option<char> {
    let mut units = 0u32;
    let mut prev = None;
    for ch in text.chars() {
        if units >= off {
            break;
        }
        prev = Some(ch);
        units += ch.len_utf16() as u32;
    }
    prev
}

fn char_after_utf16(text: &str, off: u32) -> Option<char> {
    let mut units = 0u32;
    for ch in text.chars() {
        if units >= off {
            return Some(ch);
        }
        units += ch.len_utf16() as u32;
    }
    None
}

fn boundary_ok(text: &str, start: u32, end: u32) -> bool {
    !char_before_utf16(text, start).is_some_and(is_word)
        && !char_after_utf16(text, end).is_some_and(is_word)
}

fn utf16_to_byte(text: &str, off: u32) -> usize {
    let mut units = 0u32;
    for (b, ch) in text.char_indices() {
        if units >= off {
            return b;
        }
        units += ch.len_utf16() as u32;
    }
    text.len()
}

/// Every whole-word occurrence of `name` in `text`, folded for Arabic
/// (hamza carriers, diacritics, tatweel, ya/alef-maqsura, ta-marbuta).
pub fn name_spans(text: &str, name: &str) -> Vec<(u32, u32)> {
    if name.trim().is_empty() {
        return Vec::new();
    }
    let hay = normalize::fold(text, true);
    let ndl = normalize::fold(name, true);
    if ndl.chars.is_empty() || hay.chars.len() < ndl.chars.len() {
        return Vec::new();
    }
    let mut out = Vec::new();
    let last = hay.chars.len() - ndl.chars.len();
    let mut i = 0;
    while i <= last {
        if hay.chars[i..i + ndl.chars.len()] == ndl.chars[..] {
            let start = hay.spans[i].0;
            let end = hay.spans[i + ndl.chars.len() - 1].1;
            if boundary_ok(text, start, end) {
                out.push((start, end));
                i += ndl.chars.len();
                continue;
            }
        }
        i += 1;
    }
    out
}

fn is_digit(c: char) -> bool {
    matches!(c, '0'..='9' | '\u{0660}'..='\u{0669}' | '\u{06F0}'..='\u{06F9}')
}

fn is_phone_sep(c: char) -> bool {
    matches!(
        c,
        ' ' | '\t' | '-' | '.' | '(' | ')' | '\u{00a0}' | '\u{202f}' | '\u{2009}'
    )
}

/// Every phone-like sequence: optional `+`, digits and separators, at least
/// seven digits, bounded so it never cuts into a larger word or digit run.
pub fn phone_spans(text: &str) -> Vec<(u32, u32)> {
    let chars: Vec<(char, u32, u32, usize)> = {
        let mut v = Vec::with_capacity(text.len());
        let mut units = 0u32;
        for (b, ch) in text.char_indices() {
            let len = ch.len_utf16() as u32;
            v.push((ch, units, units + len, b));
            units += len;
        }
        v
    };
    let mut out = Vec::new();
    let mut i = 0;
    while i < chars.len() {
        let (c, start, _, _) = chars[i];
        let starts_phone = c == '+' || c == '(' || is_digit(c);
        if !starts_phone || (i > 0 && is_word(chars[i - 1].0)) {
            i += 1;
            continue;
        }
        let mut j = i;
        let mut digits = 0u32;
        let mut last_digit_end = None;
        while j < chars.len() {
            let ch = chars[j].0;
            if is_digit(ch) {
                digits += 1;
                last_digit_end = Some(chars[j].2);
                j += 1;
            } else if is_phone_sep(ch) {
                j += 1;
            } else {
                break;
            }
        }
        if digits >= 7 {
            let end = last_digit_end.unwrap_or(start);
            let after_ok = !char_after_utf16(text, end).is_some_and(is_word);
            if after_ok {
                out.push((start, end));
                i = j;
                continue;
            }
        }
        i += 1;
    }
    out
}

fn collect_names(text: &str, names: &[String]) -> Vec<Hit> {
    let mut hits = Vec::new();
    for (idx, name) in names.iter().enumerate() {
        for (start, end) in name_spans(text, name) {
            hits.push(Hit {
                start,
                end,
                byte_start: utf16_to_byte(text, start),
                kind: Kind::Name(idx as u16),
            });
        }
    }
    hits
}

fn collect_phones(text: &str) -> Vec<Hit> {
    phone_spans(text)
        .into_iter()
        .map(|(start, end)| Hit {
            start,
            end,
            byte_start: utf16_to_byte(text, start),
            kind: Kind::Phone,
        })
        .collect()
}

fn select_hits(mut names: Vec<Hit>, mut phones: Vec<Hit>) -> Vec<Hit> {
    // Longer (or earlier-starting) name matches win over overlapping ones.
    names.sort_by(|a, b| {
        a.start
            .cmp(&b.start)
            .then(b.end.cmp(&a.end))
            .then(a.kind.cmp_key().cmp(&b.kind.cmp_key()))
    });
    let mut chosen: Vec<Hit> = Vec::new();
    for h in names {
        if chosen.last().is_some_and(|p| h.start < p.end) {
            continue;
        }
        chosen.push(h);
    }
    phones.sort_by(|a, b| a.start.cmp(&b.start).then(b.end.cmp(&a.end)));
    for h in phones {
        if chosen.iter().any(|p| h.start < p.end && h.end > p.start) {
            continue;
        }
        chosen.push(h);
    }
    chosen.sort_by_key(|h| h.start);
    chosen
}

impl Kind {
    fn cmp_key(self) -> u16 {
        match self {
            Kind::Name(n) => n,
            Kind::Phone => u16::MAX,
        }
    }
}

/// Mask `text` according to the identity config.
///
/// * `names` are the chat's sender names in sender-index order.
/// * When `hide_names` is on, every whole-word participant name is replaced
///   with that sender's alias.
/// * When `mask_phones` is on, every remaining phone-like sequence is
///   replaced with block characters.
pub fn mask_text(text: &str, names: &[String], cfg: &IdentityConfig) -> MaskedText {
    if !cfg.active() || text.is_empty() {
        return MaskedText {
            text: text.to_string(),
            segments: vec![Segment {
                masked: (0, text.encode_utf16().count() as u32),
                raw: (0, text.encode_utf16().count() as u32),
                replaced: false,
            }],
        };
    }
    let name_hits = if cfg.hide_names {
        collect_names(text, names)
    } else {
        Vec::new()
    };
    let phone_hits = if cfg.mask_phones {
        collect_phones(text)
    } else {
        Vec::new()
    };
    let hits = select_hits(name_hits, phone_hits);
    let mut out = String::with_capacity(text.len() + 32);
    let mut segments = Vec::new();
    let mut raw_at = 0u32;
    let mut masked_at = 0u32;
    for h in hits {
        if h.start < raw_at {
            continue;
        }
        if h.start > raw_at {
            let piece = &text[utf16_to_byte(text, raw_at)..h.byte_start];
            let len = piece.encode_utf16().count() as u32;
            out.push_str(piece);
            segments.push(Segment {
                masked: (masked_at, masked_at + len),
                raw: (raw_at, h.start),
                replaced: false,
            });
            masked_at += len;
        }
        let replacement = match h.kind {
            Kind::Name(idx) => cfg.alias(idx),
            Kind::Phone => {
                let n = (h.end - h.start).max(1) as usize;
                BLOCK.to_string().repeat(n)
            }
        };
        let repl_len = replacement.encode_utf16().count() as u32;
        out.push_str(&replacement);
        segments.push(Segment {
            masked: (masked_at, masked_at + repl_len),
            raw: (h.start, h.end),
            replaced: true,
        });
        masked_at += repl_len;
        raw_at = h.end;
    }
    if (raw_at as usize) < text.encode_utf16().count() {
        let piece = &text[utf16_to_byte(text, raw_at)..];
        let len = piece.encode_utf16().count() as u32;
        out.push_str(piece);
        segments.push(Segment {
            masked: (masked_at, masked_at + len),
            raw: (raw_at, raw_at + len),
            replaced: false,
        });
    }
    MaskedText {
        text: out,
        segments,
    }
}

/// Mask a sender's displayed name. With identity hiding on, the caller uses
/// the sender index → alias; this helper handles plain phone masking when
/// only phone masking is enabled.
pub fn mask_phone_only(text: &str, mask_phones: bool) -> String {
    let cfg = IdentityConfig {
        hide_names: false,
        mask_phones,
        aliases: BTreeMap::new(),
    };
    mask_text(text, &[], &cfg).text
}

#[cfg(test)]
mod tests {
    use super::*;

    fn names(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn exact_names_whole_word_and_arabic_folding() {
        let ns = names(&["Alice Carter", "أحمد سامي", "Ali"]);
        let cfg = IdentityConfig {
            hide_names: true,
            mask_phones: false,
            aliases: BTreeMap::new(),
        };
        let m = mask_text(
            "Alice Carter and Alice told أحمد سامي: أحمـــد سامي!",
            &ns,
            &cfg,
        );
        assert_eq!(m.text, "Person 1 and Alice told Person 2: Person 2!");
        assert!(!m.text.contains("Alice Carter"));
        assert!(!m.text.contains("أحمد سامي"));
        assert!(!m.text.contains("أحمـــد"));
        // A first name alone is free text and is not guessed.
        assert_eq!(mask_text("أحمـــد فقط", &ns, &cfg).text, "أحمـــد فقط");
    }

    #[test]
    fn boundaries_reject_substrings_inside_words() {
        let ns = names(&["Ali", "Bob"]);
        let cfg = IdentityConfig {
            hide_names: true,
            mask_phones: false,
            aliases: BTreeMap::new(),
        };
        let m = mask_text("Alina and Bobby and @Bob, Ali!", &ns, &cfg);
        assert_eq!(m.text, "Alina and Bobby and @Person 2, Person 1!");
    }

    #[test]
    fn keys_are_sender_indices_and_defaults_are_person_n() {
        let cfg = IdentityConfig {
            hide_names: true,
            mask_phones: false,
            aliases: BTreeMap::from([(1, "Friend".to_string())]),
        };
        assert_eq!(cfg.alias(0), "Person 1");
        assert_eq!(cfg.alias(1), "Friend");
        assert_eq!(cfg.alias(2), "Person 3");
    }

    #[test]
    fn phone_like_sequences_become_blocks() {
        let cfg = IdentityConfig {
            hide_names: false,
            mask_phones: true,
            aliases: BTreeMap::new(),
        };
        let text = "Call +1 (555) 123-4567 or 0555123456, not 12345 or 2024-01-05x";
        let m = mask_text(text, &[], &cfg);
        assert!(m.text.contains('█'));
        assert!(!m.text.contains("555"));
        assert!(!m.text.contains("0555123456"));
        assert!(m.text.contains("12345"));
        assert!(m.text.contains("2024-01-05x"));
        assert_eq!(phone_spans("+966 50 123 4567").len(), 1);
        assert_eq!(phone_spans("123456").len(), 0);
    }

    #[test]
    fn name_wins_over_phone_when_sender_name_is_a_number() {
        let ns = names(&["+1 555 123 4567"]);
        let cfg = IdentityConfig {
            hide_names: true,
            mask_phones: true,
            aliases: BTreeMap::from([(0, "Person 1".to_string())]),
        };
        let m = mask_text("Reach +1 555 123 4567 now", &ns, &cfg);
        assert_eq!(m.text, "Reach Person 1 now");
    }

    #[test]
    fn mapping_tracks_replaced_and_unchanged_ranges() {
        let ns = names(&["Alice"]);
        let cfg = IdentityConfig {
            hide_names: true,
            mask_phones: false,
            aliases: BTreeMap::new(),
        };
        let m = mask_text("Hi Alice!", &ns, &cfg);
        assert_eq!(m.text, "Hi Person 1!");
        let spans = m.raw_spans_for(3, 11);
        assert_eq!(spans, vec![(3, 8)]);
    }
}
