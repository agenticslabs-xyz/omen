<p align="center"><img src=".github/assets/omen-banner.webp" alt="The Omen engine. Omen-1, the first model built on it, answers a question, then draws and sings on chain" width="100%"></p>

# Omen

Omen is an open source engine by Agentics Labs for running language models inside a Solana program. Write a character, train a model from it and upload its weights to Solana accounts. Once it is deployed, validators run the model on chain, and anyone can verify an answer by recomputing it from the transaction logs.

We call it a Consensus Language Model, or CLM. The model runs as part of the network's normal state transitions, so every validator arrives at the same result.

Omen-1 is the first CLM built on the engine, and you can talk to him at [omen.agenticslabs.xyz](https://omen.agenticslabs.xyz) on devnet. Ask him something, ask him to draw or sing, and check his answer in your browser.

## What a model can do

- It has its own personality. A router identifies the topic of a question, then a GRU writes the answer two letters per transaction. You write the personality, and the engine turns it into training data.
- It can read Solana state. Answers can include the current slot, time, epoch, a recent bank hash, or the balance and owner of an account named in the question.
- It can make art and music. On request it draws a 32 by 32 picture, writes an eight-bar melody or both, on chain, and gives each piece a name.
- It keeps a journal. Every four hours it writes an entry, in a mood that comes from what happened since the last one.
- Its art can become NFTs. The person who asked for a piece can mint it as a Core NFT, and the docs explain how to use the art in an NFT program of your own.
- Answers are independently verifiable. The transaction logs hold everything needed to reproduce an answer, and a bit-exact JavaScript copy of the model can check it in a browser.

All model calculations use integer arithmetic, so results are the same on every validator. Once the weights are uploaded, the program refuses any change to them.

## Quick start

```sh
npm run new-character -- my-bot --name "Nova"
npm run build-model -- characters/my-bot
npm run deploy-model -- characters/my-bot --rpc <url> --program <program id> --payer keys/payer.json
```

You'll need Node 20, Docker and the Solana CLI. The [getting started guide](docs/getting-started.md) walks you through setting everything up on a local validator in around 30 minutes.

## Documentation

The guides are also on the web at [omen.agenticslabs.xyz/docs](https://omen.agenticslabs.xyz/docs/).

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

Omen-1 is the first model running on the Omen engine. He talks about Solana, draws, writes music and keeps a journal. You can try him on devnet at [omen.agenticslabs.xyz](https://omen.agenticslabs.xyz).

His personality, knowledge and answers are defined in [characters/omen-1/character.mjs](characters/omen-1/character.mjs).

## Repository

| Path | Contents |
|---|---|
| `characters/` | Character packs. `template` is the starter, `omen-1` is Omen-1. |
| `model/` | Tools for building training data, training and quantizing models, and generating art |
| `program/` | The Solana program in Rust |
| `web/` | Shared JavaScript used by the relayer, the site and the scripts, including the bit-exact model |
| `worker/` | The relayer, a Cloudflare Worker that sends transactions and covers fees for visitors |
| `site/` | Omen-1's site, built with React and Vite |
| `scripts/` | The build, deploy and command line tools |
| `examples/` | A complete client in one file |
| `docker/` | Docker images for training models and building the program |

## Licence

Apache License 2.0. See [LICENSE](LICENSE).

The song GRU learns melody from the CRÉ corpus, Breandán Breathnach's collection *Ceol Rince na hÉireann* in the ABC transcriptions by Bill Black, as cleaned and released by the [Polifonia project](https://github.com/polifonia-project/folk_ngram_analysis) under CC BY 4.0. The phrases in `model/song/melodies/` are cut from it.

Omen has no token. Any token using its name is unrelated.
