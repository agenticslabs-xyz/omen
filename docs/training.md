# Training

One command turns a character into a model that is ready to put on chain.

```sh
npm run build-model -- characters/my-bot
```

The build goes to `build/my-bot/`, which git ignores. The same character file always gives the same training text and the same router. The writer and the art are trained with fixed seeds, so they come out close between runs, but not identical from one machine to another.

## Stages

| Stage | What it does | Time |
|---|---|---|
| `corpus` | Turns the character into training text, the topic list and the router's question set, checks it and lints the text | Seconds |
| `router` | Trains the router in Node and scores the held-out sets | Under a minute |
| `writer` | Trains the writer GRU in the training image, then quantizes it into the weights blob | About 15 minutes |
| `check` | Checks the JavaScript copy of the model against the Python one, checks the facts against the weights, and scores the whole model on the held-out sets | Seconds |
| `art` | Builds the picture network, trains the song GRU and builds the art account | About 2 minutes |

Times are for a model the size of Sprout or Omen-1 on a laptop CPU. No GPU is needed.

Run part of the build with `--from` and `--until`. While you write a character, the first two stages are enough to see whether the router understands it.

```sh
npm run build-model -- characters/my-bot --until router
npm run build-model -- characters/my-bot --from writer
```

| Option | What it does |
|---|---|
| `--until <stage>` | Stop after this stage |
| `--from <stage>` | Start here and reuse the earlier output |
| `--steps <n>` | Writer training steps, for a quick trial run |
| `--no-art` | Skip the art stage |
| `--python` | Train with your own Python, PyTorch and NumPy instead of the training image |
| `--test-program` | Run the program's Rust tests against the new art account |
| `--out <folder>` | Build somewhere else inside the repository |

Training runs in Docker. The first run builds the `omen-train` image from `docker/train.Dockerfile`, which installs PyTorch for the CPU.

## What comes out

| File | What it is |
|---|---|
| `weights.bin` | The weights account: the writer, the router and each topic's start state |
| `art.bin` | The art account: the picture network, the song GRU and the words for names |
| `build.json` | The settings, facts, sizes and SHA-256 of both blobs |
| `train.txt` | The training text, one exchange per block |
| `topics.json` | Every topic with its label and answers |
| `router.json` | The trained router before it goes into the weights |
| `weights.vectors.json` | Test vectors the checks use, and that `cli.mjs verify` runs on chain |
| `art/pictures.png` | A sheet of 48 pictures the model can draw |

## Reading the results

The writer stage prints how many answers the integer model writes word for word. It should be close to 100%. A lower number usually means two answers in different topics start the same way and the writer mixes them, or that `steps` is too low.

```text
exact answers 400/400 (100.0%)
```

The router stage prints the held-out scores. A is new wording for topics the character knows, and D is questions it should send off topic.

```text
margin 30: heldout A 83% D 100%
```

When A is low, look at what the router picked.

```sh
node scripts/router-train.mjs build/my-bot/topics.json build/my-bot/router.json --margin 30 --seed 3 --heldout characters/my-bot/heldout --show
```

```text
heldout A how many weights do you have -> how big is your collection (108)
```

Each miss shows the question, the topic it reached and how far that topic led. Add ways to ask the right topic with `more()`, and build again. When D is low, the margin is too low or the off-topic answers have too few questions to learn from. A higher `margin` sends more questions off topic, so raise it slowly and watch A.

The check stage runs the whole model on the held-out sets the way it runs on chain, first the router and then the writer, with the mind carried from answer to answer.

## Size and cost

The hidden size sets the writer's size and the compute each letter takes. At 176, the size Omen-1 and the template use, two letters take about 1.21 million compute units, inside the 1.4 million a transaction can have.

The router adds 4,096 bytes per topic. Omen-1's 126 topics make a 697,832 byte weights account, with 1.80 SOL of rent. Sprout's 47 topics make a 356,248 byte account, with about 0.92 SOL. `build.json` gives the exact size of every build, and [Deploying](deploying.md#costs) lists the other accounts.

After changing the hidden size or the letters per step, measure a step on a local validator. `cli.mjs ask` prints the compute each step used, and a step has to stay under 1,400,000. Set `lettersPerStep` in the character and `LETTERS_PER_STEP` in the relayer to the same number.

## Art

The art stage builds two heads that read the model's mind. They read the state the writer leaves behind, so the build makes them again whenever the writer changes.

- The picture network is not trained. Its weights come from a seed and a few settings, and every picture comes from the mind it was asked with, so no two are the same.
- The song GRU learns melody from folk tunes and picks each song's key and mode from the mind.

Art settings go in the character.

```js
export const settings = {
  name: "Nova",
  art: {
    pic: { seed: 23 },
    melodies: "melodies/",
    names: "names.json",
    songSteps: 1400,
  },
};
```

| Setting | What it does |
|---|---|
| `pic` | Settings for the picture network. A new `seed` gives the model a look of its own. The other settings are in `PIC` at the top of `model/song/pic.mjs`. |
| `melodies` | A folder of tunes for the song GRU, relative to the character folder. The default is the shipped set from the CRÉ corpus. |
| `names` | The words pieces are named with, relative to the character folder. The default is `model/song/names.json`. |
| `songSteps` | Song GRU training steps |
| `states` | How many of the model's states to tune the art on |

Check `art/pictures.png` after a build to see the look.

### Your own melodies

The song GRU can learn from any melodies in the same shape as the CRÉ data, a folder of single-line MIDI files in `MIDI/` and a `roots.csv` that gives each tune's root note. The tunes need to be in 4/4, 2/2 or 2/4 time. The build runs `model/song/prep.mjs`, which cuts them into eight-bar phrases and works out each tune's mode from its notes. Anything else, such as chords or three beats to the bar, means changing `prep.mjs` to suit.

The shipped melodies come from the CRÉ corpus, Breandán Breathnach's collection *Ceol Rince na hÉireann* in the ABC transcriptions by Bill Black, as cleaned and released by the [Polifonia project](https://github.com/polifonia-project/folk_ngram_analysis) under CC BY 4.0. Credit it if you ship songs trained on it.

### Your own names

Pieces are named with an adjective and a noun, picked from how a picture looks or a song sounds. Copy `model/song/names.json` into your character folder, change the words and point `names` at it. The build sets the thresholds that sort pieces into word groups from your model's own states.

### Your own pipelines

You can go further and add training pipelines of your own for pictures or sound, such as a picture network trained on your own images. The art account is a run of tagged sections, such as `PIC1` for the picture network, and the program reads the ones it knows. A new kind of head means a new section in the art blob, the code to run it in `program/src/art.rs` and a bit-exact copy in `web/art.js`, checked against each other the way `program/tests/art.rs` checks the current heads.
