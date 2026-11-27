// diff-speed: a faster drop-in for makefun-diff 1.0.0.
//
// run(input) returns exactly what makefun-diff 1.0.0's diffPatch returns for
// { old, new }: the same patch text, as one string. The algorithm below is a
// from-scratch re-implementation of the rule in makefun-diff's header
// (lines cut after every \n; common prefix, then common suffix; between them
// Myers's greedy search with the deletion-wins tie-break, no edge pruning,
// every equal run followed as far as it goes; first path to both ends wins;
// patch with 3 lines of context, hunks merged at <= 6 kept lines apart, a
// bare final line written with a newline plus a "%" line).
//
// Speed comes from working on line ids, not strings, inside the search:
// every distinct line (its text plus whether it ends with \n) is mapped once
// to a small integer, so the hot loops compare Int32Array entries instead of
// strings and allocate nothing per (d, k) step. The search keeps the full V
// trace (one Int32Array per depth d) so the backtrack can replay the exact
// tie-break, and the patch is rendered from the original line parts.

const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

/** Split a text into its line parts; line i is parts[i] plus "\n", except a
 *  last part with no "\n" when the text does not end in one. The empty text
 *  has no lines; "\n" has one, an empty line. */
function tokenize(text) {
  const parts = text.split('\n');
  const last = parts.length - 1;
  const lineCount = parts[last] === '' ? last : parts.length;
  const endsNL = parts[last] === '';
  return { parts, lineCount, endsNL };
}

/** Map every line of both texts to an integer id. Two lines share an id
 *  exactly when they are the same code units, newline or its absence
 *  included: the id is 2 * base + (ends-with-newline ? 0 : 1), where base
 *  numbers each distinct part string. */
function lineIds(tokA, tokB) {
  const map = new Map();
  const fill = (tok) => {
    const ids = new Int32Array(tok.lineCount);
    const { parts, lineCount, endsNL } = tok;
    for (let i = 0; i < lineCount; i++) {
      const part = parts[i];
      let base = map.get(part);
      if (base === undefined) {
        base = map.size;
        map.set(part, base);
      }
      ids[i] = (base << 1) | (i === lineCount - 1 && !endsNL ? 1 : 0);
    }
    return ids;
  };
  return [fill(tokA), fill(tokB)];
}

/**
 * Myers's greedy search on the middle slices a[0..N), b[0..M), returning the
 * edit distance D, the winning diagonal k, and the V trace: trace[d] is an
 * Int32Array holding, at index k + d + 2, the old-lines consumed by the
 * furthest path of d edits on diagonal k after following its equal run
 * (-1 when no such path exists). Padded by 2 on each side so the two
 * predecessors of (d, k) are always in bounds: diagonal k - 1 at d - 1 sits
 * at index k + d, diagonal k + 1 at d - 1 at index k + d + 2.
 *
 * Tie-break (makefun-diff's, not jsdiff's): of the deletion candidate
 * (one old line past the k - 1 path) and the insertion candidate (the k + 1
 * path's old position), the one further into the old text wins, and the
 * deletion wins when both reach the same point. A move past either text's
 * end is no candidate, and no edge diagonal is pruned.
 */
function myers(a, b, N, M) {
  const trace = [];
  let v = new Int32Array(5).fill(-1);
  let x = 0;
  let y = 0;
  while (x < N && y < M && a[x] === b[y]) {
    x++;
    y++;
  }
  v[2] = x;
  trace.push(v);
  if (x === N && y === M) return { d: 0, k: 0, trace };
  for (let d = 1; d <= N + M; d++) {
    const prev = trace[d - 1];
    // Zero-filled; only the even slots are ever read, and every even slot the
    // next depth reads is written below (a path's reach, or -1 when the
    // diagonal has no path), with the two edge slots set explicitly.
    const cur = new Int32Array(2 * d + 5);
    cur[0] = -1;
    cur[2 * d + 4] = -1;
    let iDel = 0; // index of diagonal k - 1 at depth d - 1: k + d
    let iIns = 2; // index of diagonal k + 1 at depth d - 1: k + d + 2
    let iCur = 2; // index of diagonal k at depth d: k + d + 2
    for (let k = -d; k <= d; k += 2, iDel += 2, iIns += 2, iCur += 2) {
      const pxDel = prev[iDel];
      const pxIns = prev[iIns];
      const candDel = pxDel >= 0 && pxDel < N ? pxDel + 1 : -1;
      const candIns = pxIns >= 0 && pxIns - k <= M ? pxIns : -1;
      if (candDel < 0 && candIns < 0) {
        cur[iCur] = -1;
        continue;
      }
      let xx = candDel >= candIns ? candDel : candIns;
      let yy = xx - k;
      while (xx < N && yy < M && a[xx] === b[yy]) {
        xx++;
        yy++;
      }
      cur[iCur] = xx;
      if (xx === N && yy === M) {
        trace.push(cur);
        return { d, k, trace };
      }
    }
    trace.push(cur);
  }
  throw new Error('makefun-diff: the search ended without reaching both ends');
}

