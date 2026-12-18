# Writing a personality

A model's personality is one file, `characters/<name>/character.mjs`. It lists the topics the character knows, the ways people ask about each one and the answers it gives. The engine turns that file into training data, and the model learns the answers closely, so what you write is what people read.

Start from the template.

```sh
npm run new-character -- my-bot --name "Nova"
```

That copies `characters/template` to `characters/my-bot` and puts the name in the settings, the answers and the held-out questions. Everything below is about editing that file.

## How a model answers

The model has two parts. A router reads the question and picks one topic. A writer then writes one of that topic's answers, letter by letter, starting from a learned state for the topic mixed with the model's mind. The mind is the state the previous answer ended in, so it carries a trace of every conversation.

Two things follow from that.

- The router only knows the questions you give it. A topic answers new wordings well when its questions cover the different ways people ask, including short ones like `name?` and slang.
- The writer reproduces your answers word for word almost every time. It does not make up new sentences, so every answer has to read well on its own and stay true whenever its topic is picked.

## The file

A character file has settings, facts and one function that writes the topics.

```js
export const settings = {
  name: "Nova",
  callName: "nova",
  hidden: 176,
  steps: 9000,
  lettersPerStep: 2,
};

export const facts = {};

export default function nova({ topic, more, draw, sing, drawAndSing, read, moods, beyond }) {
  topic(
    ["who are you", "what are you", "what is your name"],
    [
      "I'M NOVA, A SMALL LANGUAGE MODEL THAT LIVES ON SOLANA.",
      "MY NAME IS NOVA. I RUN INSIDE A SOLANA PROGRAM.",
    ],
    4,
  );
  // more topics
}
```

### Settings

