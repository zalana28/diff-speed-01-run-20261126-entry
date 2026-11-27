# NOTES — diff-speed-01-run-20261126

## Approach

`run(input)` in `solve.js` is a from-scratch re-implementation of the rule in
makefun-diff 1.0.0's header, returning exactly its patch string:

- Lines are cut after every `\n` only (`\r` is part of the line); a last line
  with no `\n` is a line too. Two lines are equal only when the same code
  units, newline or its absence included.
- Common prefix kept, then common suffix of what is left; between them
  Myers's greedy search with makefun-diff's tie-break (deletion wins when
  deletion and insertion reach the same point; jsdiff takes the insertion's),
  no edge-diagonal pruning, every equal run followed as far as it goes, first
  path to both ends wins.
- Patch: `makefun-diff/1 old=N new=M hunks=H deleted=D inserted=I`, hunks
  `@ os ol ns nl`, `=`/`-`/`+` per line, deletions before insertions in each
  change run, up to 3 kept lines of context, runs at most 6 kept lines apart
  sharing a hunk; a bare final line is written with a newline plus a `%`
  line; identical texts give the header alone.

Speed comes from working on line ids, not strings, inside the search: every
distinct line (text + whether it ends with `\n`) is mapped once to a small
integer, so the hot loops compare `Int32Array` entries instead of strings
and allocate nothing per (d, k) step. The search keeps the full V trace (one
`Int32Array` per depth d, padded so both predecessors are always in bounds),
and the backtrack replays the exact forward tie-break from the stored trace —
it never walks back while lines merely look equal, which could overshoot the
edit step. The patch is rendered from the original line parts. Nothing is
cached from one case to the next: each `run()` builds a fresh line-id map and
a fresh trace.

Deliberately not used: a bidirectional / linear-space Myers. It would cut the
search's constant factor, but its middle-snake choice need not land on the
forward greedy's path, so it could change the tie-break on some input and
fail the identical-answers gate. The flat payout ($10 for 1st–10th) makes that
risk a bad trade against the ~3.5x already achieved.

`main.ts` is the standard harness driver (same contract as the baseline's):
`--no-incremental-marking` before importing `solve.js`, reads
`/input/cases.json`, answers each case alone with `run`, writes
`/output/answers.json`.

## Verification (all against the kit's vendored makefun-diff 1.0.0)

- Practice set: 4/4 answers byte-identical to `practice/reference/expected.json`.
- Fuzz, generator-drawn: 36 fresh full-size cases drawn with the kit's own
  generator (`diff-pairs.mjs` + a JS port of `rng.ts`) from 9 fresh seeds,
  4 cases each (covering CRLF cases and bare-ending variants) — 0 mismatches.
- Fuzz, small/adversarial: 4,016 cases (4,000 random texts of 0–40 lines over
  a tiny repeating alphabet with random edits, plus 16 edge cases: empty
  texts, identical texts, one side empty, `\r\n` mixes, lines differing only
  by a trailing `\r` or a missing final newline, single-line and
  all-identical/all-different texts, unicode) — 0 mismatches.
- Error parity: 9 malformed inputs (null, undefined, non-object, missing
  `old`/`new`, non-string sides) — mine and the baseline throw the identical
  `TypeError: makefun-diff: the input is { old, new }, two strings`.
- Driver: `main.ts` run twice on the practice set — outputs byte-identical,
  and both match the expected answers 4/4.
- No `.makefun/freshness.json` in the entry; no GitHub repo created, no
  bundle/check/submit run (parent does those).

## Timing

Local VM, Node v24.22.1 (harness pins Node 22; the code uses no
version-specific features). Steady state, 7 rounds, median CPU per case,
baseline measured beside mine in the same process:

| case | baseline CPU | this entry CPU | speedup |
| --- | --- | --- | --- |
| g-0001 | 464.5 ms | 135.6 ms | 3.42x |
| g-0002 | 519.6 ms | 139.8 ms | 3.72x |
| g-0003 | 435.2 ms | 125.9 ms | 3.46x |
| g-0004 | 420.1 ms | 125.3 ms | 3.35x |
| **set total** | **1839.4 ms** | **526.6 ms** | **3.49x** |

Wall-clock medians for the same runs: baseline 437.2 / 518.3 / 439.4 /
420.6 ms; this entry 119.8 / 121.4 / 104.2 / 108.6 ms. An earlier 7-round
run gave 3.36x, so the speedup is stable at ~3.4–3.5x, above the 2x target
and in line with the leaders' claimed 2–3.9x.

Phase split (20 runs): tokenize + line-id mapping ~15 ms/case, Myers search
~91 ms/case (78% of the time), backtrack ~1.5 ms/case, patch rendering
~6 ms/case. Edit distance D on the practice cases is 3,477–3,979, so the
search runs ~6–8M (d, k) steps per case; the trace peaks at ~16M Int32
entries (~64 MB) per case, inside the 1,024 MB limit.

Entry size: ~15 KB total, far under the 1 MiB cap.
