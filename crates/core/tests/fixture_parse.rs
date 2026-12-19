//! Parses the generated synthetic fixtures end-to-end
//! (`cargo xtask fixtures` writes them to `target/fixtures`) so the real
//! generator output is exercised too.

fn fixture(name: &str) -> String {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../target/fixtures")
        .join(name);
    std::fs::read_to_string(&path).unwrap_or_else(|e| {
        panic!(
            "missing fixture {} ({e}); run `cargo xtask fixtures` first",
            path.display()
        )
    })
}

use rewhatsview_core::date::iso_day;
use rewhatsview_core::parse;
use rewhatsview_core::parser::{DateOrder, Format};

#[test]
fn parses_ios_fixture() {
    let text = fixture("synthetic-ios_chat.txt");
    let chat = parse(&text).unwrap();
    assert_eq!(chat.format, Format::Ios);
    assert_eq!(chat.order, DateOrder::Mdy);
    assert_eq!(chat.messages.len(), 248);
    assert_eq!(iso_day(chat.first_day().unwrap()), "2023-10-20");
    assert_eq!(iso_day(chat.last_day().unwrap()), "2024-01-05");
    assert!(chat
        .messages
        .iter()
        .any(|m| m.file.as_deref() == Some("IMG-20240105-WA0001.png")));
    assert!(chat.messages.iter().any(|m| m.omitted));
    assert!(chat
        .messages
        .iter()
        .any(|m| m.kind == rewhatsview_core::Kind::System && m.secured));
    // Participants named only in system notices are registered for masking.
    assert!(chat
        .senders
        .iter()
        .any(|s| s.name == "Sara Nolan" && s.count == 0));
    assert!(chat.messages.iter().any(
        |m| m.kind == rewhatsview_core::Kind::System && m.text.contains("changed the subject")
    ));
}

#[test]
fn parses_android_fixture() {
    let text = fixture("synthetic-android_chat.txt");
    let chat = parse(&text).unwrap();
    assert_eq!(chat.format, Format::Android);
    assert_eq!(chat.order, DateOrder::Dmy);
    assert_eq!(chat.messages.len(), 248);
    assert_eq!(iso_day(chat.first_day().unwrap()), "2023-10-20");
    assert_eq!(iso_day(chat.last_day().unwrap()), "2024-01-08");
    assert!(chat
        .messages
        .iter()
        .any(|m| m.file.as_deref() == Some("DOC-20240105-WA0005.pdf")));
    assert!(chat
        .messages
        .iter()
        .any(|m| m.kind == rewhatsview_core::Kind::Call));
    assert!(chat
        .messages
        .iter()
        .any(|m| m.kind == rewhatsview_core::Kind::Deleted));
    assert!(chat.messages.iter().any(|m| m.text.contains('\n')));
    assert!(chat
        .senders
        .iter()
        .any(|s| s.name == "سارة علي" && s.count == 0));
    assert!(chat
        .messages
        .iter()
        .any(|m| m.text.contains("+966 50 123 4567")));
}

#[test]
fn parses_hostile_fixture() {
    let text = fixture("synthetic-hostile_chat.txt");
    let chat = parse(&text).unwrap();
    assert_eq!(chat.format, Format::Ios);
    assert_eq!(chat.order, DateOrder::Mdy);
    assert_eq!(chat.messages.len(), 24);
    assert_eq!(iso_day(chat.first_day().unwrap()), "2024-01-05");
    assert_eq!(iso_day(chat.last_day().unwrap()), "2024-01-20");

    assert!(chat
        .senders
        .iter()
        .any(|s| s.name.contains("<script>window.__pwned=3</script>")));
    assert!(chat
        .messages
        .iter()
        .any(|m| m.kind == rewhatsview_core::Kind::System
            && m.text.contains("<script>window.__pwned=20</script>")));
    assert!(chat
        .messages
        .iter()
        .any(|m| m.file.as_deref() == Some("<svg onload=window.__pwned=17>.pdf")));
    assert!(chat.messages.iter().any(|m| m.text.len() == 100_000));

    // Hostile characters that are removed by sanitation must not survive...
    let bad = |s: &str| {
        s.chars().any(|ch| {
            let cp = ch as u32;
            (0xE000..=0xF8FF).contains(&cp)
                || ((cp < 0x20 || cp == 0x7F) && ch != '\n' && ch != '\t')
                || cp == 0x202D
                || cp == 0x202E
                || cp == 0xFFFE
                || cp == 0xFFFF
        })
    };
    // ...including the private-use sentinels the UI uses internally.
    for sender in &chat.senders {
        assert!(!bad(&sender.name), "unsanitised sender: {:?}", sender.name);
    }
    for m in &chat.messages {
        assert!(!bad(&m.text), "unsanitised message: {:?}", m.text);
    }
    // Legitimate bidi marks and isolates are kept.
    assert!(chat
        .messages
        .iter()
        .any(|m| m.text.contains('\u{200E}') && m.text.contains('\u{200F}')));
    let hostile = parse(&fixture("synthetic-hostile_chat.txt")).unwrap();
    assert!(hostile
        .messages
        .iter()
        .any(|m| m.kind == rewhatsview_core::Kind::System
            && m.text.contains("<script>window.__pwned=20</script>")));
}

#[test]
fn parses_direct_fixture() {
    let text = fixture("synthetic-direct_chat.txt");
    let chat = parse(&text).unwrap();
    assert_eq!(chat.format, Format::Ios);
    assert_eq!(chat.order, DateOrder::Dmy);
    assert_eq!(chat.messages.len(), 7);
    assert_eq!(chat.senders.len(), 2);
    assert_eq!(chat.senders[0].name, "Layla Hassan");
    assert_eq!(chat.senders[1].name, "Omar Haddad");
    assert!(chat
        .messages
        .iter()
        .any(|m| m.kind == rewhatsview_core::Kind::System));
    assert!(chat
        .messages
        .iter()
        .any(|m| m.text.contains("+44 20 7946 0958")));
}
