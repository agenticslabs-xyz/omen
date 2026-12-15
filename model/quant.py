"""Quantize a trained CharGRU into the on-chain blob, check it, and write test vectors.

The integer maths here is the reference. web/gru.js and program/src/gru.rs must match it bit for bit.

usage: python quant.py --ckpt out/gru256.pt --data data/input.txt --out out/model.bin
"""
import argparse, hashlib, json, math, struct
import numpy as np
import torch

LUT_N = 512          # sigmoid and tanh tables, input Q8 clamped to [-2048, 2047], step 8
EXP_N = 256          # exp(-x) table, x in steps of 1/16
TAU_DEFAULT = 205    # 0.8 in Q8


def lut_index(a):
    return (np.clip(a, -2048, 2047) + 2048) >> 3


def build_luts():
    xs = ((np.arange(LUT_N) << 3) - 2048 + 4) / 256.0
    sig = np.round(128 / (1 + np.exp(-xs))).astype(np.int64)
    tanh = np.round(127 * np.tanh(xs)).astype(np.int64)
    ex = np.round(65535 * np.exp(-np.arange(EXP_N) / 16.0)).astype(np.int64)
    return sig, tanh, ex


def quant_rows(w):
    """Per-row symmetric int8. Returns q (int), scale per row."""
    s = np.abs(w).max(axis=1) / 127.0
    s[s == 0] = 1.0
    q = np.clip(np.round(w / s[:, None]), -127, 127).astype(np.int64)
    return q, s


def q8(x, lo=-32768, hi=32767):
    return np.clip(np.round(np.asarray(x) * 256), lo, hi).astype(np.int64)


class QModel:
    def __init__(self, ckpt):
        sd, self.chars = ckpt["state"], ckpt["chars"]
        H, V = ckpt["hidden"], len(self.chars)
        self.H, self.V = H, V
        Wih = sd["gru.weight_ih_l0"].numpy().astype(np.float64)
        Whh = sd["gru.weight_hh_l0"].numpy().astype(np.float64)
        bih = sd["gru.bias_ih_l0"].numpy().astype(np.float64)
        bhh = sd["gru.bias_hh_l0"].numpy().astype(np.float64)
        Wo = sd["head.weight"].numpy().astype(np.float64)
        bo = sd["head.bias"].numpy().astype(np.float64)

        Uq, us = quant_rows(Whh)
        self.U = Uq
        self.Uoff = -128 * Uq.sum(1) - 16384 * H
        self.Umult = np.round(us / 127 * 256 * 65536).astype(np.int64)

        X = np.zeros((V, 3, H))
        for g in range(3):
            rows = slice(g * H, (g + 1) * H)
            X[:, g, :] = Wih[rows].T + bih[rows]
            if g < 2:
                X[:, g, :] += bhh[rows]
        self.X = q8(X)
        self.bhn = q8(bhh[2 * H:])

        Woq, os_ = quant_rows(Wo)
        self.Wo = Woq
        self.Wooff = -128 * Woq.sum(1) - 16384 * H
        self.Womult = np.round(os_ / 127 * 256 * 65536).astype(np.int64)
        self.bo = q8(bo)
        self.SIG, self.TANH, self.EXP = build_luts()
        assert self.Umult.max() * 255 * 255 * H < 2 ** 53 and self.Womult.max() * 255 * 255 * H < 2 ** 53

    # ---- integer forward, batched over rows of h ----
    def step(self, c, h):
        H = self.H
        hu, sh = h + 128, h.sum(1, keepdims=True)
        acc = hu @ (self.U + 128).T + self.Uoff - 128 * sh
        pre = (acc * self.Umult) >> 16
        Xc = self.X[c]
        rq = self.SIG[lut_index(Xc[:, 0] + pre[:, :H])]
        zq = self.SIG[lut_index(Xc[:, 1] + pre[:, H:2 * H])]
        nh = pre[:, 2 * H:] + self.bhn
        nq = self.TANH[lut_index(Xc[:, 2] + ((rq * nh) >> 7))]
        return ((128 - zq) * nq + zq * h + 64) >> 7

    def logits(self, h):
        hu, sh = h + 128, h.sum(1, keepdims=True)
        acc = hu @ (self.Wo + 128).T + self.Wooff - 128 * sh
        return ((acc * self.Womult) >> 16) + self.bo

    def sample(self, lf, tau, rng):
        """lf: 1-D logits Q8. Returns (index, rng)."""
        lf = [int(v) for v in lf]
        m = max(lf)
        if tau == 0:
            return lf.index(m), rng
        w = []
        for v in lf:
            dt = ((m - v) * 256) // tau
            k = dt >> 4
            w.append(int(self.EXP[k]) if k < EXP_N else 0)
        rng = xorshift32(rng)
        r = rng % sum(w)
        for j, wj in enumerate(w):
            if r < wj:
                return j, rng
            r -= wj
        raise AssertionError

    def generate(self, prompt_ids, n, seed, tau):
        h = np.zeros((1, self.H), dtype=np.int64)
        for c in prompt_ids:
            h = self.step(np.array([c]), h)
        rng, out = seed, []
        for _ in range(n):
            c, rng = self.sample(self.logits(h)[0], tau, rng)
            out.append(c)
            h = self.step(np.array([c]), h)
        return out, rng, h[0]

    # ---- blob ----
    def blob(self, tau=TAU_DEFAULT):
        parts = []

        def put(arr, fmt):
            b = np.asarray(arr).astype(fmt).tobytes()
            parts.append(b + b"\0" * (-len(b) % 8))

        parts.append(struct.pack("<4sHHHHI", b"GRU1", self.H, self.V, tau, 0, 0))
        vb = "".join(self.chars).encode("latin-1")
        assert len(vb) == self.V
        parts.append(vb + b"\0" * (-len(vb) % 8))
        put(self.U + 128, "<u1")
        put(self.Uoff, "<i4")
        put(self.Umult, "<i4")
        put(self.X, "<i2")
        put(self.bhn, "<i2")
        put(self.Wo + 128, "<u1")
        put(self.Wooff, "<i4")
        put(self.Womult, "<i4")
        put(self.bo, "<i2")
        put(self.SIG, "<u1")
        put(self.TANH, "<i1")
        put(self.EXP, "<u2")
        return b"".join(parts)


