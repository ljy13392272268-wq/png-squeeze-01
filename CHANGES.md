# png-squeeze-01 — second round: same bytes or fewer, less wall

Two files of code, unchanged in shape from the first round: `main.ts` (PNG decode, form and filter search,
assembly, self-check) and `deflate.ts` (this entry's own DEFLATE encoder). Node 22 runs them as they are,
built-ins only, no network, nothing read outside `/input`, `/output` and the two environment variables the
kit's starter also reads.

This revision keeps the first round's output quality and moves the work that produced it. Every change below
is either "faster for the same bytes" or "more bytes for the time it saves"; nothing changes what the format
can express.

## Result on the practice set

Official checker (`program/scorer/checker/check.mjs`), against `practice/reference/manifest.json`:

| id | theme | bytes | round 1 bytes | points | round 1 points |
|---|---|---|---|---|---|
| i001 | flat | 11,418 | 11,688 | 771.4 | 758.1 |
| i002 | rich | 48,325 | 48,248 | 748.2 | 749.2 |
| i003 | alpha | 96,504 | 96,693 | 737.0 | 735.9 |
| i004 | grey | 99,549 | 99,727 | 732.8 | 731.8 |
| i005 | flat | 15,110 | 15,101 | 793.7 | 794.1 |
| i006 | rich | 162,564 | 162,536 | 748.4 | 748.5 |
| i007 | alpha | 57,618 | 59,245 | 735.8 | 718.9 |
| i008 | grey | 23,246 | 23,443 | 755.2 | 750.3 |
| **total** | | | | **752,844** | **748,351** |

- answered 8/8, and every answer decodes back to exactly the input's RGBA (`exact` in `main.ts` gates each one).
- **+4,493 points** over the first round, and 2,347 bytes smaller over the eight.
- i007 is the one that moved the most (1,627 bytes, +16.9 points): four-byte samples now get a 1024-deep
  chain instead of 512. i002/i005/i006 give back 77/9/28 bytes to the skipping below — 169 of the 752,844,
  which is what the wall time costs at the other end.

## The wall

Whole set of 8, one process, `node 22.23.4`, warm page cache:

| | this build | round 1 (same machine, same command) |
|---|---|---|
| runs | 27.41 / 27.53 / 27.54 s | 38.20 / 38.22 s |
| median | **27.5 s** | 38.2 s |

- **−10.7 s, −28%**, at a score 4,493 points higher.
- The first round reported 32 s on the grading machine and 49.6 s on the user's machine for that same code;
  this machine measured that code at 38.2 s. Applying the same two ratios puts this build at **≈23 s** on the
  grader and **≈36 s** on the user's machine, against the 60 s wall.
- Ten executions, `diff -r` over the output trees (and a sha256 of the concatenated answers, `d1acb95d…`):
  **all byte-identical**.
- Peak RSS over the run: **276 MB** of the 512 MB the sandbox gives it (round 1: 338 MB).

Where the 38.2 s went, measured by phase on the first-round code: **7.9 s** filter screening, **22.5 s** chain
walks, **7.0 s** the two optimal-parse passes, **3.3 s** block emission, ~0.7 s everything else. The same
instrumentation on this build: **3.3 s / 17.7 s / 4.9 s / under 1 s**.

## What changed, and what each change is for

1. **Skip by match** (`findMatches`, `deflate.ts`) — *time*. A screenshot repeats whole rows, so once a match
   of `skipMin = 128` bytes is found, the next `len - 1` positions do not walk the chain again: they carry that
   match, one byte shorter and at the same distance per step, which is exactly the (length, distance) point the
   row repeat predicts. Every carried position is still inserted into the chain, and still gets a short
   `skipChain = 64` walk so nearer alternatives (cheaper distances for the parse) are not lost. This is where
   the wall time went: 85–92% of all positions on the practice set are carried, and they cost 21–33 candidates
   each instead of 300–900.
2. **A 16-bit delta chain** (`prevD`) — *time*. Each chain node stores its distance to the previous node in a
   `Uint16Array` instead of its absolute position in an `Int32Array`, halving the structure the walk chases
   (7.4 MB instead of 14.7 MB on a 3.7 MB image). Same matches, ~5% less time. A delta over 65535 is stored as
   0, which ends the walk — such a node is outside the window anyway.
3. **Chain depth by bytes-per-pixel** (`MATCH` in `main.ts`) — *score*. 1536 for one-byte samples (palette and
   grey, the cheapest per position and the ones where a byte is worth the most points), 1024 for four-byte,
   768 for three-byte. The first round used 512 everywhere; skipping is what pays for the deeper walks.
4. **Blocks are priced, then written once** (`planBlock` / `emitBlock` / `bitsWith`) — *time*. The four block
   granularities used to be fully emitted and the smallest kept. Now each is priced from its own frequency
   pass (header, code-length RLE and data bits, exactly) and only the cheapest is emitted. Identical output,
   ~0.7 s less.
5. **Filter screening in two stages** (`screenForms`) — *time*. 7.9 s → 3.8 s. Every form is ranked on the
   three cheap choosers (no filter, `up0`, pairs); the per-row brute-force chooser, which deflates each row
   five times with the preceding 32 KB as a dictionary, then runs only on the winning form. Measured on i004,
   the ranking is unchanged by the cheap stage (grey 101,699 versus the best palette 102,696, and grey+brute
   wins either way), so the 0.7 s that chooser costs is spent once instead of three or four times.
   `minsum` and `msum0` left the candidate set: neither is ever the best on any of the eight, and both cost a
   deflate each.
6. **Parse cost tables** (`optimalParse`) — *time*. The length symbol's whole price (`lenCost`) and the
   distance's symbol price (`distCost`) are computed once per pass instead of per relaxation, and so is the
   end of each length symbol's range (`symEndTab`). Same arithmetic, identical output, **2.9 s** of the 30 s.
7. **A carried walk that cannot win is not run** — *time, free*. If the carried match already reaches
   `min(258, bytes left)`, no candidate can be longer, and the front only records longer matches, so the short
   walk is skipped. 0.9 s.
8. **The step budget is clamped inside an image** (`findMatches`) — *time safety*. See below.

## What that costs in points, measured

Chain depth against the finished code (one run each, same machine):

| bpp-3 / bpp-4 chain | score | wall |
|---|---|---|
| 768 / 1024 (shipped) | 752,844 | 26.7 s |
| 512 / 1024 | 752,226 | 26.3 s |
| 512 / 768 | 750,738 | 25.2 s |
| 384 / 512 | 748,914 | 23.8 s |

The shipped row takes the deepest setting that still leaves margin on the wall; the table is the knob if the
graded set turns out to be slower to search than practice.

## Tried, measured, and left out

- **One optimal-parse pass instead of two**: 738,331 (−14,513), 3.5 s faster. The second pass is the best
  purchase in the whole encoder; not touched.
- **Stopping a walk at `niceLen = 128`** (a match that long is good enough): 745,001 (−7,843) and *slower*
  than not stopping, because the shorter matches it settles for make the skip fire less. Rejected.
- **A four-byte hash** in the matcher: 745,881 (−2,470) for 1.6 s — the window loses the three-byte matches
  that only a three-byte hash finds. Rejected.
- **A binary-tree matcher** (bt4, LZMA-style, `tools/bt4.ts`): 40× fewer candidates but only "increasing
  length" improvements per position, which is not what the parse needs — i007 59,958 bytes against the chain's
  59,188 at the same wall, i002 50,273 against 48,191. Rejected.
- **Seeding `bestLen` from the previous position**: 725,966 (−22,385). The seeded entries occupy the front's
  four slots and suppress the shorter improvements the parse wants. Rejected.
- **A four-byte word gate in the chain walk** (one `getUint32` compare instead of two byte compares): the
  first version assumed four bytes had matched without checking, so every stream failed the exactness gate and
  fell back to zlib — 704,479 and 46 s. Not pursued further; the two-byte gate is correct and cheap.
- **Coarser blocks**: two granularities (`no split`, 16 KB) 749,934, one block 744,949 at the same wall.
  Block granularity is worth more than it costs.
- **Dropping the brute-force filter chooser**, or shrinking its 32 KB dictionary, or its zlib level: i004 goes
  from 99,727 to 100,640 / 99,957 / 100,172 bytes. Its 0.35 s is worth 12 points on that image alone.
- **zlib level 4 for the screening deflates**: misranks i005 in the first round's notes; not retried.

## Determinism, budget, limits

- No clock is read, no environment variable is used as a source of variation, no file outside `/input` and
  `/output` is touched. The work per image is fixed by its bytes-per-pixel (`MATCH`), and the only adaptive
  quantity is a **step counter** — the number of chain candidates the matcher has walked.
- One deterministic ceiling of **2.2e9 candidates** (`BUDGET` in `main.ts`) is carried across the eight images.
  The practice set spends 1.60e9, so a graded set has to be 37% harder to search before the cap is felt; if it
  is, the matcher drops to 16 candidates a position **from that point in that image onward** (a check inside
  the walk, not only between images), so a single pathological image cannot spend the whole run's allowance.
  A harder set therefore costs bytes and never the wall.
- Same constraints as before: bit depth 8, not interlaced, colour type 0/2/3/4/6, chunks IHDR, PLTE (type 3
  only), tRNS, IDAT, IEND only, one zlib stream in IDAT, each CRC computed, every output far under 4 MiB
  (largest 162,564 bytes), the whole repository a few tens of KB, `node /bot/main.ts` with nothing installed.
- Every answer still passes `exact` (decode the PNG, compare all RGBA bytes) before it is written; a mismatch
  falls back to zlib level 9 and then to the plain RGBA form, so a wrong pixel can never be submitted.

Licence: MIT, `LICENSE` as committed by the entrant (not written by this change).

## How these numbers were taken

```
# score and per-image points: the kit's own checker against the practice manifest
MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=<out> node main.ts
node tools/score.mjs <out>          # calls program/scorer/checker/check.mjs points(), prints the table above

# wall: same command under `date +%s%N` around it, three runs, warm page cache
# identical: diff -r <out1> <out2>   and   sha256 of the concatenated answers

# machine: 2 × Intel Xeon Platinum 8457C, Linux, node v22.23.4 (the version the grader states)
```

The grader runs one CPU; this program is single-threaded, so the second core only hosts the shell. The same
first-round files, run the same way on the same machine, are the 38.2 s column and the 748,351 row.
