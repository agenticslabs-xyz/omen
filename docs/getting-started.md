# Getting started

This takes a new character from nothing to answering questions on a local Solana validator. It uses Sprout, the template character, and takes about half an hour, most of it training.

## What you need

- Node 20 or later
- Docker, for training and for building the program. Training runs on the CPU, so no GPU is needed.
- The Solana CLI, for deploying the program

The engine's scripts use only Node's standard library, so there is nothing to install at the top of the repository.

```sh
git clone https://github.com/agenticslabs-xyz/omen.git
cd omen
```

## 1. Make a character

```sh
npm run new-character -- my-bot --name "Nova"
```

This copies `characters/template` to `characters/my-bot` and names the character Nova. Open `characters/my-bot/character.mjs`. Every topic is a list of ways people ask something and the answers the model gives. Change a few answers now, or leave them for later. [Writing a personality](writing-a-personality.md) covers the whole file.

Build the corpus and the router to check the character. This takes a few seconds.

```sh
npm run build-model -- characters/my-bot --until router
```

```text
Nova: 47 topics, 78 answers, 44 answer characters
CLEAN
margin 30: heldout A 83% D 100%
```

The last line is how the router does on questions it never saw. A is new wording for topics Nova knows, and D is questions it should send off topic.

## 2. Train it

```sh
npm run build-model -- characters/my-bot
```

The first run builds the training image, which takes a few minutes. Training the writer takes about 15 minutes on a laptop, and the art about 2 more. The model ends up in `build/my-bot/`.

```text
Nova is in build/my-bot
  weights  build/my-bot/weights.bin  356248 bytes  sha256 ...
  art      build/my-bot/art.bin  44312 bytes  sha256 ...
```

[Training](training.md) explains each stage and how to read the results.

## 3. Start a local validator

Build the program and fetch the Core NFT program, which minting needs.

```sh
docker build -t omen-solana -f docker/solana.Dockerfile docker
docker run --rm -v "$PWD/program:/work" -w /work omen-solana cargo build-sbf
mkdir -p program/target/ext
solana program dump --url devnet CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d program/target/ext/core.so
```

Make a payer and get the program's address.

```sh
mkdir -p keys
npm run omen -- keygen keys/payer.json
solana address -k program/target/deploy/solana_model-keypair.json
```

Start the validator with the program loaded and your payer funded. Put in the two addresses from above.

```sh
docker run --rm -p 8899:8899 -p 8900:8900 -v "$PWD/program:/w" omen-solana sh -c 'solana-test-validator --reset --limit-blockstore-size 10000 --bind-address $(hostname -i) --mint <payer address> --upgradeable-program <program id> /w/target/deploy/solana_model.so <payer address> --bpf-program CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d /w/target/ext/core.so'
```

## 4. Put it on chain

In another terminal, run this.

```sh
npm run deploy-model -- characters/my-bot --rpc http://127.0.0.1:8899 --program <program id> --payer keys/payer.json --uri http://127.0.0.1:8787/nft
```

This uploads the weights and art, creates the gallery, boots Nova's mind and writes the first journal entry. It prints the addresses and the relayer's settings.

## 5. Ask it something

```sh
npm run omen -- ask --rpc http://127.0.0.1:8899 --program <program id> --model <weights id> --art <art id> --payer keys/payer.json "who are you"
```

The command prints the answer as the program writes it, the topic the router heard and how far it led, then checks the answer against the model run from the logs alone.

```text
> who are you
I'M NOVA, A SMALL LANGUAGE MODEL THAT LIVES ON SOLANA.
OMEN-1 #0 HEARD WHO ARE YOU LEAD 223
matches local reference from logs alone: true
```

Try `"draw me something"`, `"what slot is it"` or a question about anything at all.

## Next

- [Writing a personality](writing-a-personality.md), to make the character your own
- [Deploying](deploying.md), to put it on devnet with a relayer
- [Your own front end](front-end.md), to give it a page, a bot or anything else
