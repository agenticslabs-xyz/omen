//! Omen's art heads: a picture and a sung phrase, both from the state its mind is in when the question arrives,
//! and the names Omen gives them. Integer maths only. Must match web/art.js bit for bit. Blob layout is described there.

use crate::gru::Model;

/// Largest picture side, song length and song state the reply keeps room for.
pub const PIC_MAX: usize = 32;
pub const NOTES_MAX: usize = 64;
pub const SONG_H_MAX: usize = 64;

pub struct Pic<'a> {
    pub size: usize,
    z: usize,
    n1: usize,
    n2: usize,
    sz: u32,
    s1: u32,
    s2: u32,
    s3: u32,
    h: usize,
    mirror: bool,
    p: &'a [u8],
    w1: &'a [u8],
    b1: &'a [u8],
    w2: &'a [u8],
    b2: &'a [u8],
    w3: &'a [u8],
    b3: &'a [u8],
    act: &'a [u8],
    luts: &'a [u8],
}

pub struct Song<'a> {
    pub model: Model<'a>,
    pub classes: usize,
    pub steps: usize,
    mix: i32,
    shift_c: u32,
    shift_m: u32,
    h: usize,
    pc: &'a [u8],
    pc_bias: &'a [u8],
    pm: &'a [u8],
    e: &'a [u8],
    tonics: &'a [u8],
    labels: &'a [u8],
}

pub struct Art<'a> {
    pub song: Song<'a>,
    pub pic: Pic<'a>,
    pub names: Names<'a>,
}

/// Words Omen names its art with. Groups in order: picture adjectives by brightness (4), picture nouns by colour and
/// busyness (3 x 2), song adjectives by mode (one per song class), song nouns by contour and pace (3 x 2).
pub struct Names<'a> {
    /// Brightness, colour and busyness thresholds for pictures, hold count threshold for songs.
    bright: [u8; 3],
    hue: [u8; 2],
    busy: u16,
    holds: u8,
    groups: [&'a [u8]; NAME_GROUPS_MAX],
    n: usize,
}

const NAME_GROUPS_MAX: usize = 32;
/// Longest name, in bytes.
pub const NAME_MAX: usize = 32;

struct Cursor<'a> {
    b: &'a [u8],
    p: usize,
}

impl<'a> Cursor<'a> {
    fn take(&mut self, n: usize) -> Option<&'a [u8]> {
        let s = self.b.get(self.p..self.p + n)?;
        self.p += (n + 7) & !7;
        Some(s)
    }
}

#[inline(always)]
fn u16_at(b: &[u8], o: usize) -> usize {
    u16::from_le_bytes([b[o], b[o + 1]]) as usize
}
#[inline(always)]
fn u32_at(b: &[u8], o: usize) -> usize {
    u32::from_le_bytes([b[o], b[o + 1], b[o + 2], b[o + 3]]) as usize
}
#[inline(always)]
fn i16_at(s: &[u8], i: usize) -> i32 {
    i16::from_le_bytes([s[2 * i], s[2 * i + 1]]) as i32
}
#[inline(always)]
fn i32_at(s: &[u8], i: usize) -> i32 {
    i32::from_le_bytes([s[4 * i], s[4 * i + 1], s[4 * i + 2], s[4 * i + 3]])
}

