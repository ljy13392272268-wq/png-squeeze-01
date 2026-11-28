# png-squeeze-01 — what this entry does and what it measured

Two files of code: `main.ts` (PNG decode, form and filter search, assembly, self-check) and `deflate.ts`
(this entry's own DEFLATE encoder). Node 22 runs them as they are, built-ins only, no network, nothing read
outside `/input`, `/output` and the two environment variables the kit's starter also reads.

## Result on the practice set

Official checker (`program/scorer/checker/check.mjs`, run through `makefun grade-local`):

| id | theme | bytes | points |
|---|---|---|---|
| i001 | flat | 11,688 | 758.1 |
| i002 | rich | 48,248 | 749.2 |
| i003 | alpha | 96,693 | 735.9 |
| i004 | grey | 99,727 | 731.8 |
| i005 | flat | 15,101 | 794.1 |
| i006 | rich | 162,536 | 748.5 |
| i007 | alpha | 59,245 | 718.9 |
| i008 | grey | 23,443 | 750.3 |
| **total** | | | **748,351** |

- answered 8/8, every one decodes to exactly the input's RGBA.
- house baseline fixed-paeth 1.0.0 on the same set: **420,399**. This entry is **+78%**, +327,952 points.
- wall time for the whole set of 8, measured twice: **32.5 s** and **31.7 s** (one CPU, node 22.23.4 — the same
  version and image the grader uses), against the 60 s wall.
- two executions, `diff -r` over the two output trees: **byte-identical**.
- `makefun grade-local --driver process`: `score 748351, answered 8, passed 1`, `L1 regrade reproduced byte for byte`.

## Where the bytes come from, in the order the program spends them

1. **Colour type first, filtering second.** The baseline writes RGBA for everything. This entry picks the form
   that holds the image exactly in the fewest bytes (`formsOf` in `main.ts`): a palette (colour type 3, `PLTE`,
   `tRNS` only for the colours that need alpha) when the image holds at most 256 distinct RGBA values; grey
   (type 0) when every pixel is grey, with a `tRNS` key when one colour is the only transparent one; grey+alpha
   (type 4) when grey but with a spread of alphas; RGB (type 2) or RGBA (type 6) otherwise. On the practice set
   that is palette for i001/i005, grey for i004/i008, RGB for i002/i006, RGBA for i003/i007 — the two alpha
   screenshots have a continuous alpha ramp, so no `tRNS` key fits and they stay RGBA.
2. **Several palette orders, not one.** For a palette, the order of `PLTE` decides how small the index stream
   compresses. Three orders are built — by pixel count, by luminance, and one from a local search that minimises
   the sum of neighbouring index differences (`adjacency`/`reorderByAdjacency`) — and the screening below picks.
   On i001 the three orders differ by 1.8% in the end, on i005 by 2.7%.
3. **Per-row filter search that includes "no filter".** `filtered` implements the five PNG filters plus four
   adaptive choosers (minimum sum of absolute differences, pairwise, entropy-free minimum-sum over 0/4, and a
   brute-force chooser that actually deflates every row under each filter with the preceding 32 KB as dictionary).
   Every form is tried with every chooser under zlib level 6 and the smallest wins. **Fixed filter 0 is in the
   candidate set on purpose**: on i002 the adaptive choosers all lose to leaving the rows unfiltered (60,731 /
   55,867 / 54,387 bytes for minsum / pairs / brute against 51,795 for filter 0), because the screenshot repeats
   whole rows and any filter breaks those long matches.
4. **This entry's own DEFLATE instead of zlib** (`deflate.ts`). zlib level 9 is the floor the baseline and every
   public tool start from; measured on the same filtered data, `libdeflate` level 12 is 9–12% smaller than zlib 9
   (i004 105,605 → 95,729; i001 12,358 → 10,880), which is what this encoder is for: hash-chain matching with a
   Pareto front of (length, distance) per position, a forward dynamic-programming optimal parse over a cost model
   that is re-estimated from the parse itself, length-limited canonical Huffman codes, and the best of four block
   granularities. It lands within 0.2–1.2% of libdeflate 12 on i002, i003 and i007 (4% on i004, whose noise-like background is
still the weakest image) at a fraction of its time.
5. **Everything is verified before it is written.** `encode` decodes its own output with its own decoder and
   compares every byte against the input; a mismatch falls back to zlib level 9, then to the plain RGBA form. A
   wrong pixel is worth 0 and an unanswered instance sinks the whole entry, so this gate runs on every image.

## Determinism and the wall

- No clock is read, no environment is used as a source of variation, and the work per image is fixed by the
  image's own bytes-per-pixel (`CHAIN` in `main.ts`), so two executions produce the same file.
- One whole-set ceiling of 6.0e9 matching steps (`Budget` in `deflate.ts`) is carried across the eight images:
  the practice set spends about 2.9e9, so a scored set has to be twice as hard to search before the cap is felt. It is a deterministic cap — a heavier set degrades in ratio, never in wall
  time — so the entry cannot time out because the scored set is harder to search.

## Tried, measured, and left out

- **Adaptive filters on the rich screenshots.** All of them lose to no filter at all (see 3 above); cost of the
  test: a full screening pass per chooser.
- **A per-row entropy chooser** (pick the filter whose row has the lowest order-0 entropy): never won on any of
  the eight, and cost ~2 s of screening. Removed.
- **Filter 3 (Average)** in the candidate set: never the best on any form; removed from both candidate lists.
- **Deeper chains.** 512 → 1024 buys 0.3% on i003 but 4.7% on i007 and 1.8% on i002; 1024 → 2048 buys 140 bytes
  on i001 and 159 on i004 for 1.5 s each; 4096 is inside the noise. The whole set at 1024 everywhere costs 41 s
  (score 756,928); the shipped setting trades 1.1% of the score for 9 s of wall.
- **Cutting the chain short on long matches** (`steps >= 64 && bestLen >= 128`): 23% faster, 1.6% bigger. Rejected.
- **zlib level 4 as the screening level**: 2 s faster and it misranks — on i005 it picked a brute-force filtered
  palette that ends at 16,234 bytes over the up0 form's 14,909. Level 6 ranks the same as level 9 and stays cheap.
- **zlib `memLevel` 9 and `Z_FILTERED`**: both slightly worse than `{level: 9, memLevel: 8}` on these screens.
- **Compressing each 32 KB segment independently** (to give every block its own statistics): 103,716 bytes on
  i004 against 99,544 for one stream, because matches stop at the segment boundary. Not pursued further.
- **Four-byte hashing** in the matcher: a masking bug made it match nothing at first; fixed back to a three-byte
  hash, which is also what the window needs.
- **More optimal-parse iterations** (4 instead of 2): 293 bytes on i004, 615 ms. Left at 2.

## Constraints this build keeps

Output PNGs are bit depth 8, not interlaced, colour type 0/2/3/4/6 only, chunks IHDR, PLTE (type 3 only), tRNS,
IDAT, IEND only, each CRC computed, one zlib stream in IDAT, every file far under 4 MiB (largest is 162,536
bytes). Peak RSS over a full run of the practice set: 338 MB of the 512 MB the sandbox gives it. The repository is a few tens of KB. The program runs as `node /bot/main.ts` with nothing installed.

Licence: MIT, to be committed as `LICENSE` by the entrant (not written by this change).
