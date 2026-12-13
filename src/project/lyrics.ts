/**
 * Lyrics import: plain text (one line per line) or timestamped LRC ("[01:23.45] words").
 * No transcription: CUTR never sends audio anywhere. Plain lyrics have no times, so they are
 * spread over the song's sung-looking sections (verses, choruses, bridges) to be adjusted.
 */
import type { LyricLine, Section } from './schema';

const STAMP = /\[(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)\]/g;

export function parseLyrics(text: string): { lines: LyricLine[]; timed: boolean } {
  const out: LyricLine[] = [];
  let timed = false;
  for (const raw of text.replace(/\r/g, '').split('\n')) {
    // LRC metadata tags ([ar:...], [ti:...]) are skipped
    if (/^\s*\[[a-z]+:.*\]\s*$/i.test(raw)) continue;
    const stamps: number[] = [];
    let m: RegExpExecArray | null;
    STAMP.lastIndex = 0;
    while ((m = STAMP.exec(raw))) stamps.push(Number(m[1]) * 60 + Number(m[2]!.replace(':', '.')));
    const words = raw.replace(STAMP, '').trim();
    if (stamps.length) {
      timed = true;
      for (const t of stamps) out.push({ time: t, end: null, text: words });
    } else if (words) out.push({ time: null, end: null, text: words });
  }
  if (timed) {
    const t = out.filter((l) => l.time !== null).sort((a, b) => a.time! - b.time!);
    // an empty timestamped line ends the one before it
    for (let i = 0; i < t.length; i++) {
      const next = t[i + 1];
      if (next) t[i]!.end = next.time;
    }
    return { lines: t.filter((l) => l.text), timed };
  }
  return { lines: out, timed };
}

/** Give plain lyrics times: spread them evenly over the sections that look sung. */
export function placeUntimed(lines: LyricLine[], sections: Section[], duration: number): LyricLine[] {
  if (!lines.length) return lines;
  let spans = sections.filter((s) => ['verse', 'chorus', 'bridge', 'section', 'build'].includes(s.kind)).map((s) => [s.start, s.end] as [number, number]);
  if (!spans.length) spans = [[duration * 0.1, duration * 0.9]];
  const total = spans.reduce((a, [s, e]) => a + (e - s), 0);
  const per = total / lines.length;
  const out: LyricLine[] = [];
  let k = 0;
  for (const [s, e] of spans) {
    for (let t = s; t + per * 0.5 <= e && k < lines.length; t += per) {
      out.push({ ...lines[k]!, time: Math.round(t * 100) / 100, end: Math.round(Math.min(e, t + per) * 100) / 100 });
      k++;
    }
  }
  return out;
}