impl<'a> Art<'a> {
    pub fn parse(b: &'a [u8]) -> Option<Art<'a>> {
        if b.len() < 24 || &b[0..4] != b"ART2" {
            return None;
        }
        let (song_len, sng_len, pic_len, nam_len) = (u32_at(b, 4), u32_at(b, 8), u32_at(b, 12), u32_at(b, 16));
        if 24 + song_len + sng_len + pic_len + nam_len != b.len() {
            return None;
        }
        let b = &b[8..];
        let model = Model::parse(&b[16..16 + song_len])?;
        if model.router.is_some() || model.h > SONG_H_MAX {
            return None;
        }

        let s = &b[16 + song_len..16 + song_len + sng_len];
        if s.len() < 24 || &s[0..4] != b"SNG1" {
            return None;
        }
        let (classes, steps, hs) = (u16_at(s, 4), u16_at(s, 6), u16_at(s, 8));
        let mix = i16::from_le_bytes([s[10], s[11]]) as i32;
        let (shift_c, shift_m, n_tonics, h) = (s[12] as u32, s[13] as u32, u16_at(s, 14), u16_at(s, 16));
        if hs != model.h || classes == 0 || steps == 0 || steps > NOTES_MAX || n_tonics == 0 || h == 0 {
            return None;
        }
        let mut c = Cursor { b: s, p: 24 };
        let song = Song {
            classes,
            steps,
            mix,
            shift_c,
            shift_m,
            h,
            pc: c.take(classes * h)?,
            pc_bias: c.take(classes * 4)?,
            pm: c.take(hs * h)?,
            e: c.take(classes * hs)?,
            tonics: c.take(n_tonics)?,
            labels: c.take(classes * 16)?,
            model,
        };
        if c.p != s.len() {
            return None;
        }

        let q = &b[16 + song_len + sng_len..16 + song_len + sng_len + pic_len];
        if q.len() < 16 || &q[0..4] != b"PIC1" {
            return None;
        }
        let (size, z, n1, n2) = (q[4] as usize, q[5] as usize, q[6] as usize, q[7] as usize);
        if size == 0 || size > PIC_MAX || z == 0 || z > 32 || n1 == 0 || n1 > 64 || n2 == 0 || n2 > 64 {
            return None;
        }
        let ph = u16_at(q, 12);
        let mut c = Cursor { b: q, p: 16 };
        let pic = Pic {
            size,
            z,
            n1,
            n2,
            sz: q[8] as u32,
            s1: q[9] as u32,
            s2: q[10] as u32,
            s3: q[11] as u32,
            h: ph,
            mirror: q[14] != 0,
            p: c.take(z * ph)?,
            w1: c.take(n1 * (z + 3))?,
            b1: c.take(n1 * 2)?,
            w2: c.take(n2 * n1)?,
            b2: c.take(n2 * 2)?,
            w3: c.take(2 * n2)?,
            b3: c.take(4)?,
            act: c.take(n1 + n2)?,
            luts: c.take(3 * 512)?,
        };
        if c.p != q.len() || ph != song.h {
            return None;
        }
        let names = Names::parse(&b[16 + song_len + sng_len + pic_len..], song.classes)?;
        Some(Art { song, pic, names })
    }

    /// The Omen hidden size these heads read.
    pub fn omen_h(&self) -> usize {
        self.song.h
    }
}

#[inline(always)]
fn w(s: &[u8], i: usize) -> i32 {
    s[i] as i8 as i32
}

impl<'a> Pic<'a> {
    pub fn coord(&self, i: usize) -> i32 {
        (2 * i as i32 - (self.size as i32 - 1)) * (128 / self.size as i32)
    }

    /// The first layer's part that is the same for every pixel, from Omen's state.
    pub fn base(&self, h: &[i8], out: &mut [i32]) {
        let mut z = [0i32; 32];
        for (k, zk) in z.iter_mut().enumerate().take(self.z) {
            let mut s = 0i32;
            for (j, &hj) in h.iter().enumerate().take(self.h) {
                s += w(self.p, k * self.h + j) * hj as i32;
            }
            *zk = (s >> self.sz).clamp(-127, 127);
        }
        for (k, o) in out.iter_mut().enumerate().take(self.n1) {
            let mut s = i16_at(self.b1, k);
            for (i, &zi) in z.iter().enumerate().take(self.z) {
                s += w(self.w1, k * (self.z + 3) + i) * zi;
            }
            *o = s;
        }
    }

