# Your own front end

A model on the Omen engine has no front end of its own. Anything that can send an HTTP request and read a Solana account can talk to it, whether that is a web page, a bot, a game or a terminal. This page covers the relayer's endpoints and the JavaScript in `web/` that reads what the program writes.

[examples/ask.mjs](../examples/ask.mjs) is a complete client in about fifty lines. It asks a question, follows the answer and checks it against the published weights. Run it against any relayer.

```sh
RELAYER=http://127.0.0.1:8787 node examples/ask.mjs what slot is it
```

## The pieces

- The relayer pays the fees, so visitors need no wallet. It only signs the program's own instructions. [Deploying](deploying.md#3-run-the-relayer) sets it up.
- The chain holds everything else. A front end reads the reply, mind, journal and gallery accounts straight from an RPC, and can stream the program's logs to show each letter as it is written.
- `web/` is plain JavaScript with no dependencies, shared by the relayer, the site and the scripts. It builds instructions, parses every account and log line, and runs a bit-exact copy of the model for checking answers.

A front end can skip the relayer and send the instructions itself from a connected wallet, since `web/omen.js` builds all of them. Then the visitor pays the fees.

## Relayer endpoints

All bodies are JSON. Errors come back as `{ "error": "..." }` with a 4xx or 5xx status, in words you can show to a visitor.

### `GET /config`

What the relayer serves. Read it once at start-up.

```json
{
  "cluster": "devnet",
  "rpc": "https://api.devnet.solana.com",
  "ws": "wss://api.devnet.solana.com",
  "program": "DHcJ1q7xg6DmmsYCdCAn4udhT8eyED77evpvnxySdEMP",
  "model": "FioRUVgAKWHiB1CiZRgJxSQjpcPD5YJK6wJ7rCpAcTuq",
  "art": "GUm8tFuoRdM52UrdXf4a44wD3STL9Jj7eJwvAKuHEyqw",
  "mind": "3C8H4TkueQQVmpTiko8MyRXxG6ycYpomBuzM5U7A39G8",
  "journal": "CsrwYTngWU72dWPqczEDPupDwTzc35DcnvrWgj6swZuH",
  "gallery": "2y1CvYt9nYSN5AK5iL8T9LVYajx54U3jqgne4QSWaFjZ",
  "collection": "4uLWJn71ScRn7dRW815bfK9snwZ6QW5oP9J9kd4wHmsX",
  "relayer": "<fee payer address>",
  "lettersPerStep": 2
}
```

`rpc` and `ws` are the public endpoints the browser should read from. `ws` is null when it can be derived from `rpc`.

### `POST /ask`

```json
{ "q": "what slot is it", "claim": "<public key, optional>" }
```

Sends the ask transaction. The relayer trims the question to 96 characters. `claim` is the public half of a key the front end makes for this question. Send one if the visitor may want to mint the art, because only that key can mint it later.

```json
{ "reply": "<reply account>", "index": 412, "signature": "<ask transaction>" }
```

`index` is the reply's number. The mind, the index and the claim key are what a mint needs later.

### `POST /step`

```json
{ "reply": "<reply account>" }
```

Sends up to eight step transactions for the reply, or the absorb when the answer is finished. Call it about once a second until the reply is done.

| Response | Meaning |
|---|---|
| `{ "done": false, "signatures": [...] }` | Steps were sent |
| `{ "done": false, "wait": true }` | Too soon. Call again shortly. |
| `{ "done": false, "wait": true, "missing": true }` | The RPC can't see the reply. It is either too new or already absorbed and closed. |
| `{ "done": true, "absorbing": true, "signatures": [...] }` | The absorb was sent. Its signature holds the evidence. |

### `POST /mint`

Minting takes two calls, so the claim key signs in the visitor's browser and never leaves it.

```json
{ "mind": "<mind>", "index": 412, "owner": "<wallet that receives it>", "claim": "<claim public key>" }
```

The first call checks the gallery and returns the transaction message to sign.

