//! Arabic-aware normalisation.
//!
//! WhatsApp chats mix hamza carriers (`أ إ آ` → `ا`), diacritics (`حركات`),
//! tatweel (`ـــ`) and loose `ى/ئ/ة` spellings, so searching for `احمد` must
//! also find `أحمـــد`. The same fold is used to build the search index and to
//! map a hit back onto the **original** characters, so highlighting always
//! wraps exactly what the user typed — never the normalised form.

/// Any character in the Arabic block.
pub fn is_arabic(s: &str) -> bool {
    s.chars().any(|c| ('\u{0600}'..='\u{06ff}').contains(&c))
}

/// `true` for the marks that are dropped entirely (they occupy no position in
/// the normalised text).
fn is_dropped(cp: u32) -> bool {
    (0x064B..=0x0652).contains(&cp)   // fatha, damma, kasra … sukun, shadda
        || cp == 0x0670               // superscript alef
        || cp == 0x0640               // tatweel
        || (0x06D6..=0x06ED).contains(&cp) // quranic annotation marks
}

fn unify(cp: u32) -> Option<char> {
    let out = match cp {
        0x0623 | 0x0625 | 0x0622 | 0x0671 => '\u{0627}', // أ إ آ ٱ → ا
        0x0649 | 0x0626 => '\u{064A}',                   // ى ئ → ي
        0x0624 => '\u{0648}',                            // ؤ → و
        0x0629 => '\u{0647}',                            // ة → ه
        _ => return None,
    };
    Some(out)
}

/// Fold a single character, or `None` when it is dropped.
pub fn fold_char(ch: char) -> Option<char> {
    let cp = ch as u32;
    if is_dropped(cp) {
        return None;
    }
    let ch = unify(cp).unwrap_or(ch);
    // keep the mapping 1:1 — a multi-char lowercase (İ → i̇) is left as is
    let mut lower = ch.to_lowercase();
    let first = lower.next()?;
    if lower.next().is_none() {
        Some(first)
    } else {
        Some(ch)
    }
}

/// Folded text (used for the index and for the query).
pub fn normalize(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        if let Some(f) = fold_char(ch) {
            out.push(f);
        }
    }
    out
}

/// Folded text plus, for every folded character, its `[start, end)` span in the
/// original string measured in **UTF-16 code units** (what the DOM uses).
pub struct Folded {
    pub chars: Vec<char>,
    pub spans: Vec<(u32, u32)>,
}

pub fn fold(s: &str, arabic: bool) -> Folded {
    let mut chars = Vec::with_capacity(s.len());
    let mut spans = Vec::with_capacity(s.len());
    let mut off = 0u32;
    for ch in s.chars() {
        let len = ch.len_utf16() as u32;
        let folded = if arabic {
            fold_char(ch)
        } else {
            let mut lower = ch.to_lowercase();
            let first = lower.next();
            match (first, lower.next()) {
                (Some(f), None) => Some(f),
                _ => Some(ch),
            }
        };
        if let Some(f) = folded {
            chars.push(f);
            spans.push((off, off + len));
        }
        off += len;
    }
    Folded { chars, spans }
}

/// Every non-overlapping match of `needle` in `haystack`, as UTF-16 spans of
/// the original text. `arabic` selects the Arabic fold for both sides.
pub fn match_spans(haystack: &str, needle: &str, arabic: bool) -> Vec<(u32, u32)> {
    if needle.is_empty() {
        return Vec::new();
    }
    let hay = fold(haystack, arabic);
    let ndl = fold(needle, arabic);
    if ndl.chars.is_empty() {
        return Vec::new();
    }
    let mut out = Vec::new();
    if hay.chars.len() < ndl.chars.len() {
        return out;
    }
    let last = hay.chars.len() - ndl.chars.len();
    let mut i = 0;
    while i <= last {
        if hay.chars[i..i + ndl.chars.len()] == ndl.chars[..] {
            let start = hay.spans[i].0;
            let end = hay.spans[i + ndl.chars.len() - 1].1;
            out.push((start, end));
            i += ndl.chars.len();
        } else {
            i += 1;
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unifies_hamza_and_ya_and_ta_marbuta() {
        assert_eq!(normalize("أحمد"), "احمد");
        assert_eq!(normalize("إبراهيم"), "ابراهيم");
        assert_eq!(normalize("آمن"), "امن");
        assert_eq!(normalize("مصطفى"), "مصطفي");
        assert_eq!(normalize("فاطمة"), "فاطمه");
        assert_eq!(normalize("مؤمن"), "مومن");
        assert_eq!(normalize("سؤال"), "سوال");
        assert_eq!(normalize("عائلة"), "عايله");
    }

    #[test]
    fn drops_diacritics_and_tatweel() {
        assert_eq!(normalize("أَحْمَد"), "احمد");
        assert_eq!(normalize("أحمـــد"), "احمد");
        assert_eq!(normalize("مُحَمَّد"), "محمد");
        assert_eq!(normalize("قُرْآن"), "قران");
    }

    #[test]
    fn keeps_latin_and_digits() {
        assert_eq!(normalize("Hello 123"), "hello 123");
        assert_eq!(normalize("İstanbul"), "İstanbul"); // 1:1 mapping kept
        assert_eq!(normalize("😀 مرحبا"), "😀 مرحبا");
    }

    #[test]
    fn matches_across_hamza_forms() {
        let text = "صباح الخير يا أحمد";
        let spans = match_spans(text, "احمد", true);
        assert_eq!(spans.len(), 1);
        let (s, e) = spans[0];
        let slice: String = text
            .encode_utf16()
            .skip(s as usize)
            .take((e - s) as usize)
            .map(|u| char::from_u32(u as u32).unwrap_or('\u{fffd}'))
            .collect();
        assert_eq!(slice, "أحمد");
    }

    #[test]
    fn matches_across_tatweel_with_exact_span() {
        let text = "قلت له أحمـــد أمس";
        let spans = match_spans(text, "أحمد", true);
        assert_eq!(spans.len(), 1);
        // "أحمـــد" starts after "قلت له " (7 chars) and is 7 chars long
        assert_eq!(spans[0], (7, 14));
    }

    #[test]
    fn astral_offsets_are_utf16() {
        let text = "😀😀 مرحبا";
        let spans = match_spans(text, "مرحبا", true);
        assert_eq!(spans, vec![(5, 10)]);
    }

    #[test]
    fn latin_case_insensitive() {
        let spans = match_spans("Hello World", "WORLD", false);
        assert_eq!(spans, vec![(6, 11)]);
    }

    #[test]
    fn multiple_non_overlapping() {
        let spans = match_spans("aa aa aa", "aa", false);
        assert_eq!(spans, vec![(0, 2), (3, 5), (6, 8)]);
    }

    #[test]
    fn detects_arabic() {
        assert!(is_arabic("مرحبا"));
        assert!(is_arabic("hello مرحبا"));
        assert!(!is_arabic("hello"));
        assert!(!is_arabic("123"));
    }
}
