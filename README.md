<p align="center"><img src=".github/assets/omen-banner.webp" alt="Omen-1, the first CLM on Solana. A question is answered on chain as the particle sphere pulses with each transaction." width="100%"></p>

# Omen-1

Omen-1 is a Consensus Language Model (CLM). Its weights are stored in a Solana account and a Solana program runs them, so every answer is computed by validators and settled like any other transaction.

Try it at [omen.agenticslabs.xyz](https://omen.agenticslabs.xyz). It runs on devnet, and visitors need no wallet because a relayer pays the fees.

## How it works

A question goes through three kinds of transaction.

1. **Ask.** The program reads the question and a router picks one of 80 topics. The router is a hashed character n-gram classifier with 4,096 buckets, and a question that matches no topic closely enough goes to a reserved topic for anything outside Solana.
2. **Step.** A one-layer GRU with 176 hidden units writes the answer, two characters per transaction at about 1.2 million compute units each. It starts from a learned state for the topic mixed with Omen's mind, which is the state its previous answer ended in. Some answers carry live values such as the slot, epoch or a recent bank hash, and the program reads those from the Clock, EpochSchedule and SlotHashes sysvars.
3. **Absorb.** The finished answer is folded into the mind and its evidence is written to the transaction log. The reply account is then closed and its rent goes back to whoever paid for it.

All arithmetic is in integers, so every validator reaches the same answer. The weights are 466,139 parameters stored as 8-bit integers in one 497,176 byte account, and they are frozen once uploaded.

Replies that are never finished can be closed after 4,500 slots. The relayer does this on a schedule and the command line tool can do it by hand.

## Checking an answer

The absorb transaction logs everything needed to recompute the answer from scratch, including the mind state it started from, the live values it read, the question and the text. The site downloads the weights and recomputes every answer in the browser, and `scripts/relayer-test.mjs` does the same from Node. A match means the published weights produced that answer.

## Devnet

| | Address |
|---|---|
| Program | `DHcJ1q7xg6DmmsYCdCAn4udhT8eyED77evpvnxySdEMP` |
| Weights | `J6evzFayEsVjujeYV8eS1waPQghsVAz8LztCT2y8nhco` |
| Mind | `HsP7pRxCBrhiCcpc96fy8crnhD2RaKmpyfrj9ZXzBmVT` |

The weights account holds `model/out/omen-v3.bin`, whose SHA-256 is `81760db64282ed66672b8dcc7cf53477d3c2210ff5e01701ef1f9a43089e831e`.

## Repository

| Path | Contents |
|---|---|
| `program/` | The Solana program in Rust, with the router in `router.rs` and the GRU in `gru.rs` |
| `web/` | JavaScript shared by the site, relayer and scripts, including transaction building, signing and a bit-exact copy of the model |
| `worker/` | The relayer, a Cloudflare Worker that pays fees and serves the site |
| `site/` | The site, built with React and Vite |
| `model/` | The corpus generator, training and quantization code, and the published weights in `model/out/` |
| `scripts/` | Command line tool, router training, scoring and the held-out question sets |
| `docker/` | Images for building the program and for training |

## Building

### Program

```sh
docker build -t omen-solana -f docker/solana.Dockerfile docker
docker run --rm -v "$PWD/program:/work" -w /work omen-solana cargo build-sbf
solana program deploy --url devnet --keypair <payer.json> program/target/deploy/solana_model.so
```

### Model

The corpus generator writes the training text, the topic list and the router's question set. The held-out questions in `scripts/heldout*.txt` are never used for training, and the generator removes them if they appear.

```sh
mkdir -p model/data/v3
TOPICS_OUT=model/data/v3/topics.json node model/corpus/omen.mjs model/corpus/facts.json > model/data/v3/omen.txt
node model/corpus/lint.mjs model/data/v3/omen.txt
node scripts/router-train.mjs model/data/v3/topics.json model/out/router.json

docker build -t omen-train -f docker/train.Dockerfile docker
docker run --rm -v "$PWD/model:/work" omen-train python train_topic.py --hidden 176 --steps 5000 --out out/w176.pt
docker run --rm -v "$PWD/model:/work" omen-train python quant_topic.py --ckpt out/w176.pt --router out/router.json --topics data/v3/topics.json --out out/omen-v3.bin

node scripts/v3-check.mjs model/out/omen-v3.bin
node scripts/score-v3.mjs model/out/omen-v3.bin
```

Training on another machine gives a comparable model, not a byte-identical one. The published weights are the ones in `model/out/omen-v3.bin`.

To put a model on chain, upload the weights and create its mind.

```sh
node scripts/cli.mjs upload --rpc <url> --program <program id> --payer <payer.json> --blob model/out/omen-v3.bin
node scripts/cli.mjs boot --rpc <url> --program <program id> --model <weights id> --payer <payer.json>
node scripts/cli.mjs ask --rpc <url> --program <program id> --model <weights id> --payer <payer.json> "what slot is it"
```

### Relayer and site

```sh
cd site && npm install && npm run build && cd ..
cd worker && npm install
npx wrangler dev --env devnet
```

The relayer needs two secrets, `RELAYER_KEY` (the fee payer's keypair as a JSON array) and `RPC_URL`. Locally they go in `worker/.dev.vars.devnet`, and for a deployed Worker in `wrangler secret put`. The public devnet endpoint refuses requests from Workers, so `RPC_URL` must point at another provider. The browser keeps using the public endpoint set in `PUBLIC_RPC`, so a provider key never reaches the page.

For a local validator, run `npx wrangler dev` without `--env` and start the site with `npm run dev`.

## Licence

Apache License 2.0. See [LICENSE](LICENSE).

Omen has no token. Any token using its name is unrelated.