def xorshift32(x):
    x ^= (x << 13) & 0xFFFFFFFF
    x ^= x >> 17
    x ^= (x << 5) & 0xFFFFFFFF
    return x


def float_val_loss(ckpt, ids, streams=64, length=4000):
    from train import CharGRU
    m = CharGRU(len(ckpt["chars"]), ckpt["hidden"])
    m.load_state_dict(ckpt["state"])
    m.eval()
    x = torch.tensor(ids[:streams * (length + 1)]).view(streams, length + 1)
    with torch.no_grad():
        lg, _ = m(x[:, :-1])
    return torch.nn.functional.cross_entropy(lg.reshape(-1, lg.size(-1)), x[:, 1:].reshape(-1)).item()


def int_val_loss(q, ids, streams=64, length=4000):
    x = np.array(ids[:streams * (length + 1)]).reshape(streams, length + 1)
    h = np.zeros((streams, q.H), dtype=np.int64)
    tot = 0.0
    for t in range(length):
        h = q.step(x[:, t], h)
        lf = q.logits(h) / 256.0
        lf -= lf.max(1, keepdims=True)
        logp = lf - np.log(np.exp(lf).sum(1, keepdims=True))
        tot += -logp[np.arange(streams), x[:, t + 1]].sum()
    return tot / (streams * length)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--ckpt", required=True)
    ap.add_argument("--data", default="data/input.txt")
    ap.add_argument("--out", required=True)
    ap.add_argument("--length", type=int, default=2000)
    ap.add_argument("--tau", type=int, default=TAU_DEFAULT, help="sampling temperature stored in the blob, Q8 (256 = 1.0)")
    a = ap.parse_args()
    ckpt = torch.load(a.ckpt, weights_only=False)
    q = QModel(ckpt)
    stoi = {c: i for i, c in enumerate(q.chars)}
    text = open(a.data, encoding="utf-8").read()
    val = [stoi[c] for c in text[int(0.9 * len(text)):]]

    a.length = min(a.length, len(val) // 64 - 1)
    print(f"H={q.H} V={q.V}")
    print(f"val loss float {float_val_loss(ckpt, val, length=a.length):.4f}  int {int_val_loss(q, val, length=a.length):.4f}")

    blob = q.blob(a.tau)
    open(a.out, "wb").write(blob)
    print(f"blob {len(blob)} bytes sha256 {hashlib.sha256(blob).hexdigest()}")

    vectors = []
    for prompt, seed, tau, n in [("> WHO ARE YOU\n", 1, 205, 160), ("> WHO MADE YOU\n", 12345, 205, 120), ("> WHAT IS A SLOT\n", 7, 0, 100), ("> GM\n", 99, 160, 80)]:
        out, rng, h = q.generate([stoi[c] for c in prompt], n, seed, tau)
        text_out = "".join(q.chars[i] for i in out)
        vectors.append({"prompt": prompt, "seed": seed, "tau": tau, "n": n, "out": text_out, "rng": rng,
                        "h": [int(v) for v in h]})
        print(f"--- prompt={prompt!r} seed={seed} tau={tau}\n{prompt}{text_out}\n")
    json.dump({"sha256": hashlib.sha256(blob).hexdigest(), "vectors": vectors},
              open(a.out.replace(".bin", ".vectors.json"), "w"), indent=1)


if __name__ == "__main__":
    main()
