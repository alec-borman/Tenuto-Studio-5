#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const PUBLISHED_DIR = path.join(ROOT_DIR, 'published');
const MANIFEST_PATH = path.join(PUBLISHED_DIR, 'manifest.json');

function bumpVersion(current, bump = 'patch') {
  const m = String(current || '').trim().match(/^(\d+)\.(\d+)\.(\d+)$/);
  if (!m) return '1.0.0';
  const [maj, min, pat] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (bump === 'major') return `${maj + 1}.0.0`;
  if (bump === 'minor') return `${maj}.${min + 1}.0`;
  return `${maj}.${min}.${pat + 1}`;
}

function countMeasures(source) {
  const matches = [...source.matchAll(/^\s*measure\s+(\d+)\b/gm)];
  if (matches.length === 0) return 0;
  return Math.max(...matches.map((m) => Number(m[1])));
}

function buildSectionLookup(lines) {
  const lookup = new Array(lines.length).fill('Header');
  let active = 'Header';
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    const mm = trimmed.match(/^measure\s+(\d+)\b/i);
    if (mm) active = `measure ${mm[1]}`;
    else {
      const mac = trimmed.match(/^macro\s+([a-zA-Z0-9_]+)\b/i);
      if (mac) active = `macro ${mac[1]}`;
      else {
        const dm = trimmed.match(/^(?:def|return|group)\s+([a-zA-Z0-9_]+)\b/i);
        if (dm) active = `def ${dm[1]}`;
      }
    }
    lookup[i] = active;
  }
  return lookup;
}

const MAX_MYERS_CELL_SUM = 1200;

function computeLongestIncreasingAnchors(pairs) {
  if (pairs.length === 0) return [];
  const tailsIdx = [];
  const prevIdx = new Int32Array(pairs.length).fill(-1);
  for (let i = 0; i < pairs.length; i++) {
    const bi = pairs[i].bi;
    let lo = 0;
    let hi = tailsIdx.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (pairs[tailsIdx[mid]].bi < bi) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) prevIdx[i] = tailsIdx[lo - 1];
    if (lo === tailsIdx.length) tailsIdx.push(i);
    else tailsIdx[lo] = i;
  }
  const result = [];
  let curr = tailsIdx[tailsIdx.length - 1];
  while (curr !== -1) {
    result.push(pairs[curr]);
    curr = prevIdx[curr];
  }
  result.reverse();
  return result;
}

