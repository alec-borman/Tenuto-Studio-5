import { describe, it, expect } from 'vitest';
import { Lexer } from '../src/parser/lexer';

describe('TDB-543: Formal LL(1) Lexer & Dependency Gauntlet', () => {
    
    it('MUST parse polyphonic brackets character-by-character without regex splitting', () => {
        const lexer = new Lexer('<[ c4:4 | d4:8 ]>');
        const tokens = lexer.tokenize();
        expect(tokens[0].value).toBe('<[');
        expect(tokens[1].value).toBe('c4:4');
        expect(tokens[2].value).toBe('|');
    });

    it('MUST satisfy the Anti-Float Mandate when extracting temporal tokens', () => {
        const lexer = new Lexer('c4:3/8');
        const token = lexer.nextToken();
        
        expect(token.value).toBe('c4:3/8');
        expect(token.value).not.toContain('.'); // The lexer must not coerce into 0.375 floating-point drift
    });
});