/**
 * Replay the search from its winning end back to the start, rebuilding the
 * edit script as runs of { kind, count }. At each depth the predecessor is
 * re-decided with the exact forward rule (deletion when it reaches at least
 * as far into the old text), and the kept run is the diagonal stretch
 * between the predecessor's step and the current point — never a walk back
 * while lines look equal, which could overshoot the step.
 */
function backtrackRuns(a, b, N, M, found) {
  const { d: D, k: kWin, trace } = found;
  const rev = []; // runs in reverse order: { kind, count }
  const push = (kind, count) => {
    if (count <= 0) return;
    const last = rev[rev.length - 1];
    if (last !== undefined && last.kind === kind) last.count += count;
    else rev.push({ kind, count });
  };
  let x = N;
  let y = M;
  let k = kWin;
  for (let d = D; d >= 1; d--) {
    const prev = trace[d - 1];
    const pxDel = prev[k + d];
    const pxIns = prev[k + d + 2];
    let candDel = -1;
    let candIns = -1;
    if (pxDel >= 0 && pxDel < N) candDel = pxDel + 1;
    if (pxIns >= 0 && pxIns - k <= M) candIns = pxIns;
    const del = candDel >= 0 && (candIns < 0 || candDel >= candIns);
    let px;
    let py;
    if (del) {
      px = pxDel;
      py = pxDel - (k - 1);
    } else {
      px = pxIns;
      py = pxIns - (k + 1);
    }
    const cx = del ? px + 1 : px;
    const cy = del ? py : py + 1;
    push(KEEP, x - cx);
    push(del ? DELETE : INSERT, 1);
    x = px;
    y = py;
    k = del ? k - 1 : k + 1;
  }
  push(KEEP, x);
  rev.reverse();
  return rev;
}

/** A line as the patch writes it: its op, the line, a newline, and "%" on a
 *  line of its own when the line had no newline. */
function written(op, parts, i, lineCount, endsNL) {
  const hasNL = i < lineCount - 1 || endsNL;
  return hasNL ? `${op}${parts[i]}\n` : `${op}${parts[i]}\n%\n`;
}

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const tokA = tokenize(input.old);
  const tokB = tokenize(input.new);
  const n = tokA.lineCount;
  const m = tokB.lineCount;
  const [aIds, bIds] = lineIds(tokA, tokB);

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && aIds[prefix] === bIds[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && aIds[n - 1 - suffix] === bIds[m - 1 - suffix]) suffix++;

  const midN = n - prefix - suffix;
  const midM = m - prefix - suffix;
  const runs = [];
  const pushRun = (kind, count) => {
    if (count <= 0) return;
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === kind) last.count += count;
    else runs.push({ kind, count });
  };
  if (prefix > 0) pushRun(KEEP, prefix);
  if (midN > 0 || midM > 0) {
    const found = myers(aIds.subarray(prefix, prefix + midN), bIds.subarray(prefix, prefix + midM), midN, midM);
    for (const r of backtrackRuns(aIds, bIds, midN, midM, found)) pushRun(r.kind, r.count);
  }
  if (suffix > 0) pushRun(KEEP, suffix);

  // The change runs: each a stretch of deletions and insertions between two
  // kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }

  // The hunks: change runs at most 2 * 3 kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * 3) h.push(c);
    else hunks.push([c]);
  }
  const out = [`makefun-diff/1 old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - 3);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(3, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written('=', tokA.parts, at, n, tokA.endsNL));
      for (let i = 0; i < c.dels; i++) out.push(written('-', tokA.parts, c.o + i, n, tokA.endsNL));
      for (let i = 0; i < c.ins; i++) out.push(written('+', tokB.parts, c.p + i, m, tokB.endsNL));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written('=', tokA.parts, at, n, tokA.endsNL));
  }
  return out.join('');
}