function runBoundedMyers(oldLines, aStart, n, newLines, bStart, m, edits) {
  const max = n + m;
  const v = new Int32Array(2 * max + 1);
  const trace = [];
  const offset = max;
  let found = false;
  for (let d = 0; d <= max; d++) {
    trace.push(new Int32Array(v));
    for (let k = -d; k <= d; k += 2) {
      const kIdx = k + offset;
      const xStart =
        k === -d || (k !== d && v[kIdx - 1] < v[kIdx + 1]) ? v[kIdx + 1] : v[kIdx - 1] + 1;
      let x = xStart;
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

  const midOps = [];
  let x = n;
  let y = m;
  for (let d = trace.length - 1; d >= 0; d--) {
    const prevV = trace[d];
    const k = x - y;
    const kIdx = k + offset;
    const prevK =
      k === -d || (k !== d && prevV[kIdx - 1] < prevV[kIdx + 1]) ? k + 1 : k - 1;
    const prevX = prevV[prevK + offset];
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      x--;
      y--;
      midOps.push({ type: 'equal', oldIdx: aStart + x, newIdx: bStart + y, text: oldLines[aStart + x] });
    }
    if (d > 0) {
      if (x === prevX) {
        y--;
        midOps.push({ type: 'insert', oldIdx: -1, newIdx: bStart + y, text: newLines[bStart + y] });
      } else {
        x--;
        midOps.push({ type: 'delete', oldIdx: aStart + x, newIdx: -1, text: oldLines[aStart + x] });
      }
    }
  }
  for (let i = midOps.length - 1; i >= 0; i--) {
    edits.push(midOps[i]);
  }
}

function diffSlice(oldLines, aStart, aEnd, newLines, bStart, bEnd, edits, depth = 0) {
  while (aStart < aEnd && bStart < bEnd && oldLines[aStart] === newLines[bStart]) {
    edits.push({ type: 'equal', oldIdx: aStart, newIdx: bStart, text: oldLines[aStart] });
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
      edits.push({ type: 'insert', oldIdx: -1, newIdx: j, text: newLines[j] });
    }
  } else if (m === 0 && n > 0) {
    for (let i = aStart; i < aMidEnd; i++) {
      edits.push({ type: 'delete', oldIdx: i, newIdx: -1, text: oldLines[i] });
    }
  } else if (n > 0 && m > 0) {
    if (n + m <= MAX_MYERS_CELL_SUM) {
      runBoundedMyers(oldLines, aStart, n, newLines, bStart, m, edits);
    } else {
      let anchors = [];
      if (depth < 24) {
        const aUnique = new Map();
        for (let i = aStart; i < aMidEnd; i++) {
          const line = oldLines[i];
          if (line.trim().length === 0) continue;
          aUnique.set(line, aUnique.has(line) ? -1 : i);
        }
        const bUnique = new Map();
        for (let j = bStart; j < bMidEnd; j++) {
          const line = newLines[j];
          const ai = aUnique.get(line);
          if (ai === undefined || ai < 0) continue;
          bUnique.set(line, bUnique.has(line) ? -1 : j);
        }
        const pairs = [];
        for (const [line, ai] of aUnique.entries()) {
          if (ai < 0) continue;
          const bi = bUnique.get(line);
          if (bi !== undefined && bi >= 0) pairs.push({ ai, bi });
        }
        anchors = computeLongestIncreasingAnchors(pairs);
      }

      if (anchors.length === 0) {
        for (let i = aStart; i < aMidEnd; i++) {
          edits.push({ type: 'delete', oldIdx: i, newIdx: -1, text: oldLines[i] });
        }
        for (let j = bStart; j < bMidEnd; j++) {
          edits.push({ type: 'insert', oldIdx: -1, newIdx: j, text: newLines[j] });
        }
      } else {
        let curA = aStart;
        let curB = bStart;
        for (const anchor of anchors) {
          diffSlice(oldLines, curA, anchor.ai, newLines, curB, anchor.bi, edits, depth + 1);
          edits.push({ type: 'equal', oldIdx: anchor.ai, newIdx: anchor.bi, text: oldLines[anchor.ai] });
          curA = anchor.ai + 1;
          curB = anchor.bi + 1;
        }
        diffSlice(oldLines, curA, aMidEnd, newLines, curB, bMidEnd, edits, depth + 1);
      }
    }
  }

  for (let s = 0; s < suffixLen; s++) {
    const oi = aMidEnd + s;
    const ni = bMidEnd + s;
    edits.push({ type: 'equal', oldIdx: oi, newIdx: ni, text: oldLines[oi] });
  }
}