    /// Draws rows [from, to) into `px`, which holds size * size bytes. Same maths as web/art.js pixel(), laid out
    /// for the chain: weights are widened once per call, and the parts that depend only on the row or the column
    /// are worked out once.
    pub fn draw_rows(&self, h: &[i8], from: usize, to: usize, px: &mut [u8]) {
        let (n1, n2, zc, size) = (self.n1, self.n2, self.z + 3, self.size);
        let wide = |s: &[u8]| -> Vec<i32> { s.iter().map(|&b| b as i8 as i32).collect() };
        let mut base = vec![0i32; n1];
        self.base(h, &mut base);
        let wx: Vec<i32> = (0..n1).map(|k| w(self.w1, k * zc + self.z)).collect();
        let wy: Vec<i32> = (0..n1).map(|k| w(self.w1, k * zc + self.z + 1)).collect();
        let wr: Vec<i32> = (0..n1).map(|k| w(self.w1, k * zc + self.z + 2)).collect();
        let w2 = wide(self.w2);
        let w3 = wide(self.w3);
        let b2: Vec<i32> = (0..n2).map(|k| i16_at(self.b2, k)).collect();
        let b3 = [i16_at(self.b3, 0), i16_at(self.b3, 1)];
        let lut = wide(self.luts);
        let act1: Vec<usize> = self.act[..n1].iter().map(|&a| a as usize * 512).collect();
        let act2: Vec<usize> = self.act[n1..n1 + n2].iter().map(|&a| a as usize * 512).collect();
        let look = |at: usize, v: i32| -> i32 { lut[at + if at == 0 { (v & 511) as usize } else { (v + 256).clamp(0, 511) as usize }] };
        let xs: Vec<i32> = (0..size).map(|i| self.coord(i)).collect();
        let mut rowb = vec![0i32; n1];
        let mut a1 = vec![0i32; n1];
        let mut a2 = vec![0i32; n2];
        for row in from..to.min(size) {
            let y = xs[row];
            for k in 0..n1 {
                rowb[k] = base[k] + wy[k] * y;
            }
            for (col, &x) in xs.iter().enumerate() {
                let xi = if self.mirror { x.abs() } else { x };
                let r = ((x * x + y * y) >> 7).min(127);
                for k in 0..n1 {
                    a1[k] = look(act1[k], (rowb[k] + wx[k] * xi + wr[k] * r) >> self.s1);
                }
                for k in 0..n2 {
                    let s: i32 = w2[k * n1..(k + 1) * n1].iter().zip(a1.iter()).map(|(a, b)| a * b).sum();
                    a2[k] = look(act2[k], (b2[k] + s) >> self.s2);
                }
                let mut out = [0i32; 2];
                for (o, v) in out.iter_mut().enumerate() {
                    let s: i32 = w3[o * n2..(o + 1) * n2].iter().zip(a2.iter()).map(|(a, b)| a * b).sum();
                    *v = (look(2 * 512, (b3[o] + s) >> self.s3) + 128) >> 4;
                }
                px[row * size + col] = ((out[1] << 4) | out[0]) as u8;
            }
        }
    }
}

const FNV0: u32 = 2166136261;
const FNVP: u32 = 16777619;

impl<'a> Song<'a> {
    /// The mode picked from Omen's state, the song's first state, a seed from the state's bytes and the key.
    pub fn start(&self, h: &[i8], h0: &mut [i8]) -> (usize, u32, u8) {
        let mut cls = 0;
        let mut best = i32::MIN;
        for c in 0..self.classes {
            let mut s = 0i32;
            for (j, &hj) in h.iter().enumerate().take(self.h) {
                s += w(self.pc, c * self.h + j) * hj as i32;
            }
            let s = (s >> self.shift_c) + i32_at(self.pc_bias, c);
            if s > best {
                best = s;
                cls = c;
            }
        }
        let hs = self.model.h;
        for (k, o) in h0.iter_mut().enumerate().take(hs) {
            let mut s = 0i32;
            for (j, &hj) in h.iter().enumerate().take(self.h) {
                s += w(self.pm, k * self.h + j) * hj as i32;
            }
            let m = (s >> self.shift_m).clamp(-127, 127);
            *o = (w(self.e, cls * hs + k) + ((m * self.mix) >> 8)).clamp(-127, 127) as i8;
        }
        let mut seed = FNV0;
        for &hj in h.iter().take(self.h) {
            seed = (seed ^ hj as u8 as u32).wrapping_mul(FNVP);
        }
        if seed == 0 {
            seed = 1;
        }
        let tonic = self.tonics[(seed >> 8) as usize % self.tonics.len()];
        (cls, seed, tonic)
    }

    pub fn label(&self, c: usize) -> &str {
        let l = &self.labels[c * 16..c * 16 + 16];
        let n = l.iter().position(|&b| b == 0).unwrap_or(16);
        core::str::from_utf8(&l[..n]).unwrap_or("?")
    }

    /// The vocabulary index of the hold mark, which may not open a song.
    pub fn hold(&self) -> usize {
        self.model.vocab.iter().position(|&b| b == b'-').unwrap_or(usize::MAX)
    }
}

/// The state the art heads read: the mind the question found, with a little noise from the slot and the reply number,
/// so two questions asked of the same mind still get their own picture and song.
pub fn art_input(mind: &[i8], slot: u64, index: u64, out: &mut [i8]) {
    let mut x = (slot as u32) ^ (index as u32).wrapping_mul(0x85eb_ca6b) ^ 0x27d4_eb2f;
    for (o, &m) in out.iter_mut().zip(mind) {
        x = x.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        let noise = ((x >> 24) as u8 as i8 as i16) >> 3;
        *o = (m as i16 + noise).clamp(-127, 127) as i8;
    }
}

/// NAM1: "NAM1" groups u16, holds u8, pad u8, bright [3] u8, hue [2] u8, pad u8, busy u16, pad [6], then the groups,
/// each a count u8 and that many words of a length u8 and ASCII upper case, padded to 8 at the end.
impl<'a> Names<'a> {
    fn parse(b: &'a [u8], classes: usize) -> Option<Names<'a>> {
        if b.len() < 24 || &b[0..4] != b"NAM1" {
            return None;
        }
        let n = u16_at(b, 4);
        if n != 4 + 6 + classes + 6 || n > NAME_GROUPS_MAX {
            return None;
        }
        let mut groups: [&[u8]; NAME_GROUPS_MAX] = [&[]; NAME_GROUPS_MAX];
        let mut p = 24;
        for g in groups.iter_mut().take(n) {
            let count = *b.get(p)? as usize;
            let start = p;
            p += 1;
            for _ in 0..count {
                let len = *b.get(p)? as usize;
                if len == 0 || len > 12 {
                    return None;
                }
                p += 1 + len;
            }
            if count == 0 || p > b.len() {
                return None;
            }
            *g = &b[start..p];
        }
        if (p + 7) & !7 != b.len() {
            return None;
        }
        Some(Names { bright: [b[8], b[9], b[10]], hue: [b[11], b[12]], busy: u16_at(b, 14) as u16, holds: b[6], groups, n })
    }

    /// Word k (mod the group's size) of group g.
    fn word(&self, g: usize, k: u32) -> &'a [u8] {
        let grp = self.groups[g.min(self.n - 1)];
        let count = grp[0] as u32;
        let mut p = 1;
        for _ in 0..k % count {
            p += 1 + grp[p] as usize;
        }
        &grp[p + 1..p + 1 + grp[p] as usize]
    }

