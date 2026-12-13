import { describe, it, expect, beforeEach } from 'vitest';
import { IncrementalCompiler } from '../src/parser/IncrementalCompiler';
import { ASTSerializer } from '../src/parser/ASTSerializer';

describe('TDB-529: AST Incremental Parsing', () => {
  let compiler: IncrementalCompiler;

  beforeEach(() => {
    compiler = new IncrementalCompiler(new ASTSerializer());
  });

  it('only recompiles modified tokens and preserves referential equality of untouched events', () => {
    const codeV1 = 'c4:4 d4:4 e4:4';
    const astV1 = compiler.update(codeV1);
    
    expect(astV1.length).toBe(3);
    expect(astV1[0].pitch.midi).toBe(60); // C4

    const codeV2 = 'c4:4 f#4:8 e4:4';
    const astV2 = compiler.update(codeV2);

    expect(astV2.length).toBe(3);
    expect(astV2[1].pitch.midi).toBe(66); // F#4
    expect(astV2[1].duration.denominator).toBe(8); // Eighth note

    expect(astV2[2]).toBe(astV1[2]);
    
    expect(astV2[1]).not.toBe(astV1[1]);
  });
});
