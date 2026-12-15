//! Integer GRU forward pass. Must match model/quant.py bit for bit.

use crate::router::Router;

pub const EXP_N: usize = 256;

pub struct Model<'a> {
    pub h: usize,
    pub v: usize,
    pub tau_default: u16,
    pub vocab: &'a [u8],
    u: &'a [u8],
    uoff: &'a [u8],
    umult: &'a [u8],
    x: &'a [u8],
    bhn: &'a [u8],
    wo: &'a [u8],
    wooff: &'a [u8],
    womult: &'a [u8],
    bo: &'a [u8],
    sig: &'a [u8],
    tanh: &'a [u8],
    exp: &'a [u8],
    /// Present when the blob carries a router section after the GRU.
    pub router: Option<Router<'a>>,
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
fn rd_i32(s: &[u8], i: usize) -> i64 {
    i32::from_le_bytes([s[4 * i], s[4 * i + 1], s[4 * i + 2], s[4 * i + 3]]) as i64
}

#[inline(always)]
fn rd_i16(s: &[u8], i: usize) -> i64 {
    i16::from_le_bytes([s[2 * i], s[2 * i + 1]]) as i64
}

#[inline(always)]
fn lut_index(a: i64) -> usize {
    ((a.clamp(-2048, 2047) + 2048) >> 3) as usize
}

/// Dot product of two u8 rows whose length is a multiple of 8.
#[inline(always)]
fn dot(w: &[u8], x: &[u8]) -> i64 {
    let mut s: u32 = 0;
    for (a, b) in w.chunks_exact(8).zip(x.chunks_exact(8)) {
        s += a[0] as u32 * b[0] as u32
            + a[1] as u32 * b[1] as u32
            + a[2] as u32 * b[2] as u32
            + a[3] as u32 * b[3] as u32
            + a[4] as u32 * b[4] as u32
            + a[5] as u32 * b[5] as u32
            + a[6] as u32 * b[6] as u32
            + a[7] as u32 * b[7] as u32;
    }
    s as i64
}

pub fn xorshift32(mut x: u32) -> u32 {
    x ^= x << 13;
    x ^= x >> 17;
    x ^= x << 5;
    x
}

impl<'a> Model<'a> {
    pub fn parse(b: &'a [u8]) -> Option<Model<'a>> {
        if b.len() < 16 || &b[0..4] != b"GRU1" {
            return None;
        }
        let h = u16::from_le_bytes([b[4], b[5]]) as usize;
        let v = u16::from_le_bytes([b[6], b[7]]) as usize;
        let tau_default = u16::from_le_bytes([b[8], b[9]]);
        if h == 0 || h % 8 != 0 || h > 512 || v == 0 || v > 255 {
            return None;
        }
        let mut c = Cursor { b, p: 16 };
        let mut m = Model {
            h,
            v,
            tau_default,
            vocab: c.take(v)?,
            u: c.take(3 * h * h)?,
            uoff: c.take(3 * h * 4)?,
            umult: c.take(3 * h * 4)?,
            x: c.take(v * 3 * h * 2)?,
            bhn: c.take(h * 2)?,
            wo: c.take(v * h)?,
            wooff: c.take(v * 4)?,
            womult: c.take(v * 4)?,
            bo: c.take(v * 2)?,
            sig: c.take(512)?,
            tanh: c.take(512)?,
            exp: c.take(EXP_N * 2)?,
            router: None,
        };
        if c.p < b.len() {
            let head = c.take(16)?;
            m.router = Some(Router::parse(head, h, |n| c.take(n))?);
        }
        if c.p != b.len() {
            return None;
        }
        Some(m)
    }

    /// h <- gru(c, h). `hu` and `hn` are scratch buffers of length H.
    pub fn step(&self, c: usize, h: &mut [i8], hu: &mut [u8], hn: &mut [i8]) {
        let hh = self.h;
        let mut sh: i64 = 0;
        for k in 0..hh {
            hu[k] = (h[k] as i16 + 128) as u8;
            sh += h[k] as i64;
        }
        let xb = c * 3 * hh;
        for j in 0..hh {
            let mut pre = [0i64; 3];
            for (g, p) in pre.iter_mut().enumerate() {
                let row = g * hh + j;
                let acc = dot(&self.u[row * hh..row * hh + hh], hu) + rd_i32(self.uoff, row) - 128 * sh;
                *p = (acc * rd_i32(self.umult, row)) >> 16;
            }
            let rq = self.sig[lut_index(rd_i16(self.x, xb + j) + pre[0])] as i64;
            let zq = self.sig[lut_index(rd_i16(self.x, xb + hh + j) + pre[1])] as i64;
            let nh = pre[2] + rd_i16(self.bhn, j);
            let nq = self.tanh[lut_index(rd_i16(self.x, xb + 2 * hh + j) + ((rq * nh) >> 7))] as i8 as i64;
            hn[j] = (((128 - zq) * nq + zq * h[j] as i64 + 64) >> 7) as i8;
        }
        h.copy_from_slice(hn);
    }

    /// Sample the next character index from logits(h). Returns (index, rng).
    /// `ban` is a character that may not be picked (usize::MAX for none).
    pub fn sample(&self, h: &[i8], hu: &mut [u8], logits: &mut [i64], tau: u16, rng: u32, ban: usize) -> (usize, u32) {
        let hh = self.h;
        let mut sh: i64 = 0;
        for k in 0..hh {
            hu[k] = (h[k] as i16 + 128) as u8;
            sh += h[k] as i64;
        }
        let mut m = i64::MIN;
        let mut am = 0;
        for j in 0..self.v {
            let acc = dot(&self.wo[j * hh..j * hh + hh], hu) + rd_i32(self.wooff, j) - 128 * sh;
            let l = ((acc * rd_i32(self.womult, j)) >> 16) + rd_i16(self.bo, j);
            logits[j] = l;
            if l > m && j != ban {
                m = l;
                am = j;
            }
        }
        if tau == 0 {
            return (am, rng);
        }
        let mut total: u64 = 0;
        for (j, l) in logits.iter_mut().take(self.v).enumerate() {
            let k = if j == ban || *l > m { EXP_N } else { ((((m - *l) * 256) / tau as i64) >> 4) as usize };
            let w = if k < EXP_N { u16::from_le_bytes([self.exp[2 * k], self.exp[2 * k + 1]]) as i64 } else { 0 };
            *l = w;
            total += w as u64;
        }
        let rng = xorshift32(rng);
        let mut r = (rng as u64 % total) as i64;
        for (j, w) in logits.iter().take(self.v).enumerate() {
            if r < *w {
                return (j, rng);
            }
            r -= *w;
        }
        (am, rng)
    }
}
