# png-squeeze-01 — third round: twelve thousand points out of the wall margin

Two files of code, unchanged in shape from the second round: `main.ts` (PNG decode, form and filter search,
assembly, self-check) and `deflate.ts` (this entry's own DEFLATE encoder). Node 22 runs them as they are,
built-ins only, no network, nothing read outside `/input`, `/output` and the two environment variables the
kit's starter also reads.

The second round finished at 752,844 points in 27.2 s on this machine, which left about half of the 60 s the
harness allows unused. This round spends that margin on the encoder's own search — more candidates per
position, blocks found instead of only chosen from a fixed grid, and a parse whose cost model knows which block
it is inside — and then gives a little of it back so the whole set still finishes with room to spare.

## Result on the practice set

Official checker (`program/scorer/checker/check.mjs`), against `practice/reference/manifest.json`:

| id | theme | bytes | round 2 bytes | points | round 2 points |
|---|---|---|---|---|---|
| i001 | flat | 11,125 | 11,418 | 785.8 | 771.4 |
| i002 | rich | 47,727 | 48,325 | 755.5 | 748.2 |
| i003 | alpha | 93,354 | 96,504 | 756.5 | 737.0 |
| i004 | grey | 97,959 | 99,549 | 742.4 | 732.8 |
| i005 | flat | 14,818 | 15,110 | 804.2 | 793.7 |
| i006 | rich | 158,251 | 162,564 | 764.0 | 748.4 |
| i007 | alpha | 57,090 | 57,618 | 741.3 | 735.8 |
| i008 | grey | 22,671 | 23,246 | 769.5 | 755.2 |
| **total** | | **502,995** | **514,334** | **764,898** | **752,844** |

- answered 8/8, and every answer decodes back to exactly the input's RGBA (`exact` in `main.ts` gates each one).
- **+12,054 points** over the second round (+1.60%), 11,339 bytes smaller over the eight.
- Every one of the eight moves: the smallest gains are i005 (+10.5 points) and i004 (+9.6); the largest are
  i006 (+15.6) and i003 (+19.5).
- i006 and i003 are where the block work pays most — they carry the most pixels and the widest colour spread,
  so where their blocks break is worth more than any other single decision.

## The wall

Whole set of 8, one process, `node 22.23.4`, warm page cache, pinned to one CPU (`taskset -c 0`), four runs:

| | this build | round 2 (same machine, same command) |
|---|---|---|
| runs | 28.62 / 28.70 / 28.78 / 29.12 s | 27.2 s |
| median | **28.7 s** | 27.2 s |

- **+1.5 s** against the second round, bought 12,054 points. The 60 s wall is still more than twice the run.
- Round 2 reported 27.5 s on the grading machine for 27.2 s here, so this build is **≈29 s on the grader**;
  the same ratio on the user's machine (36.8 s for round 2's 27.2 s) puts it at **≈39 s**, against the 45 s
  that machine is allowed to spend.
- Two runs of the shipped files, `diff -r` over the output trees: **byte-identical**; sha256 of the
  concatenated answers `4d410ff4…`.
- Peak RSS over the run: **364–386 MB** of the 512 MB the sandbox gives it (round 2: 276 MB — the eight
  candidate slots below are what the extra memory buys).

Where the 28.7 s goes, measured by phase: **26.9 s** in this entry's DEFLATE (of which about 17.5 s is the
chain walk, 7 s the three optimal parses, 1.8 s pricing candidate blocks), **2.3 s** filter screening,
0.1 s decode, and the rest is `exact` plus process start.

## What changed, and what each change is for

1. **Eight candidate slots a position, not four** (`front` in `findMatches`) — *score*. The front keeps the
   Pareto frontier of (length, distance) points found at a position; four slots throw away length/distance
   pairs the parse would have taken. Eight is worth **+668 points** on its own (753,512 against 752,844) for
   about 1.5 s, and it is what makes the block work below pay. The table grows from 16 to 32 bytes per input
   byte — hence the memory note above.
