import React, { useState, useMemo, useEffect } from 'react';
import {
  PUBLISHED_SONGS,
  PublishedSongEntry,
  PublishedSongRevision,
} from '../published/publishedSongs';
import {
  bumpSongVersion,
  diffSongVersions,
  VersionBumpType,
} from '../published/songDiffEngine';

const LOCAL_PUBLISHED_UPDATES_KEY = 'tenuto_published_local_updates_v1';

interface LocalSongOverride {
  version: string;
  updatedAt: string;
  measures: number;
  code: string;
  revisions: PublishedSongRevision[];
}

interface PublishedSongsModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentEditorCode: string;
  onLoadSong: (code: string) => void;
}

function countScoreMeasures(code: string): number {
  const matches = Array.from((code || '').matchAll(/^\s*measure\s+(\d+)\b/gm));
  if (matches.length === 0) return 0;
  return Math.max(...matches.map((m) => parseInt(m[1], 10)));
}

export default function PublishedSongsModal({
  isOpen,
  onClose,
  currentEditorCode,
  onLoadSong,
}: PublishedSongsModalProps) {
  const [localOverrides, setLocalOverrides] = useState<Record<string, LocalSongOverride>>(() => {
    try {
      const raw = window.localStorage?.getItem(LOCAL_PUBLISHED_UPDATES_KEY);
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  });

  const mergedSongs = useMemo<PublishedSongEntry[]>(() => {
    return PUBLISHED_SONGS.map((song) => {
      const over = localOverrides[song.id];
      if (!over) return song;
      return {
        ...song,
        version: over.version,
        updatedAt: over.updatedAt,
        measures: over.measures || song.measures,
        code: over.code,
        revisions: over.revisions,
      };
    });
  }, [localOverrides]);

  const [selectedSongId, setSelectedSongId] = useState<string>(
    () => PUBLISHED_SONGS[0]?.id || ''
  );
  const [activeTab, setActiveTab] = useState<'overview' | 'diff'>('overview');
  const [baseRevisionVer, setBaseRevisionVer] = useState<string>('');
  const [targetSourceMode, setTargetSourceMode] = useState<'editor' | string>('editor');
  const [bumpType, setBumpType] = useState<VersionBumpType>('patch');
  const [revisionNotes, setRevisionNotes] = useState<string>('');
  const [statusBanner, setStatusBanner] = useState<string | null>(null);

  const selectedSong = useMemo(
    () => mergedSongs.find((s) => s.id === selectedSongId) || mergedSongs[0],
    [mergedSongs, selectedSongId]
  );

  useEffect(() => {
    if (selectedSong) {
      setBaseRevisionVer(selectedSong.version);
      setTargetSourceMode('editor');
      setStatusBanner(null);
    }
  }, [selectedSong?.id, selectedSong?.version]);

  const baseRevision = useMemo<PublishedSongRevision | undefined>(() => {
    if (!selectedSong) return undefined;
    return (
      selectedSong.revisions.find((r) => r.version === baseRevisionVer) ||
      selectedSong.revisions[selectedSong.revisions.length - 1]
    );
  }, [selectedSong, baseRevisionVer]);

  const targetCode = useMemo(() => {
    if (!selectedSong) return '';
    if (targetSourceMode === 'editor') return currentEditorCode;
    const rev = selectedSong.revisions.find((r) => r.version === targetSourceMode);
    return rev ? rev.code : selectedSong.code;
  }, [selectedSong, targetSourceMode, currentEditorCode]);

  const diffResult = useMemo(() => {
    if (!isOpen || !selectedSong || activeTab !== 'diff') return null;
    const oldSrc = baseRevision ? baseRevision.code : selectedSong.code;
    const oldLbl = `${selectedSong.file} (v${baseRevision?.version || selectedSong.version})`;
    const newLbl =
      targetSourceMode === 'editor'
        ? 'Live Studio Editor'
        : `${selectedSong.file} (v${targetSourceMode})`;
    return diffSongVersions(oldSrc, targetCode, {
      oldLabel: oldLbl,
      newLabel: newLbl,
      contextLines: 3,
    });
  }, [isOpen, selectedSong, activeTab, baseRevision, targetCode, targetSourceMode]);

  const latestDiffAgainstEditor = useMemo(() => {
    if (!isOpen || !selectedSong || activeTab !== 'diff') return null;
    return diffSongVersions(selectedSong.code, currentEditorCode, {
      oldLabel: `${selectedSong.file}@v${selectedSong.version}`,
      newLabel: 'Live Studio Editor',
    });
  }, [isOpen, selectedSong, activeTab, currentEditorCode]);

  if (!isOpen || !selectedSong) return null;

  const nextBumpedVersion = bumpSongVersion(selectedSong.version, bumpType);
  const canCommitEditorUpdate = Boolean(latestDiffAgainstEditor?.hasChanges);

  const handleSaveUpdatedVersion = () => {
    if (!latestDiffAgainstEditor?.hasChanges) return;
    const today = new Date().toISOString().slice(0, 10);
    const notesText =
      revisionNotes.trim() ||
      `Updated ${selectedSong.title} to v${nextBumpedVersion}`;
    const newRevision: PublishedSongRevision = {
      version: nextBumpedVersion,
      file: `published/revisions/${selectedSong.id}/v${nextBumpedVersion}.txt`,
      updatedAt: today,
      notes: notesText,
      code: currentEditorCode,
    };

    const nextOverride: LocalSongOverride = {
      version: nextBumpedVersion,
      updatedAt: today,
      measures: countScoreMeasures(currentEditorCode) || selectedSong.measures,
      code: currentEditorCode,
      revisions: [...selectedSong.revisions, newRevision],
    };

    const nextMap = { ...localOverrides, [selectedSong.id]: nextOverride };
    setLocalOverrides(nextMap);
    try {
      window.localStorage?.setItem(
        LOCAL_PUBLISHED_UPDATES_KEY,
        JSON.stringify(nextMap)
      );
    } catch {
      // Ignore storage quota errors
    }

    // Trigger clean browser download of the updated .txt file so it can replace published/<id>.txt
    try {
      const blob = new Blob([currentEditorCode], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${selectedSong.id}.txt`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch {
      // Ignore Blob URL absence in JSDOM tests
    }

    setRevisionNotes('');
    setStatusBanner(
      `Updated ${selectedSong.title} to v${nextBumpedVersion} and downloaded ${selectedSong.id}.txt. Run "npm run songs:update -- ${selectedSong.id} ${bumpType}" after saving to published/ to commit the snapshot.`
    );
  };

  return (
    <div
      data-testid="published-songs-modal"
      role="dialog"
      aria-modal="true"
      aria-label="Published Songs Catalog and Version Diff"
      className="fixed inset-0 z-[120] bg-black/75 backdrop-blur-xs flex items-center justify-center p-4"
    >
      <div className="w-full max-w-5xl max-h-[88vh] bg-slate-950 border border-slate-700 rounded-xl shadow-2xl flex flex-col overflow-hidden text-slate-100">
        {/* Top Modal Header */}
        <div className="px-5 py-3.5 bg-slate-900 border-b border-slate-800 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3">
            <span className="px-2 py-0.5 rounded bg-indigo-500/20 border border-indigo-400/40 text-indigo-300 text-xs font-mono font-semibold">
              published/
            </span>
            <div>
              <h2 className="text-sm font-bold tracking-wide text-slate-100">
                Published Compositions &amp; Version Diff
              </h2>
              <p className="text-[11px] text-slate-400">
                Canonical verbatim <code className="text-slate-300">.txt</code> scores with semantic version tracking &amp; measure-level diffing
              </p>
            </div>
          </div>

          <button
            type="button"
            data-testid="close-published-songs-btn"
            aria-label="Close Published Songs Modal"
            onClick={onClose}
            className="px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 text-xs font-semibold cursor-pointer"
          >
            ✕ Close
          </button>
        </div>

        {/* Main Body: Left Catalog Rail + Right Inspector/Diff */}
        <div className="flex-1 grid grid-cols-1 md:grid-cols-12 min-h-0 overflow-hidden">
          {/* Left Rail: Published Song List */}
          <aside className="md:col-span-4 border-b md:border-b-0 md:border-r border-slate-800 bg-slate-900/50 p-3 overflow-y-auto flex flex-col gap-2">
            <div className="text-[10px] font-mono uppercase tracking-wider text-slate-400 px-1">
              Repository Catalog ({mergedSongs.length})
            </div>

            {mergedSongs.map((song) => {
              const active = song.id === selectedSong.id;
              return (
                <button
                  key={song.id}
                  type="button"
                  data-testid={`published-song-item-${song.id}`}
                  onClick={() => setSelectedSongId(song.id)}
                  className={`text-left p-3 rounded-lg border transition-colors cursor-pointer ${
                    active
                      ? 'bg-indigo-600/20 border-indigo-500/70 text-white'
                      : 'bg-slate-950/80 hover:bg-slate-900 border-slate-800 text-slate-300'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-xs truncate">{song.title}</span>
                    <span
                      data-testid={`published-song-version-${song.id}`}
                      className="px-1.5 py-0.5 rounded bg-emerald-500/20 border border-emerald-400/40 text-emerald-300 text-[10px] font-mono font-bold shrink-0"
                    >
                      v{song.version}
                    </span>
                  </div>
                  <div className="mt-1 text-[11px] text-slate-400 truncate">{song.genre}</div>
                  <div className="mt-1.5 flex items-center justify-between text-[10px] font-mono text-slate-500">
                    <span>{song.measures} measures</span>
                    <span>Updated {song.updatedAt}</span>
                  </div>
                </button>
              );
            })}
          </aside>

          {/* Right Pane: Song Details, Revisions & Measure Diff */}
          <section className="md:col-span-8 flex flex-col min-h-0 overflow-hidden bg-slate-950">
            {/* Sub-Header & Tabs */}
            <div className="px-4 py-3 border-b border-slate-800 bg-slate-900/40 flex flex-wrap items-center justify-between gap-2 shrink-0">
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-bold text-white">{selectedSong.title}</h3>
                  <span className="px-2 py-0.5 rounded bg-emerald-500/20 border border-emerald-400/50 text-emerald-300 text-xs font-mono font-bold">
                    v{selectedSong.version}
                  </span>
                </div>
                <div className="text-[11px] font-mono text-slate-400 mt-0.5">
                  {selectedSong.file} • {selectedSong.measures} measures •{' '}
                  {selectedSong.code.split(/\r?\n/).length} lines
                </div>
              </div>

              <div className="flex items-center gap-2">
                <div className="flex items-center bg-slate-900 border border-slate-800 rounded-md p-0.5 text-xs font-mono">
                  <button
                    type="button"
                    data-testid="published-tab-overview"
                    onClick={() => setActiveTab('overview')}
                    className={`px-2.5 py-1 rounded cursor-pointer ${
                      activeTab === 'overview'
                        ? 'bg-indigo-600 text-white font-semibold'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    Overview &amp; History
                  </button>
                  <button
                    type="button"
                    data-testid="published-tab-diff"
                    onClick={() => setActiveTab('diff')}
                    className={`px-2.5 py-1 rounded cursor-pointer ${
                      activeTab === 'diff'
                        ? 'bg-indigo-600 text-white font-semibold'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    Diff &amp; Update Version
                  </button>
                </div>

                <button
                  type="button"
                  data-testid="load-published-song-btn"
                  onClick={() => onLoadSong(selectedSong.code)}
                  className="px-3 py-1.5 rounded-md bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold cursor-pointer shadow-xs"
                >
                  Load in Studio
                </button>
              </div>
            </div>

            {statusBanner && (
              <div
                data-testid="published-version-status"
                className="mx-4 mt-3 px-3 py-2 rounded-md bg-emerald-500/15 border border-emerald-400/40 text-emerald-200 text-xs font-mono shrink-0"
              >
                {statusBanner}
              </div>
            )}

            {activeTab === 'overview' ? (
              <div className="flex-1 p-4 overflow-y-auto space-y-4">
                <div className="p-3.5 rounded-lg bg-slate-900/70 border border-slate-800 space-y-2">
                  <div className="text-xs font-semibold text-slate-200">
                    Revision History ({selectedSong.revisions.length})
                  </div>
                  <div className="space-y-2">
                    {[...selectedSong.revisions].reverse().map((rev) => (
                      <div
                        key={rev.version}
                        className="p-2.5 rounded bg-slate-950 border border-slate-800 flex items-center justify-between gap-3"
                      >
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="px-1.5 py-0.5 rounded bg-indigo-500/20 border border-indigo-400/40 text-indigo-300 text-[11px] font-mono font-bold">
                              v{rev.version}
                            </span>
                            <span className="text-[11px] font-mono text-slate-400">
                              {rev.updatedAt}
                            </span>
                            <span className="text-[11px] font-mono text-slate-500 truncate">
                              {rev.file}
                            </span>
                          </div>
                          <p className="text-xs text-slate-300 mt-1">{rev.notes}</p>
                        </div>
                        <button
                          type="button"
                          onClick={() => onLoadSong(rev.code)}
                          className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-[11px] font-semibold shrink-0 cursor-pointer"
                        >
                          Load v{rev.version}
                        </button>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="p-3.5 rounded-lg bg-slate-900/70 border border-slate-800 space-y-1.5">
                  <div className="text-xs font-semibold text-slate-200">
                    Repository CLI Workflow
                  </div>
                  <p className="text-[11px] text-slate-400">
                    Edit <code className="text-slate-200">{selectedSong.file}</code> (or load it in Studio, edit, and click <b>Diff &amp; Update Version</b>), then run:
                  </p>
                  <pre className="p-2.5 rounded bg-slate-950 border border-slate-800 text-[11px] font-mono text-cyan-300 overflow-x-auto">
{`npm run songs:diff -- ${selectedSong.id}
npm run songs:update -- ${selectedSong.id} patch "Describe musical changes"`}
                  </pre>
                </div>
              </div>
            ) : (
              <div className="flex-1 p-4 overflow-y-auto space-y-3">
                {/* Diff Selector Controls */}
                <div className="p-3 rounded-lg bg-slate-900/80 border border-slate-800 flex flex-wrap items-center gap-3 text-xs">
                  <div className="flex items-center gap-1.5">
                    <span className="text-slate-400 font-mono">Base:</span>
                    <select
                      aria-label="Diff Base Revision"
                      value={baseRevision?.version || selectedSong.version}
                      onChange={(e) => setBaseRevisionVer(e.target.value)}
                      className="bg-slate-950 border border-slate-700 rounded px-2 py-1 font-mono text-slate-200"
                    >
                      {selectedSong.revisions.map((r) => (
                        <option key={r.version} value={r.version}>
                          v{r.version} ({r.updatedAt})
                        </option>
                      ))}
                    </select>
                  </div>

                  <span className="text-slate-500 font-mono">→</span>

                  <div className="flex items-center gap-1.5">
                    <span className="text-slate-400 font-mono">Compare To:</span>
                    <select
                      aria-label="Diff Target Source"
                      value={targetSourceMode}
                      onChange={(e) => setTargetSourceMode(e.target.value)}
                      className="bg-slate-950 border border-slate-700 rounded px-2 py-1 font-mono text-amber-300"
                    >
                      <option value="editor">Live Studio Editor (Working Copy)</option>
                      {selectedSong.revisions.map((r) => (
                        <option key={r.version} value={r.version}>
                          Snapshot v{r.version}
                        </option>
                      ))}
                    </select>
                  </div>

                  {diffResult && (
                    <div className="ml-auto flex items-center gap-2 font-mono text-[11px]">
                      <span className="px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/40 text-emerald-300">
                        +{diffResult.addedLines}
                      </span>
                      <span className="px-2 py-0.5 rounded bg-rose-500/15 border border-rose-500/40 text-rose-300">
                        -{diffResult.removedLines}
                      </span>
                      {diffResult.changedMeasures.length > 0 && (
                        <span className="px-2 py-0.5 rounded bg-indigo-500/15 border border-indigo-500/40 text-indigo-300">
                          Measures:{' '}
                          {diffResult.changedMeasures
                            .slice(0, 8)
                            .map((m) => `M${m}`)
                            .join(', ')}
                          {diffResult.changedMeasures.length > 8 ? '…' : ''}
                        </span>
                      )}
                    </div>
                  )}
                </div>

                {/* Bump & Publish Updated Song Version Box */}
                <div className="p-3 rounded-lg bg-slate-900/60 border border-slate-800 flex flex-wrap items-center gap-2.5 text-xs">
                  <span className="font-semibold text-slate-200">Bump Version on Update:</span>
                  <select
                    aria-label="Version Bump Level"
                    value={bumpType}
                    onChange={(e) => setBumpType(e.target.value as VersionBumpType)}
                    className="bg-slate-950 border border-slate-700 rounded px-2 py-1 font-mono text-emerald-300"
                  >
                    <option value="patch">patch → v{bumpSongVersion(selectedSong.version, 'patch')}</option>
                    <option value="minor">minor → v{bumpSongVersion(selectedSong.version, 'minor')}</option>
                    <option value="major">major → v{bumpSongVersion(selectedSong.version, 'major')}</option>
                  </select>

                  <input
                    type="text"
                    aria-label="Revision Notes"
                    placeholder="Revision notes (e.g. Revoiced horns in measure 21)..."
                    value={revisionNotes}
                    onChange={(e) => setRevisionNotes(e.target.value)}
                    className="flex-1 min-w-[200px] bg-slate-950 border border-slate-700 rounded px-2.5 py-1 text-slate-200 placeholder:text-slate-500"
                  />

                  <button
                    type="button"
                    data-testid="commit-song-version-btn"
                    disabled={!canCommitEditorUpdate}
                    onClick={handleSaveUpdatedVersion}
                    className={`px-3 py-1.5 rounded font-semibold font-mono transition-colors ${
                      canCommitEditorUpdate
                        ? 'bg-emerald-600 hover:bg-emerald-500 text-white cursor-pointer'
                        : 'bg-slate-800 text-slate-500 cursor-not-allowed'
                    }`}
                    title={
                      canCommitEditorUpdate
                        ? `Bump version to v${nextBumpedVersion} and download updated .txt`
                        : 'Load this song into Studio and make an edit first so the version bumps on actual changes'
                    }
                  >
                    Update to v{nextBumpedVersion} &amp; Download .txt
                  </button>
                </div>

                {/* Unified Diff Output */}
                <div
                  data-testid="song-diff-viewer"
                  className="rounded-lg border border-slate-800 bg-[#090D16] overflow-hidden"
                >
                  {!diffResult || !diffResult.hasChanges ? (
                    <div className="p-6 text-center text-xs font-mono text-slate-400">
                      No differences between selected versions (exact verbatim match).
                    </div>
                  ) : (
                    <div className="max-h-[42vh] overflow-auto font-mono text-[11px] leading-5">
                      {diffResult.hunks.map((hunk, hIdx) => (
                        <div key={hIdx} className="border-b border-slate-800/80 last:border-b-0">
                          <div className="px-3 py-1 bg-indigo-950/50 text-indigo-300 border-y border-indigo-500/20">
                            @@ -{hunk.oldStart},{hunk.oldLines} +{hunk.newStart},{hunk.newLines} @@{' '}
                            <span className="font-semibold text-amber-300">{hunk.headerContext}</span>
                          </div>
                          {hunk.lines.map((ln, lIdx) => (
                            <div
                              key={lIdx}
                              className={`px-3 flex whitespace-pre ${
                                ln.type === 'add'
                                  ? 'bg-emerald-950/45 text-emerald-200'
                                  : ln.type === 'remove'
                                    ? 'bg-rose-950/45 text-rose-200'
                                    : 'text-slate-400'
                              }`}
                            >
                              <span className="w-10 shrink-0 text-right pr-2 text-slate-600 select-none">
                                {ln.oldLineNumber ?? ''}
                              </span>
                              <span className="w-10 shrink-0 text-right pr-2 text-slate-600 select-none">
                                {ln.newLineNumber ?? ''}
                              </span>
                              <span className="w-4 shrink-0 select-none font-bold">
                                {ln.type === 'add' ? '+' : ln.type === 'remove' ? '-' : ' '}
                              </span>
                              <span>{ln.content}</span>
                            </div>
                          ))}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
