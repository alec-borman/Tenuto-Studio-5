export type VersionBumpType = 'major' | 'minor' | 'patch';

export interface DiffLine {
  type: 'context' | 'add' | 'remove';
  oldLineNumber: number | null;
  newLineNumber: number | null;
  content: string;
  sectionContext?: string;
}

export interface DiffHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  headerContext: string;
  lines: DiffLine[];
}

export interface SongDiffResult {
  hasChanges: boolean;
  addedLines: number;
  removedLines: number;
  changedMeasures: number[];
  changedMacros: string[];
  hunks: DiffHunk[];
  unifiedDiffText: string;
}

/**
 * Validates that a song version follows strict MAJOR.MINOR.PATCH semantic versioning.
 */
export function isValidSongVersion(version: string): boolean {
  return /^\d+\.\d+\.\d+$/.test((version || '').trim());
}

/**
 * Increments a song's semantic version number whenever the song is updated.
 */
export function bumpSongVersion(
  currentVersion: string,
  bump: VersionBumpType = 'patch'
): string {
  const match = (currentVersion || '').trim().match(/^(\d+)\.(\d+)\.(\d+)$/);
  if (!match) {
    return '1.0.0';
  }
  const major = parseInt(match[1], 10);
  const minor = parseInt(match[2], 10);
  const patch = parseInt(match[3], 10);

  if (bump === 'major') return `${major + 1}.0.0`;
  if (bump === 'minor') return `${major}.${minor + 1}.0`;
  return `${major}.${minor}.${patch + 1}`;
}

function buildSectionLookup(lines: string[]): string[] {
  const lookup: string[] = new Array(lines.length).fill('Header');
  let activeSection = 'Header';

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    const measureMatch = trimmed.match(/^measure\s+(\d+)\b/i);
    if (measureMatch) {
      activeSection = `measure ${measureMatch[1]}`;
    } else {
      const macroMatch = trimmed.match(/^macro\s+([a-zA-Z0-9_]+)\b/i);
      if (macroMatch) {
        activeSection = `macro ${macroMatch[1]}`;
      } else {
        const defMatch = trimmed.match(/^(?:def|return|group)\s+([a-zA-Z0-9_]+)\b/i);
        if (defMatch) {
          activeSection = `def ${defMatch[1]}`;
        }
      }
    }
    lookup[i] = activeSection;
  }

  return lookup;
}

interface RawEditOp {
  type: 'equal' | 'insert' | 'delete';
  oldIdx: number;
  newIdx: number;
  text: string;
}

const MAX_MYERS_CELL_SUM = 1200;

function computeLongestIncreasingAnchors(
  pairs: Array<{ ai: number; bi: number }>
): Array<{ ai: number; bi: number }> {
  if (pairs.length === 0) return [];
  const tailsIdx: number[] = [];
  const prevIdx = new Int32Array(pairs.length).fill(-1);

  for (let i = 0; i < pairs.length; i++) {
    const bi = pairs[i].bi;
    let lo = 0;
    let hi = tailsIdx.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (pairs[tailsIdx[mid]].bi < bi) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    if (lo > 0) {
      prevIdx[i] = tailsIdx[lo - 1];
    }
    if (lo === tailsIdx.length) {
      tailsIdx.push(i);
    } else {
      tailsIdx[lo] = i;
    }
  }

  const result: Array<{ ai: number; bi: number }> = [];
  let curr = tailsIdx[tailsIdx.length - 1];
  while (curr !== -1) {
    result.push(pairs[curr]);
    curr = prevIdx[curr];
  }
  result.reverse();
  return result;
}

function runBoundedMyers(
  oldLines: string[],
  aStart: number,
  n: number,
  newLines: string[],
  bStart: number,
  m: number,
  ops: RawEditOp[]
): void {
  const max = n + m;
  const v = new Int32Array(2 * max + 1);
  const trace: Int32Array[] = [];
  const offset = max;
  let found = false;

  for (let d = 0; d <= max; d++) {
    trace.push(new Int32Array(v));
    for (let k = -d; k <= d; k += 2) {
      const kIdx = k + offset;
      let x: number;
      if (k === -d || (k !== d && v[kIdx - 1] < v[kIdx + 1])) {
        x = v[kIdx + 1];
      } else {
        x = v[kIdx - 1] + 1;
      }
      let y = x - k;
      while (x < n && y < m && oldLines[aStart + x] === newLines[bStart + y]) {
        x++;
        y++;
      }
      v[kIdx] = x;
      if (x >= n && y >= m) {
        found = true;
        break;
      }
    }
    if (found) break;
  }

  const midOps: RawEditOp[] = [];
  let x = n;
  let y = m;
  for (let d = trace.length - 1; d >= 0; d--) {
    const prevV = trace[d];
    const k = x - y;
    const kIdx = k + offset;
    let prevK: number;
    if (k === -d || (k !== d && prevV[kIdx - 1] < prevV[kIdx + 1])) {
      prevK = k + 1;
    } else {
      prevK = k - 1;
    }
    const prevX = prevV[prevK + offset];
    const prevY = prevX - prevK;

    while (x > prevX && y > prevY) {
      x--;
      y--;
      midOps.push({
        type: 'equal',
        oldIdx: aStart + x,
        newIdx: bStart + y,
        text: oldLines[aStart + x],
      });
    }

    if (d > 0) {
      if (x === prevX) {
        y--;
        midOps.push({
          type: 'insert',
          oldIdx: -1,
          newIdx: bStart + y,
          text: newLines[bStart + y],
        });
      } else {
        x--;
        midOps.push({
          type: 'delete',
          oldIdx: aStart + x,
          newIdx: -1,
          text: oldLines[aStart + x],
        });
      }
    }
  }

  for (let i = midOps.length - 1; i >= 0; i--) {
    ops.push(midOps[i]);
  }
}

