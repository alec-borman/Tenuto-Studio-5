import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Editor, { Monaco } from '@monaco-editor/react';
import { Check, ClipboardPaste, Music } from 'lucide-react';
import { IntervalTimeIndex, PlayheadBus } from '../utils/IntervalTimeIndex';

export interface ActiveKaraokeToken {
  line: number;
  startCol: number;
  endCol: number;
  trackId?: string;
  rawToken?: string;
}

export interface ActiveMeasureScrollTarget {
  measureNumber: number;
  startLine: number;
  endLine: number;
}

export interface CodeEditorProps {
  code: string;
  onChange: (newCode: string) => void;
  events?: any[];
  playheadBeat?: number;
  isPlaying?: boolean;
  playheadBus?: PlayheadBus;
  isVisible?: boolean;
  isSaved?: boolean;
  onPasteCode?: () => void;
  onResetMemory?: () => void;
}

export function extractCoreNoteAndDurationToken(rawToken: string): string {
  const clean = (rawToken || '').trim();
  const match = clean.match(/^(\[[^\]]+\]:[0-9./]+|[a-gA-GrRsSkKhHcCtT][#b]*[0-9]*:[0-9./]+)/);
  return match ? match[1] : clean.split('.')[0] || clean;
}

export function computeActiveKaraokeTokens(events: any[], currentBeat: number): ActiveKaraokeToken[] {
  const whole = currentBeat / 4;
  const out: ActiveKaraokeToken[] = [];
  for (const ev of events || []) {
    if (!ev?.startTime || !ev?.duration || !ev?.line || !ev?.col) continue;
    const st = ev.startTime.numerator / Math.max(1, ev.startTime.denominator);
    const dur = ev.duration.numerator / Math.max(1, ev.duration.denominator);
    if (whole >= st && whole < st + dur) {
      const len = Math.max(1, extractCoreNoteAndDurationToken(ev.rawToken || '').length);
      out.push({
        line: ev.line,
        startCol: ev.col,
        endCol: ev.col + len,
        trackId: ev.trackId,
        rawToken: ev.rawToken,
      });
    }
  }
  return out;
}

export function buildMeasureLineRangeMap(code: string): Map<number, { startLine: number; endLine: number }> {
  const map = new Map<number, { startLine: number; endLine: number }>();
  const lines = (code || '').split('\n');
  let curMeasure: number | null = null;
  let startLine = 1;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/\bmeasure\s+(\d+)\b/i);
    if (m) {
      if (curMeasure !== null) map.set(curMeasure, { startLine, endLine: i });
      curMeasure = parseInt(m[1], 10);
      startLine = i + 1;
    }
  }
  if (curMeasure !== null) map.set(curMeasure, { startLine, endLine: lines.length });
  return map;
}

export function findMeasureLineRange(
  map: Map<number, { startLine: number; endLine: number }>,
  measureNumber: number,
): { startLine: number; endLine: number } | null {
  return map.get(measureNumber) ?? null;
}

export function computeActiveMeasureScrollTarget(
  code: string,
  playheadBeat: number,
): ActiveMeasureScrollTarget | null {
  const measureNumber = Math.max(1, Math.floor(playheadBeat / 4) + 1);
  const range = findMeasureLineRange(buildMeasureLineRangeMap(code), measureNumber);
  return range ? { measureNumber, ...range } : null;
}

