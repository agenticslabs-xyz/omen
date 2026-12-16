//! Omen's art heads: a picture and a sung phrase, both from the state its mind is in after an answer.
//! Integer maths only. Must match web/art.js bit for bit. Blob layout is described there.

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
}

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
        if b.len() < 16 || &b[0..4] != b"ART1" {
            return None;
        }
        let (song_len, sng_len, pic_len) = (u32_at(b, 4), u32_at(b, 8), u32_at(b, 12));
        if 16 + song_len + sng_len + pic_len != b.len() {
            return None;
        }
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

        let q = &b[16 + song_len + sng_len..];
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
        Some(Art { song, pic })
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
