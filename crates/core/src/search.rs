//! In-memory search index over parsed messages.
//!
//! One fold covers both search modes: Latin queries are simply lowercase
//! contains (the fold lowercases too), and Arabic queries also get hamza /
//! ya / ta-marbuta unification, diacritic and tatweel removal. Both modes
//! share one pass of work and no per-keystroke re-normalisation.

use crate::normalize::{self, is_arabic};
use crate::parser::Message;

pub struct SearchIndex {
    text: Vec<String>,
    file: Vec<String>,
    len: usize,
}

impl SearchIndex {
    pub fn build(messages: &[Message]) -> Self {
        let texts: Vec<String> = messages.iter().map(|m| m.text.clone()).collect();
        let files: Vec<String> = messages
            .iter()
            .map(|m| m.file.clone().unwrap_or_default())
            .collect();
        Self::build_parts(&texts, &files)
    }

    /// Build from already-decided text/file strings (used for the identity
    /// masked view, where search must never see the raw names or numbers).
    pub fn build_parts(texts: &[String], files: &[String]) -> Self {
        let len = texts.len().min(files.len());
        let mut text = Vec::with_capacity(len);
        let mut file = Vec::with_capacity(len);
        for i in 0..len {
            text.push(normalize::normalize(&texts[i]));
            file.push(normalize::normalize(&files[i]));
        }
        SearchIndex { text, file, len }
    }

    pub fn len(&self) -> usize {
        self.len
    }

    pub fn is_empty(&self) -> bool {
        self.len == 0
    }

    /// Indices of every message whose text or attachment name contains the
    /// query, ascending.
    pub fn query(&self, q: &str) -> Vec<u32> {
        let needle = normalize::normalize(q.trim());
        if needle.is_empty() {
            return Vec::new();
        }
        let mut out = Vec::new();
        for i in 0..self.len {
            if self.text[i].contains(&needle) || self.file[i].contains(&needle) {
                out.push(i as u32);
            }
        }
        out
    }

    /// True when the query should use the Arabic fold for highlighting too.
    pub fn query_is_arabic(q: &str) -> bool {
        is_arabic(q)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::parser::{parse, Kind, Message};

    fn msg(text: &str, file: Option<&str>) -> Message {
        Message {
            day: 0,
            time: "10:00".into(),
            sender: Some(0),
            text: text.into(),
            file: file.map(str::to_string),
            kind: Kind::Normal,
            omitted: false,
            missed: false,
            secured: false,
        }
    }

    #[test]
    fn finds_arabic_hamza_variants() {
        let msgs = vec![
            msg("صباح الخير يا أحمد", None),
            msg("كيف حالك", None),
            msg("أحمـــد هنا", None),
            msg("nothing to see", None),
        ];
        let idx = SearchIndex::build(&msgs);
        assert_eq!(idx.query("احمد"), vec![0, 2]);
        assert_eq!(idx.query("أحمد"), vec![0, 2]);
        assert_eq!(idx.query("أحمـــد"), vec![0, 2]);
    }

    #[test]
    fn finds_ya_and_ta_marbuta_variants() {
        let msgs = vec![
            msg("مصطفى ذهب", None),
            msg("فاطمة قالت", None),
            msg("مصطفي ايضا", None),
        ];
        let idx = SearchIndex::build(&msgs);
        assert_eq!(idx.query("مصطفى"), vec![0, 2]);
        assert_eq!(idx.query("مصطفي"), vec![0, 2]);
        assert_eq!(idx.query("فاطمه"), vec![1]);
        assert_eq!(idx.query("فاطمة"), vec![1]);
    }

    #[test]
    fn searches_attachment_names() {
        let msgs = vec![
            msg("", Some("IMG-2023-تقرير.pdf")),
            msg("hello", Some("photo.jpg")),
        ];
        let idx = SearchIndex::build(&msgs);
        assert_eq!(idx.query("تقرير"), vec![0]);
        assert_eq!(idx.query("photo"), vec![1]);
        assert_eq!(idx.query("jpg"), vec![1]);
    }

    #[test]
    fn latin_is_case_insensitive() {
        let msgs = vec![msg("Hello World", None), msg("goodbye", None)];
        let idx = SearchIndex::build(&msgs);
        assert_eq!(idx.query("WORLD"), vec![0]);
        assert_eq!(idx.query("hello"), vec![0]);
    }

    #[test]
    fn empty_query_matches_nothing() {
        let msgs = vec![msg("x", None)];
        let idx = SearchIndex::build(&msgs);
        assert!(idx.query("   ").is_empty());
        assert!(idx.query("").is_empty());
    }

    #[test]
    fn diacritics_only_query_matches_nothing() {
        let msgs = vec![msg("مرحبا", None)];
        let idx = SearchIndex::build(&msgs);
        assert!(idx.query("َُِ").is_empty());
    }

    #[test]
    fn parses_and_indexes_a_real_export() {
        let text = "\
12/31/23, 9:41 PM - Alice: صباح الخير
12/31/23, 9:42 PM - Bob: Good morning
";
        let chat = parse(text).unwrap();
        let idx = SearchIndex::build(&chat.messages);
        assert_eq!(idx.query("صباح"), vec![0]);
        assert_eq!(idx.query("MORNING"), vec![1]);
    }
}
