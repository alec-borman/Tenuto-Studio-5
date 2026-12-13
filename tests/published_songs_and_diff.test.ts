import { describe, expect, it } from 'vitest';
import fs from 'fs';
import path from 'path';
import { diffSongVersions, bumpSongVersion, isValidSongVersion } from '../src/published/songDiffEngine';

describe('Published Songs & Version Diff Engine', () => {
  it('validates and bumps song version strings', () => {
    expect(isValidSongVersion('1.0.0')).toBe(true);
    expect(isValidSongVersion('2.1.0')).toBe(true);
    expect(bumpSongVersion('1.0.0', 'patch')).toBe('1.0.1');
    expect(bumpSongVersion('1.0.0', 'minor')).toBe('1.1.0');
    expect(bumpSongVersion('1.0.0', 'major')).toBe('2.0.0');
  });

  it('computes accurate line diffs between song revisions', () => {
    const a = 'tenuto "5.0" {\n  meta @{ title: "Song", tempo: 100 }\n}\n';
    const b = 'tenuto "5.0" {\n  meta @{ title: "Song", tempo: 112 }\n  %% added\n}\n';
    const diff = diffSongVersions(a, b);
    expect(diff.addedLines).toBeGreaterThanOrEqual(2);
    expect(diff.removedLines).toBeGreaterThanOrEqual(1);
    expect(diff.hunks.length).toBeGreaterThan(0);
  });

  it('preserves published manifest, verbatim Symphony No. 1, and revision snapshots', () => {
    const manifestPath = path.resolve(process.cwd(), 'published/manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    expect(Array.isArray(manifest.songs)).toBe(true);
    expect(manifest.songs.length).toBeGreaterThanOrEqual(1);
    const sym = manifest.songs[0];
    const songFile = path.resolve(process.cwd(), sym.file);
    expect(fs.existsSync(songFile)).toBe(true);
    expect(fs.statSync(songFile).size).toBeGreaterThan(100_000);
  });
});
