"""Build the weights blob: the quantized writer GRU followed by the router section, then check the writer in integers.

The router weights come from scripts/router-train.mjs. The topic start states come from the writer checkpoint.
Layout of the router section is in program/src/router.rs.

usage: python model/quant_topic.py --ckpt build/<name>/writer.pt --router build/<name>/router.json --topics build/<name>/topics.json --out build/<name>/weights.bin
"""
import argparse, base64, hashlib, json, struct
import numpy as np
import torch
from quant import QModel, xorshift32

LABEL = 32


def pad8(b):
    return b + b"\0" * (-len(b) % 8)


def router_section(router, emb):
    T, B = router["topics"], router["buckets"]
    w = base64.b64decode(router["W"])
    assert len(w) == B * T
    e = np.clip(np.round(127 * np.tanh(emb)), -127, 127).astype(np.int8)
    labels = b"".join(l.encode("ascii")[:LABEL].ljust(LABEL, b"\0") for l in router["labels"])
    parts = [
        struct.pack("<4sHHHHi", b"RTR1", B, T, router["unknown"], 0, router["margin"]),
        pad8(w),
        pad8(np.asarray(router["b"], dtype="<i4").tobytes()),
        pad8(e.tobytes()),
        pad8(labels),
    ]
    return b"".join(parts), e.astype(np.int64)


def write(q, e, topic, mind, seed, tau, nl, max_raw=220):
    """Integer writer from a topic, the way the program runs it. Returns (raw ids, final h)."""
    h = np.clip(e[topic] + (mind >> 2), -127, 127).reshape(1, -1)
    rng, out = seed, []
    while len(out) < max_raw:
        lf = q.logits(h)[0].copy()
        if not out:
            lf[nl] = -(1 << 40)
        c, rng = q.sample(lf, tau, rng)
        h = q.step(np.array([c]), h)
        if c == nl:
            break
        out.append(c)
    return out, h[0]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--ckpt", required=True)
    ap.add_argument("--router", required=True)
    ap.add_argument("--topics", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--tau", type=int, default=128)
    ap.add_argument("--replies", type=int, default=400)
    a = ap.parse_args()
    ckpt = torch.load(a.ckpt, weights_only=False)
    router = json.load(open(a.router))
    topics = json.load(open(a.topics, encoding="utf-8"))
    assert router["topics"] == len(topics) == ckpt["topics"]
    q = QModel(ckpt)
    emb = ckpt["state"]["emb"].numpy().astype(np.float64)
    sec, e = router_section(router, emb)
    blob = q.blob(a.tau) + sec
    open(a.out, "wb").write(blob)
    sha = hashlib.sha256(blob).hexdigest()
    print(f"H={q.H} V={q.V} topics={len(topics)} blob {len(blob)} bytes sha256 {sha}")

    # Chained like real use: each reply's final state is the next reply's mind.
    stoi = {c: i for i, c in enumerate(q.chars)}
    nl = stoi["\n"]
    rs = np.random.RandomState(7)
    mind = np.zeros(q.H, dtype=np.int64)
    exact, per_topic = 0, {}
    for i in range(a.replies):
        t = int(rs.randint(len(topics)))
        out, mind = write(q, e, t, mind, int(rs.randint(1, 2 ** 31)), a.tau, nl)
        text = "".join(q.chars[c] for c in out)
        ok = text in topics[t]["answers"]
        exact += ok
        per_topic.setdefault(t, []).append(ok)
        if not ok and i < 400:
            print(f"  miss [{topics[t]['label']}] {text}")
    print(f"exact answers {exact}/{a.replies} ({100 * exact / a.replies:.1f}%)")

    vectors = []
    for t, seed in [(0, 1), (1, 12345), (len(topics) - 1, 7), (5, 99)]:
        out, h = write(q, e, t, np.zeros(q.H, dtype=np.int64), seed, a.tau, nl)
        vectors.append({"topic": t, "seed": seed, "tau": a.tau, "out": "".join(q.chars[c] for c in out), "h": [int(v) for v in h]})
    json.dump({"sha256": sha, "vectors": vectors}, open(a.out.replace(".bin", ".vectors.json"), "w"), indent=1)


if __name__ == "__main__":
    main()
