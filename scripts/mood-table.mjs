// Writes the mood rule's answers for a grid of inputs, for program/tests/mood.rs to check the program against.
// usage: node scripts/mood-table.mjs > program/tests/mood-table.txt
import { moodOf } from "../web/journal.js";
const rows = [];
for (const opened of [0, 1, 7])
  for (const questions of [0, 1, 3, 4, 9, 10, 250])
    for (const art of [0, 1, 5])
      for (const quiet of [0, 1, 2, 3, 255])
        for (const minted of [0, 1, 3])
          for (const c of [0, 1]) rows.push([opened, questions, art, quiet, minted, c, moodOf(opened, questions, art, quiet, minted, c)].join(" "));
process.stdout.write(rows.join("\n") + "\n");
