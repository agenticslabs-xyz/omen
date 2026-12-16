<p align="center"><img src=".github/assets/omen-banner.webp" alt="Omen-1, the first CLM on Solana. A question is answered on chain as the particle sphere pulses with each transaction." width="100%"></p>

# Omen-1

Omen-1 is a living Consensus Language Model (CLM) that sings, draws and holds conversations on Solana. Its weights are stored in Solana accounts and a Solana program runs them, so every word, picture and melody is computed by validators and settled like any other transaction.

Try it at [omen.agenticslabs.xyz](https://omen.agenticslabs.xyz). It runs on devnet, and visitors need no wallet because a relayer pays the fees.

## How it works

A question goes through three kinds of transaction, or four when Omen is asked to draw or sing.

1. **Ask.** The program reads the question and a router picks one of 83 topics. The router is a hashed character n-gram classifier with 4,096 buckets, and a question that matches no topic closely enough goes to a reserved topic for anything outside Solana.
2. **Step.** A one-layer GRU with 176 hidden units writes the answer, two characters per transaction at about 1.2 million compute units each. It starts from a learned state for the topic mixed with Omen's mind, which is the state its previous answer ended in. Some answers carry live values such as the slot, epoch or a recent bank hash, and the program reads those from the Clock, EpochSchedule and SlotHashes sysvars.
3. **Draw or sing.** Three of the topics are requests, to draw, to sing, or to do both. Only for those does the program carry on after the text, from the state the writer ended in. A fixed pattern network turns that state into a 32 by 32 picture, eight rows per transaction. A second GRU with 64 hidden units sings eight bars of melody from it, eight notes per transaction, after the state has picked a key and a mode. Every other question gets text only.
4. **Absorb.** The finished answer is folded into the mind and its evidence is written to the transaction log. The reply account is then closed and its rent goes back to whoever paid for it.

All arithmetic is in integers, so every validator reaches the same answer. The weights are 478,958 parameters stored as 8-bit integers in one 510,104 byte account, and they are frozen once uploaded. The picture network and the song GRU sit in a separate art account, which is frozen the same way and only accepted when it was uploaded by the same authority as the weights.

Replies that are never finished can be closed after 4,500 slots. The relayer does this on a schedule and the command line tool can do it by hand.

## Checking an answer

The absorb transaction logs everything needed to recompute the answer from scratch, including the mind state it started from, the live values it read, the question and the text. After a drawing or a song it also holds the picture and the notes, and the check draws and sings them again. The site downloads the weights and recomputes every answer in the browser, and `scripts/relayer-test.mjs` does the same from Node. A match means the published weights produced that answer.

## Devnet

| | Address |
|---|---|
| Program | `DHcJ1q7xg6DmmsYCdCAn4udhT8eyED77evpvnxySdEMP` |
| Weights | `8SHDUGboiD1jZ81xMeQouraoqng1Bnik4qVFdoJQQcbT` |
| Art | `9BHxkx7WK5PyYqEMppFDKQp7J7NXJp1tyBU8XXEpWXxR` |
| Mind | `DaVVQa61CmC8wqwgPE12aQ7JtjWJHnL95bCQ8QifSunS` |

The weights account holds `model/out/omen-v4.bin`, whose SHA-256 is `f9599dc97c1ce1d6b9d48eef32083f796cdc1a6a067a84d034f99d20b4572d79`. The art account holds `model/out/omen-art.bin`, whose SHA-256 is `63f2aa490862fdb4aa8bab4abc3d27b14d0b5f8af63210b323e2ab93f583207e`.

## Repository

| Path | Contents |
|---|---|
| `program/` | The Solana program in Rust, with the router in `router.rs` and the GRU in `gru.rs` |
| `web/` | JavaScript shared by the site, relayer and scripts, including transaction building, signing and a bit-exact copy of the model |
| `worker/` | The relayer, a Cloudflare Worker that pays fees and serves the site |
| `site/` | The site, built with React and Vite |
| `model/` | The corpus generator, training and quantization code, and the published weights in `model/out/` |
| `model/song/` | The picture network, the song GRU's data preparation and training, and the art account builder |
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
mkdir -p model/data/v4
TOPICS_OUT=model/data/v4/topics.json node model/corpus/omen.mjs model/corpus/facts.json > model/data/v4/omen.txt
node model/corpus/lint.mjs model/data/v4/omen.txt
node scripts/router-train.mjs model/data/v4/topics.json model/out/router-v4.json --margin 30

docker build -t omen-train -f docker/train.Dockerfile docker
docker run --rm -v "$PWD/model:/work" omen-train python train_topic.py --topics data/v4/topics.json --hidden 176 --steps 5000 --out out/w176-v4.pt
docker run --rm -v "$PWD/model:/work" omen-train python quant_topic.py --ckpt out/w176-v4.pt --router out/router-v4.json --topics data/v4/topics.json --out out/omen-v4.bin

node scripts/v3-check.mjs model/out/omen-v4.bin
node scripts/score-v3.mjs model/out/omen-v4.bin 3 --topics model/data/v4/topics.json
```

Training on another machine gives a comparable model, not a byte-identical one. The published weights are the ones in `model/out/omen-v4.bin`, and the art account holds `model/out/omen-art.bin`.

The facts Omen states about itself, such as its parameter count and the size of its weights, come from `model/corpus/facts.json`. Both follow from the model's shape, so they are set before training.

To put a model on chain, upload the weights and create its mind.

```sh
node scripts/cli.mjs upload --rpc <url> --program <program id> --payer <payer.json> --model <weights keypair.json> --blob model/out/omen-v4.bin
node scripts/cli.mjs boot --rpc <url> --program <program id> --model <weights id> --payer <payer.json>
node scripts/cli.mjs ask --rpc <url> --program <program id> --model <weights id> --payer <payer.json> "what slot is it"
```

### Art

The song GRU learns melody from the CRÉ corpus, Breandán Breathnach's collection *Ceol Rince na hÉireann* in the ABC transcriptions by Bill Black, as cleaned and released by the [Polifonia project](https://github.com/polifonia-project/folk_ngram_analysis) under CC BY 4.0. Only duple-time tunes are used, cut into eight-bar phrases. The picture network is not trained. Its weights come from a fixed seed and are tuned only so that Omen's states give pictures with enough contrast.

Both heads read the states Omen ends in after a request to draw or sing, so they are built from the writer's weights.

```sh
node model/song/prep.mjs <cre_corpus folder> model/data/song/phrases.json
ART=1 node model/song/states.mjs model/out/omen-v4.bin 2400 model/data/song/states.json
node model/song/pic.mjs model/data/song/states.json model/data/song/pic.bin

docker run --rm -v "$PWD/model:/work" omen-train python song/train_song.py --steps 1400 --out data/song/song.pt
docker run --rm -v "$PWD/model:/work" omen-train python song/build_art.py --ckpt data/song/song.pt --pic data/song/pic.bin --out out/omen-art.bin

node model/song/check.mjs model/out/omen-art.bin model/data/song/states.json model/data/song/phrases.json
node model/song/vectors.mjs model/out/omen-art.bin model/data/song/states.json model/data/song/art-vectors.txt
docker run --rm -v "$PWD:/w" -w /w/program -e ART_BLOB=/w/model/out/omen-art.bin -e ART_VECTORS=/w/model/data/song/art-vectors.txt omen-solana cargo test --release
```

The art account is uploaded like the weights, by the same payer, into an account of its own. The program only accepts art uploaded by the authority that uploaded the weights.

```sh
node scripts/cli.mjs upload --rpc <url> --program <program id> --payer <payer.json> --model <art keypair.json> --blob model/out/omen-art.bin
node scripts/cli.mjs ask --rpc <url> --program <program id> --model <weights id> --art <art id> --payer <payer.json> "draw me something"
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
