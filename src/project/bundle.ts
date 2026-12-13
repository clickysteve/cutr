/**
 * Portable projects (.cutr.zip): the project file plus the song and every media file, in
 * Slop Factory Core's bundle format, so a project can move to another browser or machine.
 * Each stored file is named "<role>|<id>|<original name>" so it can be matched back to the
 * project's song or media item whatever its hash mode.
 */
import { readBundle, writeBundle, type SampleStore, type StoredSample } from '@slopfactory/core/storage';
import type { BlobStore } from '../media/store';
import { parseProject, serializeProject, projectFileName } from './io';
import type { Project } from './schema';

export const BUNDLE_APP = 'cutr';

export async function makeBundle(p: Project, songs: SampleStore, blobs: BlobStore, onProgress?: (s: string) => void): Promise<{ bytes: Uint8Array; missing: string[] }> {
  const samples: StoredSample[] = [];
  const missing: string[] = [];
  if (p.song) {
    const s = await songs.get(p.song.hash);
    if (s) samples.push({ ...s, name: `song|song|${p.song.name}` });
    else missing.push(p.song.name);
  }
  for (const m of p.media) {
    onProgress?.(`Packing ${m.name}`);
    const rec = await blobs.get(m.hash);
    if (!rec) {
      missing.push(m.name);
      continue;
    }
    samples.push({ id: m.hash, name: `media|${m.id}|${m.name}`, type: m.mime, size: m.bytes, added: Date.now(), bytes: await rec.blob.arrayBuffer() });
  }
  const bytes = writeBundle(BUNDLE_APP, { name: projectFileName(p), text: serializeProject(p) }, samples);
  return { bytes, missing };
}

export async function openBundle(bytes: Uint8Array, songs: SampleStore, blobs: BlobStore): Promise<{ project: Project; warnings: string[] }> {
  const b = await readBundle(bytes, BUNDLE_APP);
  const { project, warnings } = parseProject(b.projectText);
  warnings.push(...b.problems);
  for (const s of b.samples) {
    const [role, id] = s.name.split('|');
    if (role === 'song' && project.song) {
      await songs.put({ ...s, id: project.song.hash, name: project.song.name });
    } else if (role === 'media') {
      const m = project.media.find((x) => x.id === id);
      if (!m) continue;
      await blobs.put({ id: m.hash, name: m.name, type: m.mime, size: s.bytes.byteLength, added: Date.now(), hashMode: m.hashMode }, new Blob([s.bytes], { type: m.mime }));
    }
  }
  return { project, warnings };
}
