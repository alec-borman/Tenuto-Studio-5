// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest';
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { DocumentParser } from '../src/parser/DocumentParser';
import { PUBLISHED_SONGS, getPublishedSongById } from '../src/published/publishedSongs';
import {
  isValidSongVersion,
  bumpSongVersion,
  diffSongVersions,
} from '../src/published/songDiffEngine';
import PublishedSongsModal from '../src/components/PublishedSongsModal';

const ROOT = path.resolve(__dirname, '..');
const MANIFEST_FILE = path.join(ROOT, 'published', 'manifest.json');
const SYMPHONY_FILE = path.join(ROOT, 'published', 'symphony-no-1-in-d-minor.txt');
const SYMPHONY_V1_FILE = path.join(
  ROOT,
  'published',
  'revisions',
  'symphony-no-1-in-d-minor',
  'v1.0.0.txt'
);
const SYMPHONY_V2_FILE = path.join(
  ROOT,
  'published',
  'revisions',
  'symphony-no-1-in-d-minor',
  'v2.0.0.txt'
);

describe('Published Songs Repository Section, Verbatim Symphony & Version Diffing', () => {
  beforeEach(() => {
    try {
      window.localStorage?.clear();
    } catch {
      // Ignore storage clear errors
    }
  });

  it('stores Symphony No. 1 in D Minor v2 verbatim as a .txt file with matching v2.0.0 snapshot while preserving v1.0.0', () => {
    expect(fs.existsSync(MANIFEST_FILE)).toBe(true);
    expect(fs.existsSync(SYMPHONY_FILE)).toBe(true);
    expect(fs.existsSync(SYMPHONY_V1_FILE)).toBe(true);
    expect(fs.existsSync(SYMPHONY_V2_FILE)).toBe(true);

    const verbatimTxt = fs.readFileSync(SYMPHONY_FILE, 'utf-8');
    const v1SnapshotTxt = fs.readFileSync(SYMPHONY_V1_FILE, 'utf-8');
    const v2SnapshotTxt = fs.readFileSync(SYMPHONY_V2_FILE, 'utf-8');
    expect(verbatimTxt).toBe(v2SnapshotTxt);
    expect(v1SnapshotTxt.trimEnd().split('\n').length).toBe(1928);

    const lines = verbatimTxt.trimEnd().split('\n');
    expect(lines.length).toBe(7956);
    expect(lines[0]).toBe('tenuto "6.0" {');
    expect(verbatimTxt).toContain('title: "Symphony No. 1 in D Minor"');
    expect(verbatimTxt).toContain('I. Introduction — Maestoso, pesante');
    expect(verbatimTxt).toContain('II. Nocturne — Adagio ma non troppo (G Minor)');
    expect(verbatimTxt).toContain('III. Scherzo — Molto vivace (D Minor)');
    expect(verbatimTxt).toContain('IV. Finale — Largo misterioso');
    expect(verbatimTxt).toContain('measure 816 {');
    expect(lines[lines.length - 1].trim()).toBe('}');
  });

  it('enforces valid semantic version numbers across published/manifest.json and PUBLISHED_SONGS', () => {
    const manifest = JSON.parse(fs.readFileSync(MANIFEST_FILE, 'utf-8'));
    expect(Array.isArray(manifest.songs)).toBe(true);
    expect(manifest.songs.length).toBeGreaterThanOrEqual(1);

    for (const song of manifest.songs) {
      expect(isValidSongVersion(song.version)).toBe(true);
      expect(song.file.endsWith('.txt')).toBe(true);
      expect(fs.existsSync(path.join(ROOT, song.file))).toBe(true);
      expect(song.revisions.length).toBeGreaterThanOrEqual(1);
      const latestRev = song.revisions[song.revisions.length - 1];
      expect(latestRev.version).toBe(song.version);
      expect(fs.existsSync(path.join(ROOT, latestRev.file))).toBe(true);
    }

    const symEntry = getPublishedSongById('symphony-no-1-in-d-minor');
    expect(symEntry).toBeDefined();
    expect(symEntry?.version).toBe('2.0.0');
    expect(symEntry?.measures).toBe(816);
    expect(symEntry?.revisions.map((r) => r.version)).toEqual(['1.0.0', '2.0.0']);
    expect(symEntry?.code.trimEnd().split('\n').length).toBe(7956);
    expect(PUBLISHED_SONGS.length).toBe(manifest.songs.length);
  });

  it('compiles the verbatim 816-measure through-composed Symphony No. 1 in D Minor v2 cleanly', () => {
    const verbatimTxt = fs.readFileSync(SYMPHONY_FILE, 'utf-8');
    const parser = new DocumentParser();
    const compiled = parser.compile(verbatimTxt);

    const errors = compiled.diagnostics.filter((d) => d.severity === 'error');
    expect(errors).toEqual([]);
    expect(compiled.meta.title).toBe('Symphony No. 1 in D Minor');
    expect(compiled.defs.length).toBe(16); // 15 orchestral instruments + 1 hall_bus return
    expect(compiled.locators.length).toBe(27);
    expect(compiled.events.length).toBeGreaterThan(20000);

    const maxMeasure = compiled.events.reduce(
      (acc, ev) => Math.max(acc, ev.measureNumber || 0),
      0
    );
    expect(maxMeasure).toBe(816);
  });

  it('bumps semantic versions accurately and computes measure-aware diffs including v1.0.0 vs v2.0.0 quickly', () => {
    expect(isValidSongVersion('2.0.0')).toBe(true);
    expect(isValidSongVersion('v2.0')).toBe(false);
    expect(bumpSongVersion('1.0.0', 'patch')).toBe('1.0.1');
    expect(bumpSongVersion('1.0.1', 'minor')).toBe('1.1.0');
    expect(bumpSongVersion('1.0.0', 'major')).toBe('2.0.0');

    const v1Txt = fs.readFileSync(SYMPHONY_V1_FILE, 'utf-8');
    const verbatimTxt = fs.readFileSync(SYMPHONY_FILE, 'utf-8');
    const identicalDiff = diffSongVersions(verbatimTxt, verbatimTxt);
    expect(identicalDiff.hasChanges).toBe(false);
    expect(identicalDiff.hunks.length).toBe(0);

    const t0 = performance.now();
    const v1ToV2Diff = diffSongVersions(v1Txt, verbatimTxt, {
      oldLabel: 'symphony@v1.0.0',
      newLabel: 'symphony@v2.0.0',
    });
    const elapsedMs = performance.now() - t0;
    expect(v1ToV2Diff.hasChanges).toBe(true);
    expect(v1ToV2Diff.addedLines).toBeGreaterThan(5000);
    expect(v1ToV2Diff.changedMeasures.length).toBeGreaterThan(100);
    expect(elapsedMs).toBeLessThan(350);

    const updatedTxt = verbatimTxt.replace(
      'ob:   d5:4.p.legato f5:4..mp.legato.vib e5:8.p.legato d5:4.p.legato |',
      'ob:   d5:4.p.legato g5:4..mf.legato.vib f5:8.p.legato d5:4.p.legato |'
    );
    const diff = diffSongVersions(verbatimTxt, updatedTxt, {
      oldLabel: 'symphony@v2.0.0',
      newLabel: 'symphony@v2.0.1',
    });

    expect(diff.hasChanges).toBe(true);
    expect(diff.addedLines).toBe(1);
    expect(diff.removedLines).toBe(1);
    expect(diff.changedMeasures).toContain(9);
    expect(diff.unifiedDiffText).toContain('measure 9');
    expect(diff.unifiedDiffText).toContain(
      '-    ob:   d5:4.p.legato f5:4..mp.legato.vib e5:8.p.legato d5:4.p.legato |'
    );
    expect(diff.unifiedDiffText).toContain(
      '+    ob:   d5:4.p.legato g5:4..mf.legato.vib f5:8.p.legato d5:4.p.legato |'
    );
  });

  it('runs the CLI song-version-manager list and diff commands cleanly', () => {
    const cliPath = path.join(ROOT, 'scripts', 'song-version-manager.mjs');
    const listOut = execFileSync('node', [cliPath, 'list'], { encoding: 'utf-8' });
    expect(listOut).toContain('symphony-no-1-in-d-minor  v2.0.0  (816 measures)');

    const diffOut = execFileSync(
      'node',
      [cliPath, 'diff', 'symphony-no-1-in-d-minor'],
      { encoding: 'utf-8' }
    );
    expect(diffOut).toContain('No differences between symphony-no-1-in-d-minor@v2.0.0');

    const revDiffOut = execFileSync(
      'node',
      [cliPath, 'diff', 'symphony-no-1-in-d-minor', '1.0.0', '2.0.0'],
      { encoding: 'utf-8', maxBuffer: 20 * 1024 * 1024 }
    );
    expect(revDiffOut).toContain('--- symphony-no-1-in-d-minor@v1.0.0');
    expect(revDiffOut).toContain('+++ symphony-no-1-in-d-minor@v2.0.0');
  });

  it('renders PublishedSongsModal, previews measure diffs, and bumps the song version only when updated', () => {
    const symphony = getPublishedSongById('symphony-no-1-in-d-minor')!;
    let loadedCode = '';

    const { rerender } = render(
      React.createElement(PublishedSongsModal, {
        isOpen: true,
        onClose: () => {},
        currentEditorCode: symphony.code,
        onLoadSong: (code: string) => {
          loadedCode = code;
        },
      })
    );

    expect(
      screen.getByTestId('published-song-version-symphony-no-1-in-d-minor').textContent
    ).toBe('v2.0.0');

    fireEvent.click(screen.getByTestId('load-published-song-btn'));
    expect(loadedCode).toBe(symphony.code);

    // Switch to Diff & Update Version tab with zero edits: commit button must be disabled
    fireEvent.click(screen.getByTestId('published-tab-diff'));
    const commitBtnUnchanged = screen.getByTestId(
      'commit-song-version-btn'
    ) as HTMLButtonElement;
    expect(commitBtnUnchanged.disabled).toBe(true);

    // Simulate editing measure 9 in the Studio editor
    const editedSymphony = symphony.code.replace(
      'ob:   d5:4.p.legato f5:4..mp.legato.vib e5:8.p.legato d5:4.p.legato |',
      'ob:   d5:4.p.legato g5:4..mf.legato.vib f5:8.p.legato d5:4.p.legato |'
    );
    rerender(
      React.createElement(PublishedSongsModal, {
        isOpen: true,
        onClose: () => {},
        currentEditorCode: editedSymphony,
        onLoadSong: () => {},
      })
    );

    expect(screen.getByTestId('song-diff-viewer').textContent).toContain('measure 9');
    const commitBtnChanged = screen.getByTestId(
      'commit-song-version-btn'
    ) as HTMLButtonElement;
    expect(commitBtnChanged.disabled).toBe(false);

    fireEvent.click(commitBtnChanged);
    expect(
      screen.getByTestId('published-song-version-symphony-no-1-in-d-minor').textContent
    ).toBe('v2.0.1');
  });
});
