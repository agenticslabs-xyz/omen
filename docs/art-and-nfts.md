# Art and NFTs

Every model on the Omen engine can draw and sing. Minting is optional. A model can make pictures and songs with no NFT involved, and a creator who wants a collection can use the built-in mint or mint the art from an NFT program of their own.

This page covers what a model makes, how Omen-1 mints it today, and the art registry, a planned design that lets any program use a model's art.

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

This is a design for the next program upgrade, written down so forks can plan around it. None of it is built yet, and Omen-1's gallery and collection keep working as they are.

The registry turns the gallery into a record any program can read and use. Programs on Solana read accounts, not transaction logs, so anything another program needs to check has to be in an account.

### What changes

1. Each model gets its own registry. The registry is keyed by the model, so every model the program hosts gets its own records and its own settings. Omen-1's existing gallery stays where it is.
2. Each record gains a fingerprint, the SHA-256 of the picture's 1,024 dots or the song's notes. A program that is handed the art can hash it and compare.
3. A new claim instruction marks a piece as used, once. The piece's claim key must sign, and so must a claimer account, usually a program address of the calling program, which the record keeps. Any program can call it through a cross-program call.
4. The registry holds settings for the model's art. They cover how many records to keep, whether to keep the full art on chain, whether the built-in mint is on, and the collection's name, symbol and metadata address. A fork changes these when it creates the registry instead of editing constants.
5. The built-in mint uses the claim instruction. It becomes one user of the registry among others, so a piece minted there can never be claimed again elsewhere, and the other way round.

### Using a piece in your own NFT program

1. Read the piece's record from the registry and check the model, the reply index and that it has not been claimed.
2. If your program needs the art itself, take the dots or notes from the reply's evidence log, pass them in and check them against the fingerprint. With full art kept on chain, read them from the record instead.
3. Call the claim instruction with the piece's claim key signing and your program's address as the claimer.
4. Mint it however you like. Price, supply, royalties, allow lists, the collection and the metadata all live in your program.

### Who controls a piece

The claim key decides who can use a piece, and it is whatever public key arrives with the question.

| Choice | How | Result |
|---|---|---|
| The person who asked | The front end makes a key in the browser, as Omen-1's site does | Only they can mint or claim the piece |
| The creator | The relayer adds the creator's key to every question | The creator can use every piece the model makes, for a drop of their own |
| Nobody | No claim key is sent | The piece is not recorded and stays in the logs |

## Costs

The registry is a deposit of rent, not a running cost. Rent is the same on devnet and mainnet today.

| Setting | Size | Rent |
|---|---|---|
| 256 pieces, as Omen-1's gallery today | 39,168 bytes | 0.10 SOL |
| 256 pieces with fingerprints | 47,360 bytes | 0.12 SOL |
| 1,024 pieces with fingerprints | 188,672 bytes | 0.49 SOL |
| 256 pieces with full art kept on chain | 325,888 bytes | 0.84 SOL |

Recording a piece happens inside the absorb transaction the relayer already sends, so it adds no fee. A claim is paid by whoever sends it. A mint is paid by its payer, about 0.001 SOL for a Core NFT with a short name and metadata address, nearly all of it rent that stays with the NFT.
