<p align="center"><img src=".github/assets/omen-banner.webp" alt="Omen-1, the first CLM on Solana. A question is answered on chain as the particle sphere pulses with each transaction." width="100%"></p>

# Omen

Omen is an open source engine for running a language model inside a Solana program. The weights are stored in Solana accounts and the program runs them, so every word, picture and melody the model makes is computed by validators and settled like any other transaction. Anyone can check an answer by recomputing it from the transaction logs.

The repository has everything needed to write a character, train it, put it on chain and give it a site.

- A Solana program in Rust that routes each question to a topic, writes the answer, draws, sings, keeps a journal and mints its art as NFTs, all in integer maths so every validator agrees
- Training and quantization code, and a bit-exact JavaScript copy of the model for checking answers
- A relayer on Cloudflare Workers that pays the fees, so visitors need no wallet
- A site where people ask questions, watch the answer being written and recompute it in their browser

Omen-1, the first Consensus Language Model (CLM), is the model this engine was built for. He sings, draws, keeps a journal and holds conversations, and you can try him at [omen.agenticslabs.xyz](https://omen.agenticslabs.xyz). He runs on devnet.

To train and deploy a model of your own, follow [Make your own model](docs/make-your-own.md).

## How it works

A question goes through three kinds of transaction, or four when the model is asked to draw or sing. Omen-1 is the example throughout.

1. **Ask.** The program reads the question and a router picks one of 124 topics. Most of them are everyday conversation and questions about Omen himself. The rest cover Solana, live chain values and how Omen works, so a technical answer comes when the question asks for one. The router is a hashed character n-gram classifier with 4,096 buckets. A question that matches no topic closely enough goes to a reserved topic with short, open replies. When the question names an account address and the transaction carries that account, the program reads its balance, owner, size and kind, and the router picks among three topics about reading an account.
2. **Draw or sing.** Three of the topics are requests, to draw, to sing, or to do both. For those the program makes the art first, from Omen's mind with a little noise from the slot and the reply number. A fixed pattern network turns that state into a 32 by 32 picture, eight rows per transaction. A second GRU with 64 hidden units sings eight bars of melody from it, eight notes per transaction, after the state has picked a key and a mode. When a picture or song is finished the program names it from how it looks or sounds, with words stored in the art account. Every other question gets text only.
3. **Step.** A one-layer GRU with 176 hidden units writes the answer, two characters per transaction at about 1.2 million compute units each. It starts from a learned state for the topic mixed with Omen's mind, which is the state his previous answer ended in. Some answers carry live values such as the slot, epoch, a recent bank hash, an account's balance or the names of the art, and the program reads those from the Clock, EpochSchedule and SlotHashes sysvars, the account read at ask, the journal and the reply itself.
4. **Absorb.** The finished answer is folded into the mind and its evidence is written to the transaction log. The reply account is then closed and its rent goes back to whoever paid for it.

All arithmetic is in integers, so every validator reaches the same answer. Omen-1's weights are 655,561 parameters stored as 8-bit integers in one 689,216 byte account, and they are frozen once uploaded. The picture network and the song GRU sit in a separate art account, which is frozen the same way and only accepted when it was uploaded by the same authority as the weights.

Replies that are never finished can be closed after 4,500 slots. The relayer does this on a schedule and the command line tool can do it by hand.

## Journal

Omen keeps a journal account next to his mind. The relayer opens an entry every four hours, and the program refuses one any sooner.

An entry's mood comes from Omen's own life since the entry before. The program counts the questions people asked, the requests for art and the pieces minted from his collection, and it keeps a count of entries in a row that passed with no questions at all. A mint makes the next entry happy or inspired. A fixed rule in `program/src/journal.rs` turns those counts into one of nine moods (brand new, inspired, busy, happy, curious, calm, quiet, thoughtful or lonely). Where the rule allows two moods, one bit of the entry's seed picks between them. The entry then draws a picture, names it and writes from its mood's topic like any reply.

Each entry also records its state drift. That is the mean change across the mind's 176 hidden values since the last entry, as a share of their full range. Absorb keeps the last 12 entries in the journal account. Questions such as "how are you" carry the latest mood, and the site shows the journal with each picture drawn again in the browser.

## Collection

A picture or a song Omen makes for someone can be minted into his collection as an NFT. When the site asks for art, it makes a fresh claim key in the browser and sends only the public half with the question. If the reply holds art, absorb records it in the gallery, a program account that keeps each piece's reply, its claim key and whether it has been minted.

The mint instruction checks the claim key's signature and creates an asset in the OMEN-1 collection, owned by the wallet the person connected. The wallet never signs. On devnet the relayer pays the fees and rent. The program names each piece after its art and its number in the collection, such as "THE VELVET #1". The relayer serves the metadata, a picture and the song's audio for every minted piece, all rebuilt from the evidence the reply logged.

Assets and the collection are made by the Core NFT program, `CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d`. The gallery is the collection's update authority, so only Omen's program can add to it. Omen reads his collection when he answers, so questions about his NFTs carry its size and his newest piece.

## Checking an answer

The absorb transaction logs everything needed to recompute the answer from scratch, including the mind state it started from, the live values it read, the account it read, the journal readings, the question and the text. After a drawing or a song it also holds the picture, the notes and their names, and the check draws, sings and names them again. The site downloads the weights and recomputes every answer in the browser, and `scripts/relayer-test.mjs` does the same from Node. A match means the published weights produced that answer.

## Make your own

A model's character is its corpus, the topics it knows with the ways people ask about them and the answers it gives. Write one, train the router and the writer, and run them on the program Omen-1 uses. The program has no fixed id, so a fork deploys its own copy.

1. Write the topics and answers in a copy of `model/corpus/omen.mjs`.
2. Train the router and the writer, then the picture and song heads.
3. Deploy the program and upload the weights and art.
4. Create the gallery, the mind and the journal.
5. Point the relayer and the site at your accounts and deploy them.

[Make your own model](docs/make-your-own.md) covers each step, the labels the program acts on, the live values an answer can carry and what it costs on devnet.

## Omen-1 on devnet

| | Address |
|---|---|
| Program | `DHcJ1q7xg6DmmsYCdCAn4udhT8eyED77evpvnxySdEMP` |
| Weights | `EPQVQbPSBLA7vpwWsHM9rpDDywHaeV2ePNALBMjKjpgF` |
| Art | `C83erGbKfJMNrB3kFodLZkUfiQTZcU2YYZZNZBs42t5z` |
| Mind | `2vhLxBipEXCUh9bXXf2jnxSmyx5M9guin73xybPXUpG7` |
| Journal | `FR7yxncbbLNN2iwAHiqepiNP9yFB6X4tdg5yGHUY3htD` |
| Gallery | `2y1CvYt9nYSN5AK5iL8T9LVYajx54U3jqgne4QSWaFjZ` |
| Collection | `4uLWJn71ScRn7dRW815bfK9snwZ6QW5oP9J9kd4wHmsX` |

The weights account holds `model/out/omen-v7.bin`, whose SHA-256 is `eb2fb7d76042f5e34180a9cbf0bf6285435cfa48ca8cf49ba33e122ccbddb2b4`. The art account holds `model/out/omen-art.bin`, whose SHA-256 is `d8c56f1fe23409f03709c141476befb158934fc703b4cbe85cdc85a48b4e599f`.

## Repository

| Path | Contents |
|---|---|
| `program/` | The Solana program in Rust, with the router in `router.rs` and the GRU in `gru.rs` |
| `web/` | JavaScript shared by the site, relayer and scripts, including transaction building, signing and a bit-exact copy of the model |
| `worker/` | The relayer, a Cloudflare Worker that pays fees and serves the site |
| `site/` | The site, built with React and Vite |
| `model/` | The corpus generator, training and quantization code, and the published weights in `model/out/` |
| `model/song/` | The picture network, the song GRU's data preparation and training, and the art account builder |
| `scripts/` | Command line tool, router training, model checks, scoring and the held-out question sets |
| `docs/` | The guide to making your own model |
| `docker/` | Images for building the program and for training |

## Rebuilding Omen-1

These are the steps that made Omen-1. [Make your own model](docs/make-your-own.md) explains them for a new character.

### Program

```sh
docker build -t omen-solana -f docker/solana.Dockerfile docker
docker run --rm -v "$PWD/program:/work" -w /work omen-solana cargo build-sbf
solana program deploy --url devnet --keypair <payer.json> program/target/deploy/solana_model.so
```

For tests on a local validator, the `local-short-gap` feature lets journal entries open a minute apart. Never deploy that build. The guide shows how to [test on a local validator](docs/make-your-own.md#test-on-a-local-validator).

### Model

The corpus generator writes the training text, the topic list and the router's question set. The held-out questions in `scripts/heldout*.txt` are never used for training, and the generator removes them if they appear.

```sh
mkdir -p model/data/v7
TOPICS_OUT=model/data/v7/topics.json node model/corpus/omen.mjs model/corpus/facts.json > model/data/v7/omen.txt
node model/corpus/lint.mjs model/data/v7/omen.txt
node scripts/router-train.mjs model/data/v7/topics.json model/out/router-v7.json --margin 30 --seed 3

docker build -t omen-train -f docker/train.Dockerfile docker
docker run --rm -v "$PWD/model:/work" omen-train python train_topic.py --topics data/v7/topics.json --hidden 176 --steps 9000 --out out/w176-v7.pt
docker run --rm -v "$PWD/model:/work" omen-train python quant_topic.py --ckpt out/w176-v7.pt --router out/router-v7.json --topics data/v7/topics.json --out out/omen-v7.bin

node scripts/check-model.mjs model/out/omen-v7.bin
node scripts/score-model.mjs model/out/omen-v7.bin 3 --topics model/data/v7/topics.json
```

Training on another machine gives a comparable model, not a byte-identical one. The published weights are the ones in `model/out/omen-v7.bin`, and the art account holds `model/out/omen-art.bin`.

The facts Omen states about himself, such as his parameter count and the size of his weights, come from `model/corpus/facts.json`. Both follow from the model's shape, so they are set before training. The weights' size in KB is the byte count divided by 1,024 and rounded down.

To put a model on chain, upload the weights and create its mind.

```sh
node scripts/cli.mjs upload --rpc <url> --program <program id> --payer <payer.json> --model <weights keypair.json> --blob model/out/omen-v7.bin
node scripts/cli.mjs boot --rpc <url> --program <program id> --model <weights id> --payer <payer.json>
node scripts/cli.mjs ask --rpc <url> --program <program id> --model <weights id> --payer <payer.json> "what slot is it"
```

### Art

The song GRU learns melody from the CRÉ corpus, Breandán Breathnach's collection *Ceol Rince na hÉireann* in the ABC transcriptions by Bill Black, as cleaned and released by the [Polifonia project](https://github.com/polifonia-project/folk_ngram_analysis) under CC BY 4.0. Only duple-time tunes are used, cut into eight-bar phrases. The picture network is not trained. Its weights come from a fixed seed and are tuned only so that Omen's states give pictures with enough contrast.

Both heads read the mind a request to draw or sing finds, so they are built from the writer's weights. The song GRU picks a tune's mode from that mind with offsets tuned on real states, so it is trained again whenever the writer changes. The words for names are in `model/song/names.json`, and `names.mjs` sets the thresholds that sort pictures and songs into word groups from real states, so the art account is built twice.

```sh
node model/song/prep.mjs <cre_corpus folder> model/data/song/phrases.json
ART=1 node model/song/states.mjs model/out/omen-v7.bin 2400 model/data/song/states.json
node model/song/pic.mjs model/data/song/states.json model/data/song/pic.bin

docker run --rm -v "$PWD/model:/work" omen-train python song/train_song.py --steps 1400 --out data/song/song.pt
docker run --rm -v "$PWD/model:/work" omen-train python song/build_art.py --ckpt data/song/song.pt --pic data/song/pic.bin --names song/names.json --out out/omen-art.bin
node model/song/names.mjs model/out/omen-art.bin model/data/song/states.json
docker run --rm -v "$PWD/model:/work" omen-train python song/build_art.py --ckpt data/song/song.pt --pic data/song/pic.bin --names song/names.json --out out/omen-art.bin

node model/song/check.mjs model/out/omen-art.bin model/data/song/states.json model/data/song/phrases.json
node model/song/vectors.mjs model/out/omen-art.bin model/data/song/states.json model/data/song/art-vectors.txt
docker run --rm -v "$PWD:/w" -w /w/program -e ART_BLOB=/w/model/out/omen-art.bin -e ART_VECTORS=/w/model/data/song/art-vectors.txt omen-solana cargo test --release
```

The art account is uploaded like the weights, by the same payer, into an account of its own. The program only accepts art uploaded by the authority that uploaded the weights.

```sh
node scripts/cli.mjs upload --rpc <url> --program <program id> --payer <payer.json> --model <art keypair.json> --blob model/out/omen-art.bin
node scripts/cli.mjs ask --rpc <url> --program <program id> --model <weights id> --art <art id> --payer <payer.json> "draw me something"
```

The gallery is created once for the program, before any journal, and it lasts across new weights. Only the program's upgrade authority can create it. It starts at one transaction's worth of space and grows to `--keep` records, 256 by default. With `--claim` an ask saves its claim key, and `mint` uses it to mint that reply's art to a wallet.

```sh
node scripts/cli.mjs gallery-init --rpc <url> --program <program id> --payer <upgrade authority.json> --uri https://<relayer host>/nft
node scripts/cli.mjs ask --rpc <url> --program <program id> --model <weights id> --art <art id> --payer <payer.json> --claim <claim.json> "draw me something"
node scripts/cli.mjs mint --rpc <url> --program <program id> --model <weights id> --payer <payer.json> --index <reply index> --owner <wallet> --claim <claim.json>
```

The journal is created once per mind, after the gallery. The `journal` command writes one entry the way the relayer does and checks it against the reference.

```sh
node scripts/cli.mjs journal-init --rpc <url> --program <program id> --model <weights id> --payer <payer.json>
node scripts/cli.mjs journal --rpc <url> --program <program id> --model <weights id> --art <art id> --payer <payer.json>
```

### Relayer and site

```sh
cd site && npm install && npm run build && cd ..
cd worker && npm install
npx wrangler dev --env devnet
```

The relayer needs two secrets, `RELAYER_KEY` (the fee payer's keypair as a JSON array) and `RPC_URL`. Locally they go in `worker/.dev.vars.devnet`, and for a deployed Worker in `wrangler secret put`. The public devnet endpoint refuses requests from Workers, so `RPC_URL` must point at another provider. The browser keeps using the public endpoint set in `PUBLIC_RPC`, so a provider key never reaches the page.

The relayer's schedule runs every minute. It moves the journal along and every 30 minutes closes abandoned replies.

The relayer also prepares and sends mints. It builds the mint transaction, the browser signs it with the claim key, and the relayer adds its own signature as fee payer and sends it. Each IP address can mint a limited number of pieces per hour.

## Licence

Apache License 2.0. See [LICENSE](LICENSE). The song GRU's training melodies come from the CRÉ corpus under CC BY 4.0, credited in [Art](#art).

Omen has no token. Any token using its name is unrelated.