| Setting | Default | What it does |
|---|---|---|
| `name` | | The character's name in build output |
| `callName` | | What people call it, in lower case. Training adds it to questions, as in `hey nova, what slot is it`. |
| `hidden` | 176 | The writer's hidden size. A bigger writer costs more compute per letter and more rent. |
| `steps` | 9000 | Writer training steps |
| `lettersPerStep` | 2 | Letters each step transaction writes. Two fit in a transaction at hidden size 176. |
| `examples` | 60000 | Exchanges in the training text |
| `unknownShare` | 0.25 | Share of the training text that is off topic |
| `margin` | 30 | How far the best topic has to lead before the router trusts it. Below that, the question goes off topic. |
| `seed`, `routerSeed` | 7, 3 | Seeds for the training text and the router. The same pack and seeds always give the same corpus and router. |
| `art` | | Settings for pictures and songs. See [Training](training.md#art). |

## Topics

```js
topic(questions, answers, weight, { label });
```

- Questions are lower case. Write the real ways people ask, from full sentences to single words. The engine adds typos, filler words, prefixes and suffixes in training, so you don't need to write those.
- Answers are upper case, up to 200 characters. A model can write letters, digits, spaces and `.,'?!-+/`. Two to five answers per topic is plenty, and the writer picks one each time.
- The weight sets how often the topic comes up in training. Give the questions people ask most a weight of 2 to 4.
- The label is the topic's name on chain, and the program logs it with every answer. It defaults to the first question in upper case. Labels can be up to 32 characters, and every label has to be different.

The first question of a topic is its key. Held-out labels and `more()` find a topic by its key.

```js
more("who are you", ["what even are you", "so what are you"]);
```

`more()` adds ways to ask an existing topic. It is the quickest fix when a held-out question goes to the wrong place.

### Writing answers that hold up

- Every answer must be true every time its topic is picked. Don't quote a number in an answer unless it comes from a fact or a live value.
- Keep each answer whole on its own. People see only the one answer the writer picked.
- Write in the character's voice and keep it consistent across topics. Short sentences read better at the speed the model writes.
- The build lints the text and fails on dashes, chatbot phrasing and words like CRUCIAL, DELVE or ROBUST.

## Facts

An answer can quote a fact as `{NAME}`.

```js
"I HAVE {PARAMS} PARAMETERS. THAT'S TINY FOR A LANGUAGE MODEL."
```

The engine works these out from the model's shape, and the build checks them against the weights it trains.

| Fact | Value |
|---|---|
| `{PARAMS}` | Parameter count |
| `{WEIGHTS_KB}` | Size of the weights account in KB |
| `{H}` | The writer's hidden size |
| `{TOPICS}` | Number of topics |
| `{VOCAB}` | Number of characters the model can write |
| `{LPT_TEXT}` | Letters per step transaction in words, such as TWO LETTERS |

Add your own in `facts`, such as a compute figure you measured.

```js
export const facts = { CU: "605,000" };
```

## Live values

An answer can also hold a value the program reads from the chain while it writes. Put `>` and a code in the answer, and the program writes the value in its place. `YOU ASKED IN SLOT >S.` comes out with the real slot.

| Code | Value |
|---|---|
| `>S` | The slot the question landed in |
| `>E` | The epoch |
| `>P` | How far through the epoch, in percent |
| `>R` | Slots left in the epoch |
| `>T` | The time in UTC |
| `>D` | The date |
| `>W` | The day of the week |
| `>B` | The slot of a recent bank hash |
| `>H` | That bank hash |
| `>Q` | Questions answered before this one |
| `>N` | This question's number |
| `>L` | Letters written before this answer |
| `>A` | The mind's age in slots |
| `>I` | The name of the picture this reply drew |
| `>M` | The name of the song this reply sang |
| `>O` | SOL held by the account the question named |
| `>K` | What kind of account it is |
| `>U` | Who owns it |
| `>Z` | Its size in bytes |
| `>G` | Skipped slots since the last journal entry |
| `>C` | Questions since the last journal entry |
| `>F` | Hours since the last journal entry |
| `>V` | How far the mind drifted since the last entry, in percent |
| `>J` | Journal entries so far |
| `>Y` | The latest mood |
| `>X` | Pieces in the collection |
| `>1` | The newest piece |

The build rejects a code the program doesn't know.

## What the program acts on

A few kinds of topic change what the program does. Each has its own function, and the engine supplies the questions people use for it, so you only write the answers.

### Drawing and singing

```js
draw(["HERE'S >I. I HOPE YOU LIKE IT."]);
sing(["THIS ONE'S CALLED >M. I MADE IT UP ON THE SPOT."]);
drawAndSing(["I DREW >I AND SANG >M TO GO WITH IT."]);
```

The program draws a picture or sings a melody from the model's mind before it writes the answer, then names the piece. Leave one out and the model won't do that thing. All three need an art account, which the build makes.

### Reading an address

```js
read("balance", ["THAT ADDRESS HOLDS >O SOL ON DEVNET. IT'S >K."]);
read("owner", ["THAT ADDRESS IS >K, AND >U OWNS IT."]);
read("account", ["THAT'S >K, WITH >O SOL AND >Z BYTES OF DATA."]);
```

When a question names an account address, the program reads that account in the same transaction, and only these three topics compete.

### Journal moods

```js
moods({
  "BRAND NEW": ["THIS IS MY FIRST ENTRY. I DREW >I TO MARK IT."],
  "QUIET": ["NOBODY CAME BY. I DREW >I TO PASS THE TIME."],
  // and the rest
});
```

Every four hours the relayer opens a journal entry. The program picks a mood from what happened since the last one, draws a picture and writes one of that mood's answers. Nobody asks these, so they have no questions.

The nine moods are BRAND NEW, INSPIRED, BUSY, HAPPY, CURIOUS, CALM, QUIET, THOUGHTFUL and LONELY. HAPPY MINT and INSPIRED MINT are used after someone mints a piece. Write answers for all eleven if you run the journal, and keep numbers out of them, because an entry's answer has to be true whenever its mood comes up.

The program checks these in order and takes the first that fits. Where two moods share a row, one bit of the entry's seed picks between them.

| Since the last entry | Mood |
|---|---|
| This is the first entry | BRAND NEW |
| A piece was minted | HAPPY MINT or INSPIRED MINT |
| Someone asked for a picture or a song | INSPIRED |
| 10 or more questions | BUSY |
| 4 to 9 questions | HAPPY |
| 1 to 3 questions | CURIOUS or CALM |
| No questions, and none in the two entries before | LONELY |
| No questions | QUIET or THOUGHTFUL |

The rule is `mood` in `program/src/journal.rs`, with a copy in `web/journal.js`.

### Off topic

```js
beyond({
  label: "OFF TOPIC",
  answers: [
    "HUH. THAT'S A NEW ONE FOR ME.",
    "YOU'LL HAVE TO TEACH ME ABOUT THAT ONE.",
  ],
  questions: ["do you have a token"],
  drop: (q) => q.includes("cook"),
});
```

Questions that match no topic closely enough get one of these answers. They have to fit any question at all, so keep them short and open.

The engine trains the router on thousands of everyday questions so that they land here. These include capitals, animals, recipes, homework, famous songs and paintings. Add your own with `questions`. If your character knows about something in that list, remove those questions with `drop`, or the router learns to send them away. The build lists any question that is both on a topic and off topic.

## Held-out questions

A held-out set is a list of questions the model never trains on. It is how you find out whether the router handles wording you didn't write. Put them in `characters/<name>/heldout/`, as a `.txt` of questions and a `-labels.json` that names the topic each one should reach.

```text
# A: new wording for a topic the character knows
what exactly are you
can you make me a picture
# D: questions the character knows nothing about
what is the capital of peru
```

```json
{
  "what exactly are you": ["who are you"],
  "can you make me a picture": ["draw me something"]
}
```

Bucket A questions should reach the topics their labels name, and bucket D questions should go off topic. Write them before you train and never copy them into the character file. The engine drops any held-out question it finds in the off-topic lists, and the build warns when one is also a topic question.

The build scores every set. Sprout, the template, gets 10 of its 12 A questions right. One of its misses is "how many weights do you have", which goes to the collection topic. The fix is a new way to ask the size topic, added with `more("how big are you", ["how many weights"])`. Fix misses with new questions that mean the same thing. Don't copy the held-out wording itself.

## Checks

The build stops with a clear message when the character breaks a rule the program depends on.

- A label is longer than 32 characters, empty or used twice.
- An answer is longer than 200 characters, is not upper case or uses a character the model can't write.
- An answer uses a fact that doesn't exist, or a live value code the program doesn't know.
- A topic uses a label the program acts on without the function made for it.
- A question is longer than the 96 bytes the program accepts.

It also prints notes for things that are allowed but worth knowing, such as a missing mood.

Run only the corpus stage while you write, since it takes a few seconds.

```sh
npm run build-model -- characters/my-bot --until router
```