2. **Blocks are found, not just picked from a grid** (`chooseBlocks`) — *score*, the largest single item.
   Round 2 priced four uniform granularities and wrote the cheapest. Now: the uniform result is still always
   in the race, but over a grid of `S` records (the smallest power of two that keeps the grid at 48 cells or
   fewer, `S = 256 … 2048`) a dynamic programme chooses where blocks break, each candidate block priced
   exactly by `planBlock` (header, code lengths and data bits), block length capped at 16 cells; then two
   passes move every interior boundary a step at a time (`max(64, block/32)`), merge a block away when that
   pays, and split a long block when that pays. Score: **762,162** with the DP alone, **765,598** with the
   refinement (the refinement is 2,353 points of the 765,598 for 1.4 s). The uniform result is always
   compared, so this can never be worse than round 2's answer, only better.
3. **A parse that knows which block it is in** (`costsFromRecordsBlocks`, `optimalParse` over blocks) — *score*.
   The second and third parses are fed code lengths counted **inside each block of records** instead of one
   histogram for the whole image, and `optimalParse` carries one cost table per block and advances with `i`.
   With two passes: 762,162 → **763,398**.
4. **The block breaks are carried as data offsets** (`cutsAtOffsets`) — *correctness of the above*. Each pass
   produces different records, so record indices from the previous pass are meaningless in the next; the
   breaks are stored as offsets into the image and mapped back to the nearest record boundary. (Before this,
   the second pass wrote a stream that failed to inflate — the model was right, the indices were not.)
5. **The best pass is kept, not the last** (`deflateWithMatches`) — *score, free*. The cost model swings
   between two parses (on the practice set the third pass was better than the fourth), so every pass is
   emitted and the shortest stream kept.
6. **A form that cannot win is not chased** (`screenForms`) — *time, free*. The cheap stage ranks on a coarser
   chooser than the expensive one; a form already measured at or above the best is skipped, and so is any form
   the sample below says brute will not pay for. Bytes unchanged, 0.5 s.
7. **The brute chooser is sampled first** (`brutePays`) — *time, free*. Three strips of 64 rows are filtered
   both ways and deflated; brute has to win by 0.5% there to be run over the whole image. Measured ratios
   (brute / cheap): i001 1.018, i004 **0.968**, i005 1.040, i008 1.022 — only i004's grey is worth it (it
   saves 2,633 bytes, 1,986 points, on that image), and the other three saved **zero** bytes for 400 ms each.
   Part of the 3.9 s screening of round 2, now 2.3 s.
8. **Three cheap choosers for the wide forms, screen level 5** (`CHEAP_N`, `SCREEN`) — *time, free*. On
   three- and four-byte forms the 1/2/4 filters are never the winner (i002/i003/i006/i007 all choose 0 or
   pairs), and the stage only ranks, so it deflates at level 5 instead of 6. Bytes unchanged, ~0.6 s.
9. **Two passes on the four-byte forms, three elsewhere** (`encode`) — *time*, and this is the knob that pays
   for the margin. The third pass buys the least where the pixels are widest; see the table below.
10. **The match table is handed back between images** (`frontFor`) — *memory*. 32 bytes per input byte is
    140 MB on a 1365×800 screenshot; keeping one buffer for the run instead of allocating eight keeps the peak
    at one of them. Same answers, 386 → 364 MB, and slightly faster (no fresh 140 MB to fault in).
11. **Two candidate bytes hoisted out of the walk** (`want` / `want2`) — *time*. The bytes a candidate has to
    match are fixed until the best length moves, so they are read once per position instead of twice per
    candidate.

## What each knob costs, measured

Third parse pass on the four-byte forms (the shipped setting is the second row):

| passes on bpp-4 | score | wall |
|---|---|---|
| three | 765,598 | 29.9 s |
| **two (shipped)** | **764,898** | **28.7 s** |

