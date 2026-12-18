<p align="center"><img src=".github/assets/omen-banner.webp" alt="The Omen engine. Omen-1, the first model built on it, answers a question, then draws and sings on chain" width="100%"></p>

# Omen

Omen is an open source engine for language models that run inside a Solana program. You write a character, the engine trains it into a small model, and the model's weights go into Solana accounts. From then on validators compute every word, picture and melody it makes, and anyone can check an answer by recomputing it from the transaction logs.

We call this a Consensus Language Model, or CLM, because the network agrees on each letter like any other state change.

## What a model can do

- It talks in its own voice. A router picks the topic of a question and a GRU writes the answer, letter by letter, in transactions. The personality is a file you write, and the engine turns it into training data.
- It reads the chain. Answers can carry the live slot, time, epoch, a recent bank hash, or the balance and owner of any account named in the question.
- It draws and sings. On request the program draws a 32 by 32 picture or sings eight bars of melody from the model's mind, then names the piece.
- It keeps a journal. Every four hours it writes an entry in a mood that comes from what happened since the last one.
- Its art can be minted, if you want that. The person who asked for a piece can mint it as a Core NFT, or the art can feed an NFT program of your own.
- Every answer can be checked. The absorb transaction logs everything needed to recompute the answer, and a bit-exact JavaScript copy of the model does it in a browser.

All arithmetic is in integers, so every validator reaches the same result. Weights are frozen once uploaded.

## Quick start

```sh
npm run new-character -- my-bot --name "Nova"
npm run build-model -- characters/my-bot
npm run deploy-model -- characters/my-bot --rpc <url> --program <program id> --payer keys/payer.json
```

You need Node 20, Docker and the Solana CLI. [Getting started](docs/getting-started.md) goes through it on a local validator in about half an hour.

## Documentation

| Guide | Covers |
|---|---|
| [Getting started](docs/getting-started.md) | From a new character to answers on a local validator |
| [Writing a personality](docs/writing-a-personality.md) | Topics, answers, facts, live values, moods, off-topic answers and held-out testing |
| [Training](docs/training.md) | The build, reading its results, model size and the art heads |
| [Deploying](docs/deploying.md) | The program, the model's accounts, the relayer, costs and upgrades |
| [Your own front end](docs/front-end.md) | The relayer's endpoints and the JavaScript client |
| [Art and NFTs](docs/art-and-nfts.md) | What a model makes, minting, and using the art in your own NFT program |
| [How it works](docs/how-it-works.md) | Accounts, transactions, the journal, the collection and checking answers |
| [Omen-1](docs/omen-1.md) | The first model on the engine, its addresses and how to rebuild it |

## Omen-1

Omen-1 is the first model built on the engine. He talks about Solana, draws, sings and keeps a journal, and you can try him at [omen.agenticslabs.xyz](https://omen.agenticslabs.xyz) on devnet. His whole personality is [characters/omen-1/character.mjs](characters/omen-1/character.mjs).

## Repository

| Path | Contents |
|---|---|
| `characters/` | Character packs. `template` is the starter, `omen-1` is Omen-1. |
| `model/` | The corpus builder, the writer's training and quantization, and the art heads |
| `program/` | The Solana program in Rust |
| `web/` | JavaScript shared by the relayer, the site and the scripts, with a bit-exact copy of the model |
| `worker/` | The relayer, a Cloudflare Worker that pays fees for visitors |
| `site/` | Omen-1's site, built with React and Vite |
| `scripts/` | The build, deploy and command line tools |
| `examples/` | A complete client in one file |
| `docker/` | Images for training and for building the program |

## Licence

Apache License 2.0. See [LICENSE](LICENSE).

The song GRU learns melody from the CRÉ corpus, Breandán Breathnach's collection *Ceol Rince na hÉireann* in the ABC transcriptions by Bill Black, as cleaned and released by the [Polifonia project](https://github.com/polifonia-project/folk_ngram_analysis) under CC BY 4.0. The phrases in `model/song/melodies/` are cut from it.

Omen has no token. Any token using its name is unrelated.
