# Make your own model

This guide takes you from a new character to a model that answers questions on Solana devnet, with the same program, relayer and site that run Omen-1. Omen-1 went through every step here, so his files are a working example at each one.

The model is a small character GRU behind a topic router. The router picks what a question is about, and the GRU writes one of that topic's answers in its own way, filling in live values from the chain as it goes. It learns your answers closely, so what you write in the corpus is what people read.

## What you need

- Docker, for building the program and for training. The training image uses PyTorch on the CPU, so no GPU is needed.
- Node 20 or later.
- The Solana CLI, for deploying the program and funding the payer.
- A Cloudflare account for the relayer and the site. Wrangler comes with `npm install` in `worker/`.
- An RPC provider for the relayer, because the public devnet endpoint refuses requests from Workers.
- About 3 devnet SOL for a model the size of Omen-1. `solana airdrop` gives a little at a time on devnet.

Most of that goes to rent. These are Omen-1's accounts on devnet, and the weights scale with the size of your model.

| Account | Size | Rent |
|---|---|---|
| Weights | 689,296 bytes | 1.78 SOL |
| Program | 253,581 bytes | 0.65 SOL |
| Art | 44,392 bytes | 0.11 SOL |
| Gallery, 256 pieces | 39,168 bytes | 0.10 SOL |
| Journal | 6,696 bytes | 0.02 SOL |

Each transaction costs the relayer 5,000 lamports. An answer takes one transaction to ask, one for every two letters and one to absorb, so a long one costs about half a thousandth of a SOL. The rent a reply needs while it is written comes back when it is absorbed.

## 1. Write the character

The character lives in the corpus generator. Start from a copy of Omen-1's.

```sh
cp model/corpus/omen.mjs model/corpus/mine.mjs
```

The top of the file is the character, a list of topics. The end of the file turns them into training text, and you can keep it as it is. Each topic is the ways a person might ask about something, and the answers your model gives.

```js
topic(
  ["who are you", "what are you", "what is your name"],
  [
    "I'M ORBIT, A SMALL MODEL THAT LIVES ON SOLANA.",
    "MY NAME IS ORBIT. I RUN INSIDE A SOLANA PROGRAM.",
  ],
  4,
);
```

Questions are lower case and answers are upper case. An answer can be up to 200 characters, using letters, digits, spaces and `.,'?!-+/`. The last number is a weight that sets how often the topic comes up in training, and a common question deserves a higher one. A topic's label is its first question in upper case, unless `LABELS` near the end of the file names it otherwise, and a label can be up to 32 characters long.

Questions that match no topic closely enough go to the unknown topic, which has the key `UNKNOWN`. Its answers are in `UNKNOWN_A`, and the lists after it are the kinds of off-topic questions the router learns to send there. Omen-1 calls this topic BEYOND THE CHAIN and answers with short, open lines, because every answer has to stay true whatever question lands on it.

### Labels the program acts on

Most labels are only names. These ones change what the program does, so keep them if you want the feature.

| Label | What the program does |
|---|---|
| `DRAW`, `SING`, `DRAW AND SING` | Makes a picture, a song or both before writing the answer. Needs the art account. |
| Starting with `READ ` | Competes only when the question names an account address that the transaction carries. The best of these topics always wins then. |
| `MOOD ` and a mood | Journal topics. Questions never reach them. The program needs one for each of the nine moods in `program/src/journal.rs`, plus `MOOD HAPPY MINT` and `MOOD INSPIRED MINT` for entries after a mint. |

### Live values

An answer can hold a value the program reads while it writes. Put `>` and a code in the answer, and the program writes the value in its place. `YOU ASKED IN SLOT >S.` comes out as the real slot.

| Code | Value |
|---|---|
| `>S` | The slot the question landed in |
| `>E` | The epoch |
| `>P` | How far through the epoch, in percent |
| `>R` | Slots left in the epoch |
| `>T` | The time in UTC |
| `>D` | The date |
| `>W` | The day of the week |
| `>B` | The slot of a recent bank hash |
| `>H` | That bank hash |
| `>Q` | Questions answered before this one |
| `>N` | This question's number |
| `>L` | Letters written before this answer |
| `>A` | The mind's age in slots |
| `>I` | The name of the picture this reply drew |
| `>M` | The name of the song this reply sang |
| `>O` | SOL held by the account the question named |
| `>K` | What kind of account it is |
| `>U` | Who owns it |
| `>Z` | Its size in bytes |
| `>G` | Skipped slots since the last journal entry |
| `>C` | Questions since the last journal entry |
| `>F` | Hours since the last journal entry |
| `>V` | How far the mind drifted since the last entry, in percent |
| `>J` | Journal entries so far |
| `>Y` | The latest mood |
| `>X` | Pieces in the collection |
| `>1` | The newest piece |

