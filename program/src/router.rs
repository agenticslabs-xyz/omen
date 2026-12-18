//! Omen's router. Works out what a question is about, then gives the writer its first state.
//! Must match web/router.js bit for bit.
//!
//! Section layout, after the GRU section of the blob, every part padded to 8 bytes:
//!   "RTR1" buckets u16, topics u16, unknown u16, 0 u16, margin i32
//!   weights i8 [buckets][topics], bias i32 [topics], start states i8 [topics][H], labels [topics][32] ASCII

pub const LABEL: usize = 32;
/// A run of letters and digits this long is an address. The router reads it as the word ADDRESS.
pub const ADDRESS_RUN: usize = 32;

/// What a topic is for, from its label: a question, reading an address ("READ ...") or a journal mood ("MOOD ...").
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Ask,
    Read,
    Mood,
}

pub struct Router<'a> {
    pub buckets: usize,
    pub topics: usize,
    pub unknown: usize,
    pub margin: i64,
    w: &'a [u8],
    b: &'a [u8],
    e: &'a [u8],
    labels: &'a [u8],
}

const FNV0: u32 = 2166136261;
const FNVP: u32 = 16777619;

#[inline(always)]
fn fnv(h: u32, b: u8) -> u32 {
    (h ^ b as u32).wrapping_mul(FNVP)
}

impl<'a> Router<'a> {
    /// `take` hands out the next part of the blob, padded to 8 bytes.
    pub fn parse(head: &[u8], h: usize, mut take: impl FnMut(usize) -> Option<&'a [u8]>) -> Option<Router<'a>> {
        if head.len() < 16 || &head[0..4] != b"RTR1" {
            return None;
        }
        let buckets = u16::from_le_bytes([head[4], head[5]]) as usize;
        let topics = u16::from_le_bytes([head[6], head[7]]) as usize;
        let unknown = u16::from_le_bytes([head[8], head[9]]) as usize;
        let margin = i32::from_le_bytes([head[12], head[13], head[14], head[15]]) as i64;
        if buckets == 0 || !buckets.is_power_of_two() || topics < 2 || unknown >= topics {
            return None;
        }
        Some(Router {
            buckets,
            topics,
            unknown,
            margin,
            w: take(buckets * topics)?,
            b: take(topics * 4)?,
            e: take(topics * h)?,
            labels: take(topics * LABEL)?,
        })
    }

    fn add(&self, z: &mut [i32], k: u32, n: &mut usize) {
        let o = (k as usize & (self.buckets - 1)) * self.topics;
        for (s, &w) in z.iter_mut().zip(&self.w[o..o + self.topics]) {
            *s += w as i8 as i32;
        }
        *n += 1;
    }

    pub fn kind(&self, topic: usize) -> Kind {
        let l = &self.labels[topic * LABEL..topic * LABEL + LABEL];
        if l.starts_with(b"READ ") {
            Kind::Read
        } else if l.starts_with(b"MOOD ") {
            Kind::Mood
        } else {
            Kind::Ask
        }
    }

    /// The topic with this label, if there is one.
    pub fn find(&self, label: &[u8]) -> Option<usize> {
        (0..self.topics).find(|&t| self.label(t).as_bytes() == label)
    }

    /// Scores every topic for the question. Returns (topic, lead of the best over the next best).
    /// Upper case, anything but A-Z and 0-9 splits words. A word of ADDRESS_RUN or more characters is read as
    /// ADDRESS. Each word adds itself and the 3 and 4 letter pieces of "<word>".
    /// Only topics of one kind compete: READ topics when the program read an address in the question (`subject`),
    /// question topics otherwise. With an address the best READ topic always wins. Otherwise the best topic wins if
    /// it leads by at least `margin`, and if it does not, or for a question with no words at all, the unknown
    /// topic wins.
    pub fn classify(&self, q: &[u8], z: &mut [i32], subject: bool) -> (usize, i64) {
        for (c, s) in z.iter_mut().enumerate().take(self.topics) {
            *s = i32::from_le_bytes([self.b[4 * c], self.b[4 * c + 1], self.b[4 * c + 2], self.b[4 * c + 3]]);
        }
        let mut n = 0usize;
        let mut word = [0u8; 130];
        let mut len = 0usize;
        for i in 0..=q.len() {
            let b = if i < q.len() { q[i].to_ascii_uppercase() } else { b' ' };
            if b.is_ascii_uppercase() || b.is_ascii_digit() {
                if len < word.len() - 2 {
                    word[1 + len] = b;
                    len += 1;
                }
                continue;
            }
            if len == 0 {
                continue;
            }
            if len >= ADDRESS_RUN {
                word[1..8].copy_from_slice(b"ADDRESS");
                len = 7;
            }
            let w = &word[1..1 + len];
            self.add(z, w.iter().fold(fnv(FNV0, b'W'), |h, &c| fnv(h, c)), &mut n);
            word[0] = b'<';
            word[1 + len] = b'>';
            let p = &word[..len + 2];
            for g in 3..=4 {
                if p.len() >= g {
                    for s in 0..=p.len() - g {
                        self.add(z, p[s..s + g].iter().fold(FNV0, |h, &c| fnv(h, c)), &mut n);
                    }
                }
            }
            len = 0;
        }
        let want = if subject { Kind::Read } else { Kind::Ask };
        let mut best = usize::MAX;
        let mut second = usize::MAX;
        for c in 0..self.topics {
            if self.kind(c) == want && (best == usize::MAX || z[c] > z[best]) {
                best = c;
            }
        }
        for c in 0..self.topics {
            if self.kind(c) == want && c != best && (second == usize::MAX || z[c] > z[second]) {
                second = c;
            }
        }
        if best == usize::MAX {
            return (self.unknown, 0);
        }
        let lead = if second == usize::MAX { i64::MAX } else { z[best] as i64 - z[second] as i64 };
        if subject {
            return (best, lead);
        }
        (if n > 0 && lead >= self.margin { best } else { self.unknown }, lead)
    }

    /// The writer's first state: the topic's start state plus a quarter of the mind, clamped.
    pub fn start(&self, topic: usize, mind: &[i8], h: &mut [i8]) {
        let hh = h.len();
        let e = &self.e[topic * hh..topic * hh + hh];
        for k in 0..hh {
            let v = e[k] as i8 as i16 + ((mind[k] as i16) >> 2);
            h[k] = v.clamp(-127, 127) as i8;
        }
    }

    pub fn label(&self, topic: usize) -> &'a str {
        let l = &self.labels[topic * LABEL..topic * LABEL + LABEL];
        let n = l.iter().position(|&b| b == 0).unwrap_or(LABEL);
        core::str::from_utf8(&l[..n]).unwrap_or("?")
    }
}
