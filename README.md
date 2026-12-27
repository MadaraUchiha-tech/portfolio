# My website

Software you can play with instead of reading about it. Every project has one room, and in every room there is one thing to break.

![The name Navjeet Singh in green liquid letters](public/preview.jpg)

| Room     | What you do                                                  | What runs behind it                                                                                                                                 |
| -------- | ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| The name | Tear it with the pointer; it grows back                      | A wave equation and a growing tissue on the graphics card (`src/hero`)                                                                              |
| Fumetti  | Tap whoever is speaking, then compare yourself with my model | A recorded meeting, its hand-made transcript, and what [Fumetti](https://github.com/MadaraUchiha-tech/fumetti) really heard (`src/table`)           |
| bhttp    | Turn one byte of a request                                   | The rules of [my C server](https://github.com/MadaraUchiha-tech/bhttp), rewritten in TypeScript and compared with the real one (`src/bhttp`)        |
| Quanta   | Drag two laws of physics                                     | [Quanta's](https://github.com/MadaraUchiha-tech/quanta) field equation; the words beside it come from measuring the field (`src/rooms/universe.ts`) |
| Clawback | Find four overcharged lines                                  | The sample invoice of [Clawback](https://github.com/MadaraUchiha-tech/clawback), with the line positions its reader found                           |
| CareSlot | Book one appointment as 20 people                            | A simulation of [the bug and its fix](https://github.com/MadaraUchiha-tech/devsecops-python/commit/ad24f79) (`src/rooms/race.ts`)                   |
| Twokey   | Hold two keys                                                | [The rule](https://github.com/MadaraUchiha-tech/twokey) that one person is not enough                                                               |

No framework. No tracking, no cookies, no requests to anybody else.

## Run it

Node.js 22.12 or newer.

```sh
npm install
npm run dev        # http://localhost:5310
npm test           # unit tests
npm run build && npm run e2e   # the finished page in Chrome
```

## Tools

- `tools/bhttp-differential.ts` sends thousands of broken requests to the real C server and to the version on this page, and compares every byte of the answers.
- `tools/make-table.ts` cuts the meeting and works out who really spoke.
- `tools/record.ts` records the moving pictures on [my GitHub profile](https://github.com/MadaraUchiha-tech) from the running page.
- `tools/headings.ts` draws the headings there.

## About the numbers

The meeting in the first room is 36 seconds of a recording that Fumetti's model was not trained on. I picked it for its pictures and its lively talk, before Fumetti had seen it, and ran Fumetti on it once. The percentages at the end of a round are for these 36 seconds only; the figures in the text come from the [full test](https://github.com/MadaraUchiha-tech/fumetti).

## Credits

The meeting is from the [AMI Meeting Corpus](https://groups.inf.ed.ac.uk/ami/corpus/), used under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/); the page colours it. The typefaces are Boldonse, Schibsted Grotesk and Martian Mono, all under the SIL Open Font License. My own code is under the [MIT License](LICENSE).