### Facts

Answers can quote facts about the model with `{NAME}`, such as `I HAVE {PARAMS} PARAMETERS.` The values come from a JSON file you pass to the generator, like `model/corpus/facts.json`. Keep them true for the model you ship.

| Fact | How to get it |
|---|---|
| `H` | The hidden size you train with. Omen-1 uses 176. |
| `VOCAB` | The answer characters the generator prints, counting the newline. |
| `TOPICS` | The number of topics the generator prints. |
| `PARAMS` | 3H(V+H) + 6H + VH + V + TH + 4,096T + T, with V for vocab and T for topics. |
| `WEIGHTS_KB` | The blob size the quantizer prints, divided by 1,024 and rounded down. |
| `CU` | Compute units per letter, read from a step on a local validator. |
| `LPT_TEXT` | Letters per step transaction, in words, matching `LETTERS_PER_STEP`. |

`WEIGHTS_KB` needs a trained model, so train once, set the facts and train again. The shape stays the same between the two runs, so the numbers stay true.

Check the corpus before training. The lint fails on characters the model cannot write, answers that are too long and common chatbot phrasing.

```sh
mkdir -p model/data/mine
TOPICS_OUT=model/data/mine/topics.json node model/corpus/mine.mjs model/corpus/my-facts.json > model/data/mine/train.txt
node model/corpus/lint.mjs model/data/mine/train.txt
```

## 2. Train

The router trains in Node and is the same every time for the same corpus. The writer trains in the training image.

```sh
node scripts/router-train.mjs model/data/mine/topics.json model/out/router-mine.json --margin 30 --seed 3

docker build -t omen-train -f docker/train.Dockerfile docker
docker run --rm -v "$PWD/model:/work" omen-train python train_topic.py --topics data/mine/topics.json --hidden 176 --steps 9000 --out out/mine.pt
docker run --rm -v "$PWD/model:/work" omen-train python quant_topic.py --ckpt out/mine.pt --router out/router-mine.json --topics data/mine/topics.json --out out/mine.bin
```

`--margin` sets how far the best topic has to lead before the router trusts it. Below that the question goes to the unknown topic. A higher margin sends more questions there.

The quantizer prints how many answers the integer model writes word for word. Check the JavaScript copy of the model against it, and route a few questions.

```sh
node scripts/check-model.mjs model/out/mine.bin
```

To score the model on questions it never saw, write held-out sets like `scripts/heldout4.txt`, with labels that name your topics, and run `scripts/score-model.mjs`. Never put held-out questions in the corpus. The generator drops any it finds, so the score keeps its meaning.

### Art

