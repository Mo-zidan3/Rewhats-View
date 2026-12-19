//! Deterministic synthetic chat export generator for Rewhats View.
//!
//! Produces **fictional** Arabic + English transcripts and placeholder media
//! (PNG images, WAV audio, a minimal PDF, a vCard) wrapped in real `.zip`
//! archives that exercise Rewhats View's ZIP reader:
//!
//! * `synthetic-ios.zip`      iOS · 12-hour clock · M/D/Y · nested folder
//! * `synthetic-android.zip`  Android · 24-hour clock · D/M/Y · flat
//! * `synthetic-ios-dmy.zip`  iOS · 12-hour clock · D/M/Y
//! * `synthetic-ios_chat.txt` the iOS transcript alone (raw `.txt` path)
//! * `synthetic-direct.zip`    two-person chat (1:1) with names, notices and phones
//!
//! The ZIP entries are deflate-compressed with a tiny fixed-Huffman encoder
//! (valid raw deflate, no LZ77) so the browser's `DecompressionStream` path
//! is actually exercised; `--stored` writes stored entries instead.
//!
//! Usage:
//!   cargo run -p genchat -- [--out target/fixtures] [--messages 240] [--seed 42] [--stored]

use std::env;
use std::fs;
use std::io;
use std::path::PathBuf;

use rewhatsview_core::date::{civil_from_days, days_from_civil};

// ---------------------------------------------------------------------------
// deterministic RNG (xorshift64*)
// ---------------------------------------------------------------------------

struct Rng(u64);

