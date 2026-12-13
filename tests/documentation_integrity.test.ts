import { describe, expect, it } from 'vitest';
import fs from 'fs';
import path from 'path';

const read = (rel: string) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');

describe('Documentation & Version Integrity', () => {
  it('keeps package.json, electron-builder.json, and docs synced at v5.7.6', () => {
    const pkg = JSON.parse(read('package.json'));
    const eb = JSON.parse(read('electron-builder.json'));
    const readme = read('README.md');
    const guide = read('Definitive Guide to Tenuto Composition.md');
    const grammar = read('TENUTO_GRAMMAR.md');
    const repomix = JSON.parse(read('repomix.config.json'));

    expect(pkg.version).toBe('5.7.6');
    expect(eb.extraMetadata?.version ?? pkg.version).toBe('5.7.6');
    expect(readme).toContain('TENUTO STUDIO 5');
    expect(readme).toContain('v5.7.6');
    expect(readme).toContain('TENUTO_GRAMMAR.md');
    expect(readme).toContain('repomix.config.json');
    expect(guide).toContain('v5.7.6');
    for (let i = 1; i <= 9; i++) {
      expect(guide).toContain(`Blueprint ${i}:`);
    }
    expect(grammar).toContain('v5.7.6');
    expect(repomix.ignore.customPatterns).toContain('public/assets/aistudio/**');
  });
});