    /// A name from an adjective, a noun and one of four forms. `h` picks the words and the form. Names hold words
    /// only: a reply often gives the slot already, so a number in the name would repeat it.
    fn compose(adj: &[u8], noun: &[u8], form: u32, out: &mut [u8; NAME_MAX]) -> usize {
        let mut v: Vec<u8> = Vec::with_capacity(40);
        if form == 1 || form == 3 {
            v.extend_from_slice(b"THE ");
        }
        if form < 2 {
            v.extend_from_slice(adj);
            v.push(b' ');
        }
        v.extend_from_slice(noun);
        let n = v.len().min(NAME_MAX);
        out[..n].copy_from_slice(&v[..n]);
        n
    }

    /// The picture's name, from how bright and busy it is, its colour and a hash of its dots.
    /// Each dot holds its colour in the high four bits and its brightness in the low four.
    pub fn picture(&self, px: &[u8], size: usize, out: &mut [u8; NAME_MAX]) -> usize {
        let (mut sb, mut sk, mut busy) = (0u32, 0u32, 0u32);
        let mut h = FNV0;
        for (i, &p) in px.iter().enumerate().take(size * size) {
            sb += (p & 15) as u32;
            sk += (p >> 4) as u32;
            if i % size != 0 && ((p & 15) as i32 - (px[i - 1] & 15) as i32).abs() >= 4 {
                busy += 1;
            }
            h = (h ^ p as u32).wrapping_mul(FNVP);
        }
        let cells = (size * size) as u32;
        let (b, k) = ((sb * 16 / cells) as u8, (sk * 16 / cells) as u8);
        let bright = self.bright.iter().filter(|&&t| b >= t).count();
        let hue = self.hue.iter().filter(|&&t| k >= t).count();
        let busy = (busy >= self.busy as u32) as usize;
        let adj = self.word(bright, h >> 8);
        let noun = self.word(4 + hue * 2 + busy, h >> 16);
        Self::compose(adj, noun, h >> 30, out)
    }

    /// The song's name, from its mode, whether it ends higher or lower than it starts, how many holds it has and a
    /// hash of its notes. `vocab` is the song GRU's: letters are pitches and "-" holds the note before.
    pub fn song(&self, notes: &[u8], vocab: &[u8], cls: usize, classes: usize, out: &mut [u8; NAME_MAX]) -> usize {
        let (mut first, mut last, mut holds) = (-1i32, -1i32, 0u32);
        let mut h = FNV0;
        for &c in notes {
            let ch = vocab.get(c as usize).copied().unwrap_or(b'-');
            if ch == b'-' {
                holds += 1;
            } else {
                if first < 0 {
                    first = ch as i32;
                }
                last = ch as i32;
            }
            h = (h ^ c as u32).wrapping_mul(FNVP);
        }
        let contour = if last - first > 2 { 0 } else if first - last > 2 { 1 } else { 2 };
        let slow = (holds >= self.holds as u32) as usize;
        let adj = self.word(10 + cls.min(classes - 1), h >> 8);
        let noun = self.word(10 + classes + contour * 2 + slow, h >> 16);
        Self::compose(adj, noun, h >> 30, out)
    }
}

/// A number with commas, as the program writes live values.
pub fn commas(mut n: u64, out: &mut Vec<u8>) {
    let mut d = [0u8; 27];
    let mut i = d.len();
    let mut k = 0;
    loop {
        if k > 0 && k % 3 == 0 {
            i -= 1;
            d[i] = b',';
        }
        i -= 1;
        d[i] = b'0' + (n % 10) as u8;
        n /= 10;
        k += 1;
        if n == 0 {
            break;
        }
    }
    out.extend_from_slice(&d[i..]);
}
