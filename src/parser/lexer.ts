export enum TokenType {
  KEYWORD = 'KEYWORD',
  COLON = 'COLON',
  DOT = 'DOT',
  DOLLAR = 'DOLLAR',
  AT = 'AT',
  LBRACE = 'LBRACE',
  RBRACE = 'RBRACE',
  LPAREN = 'LPAREN',
  RPAREN = 'RPAREN',
  LBRACKET = 'LBRACKET',
  RBRACKET = 'RBRACKET',
  SLASH = 'SLASH',
  COMMA = 'COMMA',
  STRING_LIT = 'STRING_LIT',
  INTEGER = 'INTEGER',
  TIME_LIT = 'TIME_LIT',
  ANCHOR_DEF = 'ANCHOR_DEF',
  ANCHOR_REF = 'ANCHOR_REF',
  LIAISON_OPEN = 'LIAISON_OPEN',
  LIAISON_CLOSE = 'LIAISON_CLOSE',
  APOSTROPHE = 'APOSTROPHE',
  BRACKET = 'BRACKET',
  PIPE = 'PIPE',
  IDENTIFIER = 'IDENTIFIER',
  ASSIGN = 'ASSIGN',
  PLUS = 'PLUS',
  MINUS = 'MINUS',
  TILDE = 'TILDE',
  EOF = 'EOF',
}

export interface Token {
  type: TokenType;
  value: string;
}

const KEYWORDS = new Set([
  'tenuto',
  'def',
  'def_return',
  'return',
  'group',
  'scene',
  'clip',
  'locator',
  'groove',
  'rack',
  'measure',
  'flow',
  'timeline',
  'loop',
  'box',
  'cue',
  'macro',
  'meta',
  'var',
  'style',
  'patch',
  'map',
]);

export class Lexer {
  private input: string;
  private position: number = 0;

  constructor(input: string) {
    this.input = input;
  }

  private peek(offset: number = 0): string {
    if (this.position + offset >= this.input.length) return '\0';
    return this.input[this.position + offset];
  }

  private advance(): string {
    const char = this.peek();
    this.position++;
    return char;
  }

  private isWhitespace(char: string): boolean {
    return char === ' ' || char === '\t' || char === '\n' || char === '\r';
  }

  private isAlpha(char: string): boolean {
    return (char >= 'a' && char <= 'z') || (char >= 'A' && char <= 'Z') || char === '_';
  }

  private isDigit(char: string): boolean {
    return char >= '0' && char <= '9';
  }

  /**
   * 2-character lookahead check for chronometric unit suffixes (`us`, `ms`, `s`, `m`)
   * ensuring `:4.stacc` continues to lex as `:4` + `.stacc` without ambiguity.
   */
  private consumeChronoUnitSuffix(): string {
    const c0 = this.peek(0).toLowerCase();
    const c1 = this.peek(1).toLowerCase();
    if ((c0 === 'm' || c0 === 'u') && c1 === 's' && !this.isAlpha(this.peek(2))) {
      return this.advance() + this.advance();
    }
    if ((c0 === 's' || c0 === 'm') && !this.isAlpha(c1)) {
      return this.advance();
    }
    return '';
  }

