import { describe, expect, it } from 'vitest';
import { MemorySampleStore, sampleFromBytes } from '@slopfactory/core/storage';
import { MediaLibrary, defaultItem } from '../src/media/library';
import { HASH_FULL_LIMIT, MemoryBlobStore, hashBlob } from '../src/media/store';
import { makeBundle, openBundle } from '../src/project/bundle';
import { newProject } from '../src/project/create';
import { serializeProject } from '../src/project/io';
import { parseLyrics, placeUntimed } from '../src/project/lyrics';
import type { Section } from '../src/project/schema';

const bytes = (s: string) => new TextEncoder().encode(s);

describe('lyrics', () => {
  it('reads plain lines, skipping blanks', () => {
    const r = parseLyrics('first line\n\n  second line  \r\nthird');
    expect(r.timed).toBe(false);
    expect(r.lines.map((l) => l.text)).toEqual(['first line', 'second line', 'third']);
    expect(r.lines.every((l) => l.time === null)).toBe(true);
  });

  it('reads LRC: metadata skipped, several stamps per line, empty stamps end lines', () => {
    const r = parseLyrics('[ar:Someone]\n[ti:Song]\n[00:12.50]hello\n[00:20.00][01:05.25]again\n[00:24.00]\n[00:30.00]last');
    expect(r.timed).toBe(true);
    const timed = r.lines.filter((l) => l.text);
    expect(timed.map((l) => [l.time, l.text])).toEqual([[12.5, 'hello'], [20, 'again'], [30, 'last'], [65.25, 'again']]);
    expect(timed.find((l) => l.time === 20)!.end).toBe(24);
  });

  it('spreads untimed lines over the sung sections, in order and inside them', () => {
    const sec = (start: number, end: number, kind: Section['kind']): Section => ({ id: String(start), start, end, label: kind, kind, group: 'A', confidence: 0.8, energy: 0.5 });
    const sections = [sec(0, 10, 'intro'), sec(10, 30, 'verse'), sec(30, 40, 'breakdown'), sec(40, 60, 'chorus')];
    const placed = placeUntimed(parseLyrics('a\nb\nc\nd').lines, sections, 60);
    expect(placed.map((l) => l.text)).toEqual(['a', 'b', 'c', 'd']);
    for (const l of placed) {
      const inside = sections.some((s) => (s.kind === 'verse' || s.kind === 'chorus') && l.time! >= s.start && l.end! <= s.end + 1e-9);
      expect(inside).toBe(true);
    }
    for (let i = 1; i < placed.length; i++) expect(placed[i]!.time!).toBeGreaterThan(placed[i - 1]!.time!);
  });
});

describe('content hashes', () => {
  it('hashes small files whole and identical content identically', async () => {
    const a = await hashBlob(new Blob([bytes('same bytes')]));
    const b = await hashBlob(new Blob([bytes('same bytes')]));
    const c = await hashBlob(new Blob([bytes('other bytes')]));
    expect(a.mode).toBe('full');
    expect(a.id).toBe(b.id);
    expect(a.id).not.toBe(c.id);
  });

  it('samples very large files instead of reading them whole', async () => {
    const big = new Uint8Array(HASH_FULL_LIMIT + 1024);
    big[big.length - 1] = 7;
    const h = await hashBlob(new Blob([big]));
    expect(h.mode).toBe('sampled');
    expect(h.id.startsWith('s')).toBe(true);
    big[big.length - 1] = 8; // the tail is sampled, so a change there changes the hash
    expect((await hashBlob(new Blob([big]))).id).not.toBe(h.id);
  });
});

describe('relinking', () => {
  it('accepts the same content, and refuses different content unless forced', async () => {
    const lib = new MediaLibrary(new MemoryBlobStore());
    const original = new File([bytes('the words')], 'words.txt', { type: 'text/plain' });
    const { id, mode } = await hashBlob(original);
    const item = defaultItem('m1', 'text', 'words.txt', id, mode, original.size, 'text/plain');
    expect((await lib.checkMissing([item])).length).toBe(1);
    expect(item.missing).toBe(true);

    const other = new File([bytes('other words')], 'words.txt', { type: 'text/plain' });
    expect(await lib.relink(item, other)).toBe('different');
    expect(item.hash).toBe(id);
    expect(item.missing).toBe(true);

    expect(await lib.relink(item, new File([bytes('the words')], 'renamed.txt', { type: 'text/plain' }))).toBe('ok');
    expect(item.missing).toBe(false);
    expect(item.text).toBe('the words');
    expect((await lib.checkMissing([item])).length).toBe(0);

    expect(await lib.relink(item, other, true)).toBe('different');
    expect(item.hash).not.toBe(id);
    expect(item.text).toBe('other words');
  });
});

describe('portable bundles', () => {
  it('pack the project, song and media, and open them into empty storage', async () => {
    const songs = new MemorySampleStore();
    const blobs = new MemoryBlobStore();
    const songBytes = bytes('RIFF....not really a wav, but bytes are bytes').buffer as ArrayBuffer;
    const song = await sampleFromBytes(songBytes, 'tune.wav', 'audio/wav');
    await songs.put(song);
    const clip = new Blob([bytes('pretend video')], { type: 'video/mp4' });
    const { id: clipHash, mode } = await hashBlob(clip);
    await blobs.put({ id: clipHash, name: 'clip.mp4', type: 'video/mp4', size: clip.size, added: 0, hashMode: mode }, clip);

    const p = newProject('BUNDLE TEST');
    p.song = { mediaId: 'song', name: 'tune.wav', hash: song.id, duration: 1, sampleRate: 44100, channels: 2, bytes: songBytes.byteLength };
    p.media = [defaultItem('m1', 'video', 'clip.mp4', clipHash, mode, clip.size, 'video/mp4')];

    const { bytes: zip, missing } = await makeBundle(p, songs, blobs);
    expect(missing).toEqual([]);

    const songs2 = new MemorySampleStore();
    const blobs2 = new MemoryBlobStore();
    const { project } = await openBundle(zip, songs2, blobs2);
    expect(serializeProject(project)).toBe(serializeProject(p));
    const s2 = await songs2.get(song.id);
    expect(s2 && new Uint8Array(s2.bytes)).toEqual(new Uint8Array(songBytes));
    const c2 = await blobs2.get(clipHash);
    expect(c2 && (await c2.blob.text())).toBe('pretend video');
  });

  it('report media that is not in storage instead of failing', async () => {
    const p = newProject('INCOMPLETE');
    p.media = [defaultItem('m1', 'image', 'gone.png', 'deadbeef', 'full', 10, 'image/png')];
    const { missing } = await makeBundle(p, new MemorySampleStore(), new MemoryBlobStore());
    expect(missing).toEqual(['gone.png']);
  });
});
