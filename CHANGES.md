# png-squeeze-01 — fourth round: per-strip filters, and the wall re-measured on drawn sets

Two files of code, same shape as the third round: `main.ts` (PNG decode, form and filter search, assembly,
self-check) and `deflate.ts` (this entry's own DEFLATE encoder). Node 22 runs them as they are, built-ins
only, no network, nothing read outside `/input`, `/output` and the two environment variables the kit's
starter also reads.

The third round finished at 764,898 points in 28.7 s on its writer's machine. Its own notes said the
next points were getting expensive, and they were: the two knobs it had measured came back at +412 and
+13 points for seconds each. What did pay was a different axis — **choosing the
filter per strip of rows instead of once per image** — and a hard look at what that costs on sets that are
heavier than practice.

## Result on the practice set

Official checker (`program/scorer/checker/check.mjs`), against `practice/reference/manifest.json`:

| id | theme | bytes | round 3 bytes | points | round 3 points |
|---|---|---|---|---|---|
| i001 | flat | 11,125 | 11,125 | 785.8 | 785.8 |
| i002 | rich | 45,252 | 47,727 | 785.4 | 755.5 |
| i003 | alpha | 92,755 | 93,354 | 760.2 | 756.5 |
| i004 | grey | 97,959 | 97,959 | 742.4 | 742.4 |
| i005 | flat | 14,818 | 14,818 | 804.2 | 804.2 |
| i006 | rich | 158,251 | 158,251 | 764.0 | 764.0 |
| i007 | alpha | 56,587 | 57,090 | 746.5 | 741.3 |
| i008 | grey | 22,648 | 22,671 | 770.1 | 769.5 |
| **total** | | **499,395** | **502,995** | **769,830** | **764,898** |

- answered 8/8; every answer decodes back to exactly the input's RGBA (`exact` gates each one).
- **+4,932 points** (+0.64%), 3,600 bytes smaller over the eight.
- Four of the eight move. i002 is the whole story: **−2,475 bytes, +29.9 points**, because its desktop
  gradient and its file-manager window want different filters in different bands. i003 −599 (+3.7),
  i007 −503 (+5.2), i008 −23 (+0.6).
- i001, i004, i005, i006 are unchanged, byte for byte: nothing tried this round beat them, and the strip
  search is explicitly held off them (see the margin below).

## The wall

Whole set of 8, one process, `node 22.23.4`, pinned to one CPU (`taskset -c 0`), same machine as the
round-3 measurement:

| | this build | round 3 (same machine, same command) |
|---|---|---|
| runs | 44.0 / 44.4 / 44.5 / 44.9 s | 35.5 s |
| median | **44.4 s** | 35.5 s |
| peak RSS | 411 MB | 364–386 MB |

+8.9 s for +4,932 points. The round-3 notes measured 28.7 s on their machine for the 35.5 s here, so this
build is **≈36 s there**. By the ratio round 3 measured on the entrant's own machine (19.0 s wall for
round 3's 35.5 s here), this build is **≈24 s** there, against the 45 s that machine is allowed.

### What the wall does on sets that are not practice

This is the part that decides whether the +4,932 is real money or a timeout. The kit ships the generator,
so three more sets were drawn from random seeds (2026-11-29) and both builds were run on them, same
machine, same command:

| drawn set | bytes answered | round 3 | this build | round 3 wall | this build wall |
|---|---|---|---|---|---|
| set A | 1,349,991 | 741,217 | **741,957** | 48.0 s | 53.2 s |
| set B | 233,406 | 775,049 | **782,982** | 27.6 s | 32.8 s |
| set C | 1,207,116 | 763,022 | **764,369** | 43.8 s | 49.3 s |

- The gain holds on unseen sets: +740, +7,933, +1,347. It is smaller where the screens are photographic
  (set A), which is exactly where the strip search is gated off.
- The cost is a steady **+5.2 to +5.5 s**, whatever the set. Two sets are three times practice's bytes;
  the heaviest is 53.2 s here, ≈43 s on the round-3 writer's machine, against a 60 s wall. The ceiling
  that keeps it there is the zlib-9 stage and the strip search being *conditional* — see items 3 and 4.
- The third round's own 48.0 s on set A is not a coincidence: it spends 2.2e9 chain candidates and the
  cap binds. A fourth round's gains have to fit inside the same margin, and these do.

## What changed, and what each change is for

1. **A filter choice per strip of rows** (`filtered`, the `strip16` / `strip32` / `strip64` choosers) —
   *score*, the whole of this round's gain. The image is cut into strips of 16, 32 or 64 rows; for each
   strip the five PNG filters are tried, each strip deflated at zlib 5 with the previous 32 KB as
   dictionary, and the cheapest filter kept for that strip. One global choice has to compromise between a
   gradient desktop (wants `up`) and a text window (wants `none`); a per-strip choice does not.
   On its own, at three passes: i002 47,727 → 45,252, i007 57,090 → 56,587, i003 93,354 → 92,755.
2. **Three passes on every form, including the four-byte ones** (`PASSES` in `main.ts`) — *score*. Round 3
   used two passes on `bpp = 4` to buy wall time. The third pass is worth +599 bytes on i003 and is what
   makes the strip filter win there at all (at two passes, i003's strip16 stream is *larger* than the
   global filter's). Practice, round-3 code with three passes everywhere: 765,598 (+700) at 37.0 s.
3. **The strip search is skipped on photographic screens** (`STRIP_GATE = 16`) — *time*, and the reason
   this round is affordable. Strip candidates cost seconds on screens that are mostly noise and never win
   there. The cheap global pricing already tells the two apart, so strips are only priced when the best
   global candidate is under 1/16 of the raw sample size. Practice i002 4.8%, i003 2.5%, i007 1.4% (all
   searched); drawn set A's i003 12%, i007 15% (skipped — those two screens are what turns that set from
   66 s into 53 s).
4. **The zlib-9 re-pricing only runs when a strip is in the shortlist** (`pickFilter`) — *time, free*.
   zlib 5 has been seen to rank strip sizes wrongly (i007: z5 likes strip8, z9 correctly likes strip32),
   so the second stage is needed where strips are candidates; on a photographic image it is 1.6 s of
   zlib-9 for a decision that never changes. Single-byte forms keep it: that is what picks `none` over
   `up` on i008 (23 bytes).
5. **A strip has to beat the best global choice by 0.3%** (`STRIP_MARGIN = 0.997`) — *score*. The zlib-9
   proxy and this entry's own encoder agree on which strategy wins except when they are nearly tied, and
   there they disagree outright: on i006, zlib 9 puts `strip32` 0.28% *ahead* of `pairs`, and the real
   encoder writes 159,557 bytes with strip32 against 158,251 with `pairs` (0.8% behind). On i007, zlib 9
   has `strip32` 0.51% ahead and the encoder agrees (56,587 against 57,090). A 0.3% margin keeps
   the i006 case on the strategy round 3 already trusted and the i007 case on the strip. It is an empirical
   threshold, and the one number here that is fitted to the eight practice screens.
6. **The form screen no longer runs the brute chooser twice** (`screenForms`) — *time, free*. Round 3
   ranked the forms with a brute pass and then ran brute again on the winner inside the filter search.
   The form is now chosen on the cheap choosers alone and brute is spent once. Bytes unchanged, 0.7 s.
7. **A pass that inflates the stream by more than 0.5% ends the pass loop** (`REGRESS` in `deflate.ts`) —
   *time, free in practice*. The block cost model sometimes diverges instead of converging (i007's fourth
   pass is 1.9% *bigger* than its third, and the fifth and sixth never come back). Stopping there saves
   about 0.7 s on such images and can never cost bytes, because the shortest stream is the one kept.
8. **The stripes are drawn from buffers that survive the whole image** (`stripBuffers`) — *memory*: five
   256-row scratch buffers, allocated once per image and only when a strip chooser actually runs.

## What each knob costs, measured

Pass count, practice set, everything else shipped as-is:

| passes | score | wall here |
|---|---|---|
| 3 (shipped) | **769,830** | **44.4 s** |
| 5 | 771,010 | 52.8 s |

Five passes is +1,180 points and +8.4 s; on drawn set A it is 73 s, i.e. a timeout at the 60 s wall on a
machine no faster than this one. Rejected — a timeout scores nothing, and +1,180 is 0.15%.

Where the +8.9 s comes from, measured as three builds on this machine: **+1.5 s** for the third pass on
the four-byte forms (round-3 code, three passes everywhere: 37.0 s), **+9.3 s** for the strip search with
no gate (46.3 s), and **−1.9 s** for the gate plus the conditional zlib-9 stage, which lands at 44.4 s.
On drawn set A the account is smaller (+5.2 s against round 3) because the gate skips the strip work on
three of its four wide screens; without it that set takes 66 s here, i.e. it would not finish.

## Tried, measured, and left out

- **Five parse passes**: 771,010 (+1,180) at 52.8 s, and 73.0 s on drawn set A. The gain is real on
  practice (i006's fifth pass is 599 bytes better than its third) but it cannot be paid for inside the
  wall on a heavy set. Rejected on time, not on bytes.
- **Per-image pass counts**: i003 wants 5 (92,103 bytes, −652 against 3), i004 wants 5 (−259), i001/i005/
  i008 want 5 (−25/−17/−24), i002 and i007 are done after 2–3. Every rule that captured this was a rule
  keyed on the practice set's own images, and the wall cost on drawn sets is the same whether the rule is
  right or wrong. Rejected as overfitting.
- **A per-row order-0 entropy chooser (`ent0`) for i006**: 156,897 bytes against 158,251, +2.2 points.
  It is unreachable cheaply: zlib 5 and zlib 9 both rank `pairs` ahead of it (187,956/183,151 against
  188,209/183,361), so choosing it needs either a full extra encode (+5.9 s) or a colour-count rule
  (`> 65,536` colours) fitted to one image. Rejected.
- **Deeper chains**: three-byte forms 1536 on i002 — 45,201 bytes (−51, +0.6 points) for +2.0 s;
  four-byte 1536 on i007 — −56 bytes for +2.9 s, and +22 bytes *worse* on i003. Rejected.
- **`strip128` on i002**: 47,684 bytes, 2,432 worse than strip64. Longer strips lose the point of the
  exercise. Rejected.
- **A strip size chosen per 128-row super-block** (16/32/64 mixed through the image): 45,244 bytes on
  i002, 8 better than one global size for double the screening time. Rejected.
- **Pricing strip candidates at zlib 1 instead of 5**: i002 47,771, i007 59,033, i003 93,347 — the ranking
  collapses. Rejected.
- **A 1.8e9 candidate budget**: 761,337 on practice, 8,493 *below* round 3. The budget is spent
  first-come-first-served, so a lower cap starves the last images (i008 25,395 bytes against 22,648).
  Rejected.
- **Two passes on photographic screens** (a `NOISY_GATE` at 12× instead of 16×): drawn set A drops from
  53.2 s to 52.6 s and from 741,957 to 741,217. Not worth it: the wall margin is there, the bytes are not.
- **zlib-9 pricing on every form**: +2.6 s on drawn set A's i007, identical bytes. Rejected.
- Round 3's rejected list (fourth parse, six slots, four-slot fronts, brute on wide forms, `skipMin = 96`,
  hash changes) was not re-opened; nothing in this round changes those conditions.

## Determinism, budget, limits

- No clock is read, no environment variable is used as a source of variation, no file outside `/input`
  and `/output` is touched. The work per image is fixed by its bytes-per-pixel (`MATCH`), by `PASSES`, and
  by the two gates, which read only the image's own filtered sizes. Everything that varies between runs
  would have to come from the operating system's zlib, and it does not: two runs of the shipped files
  compared with `diff -r` are byte-identical (sha256 of the concatenated answers `65c74e97…`).
- One deterministic ceiling of **2.2e9 chain candidates** (`BUDGET`) is carried across the eight images,
  as in round 3. Practice spends 1.98e9 of it (round 3: 1.88e9 — the third pass re-parses but does not
  re-search, so the extra passes are wall time, not steps). If a graded set is harder, the matcher drops
  to 16 candidates a position from that point on: bytes are what it costs, never the wall.
- Every answer passes `exact` (decode the PNG, compare all RGBA bytes) before it is written; a mismatch
  falls back to zlib level 9 and then to the plain RGBA form. The eight answers are 11 KB to 158 KB, far
  under the 4 MiB per file; the three files here are 79 KB and the whole repository is 80 KB, far under 1 MiB.
- Same format constraints as before: bit depth 8, not interlaced, colour type 0/2/3/4/6, chunks IHDR,
  PLTE (type 3 only), tRNS, IDAT, IEND only, one zlib stream in IDAT, each CRC computed.
- Memory: 411 MB peak of the 512 MB the sandbox gives. The strip buffers add ~7 MB on the four-byte form.

Licence: MIT, `LICENSE` as committed by the entrant (not written by this change).

## How these numbers were taken

```
# score and per-image points: the kit's own checker against the practice manifest
MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=<out> node main.ts
node tools/score.mjs <out>          # calls program/scorer/checker/check.mjs points(), prints the table above

# wall: the same command under bash's `time`, pinned with `taskset -c 0`, four runs, warm page cache
# identical: diff -r <out1> <out2>, then sha256 over the concatenated answers
# memory: VmHWM of the process, polled while it runs

# drawn sets: the kit's own generator, three random seeds
MAKEFUN_INPUT_DIR=<seed dir> MAKEFUN_OUTPUT_DIR=<draw dir> node program/generator/draw.ts

# machine: 2 × Intel Xeon Platinum 8336C, Linux, node v22.23.4 (the version the grader states)
```

The kit was downloaded again on 2026-11-29 for these runs. Its gzip hash differs from the one quoted in
the round-3 handoff (`6448c38a…`); the server now serves it re-packed (`x-kit-tarball-sha256:
1fb76307c9…`, 19,656,243 bytes, 108,563,456 unpacked), and the contents are the same: round 3's code run
against this kit reproduces its 764,898 points and every per-image byte count exactly.