function diffSlice(
  oldLines: string[],
  aStart: number,
  aEnd: number,
  newLines: string[],
  bStart: number,
  bEnd: number,
  ops: RawEditOp[],
  depth = 0
): void {
  while (aStart < aEnd && bStart < bEnd && oldLines[aStart] === newLines[bStart]) {
    ops.push({ type: 'equal', oldIdx: aStart, newIdx: bStart, text: oldLines[aStart] });
    aStart++;
    bStart++;
  }

  let suffixLen = 0;
  while (
    aEnd - 1 - suffixLen >= aStart &&
    bEnd - 1 - suffixLen >= bStart &&
    oldLines[aEnd - 1 - suffixLen] === newLines[bEnd - 1 - suffixLen]
  ) {
    suffixLen++;
  }

  const aMidEnd = aEnd - suffixLen;
  const bMidEnd = bEnd - suffixLen;
  const n = aMidEnd - aStart;
  const m = bMidEnd - bStart;

  if (n === 0 && m > 0) {
    for (let j = bStart; j < bMidEnd; j++) {
      ops.push({ type: 'insert', oldIdx: -1, newIdx: j, text: newLines[j] });
    }
  } else if (m === 0 && n > 0) {
    for (let i = aStart; i < aMidEnd; i++) {
      ops.push({ type: 'delete', oldIdx: i, newIdx: -1, text: oldLines[i] });
    }
  } else if (n > 0 && m > 0) {
    if (n + m <= MAX_MYERS_CELL_SUM) {
      runBoundedMyers(oldLines, aStart, n, newLines, bStart, m, ops);
    } else {
      let anchors: Array<{ ai: number; bi: number }> = [];
      if (depth < 24) {
        const aUnique = new Map<string, number>();
        for (let i = aStart; i < aMidEnd; i++) {
          const line = oldLines[i];
          if (line.trim().length === 0) continue;
          aUnique.set(line, aUnique.has(line) ? -1 : i);
        }
        const bUnique = new Map<string, number>();
        for (let j = bStart; j < bMidEnd; j++) {
          const line = newLines[j];
          const ai = aUnique.get(line);
          if (ai === undefined || ai < 0) continue;
          bUnique.set(line, bUnique.has(line) ? -1 : j);
        }
        const pairs: Array<{ ai: number; bi: number }> = [];
        for (const [line, ai] of aUnique.entries()) {
          if (ai < 0) continue;
          const bi = bUnique.get(line);
          if (bi !== undefined && bi >= 0) {
            pairs.push({ ai, bi });
          }
        }
        anchors = computeLongestIncreasingAnchors(pairs);
      }

      if (anchors.length === 0) {
        for (let i = aStart; i < aMidEnd; i++) {
          ops.push({ type: 'delete', oldIdx: i, newIdx: -1, text: oldLines[i] });
        }
        for (let j = bStart; j < bMidEnd; j++) {
          ops.push({ type: 'insert', oldIdx: -1, newIdx: j, text: newLines[j] });
        }
      } else {
        let curA = aStart;
        let curB = bStart;
        for (const anchor of anchors) {
          diffSlice(oldLines, curA, anchor.ai, newLines, curB, anchor.bi, ops, depth + 1);
          ops.push({
            type: 'equal',
            oldIdx: anchor.ai,
            newIdx: anchor.bi,
            text: oldLines[anchor.ai],
          });
          curA = anchor.ai + 1;
          curB = anchor.bi + 1;
        }
        diffSlice(oldLines, curA, aMidEnd, newLines, curB, bMidEnd, ops, depth + 1);
      }
    }
  }

  for (let s = 0; s < suffixLen; s++) {
    const oi = aMidEnd + s;
    const ni = bMidEnd + s;
    ops.push({ type: 'equal', oldIdx: oi, newIdx: ni, text: oldLines[oi] });
  }
}

/**
 * Computes a line-by-line edit script using Patience unique-line anchor splitting + bounded Myers O(ND) diff.
 */
function computeLineEdits(oldLines: string[], newLines: string[]): RawEditOp[] {
  const ops: RawEditOp[] = [];
  diffSlice(oldLines, 0, oldLines.length, newLines, 0, newLines.length, ops, 0);
  return ops;
}