impl Rng {
    fn new(seed: u64) -> Self {
        Rng(seed.max(1) ^ 0x9E37_79B9_7F4A_7C15)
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

// ---------------------------------------------------------------------------
// content pools (fictional people, fictional text)
// ---------------------------------------------------------------------------

const EN_SENDERS: [&str; 3] = ["Alice Carter", "Omar Haddad", "Layla Hassan"];
const AR_SENDERS: [&str; 3] = ["أحمد سامي", "منى خالد", "عمر حسن"];

const EN_TEXTS: [&str; 22] = [
    "Hey! Are we still on for tomorrow?",
    "Yes, 10am works for me.",
    "Did you get a chance to look at the draft?",
    "I'll send it over tonight.",
    "Thanks for the update 🙏",
    "That sounds great!",
    "Can you confirm the address?",
    "Sure, I'll share the location pin in a bit.",
    "Let me check and get back to you.",
    "Perfect, see you then.",
    "I just uploaded the photos.",
    "The new design looks much cleaner.",
    "Should we move the meeting to 3?",
    "Works for me.",
    "Please review the attached file when you can.",
    "Got it, thanks!",
    "Let's plan the weekend trip 🏕️",
    "I'm bringing the snacks.",
    "Look at this link: https://example.com/guide",
    "Check the *bold* and _italic_ and ~strike~ and ```mono``` formatting.",
    "Line one\nLine two\nLine three",
    "🎉😀👍",
];

const AR_TEXTS: [&str; 22] = [
    "مرحبا، كيف حالك اليوم؟",
    "الحمد لله بخير، وأنت؟",
    "هل وصلت الرسالة؟",
    "نعم وصلت، شكراً لك",
    "أحمـــد: هل نلتقي غداً؟",
    "أَحْمَد أكّد الموعد من فضلك",
    "مصطفى قال إنه سيحضر أيضاً",
    "فاطمة ستأتي معنا",
    "الاجتماع الساعة العاشرة صباحاً",
    "تمام، سأكون هناك",
    "أرسلت لك الصور للتو",
    "التصميم الجديد أجمل بكثير",
    "هل يمكننا تأجيل الموعد إلى الثالثة؟",
    "لا مشكلة عندي",
    "راجع الملف المرفق من فضلك",
    "وصلني، شكراً جزيلاً",
    "خطة الرحلة إلى الجبل 🏕️",
    "سأحضر الوجبات الخفيفة",
    "هذا الرابط مفيد جداً https://example.com/ar",
    "تنسيق *عريض* و _مائل_ و ~مشطوب~ و ```مونو```",
    "رسالة متعددة الأسطر\nالسطر الثاني\nالسطر الثالث",
    "🎉😀👍",
];

const ANCHORS: [&str; 10] = [
    "Check the *bold* and _italic_ and ~strike~ and ```mono``` formatting.",
    "أحمـــد: هل وصلت الرسالة؟",
    "أَحْمَد أكّد الموعد من فضلك",
    "Look at this link: https://example.com/guide",
    "Line one\nLine two\nLine three",
    "🎉😀👍",
    "فاطمة ستأتي معنا",
    "Got it, thanks!",
    "مرحبا، كيف حالك اليوم؟",
    "Please review the attached file when you can.",
];

const SYSTEM_E2E: &str =
    "Messages and calls are end-to-end encrypted. No one outside of this chat, not even WhatsApp, can read or listen to them. Tap to learn more.";
const CALLS: [&str; 4] = [
    "Missed voice call",
    "Voice call",
    "Missed video call",
    "Video call",
];

#[derive(Clone, Copy, PartialEq)]
enum Fmt {
    Ios,
    Android,
}

struct MediaFile {
    name: String,
    data: Vec<u8>,
}

/// a tiny valid PDF (one page, one line of text)
fn make_pdf(line: &str) -> Vec<u8> {
    let mut objs: Vec<String> = Vec::new();
    objs.push("<< /Type /Catalog /Pages 2 0 R >>".into());
    objs.push("<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into());
    objs.push("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 120] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>".into());
    let stream = format!(
        "BT /F1 14 Tf 20 60 Td ({}) Tj ET",
        line.replace('\\', "\\\\")
            .replace('(', "\\(")
            .replace(')', "\\)")
    );
    objs.push(format!(
        "<< /Length {} >>\nstream\n{}\nendstream",
        stream.len(),
        stream
    ));
    objs.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".into());

    let mut out = String::from("%PDF-1.4\n");
    let mut offsets = Vec::new();
    for (i, body) in objs.iter().enumerate() {
        offsets.push(out.len());
        out.push_str(&format!("{} 0 obj\n{}\nendobj\n", i + 1, body));
    }
    let xref_at = out.len();
    out.push_str(&format!("xref\n0 {}\n", objs.len() + 1));
    out.push_str("0000000000 65535 f \n");
    for off in &offsets {
        out.push_str(&format!("{:010} 00000 n \n", off));
    }
    out.push_str(&format!(
        "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{}\n%%EOF\n",
        objs.len() + 1,
        xref_at
    ));
    out.into_bytes()
}

fn make_vcf() -> Vec<u8> {
    b"BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Synthetic Contact\r\nORG:Rewhats View Test Data\r\nTEL;TYPE=CELL:+10000000000\r\nEMAIL:synthetic@example.com\r\nEND:VCARD\r\n".to_vec()
}

/// A short 8 kHz mono PCM WAV tone (valid audio, no real recording).
fn make_wav(seed: u32) -> Vec<u8> {
    let sample_rate = 8000u32;
    let n = 2400usize; // 0.3s
    let freq = 220.0 + (seed % 5) as f64 * 55.0;
    let mut pcm = Vec::with_capacity(n * 2);
    for i in 0..n {
        let t = i as f64 / sample_rate as f64;
        let attack = (i as f64 / 200.0).min(1.0);
        let release = ((n - i) as f64 / 400.0).min(1.0);
        let v = (t * freq * std::f64::consts::TAU).sin() * 0.25 * attack * release;
        let s = (v * 32767.0) as i16;
        pcm.extend_from_slice(&s.to_le_bytes());
    }
    let data_len = pcm.len() as u32;
    let mut out = Vec::with_capacity(44 + pcm.len());
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + data_len).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes()); // PCM
    out.extend_from_slice(&1u16.to_le_bytes()); // mono
    out.extend_from_slice(&sample_rate.to_le_bytes());
    out.extend_from_slice(&(sample_rate * 2).to_le_bytes());
    out.extend_from_slice(&2u16.to_le_bytes());
    out.extend_from_slice(&16u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_len.to_le_bytes());
    out.extend_from_slice(&pcm);
    out
}

/// A deterministic RGB PNG (gradient + simple shapes), generated from scratch.
fn make_png(w: u32, h: u32, seed: u32) -> Vec<u8> {
    let palettes: [([u8; 3], [u8; 3]); 6] = [
        ([37, 211, 102], [18, 140, 126]),
        ([127, 102, 255], [165, 201, 255]),
        ([255, 127, 80], [240, 179, 48]),
        ([83, 189, 235], [0, 168, 132]),
        ([229, 66, 163], [127, 102, 255]),
        ([2, 166, 152], [240, 179, 48]),
    ];
    let (c1, c2) = palettes[(seed as usize) % palettes.len()];
    let mut raw = Vec::with_capacity((w * 4 + 1) as usize * h as usize);
    for y in 0..h {
        raw.push(0); // filter: none
        for x in 0..w {
            let fx = x as f32 / w as f32;
            let fy = y as f32 / h as f32;
            let t = (fx * 0.65 + fy * 0.35).clamp(0.0, 1.0);
            let mut rgb = [
                lerp(c1[0], c2[0], t),
                lerp(c1[1], c2[1], t),
                lerp(c1[2], c2[2], t),
            ];
            // a lighter sun and a darker ground band
            let dx = fx - 0.72;
            let dy = fy - 0.30;
            if dx * dx + dy * dy < 0.018 {
                rgb = [255, 240, 180];
            }
            if fy > 0.78 {
                for c in rgb.iter_mut() {
                    *c = (*c as f32 * 0.72) as u8;
                }
            }
            raw.extend_from_slice(&rgb);
        }
    }
    let mut png = Vec::new();
    png.extend_from_slice(&[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a]);
    let mut ihdr = Vec::new();
    ihdr.extend_from_slice(&w.to_be_bytes());
    ihdr.extend_from_slice(&h.to_be_bytes());
    ihdr.extend_from_slice(&[8, 2, 0, 0, 0]); // 8-bit RGB
    png_chunk(&mut png, b"IHDR", &ihdr);
    let idat = zlib_stored(&raw);
    png_chunk(&mut png, b"IDAT", &idat);
    png_chunk(&mut png, b"IEND", &[]);
    png
}

fn lerp(a: u8, b: u8, t: f32) -> u8 {
    (a as f32 + (b as f32 - a as f32) * t)
        .round()
        .clamp(0.0, 255.0) as u8
}

fn png_chunk(out: &mut Vec<u8>, kind: &[u8; 4], data: &[u8]) {
    out.extend_from_slice(&(data.len() as u32).to_be_bytes());
    let mut body = Vec::with_capacity(4 + data.len());
    body.extend_from_slice(kind);
    body.extend_from_slice(data);
    out.extend_from_slice(&body);
    out.extend_from_slice(&crc32(&body).to_be_bytes());
}

/// zlib stream made of uncompressed deflate blocks (valid, simple).
fn zlib_stored(data: &[u8]) -> Vec<u8> {
    let mut out = vec![0x78, 0x01];
    let chunks: Vec<&[u8]> = if data.is_empty() {
        vec![&[][..]]
    } else {
        data.chunks(65535).collect()
    };
    let last = chunks.len() - 1;
    for (i, chunk) in chunks.iter().enumerate() {
        out.push(if i == last { 0x01 } else { 0x00 });
        let len = chunk.len() as u16;
        out.extend_from_slice(&len.to_le_bytes());
        out.extend_from_slice(&(!len).to_le_bytes());
        out.extend_from_slice(chunk);
    }
    out.extend_from_slice(&adler32(data).to_be_bytes());
    out
}

fn adler32(data: &[u8]) -> u32 {
    let mut a: u32 = 1;
    let mut b: u32 = 0;
    for &x in data {
        a = (a + x as u32) % 65521;
        b = (b + a) % 65521;
    }
    (b << 16) | a
}

fn crc32(data: &[u8]) -> u32 {
    let mut crc: u32 = 0xFFFF_FFFF;
    for &byte in data {
        crc ^= byte as u32;
        for _ in 0..8 {
            let mask = (crc & 1).wrapping_neg();
            crc = (crc >> 1) ^ (0xEDB8_8320 & mask);
        }
    }
    !crc
}

// ---------------------------------------------------------------------------
// ZIP writer (deflate fixed-Huffman or stored)
// ---------------------------------------------------------------------------

struct ZipEntry {
    name: String,
    data: Vec<u8>,
    method: u16, // 0 = stored, 8 = deflate
    crc: u32,
}

struct BitWriter {
    out: Vec<u8>,
    acc: u64,
    nbits: u32,
}

impl BitWriter {
    fn new() -> Self {
        BitWriter {
            out: Vec::new(),
            acc: 0,
            nbits: 0,
        }
    }
    fn bits(&mut self, value: u32, n: u32) {
        self.acc |= (value as u64) << self.nbits;
        self.nbits += n;
        while self.nbits >= 8 {
            self.out.push((self.acc & 0xff) as u8);
            self.acc >>= 8;
            self.nbits -= 8;
        }
    }
    fn finish(mut self) -> Vec<u8> {
        if self.nbits > 0 {
            self.out.push((self.acc & 0xff) as u8);
        }
        self.out
    }
}

fn reverse(code: u32, n: u32) -> u32 {
    let mut r = 0;
    let mut c = code;
    for _ in 0..n {
        r = (r << 1) | (c & 1);
        c >>= 1;
    }
    r
}

fn huffman_lit(bw: &mut BitWriter, lit: u32) {
    let (code, n) = match lit {
        0..=143 => (0x30 + lit, 8),
        144..=255 => (0x190 + (lit - 144), 9),
        256..=279 => (lit - 256, 7),
        280..=287 => (0xC0 + (lit - 280), 8),
        _ => unreachable!(),
    };
    bw.bits(reverse(code, n), n);
}

/// Raw deflate: one final block, fixed Huffman codes, literals only.
fn deflate_fixed(data: &[u8]) -> Vec<u8> {
    let mut bw = BitWriter::new();
    bw.bits(1, 1); // BFINAL
    bw.bits(1, 2); // BTYPE = 01 (fixed Huffman)
    for &b in data {
        huffman_lit(&mut bw, b as u32);
    }
    huffman_lit(&mut bw, 256); // end of block
    bw.finish()
}

fn dos_datetime() -> (u16, u16) {
    // 2024-01-01 00:00:00
    let time = 0u16;
    let date = ((2024 - 1980) << 9) | (1 << 5) | 1;
    (time, date)
}

fn write_zip(entries: &[ZipEntry], stored: bool) -> Vec<u8> {
    let mut out: Vec<u8> = Vec::new();
    let mut central: Vec<u8> = Vec::new();
    let (time, date) = dos_datetime();
    for e in entries {
        let method = if stored { 0u16 } else { e.method };
        let body = match method {
            8 => deflate_fixed(&e.data),
            0 => e.data.clone(),
            _ => unreachable!(),
        };
        let offset = out.len() as u32;
        let name = e.name.as_bytes();
        let flags: u16 = 0x0800; // UTF-8 names
        out.extend_from_slice(&0x0403_4b50u32.to_le_bytes());
        out.extend_from_slice(&20u16.to_le_bytes());
        out.extend_from_slice(&flags.to_le_bytes());
        out.extend_from_slice(&method.to_le_bytes());
        out.extend_from_slice(&time.to_le_bytes());
        out.extend_from_slice(&date.to_le_bytes());
        out.extend_from_slice(&e.crc.to_le_bytes());
        out.extend_from_slice(&(body.len() as u32).to_le_bytes());
        out.extend_from_slice(&(e.data.len() as u32).to_le_bytes());
        out.extend_from_slice(&(name.len() as u16).to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes()); // extra
        out.extend_from_slice(name);
        out.extend_from_slice(&body);

        central.extend_from_slice(&0x0201_4b50u32.to_le_bytes());
        central.extend_from_slice(&0x031Eu16.to_le_bytes()); // made by unix
        central.extend_from_slice(&20u16.to_le_bytes());
        central.extend_from_slice(&flags.to_le_bytes());
        central.extend_from_slice(&method.to_le_bytes());
        central.extend_from_slice(&time.to_le_bytes());
        central.extend_from_slice(&date.to_le_bytes());
        central.extend_from_slice(&e.crc.to_le_bytes());
        central.extend_from_slice(&(body.len() as u32).to_le_bytes());
        central.extend_from_slice(&(e.data.len() as u32).to_le_bytes());
        central.extend_from_slice(&(name.len() as u16).to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes()); // extra
        central.extend_from_slice(&0u16.to_le_bytes()); // comment
        central.extend_from_slice(&0u16.to_le_bytes()); // disk
        central.extend_from_slice(&0u16.to_le_bytes()); // internal attrs
        central.extend_from_slice(&0x81A4_0000u32.to_le_bytes()); // external attrs
        central.extend_from_slice(&offset.to_le_bytes());
        central.extend_from_slice(name);
    }
    let cd_offset = out.len() as u32;
    let cd_size = central.len() as u32;
    out.extend_from_slice(&central);
    out.extend_from_slice(&0x0605_4b50u32.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
    out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
    out.extend_from_slice(&cd_size.to_le_bytes());
    out.extend_from_slice(&cd_offset.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out
}

fn entry(name: &str, data: Vec<u8>, method: u16) -> ZipEntry {
    let crc = crc32(&data);
    ZipEntry {
        name: name.to_string(),
        data,
        method,
        crc,
    }
}

// ---------------------------------------------------------------------------
// chat transcript generation
// ---------------------------------------------------------------------------

fn img_data(seed: u32) -> Vec<u8> {
    make_png(240, 160, seed)
}
fn wav_data(seed: u32) -> Vec<u8> {
    make_wav(seed)
}
fn pdf_data(_seed: u32) -> Vec<u8> {
    make_pdf("Rewhats View synthetic document - placeholder only")
}
fn vcf_data(_seed: u32) -> Vec<u8> {
    make_vcf()
}
fn vid_data(seed: u32) -> Vec<u8> {
    // a placeholder "video" payload (synthetic bytes, not a playable clip)
    let mut v = Vec::new();
    v.extend_from_slice(b"\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom");
    let mut r = Rng::new(seed as u64 + 7);
    for _ in 0..48 {
        v.push(r.next() as u8);
    }
    v
}

fn fmt_date(day: i32, fmt: Fmt) -> (String, bool) {
    let (y, m, d) = civil_from_days(day as i64);
    match fmt {
        Fmt::Ios => (format!("{}/{}/{:02}", m, d, y % 100), true),
        Fmt::Android => (format!("{:02}/{:02}/{}", d, m, y), false),
    }
}

fn fmt_time(secs: u32, fmt: Fmt) -> (String, bool) {
    let h = secs / 3600;
    let mi = (secs % 3600) / 60;
    let s = secs % 60;
    match fmt {
        Fmt::Ios => {
            let pm = h >= 12;
            let h12 = match h % 12 {
                0 => 12,
                v => v,
            };
            (
                format!(
                    "{:02}:{:02}:{:02}\u{202f}{}",
                    h12,
                    mi,
                    s,
                    if pm { "PM" } else { "AM" }
                ),
                true,
            )
        }
        Fmt::Android => (format!("{:02}:{:02}", h, mi), false),
    }
}

struct Generated {
    text: String,
    media: Vec<MediaFile>,
}

fn media_ref(fmt: Fmt, name: &str) -> String {
    match fmt {
        Fmt::Ios => format!("<attached: {}>", name),
        Fmt::Android => format!("{} (file attached)", name),
    }
}

/// The last messages of every generated chat are fixed anchors so E2E tests
/// and screenshots always see every feature in the initial (newest) window.
type FileSpec = (&'static str, fn(u32) -> Vec<u8>, u32);

fn anchor_plan(fmt: Fmt) -> Vec<(String, Option<MediaFile>)> {
    let files: [FileSpec; 6] = [
        ("IMG-20240105-WA0001.png", img_data, 1),
        ("IMG-20240105-WA0002.png", img_data, 2),
        ("AUD-20240105-WA0003.wav", wav_data, 3),
        ("VID-20240105-WA0004.mp4", vid_data, 4),
        ("DOC-20240105-WA0005.pdf", pdf_data, 5),
        ("CNT-20240105-WA0006.vcf", vcf_data, 6),
    ];
    let mut plan: Vec<(String, Option<MediaFile>)> = Vec::new();
    for a in &ANCHORS[..7] {
        plan.push((a.to_string(), None));
    }
    for (name, build, seed) in &files {
        plan.push((
            media_ref(fmt, name),
            Some(MediaFile {
                name: name.to_string(),
                data: build(*seed),
            }),
        ));
    }
    plan.push(("<Media omitted>".to_string(), None));
    // referenced by the transcript but deliberately absent from the archive
    plan.push((media_ref(fmt, "IMG-20240105-MISSING.png"), None));
    plan
}

fn generate(fmt: Fmt, count: usize, seed: u64) -> Generated {
    let count = count.max(20);
    let mut rng = Rng::new(seed);
    let senders: &[&str] = if fmt == Fmt::Ios {
        &EN_SENDERS
    } else {
        &AR_SENDERS
    };
    let plan = anchor_plan(fmt);
    let anchors_start = count.saturating_sub(plan.len());
    let mut media: Vec<MediaFile> = Vec::new();
    let mut lines: Vec<String> = Vec::new();

    let mut day = days_from_civil(2023, 10, 20) as i32;
    let mut secs: u32 = 9 * 3600 + 12 * 60;
    let mut media_seq = 10u32;

    let make_line = |day: i32, secs: u32, sender: &str, body: &str, fmt: Fmt| -> String {
        let (ds, _) = fmt_date(day, fmt);
        let (ts, _) = fmt_time(secs, fmt);
        match fmt {
            Fmt::Ios => {
                if sender.is_empty() {
                    format!("[{}, {}] {}", ds, ts, body)
                } else {
                    format!("[{}, {}] {}: {}", ds, ts, sender, body)
                }
            }
            Fmt::Android => {
                if sender.is_empty() {
                    format!("{}, {} - {}", ds, ts, body)
                } else {
                    format!("{}, {} - {}: {}", ds, ts, sender, body)
                }
            }
        }
    };

    // system notice opening the chat
    lines.push(make_line(day, secs, "", SYSTEM_E2E, fmt));

    for i in 0..count {
        if i > 0 {
            let adv = 300 + rng.below(10 * 3600) + if rng.below(5) == 0 { 12 * 3600 } else { 0 };
            secs += adv;
            while secs >= 86400 {
                secs -= 86400;
                day += 1;
            }
        }

        // occasional system / call / deleted events (never inside the anchors)
        if i > 0 && i < anchors_start && i % 37 == 0 {
            // Participant notices exercise identity masking of names that
            // appear only in system messages / subjects.
            let en = fmt == Fmt::Ios;
            let notice: String = match i {
                37 if en => "Omar Haddad added Sara Nolan".to_string(),
                37 => "عمر حسن added سارة علي".to_string(),
                74 if en => "Layla Hassan removed Sara Nolan".to_string(),
                74 => "سارة علي left".to_string(),
                111 if en => {
                    "Omar Haddad changed the subject to \"Alice Carter & Layla Hassan\"".to_string()
                }
                111 => "منى خالد changed the subject to \"أحمد سامي & عمر حسن\"".to_string(),
                _ if en => {
                    "Your security code with Layla Hassan changed. Tap to learn more.".to_string()
                }
                _ => "تم تغيير رمز الأمان مع أحمد سامي. اضغط لمعرفة المزيد.".to_string(),
            };
            lines.push(make_line(day, secs, "", &notice, fmt));
        }
        if i > 0 && i < anchors_start && i % 23 == 0 {
            let who = rng.pick(senders);
            lines.push(make_line(day, secs, who, "This message was deleted", fmt));
            continue;
        }
        if i > 0 && i < anchors_start && i % 17 == 0 {
            let who = rng.pick(senders);
            let call = CALLS[rng.below(CALLS.len() as u32) as usize];
            lines.push(make_line(day, secs, who, call, fmt));
            continue;
        }

        let who = rng.pick(senders);
        let body: String = if i >= anchors_start {
            let (text, m) = &plan[i - anchors_start];
            if let Some(mf) = m {
                media.push(MediaFile {
                    name: mf.name.clone(),
                    data: mf.data.clone(),
                });
            }
            text.clone()
        } else if rng.below(14) == 0 {
            let seed_i = rng.next();
            let ext: &str = match rng.below(5) {
                0 => "wav",
                1 => "mp4",
                2 => "pdf",
                3 => "vcf",
                _ => "png",
            };
            let prefix = match ext {
                "wav" => "AUD",
                "mp4" => "VID",
                "pdf" => "DOC",
                "vcf" => "CNT",
                _ => "IMG",
            };
            media_seq += 1;
            let name = format!("{}-2024-WA{:04}.{}", prefix, media_seq, ext);
            let omitted =
                fmt == Fmt::Android && (ext == "png" || ext == "mp4") && rng.below(3) == 0;
            if omitted {
                "<Media omitted>".to_string()
            } else {
                let data = match ext {
                    "wav" => wav_data(seed_i),
                    "mp4" => vid_data(seed_i),
                    "pdf" => pdf_data(seed_i),
                    "vcf" => vcf_data(seed_i),
                    _ => img_data(seed_i),
                };
                media.push(MediaFile {
                    name: name.clone(),
                    data,
                });
                media_ref(fmt, &name)
            }
        } else if fmt == Fmt::Ios || rng.below(3) == 0 {
            rng.pick(&EN_TEXTS).to_string()
        } else {
            rng.pick(&AR_TEXTS).to_string()
        };
        // Fixed identity-masking samples (replacing the random body but
        // keeping every RNG draw above, so dates and anchors stay unchanged).
        let body = match (fmt, i) {
            (Fmt::Ios, 4) => "@Omar Haddad @Alice Carter please call +1 (555) 234-5678".to_string(),
            (Fmt::Ios, 9) => {
                "Omar Haddad and Alice Carter are meeting Layla Hassan at 3.".to_string()
            }
            (Fmt::Ios, 14) => "My new number is +44 20 7946 0958 — Alice Carter".to_string(),
            (Fmt::Android, 4) => "@أحمد سامي و @منى خالد: تواصلوا على +966 50 123 4567".to_string(),
            (Fmt::Android, 9) => {
                "عمر حسن قال إن أحمد سامي وصل، وهذه إحداثيات +1 555 234 5678".to_string()
            }
            (Fmt::Android, 14) => "رقم منى خالد الجديد +44 20 7946 0958".to_string(),
            _ => body,
        };

        lines.push(make_line(day, secs, who, &body, fmt));
    }

    secs = (secs + 120) % 86400;
    lines.push(make_line(
        day,
        secs,
        senders[0],
        "See you tomorrow! 👋",
        fmt,
    ));

    Generated {
        text: lines.join("\n") + "\n",
        media,
    }
}

// ---------------------------------------------------------------------------
// hostile fixture (XSS / path traversal / bidi / oversized line)
// ---------------------------------------------------------------------------

const HOSTILE_SENDERS: [&str; 4] = [
    r#"<img src=x onerror="window.__pwned=1">"#,
    r#""><svg onload=window.__pwned=2>"#,
    "\u{202E}evil\u{202C} <script>window.__pwned=3</script>\u{E000}",
    "أحمد\u{E000}\u{202D} <b onmouseover=window.__pwned=4>آمن</b>\u{FFFE}\u{FFFF}",
];

fn hostile_line(
    day: u32,
    hour: u32,
    minute: u32,
    second: u32,
    pm: bool,
    sender: &str,
    body: &str,
) -> String {
    let h12 = match hour % 12 {
        0 => 12,
        v => v,
    };
    let stamp = format!(
        "1/{}/24, {:02}:{:02}:{:02}\u{202f}{}",
        day,
        h12,
        minute,
        second,
        if pm { "PM" } else { "AM" }
    );
    if sender.is_empty() {
        format!("[{stamp}] {body}")
    } else {
        format!("[{stamp}] {sender}: {body}")
    }
}

/// A tiny chat whose text, sender names and ZIP entry names are all hostile.
/// It is intentionally small so the E2E can assert that none of it executes.
fn generate_hostile() -> Generated {
    let mut long = "A".repeat(100_000 - "LONG_LINE_END".len());
    long.push_str("LONG_LINE_END");
    let [h0, h1, h2, h3] = HOSTILE_SENDERS;
    let ios_media = |name: &str| format!("<attached: {name}>");
    let lines = vec![
        hostile_line(
            5,
            9,
            59,
            0,
            false,
            "",
            "<script>window.__pwned=20</script> system notice",
        ),
        hostile_line(5, 10, 0, 0, true, h0, "<script>window.__pwned=5</script>"),
        hostile_line(
            5,
            10,
            1,
            0,
            true,
            h0,
            r#"<img src=x onerror="window.__pwned=6">"#,
        ),
        hostile_line(5, 10, 2, 0, true, h1, "<svg/onload=window.__pwned=7>"),
        hostile_line(
            5,
            10,
            3,
            0,
            true,
            h1,
            r#"<iframe src="javascript:window.__pwned=8"></iframe>"#,
        ),
        hostile_line(5, 10, 4, 0, true, h2, "javascript:window.__pwned=9"),
        hostile_line(
            5,
            10,
            5,
            0,
            true,
            h3,
            "data:text/html,<script>window.__pwned=10</script>",
        ),
        hostile_line(
            5,
            10,
            6,
            0,
            true,
            h0,
            r#"<a href="javascript:window.__pwned=11">not a link</a>"#,
        ),
        hostile_line(5, 10, 7, 0, true, h1, "https://example.com/safe"),
        hostile_line(
            5,
            10,
            8,
            0,
            true,
            h3,
            r#"Look https://example.com/" onmouseover="window.__pwned=12"#,
        ),
        hostile_line(
            5,
            10,
            9,
            0,
            true,
            h0,
            "*<script>window.__pwned=13</script>* and _<img src=x onerror=window.__pwned=14>_",
        ),
        hostile_line(
            5,
            10,
            10,
            0,
            true,
            h2,
            "\u{202E}gnp.exe\u{202C} and \u{202A}abc\u{202C} \u{2066}RTL\u{2069} \u{200E}LRM\u{200F} bidi test",
        ),
        hostile_line(
            5,
            10,
            11,
            0,
            true,
            h3,
            "&lt;script&gt;window.__pwned=15&lt;/script&gt;",
        ),
        hostile_line(5, 10, 12, 0, true, h0, &ios_media("evil.png")),
        hostile_line(
            5,
            10,
            13,
            0,
            true,
            h1,
            &ios_media("<img src=x onerror=window.__pwned=16.png"),
        ),
        hostile_line(
            5,
            10,
            14,
            0,
            true,
            h2,
            &ios_media("evil\u{202E}gnp.exe\u{202C}.png"),
        ),
        hostile_line(
            5,
            10,
            15,
            0,
            true,
            h3,
            &ios_media("<svg onload=window.__pwned=17>.pdf"),
        ),
        hostile_line(5, 10, 16, 0, true, h0, &long),
        hostile_line(
            5,
            10,
            17,
            0,
            true,
            h1,
            "line one <script>\nwindow.__pwned=18\n</script> line end",
        ),
        hostile_line(
            5,
            10,
            18,
            0,
            true,
            h3,
            "\u{200B}\u{202A}\u{202C}\u{2066} zero width",
        ),
        hostile_line(5, 10, 19, 0, true, h2, "مرحبا \u{202E}???\u{202C}"),
        hostile_line(5, 10, 20, 0, true, h0, "javascript:alert(1)"),
        hostile_line(
            5,
            10,
            21,
            0,
            true,
            h1,
            "\u{E000}\u{202D}data:image/svg+xml,\u{0007}<svg onload=window.__pwned=19>\u{FFFE}\u{202E}\u{FFFF}",
        ),
        hostile_line(20, 10, 22, 0, true, h3, "انتهى الاختبار \u{202E}abc\u{202C}"),
    ];
    let media = vec![
        MediaFile {
            name: "evil.png".into(),
            data: img_data(31),
        },
        MediaFile {
            name: "<img src=x onerror=window.__pwned=16.png".into(),
            data: img_data(32),
        },
        MediaFile {
            name: "evil\u{202E}gnp.exe\u{202C}.png".into(),
            data: img_data(33),
        },
        MediaFile {
            name: "<svg onload=window.__pwned=17>.pdf".into(),
            data: pdf_data(34),
        },
    ];
    Generated {
        text: lines.join("\n") + "\n",
        media,
    }
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------

fn main() -> io::Result<()> {
    let mut out_dir = PathBuf::from("target/fixtures");
    let mut messages: usize = 240;
    let mut seed: u64 = 42;
    let mut stored = false;

    let args: Vec<String> = env::args().skip(1).collect();
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--out" => {
                i += 1;
                out_dir =
                    PathBuf::from(args.get(i).map(String::as_str).unwrap_or("target/fixtures"));
            }
            "--messages" => {
                i += 1;
                messages = args.get(i).and_then(|s| s.parse().ok()).unwrap_or(240);
            }
            "--seed" => {
                i += 1;
                seed = args.get(i).and_then(|s| s.parse().ok()).unwrap_or(42);
            }
            "--stored" => stored = true,
            "-h" | "--help" => {
                println!("usage: genchat [--out DIR] [--messages N] [--seed N] [--stored]");
                return Ok(());
            }
            other => {
                eprintln!("unknown argument: {other}");
                std::process::exit(2);
            }
        }
        i += 1;
    }
    fs::create_dir_all(&out_dir)?;

    let ios = generate(Fmt::Ios, messages, seed);
    let android = generate(Fmt::Android, messages, seed + 1);
    let ios_dmy = generate_ios_dmy(messages, seed + 2);
    let hostile = generate_hostile();
    let direct = generate_direct();

    // iOS · 12h · MDY · nested folder like an iPhone export
    let mut e = Vec::new();
    let ios_dir = "WhatsApp Chat with Synthetic Team/";
    e.push(entry(
        &format!("{ios_dir}_chat.txt"),
        ios.text.clone().into_bytes(),
        8,
    ));
    for m in &ios.media {
        e.push(entry(&format!("{ios_dir}{}", m.name), m.data.clone(), 8));
    }
    fs::write(out_dir.join("synthetic-ios.zip"), write_zip(&e, stored))?;
    fs::write(out_dir.join("synthetic-ios_chat.txt"), &ios.text)?;

    // Android · 24h · DMY · flat
    let mut e = Vec::new();
    e.push(entry("_chat.txt", android.text.clone().into_bytes(), 8));
    for m in &android.media {
        e.push(entry(&m.name, m.data.clone(), 8));
    }
    fs::write(out_dir.join("synthetic-android.zip"), write_zip(&e, stored))?;
    fs::write(out_dir.join("synthetic-android_chat.txt"), &android.text)?;

    // iOS · 12h · DMY
    let mut e = Vec::new();
    e.push(entry("_chat.txt", ios_dmy.text.clone().into_bytes(), 8));
    for m in &ios_dmy.media {
        e.push(entry(&m.name, m.data.clone(), 8));
    }
    fs::write(out_dir.join("synthetic-ios-dmy.zip"), write_zip(&e, stored))?;

    // Two-person chat (1:1) for identity-hiding coverage
    let e = vec![entry("_chat.txt", direct.text.clone().into_bytes(), 8)];
    fs::write(out_dir.join("synthetic-direct.zip"), write_zip(&e, stored))?;
    fs::write(out_dir.join("synthetic-direct_chat.txt"), &direct.text)?;

    // Hostile fixture: text, sender names and entry names are all crafted to
    // look like HTML/JS, path traversal or bidi control characters. The app
    // must render them literally and never execute or resolve them.
    let mut e = Vec::new();
    e.push(entry("_chat.txt", hostile.text.clone().into_bytes(), 8));
    let hostile_paths = [
        "../../evil.png",
        "../../<img src=x onerror=window.__pwned=16.png",
        "nested/evil\u{202E}gnp.exe\u{202C}.png",
        "../../<svg onload=window.__pwned=17>.pdf",
    ];
    for (m, path) in hostile.media.iter().zip(hostile_paths) {
        e.push(entry(path, m.data.clone(), 8));
    }
    // Unreferenced entries are still indexed by the reader; keep their names
    // hostile too so enumeration paths are covered.
    e.push(entry(
        "../../<script>window.__pwned=21</script>.bin",
        b"harmless".to_vec(),
        8,
    ));
    e.push(entry(
        "nested/..\\..\\<svg onload=window.__pwned=22>.bin",
        b"harmless".to_vec(),
        8,
    ));
    fs::write(out_dir.join("synthetic-hostile.zip"), write_zip(&e, stored))?;
    fs::write(out_dir.join("synthetic-hostile_chat.txt"), &hostile.text)?;

    for name in [
        "synthetic-ios.zip",
        "synthetic-android.zip",
        "synthetic-ios-dmy.zip",
        "synthetic-ios_chat.txt",
        "synthetic-android_chat.txt",
        "synthetic-direct.zip",
        "synthetic-direct_chat.txt",
        "synthetic-hostile.zip",
        "synthetic-hostile_chat.txt",
    ] {
        let size = fs::metadata(out_dir.join(name))
            .map(|m| m.len())
            .unwrap_or(0);
        println!("{:<28} {:>9} bytes", name, size);
    }
    println!(
        "generated in {} ({} messages each, seed {})",
        out_dir.display(),
        messages,
        seed
    );
    Ok(())
}

/// Two-person conversation whose messages, system notices and phone-like
/// numbers exercise Hide identities in a 1:1 chat as well as in groups.
fn generate_direct() -> Generated {
    let lines = [
        "[1/5/24, 09:00:00\u{202f}AM] Layla Hassan: Hi Omar Haddad, call me on +1 (555) 234-5678",
        "[1/5/24, 09:01:00\u{202f}AM] Omar Haddad: Thanks Layla Hassan — my new number is +44 20 7946 0958",
        "[1/5/24, 09:02:00\u{202f}AM] Layla Hassan: @Omar Haddad please send the file",
        "[1/5/24, 09:03:00\u{202f}AM] Layla Hassan added Omar Haddad",
        "[1/5/24, 09:04:00\u{202f}AM] Omar Haddad changed the subject to \"Trip with Layla Hassan\"",
        "[1/5/24, 09:05:00\u{202f}AM] Layla Hassan: See you at 3.",
        "[1/5/24, 09:06:00\u{202f}AM] Omar Haddad: Bye Layla Hassan!",
    ];
    Generated {
        text: lines.join("\n") + "\n",
        media: Vec::new(),
    }
}

/// iOS-style export whose dates are D/M/Y (the viewer must detect DMY).
fn generate_ios_dmy(messages: usize, seed: u64) -> Generated {
    let mut g = generate(Fmt::Ios, messages, seed);
    let mut out = Vec::new();
    for line in g.text.lines() {
        if let Some(stripped) = line.strip_prefix('[') {
            if let Some(end) = stripped.find(',') {
                let date = &stripped[..end];
                let parts: Vec<&str> = date.split('/').collect();
                if parts.len() == 3 {
                    out.push(format!(
                        "[{}/{}/{}{}",
                        parts[1],
                        parts[0],
                        parts[2],
                        &stripped[end..]
                    ));
                    continue;
                }
            }
        }
        out.push(line.to_string());
    }
    g.text = out.join("\n") + "\n";
    g
}
