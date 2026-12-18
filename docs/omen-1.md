# Omen-1

Omen-1 is the first model built on the Omen engine. He sings, draws, keeps a journal, reads accounts and talks about Solana, and he runs on devnet at [omen.agenticslabs.xyz](https://omen.agenticslabs.xyz). His character is `characters/omen-1/character.mjs`, and the site in `site/` is his front end.

## On devnet

| | Address |
|---|---|
| Program | `DHcJ1q7xg6DmmsYCdCAn4udhT8eyED77evpvnxySdEMP` |
| Weights | `EPQVQbPSBLA7vpwWsHM9rpDDywHaeV2ePNALBMjKjpgF` |
| Art | `C83erGbKfJMNrB3kFodLZkUfiQTZcU2YYZZNZBs42t5z` |
| Mind | `2vhLxBipEXCUh9bXXf2jnxSmyx5M9guin73xybPXUpG7` |
| Journal | `FR7yxncbbLNN2iwAHiqepiNP9yFB6X4tdg5yGHUY3htD` |
| Gallery | `2y1CvYt9nYSN5AK5iL8T9LVYajx54U3jqgne4QSWaFjZ` |
| Collection | `4uLWJn71ScRn7dRW815bfK9snwZ6QW5oP9J9kd4wHmsX` |

## The published files

`characters/omen-1/release/` holds exactly what is on chain.

| File | SHA-256 |
|---|---|
| `omen-v7.bin`, the weights account | `eb2fb7d76042f5e34180a9cbf0bf6285435cfa48ca8cf49ba33e122ccbddb2b4` |
| `omen-art.bin`, the art account | `d8c56f1fe23409f03709c141476befb158934fc703b4cbe85cdc85a48b4e599f` |
| `router-v7.json`, the router before it went into the weights | `c95f99c1a43d10ce104db9f0e12cfe3c4f2e07f5ce1ce658934270452b4376cc` |
| `omen-v7.vectors.json`, the test vectors | `72d1ca1dedf470845b8f38c38f04f6b3e416083a2fc8b39560b5a6ee4cfbc07a` |

Check the published weights against the JavaScript model, and score them on his held-out questions.

```sh
node scripts/check-model.mjs characters/omen-1/release/omen-v7.bin
npm run build-model -- characters/omen-1 --until router
node scripts/score-model.mjs characters/omen-1/release/omen-v7.bin 3 --topics build/omen-1/topics.json --heldout characters/omen-1/heldout
```

## The model

| | |
|---|---|
| Topics | 124 |
| Parameters | 655,561 |
| Writer | One-layer GRU, 176 hidden units, 45 characters |
| Router | 4,096 buckets, margin 30 |
| Letters per transaction | 2 |
| Weights account | 689,216 bytes |

## Rebuilding him

```sh
npm run build-model -- characters/omen-1
```

The training text, the topic list and the router come out byte for byte the same as the ones behind the published weights, and `build/omen-1/router.json` matches `characters/omen-1/release/router-v7.json`. The writer and the art are trained with fixed seeds, so a rebuild on another machine gives a comparable model, not an identical one. The published files are the ones on chain.

The program builds reproducibly in the `omen-solana` image.

```sh
docker build -t omen-solana -f docker/solana.Dockerfile docker
docker run --rm -v "$PWD/program:/work" -w /work omen-solana cargo build-sbf
```

## The site

`site/` is a React and Vite app. It asks through the relayer, streams each letter from the program's logs, draws the journal's pictures again in the browser, recomputes every answer from its evidence and mints art with a browser wallet. The relayer serves it from the same Worker, configured in the `[env.devnet]` block of `worker/wrangler.toml`.

```sh
cd site && npm install && npm run build && cd ..
cd worker && npm install && npx wrangler dev --env devnet
```

The site's switches, such as the name, creator and GitHub link, are in `site/src/site.js`. The page text is Omen-1's, so a fork that keeps the site rewrites `site/src/App.jsx`.
