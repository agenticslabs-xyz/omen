"""Train the writer: a one-layer character GRU that starts each answer from a learned state for its topic.

The router picks the topic on chain. The writer's first state is tanh(E[topic]) plus a quarter of the model's mind,
the state the previous reply ended in, so the mind still colours every answer. Training carries each batch row's
final state into its next answer the same way.

usage: python model/train_topic.py --topics build/<name>/topics.json --hidden 176 --steps 9000 --out build/<name>/writer.pt
"""
import argparse, json, math, time
import torch, torch.nn as nn

MIX = 0.25


class TopicGRU(nn.Module):
    def __init__(self, vocab, hidden, topics):
        super().__init__()
        self.vocab, self.hidden = vocab, hidden
        self.gru = nn.GRU(vocab, hidden, batch_first=True)
        self.head = nn.Linear(hidden, vocab)
        self.emb = nn.Parameter(torch.randn(topics, hidden) * 0.5)

    def start(self, t, mind):
        return torch.clamp(torch.tanh(self.emb[t]) + MIX * mind, -1.0, 1.0)


# Digits and the comma are always in the vocabulary, so a number quoted in an answer, such as the parameter count,
# never changes the vocabulary it is counted from. model/corpus/corpus.mjs counts it the same way.
ALWAYS = set("0123456789,\n")


def encode(topics):
    chars = sorted(set("".join(a for t in topics for a in t["answers"])) | ALWAYS)
    stoi = {c: i for i, c in enumerate(chars)}
    seqs = [[[stoi[c] for c in a + "\n"] for a in t["answers"]] for t in topics]
    return chars, seqs


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--topics", default="data/v3/topics.json")
    ap.add_argument("--hidden", type=int, default=128)
    ap.add_argument("--steps", type=int, default=6000)
    ap.add_argument("--batch", type=int, default=128)
    ap.add_argument("--lr", type=float, default=3e-3)
    ap.add_argument("--reset", type=float, default=0.05)
    ap.add_argument("--seed", type=int, default=1)
    ap.add_argument("--threads", type=int, default=0)
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    torch.manual_seed(a.seed)
    if a.threads:
        torch.set_num_threads(a.threads)

    topics = json.load(open(a.topics, encoding="utf-8"))
    chars, seqs = encode(topics)
    V, T = len(chars), len(topics)
    print(f"chars={V} topics={T} answers={sum(len(s) for s in seqs)}", flush=True)

    model = TopicGRU(V, a.hidden, T)
    opt = torch.optim.AdamW(model.parameters(), lr=a.lr, weight_decay=0.0)
    sched = torch.optim.lr_scheduler.LambdaLR(
        opt, lambda s: min(1.0, (s + 1) / 200) * 0.5 * (1 + math.cos(math.pi * min(s, a.steps) / a.steps)))
    gen = torch.Generator().manual_seed(a.seed)
    mind = torch.zeros(a.batch, a.hidden)

    def batch():
        ts = torch.randint(T, (a.batch,), generator=gen)
        rows = []
        for t in ts.tolist():
            s = seqs[t]
            rows.append(s[int(torch.randint(len(s), (1,), generator=gen))])
        L = max(len(r) for r in rows)
        x = torch.zeros(a.batch, L, dtype=torch.long)
        for b, r in enumerate(rows):
            x[b, :len(r)] = torch.tensor(r)
        return ts, x, torch.tensor([len(r) for r in rows])

    def forward(ts, x, lens, m):
        h0 = model.start(ts, m)
        # Padding comes after each answer, so it never changes the outputs that count. The final state of a row is
        # its output at the last real position (a one-layer GRU's output is its state).
        y, _ = model.gru(nn.functional.one_hot(x, V).float(), h0.unsqueeze(0))
        hn = y[torch.arange(x.size(0)), lens - 1].unsqueeze(0)
        # The first letter comes from the start state itself, then each output predicts the next letter.
        # The output after the final newline is never used.
        lg = model.head(torch.cat([h0.unsqueeze(1), y[:, :-1]], 1))
        mask = torch.arange(x.size(1)).unsqueeze(0) < lens.unsqueeze(1)
        loss = nn.functional.cross_entropy(lg[mask], x[mask])
        return loss, hn[0]

    t0 = time.time()
    for step in range(a.steps + 1):
        reset = torch.rand(a.batch, generator=gen) < a.reset
        mind[reset] = 0
        ts, x, lens = batch()
        loss, hn = forward(ts, x, lens, mind)
        mind = hn.detach()
        opt.zero_grad()
        loss.backward()
        nn.utils.clip_grad_norm_(model.parameters(), 1.0)
        opt.step()
        sched.step()
        if step % 250 == 0:
            print(f"step {step} loss {loss.item():.4f} {time.time() - t0:.0f}s", flush=True)

    torch.save({"state": model.state_dict(), "chars": chars, "hidden": a.hidden, "topics": T, "mix": MIX}, a.out)
    print("saved", a.out, flush=True)


if __name__ == "__main__":
    main()