  public nextToken(): Token {
    while (this.isWhitespace(this.peek())) {
      this.advance();
    }

    if (this.peek() === '\0') {
      return { type: TokenType.EOF, value: '' };
    }

    // Skip `%%` Comments
    if (this.peek() === '%' && this.peek(1) === '%') {
      while (this.peek() !== '\n' && this.peek() !== '\0') {
        this.advance();
      }
      return this.nextToken();
    }

    const startChar = this.peek();

    if (startChar === '<' && this.peek(1) === '[') {
      this.advance();
      this.advance();
      return { type: TokenType.BRACKET, value: '<[' };
    }
    if (startChar === ']' && this.peek(1) === '>') {
      this.advance();
      this.advance();
      return { type: TokenType.BRACKET, value: ']>' };
    }

    // Couperin unmeasured prelude sustain-liaison brackets `<(` and `)>`
    if (startChar === '<' && this.peek(1) === '(') {
      this.advance();
      this.advance();
      return { type: TokenType.LIAISON_OPEN, value: '<(' };
    }
    if (startChar === ')' && this.peek(1) === '>') {
      this.advance();
      this.advance();
      return { type: TokenType.LIAISON_CLOSE, value: ')>' };
    }

    // Temporal Anchor Declaration `%anchor_id` (distinct from `%%` comments handled above)
    if (startChar === '%' && this.isAlpha(this.peek(1))) {
      let id = this.advance();
      while (this.isAlpha(this.peek()) || this.isDigit(this.peek()) || this.peek() === '_') {
        id += this.advance();
      }
      return { type: TokenType.ANCHOR_DEF, value: id };
    }

    // Temporal Anchor / Chronometric Offset Reference `@anchor` or `@4.25s` or `@+250ms` (distinct from `@{` dictionary)
    if (
      startChar === '@' &&
      this.peek(1) !== '{' &&
      (this.isAlpha(this.peek(1)) ||
        this.isDigit(this.peek(1)) ||
        this.peek(1) === '+' ||
        this.peek(1) === '-')
    ) {
      let ref = this.advance();
      if (this.peek() === '+' || this.peek() === '-') {
        ref += this.advance();
      }
      while (
        this.isAlpha(this.peek()) ||
        this.isDigit(this.peek()) ||
        this.peek() === '.' ||
        this.peek() === '_'
      ) {
        ref += this.advance();
      }
      return { type: TokenType.ANCHOR_REF, value: ref };
    }

    const char = this.advance();
    switch (char) {
      case ':':
        return { type: TokenType.COLON, value: ':' };
      case '.':
        return { type: TokenType.DOT, value: '.' };
      case '$':
        return { type: TokenType.DOLLAR, value: '$' };
      case '@':
        return { type: TokenType.AT, value: '@' };
      case '{':
        return { type: TokenType.LBRACE, value: '{' };
      case '}':
        return { type: TokenType.RBRACE, value: '}' };
      case '(':
        return { type: TokenType.LPAREN, value: '(' };
      case ')':
        return { type: TokenType.RPAREN, value: ')' };
      case '[':
        return { type: TokenType.LBRACKET, value: '[' };
      case ']':
        return { type: TokenType.RBRACKET, value: ']' };
      case '/':
        return { type: TokenType.SLASH, value: '/' };
      case ',':
        return { type: TokenType.COMMA, value: ',' };
      case '|':
        if (this.peek() === '|') {
          this.advance();
          return { type: TokenType.PIPE, value: '||' };
        }
        return { type: TokenType.PIPE, value: '|' };
      case "'":
        return { type: TokenType.APOSTROPHE, value: "'" };
      case '=':
        return { type: TokenType.ASSIGN, value: '=' };
      case '+':
        return { type: TokenType.PLUS, value: '+' };
      case '-':
        return { type: TokenType.MINUS, value: '-' };
      case '~':
        return { type: TokenType.TILDE, value: '~' };
      case '"': {
        let str = '"';
        while (this.peek() !== '"' && this.peek() !== '\0') {
          str += this.advance();
        }
        if (this.peek() === '"') str += this.advance();
        return { type: TokenType.STRING_LIT, value: str };
      }
    }

    if (this.isAlpha(char)) {
      let id = char;
      while (
        this.isAlpha(this.peek()) ||
        this.isDigit(this.peek()) ||
        this.peek() === '#' ||
        this.peek() === '_'
      ) {
        id += this.advance();
      }

      if (this.peek() === ':') {
        // 2-char lookahead for `:open`, `:grace`, `:4`, `:3/8`, `:350ms`, `:4.5s`
        if (this.isDigit(this.peek(1))) {
          id += this.advance(); // consume :
          while (this.isDigit(this.peek()) || this.peek() === '/') {
            id += this.advance();
          }
          // Only consume decimal `.5` if followed by a digit (e.g. `:4.5s`), NOT `.stacc`!
          if (this.peek() === '.' && this.isDigit(this.peek(1))) {
            id += this.advance();
            while (this.isDigit(this.peek())) {
              id += this.advance();
            }
          }
          id += this.consumeChronoUnitSuffix();
        } else if (
          this.input.slice(this.position, this.position + 5).toLowerCase() === ':open' &&
          !this.isAlpha(this.peek(5))
        ) {
          for (let k = 0; k < 5; k++) id += this.advance();
        }
      }

      if (KEYWORDS.has(id.toLowerCase())) {
        return { type: TokenType.KEYWORD, value: id.toLowerCase() };
      }
      return { type: TokenType.IDENTIFIER, value: id };
    }

    if (this.isDigit(char)) {
      let num = char;
      while (this.isDigit(this.peek())) {
        num += this.advance();
      }
      if (this.peek() === '.' && this.isDigit(this.peek(1))) {
        num += this.advance();
        while (this.isDigit(this.peek())) num += this.advance();
      }
      const unit = this.consumeChronoUnitSuffix();
      if (unit) {
        return { type: TokenType.TIME_LIT, value: num + unit };
      }
      return { type: TokenType.INTEGER, value: num };
    }

    throw new Error(`E1001: Unrecognized token at character '${char}'`);
  }

  public tokenize(): Token[] {
    const tokens: Token[] = [];
    let token = this.nextToken();
    while (token.type !== TokenType.EOF) {
      tokens.push(token);
      token = this.nextToken();
    }
    return tokens;
  }
}