function unifiedMyersDiff(oldText, newText, oldLabel, newLabel, contextRadius = 3) {
  const normOld = oldText.replace(/\r\n?/g, '\n');
  const normNew = newText.replace(/\r\n?/g, '\n');
  if (normOld === normNew) return null;

  const oldLines = normOld.split('\n');
  const newLines = normNew.split('\n');
  const oldSections = buildSectionLookup(oldLines);
  const newSections = buildSectionLookup(newLines);

  const edits = [];
  diffSlice(oldLines, 0, oldLines.length, newLines, 0, newLines.length, edits, 0);

  const changeIndices = [];
  for (let i = 0; i < edits.length; i++) {
    if (edits[i].type !== 'equal') changeIndices.push(i);
  }

  const out = [`--- ${oldLabel}`, `+++ ${newLabel}`];
  let idx = 0;
  while (idx < changeIndices.length) {
    const first = changeIndices[idx];
    let last = first;
    while (idx + 1 < changeIndices.length && changeIndices[idx + 1] <= last + contextRadius * 2 + 1) {
      idx++;
      last = changeIndices[idx];
    }
    idx++;

    const sliceStart = Math.max(0, first - contextRadius);
    const sliceEnd = Math.min(edits.length - 1, last + contextRadius);
    let oldStart = 0;
    let newStart = 0;
    let oldCount = 0;
    let newCount = 0;
    let headerCtx = 'Score';
    const body = [];

    for (let k = sliceStart; k <= sliceEnd; k++) {
      const op = edits[k];
      const sec = op.type === 'insert' ? newSections[op.newIdx] : oldSections[op.oldIdx];
      if (k === first && sec) headerCtx = sec;
      if (op.type === 'equal') {
        if (oldStart === 0) oldStart = op.oldIdx + 1;
        if (newStart === 0) newStart = op.newIdx + 1;
        oldCount++;
        newCount++;
        body.push(` ${op.text}`);
      } else if (op.type === 'delete') {
        if (oldStart === 0) oldStart = op.oldIdx + 1;
        oldCount++;
        body.push(`-${op.text}`);
      } else {
        if (newStart === 0) newStart = op.newIdx + 1;
        newCount++;
        body.push(`+${op.text}`);
      }
    }
    out.push(`@@ -${oldStart || 1},${oldCount} +${newStart || 1},${newCount} @@ ${headerCtx}`);
    out.push(...body);
  }
  return out.join('\n');
}

function loadManifest() {
  if (!fs.existsSync(MANIFEST_PATH)) {
    return { schemaVersion: 1, songs: [] };
  }
  return JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf-8'));
}

