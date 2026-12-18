//! Omen's journal. Every few hours the program works out how Omen feels from its own life since the last entry: how
//! many questions it heard, whether someone asked it to draw or sing, and how long it has gone without anyone asking it
//! anything, and whether someone minted one of its pieces. Then Omen draws a picture and writes an entry. Nothing about the network goes into the mood. The rules
//! are fixed here, so a mood always means the same thing. Must match web/journal.js.
//!
//! Journal account, PDA ["journal", mind]:
//!   [0..4] "JRNL"  [8..40] mind  [40..48] entries opened  [48..56] entries finished  [56..64] unix time the last
//!   entry was opened  [64..72] questions the mind had heard then  [72] mood of the last finished entry (255 none)
//!   [73] entries in a row after the first with no questions  [76..80] art requests the mind had heard when the last entry opened
//!   [80..84] pieces in the collection when the last entry opened
//!   [88..88+H] the mind as the last finished entry left it, then the last KEEP finished entries, ENTRY bytes each,
//!   entry n at slot n % KEEP.
//!
//! Entry: [0..8] number  [8..16] slot  [16..24] unix time  [24] mood  [26] entries in a row with no questions before
//!   this one  [28..32] state drift in tenths of a percent  [32..40] questions since the entry before  [40..48] seconds
//!   since the entry before  [48..56] art requests since the entry before  [56..64] epoch  [64..72] slot in the epoch
//!   [72..80] slots in the epoch  [80..112] the picture's name  [112..114] text length  [116..120] pieces minted
//!   since the entry before  [120..360] text
//!   [360..360+H] the mind the entry started from

/// The shortest time between two entries.
#[cfg(not(feature = "local-short-gap"))]
pub const GAP_SECS: i64 = 4 * 3600;
#[cfg(feature = "local-short-gap")]
pub const GAP_SECS: i64 = 60;
pub const HDR: usize = 88;
pub const KEEP: usize = 12;
pub const TEXT: usize = 120;
pub const START: usize = 360;

pub fn ring(h: usize) -> usize {
    (HDR + h + 7) & !7
}
pub fn entry_size(h: usize) -> usize {
    (START + h + 7) & !7
}
pub fn size(h: usize) -> usize {
    ring(h) + KEEP * entry_size(h)
}

pub const BRAND_NEW: u8 = 0;
pub const INSPIRED: u8 = 1;
pub const BUSY: u8 = 2;
pub const HAPPY: u8 = 3;
pub const CURIOUS: u8 = 4;
pub const CALM: u8 = 5;
pub const QUIET: u8 = 6;
pub const THOUGHTFUL: u8 = 7;
pub const LONELY: u8 = 8;
pub const MOODS: [&str; 9] = ["BRAND NEW", "INSPIRED", "BUSY", "HAPPY", "CURIOUS", "CALM", "QUIET", "THOUGHTFUL", "LONELY"];

/// Questions since the last entry from which Omen is busy, and from which it is happy.
pub const BUSY_FROM: u64 = 10;
pub const HAPPY_FROM: u64 = 4;
/// Entries in a row with no questions before this one, from which a quiet entry is lonely. With the four hour gap,
/// two quiet entries and this one make about twelve hours.
pub const LONELY_AFTER: u8 = 2;

/// The mood for an entry. `opened` is how many entries came before it, `questions` and `art` what the mind heard
/// since the last one, `quiet` how many entries in a row before this one had no questions, `minted` how many of its
/// pieces were minted since the last one, and `coin` one bit of the entry's seed, which picks between two moods that
/// fit the same day.
pub fn mood(opened: u64, questions: u64, art: u64, quiet: u8, minted: u64, coin: u32) -> u8 {
    if opened == 0 {
        BRAND_NEW
    } else if minted > 0 {
        if coin & 1 == 0 { HAPPY } else { INSPIRED }
    } else if art > 0 {
        INSPIRED
    } else if questions >= BUSY_FROM {
        BUSY
    } else if questions >= HAPPY_FROM {
        HAPPY
    } else if questions > 0 {
        if coin & 1 == 0 { CURIOUS } else { CALM }
    } else if quiet >= LONELY_AFTER {
        LONELY
    } else if coin & 1 == 0 {
        QUIET
    } else {
        THOUGHTFUL
    }
}

/// The topic an entry writes from. A mint gives HAPPY and INSPIRED their own lines, since the usual ones talk about
/// questions and requests.
pub fn label(mood: u8, minted: u64) -> String {
    let mut l = String::from("MOOD ");
    l.push_str(MOODS[mood as usize]);
    if minted > 0 && (mood == HAPPY || mood == INSPIRED) {
        l.push_str(" MINT");
    }
    l
}

/// The bit of an entry's seed that picks between two moods.
pub fn coin(rng: u32) -> u32 {
    (rng >> 16) & 1
}

/// State drift: how far the mind's hidden state moved from where the last entry left it, as the mean absolute change
/// per unit in tenths of a percent of the full range.
pub fn drift(now: &[i8], then: &[u8]) -> u32 {
    let total: u64 = now.iter().zip(then).map(|(&a, &b)| (a as i32 - b as i8 as i32).unsigned_abs() as u64).sum();
    (total * 1000 / (254 * now.len().max(1) as u64)) as u32
}