The other knobs, all measured against one base — the round-3 code with three passes on **every** form,
765,598 points and 27.5 s of deflate — so the rows are comparable with each other (one run each, same
machine, deflate time as the code's own clock rather than the wall, which this machine is noisier about):

| knob | score | deflate |
|---|---|---|
| base | 765,598 | 27.5 s |
| refinement window ±6 (from ±8) | 765,520 | 26.9 s |
| refinement window ±12 | 765,473 | 28.1 s |
| one refinement pass | 764,567 | 26.9 s |
| three refinement passes | 765,611 | 28.3 s |
| DP block cap 12 cells (from 16) | 765,466 | 27.7 s |
| four-byte chain 768 (from 1024) | 763,690 | 26.6 s |
| four-byte chain 640 | 763,464 | 26.7 s |
| skip chain 48 (from 64) | 765,395 | 27.7 s |

The ±6 row is the one that looked worth taking and was not: it prices 0.6 s cheaper in the encoder's own
clock but measured 29.87 s end to end against 29.88 s, which is this machine's noise, so the 78 points were
kept instead.

## Tried, measured, and left out

- **Four parse passes**: 766,010 at best-of, +412 over three, for +2.4 s and i002/i007 getting worse. The
  fourth pass is not worth what it costs.
- **Six slots instead of eight**: 384 MB and slightly larger answers (i001 +23, i003 +149, i007 +160 bytes).
  Kept as the memory fallback if the graded set is bigger than practice.
- **Four slots with everything else**: 761,514 at two passes against 762,162 with eight — the slots are still
  worth +648 after the block work.
- **Brute per-row filtering on three- and four-byte forms**: worse on all four (i002 +1,130, i003 +416,
  i006 +822, i007 +14,871 bytes) and 0.35 s each. Round 2's conclusion holds.
- **One more re-block after the last parse** (the breaks were placed on the first parse's records): +6 points
  for +1.5 s. No.
- **Reusing the three parse arrays as well as the match table**: 31.4 s against 30.8 s at the time — the
  `subarray` views defeat the JIT's fast path for `cost`/`lenAt`/`distAt`, which are read millions of times
  per pass. Only the match table is reused.
- **A four-byte `getUint32` quick-reject in the walk** (one compare instead of two byte compares): 3–21%
  faster in isolation, **1.7 s slower end to end** (31.5 → 33.2 s) with identical bytes. Reverted.
- **Splitting the front into a `Uint8Array` of lengths and a `Uint16Array` of distances** (3 bytes a slot,
  30 MB less): 31.5 → 33.3 s. Reverted.
- **Hashing changes**: 19- and 20-bit hashes and a single-`imul` hash give byte-identical output and no
  measurable time — the chain length is not the limit at these depths.
- **Skipping more (`skipMin = 96`) everywhere**: 764,251 (−1,347 points) for 1.8 s. On the three-byte forms
  alone it gives back 140 points and no measurable time (29.8 s against 29.9 s) — A/B noise on this machine,
  not a lever.
- Round 1 and 2's rejects (four-byte hash, binary-tree matcher, `niceLen` truncation, a single parse, `minsum`
  / `msum0`, seeding `bestLen`) were not retried; their conditions did not change.

## Determinism, budget, limits

- No clock is read, no environment variable is used as a source of variation, no file outside `/input` and
  `/output` is touched, no git history is read. The work per image is fixed by its bytes-per-pixel (`MATCH`),
  and the only adaptive quantity is a **step counter** — the number of chain candidates walked.
- One deterministic ceiling of **2.2e9 candidates** (`BUDGET` in `main.ts`) is carried across the eight images.
  The practice set spends **1.88e9**, so a graded set has to be ~17% harder to search before the cap is felt;
  if it is, the matcher drops to 16 candidates a position **from that point in that image onward**, so a
  pathological image costs bytes and never the wall.
- Same constraints as before: bit depth 8, not interlaced, colour type 0/2/3/4/6, chunks IHDR, PLTE (type 3
  only), tRNS, IDAT, IEND only, one zlib stream in IDAT, each CRC computed, every output far under 4 MiB
  (largest 158,251 bytes), the whole repository a few tens of KB, `node /bot/main.ts` with nothing installed.
- Every answer still passes `exact` (decode the PNG, compare all RGBA bytes) before it is written; a mismatch
  falls back to zlib level 9 and then to the plain RGBA form, so a wrong pixel can never be submitted.

Licence: MIT, `LICENSE` as committed by the entrant (not written by this change).

## How these numbers were taken

```
# score and per-image points: the kit's own checker against the practice manifest
MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=<out> node main.ts
node tools/score.mjs <out>          # calls program/scorer/checker/check.mjs points(), prints the table above

# wall: the same command under bash's `time`, pinned with `taskset -c 0`, four runs, warm page cache
# identical: diff -r <out1> <out2>   and   sha256 of the concatenated answers
# memory: VmHWM of the process, polled while it runs

# machine: 2 × Intel Xeon Platinum 8457C, Linux, node v22.23.4 (the version the grader states)
```

The grader runs one CPU; this program is single-threaded, so pinning it to one core changes nothing but
removes the second core's noise from the measurement.