```json
{ "message": "<base64 message>", "blockhash": "<blockhash>" }
```

Sign the message bytes with the claim key and send the same body with the signature.

```json
{ "mind": "...", "index": 412, "owner": "...", "claim": "...", "blockhash": "<blockhash>", "signature": "<base64 signature>" }
```

```json
{ "signature": "<mint transaction>", "piece": "<asset address>" }
```

The piece's name appears on chain a moment later. `omen.parsePieceName` reads it from the asset account.

### `GET /nft/...`

The files wallets and marketplaces read for minted pieces.

| Path | File |
|---|---|
| `/nft/collection.json` | The collection's metadata |
| `/nft/collection.png` | The collection's picture |
| `/nft/<mind>/<index>` | A piece's metadata |
| `/nft/<mind>/<index>.png` | Its picture, or a dotted score for a song |
| `/nft/<mind>/<index>.wav` | Its song |

Each file is rebuilt from the evidence the reply logged, so the relayer stores nothing.

## Following an answer

There are two ways to show an answer while it is written, and the site uses both.

One way is to read the reply account. Poll it with `getAccount` and parse it.

```js
import * as omen from "./web/omen.js";
const r = omen.parseReply(account.data, H);
r.text;  // the answer so far
r.phase; // omen.DRAWING, omen.SINGING, omen.WRITING or omen.DONE
```

`H` is the model's hidden size, from `omen.parseModelAccount(weights.data).model.H`. When a reply that was `DONE` disappears, it has been absorbed.

The other is to stream the logs. Subscribe to the program's logs over the websocket and parse each batch.

```js
ws.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "logsSubscribe", params: [{ mentions: [program] }, { commitment: "confirmed" }] }));
// on each notification
const { events, cu } = omen.parseLogs(notification.params.result.value.logs);
```

Events come with the reply's index, so keep the ones for your question.

| Event | What it carries |
|---|---|
| `heard` | The topic the router picked and how far it led |
| `weighed` | The three best topics and their scores |
| `write` | One letter, its position and the three likeliest letters with their odds |
| `live` | A live value the program wrote into the answer |
| `draw` | One row of the picture |
| `sings`, `sing` | The song's mode and key, then each note |
| `named` | The picture's or song's name |
| `done` | The answer is finished |

`cu` is the compute the transaction used.

## Reading the model's state

| Account | Parser | What you get |
|---|---|---|
| Weights | `omen.parseModelAccount` | The model, for checking answers and for `H` |
| Art | `omen.parseModelAccount` | The picture and song heads, for drawing pictures again |
| Mind | `omen.parseMind` | Questions asked (`asks`), letters written, its birth slot and the hidden state `h` |
| Journal | `omen.parseJournal` | The last 12 entries with mood, readings and text |
| Gallery | `omen.parseGallery` | Pieces minted, the newest piece's name and number, and how many records it holds |

`web/art.js` draws a picture or sings a melody from a state, so a front end can show any entry's picture without storing images. `web/nft.js` turns pictures and songs into PNG and WAV files.

## Checking an answer

The absorb transaction's logs hold the evidence for the whole answer. Fetch the transaction, parse the evidence and run the model on it.

```js
const tx = await rpc.call("getTransaction", [absorbSignature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }]);
const ev = omen.parseEvidence(tx.meta.logMessages);
const ref = omen.referenceReply(model, ev, art, program);
ref.text === ev.text; // true when the published weights wrote this answer
```

For a reply that drew or sang, pass the art account's model as `art`, and `omen.checkArt(art, ev)` checks the picture, the notes and their names.

## Rate limits and abuse

The relayer limits each visitor's questions and mints per hour (`ASKS_PER_HOUR`, `MINTS_PER_HOUR`) and per minute through Cloudflare rate limit bindings. It only signs the program's own instructions, and a mint needs the visitor's claim key, so a busy relayer can lose some SOL to fees but nobody can mint someone else's art. Set `ALLOWED_ORIGIN` so only your site's pages can call it from a browser.
