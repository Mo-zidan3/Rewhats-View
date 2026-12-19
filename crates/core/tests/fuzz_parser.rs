//! Deterministic fuzz-style parser tests.
//!
//! No external fuzzer or proptest dependency: a fixed xorshift stream drives
//! random strings, random export-shaped lines, and mutations/truncations of
//! the generated fixtures in `target/fixtures`. The parser must never panic and every successful
//! result must satisfy the same structural invariants.

use rewhatsview_core::parser::{parse, parse_with, Chat, DateOrder, Format, Kind};
use std::collections::HashSet;

struct Rng(u64);

impl Rng {
    fn new(seed: u64) -> Self {
        Rng(seed.max(1))
    }
    fn next(&mut self) -> u32 {
        let mut x = self.0;
        x ^= x >> 12;
        x ^= x << 25;
        x ^= x >> 27;
        self.0 = x;
        (x.wrapping_mul(0x2545_F491_4F6C_DD1D) >> 32) as u32
    }
    fn below(&mut self, n: u32) -> u32 {
        if n == 0 {
            0
        } else {
            self.next() % n
        }
    }
    fn pick<'a, T>(&mut self, items: &'a [T]) -> &'a T {
        &items[self.below(items.len() as u32) as usize]
    }
}

const CHARS: &[char] = &[
    '0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '/', ':', ' ', ',', '[', ']', '-', 'A', 'l',
    'i', 'c', 'e', 'O', 'm', 'a', 'r', '\n', '\r', '\t', '<', '>', ';', '&', '"', '\'', '\\', 'م',
    'ح', 'د', 'أ', 'ه', 'ي', '\u{202e}', '\u{202c}', '\u{202f}', '\u{200b}', '\u{feff}', '🎉',
];

fn random_text(rng: &mut Rng, max_len: usize) -> String {
    let len = rng.below(max_len as u32 + 1) as usize;
    let mut s = String::with_capacity(len);
    for _ in 0..len {
        s.push(*rng.pick(CHARS));
    }
    s
}

fn random_export(rng: &mut Rng, lines: usize) -> String {
    let mut out = String::new();
    for _ in 0..lines {
        let pick = rng.below(10);
        if pick < 3 {
            // continuation / random garbage line
            out.push_str(&random_text(rng, 40));
            out.push('\n');
            continue;
        }
        let day = rng.below(40);
        let month = rng.below(15);
        let year = 20 + rng.below(10);
        let hour = rng.below(30);
        let minute = rng.below(80);
        let second = rng.below(80);
        let sender = if rng.below(4) == 0 {
            String::new()
        } else {
            random_text(rng, 20)
        };
        let body = random_text(rng, 80);
        if pick < 7 {
            out.push_str(&format!(
                "[{month}/{day}/{year}, {hour}:{minute:02}:{second:02}\u{202f}{}] ",
                if rng.below(2) == 0 { "AM" } else { "PM" }
            ));
        } else {
            out.push_str(&format!("{day}/{month}/{year}, {hour}:{minute:02} - "));
        }
        if !sender.is_empty() {
            out.push_str(&sender);
            out.push_str(": ");
        }
        out.push_str(&body);
        out.push('\n');
    }
    out
}

fn check_chat(chat: &Chat) {
    let mut names = HashSet::new();
    for s in &chat.senders {
        assert!(
            names.insert(s.name.clone()),
            "duplicate sender: {:?}",
            s.name
        );
    }
    let mut counts = vec![0u32; chat.senders.len()];
    for (idx, m) in chat.messages.iter().enumerate() {
        if let Some(sender) = m.sender {
            let sender = sender as usize;
            assert!(
                sender < chat.senders.len(),
                "message {idx} has out-of-range sender {sender}"
            );
            counts[sender] += 1;
        }
        if m.file.is_some() {
            assert!(m.text.is_empty(), "media message {idx} kept text");
        }
        if m.omitted {
            assert!(m.file.is_none(), "omitted message {idx} has a file");
        }
        if m.kind == Kind::System {
            assert!(m.sender.is_none(), "system message {idx} has a sender");
        }
        assert!(!m.time.is_empty(), "message {idx} has no time");
        assert!(m.time.contains(':'), "message {idx} time has no colon");
        assert!(
            !m.text.ends_with('\n'),
            "message {idx} kept a trailing newline"
        );
    }
    for (sender, count) in chat.senders.iter().zip(counts) {
        assert_eq!(sender.count, count, "wrong count for {:?}", sender.name);
    }
}

#[test]
fn random_strings_never_panic() {
    let mut rng = Rng::new(0xC0FF_EE01);
    for _ in 0..1500 {
        let text = random_text(&mut rng, 400);
        let _ = parse(&text);
        for format in [Format::Ios, Format::Android] {
            for order in [DateOrder::Dmy, DateOrder::Mdy] {
                let chat = parse_with(&text, format, order);
                check_chat(&chat);
            }
        }
    }
}

#[test]
fn random_export_lines_never_panic() {
    let mut rng = Rng::new(0xC0FF_EE02);
    for _ in 0..600 {
        let lines = 1 + rng.below(80) as usize;
        let text = random_export(&mut rng, lines);
        if let Ok(chat) = parse(&text) {
            check_chat(&chat);
        }
        for format in [Format::Ios, Format::Android] {
            for order in [DateOrder::Dmy, DateOrder::Mdy] {
                check_chat(&parse_with(&text, format, order));
            }
        }
    }
}

#[test]
fn mutated_fixtures_never_panic() {
    let load = |name: &str| -> String {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../target/fixtures")
            .join(name);
        std::fs::read_to_string(&path).unwrap_or_else(|e| {
            panic!(
                "missing fixture {} ({e}); run `cargo xtask fixtures`",
                path.display()
            )
        })
    };
    let fixtures = [
        load("synthetic-ios_chat.txt"),
        load("synthetic-android_chat.txt"),
        load("synthetic-hostile_chat.txt"),
    ];
    let mut rng = Rng::new(0xC0FF_EE03);
    for case in 0..300 {
        let base = &fixtures[case % fixtures.len()];
        let mut chars: Vec<char> = base.chars().collect();
        for _ in 0..1 + rng.below(24) {
            if chars.is_empty() {
                break;
            }
            let at = rng.below(chars.len() as u32) as usize;
            match rng.below(3) {
                0 => chars[at] = *rng.pick(CHARS),
                1 => chars.insert(at, *rng.pick(CHARS)),
                _ => {
                    chars.remove(at);
                }
            }
        }
        if case % 7 == 0 && !chars.is_empty() {
            let cut = rng.below(chars.len() as u32) as usize;
            chars.truncate(cut);
        }
        let text: String = chars.into_iter().collect();
        let _ = parse(&text);
        for format in [Format::Ios, Format::Android] {
            for order in [DateOrder::Dmy, DateOrder::Mdy] {
                check_chat(&parse_with(&text, format, order));
            }
        }
    }
}

#[test]
fn hundred_thousand_character_line_is_preserved() {
    let mut body = "A".repeat(100_000 - "LONG_LINE_END".len());
    body.push_str("LONG_LINE_END");
    let text = format!("[1/5/24, 10:00:00\u{202f}AM] Alice Carter: {body}\n");
    let chat = parse(&text).unwrap();
    assert_eq!(chat.messages.len(), 1);
    assert_eq!(chat.messages[0].text.len(), 100_000);
    assert!(chat.messages[0].text.ends_with("LONG_LINE_END"));
}
