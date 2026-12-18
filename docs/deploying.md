# Deploying

Running a model takes the engine's program, the model's accounts and a relayer that pays the fees for visitors. One program can host any number of models, so a second model needs only the last two.

Try everything on a local validator first. It costs nothing, and the steps are the same. See [Testing on a local validator](#testing-on-a-local-validator).

## What you need

- A build from `npm run build-model`. See [Training](training.md).
- The Solana CLI, for deploying the program and funding the payer.
- Docker, for building the program.
- For the relayer, a Cloudflare account and an RPC provider, because the public devnet endpoint refuses requests from Workers.

## Costs

Most of the SOL goes to rent, which is a deposit held by each account. These are Omen-1's accounts on devnet, and the weights scale with the size of your model. Rent is the same on devnet and mainnet.

| Account | Size | Rent |
|---|---|---|
| Weights | 697,912 bytes | 1.80 SOL |
| Program | 253,581 bytes | 0.65 SOL |
| Art | 44,392 bytes | 0.11 SOL |
| Gallery, 256 pieces | 39,168 bytes | 0.10 SOL |
| Journal | 6,696 bytes | 0.02 SOL |

Each transaction costs 5,000 lamports. An answer takes one transaction to ask, one for every two letters and one to absorb, so a long answer costs the relayer about half a thousandth of a SOL. The rent a reply needs while it is written comes back when it is absorbed.

On devnet, `solana airdrop` and the public faucets give a little SOL at a time.

## 1. Deploy the program

Make a payer, fund it, then build and deploy.

```sh
mkdir -p keys
npm run omen -- keygen keys/payer.json
solana airdrop 2 <payer address> --url devnet

docker build -t omen-solana -f docker/solana.Dockerfile docker
docker run --rm -v "$PWD/program:/work" -w /work omen-solana cargo build-sbf
solana program deploy --url devnet --keypair keys/payer.json program/target/deploy/solana_model.so
```

The first build makes a keypair for the program in `program/target/deploy/`, and its address is your program id. The program has no fixed id, so nothing else needs to change. The payer that deploys it becomes the upgrade authority.

Skip this step to add a model to a program you already run.

## 2. Put the model on chain

```sh
npm run deploy-model -- characters/my-bot --rpc https://api.devnet.solana.com --program <program id> --payer keys/payer.json --uri https://<your host>/nft
```

This does every step a model needs, in order, and checks the chain before each one, so running it again picks up where it stopped.

1. Makes keypairs for the weights and art accounts in `keys/my-bot/`.
2. Uploads the weights and the art, freezes them and checks their SHA-256 on chain.
3. Creates the program's gallery and collection, when `--uri` is given. This happens once per program, signed by the upgrade authority, which `--authority` names if it isn't the payer. The URI is where the relayer serves the collection's metadata.
4. Boots the model's mind.
5. Creates the journal and writes its first entry, then checks the entry against the reference.

It finishes with the addresses in `build/my-bot/deploy.json` and the settings the relayer needs. Ask the model something to see it work.

```sh
npm run omen -- ask --rpc <url> --program <program id> --model <weights id> --art <art id> --payer keys/payer.json "who are you"
```

`ask` prints the topic the router heard, every letter, the compute each step used and whether the answer matches the reference recomputed from the logs alone.

Keep the keypairs in `keys/`, which git ignores. Anyone with the payer key can spend its SOL, and anyone with the upgrade authority can change the program.

### The steps by hand

`deploy-model` runs these `scripts/cli.mjs` commands, which you can also run yourself.

```sh
npm run omen -- keygen keys/my-bot/weights.json
npm run omen -- upload --rpc <url> --program <program id> --payer keys/payer.json --model keys/my-bot/weights.json --blob build/my-bot/weights.bin
npm run omen -- upload --rpc <url> --program <program id> --payer keys/payer.json --model keys/my-bot/art.json --blob build/my-bot/art.bin
npm run omen -- gallery-init --rpc <url> --program <program id> --payer <upgrade authority.json> --uri https://<your host>/nft
npm run omen -- boot --rpc <url> --program <program id> --model <weights id> --payer keys/payer.json
npm run omen -- journal-init --rpc <url> --program <program id> --model <weights id> --payer keys/payer.json
npm run omen -- journal --rpc <url> --program <program id> --model <weights id> --art <art id> --payer keys/payer.json
```

The program only accepts art uploaded by the authority that uploaded the weights, so upload both with the same payer.

## 3. Run the relayer

The relayer is a Cloudflare Worker in `worker/`. It pays the fees so visitors need no wallet, writes the journal on a schedule, closes replies nobody finished and serves NFT metadata. It can also serve a site from the same Worker.

Copy the `[env.devnet]` block in `worker/wrangler.toml` to an environment of your own and fill it in.

| Setting | Value |
|---|---|
| `routes` | Your domain |
| `ALLOWED_ORIGIN` | Your site's origin, so only its pages can call the relayer from a browser |
| `PROGRAM_ID`, `MODEL_ID`, `ART_ID` | From `deploy-model` |
| `LETTERS_PER_STEP` | The character's `lettersPerStep` |
| `NAME` | The model's name, in messages and NFT metadata |
| `COLLECTION_NAME`, `SYMBOL` | The collection's name and symbol in NFT metadata |
| `PUBLIC_RPC`, `PUBLIC_WS` | The endpoints browsers read from |
| `ASKS_PER_HOUR`, `MINTS_PER_HOUR` | Limits per visitor |
| `assets` | A folder of static files to serve, such as a built site. Leave it out for a relayer on its own. |

The relayer needs two secrets. `RELAYER_KEY` is the fee payer's keypair as a JSON array, and `RPC_URL` is your provider's endpoint. Put them in `worker/.dev.vars.<env>` for local runs, which git ignores, and set them with `npx wrangler secret put` for the deployed Worker. The browser reads from `PUBLIC_RPC`, so your provider's key never reaches a page.

```sh
cd worker && npm install
npx wrangler secret put RELAYER_KEY --env <env>
npx wrangler secret put RPC_URL --env <env>
npx wrangler deploy --env <env>
```

The relayer's schedule runs every minute. It writes the journal when the program allows the next entry, and every 30 minutes it closes replies nobody finished. Keep the fee payer funded, because every answer costs it a little.

Then build a front end on it. [Your own front end](front-end.md) covers the endpoints.

## Names

A few names are fixed in the code and say Omen-1. Change them before you deploy a program of your own, because the program writes the collection's name on chain.

| Where | What |
|---|---|
| `program/src/gallery.rs` | `COLLECTION_NAME`, the collection's name on chain |
| `worker/wrangler.toml` | `NAME`, `COLLECTION_NAME` and `SYMBOL`. `COLLECTION_NAME` must match the program's. |

The `OMEN-1` and `OMEN-5 EVIDENCE` tags in the program's logs are part of the engine's log format. The relayer, `web/omen.js` and the command line read them, so leave them as they are.

## Upgrades and new models

Weights and art are frozen once uploaded. The program refuses any write to them, so a model's answers can always be checked against the weights that wrote them.

To ship a new version of a character, build it and run `deploy-model` again with a new `--keys` folder, such as `keys/my-bot-v2`. The new weights get their own accounts, mind and journal, and the program, the gallery and the collection stay as they are. Point the relayer's `MODEL_ID` and `ART_ID` at the new accounts and the front end follows. Nothing else is redeployed, and the old model's answers stay checkable. With the old keys, `deploy-model` stops, because those accounts are frozen with the old weights.

The program itself can be upgraded by its upgrade authority with `solana program deploy` and the same program id. An upgrade that keeps the account layouts lets every model, mind and journal carry on. The upgrade authority can be made final with `solana program set-upgrade-authority --final`, after which nobody can change the program.

## Testing on a local validator

A local validator runs the whole thing for free. Minting needs the Core NFT program, so copy it from devnet first.

```sh
mkdir -p program/target/ext
solana program dump --url devnet CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d program/target/ext/core.so

docker run --rm -p 8899:8899 -p 8900:8900 -v "$PWD/program:/w" omen-solana sh -c 'solana-test-validator --reset --limit-blockstore-size 10000 --bind-address $(hostname -i) --mint <payer address> --upgradeable-program <program id> /w/target/deploy/solana_model.so <payer address> --bpf-program CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d /w/target/ext/core.so'
```

The validator funds your payer and loads the program with your payer as its upgrade authority. Then use `--rpc http://127.0.0.1:8899` with `deploy-model`, and run the relayer with `npx wrangler dev`, which reads the top-level `[vars]` in `wrangler.toml`.

The journal opens an entry every four hours. To test it faster, build the program with the `local-short-gap` feature, which lets entries open a minute apart, into its own folder so it never sits where the deploy build goes.

```sh
docker run --rm -v "$PWD/program:/work" -w /work omen-solana cargo build-sbf --features local-short-gap --sbf-out-dir /work/target/local-short-gap
```

Load `/w/target/local-short-gap/solana_model.so` in the validator instead, and start the relayer with `npx wrangler dev --test-scheduled --var JOURNAL_GAP_SECS:60`. Trigger the schedule at `/__scheduled`. Never deploy that build to a public cluster.
