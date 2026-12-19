//! WhatsApp export parser.
//!
//! Supports both export shapes and detects the date order from the whole file:
//!
//! ```text
//! iOS      [12/31/23, 9:41:07 PM] Alice: hello
//! Android  31/12/23, 21:41 - Alice: hello
//! ```
//!
//! Continuation lines (no date prefix) are appended to the previous message,
//! so multi-line messages survive intact.
//!
//! Message text and sender names are sanitised before they leave the parser:
//! private-use characters, ASCII control characters (except newline and tab),
//! bidi overrides and the non-characters U+FFFE/U+FFFF are removed. Legitimate
//! direction marks (LRM, RLM, embeddings, isolates) are kept.

use crate::date;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Format {
    Ios,
    Android,
}

impl Format {
    pub fn as_str(self) -> &'static str {
        match self {
            Format::Ios => "ios",
            Format::Android => "android",
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum DateOrder {
    Dmy,
    Mdy,
}

impl DateOrder {
    pub fn as_str(self) -> &'static str {
        match self {
            DateOrder::Dmy => "DMY",
            DateOrder::Mdy => "MDY",
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Kind {
    /// A normal chat message.
    Normal,
    /// A senderless notice ("Messages and calls are end-to-end encrypted…").
    System,
    /// "Missed voice call" / "Video call".
    Call,
    /// "This message was deleted".
    Deleted,
}

impl Kind {
    pub fn as_str(self) -> &'static str {
        match self {
            Kind::Normal => "n",
            Kind::System => "sys",
            Kind::Call => "call",
            Kind::Deleted => "del",
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Message {
    /// Days since 1970-01-01 (UTC).
    pub day: i32,
    /// Display time, e.g. `9:41 pm` or `21:41`.
    pub time: String,
    /// Index into [`Chat::senders`], `None` for system notices.
    pub sender: Option<u16>,
    pub text: String,
    /// Attachment file name (`IMG-0001.jpg`) when the export references one.
    pub file: Option<String>,
    pub kind: Kind,
    pub omitted: bool,
    pub missed: bool,
    /// System notice that deserves the lock icon (E2E / security code).
    pub secured: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Sender {
    pub name: String,
    pub count: u32,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Chat {
    pub format: Format,
    pub order: DateOrder,
    pub senders: Vec<Sender>,
    pub messages: Vec<Message>,
}

impl Chat {
    pub fn first_day(&self) -> Option<i32> {
        self.messages.first().map(|m| m.day)
    }
    pub fn last_day(&self) -> Option<i32> {
        self.messages.last().map(|m| m.day)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ParseError {
    UnknownFormat,
    NoMessages,
}

impl ParseError {
    pub fn message(self) -> &'static str {
        match self {
            ParseError::UnknownFormat => {
                "Couldn't recognise this file as a WhatsApp export (no dated lines found)."
            }
            ParseError::NoMessages => "No messages parsed from the file.",
        }
    }
}

// ---------------------------------------------------------------------------
// character cursor
// ---------------------------------------------------------------------------

struct Cur<'a> {
    s: &'a str,
    i: usize,
}

impl<'a> Cur<'a> {
    fn new(s: &'a str) -> Self {
        Cur { s, i: 0 }
    }

    fn peek(&self) -> Option<char> {
        self.s[self.i..].chars().next()
    }

    fn peek_at(&self, n: usize) -> Option<char> {
        self.s[self.i..].chars().nth(n)
    }

    fn bump(&mut self) -> Option<char> {
        let c = self.peek()?;
        self.i += c.len_utf8();
        Some(c)
    }

    fn eat(&mut self, want: char) -> bool {
        if self.peek() == Some(want) {
            self.i += want.len_utf8();
            true
        } else {
            false
        }
    }

    /// Skip `\s` (JS flavour, which includes U+00A0, U+2000–U+200A, U+202F…).
    fn skip_ws(&mut self) -> bool {
        let start = self.i;
        while let Some(c) = self.peek() {
            if is_space(c) {
                self.i += c.len_utf8();
            } else {
                break;
            }
        }
        self.i != start
    }

    fn rest(&self) -> &'a str {
        &self.s[self.i..]
    }

    /// Read between `min` and `max` ASCII digits; returns the digit count.
    fn digits(&mut self, min: usize, max: usize) -> Option<usize> {
        let start = self.i;
        let mut n = 0;
        while n < max {
            match self.peek() {
                Some(c) if c.is_ascii_digit() => {
                    self.i += 1;
                    n += 1;
                }
                _ => break,
            }
        }
        if n < min {
            self.i = start;
            None
        } else {
            Some(n)
        }
    }

    /// `\d{1,2}` as a value.
    fn num12(&mut self) -> Option<u32> {
        let start = self.i;
        self.digits(1, 2)?;
        self.s[start..self.i].parse().ok()
    }

    /// `\d{2,4}` as a value.
    fn num24(&mut self) -> Option<u32> {
        let start = self.i;
        self.digits(2, 4)?;
        self.s[start..self.i].parse().ok()
    }
}

fn is_space(c: char) -> bool {
    matches!(
        c,
        ' ' | '\t' | '\n' | '\r' | '\u{0b}' | '\u{0c}' | '\u{a0}' | '\u{1680}' | '\u{2000}'
            ..='\u{200a}'
                | '\u{2028}'
                | '\u{2029}'
                | '\u{202f}'
                | '\u{205f}'
                | '\u{3000}'
                | '\u{feff}'
    )
}

// ---------------------------------------------------------------------------
// detection
// ---------------------------------------------------------------------------

/// Scan the first 60 lines for a dated line in either export shape.
pub fn detect_format(text: &str) -> Option<Format> {
    for raw in text.split('\n').take(60) {
        let line = strip_bidi(raw.strip_suffix('\r').unwrap_or(raw));
        if parse_ios(line, DateOrder::Dmy).is_some() {
            return Some(Format::Ios);
        }
        if parse_android(line, DateOrder::Dmy).is_some() {
            return Some(Format::Android);
        }
    }
    None
}

/// Decide `D/M` vs `M/D`: a component above 12 must be the day; if every date
/// is ambiguous, pick the reading with fewer chronological violations (exports
/// are time ordered).
pub fn detect_date_order(text: &str) -> DateOrder {
    const MAX_SAMPLES: usize = 3000;
    let b = text.as_bytes();
    let mut samples: Vec<(i32, i32, i32)> = Vec::new();
    let mut first_gt = 0u32;
    let mut second_gt = 0u32;
    let mut i = 0usize;
    while i + 5 < b.len() && samples.len() < MAX_SAMPLES {
        match date_head_at(b, i) {
            Some((a, bb, y, end)) => {
                samples.push((a, bb, y));
                if a > 12 {
                    first_gt += 1;
                }
                if bb > 12 {
                    second_gt += 1;
                }
                i = end;
            }
            None => i += 1,
        }
    }
    if first_gt == 0 && second_gt > 0 {
        return DateOrder::Mdy;
    }
    if second_gt == 0 && first_gt > 0 {
        return DateOrder::Dmy;
    }
    if first_gt == 0 && second_gt == 0 && samples.len() > 3 {
        let mut t = i64::MIN;
        let mut viol_dmy = 0u32;
        for &(a, bb, y) in &samples {
            let d1 = y as i64 * 512 + bb as i64 * 32 + a as i64;
            if d1 < t {
                viol_dmy += 1;
            } else {
                t = d1;
            }
        }
        t = i64::MIN;
        let mut viol_mdy = 0u32;
        for &(a, bb, y) in &samples {
            let d2 = y as i64 * 512 + a as i64 * 32 + bb as i64;
            if d2 < t {
                viol_mdy += 1;
            } else {
                t = d2;
            }
        }
        return if viol_dmy <= viol_mdy {
            DateOrder::Dmy
        } else {
            DateOrder::Mdy
        };
    }
    if first_gt >= second_gt {
        DateOrder::Dmy
    } else {
        DateOrder::Mdy
    }
}

/// `\[?(\d{1,2})/(\d{1,2})/(\d{2,4}),` anchored at `at`.
fn date_head_at(b: &[u8], at: usize) -> Option<(i32, i32, i32, usize)> {
    let mut i = at;
    if b.get(i) == Some(&b'[') {
        i += 1;
    }
    let (a, i) = take_num(b, i, 1, 2)?;
    if b.get(i) != Some(&b'/') {
        return None;
    }
    let (c, i) = take_num(b, i + 1, 1, 2)?;
    if b.get(i) != Some(&b'/') {
        return None;
    }
    let (y, i) = take_num(b, i + 1, 2, 4)?;
    if b.get(i) != Some(&b',') {
        return None;
    }
    Some((a, c, y, i + 1))
}

fn take_num(b: &[u8], at: usize, min: usize, max: usize) -> Option<(i32, usize)> {
    let mut i = at;
    let mut n = 0;
    let mut v = 0i32;
    while n < max {
        match b.get(i) {
            Some(c) if c.is_ascii_digit() => {
                v = v * 10 + (c - b'0') as i32;
                i += 1;
                n += 1;
            }
            _ => break,
        }
    }
    if n < min {
        None
    } else {
        Some((v, i))
    }
}

fn strip_bidi(line: &str) -> &str {
    let mut s = line;
    while let Some(rest) = s
        .strip_prefix('\u{200e}')
        .or_else(|| s.strip_prefix('\u{200f}'))
    {
        s = rest;
    }
    s
}

// ---------------------------------------------------------------------------
// line grammar
// ---------------------------------------------------------------------------

struct RawLine<'a> {
    day: i32,
    time: String,
    sender: Option<&'a str>,
    text: &'a str,
}

fn parse_date(c: &mut Cur<'_>, order: DateOrder) -> Option<i32> {
    let a = c.num12()?;
    if !c.eat('/') {
        return None;
    }
    let b = c.num12()?;
    if !c.eat('/') {
        return None;
    }
    let y = c.num24()?;
    let (mut year, mut month, mut day) = (y as i64, a as i64, b as i64);
    if year < 100 {
        year += 2000;
    }
    if order == DateOrder::Dmy {
        month = b as i64;
        day = a as i64;
    }
    if month > 12 && day <= 12 {
        std::mem::swap(&mut month, &mut day);
    }
    Some(date::days_from_civil(year, month, day) as i32)
}

/// `\d{1,2}:\d{2}(?::\d{2})?` — returns the display time without AM/PM.
fn parse_clock(c: &mut Cur<'_>) -> Option<String> {
    let start = c.i;
    c.num12()?;
    let hour_raw = &c.s[start..c.i];
    if !c.eat(':') {
        return None;
    }
    let mstart = c.i;
    c.digits(2, 2)?;
    let min_raw = &c.s[mstart..c.i];
    // optional ":ss", dropped from the display time
    if c.peek() == Some(':') {
        let save = c.i;
        c.i += 1;
        if c.digits(2, 2).is_none() {
            c.i = save;
        }
    }
    Some(format!("{}:{}", hour_raw, min_raw))
}

/// Try `\s*[APap][Mm]`, returning `true` for PM.
fn try_ampm(c: &mut Cur<'_>) -> Option<bool> {
    let save = c.i;
    c.skip_ws();
    let is_pm = match c.peek()? {
        'p' | 'P' => true,
        'a' | 'A' => false,
        _ => {
            c.i = save;
            return None;
        }
    };
    match c.peek_at(1) {
        Some('m') | Some('M') => {}
        _ => {
            c.i = save;
            return None;
        }
    }
    c.bump();
    c.bump();
    Some(is_pm)
}

fn parse_ios(line: &str, order: DateOrder) -> Option<RawLine<'_>> {
    if !line.starts_with('[') {
        return None;
    }
    let mut c = Cur::new(line);
    c.bump(); // '['
    let day = parse_date(&mut c, order)?;
    if !c.eat(',') {
        return None;
    }
    c.skip_ws();
    let base = parse_clock(&mut c)?;
    let save = c.i;
    let mut ampm = None;
    if let Some(pm) = try_ampm(&mut c) {
        ampm = Some(pm);
    }
    if !c.eat(']') {
        c.i = save;
        ampm = None;
        if !c.eat(']') {
            return None;
        }
    }
    c.skip_ws();
    let (sender, text) = split_sender(c.rest());
    Some(RawLine {
        day,
        time: finish_time(base, ampm),
        sender,
        text,
    })
}

fn parse_android(line: &str, order: DateOrder) -> Option<RawLine<'_>> {
    let mut c = Cur::new(line);
    let day = parse_date(&mut c, order)?;
    if !c.eat(',') {
        return None;
    }
    c.skip_ws();
    let base = parse_clock(&mut c)?;
    // `\s*([APap][Mm])?\s*-\s*` — the AM/PM group only counts when the dash
    // still follows, which is what a backtracking regex would conclude.
    let save = c.i;
    let mut ampm = None;
    if let Some(pm) = try_ampm(&mut c) {
        let after_ampm = c.i;
        c.skip_ws();
        if c.peek() == Some('-') {
            ampm = Some(pm);
        } else {
            c.i = after_ampm;
        }
    }
    if ampm.is_none() {
        c.i = save;
        c.skip_ws();
    }
    if !c.eat('-') {
        return None;
    }
    c.skip_ws();
    let (sender, text) = split_sender(c.rest());
    Some(RawLine {
        day,
        time: finish_time(base, ampm),
        sender,
        text,
    })
}

fn finish_time(base: String, ampm: Option<bool>) -> String {
    match ampm {
        Some(true) => format!("{} pm", base),
        Some(false) => format!("{} am", base),
        None => base,
    }
}

/// Emulates `(?:([^:]{1,60}?):\s)?\s*(.*)$`.
fn split_sender(rest: &str) -> (Option<&str>, &str) {
    let mut chars = 0usize;
    let mut colon = None;
    for (i, ch) in rest.char_indices() {
        if ch == ':' {
            colon = Some(i);
            break;
        }
        chars += 1;
        if chars > 60 {
            break;
        }
    }
    if let Some(i) = colon {
        if (1..=60).contains(&chars) {
            let after = &rest[i + 1..];
            if let Some(w) = after.chars().next() {
                if is_space(w) {
                    let text = rest[i + 1 + w.len_utf8()..].trim_start_matches(is_space);
                    return (Some(rest[..i].trim()), text);
                }
            }
        }
    }
    (None, rest)
}

// ---------------------------------------------------------------------------
// message classification
// ---------------------------------------------------------------------------

fn is_media_omitted(t: &str) -> bool {
    let t = t.trim();
    if t.len() < 2 || !t.starts_with('<') || !t.ends_with('>') {
        return false;
    }
    t[1..t.len() - 1]
        .trim()
        .eq_ignore_ascii_case("media omitted")
}

fn is_deleted(t: &str) -> bool {
    t.eq_ignore_ascii_case("This message was deleted")
        || t.eq_ignore_ascii_case("You deleted this message")
}

/// `^(?:(?:missed|declined)\s*)?(?:voice|video)\s*call$` (case-insensitive).
/// Returns `Some(missed)` on a match.
fn is_call(t: &str) -> Option<bool> {
    let lower = t.to_lowercase();
    let mut s = lower.as_str();
    for p in ["missed", "declined"] {
        if let Some(rest) = s.strip_prefix(p) {
            s = rest.trim_start();
            break;
        }
    }
    let body = s
        .strip_prefix("voice")
        .or_else(|| s.strip_prefix("video"))?;
    if body.trim_start() == "call" {
        Some(lower.starts_with("missed"))
    } else {
        None
    }
}

/// `<attached: IMG-1.jpg>`
fn ios_media(t: &str) -> Option<&str> {
    let t = t.trim();
    if !t.starts_with('<') || !t.ends_with('>') {
        return None;
    }
    let inner = &t[1..t.len() - 1];
    let lower = inner.get(..9)?.to_ascii_lowercase();
    if lower != "attached:" {
        return None;
    }
    let rest = inner[9..].trim();
    if rest.is_empty() {
        None
    } else {
        Some(rest)
    }
}

/// `name.jpg (file attached)`
fn android_media(t: &str) -> Option<&str> {
    const SUFFIX: &str = "(file attached)";
    let t = t.trim();
    let bytes = t.as_bytes();
    let suffix = SUFFIX.as_bytes();
    if bytes.len() <= suffix.len() {
        return None;
    }
    let tail_start = bytes.len() - suffix.len();
    // Compare raw bytes: matching an ASCII suffix guarantees `tail_start` sits
    // on a UTF-8 character boundary (a continuation byte is never ASCII).
    if !bytes[tail_start..].eq_ignore_ascii_case(suffix) {
        return None;
    }
    let prefix = t[..tail_start].trim_end();
    if prefix.is_empty() {
        None
    } else {
        Some(prefix)
    }
}

/// Classify one raw line into a message. `None` means "drop it".
fn classify(raw: RawLine<'_>) -> Option<Message> {
    let mut text = raw.text.trim().to_string();
    let file = ios_media(&text)
        .or_else(|| android_media(&text))
        .map(str::to_string);
    let mut omitted = false;
    let mut kind = Kind::Normal;
    let mut missed = false;
    let mut secured = false;

    if file.is_some() {
        text.clear();
    } else if is_media_omitted(&text) {
        omitted = true;
        text.clear();
    } else if is_deleted(&text) {
        kind = Kind::Deleted;
    } else if let Some(m) = is_call(&text) {
        kind = Kind::Call;
        missed = m;
    } else if raw.sender.is_none() {
        kind = Kind::System;
        let lower = text.to_lowercase();
        secured = lower.contains("end-to-end encrypted") || lower.contains("security code");
    }

    if text.is_empty() && file.is_none() && !omitted && kind == Kind::Normal && raw.sender.is_none()
    {
        return None;
    }

    Some(Message {
        day: raw.day,
        time: raw.time,
        sender: None,
        text,
        file,
        kind,
        omitted,
        missed,
        secured,
    })
}

// ---------------------------------------------------------------------------
// public entry points
// ---------------------------------------------------------------------------

/// Participant names carried by a system notice. Only the exact phrases the
/// exports use are recognised: `X added Y`, `X removed Y`, `Y left`,
/// `X changed the subject …`, `X changed this group's icon`,
/// `X changed their phone number …`.
fn notice_names(text: &str) -> Vec<String> {
    let t = text.trim();
    let mut out = Vec::new();
    let mut push = |raw: &str| {
        let name = raw
            .trim()
            .trim_matches(|c| c == '"' || c == '\'' || c == '\u{201c}' || c == '\u{201d}');
        if name.is_empty()
            || name.len() > 80
            || name.eq_ignore_ascii_case("you")
            || name == "أنت"
            || name == "انت"
        {
            return;
        }
        if !out.iter().any(|n: &String| n == name) {
            out.push(name.to_string());
        }
    };
    for marker in [" added ", " removed "] {
        if let Some(i) = t.find(marker) {
            let left = &t[..i];
            let right = &t[i + marker.len()..];
            if !left.trim().is_empty() && !right.trim().is_empty() {
                push(left);
                push(right);
            }
        }
    }
    if let Some(left) = t.strip_suffix(" left") {
        push(left);
    }
    for marker in [
        " changed the subject",
        " changed this group's icon",
        " changed their phone number",
    ] {
        if let Some(i) = t.find(marker) {
            let left = &t[..i];
            if !left.trim().is_empty() {
                push(left);
            }
        }
    }
    out
}

/// Remove characters that must never reach the DOM, search index or redaction
/// offsets: private-use code points (U+E000–U+F8FF, including the UI's
/// internal sentinels), ASCII control characters except newline and tab,
/// bidi overrides U+202D/U+202E, and the non-characters U+FFFE/U+FFFF.
/// Legitimate direction marks (LRM, RLM, embeddings, isolates) are kept.
pub fn sanitize(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        let cp = ch as u32;
        let drop = (0xE000..=0xF8FF).contains(&cp)
            || ((cp < 0x20 || cp == 0x7F) && ch != '\n' && ch != '\t')
            || cp == 0x202D
            || cp == 0x202E
            || cp == 0xFFFE
            || cp == 0xFFFF;
        if !drop {
            out.push(ch);
        }
    }
    out
}

/// Parse an export with an explicitly chosen format and date order.
pub fn parse_with(text: &str, format: Format, order: DateOrder) -> Chat {
    let mut messages: Vec<Message> = Vec::new();
    let mut names: Vec<String> = Vec::new();
    let mut cur: Option<(i32, String, Option<String>, String)> = None;

    fn flush(
        cur: &mut Option<(i32, String, Option<String>, String)>,
        messages: &mut Vec<Message>,
        names: &mut Vec<String>,
    ) {
        let Some((day, time, sender, raw_text)) = cur.take() else {
            return;
        };
        let sender = sender.map(|name| sanitize(&name));
        let clean_text = sanitize(&raw_text);
        let sender_idx = sender.as_deref().map(|name| {
            if let Some(pos) = names.iter().position(|n| n == name) {
                pos as u16
            } else {
                names.push(name.to_string());
                (names.len() - 1) as u16
            }
        });
        if let Some(mut m) = classify(RawLine {
            day,
            time,
            sender: sender.as_deref(),
            text: &clean_text,
        }) {
            m.sender = sender_idx;
            messages.push(m);
        }
    }

    for raw in text.split('\n') {
        // CRLF exports leave a stray '\r' on every continuation line.
        let line = raw.strip_suffix('\r').unwrap_or(raw);
        let line = strip_bidi(line);
        let parsed = match format {
            Format::Ios => parse_ios(line, order),
            Format::Android => parse_android(line, order),
        };
        match parsed {
            Some(r) => {
                flush(&mut cur, &mut messages, &mut names);
                cur = Some((
                    r.day,
                    r.time,
                    r.sender.map(str::to_string),
                    r.text.to_string(),
                ));
            }
            None => {
                if let Some((_, _, _, t)) = cur.as_mut() {
                    if !t.is_empty() {
                        t.push('\n');
                    }
                    t.push_str(line);
                }
            }
        }
    }
    flush(&mut cur, &mut messages, &mut names);

    // trim trailing newlines
    for m in &mut messages {
        while m.text.ends_with('\n') {
            m.text.pop();
        }
    }

    // Participants named only in system notices ("X added Y", "Y left",
    // "X changed the subject") must still be maskable when identities are
    // hidden, even if they never sent a message. Register them after the
    // speaking senders (first-appearance order is preserved).
    let mut extra: Vec<String> = Vec::new();
    for m in &messages {
        if m.kind == Kind::System {
            for name in notice_names(&m.text) {
                if !names.contains(&name) && !extra.contains(&name) {
                    extra.push(name);
                }
            }
        }
    }
    names.extend(extra);

    let mut senders: Vec<Sender> = names
        .into_iter()
        .map(|name| Sender { name, count: 0 })
        .collect();
    for m in &messages {
        if let Some(i) = m.sender {
            senders[i as usize].count += 1;
        }
    }

    Chat {
        format,
        order,
        senders,
        messages,
    }
}

/// Detect the format and date order, then parse.
pub fn parse(text: &str) -> Result<Chat, ParseError> {
    let format = detect_format(text).ok_or(ParseError::UnknownFormat)?;
    let order = detect_date_order(text);
    let chat = parse_with(text, format, order);
    if chat.messages.is_empty() {
        return Err(ParseError::NoMessages);
    }
    Ok(chat)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_strips_sentinels_and_keeps_layout_marks() {
        assert_eq!(
            sanitize("a\u{E000}\u{0007}b\u{202E}c\u{202D}\u{FFFE}\u{FFFF}\n\t"),
            "abc\n\t"
        );
        assert_eq!(
            sanitize("\u{200E}\u{200F}\u{2066}ok\u{2069}"),
            "\u{200E}\u{200F}\u{2066}ok\u{2069}"
        );
    }

    #[test]
    fn parse_sanitizes_sender_and_message_before_offsets() {
        let chat = parse(
            "[1/5/24, 09:00:00 AM] Evil\u{E000}\u{202E} <script>: hi\u{E000}\u{202D}\u{FFFE}\n",
        )
        .unwrap();
        assert_eq!(chat.senders[0].name, "Evil <script>");
        assert_eq!(chat.messages[0].text, "hi");
    }
}
