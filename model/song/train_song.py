"""Train the song head: a small note GRU that starts from the model's state.

Each phrase starts from tanh(E[mode]) plus a fixed mix of the state the model's mind is in after an answer, clamped.
On chain the mode is picked from that same state by a fixed projection, so the state decides both the mode and
the start. The mix projection is fixed and seeded here, and training uses real states, so the head learns to
sing from the starts it will meet on chain.

usage: python train_song.py --phrases data/song/phrases.json --states data/song/states.json --out out/song.pt
"""
import argparse, json, math, time
import numpy as np
import torch, torch.nn as nn

MIX = 0.35
# How often each mode should come up across real states: major, mixolydian, dorian, minor.
MODE_SHARE = [0.4, 0.2, 0.25, 0.15]


class SongGRU(nn.Module):
    def __init__(self, vocab, hidden, classes):
        super().__init__()
        self.gru = nn.GRU(vocab, hidden, batch_first=True)
        self.head = nn.Linear(hidden, vocab)
        self.emb = nn.Parameter(torch.randn(classes, hidden) * 0.5)

    def start(self, cls, m):
        return torch.clamp(torch.tanh(self.emb[cls]) + MIX * m, -1.0, 1.0)


def projections(H, hs, classes, seed):
    """Fixed int8 projections from the model's state: one picks the mode, one mixes the state into the start."""
    r = np.random.default_rng(seed)
    pc = np.clip(np.round(r.normal(0, 60, (classes, H))), -127, 127).astype(np.int64)
    pm = np.clip(np.round(r.normal(0, 60, (hs, H))), -127, 127).astype(np.int64)
    return pc, pm


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--phrases", default="data/song/phrases.json")
    ap.add_argument("--states", default="data/song/states.json")
    ap.add_argument("--hidden", type=int, default=64)
    ap.add_argument("--steps", type=int, default=5000)
    ap.add_argument("--batch", type=int, default=128)
    ap.add_argument("--lr", type=float, default=3e-3)
    ap.add_argument("--seed", type=int, default=1)
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    torch.manual_seed(a.seed)

    data = json.load(open(a.phrases))
    chars = list(data["notes"]) + [data["hold"]]
    stoi = {c: i for i, c in enumerate(chars)}
    V, C, hs = len(chars), len(data["modes"]), a.hidden
    kinds = len(data["kinds"])
    phrases = data["phrases"]
    states = np.array([s["h"] for s in json.load(open(a.states))], dtype=np.int64)
    H = states.shape[1]

    pc, pm = projections(H, hs, C, 2026)
    raw = states @ pm.T
    shift_m = max(0, int(round(math.log2(raw.std() / 60))))
    m_int = np.clip(raw >> shift_m, -127, 127)
    shift_c = 8
    score = (states @ pc.T) >> shift_c
    # the model's states share a common direction, so a plain argmax nearly always picks one mode. A fixed offset per
    # mode, tuned on real states, spreads the picks.
    # The states come in clusters, one per answer line, so the step shrinks as it goes and the best offsets are kept.
    bias = np.zeros(C, dtype=np.int64)
    target = np.array(MODE_SHARE)
    best, best_err = bias.copy(), 9.0
    for it in range(3000):
        picked = np.bincount((score + bias).argmax(1), minlength=C) / len(score)
        err = np.abs(target - picked).sum()
        if err < best_err:
            best, best_err = bias.copy(), err
        step = 400 * (1 - it / 3000) + 1
        bias += np.round((target - picked) * step).astype(np.int64)
    bias = best
    picked = np.bincount((score + bias).argmax(1), minlength=C)
    print(f"V={V} classes={C} H={H} song H={hs} mix shift {shift_m} spread {m_int.std():.0f}; modes picked from states {picked.tolist()}", flush=True)

    # Hold out a tenth of the tunes to watch for overfitting.
    tunes = sorted({p["tune"] for p in phrases})
    rng = np.random.default_rng(a.seed)
    held = set(rng.choice(tunes, len(tunes) // 10, replace=False).tolist())
    def enc(ps):
        x = torch.tensor([[stoi[c] for c in p["s"]] for p in ps])
        cl = torch.tensor([p["cls"] // kinds for p in ps])
        return x, cl
    xt, ct = enc([p for p in phrases if p["tune"] not in held])
    xv, cv = enc([p for p in phrases if p["tune"] in held])
    print(f"train {len(xt)} phrases, held out {len(xv)}", flush=True)
    mstates = torch.tensor(m_int / 127.0, dtype=torch.float32)

    model = SongGRU(V, hs, C)
    opt = torch.optim.AdamW(model.parameters(), lr=a.lr, weight_decay=1e-4)
    sched = torch.optim.lr_scheduler.LambdaLR(opt, lambda s: min(1.0, (s + 1) / 200) * 0.5 * (1 + math.cos(math.pi * min(s, a.steps) / a.steps)))
    gen = torch.Generator().manual_seed(a.seed)

    def loss_of(x, cl, m):
        h0 = model.start(cl, m)
        y, _ = model.gru(nn.functional.one_hot(x, V).float(), h0.unsqueeze(0))
        lg = model.head(torch.cat([h0.unsqueeze(1), y[:, :-1]], 1))
        return nn.functional.cross_entropy(lg.reshape(-1, V), x.reshape(-1))

    t0 = time.time()
    for step in range(a.steps + 1):
        i = torch.randint(len(xt), (a.batch,), generator=gen)
        m = mstates[torch.randint(len(mstates), (a.batch,), generator=gen)]
        loss = loss_of(xt[i], ct[i], m)
        opt.zero_grad()
        loss.backward()
        nn.utils.clip_grad_norm_(model.parameters(), 1.0)
        opt.step()
        sched.step()
        if step % 500 == 0:
            with torch.no_grad():
                mv = mstates[torch.randint(len(mstates), (len(xv),), generator=gen)]
                vl = loss_of(xv, cv, mv).item()
            print(f"step {step} loss {loss.item():.4f} held out {vl:.4f} {time.time() - t0:.0f}s", flush=True)

    torch.save({"state": model.state_dict(), "chars": chars, "hidden": hs, "classes": C, "mix": MIX,
                "pc": pc, "pc_bias": bias, "pm": pm, "shift_c": shift_c, "shift_m": shift_m, "modes": data["modes"], "omen_h": H}, a.out)
    print("saved", a.out, flush=True)


if __name__ == "__main__":
    main()