function saveManifest(manifest) {
  fs.writeFileSync(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`, 'utf-8');
}

const [, , command, slugArg, arg2, ...restArgs] = process.argv;
const today = new Date().toISOString().slice(0, 10);

if (!command || !['diff', 'update', 'publish', 'list'].includes(command)) {
  console.log(
    [
      'Tenuto Published Songs Version Manager',
      'Usage:',
      '  npm run songs:list',
      '  npm run songs:diff -- <song-id> [fromVersion] [toVersion]',
      '  npm run songs:update -- <song-id> [patch|minor|major] [notes]',
      '  npm run songs:publish -- <song-id> "<Title>" [notes]',
    ].join('\n')
  );
  process.exit(0);
}

const manifest = loadManifest();

if (command === 'list') {
  for (const s of manifest.songs) {
    console.log(`${s.id}  v${s.version}  (${s.measures} measures)  -> ${s.file}`);
  }
  process.exit(0);
}

if (!slugArg) {
  console.error('Error: Please provide a <song-id> (e.g. symphony-no-1-in-d-minor).');
  process.exit(1);
}

if (command === 'publish') {
  const existing = manifest.songs.find((s) => s.id === slugArg);
  if (existing) {
    console.error(`Song "${slugArg}" is already published at v${existing.version}. Use songs:update instead.`);
    process.exit(1);
  }
  const relFile = `published/${slugArg}.txt`;
  const absFile = path.join(ROOT_DIR, relFile);
  if (!fs.existsSync(absFile)) {
    console.error(`Expected song file at ${relFile} before publishing.`);
    process.exit(1);
  }
  const content = fs.readFileSync(absFile, 'utf-8');
  const titleMatch = content.match(/title:\s*"([^"]+)"/);
  const title = arg2 || (titleMatch ? titleMatch[1] : slugArg);
  const notes = restArgs.join(' ').trim() || 'Initial publication.';
  const revRel = `published/revisions/${slugArg}/v1.0.0.txt`;
  const revAbs = path.join(ROOT_DIR, revRel);
  fs.mkdirSync(path.dirname(revAbs), { recursive: true });
  fs.writeFileSync(revAbs, content, 'utf-8');

  manifest.songs.push({
    id: slugArg,
    title,
    version: '1.0.0',
    file: relFile,
    genre: 'Composition',
    measures: countMeasures(content),
    createdAt: today,
    updatedAt: today,
    revisions: [
      {
        version: '1.0.0',
        file: revRel,
        updatedAt: today,
        notes,
      },
    ],
  });
  saveManifest(manifest);
  console.log(`Published "${title}" (${slugArg}) at v1.0.0`);
  process.exit(0);
}

const song = manifest.songs.find((s) => s.id === slugArg);
if (!song) {
  console.error(`Song "${slugArg}" not found in published/manifest.json.`);
  process.exit(1);
}

if (command === 'diff') {
  const fromVer = arg2;
  const toVer = restArgs[0];
  let oldText = '';
  let newText = '';
  let oldLabel = '';
  let newLabel = '';

  if (fromVer && toVer) {
    const revA = song.revisions.find((r) => r.version === fromVer.replace(/^v/, ''));
    const revB = song.revisions.find((r) => r.version === toVer.replace(/^v/, ''));
    if (!revA || !revB) {
      console.error(`Could not find both versions (${fromVer}, ${toVer}) for ${slugArg}.`);
      process.exit(1);
    }
    oldText = fs.readFileSync(path.join(ROOT_DIR, revA.file), 'utf-8');
    newText = fs.readFileSync(path.join(ROOT_DIR, revB.file), 'utf-8');
    oldLabel = `${slugArg}@v${revA.version}`;
    newLabel = `${slugArg}@v${revB.version}`;
  } else {
    const baseVer = fromVer
      ? song.revisions.find((r) => r.version === fromVer.replace(/^v/, ''))
      : song.revisions[song.revisions.length - 1];
    if (!baseVer) {
      console.error(`No baseline revision found for ${slugArg}.`);
      process.exit(1);
    }
    oldText = fs.readFileSync(path.join(ROOT_DIR, baseVer.file), 'utf-8');
    newText = fs.readFileSync(path.join(ROOT_DIR, song.file), 'utf-8');
    oldLabel = `${slugArg}@v${baseVer.version}`;
    newLabel = `${song.file} (working copy)`;
  }

  const diffOut = unifiedMyersDiff(oldText, newText, oldLabel, newLabel);
  if (!diffOut) {
    console.log(`No differences between ${oldLabel} and ${newLabel}.`);
  } else {
    console.log(diffOut);
  }
  process.exit(0);
}

if (command === 'update') {
  const bumpType = ['major', 'minor', 'patch'].includes(arg2) ? arg2 : 'patch';
  const notes =
    (['major', 'minor', 'patch'].includes(arg2) ? restArgs : [arg2, ...restArgs].filter(Boolean))
      .join(' ')
      .trim() || `Updated ${song.title}`;

  const latestRev = song.revisions[song.revisions.length - 1];
  const currentWorking = fs.readFileSync(path.join(ROOT_DIR, song.file), 'utf-8');
  const latestSnapshot = latestRev
    ? fs.readFileSync(path.join(ROOT_DIR, latestRev.file), 'utf-8')
    : '';

  if (currentWorking.replace(/\r\n?/g, '\n') === latestSnapshot.replace(/\r\n?/g, '\n')) {
    console.log(
      `${song.file} has no changes relative to v${song.version}; version remains v${song.version}.`
    );
    process.exit(0);
  }

  const nextVersion = bumpVersion(song.version, bumpType);
  const nextRevRel = `published/revisions/${song.id}/v${nextVersion}.txt`;
  const nextRevAbs = path.join(ROOT_DIR, nextRevRel);
  fs.mkdirSync(path.dirname(nextRevAbs), { recursive: true });
  fs.writeFileSync(nextRevAbs, currentWorking, 'utf-8');

  song.version = nextVersion;
  song.updatedAt = today;
  song.measures = countMeasures(currentWorking) || song.measures;
  song.revisions.push({
    version: nextVersion,
    file: nextRevRel,
    updatedAt: today,
    notes,
  });

  saveManifest(manifest);
  console.log(`Updated "${song.title}" -> v${nextVersion} (archived ${nextRevRel})`);
}
