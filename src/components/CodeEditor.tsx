import React, { useCallback, useEffect, useMemo, useRef } from 'react';
import Editor, { Monaco } from '@monaco-editor/react';
import { PlayheadBus } from '../utils/IntervalTimeIndex';

export interface ActiveKaraokeToken {
  line: number;
  startCol: number;
  endCol: number;
  trackId?: string;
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
      out.push({ line: ev.line, startCol: ev.col, endCol: ev.col + len, trackId: ev.trackId });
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
  measureNumber: number
): { startLine: number; endLine: number } | null {
  return map.get(measureNumber) ?? null;
}

export function computeActiveMeasureScrollTarget(
  code: string,
  playheadBeat: number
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
          [/\b(tenuto|meta|def|group|clip|scene|groove|locator|measure|automation)\b/, 'keyword'],
          [/\b(style|patch|volume|pan|fx|sends|macros)\b/, 'attribute.name'],
          [/"[^"]*"/, 'string'],
          [/\b[a-gA-G][#b]*[0-9]:[0-9.]+\b/, 'type'],
          [/\.[a-zA-Z_][a-zA-Z0-9_]*/, 'variable'],
          [/\b\d+(\.\d+)?\b/, 'number'],
        ],
      },
    });
  }
}

export default function CodeEditor({
  code,
  onChange,
  isPlaying = false,
  playheadBus,
  isVisible = true,
}: CodeEditorProps) {
  const editorRef = useRef<any>(null);
  const lastScrolledMeasureRef = useRef<number>(-1);
  const measureMap = useMemo(() => buildMeasureLineRangeMap(code), [code]);

  const handleMount = useCallback((editor: any, monaco: Monaco) => {
    editorRef.current = editor;
    configureTenutoMonaco(monaco);
  }, []);

  useEffect(() => {
    if (!playheadBus || !isPlaying || !isVisible) return;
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

  if (!isVisible) return null;

  return (
    <div className="h-full w-full bg-[#1e1e1e] overflow-hidden">
      <Editor
        height="100%"
        defaultLanguage="tenuto"
        theme="vs-dark"
        value={code}
        onChange={(v) => onChange(v ?? '')}
        onMount={handleMount}
        options={{
          minimap: { enabled: false },
          fontSize: 13,
          lineNumbers: 'on',
          scrollBeyondLastLine: false,
          automaticLayout: true,
          tabSize: 2,
        }}
      />
    </div>
  );
}