export function configureTenutoMonaco(monaco: Monaco): void {
  if (!monaco?.languages) return;
  const already = monaco.languages.getLanguages().some((l) => l.id === 'tenuto');
  if (!already) {
    monaco.languages.register({ id: 'tenuto' });
    monaco.languages.setMonarchTokensProvider('tenuto', {
      tokenizer: {
        root: [
          [/%%.*$/, 'comment'],
          [/\/\/.*$/, 'comment'],
          [/\b(tenuto|meta|def|group|clip|scene|groove|locator|measure|automation|macro|part|section)\b/, 'keyword'],
          [/\b(style|patch|volume|pan|fx|sends|macros|tempo|time|key|scale|title|seating|soundfont|sidechain)\b(?=\s*[:=])/, 'attribute.name'],
          [/^\s*[a-zA-Z_][a-zA-Z0-9_]*(?=\s*:)/, 'tag'],
          [/\$[a-zA-Z_][a-zA-Z0-9_]*/, 'variable.predefined'],
          [/"[^"]*"/, 'string'],
          [/(\[[^\]]+\]|[a-gA-GrR][#b]*[0-9]?)(:[0-9./]+)/, ['type', 'number.float']],
          [/\.[a-zA-Z_][a-zA-Z0-9_]*/, 'metatag'],
          [/\b\d+(\.\d+)?\b/, 'number'],
          [/[|{}[\]()@]/, 'delimiter'],
        ],
      },
    });
  }

  if (monaco.editor?.defineTheme) {
    monaco.editor.defineTheme('tenuto-midnight', {
      base: 'vs-dark',
      inherit: true,
      rules: [
        { token: 'comment', foreground: '64748b', fontStyle: 'italic' },
        { token: 'keyword', foreground: '60a5fa', fontStyle: 'bold' },
        { token: 'attribute.name', foreground: '7dd3fc' },
        { token: 'tag', foreground: 'fbbf24', fontStyle: 'bold' },
        { token: 'variable.predefined', foreground: 'fb923c' },
        { token: 'string', foreground: '4ade80' },
        { token: 'type', foreground: 'f8fafc', fontStyle: 'bold' },
        { token: 'number.float', foreground: '22d3ee' },
        { token: 'metatag', foreground: 'c084fc' },
        { token: 'number', foreground: '38bdf8' },
        { token: 'delimiter', foreground: '64748b' },
      ],
      colors: {
        'editor.background': '#060913',
        'editor.foreground': '#e2e8f0',
        'editorLineNumber.foreground': '#475569',
        'editorLineNumber.activeForeground': '#94a3b8',
        'editor.lineHighlightBackground': '#0d1527',
        'editor.selectionBackground': '#1e3a5f',
        'editorCursor.foreground': '#38bdf8',
        'editorGutter.background': '#060913',
      },
    });
  }
}

export default function CodeEditor({
  code,
  onChange,
  events = [],
  isPlaying = false,
  playheadBus,
  isVisible = true,
  isSaved = true,
  onPasteCode,
  onResetMemory,
}: CodeEditorProps) {
  const editorRef = useRef<any>(null);
  const monacoRef = useRef<Monaco | null>(null);
  const decorationsRef = useRef<string[]>([]);
  const lastScrolledMeasureRef = useRef<number>(-1);
  const [nowPlaying, setNowPlaying] = useState<{
    measure: number;
    trackId: string;
    token: string;
    line: number;
  } | null>(null);

  const measureMap = useMemo(() => buildMeasureLineRangeMap(code), [code]);
  const eventIndex = useMemo(() => IntervalTimeIndex.fromEvents(events || []), [events]);

  const handleMount = useCallback((editor: any, monaco: Monaco) => {
    editorRef.current = editor;
    monacoRef.current = monaco;
    configureTenutoMonaco(monaco);
    if (monaco?.editor?.setTheme) {
      monaco.editor.setTheme('tenuto-midnight');
    }
  }, []);

  // Measure-rate auto-scroll during playback
  useEffect(() => {
    if (!playheadBus || !isPlaying || !isVisible) {
      lastScrolledMeasureRef.current = -1;
      return;
    }
    return playheadBus.subscribeMeasure((snap) => {
      const m = Math.max(1, Math.floor(snap.quarterBeat / 4) + 1);
      if (m === lastScrolledMeasureRef.current) return;
      lastScrolledMeasureRef.current = m;
      const range = measureMap.get(m);
      if (range && editorRef.current?.revealLineInCenterIfOutsideViewport) {
        editorRef.current.revealLineInCenterIfOutsideViewport(range.startLine);
      }
    });
  }, [playheadBus, isPlaying, isVisible, measureMap]);

  // Beat-rate karaoke highlight + NOW PLAYING strip (O(log N + K) lookup)
  useEffect(() => {
    const clearDecorations = () => {
      if (editorRef.current?.deltaDecorations && decorationsRef.current.length > 0) {
        decorationsRef.current = editorRef.current.deltaDecorations(decorationsRef.current, []);
      }
    };
    if (!playheadBus || !isPlaying || !isVisible) {
      clearDecorations();
      setNowPlaying(null);
      return;
    }
    const unsub = playheadBus.subscribeBeat((snap) => {
      const whole = snap.quarterBeat / 4;
      const active = eventIndex.queryPoint(whole, { inclusiveEnd: false, startEps: 1e-4 });
      const measure = Math.max(1, Math.floor(snap.quarterBeat / 4) + 1);

      const withPos = active
        .map((it) => it.event)
        .filter((ev) => ev && ev.line && ev.col && ev.rawToken && !ev.pitch?.isRest);

      if (withPos.length > 0) {
        const lead = withPos[0];
        setNowPlaying({
          measure,
          trackId: lead.trackId || 'track',
          token: lead.rawToken || lead.pitch?.noteName || '',
          line: lead.line,
        });
      } else {
        setNowPlaying({ measure, trackId: '', token: '', line: 0 });
      }

      if (editorRef.current?.deltaDecorations && monacoRef.current) {
        const RangeCtor = monacoRef.current.Range;
        const nextDecs = withPos.slice(0, 12).map((ev) => {
          const coreLen = Math.max(1, extractCoreNoteAndDurationToken(ev.rawToken || '').length);
          return {
            range: new RangeCtor(ev.line, ev.col, ev.line, ev.col + coreLen),
            options: { inlineClassName: 'tenuto-karaoke-token-active' },
          };
        });
        decorationsRef.current = editorRef.current.deltaDecorations(decorationsRef.current, nextDecs);
      }
    }, true);

    return () => {
      unsub();
      clearDecorations();
    };
  }, [playheadBus, isPlaying, isVisible, eventIndex]);

  if (!isVisible) return null;

  return (
    <div className="flex flex-col h-full w-full bg-[#060913] overflow-hidden">
      {/* Code Pane Header Bar */}
      <div className="h-9 px-3 bg-[#0b1120] border-b border-slate-800/90 flex items-center justify-between gap-2 shrink-0 select-none">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-[11px] font-semibold tracking-wider text-slate-400 uppercase whitespace-nowrap">
            TENUTO SOURCE CODE (.TEN)
          </span>
          <span
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium border whitespace-nowrap ${
              isSaved
                ? 'bg-emerald-950/60 border-emerald-700/50 text-emerald-400'
                : 'bg-amber-950/60 border-amber-700/50 text-amber-300'
            }`}
          >
            <Check className="w-3 h-3" />
            <span>{isSaved ? 'Saved' : 'Saving...'}</span>
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <span className="text-[11px] text-slate-500 hidden xl:inline whitespace-nowrap">
            Single Source of Truth • Tab switches View
          </span>
          {onPasteCode && (
            <button
              type="button"
              onClick={onPasteCode}
              className="flex items-center gap-1 px-2 py-0.5 rounded bg-amber-950/40 hover:bg-amber-900/50 border border-amber-700/50 text-amber-200 text-[11px] font-medium cursor-pointer transition-colors whitespace-nowrap"
            >
              <ClipboardPaste className="w-3 h-3 text-amber-400" />
              <span>Paste .ten</span>
            </button>
          )}
          {onResetMemory && (
            <button
              type="button"
              onClick={onResetMemory}
              className="px-2 py-0.5 rounded bg-[#10182b] hover:bg-[#19253f] border border-slate-700/80 text-slate-300 text-[11px] font-medium cursor-pointer transition-colors whitespace-nowrap"
            >
              Reset Memory
            </button>
          )}
        </div>
      </div>

      {/* Live Karaoke NOW PLAYING Bar */}
      {isPlaying && nowPlaying && (
        <div className="h-8 px-3 bg-[#09161e] border-b border-emerald-900/60 flex items-center gap-2.5 shrink-0 select-none overflow-hidden">
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-950/80 border border-emerald-500/40 text-emerald-300 text-[11px] font-mono font-bold whitespace-nowrap">
            <Music className="w-3 h-3" />
            <span>NOW PLAYING M{nowPlaying.measure}</span>
          </span>
          {nowPlaying.token && (
            <div className="flex items-center gap-1.5 bg-[#060c14] border border-slate-800 rounded px-2 py-0.5 text-xs font-mono truncate">
              <span className="text-amber-400 font-semibold">{nowPlaying.trackId}:</span>
              <span className="text-slate-100 truncate">{nowPlaying.token}</span>
              {nowPlaying.line > 0 && <span className="text-slate-500 text-[10px] ml-1">L{nowPlaying.line}</span>}
            </div>
          )}
        </div>
      )}

      {/* Monaco Editor Surface */}
      <div className="flex-1 min-h-0 overflow-hidden">
        <Editor
          height="100%"
          defaultLanguage="tenuto"
          theme="tenuto-midnight"
          value={code}
          onChange={(v) => onChange(v ?? '')}
          onMount={handleMount}
          options={{
            minimap: { enabled: false },
            fontSize: 13,
            lineHeight: 20,
            fontFamily: "'JetBrains Mono', 'Fira Code', ui-monospace, SFMono-Regular, Menlo, monospace",
            lineNumbers: 'on',
            scrollBeyondLastLine: false,
            automaticLayout: true,
            tabSize: 2,
            renderLineHighlight: 'line',
            padding: { top: 8, bottom: 16 },
          }}
        />
      </div>
    </div>
  );
}
