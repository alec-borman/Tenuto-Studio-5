import React, { useRef, useEffect, useMemo, useState, useCallback } from 'react';
import Editor from '@monaco-editor/react';
import { IntervalTimeIndex, PlayheadBus, PlayheadSnapshot } from '../utils/IntervalTimeIndex';

export interface ActiveKaraokeToken {
  trackId: string;
  rawToken: string;
  coreToken: string;
  lyric?: string;
  measureNumber: number;
  line: number;
  col: number;
  endCol: number;
  sourceStartOffset?: number;
  sourceEndOffset?: number;
  progressPct: number;
}

export interface ActiveMeasureScrollTarget {
  measureNumber: number;
  startLine: number;
  endLine: number;
  centerLine: number;
}

export interface CodeEditorProps {
  code: string;
  onChange: (newCode: string) => void;
  events?: any[];
  playheadBeat?: number;
  isPlaying?: boolean;
  playheadBus?: PlayheadBus;
  isVisible?: boolean;
}

interface KaraokeIndexedEvent {
  trackId: string;
  rawToken: string;
  coreToken: string;
  lyric?: string;
  measureNumber: number;
  line: number;
  col: number;
  endCol: number;
  spanKey: string;
  sourceStartOffset?: number;
  sourceEndOffset?: number;
  startWhole: number;
  durWhole: number;
  endWhole: number;
}

const REST_TOKEN_RE = /^r(?::|$|\.)/i;
const MEASURE_HEADER_RE = /^\s*measure\s+(\d+)\b/i;
const ANY_MEASURE_RE = /^\s*measure\s+\d+/i;

const karaokeIndexCache = new WeakMap<
  any[],
  { length: number; index: IntervalTimeIndex<KaraokeIndexedEvent> }
>();

const MONACO_EDITOR_OPTIONS = {
  minimap: { enabled: false },
  wordWrap: 'on' as const,
  wrappingStrategy: 'simple' as const,
  fontLigatures: false,
  lineNumbers: 'on' as const,
  scrollBeyondLastLine: false,
  fontSize: 14,
  lineHeight: 22,
  fontFamily: "'JetBrains Mono', 'Fira Code', monospace",
  padding: { top: 16, bottom: 16 },
  renderLineHighlight: 'none' as const,
  smoothScrolling: false,
  scrollbar: {
    alwaysConsumeMouseWheel: false,
  },
  contextmenu: false,
  domReadOnly: false,
};

const EDITOR_WRAPPER_STYLE: React.CSSProperties = {
  userSelect: 'text',
  WebkitUserSelect: 'text',
  WebkitTouchCallout: 'default',
};

const MOBILE_TEXTAREA_STYLE: React.CSSProperties = {
  ...EDITOR_WRAPPER_STYLE,
  touchAction: 'manipulation',
};

const KARAOKE_POINT_QUERY_OPTS = {
  inclusiveEnd: false,
  startEps: 0,
  endEps: 1e-5,
} as const;

/**
 * Extracts strictly the playable pitch/chord + duration prefix from a raw Tenuto token,
 * stripping all trailing `.modifier(...)` chains and `~` ties.
 */
