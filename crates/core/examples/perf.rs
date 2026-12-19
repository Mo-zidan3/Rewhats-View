//! Native timing harness for a WhatsApp transcript.
//!
//! Usage:
//!   cargo run --release -p rewhatsview-core --example perf -- path/to/_chat.txt
//!
//! Prints parse time, search-index build time and average query latency for a
//! few representative queries. The fixture generator can produce a 200,000
//! message transcript with:
//!   cargo xtask fixtures --out /tmp/rewhatsview-perf --messages 200000

use std::time::Instant;

use rewhatsview_core::parser::parse;
use rewhatsview_core::search::SearchIndex;

fn main() {
    let Some(path) = std::env::args().nth(1) else {
        eprintln!("usage: perf <transcript.txt>");
        std::process::exit(2);
    };
    let text = std::fs::read_to_string(&path).expect("read transcript");
    println!(
        "input: {} bytes ({:.2} MiB)",
        text.len(),
        text.len() as f64 / (1024.0 * 1024.0)
    );

    let started = Instant::now();
    let chat = parse(&text).expect("parse transcript");
    let parse_ms = started.elapsed().as_secs_f64() * 1000.0;
    println!(
        "messages: {} (format {}, order {}, senders {})",
        chat.messages.len(),
        chat.format.as_str(),
        chat.order.as_str(),
        chat.senders.len()
    );
    println!("parse_ms: {parse_ms:.1}");

    let started = Instant::now();
    let index = SearchIndex::build(&chat.messages);
    let index_ms = started.elapsed().as_secs_f64() * 1000.0;
    println!("index_build_ms: {index_ms:.1}");

    for query in ["احمد", "الاجتماع", "Alice", "zzzznomatch"] {
        let runs = 5;
        let mut total_ms = 0.0;
        let mut hits = 0;
        for _ in 0..runs {
            let started = Instant::now();
            hits = index.query(query).len();
            total_ms += started.elapsed().as_secs_f64() * 1000.0;
        }
        println!(
            "query {query:?}: hits={hits} avg_ms={:.2}",
            total_ms / runs as f64
        );
    }
}
