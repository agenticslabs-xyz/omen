# How it works

A model on the Omen engine is a small character GRU behind a topic router, stored in Solana accounts and run by one program. Every letter, picture and melody it makes is computed by validators inside transactions, in integer maths, so every validator gets the same result and anyone can check it later. Omen-1's numbers are used as the example throughout.

## Accounts

| Account | What it holds | Changes |
|---|---|---|
| Program | The engine's code, in Rust compiled to SBPF | Only by its upgrade authority |
| Weights | The writer GRU, the router and each topic's start state | Frozen once uploaded |
| Art | The picture network, the song GRU and the words for names | Frozen once uploaded |
| Mind | The state the last answer ended in, and counters | Every answer |
| Reply | One answer while it is written | Closed when the answer is absorbed |
| Journal | The last 12 journal entries and the readings behind them | Every entry |
| Gallery | Art that people may mint, with a claim key for each piece | Every art reply and mint |
| Collection | The Core NFT collection, with the gallery as its update authority | Every mint |
| Registry | One per model, art any program may claim, with a fingerprint of each piece | Every art reply kept there and every claim |

The mind, reply, journal, gallery, collection and registry are program derived addresses, so only the program can write to them. One program can serve many models. Each set of weights gets its own mind and journal, and all of them share the program's gallery and collection. Each model can also have a registry of its own.

## Answering a question

A question goes through three kinds of transaction, or four when the model is asked to draw or sing.

1. In the ask transaction, the program reads the question and a router picks one of the model's topics. The router is a hashed character n-gram classifier with 4,096 buckets. A question that matches no topic closely enough goes to the off-topic answers. When the question names an account address and the transaction carries that account, the program reads its balance, owner, size and kind, and only the three topics about reading an account compete. The ask creates a reply account for the answer.
2. When the question asks for a picture, a song or both, draw and sing transactions make the art first, from the model's mind with a little noise from the slot and the reply number. A fixed pattern network turns that state into a 32 by 32 picture, eight rows per transaction. A second GRU with 64 hidden units sings eight bars of melody, eight notes per transaction, after the state has picked a key and a mode. The program then names the piece from how it looks or sounds, with words stored in the art account.
3. In the step transactions, a one-layer GRU writes the answer. Omen-1's has 176 hidden units and writes two characters per transaction at about 1.2 million compute units. It starts from a learned state for the topic mixed with the mind. Some answers carry live values, such as the slot, a recent bank hash or an account's balance, which the program reads from the Clock, EpochSchedule and SlotHashes sysvars, the account read at ask, the journal and the gallery.
4. In the absorb transaction, the finished answer is folded into the mind and its evidence is written to the transaction log. The reply account is then closed and its rent goes back to whoever paid for it.

Replies that are never finished can be closed after 4,500 slots. The relayer does this on a schedule and the command line tool can do it by hand.

## Why integers

Floating point can round differently on different machines, and two validators that disagreed about one letter would disagree about the block. So the writer, the router and the art heads use 8-bit weights and integer arithmetic, with lookup tables for sigmoid, tanh and exp. `model/quant.py` is the reference. `program/src/gru.rs` and `web/gru.js` match it bit for bit, and the build checks that they do.

The weights are frozen once uploaded. The program hashes them with SHA-256, stores the hash and refuses any later write.

## The journal

Each mind has a journal account. The relayer opens an entry every four hours, and the program refuses one any sooner.

An entry's mood comes from what happened to the model since the entry before. The program counts the questions people asked, the requests for art and the pieces minted, and it keeps a count of entries in a row that passed with no questions at all. A fixed rule in `program/src/journal.rs` turns those counts into one of nine moods. [Writing a personality](writing-a-personality.md#journal-moods) lists the rule. The entry then draws a picture, names it and writes from its mood's answers like any reply.

Each entry also records its state drift, the mean change across the mind's hidden values since the last entry as a share of their full range. Absorb keeps the last 12 entries. Answers can quote the latest mood with `>Y`.

## The collection

A picture or song made for someone can be minted as an NFT. When a front end asks for art, it makes a fresh claim key and sends only the public half with the question. If the reply holds art, absorb records it in the gallery with that key.

The mint instruction checks the claim key's signature and creates an asset in the collection, owned by the wallet the person names. The wallet never signs. The program names each piece after its art and its number in the collection, such as "THE VELVET #1". Assets and the collection are made by the Core NFT program, `CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d`, and the gallery is the collection's update authority, so only the program can add to it. A question can instead keep its art in the model's registry, where any program can claim it and mint it however it likes. [Art and NFTs](art-and-nfts.md) covers both in more depth.

## Checking an answer

The absorb transaction logs everything needed to recompute the answer from scratch. That includes the mind state it started from, the live values it read, the account it read, the journal readings, the question and the text. After a drawing or a song it also holds the picture, the notes and their names.

Anyone can download the weights, run the same integer model on that evidence and compare. `omen.referenceReply` in `web/omen.js` does it, and [examples/ask.mjs](../examples/ask.mjs) shows the whole check. A match means the published weights produced that answer.

## Instructions

| Number | Instruction | Signed by |
|---|---|---|
| 0, 1, 2 | Create, write and freeze a weights or art account | The uploader |
| 3 | Run the model on a prompt, for testing | Anyone |
| 6 | Boot a mind for a set of weights | Payer |
| 7 | Ask a question | Payer |
| 8 | Step a reply: draw, sing or write | Payer |
| 9 | Absorb a finished reply | Payer |
| 10 | Close a reply nobody finished, after 4,500 slots | Payer |
| 11 | Create a mind's journal | Payer |
| 12 | Open a journal entry | Payer |
| 13 | Create the gallery and the collection | The program's upgrade authority |
| 14 | Mint a piece from the gallery | Payer and the claim key |
| 15 | Grow the gallery or a registry | The program's upgrade authority |
| 16 | Create a model's registry | The program's upgrade authority |
| 17 | Claim a piece from a registry | The claim key and the claimer |
| 18 | Ask a question whose art is kept in the registry | Payer |

`web/omen.js` builds every instruction, and `scripts/cli.mjs` sends each of them from the command line.

## The logs

The lines the program logs while it answers start with `OMEN-1`, and most carry the reply number, so a front end can follow an answer as it is written. The evidence record starts with `OMEN-5 EVIDENCE`. These tags are part of the engine's log format and stay the same for every model. `omen.parseLogs` and `omen.parseEvidence` in `web/omen.js` read them.