/**
 * Generates a measure-aware unified diff between two versions of a Tenuto song (.txt / .ten).
 */
export function diffSongVersions(
  oldSource: string,
  newSource: string,
  options: {
    oldLabel?: string;
    newLabel?: string;
    contextLines?: number;
  } = {}
): SongDiffResult {
  const normOld = (oldSource || '').replace(/\r\n?/g, '\n');
  const normNew = (newSource || '').replace(/\r\n?/g, '\n');

  if (normOld === normNew) {
    return {
      hasChanges: false,
      addedLines: 0,
      removedLines: 0,
      changedMeasures: [],
      changedMacros: [],
      hunks: [],
      unifiedDiffText: '',
    };
  }

  const oldLines = normOld.split('\n');
  const newLines = normNew.split('\n');
  const oldSections = buildSectionLookup(oldLines);
  const newSections = buildSectionLookup(newLines);

  const edits = computeLineEdits(oldLines, newLines);
  const contextRadius = options.contextLines ?? 3;

  let addedLines = 0;
  let removedLines = 0;
  const changedMeasureSet = new Set<number>();
  const changedMacroSet = new Set<string>();

  const changeIndices: number[] = [];
  for (let i = 0; i < edits.length; i++) {
    const op = edits[i];
    if (op.type !== 'equal') {
      changeIndices.push(i);
      if (op.type === 'insert') addedLines++;
      if (op.type === 'delete') removedLines++;

      const sec =
        op.type === 'insert'
          ? newSections[op.newIdx] || ''
          : oldSections[op.oldIdx] || '';
      const mMatch = sec.match(/^measure\s+(\d+)$/i);
      if (mMatch) changedMeasureSet.add(parseInt(mMatch[1], 10));
      const macMatch = sec.match(/^macro\s+([a-zA-Z0-9_]+)$/i);
      if (macMatch) changedMacroSet.add(macMatch[1]);
    }
  }

  const hunks: DiffHunk[] = [];
  let idx = 0;
  while (idx < changeIndices.length) {
    const firstChange = changeIndices[idx];
    let lastChange = firstChange;
    while (
      idx + 1 < changeIndices.length &&
      changeIndices[idx + 1] <= lastChange + contextRadius * 2 + 1
    ) {
      idx++;
      lastChange = changeIndices[idx];
    }
    idx++;

    const sliceStart = Math.max(0, firstChange - contextRadius);
    const sliceEnd = Math.min(edits.length - 1, lastChange + contextRadius);

    const hunkLines: DiffLine[] = [];
    let oldStart = 0;
    let newStart = 0;
    let oldCount = 0;
    let newCount = 0;
    let headerContext = 'Score';

    for (let k = sliceStart; k <= sliceEnd; k++) {
      const op = edits[k];
      const sec =
        op.type === 'insert'
          ? newSections[op.newIdx]
          : oldSections[op.oldIdx];
      if (k === firstChange && sec) {
        headerContext = sec;
      }

      if (op.type === 'equal') {
        if (oldStart === 0) oldStart = op.oldIdx + 1;
        if (newStart === 0) newStart = op.newIdx + 1;
        oldCount++;
        newCount++;
        hunkLines.push({
          type: 'context',
          oldLineNumber: op.oldIdx + 1,
          newLineNumber: op.newIdx + 1,
          content: op.text,
          sectionContext: sec,
        });
      } else if (op.type === 'delete') {
        if (oldStart === 0) oldStart = op.oldIdx + 1;
        oldCount++;
        hunkLines.push({
          type: 'remove',
          oldLineNumber: op.oldIdx + 1,
          newLineNumber: null,
          content: op.text,
          sectionContext: sec,
        });
      } else {
        if (newStart === 0) newStart = op.newIdx + 1;
        newCount++;
        hunkLines.push({
          type: 'add',
          oldLineNumber: null,
          newLineNumber: op.newIdx + 1,
          content: op.text,
          sectionContext: sec,
        });
      }
    }

    if (oldStart === 0) oldStart = 1;
    if (newStart === 0) newStart = 1;

    hunks.push({
      oldStart,
      oldLines: oldCount,
      newStart,
      newLines: newCount,
      headerContext,
      lines: hunkLines,
    });
  }

  const oldLabel = options.oldLabel || 'a/published';
  const newLabel = options.newLabel || 'b/published';
  const outLines: string[] = [`--- ${oldLabel}`, `+++ ${newLabel}`];

  for (const h of hunks) {
    outLines.push(
      `@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@ ${h.headerContext}`
    );
    for (const ln of h.lines) {
      const prefix = ln.type === 'add' ? '+' : ln.type === 'remove' ? '-' : ' ';
      outLines.push(`${prefix}${ln.content}`);
    }
  }

  return {
    hasChanges: true,
    addedLines,
    removedLines,
    changedMeasures: Array.from(changedMeasureSet).sort((a, b) => a - b),
    changedMacros: Array.from(changedMacroSet),
    hunks,
    unifiedDiffText: outLines.join('\n'),
  };
}
