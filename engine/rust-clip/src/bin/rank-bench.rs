use std::hint::black_box;
use std::io::{self, Read};
use std::time::Instant;
use virality_rust_clip::moments::{Selection, select_sentence_candidates};
fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut input = String::new();
    io::stdin().read_to_string(&mut input)?;
    let selection: Selection = serde_json::from_str(&input)?;
    let samples: usize = std::env::args()
        .nth(1)
        .as_deref()
        .unwrap_or("100")
        .parse()?;
    for _ in 0..30 {
        black_box(select_sentence_candidates(black_box(&selection)));
    }
    let start = Instant::now();
    let mut count = 0;
    for _ in 0..samples {
        count += black_box(select_sentence_candidates(black_box(&selection))).len();
    }
    let ms = start.elapsed().as_secs_f64() * 1000.0 / samples as f64;
    println!("{ms} {count}");
    Ok(())
}
