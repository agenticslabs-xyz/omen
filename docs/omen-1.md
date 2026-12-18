# Omen-1

Omen-1 is the first model built on the Omen engine. He sings, draws, keeps a journal, reads accounts and talks about Solana, and he runs on devnet at [omen.agenticslabs.xyz](https://omen.agenticslabs.xyz). His character is `characters/omen-1/character.mjs`, and the site in `site/` is his front end.

## On devnet

| | Address |
|---|---|
| Program | `DHcJ1q7xg6DmmsYCdCAn4udhT8eyED77evpvnxySdEMP` |
| Weights | `FioRUVgAKWHiB1CiZRgJxSQjpcPD5YJK6wJ7rCpAcTuq` |
| Art | `GUm8tFuoRdM52UrdXf4a44wD3STL9Jj7eJwvAKuHEyqw` |
| Mind | `3C8H4TkueQQVmpTiko8MyRXxG6ycYpomBuzM5U7A39G8` |
| Journal | `CsrwYTngWU72dWPqczEDPupDwTzc35DcnvrWgj6swZuH` |
| Gallery | `2y1CvYt9nYSN5AK5iL8T9LVYajx54U3jqgne4QSWaFjZ` |
| Collection | `4uLWJn71ScRn7dRW815bfK9snwZ6QW5oP9J9kd4wHmsX` |

## The published files

`characters/omen-1/release/` holds exactly what is on chain. Each file is listed with its SHA-256.

| File | SHA-256 |
|---|---|
| `omen-v8.bin`, the weights account | `b8106733c1460005c8b42ab4f48f3edac4d9c7efd63171f1220cf992958a51c3` |
| `omen-art.bin`, the art account | `857d8a470cfb1213c705d76f0ea4cb3037b4b64cf9aa6bcd1a3fa01e1258734f` |
| `router-v8.json`, the router before it went into the weights | `a4c5c2eef957b1b055062313a5b7656d439946aac979b4f50c74243c76f636e5` |
| `omen-v8.vectors.json`, the test vectors | `fc97676c3825e6010c11a220470b341d4e4a5f4fb8bcb8b8e6b9c4678e02a23f` |

Check the published weights against the JavaScript model, and score them on his held-out questions.

```sh
node scripts/check-model.mjs characters/omen-1/release/omen-v8.bin
npm run build-model -- characters/omen-1 --until router
node scripts/score-model.mjs characters/omen-1/release/omen-v8.bin 3 --topics build/omen-1/topics.json --heldout characters/omen-1/heldout
```

## The model

| | |
|---|---|
| Topics | 126 |
| Parameters | 664,107 |
| Writer | One-layer GRU, 176 hidden units, 45 characters |
| Router | 4,096 buckets, margin 30 |
| Letters per transaction | 2 |
| Weights account | 697,832 bytes |

## Rebuilding him

```sh
npm run build-model -- characters/omen-1
```

The training text, the topic list and the router come out byte for byte the same as the ones behind the published weights, and `build/omen-1/router.json` matches `characters/omen-1/release/router-v8.json`. The writer and the art are trained with fixed seeds, so a rebuild on another machine gives a comparable model, not an identical one. The published files are the ones on chain.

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