The picture network and the song GRU read the mind the writer leaves behind, so build them after the writer and build them again whenever it changes. The steps are in the [README](../README.md#art), with your weights in place of `omen-v7.bin` and `out/mine-art.bin` in place of `out/omen-art.bin`. The song GRU learns melody from the CRÉ corpus, which is CC BY 4.0, so credit it if you ship songs. The words the art is named with are in `model/song/names.json`, and you can change them.

## 3. Give it its own name

A few names are fixed in the code and still say Omen-1. Change them before you deploy, because the program and the collection carry them on chain.

| Where | What |
|---|---|
| `program/src/gallery.rs` | `COLLECTION_NAME`, the collection's name |
| `web/nft.js` | The symbol, collection name and descriptions wallets show |
| `program/src/lib.rs`, `web/omen.js` and `scripts/cli.mjs` | The `OMEN-1` tag that starts the program's log lines and `OMEN-5 EVIDENCE`, which marks the evidence record. The site, relayer and command line read both, so change all three files together or leave the tags as they are. |

## 4. Deploy the program

Make a payer and fund it, then build and deploy.

```sh
mkdir -p keys
node scripts/cli.mjs keygen keys/payer.json
solana airdrop 2 <payer address> --url devnet

docker build -t omen-solana -f docker/solana.Dockerfile docker
docker run --rm -v "$PWD/program:/work" -w /work omen-solana cargo build-sbf
solana address -k program/target/deploy/solana_model-keypair.json
solana program deploy --url devnet --keypair keys/payer.json program/target/deploy/solana_model.so
```

The first build makes a keypair for the program, and its address is your program id. The program has no fixed id, so nothing else needs to change. The payer that deploys it becomes the upgrade authority, which the gallery needs in the next step. `keygen` prints each key's address.

## 5. Put the model on chain

Make keypairs for the weights and art accounts, then upload both with the same payer. The program only accepts art uploaded by the authority that uploaded the weights.

```sh
node scripts/cli.mjs keygen keys/weights.json
node scripts/cli.mjs keygen keys/art.json
node scripts/cli.mjs upload --rpc <url> --program <program id> --payer <payer.json> --model keys/weights.json --blob model/out/mine.bin
node scripts/cli.mjs upload --rpc <url> --program <program id> --payer <payer.json> --model keys/art.json --blob model/out/mine-art.bin
```

Then create the gallery, the mind and the journal, and write the first entry. The gallery is created once per program by the upgrade authority, and it serves every model you load into that program later. The `--uri` is where your relayer will serve the collection's metadata.

```sh
node scripts/cli.mjs gallery-init --rpc <url> --program <program id> --payer <upgrade authority.json> --uri https://<your host>/nft
node scripts/cli.mjs boot --rpc <url> --program <program id> --model <weights id> --payer <payer.json>
node scripts/cli.mjs journal-init --rpc <url> --program <program id> --model <weights id> --payer <payer.json>
node scripts/cli.mjs journal --rpc <url> --program <program id> --model <weights id> --art <art id> --payer <payer.json>
```

The `journal-init` log prints the gap between entries. It should say `GAP 14400`, four hours. The `journal` command writes entry 0 and checks it against the reference.

Ask a question to see it work.

```sh
node scripts/cli.mjs ask --rpc <url> --program <program id> --model <weights id> --art <art id> --payer <payer.json> "who are you"
```

Keep the keypairs in `keys/`, which git ignores. Anyone with the payer key can spend its SOL, and anyone with the upgrade authority can change the program.

## 6. Run the relayer and the site

The relayer pays the fees so visitors need no wallet, and it serves the site from the same Worker. Copy the `[env.devnet]` block in `worker/wrangler.toml` and fill in your own values.

| Setting | Value |
|---|---|
| `routes` | Your domain |
| `ALLOWED_ORIGIN` | Your site's origin |
| `PROGRAM_ID`, `MODEL_ID`, `ART_ID` | The ids from steps 4 and 5 |
| `LETTERS_PER_STEP` | Letters per step transaction. Two fit in a transaction at H 176. |
| `ASKS_PER_HOUR`, `MINTS_PER_HOUR` | Limits per visitor |

The relayer needs two secrets. `RELAYER_KEY` is the fee payer's keypair as a JSON array and `RPC_URL` is your provider's endpoint. Put them in `worker/.dev.vars.devnet` for local runs, which git ignores, and set them with `npx wrangler secret put` for the deployed Worker. The browser reads from `PUBLIC_RPC`, so your provider's key never reaches the page.

The site's switches are in `site/src/site.js`, which holds the name, the creator and the GitHub link. The page text is Omen-1's, in `site/src/App.jsx`, with the title and share card in `site/index.html` and the logo and share image in `site/public/`.

```sh
cd site && npm install && npm run build && cd ..
cd worker && npm install
npx wrangler deploy --env devnet
```

The relayer's schedule runs every minute. It writes the journal when the program allows the next entry, and every 30 minutes it closes replies nobody finished.

## Test on a local validator

The `local-short-gap` feature lets journal entries open a minute apart. Build it into its own folder so it never sits where the deploy build goes, and never deploy it. Minting needs the Core NFT program on the validator, so copy it from devnet first.

```sh
docker run --rm -v "$PWD/program:/work" -w /work omen-solana cargo build-sbf --features local-short-gap --sbf-out-dir /work/target/local-short-gap
mkdir -p program/target/ext
solana program dump --url devnet CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d program/target/ext/core.so

docker run --rm -p 8899:8899 -p 8900:8900 -v "$PWD/program:/w" omen-solana sh -c 'solana-test-validator --reset --limit-blockstore-size 10000 --bind-address $(hostname -i) --mint <payer address> --upgradeable-program <program id> /w/target/local-short-gap/solana_model.so <payer address> --bpf-program CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d /w/target/ext/core.so'
```

The validator funds your payer and loads the program with your payer as its upgrade authority. Use `--rpc http://127.0.0.1:8899` for every command in step 5. Then run the relayer with `npx wrangler dev` without `--env`, and the site with `npm run dev`.

Against that build, start the relayer with `--test-scheduled --var JOURNAL_GAP_SECS:60` and trigger the schedule at `/__scheduled`.
