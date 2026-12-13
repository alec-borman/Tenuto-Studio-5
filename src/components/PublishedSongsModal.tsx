import React, { useMemo, useState } from 'react';
import { PUBLISHED_SONGS, PublishedSongEntry } from '../published/publishedSongs';
import { diffSongVersions } from '../published/songDiffEngine';

export interface PublishedSongsModalProps {
  isOpen: boolean;
  onClose: () => void;
  onLoadIntoEditor?: (code: string, title?: string) => void;
}

export default function PublishedSongsModal({ isOpen, onClose, onLoadIntoEditor }: PublishedSongsModalProps) {
  const songs: PublishedSongEntry[] = PUBLISHED_SONGS;
  const [selectedId, setSelectedId] = useState<string>(songs[0]?.id ?? '');
  const [compareFrom, setCompareFrom] = useState<string>('');
  const [compareTo, setCompareTo] = useState<string>('');

  const song = useMemo(() => songs.find((s) => s.id === selectedId) ?? songs[0] ?? null, [songs, selectedId]);
  const revisions = song?.revisions ?? [];

  const diffResult = useMemo(() => {
    if (!song || !compareFrom || !compareTo || compareFrom === compareTo) return null;
    const revA = revisions.find((r) => r.version === compareFrom);
    const revB = revisions.find((r) => r.version === compareTo);
    if (!revA || !revB) return null;
    return diffSongVersions(revA.code, revB.code);
  }, [song, revisions, compareFrom, compareTo]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4 text-xs text-zinc-100">
      <div className="bg-zinc-950 border border-zinc-700 rounded-lg w-full max-w-4xl max-h-[85vh] flex flex-col overflow-hidden">
        <div className="flex items-center justify-between px-4 py-2.5 border-b border-zinc-800">
          <span className="font-semibold text-sky-400">Published Songs & Version Diff</span>
          <button type="button" onClick={onClose} className="px-2 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700">
            Close
          </button>
        </div>

        <div className="p-4 flex flex-col gap-3 overflow-y-auto">
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={song?.id ?? ''}
              onChange={(e) => setSelectedId(e.target.value)}
              className="bg-zinc-900 border border-zinc-700 rounded px-2 py-1"
            >
              {songs.map((s) => (
                <option key={s.id} value={s.id}>{s.title} (v{s.version})</option>
              ))}
            </select>

            {song && onLoadIntoEditor && (
              <button
                type="button"
                onClick={() => { onLoadIntoEditor(song.code, song.title); onClose(); }}
                className="px-2.5 py-1 rounded bg-sky-600 hover:bg-sky-500 text-white font-medium"
              >
                Load into Editor
              </button>
            )}

            {revisions.length >= 2 && (
              <>
                <select value={compareFrom} onChange={(e) => setCompareFrom(e.target.value)} className="bg-zinc-900 border border-zinc-700 rounded px-2 py-1">
                  <option value="">Diff From…</option>
                  {revisions.map((r) => <option key={r.version} value={r.version}>v{r.version}</option>)}
                </select>
                <select value={compareTo} onChange={(e) => setCompareTo(e.target.value)} className="bg-zinc-900 border border-zinc-700 rounded px-2 py-1">
                  <option value="">Diff To…</option>
                  {revisions.map((r) => <option key={r.version} value={r.version}>v{r.version}</option>)}
                </select>
              </>
            )}
          </div>

          {diffResult ? (
            <div className="font-mono text-[11px] bg-zinc-900 border border-zinc-800 rounded p-2 max-h-96 overflow-auto">
              <div className="text-zinc-400 mb-2">+{diffResult.addedLines} / -{diffResult.removedLines} lines</div>
              {diffResult.hunks.flatMap((h) => h.lines).slice(0, 400).map((line, idx) => (
                <div
                  key={idx}
                  className={
                    line.type === 'add' ? 'bg-emerald-950/60 text-emerald-300' :
                    line.type === 'remove' ? 'bg-rose-950/60 text-rose-300' : 'text-zinc-400'
                  }
                >
                  {line.type === 'add' ? '+' : line.type === 'remove' ? '-' : ' '} {line.content}
                </div>
              ))}
            </div>
          ) : song ? (
            <pre className="font-mono text-[11px] bg-zinc-900 border border-zinc-800 rounded p-3 max-h-96 overflow-auto whitespace-pre-wrap">
              {song.code.slice(0, 20000)}
            </pre>
          ) : (
            <div className="text-zinc-500">No published songs found.</div>
          )}
        </div>
      </div>
    </div>
  );
}
