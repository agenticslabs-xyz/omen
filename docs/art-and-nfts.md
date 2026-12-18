# Art and NFTs

Every model on the Omen engine can draw and sing. Minting is optional. A model can make pictures and songs with no NFT involved, and a creator who wants a collection can use the built-in mint or mint the art from an NFT program of their own.

This page covers what a model makes, how Omen-1 mints it today, and the art registry, which lets any program use a model's art.

## What a model makes

A picture is 32 by 32 dots. Each dot is one byte, with its light in the low four bits and its colour in the high four. A song is 64 steps of notes, one token per step, where a letter is a pitch and `-` holds the note before it. The program names both from how they look and sound, with words stored in the art account.

The absorb transaction that finishes a reply logs the picture, the notes and both names, along with everything needed to make them again. Anyone can read them from the logs without a wallet or an account.

| File | What it gives you |
|---|---|
| `web/omen.js` | Parses the evidence log of a reply, including its art |
| `web/art.js` | Draws, sings and names again from the art account, to check a piece |
| `web/nft.js` | Builds NFT metadata, a 512 pixel PNG of the dots and a WAV of the song |

## Minting today

Omen-1 mints on devnet as a demonstration, and a fork can keep this mint, change it or leave it out.

1. When the site asks for art it makes a claim key in the browser and sends the public half with the question.
2. Absorb records the piece in the gallery, an account of the program that keeps one record per piece. A record holds the mind, the reply index, the claim key, the slot, the picture and song names, what was asked for, whether it was minted and its number in the collection. Records are 152 bytes and the gallery reuses the oldest slot when it is full, so its size never grows past what the upgrade authority set.
3. The mint instruction checks that the claim key signed, creates a Core NFT in the collection owned by the wallet the person chose and marks the record as minted. The gallery is the collection's update authority, so only the program can add to it.
4. The relayer prepares the mint transaction, the browser signs it with the claim key, and the relayer signs as fee payer and sends it. It serves the metadata, picture and audio for every minted piece from `/nft`.

| Instruction | What it does |
|---|---|
| 13 | Creates the gallery and the collection, once, by the upgrade authority |
| 15 | Grows the gallery, by the upgrade authority |
| 14 | Mints a piece from the gallery to a wallet, signed by its claim key |

A model that never sends a claim key with its questions records nothing in the gallery. Its art stays in the logs, and nothing else changes.

## The art registry

The registry lets any program use a model's art, so a creator can mint it from an NFT program of their own. A program on Solana can read accounts but not transaction logs, so the registry keeps a record of each piece in an account.

Each model gets its own registry, an account of the program at the address derived from `"registry"` and the model. The program's upgrade authority creates it once the model's weights are uploaded, and can grow it to hold up to 1,024 pieces. When it is full, a new piece replaces the oldest record.

### Gallery or registry

The person asking chooses where a piece goes when they ask. A question sent with instruction 7 keeps its art in the gallery for the built-in mint, and the same question sent with instruction 18 keeps it in the model's registry. The reply remembers the choice, and absorb fails if it is handed the other account, so whoever finishes a reply cannot send its art somewhere else. A question sent with 18 also carries the registry, and the program refuses it when the model has none yet, so every reply can be finished. Each piece is kept in one place only, so the built-in mint and a registry claim can never both use it.

### What a record holds

| Bytes | Field |
|---|---|
| 0 to 32 | The mind |
| 32 to 40 | The reply index |
| 40 to 72 | The claim key, which must sign a claim |
| 72 to 80 | The slot the question was asked in |
| 80 to 112 | The picture's name |
| 112 to 144 | The song's name |
| 144 | What was asked for, 1 to draw, 2 to sing, 3 for both |
| 145 | 1 once the piece is claimed |
| 152 to 184 | SHA-256 of the picture's dots, zeros without a picture |
| 184 to 216 | SHA-256 of the song's notes, zeros without a song |
| 216 to 248 | The claimer, once claimed |

Records start at byte 128 and are 248 bytes each. The header holds `RGST`, the model at bytes 8 to 40, the number of pieces kept at 40 and the number claimed at 44. `parseRegistry` in `web/omen.js` reads all of it.

The fingerprints let anyone who holds a piece check it. Hash the 1,024 dots of the picture or the notes of the song from the evidence log, and the result equals the fingerprint in the record. A renderer that serves a minted piece's image can prove the image is the one the model made.

### Using a piece in your own NFT program

1. Read the piece's record from the registry and check the model, the reply index and that it has not been claimed. Its names and fingerprints are there to use in your metadata.
2. Call the claim instruction through `invoke_signed`, with the piece's claim key signing in the outer transaction and an address your program derives from its own id as the claimer. The claim fails if the piece was claimed before, so each piece can be used once.
3. Mint it however you like. Price, supply, royalties, allow lists, the collection and the metadata all live in your program.

A claim costs about 3,000 compute units plus about 34 for each record it looks past, so a claim in a full registry stays near 38,000, inside the default budget of a calling program.

| Instruction | What it does |
|---|---|
| 16 | Creates a model's registry, once, by the upgrade authority |
| 15 | Grows the gallery or a registry, by the upgrade authority |
| 18 | Asks a question whose art is kept in the registry |
| 17 | Claims a piece, signed by its claim key and the claimer |

From the command line, `registry-init` creates and grows a registry, `ask --keep registry` keeps a reply's art there, `registry` prints its records and `claim` claims a piece. See `scripts/cli.mjs`.

### Who controls a piece

The claim key decides who can use a piece, and it is whatever public key arrives with the question.

| Choice | How | Result |
|---|---|---|
| The person who asked | The front end makes a key in the browser, as Omen-1's site does | Only they can mint or claim the piece |
| The creator | The relayer adds the creator's key to every question | The creator can use every piece the model makes, for a drop of their own |
| Nobody | No claim key is sent | The piece is not recorded and stays in the logs |

## Costs

The gallery and the registry are a deposit of rent, not a running cost. Rent is the same on devnet and mainnet today.

| Account | Size | Rent |
|---|---|---|
| Gallery with 256 pieces, as Omen-1's today | 39,168 bytes | 0.10 SOL |
| Registry as created, 40 pieces | 10,240 bytes | 0.03 SOL |
| Registry with 256 pieces | 63,616 bytes | 0.16 SOL |
| Registry with 1,024 pieces | 254,080 bytes | 0.65 SOL |

Recording a piece happens inside the absorb transaction the relayer already sends, so it adds no fee. A claim is paid by whoever sends it. A mint is paid by its payer, about 0.001 SOL for a Core NFT with a short name and metadata address, nearly all of it rent that stays with the NFT.
