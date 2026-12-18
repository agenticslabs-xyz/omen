//! Checks the program's journal mood rule against web/journal.js on a grid of inputs (scripts/mood-table.mjs).
use solana_model::journal::{coin, mood};

#[test]
fn mood_matches_reference() {
    let table = include_str!("mood-table.txt");
    let mut n = 0;
    for line in table.lines() {
        let f: Vec<u64> = line.split(' ').map(|x| x.parse().unwrap()).collect();
        let got = mood(f[0], f[1], f[2], f[3] as u8, f[4], f[5] as u32);
        assert_eq!(got as u64, f[6], "mood for {line}");
        n += 1;
    }
    assert!(n > 1800);
    // The chance bit is bit 16 of the entry's seed in both.
    assert_eq!(coin(0x0001_0000), 1);
    assert_eq!(coin(0x0000_ffff), 0);
}
