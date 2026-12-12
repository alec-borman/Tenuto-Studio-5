import manifestData from '../../published/manifest.json';

export interface PublishedSongRevisionMeta {
  version: string;
  file: string;
  updatedAt: string;
  notes: string;
}

export interface PublishedSongRevision extends PublishedSongRevisionMeta {
  code: string;
}

export interface PublishedSongEntry {
  id: string;
  title: string;
  version: string;
  file: string;
  genre: string;
  measures: number;
  createdAt: string;
  updatedAt: string;
  code: string;
  revisions: PublishedSongRevision[];
}

const rawPublishedFiles: Record<string, string> =
  typeof (import.meta as any).glob === 'function'
    ? (import.meta as any).glob('../../published/*.txt', {
        query: '?raw',
        import: 'default',
        eager: true,
      })
    : {};

const rawRevisionFiles: Record<string, string> =
  typeof (import.meta as any).glob === 'function'
    ? (import.meta as any).glob('../../published/revisions/**/*.txt', {
        query: '?raw',
        import: 'default',
        eager: true,
      })
    : {};

function resolveBundledText(
  relativeRepoPath: string,
  table: Record<string, string>
): string {
  const normalized = relativeRepoPath.replace(/^\/+/, '');
  const expectedKey = `../../${normalized}`;
  if (typeof table[expectedKey] === 'string') {
    return table[expectedKey];
  }
  for (const [k, val] of Object.entries(table)) {
    if (k.endsWith(normalized) && typeof val === 'string') {
      return val;
    }
  }
  return '';
}

export const PUBLISHED_SONGS: PublishedSongEntry[] = ((manifestData as any)?.songs || []).map(
  (song: any): PublishedSongEntry => {
    const code = resolveBundledText(song.file, rawPublishedFiles);
    const revisions: PublishedSongRevision[] = (song.revisions || []).map(
      (rev: PublishedSongRevisionMeta): PublishedSongRevision => ({
        ...rev,
        code: resolveBundledText(rev.file, rawRevisionFiles) || code,
      })
    );

    return {
      id: String(song.id),
      title: String(song.title),
      version: String(song.version),
      file: String(song.file),
      genre: String(song.genre || 'Composition'),
      measures: Number(song.measures || 0),
      createdAt: String(song.createdAt || ''),
      updatedAt: String(song.updatedAt || ''),
      code,
      revisions,
    };
  }
);

export function getPublishedSongById(id: string): PublishedSongEntry | undefined {
  return PUBLISHED_SONGS.find((s) => s.id === id);
}