export function extractCoreNoteAndDurationToken(rawToken: string): string {
  const trimmed = (rawToken || '').trim().replace(/~/g, '');
  if (!trimmed) return '';

  if (trimmed.startsWith('[')) {
    const closeBracketIdx = trimmed.indexOf(']');
    if (closeBracketIdx !== -1) {
      const chordPart = trimmed.slice(0, closeBracketIdx + 1);
      const afterChord = trimmed.slice(closeBracketIdx + 1);
      const durMatch = afterChord.match(
        /^(:(?:grace|open|\d+(?:\.\d+)?(?:us|ms|s|m)\b|\d+(?:\/\d+)?(?:\.(?!\w))?(?:\*\d+)?))/i
      );
      return durMatch ? `${chordPart}${durMatch[1]}` : chordPart;
    }
  }

  const singleMatch = trimmed.match(
    /^([a-zA-Z0-9_#b+-]+(?::(?:grace|open|\d+(?:\.\d+)?(?:us|ms|s|m)\b|\d+(?:\/\d+)?(?:\.(?!\w))?(?:\*\d+)?))?)/i
  );
  if (singleMatch && singleMatch[1]) {
    return singleMatch[1];
  }

  return trimmed;
}

function getOrBuildKaraokeIndex(events: any[]): IntervalTimeIndex<KaraokeIndexedEvent> {
  if (!events || events.length === 0) {
    return IntervalTimeIndex.empty<KaraokeIndexedEvent>();
  }

  const cached = karaokeIndexCache.get(events);
  if (cached && cached.length === events.length) {
    return cached.index;
  }

  const entries: KaraokeIndexedEvent[] = [];
  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    if (!ev || !ev.rawToken || ev.pitch?.isRest || ev.pitch?.isSpacer) continue;
    if (REST_TOKEN_RE.test(ev.rawToken.trim())) continue;

    const line = ev.line ?? 0;
    const col = ev.col ?? 0;
    if (line <= 0 || col <= 0) continue;

    const coreToken = extractCoreNoteAndDurationToken(ev.rawToken);
    if (!coreToken) continue;

    const startWhole = ev.startTime
      ? ev.startTime.numerator / Math.max(1, ev.startTime.denominator)
      : 0;
    const durWhole = ev.duration
      ? ev.duration.numerator / Math.max(1, ev.duration.denominator)
      : 0.25;
    const endWhole = startWhole + durWhole;

    entries.push({
      trackId: ev.trackId || 'pno',
      rawToken: ev.rawToken,
      coreToken,
      lyric: ev.physics?.lyric,
      measureNumber: ev.measureNumber || Math.floor(startWhole) + 1,
      line,
      col,
      endCol: col + coreToken.length,
      spanKey: `${line}:${col}:${coreToken}`,
      sourceStartOffset: ev.sourceStartOffset,
      sourceEndOffset: ev.sourceEndOffset,
      startWhole,
      durWhole,
      endWhole,
    });
  }

  const index = new IntervalTimeIndex(
    entries,
    (e) => e.startWhole,
    (e) => e.endWhole
  );
  karaokeIndexCache.set(events, { length: events.length, index });
  return index;
}

export function computeActiveKaraokeTokens(
  events: any[] = [],
  playheadBeat: number = 0,
  isPlaying: boolean = false
): ActiveKaraokeToken[] {
  if (!isPlaying || !events || events.length === 0) {
    return [];
  }

  const currentWholeTime = playheadBeat / 4;
  const index = getOrBuildKaraokeIndex(events);
  if (index.length === 0) return [];

  const seenSpans = new Set<string>();
  const active: ActiveKaraokeToken[] = [];

  index.forEachAtPoint(
    currentWholeTime,
    (entry) => {
      if (seenSpans.has(entry.spanKey)) return;
      seenSpans.add(entry.spanKey);

      const rawProg =
        entry.durWhole > 1e-6 ? ((currentWholeTime - entry.startWhole) / entry.durWhole) * 100 : 100;
      const progressPct = Math.max(0, Math.min(100, Math.round(rawProg)));

      active.push({
        trackId: entry.trackId,
        rawToken: entry.rawToken,
        coreToken: entry.coreToken,
        lyric: entry.lyric,
        measureNumber: entry.measureNumber,
        line: entry.line,
        col: entry.col,
        endCol: entry.endCol,
        sourceStartOffset: entry.sourceStartOffset,
        sourceEndOffset: entry.sourceEndOffset,
        progressPct,
      });
    },
    KARAOKE_POINT_QUERY_OPTS
  );

  return active;
}

/**
 * Single `O(L)` pass over split code lines returning an `O(1)` lookup map from 1-based measure
 * number to its `[startLine, endLine, centerLine]` scroll target.
 */
export function buildMeasureLineRangeMap(
  codeLines: readonly string[]
): Map<number, ActiveMeasureScrollTarget> {
  const map = new Map<number, ActiveMeasureScrollTarget>();
  const totalLines = codeLines.length;

  for (let i = 0; i < totalLines; i++) {
    const match = MEASURE_HEADER_RE.exec(codeLines[i]);
    if (!match) continue;
    const measureNumber = parseInt(match[1], 10);
    if (!Number.isFinite(measureNumber) || measureNumber <= 0 || map.has(measureNumber)) {
      continue;
    }

    const startLine = i + 1;
    let endLine = totalLines;
    for (let j = startLine; j < totalLines; j++) {
      const trim = codeLines[j].trim();
      if (trim === '}') {
        endLine = j + 1;
        break;
      }
      if (ANY_MEASURE_RE.test(codeLines[j]) || (trim.startsWith('def') && j > startLine + 1)) {
        endLine = j;
        break;
      }
    }

    const centerLine = Math.max(1, Math.round((startLine + endLine) / 2));
    map.set(measureNumber, {
      measureNumber,
      startLine,
      endLine,
      centerLine,
    });
  }

  return map;
}

/**
 * Scans editor code text to detect the exact 1-based [startLine, endLine] boundaries of `measure N { ... }`.
 */
export function findMeasureLineRange(
  code: string,
  measureNumber: number
): { startLine: number; endLine: number } | null {
  if (measureNumber <= 0) return null;
  const lines = code.replace(/\r\n?/g, '\n').split('\n');
  const startRegex = new RegExp(`^\\s*measure\\s+${measureNumber}\\b`, 'i');

  let startLine = -1;
  for (let i = 0; i < lines.length; i++) {
    if (startRegex.test(lines[i])) {
      startLine = i + 1;
      break;
    }
  }

  if (startLine === -1) return null;

  let endLine = lines.length;
  for (let j = startLine; j < lines.length; j++) {
    const trim = lines[j].trim();
    if (trim === '}') {
      endLine = j + 1;
      break;
    }
    if (ANY_MEASURE_RE.test(lines[j]) || (trim.startsWith('def') && j > startLine + 1)) {
      endLine = j;
      break;
    }
  }

  return { startLine, endLine };
}

/**
 * Computes the exact vertical center line and [startLine, endLine] span of the active measure
 * so the Monaco editor always keeps the currently playing measure centered in the viewport.
 */
export function computeActiveMeasureScrollTarget(
  code: string,
  activeTokens: ActiveKaraokeToken[],
  precomputedRanges?: Map<number, ActiveMeasureScrollTarget>
): ActiveMeasureScrollTarget | null {
  if (!activeTokens || activeTokens.length === 0) return null;

  const measureNumber = activeTokens[0].measureNumber;
  if (precomputedRanges) {
    const cachedTarget = precomputedRanges.get(measureNumber);
    if (cachedTarget) return cachedTarget;
  } else {
    const mRange = findMeasureLineRange(code, measureNumber);
    if (mRange) {
      const centerLine = Math.max(1, Math.round((mRange.startLine + mRange.endLine) / 2));
      return {
        measureNumber,
        startLine: mRange.startLine,
        endLine: mRange.endLine,
        centerLine,
      };
    }
  }

  let minLine = activeTokens[0].line;
  let maxLine = activeTokens[0].line;
  for (let i = 1; i < activeTokens.length; i++) {
    const ln = activeTokens[i].line;
    if (ln < minLine) minLine = ln;
    if (ln > maxLine) maxLine = ln;
  }
  const centerLine = Math.max(1, Math.round((minLine + maxLine) / 2));

  return {
    measureNumber,
    startLine: minLine,
    endLine: maxLine,
    centerLine,
  };
}

export function configureTenutoMonaco(monaco: any): void {
  if (!monaco || !monaco.languages) return;

  try {
    const existing = monaco.languages.getLanguages?.() || [];
    if (!existing.some((l: any) => l.id === 'tenuto')) {
      monaco.languages.register({ id: 'tenuto' });
    }

    monaco.languages.setMonarchTokensProvider('tenuto', {
      keywords: [
        'tenuto',
        'meta',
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
        'var',
        'import',
        'repeat',
        'fast',
        'slow',
        'rev',
      ],
      attributes: [
        'style',
        'patch',
        'src',
        'env',
        'map',
        'tempo',
        'time',
        'title',
        'key',
        'scale',
        'tuning',
        'quantize_launch',
        'crossfader',
        'sidechain',
        'sends',
        'crossfade',
        'delay',
        'groove',
        'macros',
        'tracks',
        'track',
        'scene',
        'bars',
        'loop',
        'warp',
        'transpose',
        'gain',
        'follow',
        'follow_action',
        'detune',
        'unison',
        'cutoff',
        'resonance',
        'sub',
        'air',
        'duck',
        'width',
        'slop',
        'noise',
        'temperament',
        'master_tune',
        'ratchet',
        'swarm',
        'vowel',
        'plane',
        'rootless',
        'fold',
        'squeeze',
        'bend_voice',
        'wow_flutter',
        'neg_harm',
        'krell',
        'timbre',
        'harmonics',
        'structure',
        'damping',
        'position',
        'breath',
        'jet',
        'bow',
        'jawari',
        'pdhalf',
        'fof',
        'gbuzz',
        'ply',
        'degrade',
        'galactic',
        'dattorro',
        'paulstretch',
        'totape',
        'fdn_reverb',
        'rlpf',
        'dfm1',
        'moog_ff',
        'klank',
        'scsynth',
        'eurorack',
        'daisy',
        'stk',
        'soundpipe',
        'sidechain_mode',
        'rubato',
        'ott',
        'disperser',
        'freq_shifter',
        'freq_shift',
        'chord_resonator',
        'chord_res',
        'lr4_crossover',
        'lr4_highpass',
        'lr4_lowpass',
        'episema',
        'mora',
      ],
      tokenizer: {
        root: [
          [/%%.*$/, 'comment'],
          [/\/\/.*$/, 'comment'],
          [/<\[|\]>|<\(|\)>|@\{/, 'delimiter.bracket'],
          [/"([^"\\]|\\.)*$/, 'string.invalid'],
          [/"([^"\\]|\\.)*"/, 'string'],
          [/[a-zA-Z_][a-zA-Z0-9_]*(?=\s*:)/, 'variable.track'],
          [/%[a-zA-Z_][a-zA-Z0-9_]*/, 'variable.macro'],
          [/@[a-zA-Z_][a-zA-Z0-9_]*(?:[+-]\d+(?:\.\d+)?(?:us|ms|s|m))?/, 'variable.macro'],
          [/\$[a-zA-Z_][a-zA-Z0-9_]*/, 'variable.macro'],
          [/\.[a-zA-Z_][a-zA-Z0-9_]*/, 'support.function'],
          [/:(?:grace|open|[0-9]+(?:\.[0-9]+)?(?:us|ms|s|m)\b|[0-9]+(?:\/[0-9]+|\.+)?(?:\*[0-9]+)?)/, 'constant.numeric'],
          [/\b[a-gA-G][#b]*[0-9]+\b/, 'type.pitch'],
          [/\b[a-gA-G][#b]+\b/, 'type.pitch'],
          [/\b(?:r|s)\b/, 'keyword.operator'],
          [/\b(?:k|bd|sd|hh|oh|cp|lt|mt|ht|cr|rd|a|b|c|d|e|f|g)\b/, 'type.pitch'],
          [/\b[0-9]+(?:\.[0-9]+)?(?:us|ms|s|m|ticks|%)?\b/, 'number'],
          [
            /[a-zA-Z_][a-zA-Z0-9_]*/,
            {
              cases: {
                '@keywords': 'keyword',
                '@attributes': 'attribute.name',
                '@default': 'identifier',
              },
            },
          ],
          [/\|\||[{}()\[\]|~*']/, 'delimiter'],
        ],
      },
    });

    monaco.editor.defineTheme('tenuto-dark', {
      base: 'vs-dark',
      inherit: true,
      rules: [
        { token: 'comment', foreground: '64748B', fontStyle: 'italic' },
        { token: 'keyword', foreground: 'C084FC', fontStyle: 'bold' },
        { token: 'attribute.name', foreground: '93C5FD' },
        { token: 'variable.track', foreground: 'FBBF24', fontStyle: 'bold' },
        { token: 'variable.macro', foreground: 'F59E0B', fontStyle: 'bold' },
        { token: 'type.pitch', foreground: '38BDF8', fontStyle: 'bold' },
        { token: 'constant.numeric', foreground: '34D399', fontStyle: 'bold' },
        { token: 'support.function', foreground: 'F472B6' },
        { token: 'keyword.operator', foreground: '94A3B8' },
        { token: 'string', foreground: 'A3E635' },
        { token: 'number', foreground: 'FB923C' },
        { token: 'delimiter.bracket', foreground: '818CF8', fontStyle: 'bold' },
        { token: 'delimiter', foreground: '64748B' },
      ],
      colors: {
        'editor.background': '#0B0F19',
        'editor.foreground': '#E2E8F0',
        'editorLineNumber.foreground': '#475569',
        'editorLineNumber.activeForeground': '#94A3B8',
        'editor.selectionBackground': '#1E3A8A80',
        'editor.lineHighlightBackground': '#1E293B30',
      },
    });
  } catch {
    // Graceful fallback for mocked environments
  }
}

interface MemoizedCodeEditorSurfaceProps {
  code: string;
  onChange: (newCode: string) => void;
  onEditorMount: (editor: any, monaco: any) => void;
}

const MemoizedCodeEditorSurface = React.memo(function MemoizedCodeEditorSurface({
  code,
  onChange,
  onEditorMount,
}: MemoizedCodeEditorSurfaceProps) {
  const codeRef = useRef(code);
  codeRef.current = code;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const handleMonacoChange = useCallback((val: string | undefined) => {
    if (val !== undefined) {
      onChangeRef.current(val);
    }
  }, []);

  const handleTextareaChange = useCallback((e: React.ChangeEvent<HTMLTextAreaElement>) => {
    onChangeRef.current(e.target.value);
  }, []);

  const handleTextareaPaste = useCallback((e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const pastedText =
      e.clipboardData?.getData('text/plain') || e.clipboardData?.getData('text') || '';
    if (pastedText) {
      e.preventDefault();
      const el = e.currentTarget;
      const curCode = codeRef.current;
      const start = typeof el.selectionStart === 'number' ? el.selectionStart : 0;
      const end = typeof el.selectionEnd === 'number' ? el.selectionEnd : curCode.length;
      const nextCode =
        start === 0 && end === 0 && pastedText.includes('tenuto')
          ? pastedText
          : curCode.slice(0, start) + pastedText + curCode.slice(end);
      onChangeRef.current(nextCode);
    }
  }, []);

  return (
    <div className="flex-1 overflow-hidden relative select-text" style={EDITOR_WRAPPER_STYLE}>
      <textarea
        data-testid="karaoke-code-textarea"
        aria-label="Tenuto Source Code Mobile Editor"
        value={code}
        onChange={handleTextareaChange}
        onPaste={handleTextareaPaste}
        spellCheck={false}
        autoCapitalize="off"
        autoComplete="off"
        autoCorrect="off"
        style={MOBILE_TEXTAREA_STYLE}
        className="w-full h-full md:sr-only bg-[#0B0F19] text-slate-100 font-mono text-sm leading-[22px] p-4 resize-none focus:outline-none select-text"
      />
      <div className="w-full h-full max-md:hidden select-text">
        <Editor
          height="100%"
          defaultLanguage="tenuto"
          theme="tenuto-dark"
          value={code}
          beforeMount={configureTenutoMonaco}
          onMount={onEditorMount}
          onChange={handleMonacoChange}
          options={MONACO_EDITOR_OPTIONS}
        />
      </div>
    </div>
  );
});

const EMPTY_TOKENS: ActiveKaraokeToken[] = [];

const CodeEditor = React.memo(function CodeEditor({
  code,
  onChange,
  events = [],
  playheadBeat = 0,
  isPlaying = false,
  playheadBus,
  isVisible = true,
}: CodeEditorProps) {
  const editorRef = useRef<any>(null);
  const monacoRef = useRef<any>(null);
  const decorationIdsRef = useRef<string[]>([]);
  const lastDecorationSigRef = useRef<string>('');
  const lastRevealedLineRef = useRef<number>(0);
  const lastRevealedMeasureRef = useRef<number>(0);
  const [editorMountSeq, setEditorMountSeq] = useState<number>(0);

  const codeRef = useRef(code);
  codeRef.current = code;
  const eventsRef = useRef(events);
  eventsRef.current = events;

  // Imperative fill-bar refs keyed by spanKey (cleaned up on unmount/null)
  const pillFillRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const queryBufRef = useRef<KaraokeIndexedEvent[]>([]);

  // Low-frequency state driven by PlayheadBus ONLY on token-span / measure / playing transitions
  const [busState, setBusState] = useState<{
    tokens: ActiveKaraokeToken[];
    spanSig: string;
    measure: number;
    isPlaying: boolean;
  }>({
    tokens: EMPTY_TOKENS,
    spanSig: '',
    measure: 0,
    isPlaying: false,
  });

  const lastBusSigRef = useRef<string>('');
  const lastBusMeasureRef = useRef<number>(0);
  const lastBusPlayingRef = useRef<boolean>(false);

  const codeLines = useMemo(() => code.replace(/\r\n?/g, '\n').split('\n'), [code]);
  const measureLineRanges = useMemo(() => buildMeasureLineRangeMap(codeLines), [codeLines]);

  // Prop-driven fallback path (synchronous & deterministic when `playheadBus` is omitted)
  const propActiveTokens = useMemo(() => {
    if (playheadBus) return EMPTY_TOKENS;
    return computeActiveKaraokeTokens(events, playheadBeat, isPlaying);
  }, [playheadBus, events, playheadBeat, isPlaying]);

  const propSpanSignature = useMemo(() => {
    if (playheadBus || propActiveTokens.length === 0) return '';
    return propActiveTokens
      .map((t) => `${t.measureNumber}:${t.line}:${t.col}:${t.endCol}:${t.coreToken}`)
      .join('|');
  }, [playheadBus, propActiveTokens]);

  // High-frequency PlayheadBus subscription (gated by `isVisible` so hidden editor does 0 work)
  useEffect(() => {
    if (!playheadBus || !isVisible) {
      return;
    }

    const syncFromSnapshot = (snap: Readonly<PlayheadSnapshot>) => {
      const playing = snap.isPlaying;
      const curEvents = eventsRef.current;

      if (!playing || !curEvents || curEvents.length === 0) {
        if (
          lastBusPlayingRef.current ||
          lastBusSigRef.current !== '' ||
          lastBusMeasureRef.current !== 0
        ) {
          lastBusPlayingRef.current = false;
          lastBusSigRef.current = '';
          lastBusMeasureRef.current = 0;
          setBusState({
            tokens: EMPTY_TOKENS,
            spanSig: '',
            measure: 0,
            isPlaying: false,
          });
        }
        return;
      }

      const index = getOrBuildKaraokeIndex(curEvents);
      const buf = queryBufRef.current;
      const count = index.queryPointInto(snap.wholeNote, buf, KARAOKE_POINT_QUERY_OPTS);

      let nextSpanSig = '';
      let firstMeasure = 0;
      const seenKeys = count > 1 ? new Set<string>() : null;

      for (let i = 0; i < count; i++) {
        const entry = buf[i];
        if (seenKeys) {
          if (seenKeys.has(entry.spanKey)) continue;
          seenKeys.add(entry.spanKey);
        }
        if (firstMeasure === 0) firstMeasure = entry.measureNumber;
        const part = `${entry.measureNumber}:${entry.line}:${entry.col}:${entry.endCol}:${entry.coreToken}`;
        nextSpanSig = nextSpanSig ? `${nextSpanSig}|${part}` : part;
      }

      const nextMeasure =
        count > 0 ? Math.max(1, snap.measureNumber, firstMeasure) : 0;

      // Fast path: same active token span, same measure, same playing state -> update pill fill bars imperatively (0 React renders!)
      if (
        playing === lastBusPlayingRef.current &&
        nextSpanSig === lastBusSigRef.current &&
        nextMeasure === lastBusMeasureRef.current
      ) {
        if (count > 0 && pillFillRefs.current.size > 0) {
          const limit = Math.min(count, 8);
          for (let i = 0; i < limit; i++) {
            const entry = buf[i];
            const fillEl = pillFillRefs.current.get(entry.spanKey);
            if (fillEl) {
              const rawProg =
                entry.durWhole > 1e-6
                  ? ((snap.wholeNote - entry.startWhole) / entry.durWhole) * 100
                  : 100;
              const pct = Math.max(0, Math.min(100, Math.round(rawProg)));
              fillEl.style.width = `${pct}%`;
            }
          }
        }
        return;
      }

      // Transition path: build ActiveKaraokeToken[] once per note/measure transition
      const tokens: ActiveKaraokeToken[] = [];
      const dedupe = new Set<string>();
      for (let i = 0; i < count; i++) {
        const entry = buf[i];
        if (dedupe.has(entry.spanKey)) continue;
        dedupe.add(entry.spanKey);
        const rawProg =
          entry.durWhole > 1e-6
            ? ((snap.wholeNote - entry.startWhole) / entry.durWhole) * 100
            : 100;
        const progressPct = Math.max(0, Math.min(100, Math.round(rawProg)));
        tokens.push({
          trackId: entry.trackId,
          rawToken: entry.rawToken,
          coreToken: entry.coreToken,
          lyric: entry.lyric,
          measureNumber: entry.measureNumber,
          line: entry.line,
          col: entry.col,
          endCol: entry.endCol,
          sourceStartOffset: entry.sourceStartOffset,
          sourceEndOffset: entry.sourceEndOffset,
          progressPct,
        });
      }

      lastBusPlayingRef.current = playing;
      lastBusSigRef.current = nextSpanSig;
      lastBusMeasureRef.current = nextMeasure;
      setBusState({
        tokens,
        spanSig: nextSpanSig,
        measure: nextMeasure,
        isPlaying: playing,
      });
    };

    const unsub = playheadBus.subscribeFrame(syncFromSnapshot, true);
    return unsub;
  }, [playheadBus, isVisible, events]);

  const activeTokens = playheadBus ? busState.tokens : propActiveTokens;
  const activeSpanSignature = playheadBus ? busState.spanSig : propSpanSignature;
  const isPlayingEffective = playheadBus ? busState.isPlaying : isPlaying;

  const activeTokensRef = useRef<ActiveKaraokeToken[]>(activeTokens);
  activeTokensRef.current = activeTokens;

  const targetMeasure = playheadBus
    ? busState.measure
    : isPlayingEffective && activeTokens.length > 0
      ? Math.max(1, Math.floor(playheadBeat / 4) + 1, activeTokens[0].measureNumber)
      : 0;

  const handleEditorMount = useCallback((editor: any, monaco: any) => {
    editorRef.current = editor;
    monacoRef.current = monaco;
    lastDecorationSigRef.current = '';
    setEditorMountSeq((s) => s + 1);
  }, []);

  // Effect 1: Surgical Core-Note Token Decorations ONLY (NO `playheadBeat` dependency!)
  useEffect(() => {
    const editor = editorRef.current;
    const monaco = monacoRef.current;
    if (!editor || !monaco || !monaco.Range) return;

    const targetSig = isPlayingEffective && activeSpanSignature ? activeSpanSignature : '';
    if (targetSig === lastDecorationSigRef.current) return;

    try {
      if (!targetSig) {
        if (decorationIdsRef.current.length > 0) {
          decorationIdsRef.current = editor.deltaDecorations(decorationIdsRef.current, []);
        }
        lastDecorationSigRef.current = '';
        if (!isPlayingEffective) {
          lastRevealedLineRef.current = 0;
          lastRevealedMeasureRef.current = 0;
        }
        return;
      }

      const tokens = activeTokensRef.current;
      const model = editor.getModel?.();
      const newDecorations: any[] = [];

      for (let i = 0; i < tokens.length; i++) {
        const tok = tokens[i];
        const lineNum = tok.line;
        if (lineNum < 1 || lineNum > codeLines.length) continue;

        const rawLineText: string =
          model && typeof model.getLineContent === 'function'
            ? model.getLineContent(lineNum)
            : codeLines[lineNum - 1] || '';

        const trimmedLine = rawLineText.trim();
        if (
          !trimmedLine ||
          trimmedLine.startsWith('%%') ||
          trimmedLine.startsWith('//') ||
          /^(?:measure|tenuto|meta|def|return|group|locator|groove)\b/i.test(trimmedLine)
        ) {
          continue;
        }

        const pctCommentIdx = rawLineText.indexOf('%%');
        const slashCommentIdx = rawLineText.indexOf('//');
        const commentCutIdx =
          pctCommentIdx !== -1 && slashCommentIdx !== -1
            ? Math.min(pctCommentIdx, slashCommentIdx)
            : pctCommentIdx !== -1
              ? pctCommentIdx
              : slashCommentIdx;

        let startCol0 = Math.max(0, tok.col - 1);
        if (rawLineText.slice(startCol0, startCol0 + tok.coreToken.length) !== tok.coreToken) {
          const exactIdx = rawLineText.indexOf(tok.coreToken, Math.max(0, startCol0 - 4));
          if (exactIdx !== -1) {
            startCol0 = exactIdx;
          } else {
            continue;
          }
        }

        if (commentCutIdx !== -1 && startCol0 >= commentCutIdx) {
          continue;
        }

        const startCol1 = startCol0 + 1;
        const endCol1 = startCol1 + tok.coreToken.length;

        newDecorations.push({
          range: new monaco.Range(lineNum, startCol1, lineNum, endCol1),
          options: {
            inlineClassName: 'tenuto-karaoke-token-active',
          },
        });
      }

      decorationIdsRef.current = editor.deltaDecorations(decorationIdsRef.current, newDecorations);
      lastDecorationSigRef.current = targetSig;
    } catch {
      // Graceful fallback for mocked environments
    }
  }, [activeSpanSignature, codeLines, isPlayingEffective, editorMountSeq]);

  // Effect 2: Measure Auto-Scroll ONLY (fires at most once per integer measure transition; O(1) lookup)
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor || !isPlayingEffective || targetMeasure <= 0) return;
    if (targetMeasure === lastRevealedMeasureRef.current) return;

    try {
      const scrollTarget = computeActiveMeasureScrollTarget(
        codeRef.current,
        activeTokensRef.current,
        measureLineRanges
      );
      if (scrollTarget) {
        lastRevealedMeasureRef.current = targetMeasure;
        lastRevealedLineRef.current = scrollTarget.centerLine;

        if (typeof editor.revealLinesInCenter === 'function') {
          editor.revealLinesInCenter(scrollTarget.startLine, scrollTarget.endLine, 0);
        }
        if (typeof editor.revealLineInCenter === 'function') {
          editor.revealLineInCenter(scrollTarget.centerLine, 0);
        } else {
          editor.revealLineInCenterIfOutsideViewport?.(scrollTarget.centerLine, 0);
        }
      }
    } catch {
      // Graceful fallback for mocked environments
    }
  }, [targetMeasure, isPlayingEffective, measureLineRanges, editorMountSeq]);

  return (
    <div className="w-full h-full flex flex-col overflow-hidden relative tenuto-editor-playback">
      {/* Top compact Horizontal Karaoke progress ticker ribbon (Locked 32px height when active) */}
      {activeTokens.length > 0 && (
        <div
          data-testid="karaoke-code-ribbon"
          className="h-8 min-h-[32px] max-h-[32px] bg-slate-900/95 border-b border-emerald-500/40 px-3 flex items-center gap-2 overflow-hidden shrink-0 z-10 select-none"
        >
          <span className="px-2 py-0.5 rounded bg-emerald-500/25 border border-emerald-500/50 text-emerald-300 text-[10px] font-mono font-bold uppercase tracking-wider shrink-0 shadow-[0_0_8px_rgba(16,185,129,0.25)]">
            ♫ Now Playing M{activeTokens[0].measureNumber}
          </span>

          <div className="flex items-center gap-2 overflow-x-auto no-scrollbar">
            {activeTokens.slice(0, 8).map((tok, idx) => {
              const spanKey = `${tok.line}:${tok.col}:${tok.coreToken}`;
              return (
                <div
                  key={`${tok.trackId}-${tok.line}-${tok.col}-${idx}`}
                  data-testid={`karaoke-pill-${tok.trackId}`}
                  className="relative h-6 overflow-hidden rounded bg-slate-950 border border-emerald-500/50 px-2.5 text-[11px] font-mono flex items-center gap-1.5 shrink-0 whitespace-nowrap shadow-[0_0_6px_rgba(16,185,129,0.15)]"
                >
                  <div
                    ref={(el) => {
                      if (el) {
                        pillFillRefs.current.set(spanKey, el);
                      } else {
                        pillFillRefs.current.delete(spanKey);
                      }
                    }}
                    data-testid={`karaoke-fill-${tok.trackId}`}
                    style={{ width: `${tok.progressPct}%` }}
                    className="absolute inset-y-0 left-0 bg-emerald-500/25 pointer-events-none transition-all duration-75"
                  />
                  <span className="relative z-10 text-amber-400 font-bold">
                    {tok.trackId}:
                  </span>
                  {tok.lyric && (
                    <span className="relative z-10 text-emerald-300 font-bold">
                      &ldquo;{tok.lyric}&rdquo;
                    </span>
                  )}
                  <span className="relative z-10 text-white font-semibold">
                    {tok.rawToken}
                  </span>
                  <span className="relative z-10 text-[9px] text-slate-400">
                    L{tok.line}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <MemoizedCodeEditorSurface
        code={code}
        onChange={onChange}
        onEditorMount={handleEditorMount}
      />
    </div>
  );
});

export default CodeEditor;
