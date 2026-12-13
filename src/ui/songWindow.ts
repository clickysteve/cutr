/**
 * SONG: the analysis results and the song's editable timing and structure. Everything the
 * analysis found can be corrected here: tempo, tap tempo, time signature, downbeat, alignment,
 * free time (no grid), and each section's kind.
 */
import type { App } from '../app/app';
import { fmtTime } from '../app/app';
import { SECTION_KINDS, type SectionKind } from '../analysis/model';
import type { Project } from '../project/schema';
import { mergeSectionWithNext, splitSection } from '../timeline/edit';
import { shiftDownbeat, tapTempo, type TempoMode } from '../timing/tempo';
import { el, setTip } from './dom';
import { GemSelect } from './gemSelect';
import { Button, NumBox } from './widgets';
import type { Workspace } from './workspace';

export function songWindow(ws: Workspace, app: App, actions: { loadSong: () => void; importLyrics: () => void }) {
  const win = ws.add({ id: 'song', title: 'SONG', x: 520, y: 120, w: 330, h: 290, closable: true, open: false });
  const b = win.body;
  let taps: number[] = [];

  const setTempo = (patch: Partial<Project['tempo']>, label: string) => {
    app.commit({ ...app.project, tempo: { ...app.project.tempo, ...patch } }, label);
    app.say(`${label}. The cuts follow the old grid until you press DIRECT (or DIRECT a region).`);
  };

  function build(): void {
    b.replaceChildren();
    const p = app.project;
    const an = app.analysis;
    new Button(b, [6, 4, 90, 15], 'LOAD SONG…', { tip: 'Load the song (WAV, MP3, FLAC, AAC, OGG). The original file is used unchanged for the export soundtrack.', onPress: () => actions.loadSong() });
    el('div', 'label small', b, [102, 8, 220], p.song ? `${p.song.name.toUpperCase()}  ${fmtTime(p.song.duration)}  ${Math.round(p.song.sampleRate / 100) / 10}KHZ` : 'NO SONG');
    if (!p.song) return;
    let y = 24;
    if (an) {
      const t = an.tempo;
      const line = el('div', 'label small wrap', b, [6, y, 316, 22], `ANALYSIS: ${t.bpm.toFixed(1)} BPM, CONFIDENCE ${Math.round(t.confidence * 100)}%${t.steady ? ', STEADY GRID' : t.confidence >= 0.3 ? ', DRIFTING (TRACKED BEATS)' : ', NO STEADY PULSE'}. ${an.sections.length} SECTIONS, ${an.drops.length} DROPS, ${an.builds.length} BUILDS, ${an.onsets.length} ONSETS.`);
      setTip(line, 'What the analysis found. Correct it below if it is wrong: the director follows these settings, not the raw analysis.');
    }
    y += 26;
    el('div', 'label small', b, [6, y + 3], 'TIMING');
    new GemSelect(b, [52, y, 96, 15], {
      label: 'Timing mode',
      tip: 'GRID: a constant tempo grid. BEATS: follow the detected beats (for drifting tempo). FREE: no grid; cuts follow onsets and phrasing.',
      options: [
        { value: 'grid', label: 'GRID' },
        { value: 'detected', label: 'BEATS', disabled: !an || an.tempo.beats.length < 8 },
        { value: 'free', label: 'FREE TIME' },
      ],
      value: p.tempo.mode,
      onChange: (v) => {
        const mode = v as TempoMode;
        const patch: Partial<Project['tempo']> = { mode };
        if (mode === 'detected' && an) Object.assign(patch, { beats: an.tempo.beats.slice(), downbeat: an.tempo.downbeat });
        setTempo(patch, `timing ${v === 'detected' ? 'beats' : v}`);
      },
    });
    el('div', 'label small', b, [156, y + 3], 'BPM');
    new NumBox(b, [180, y, 60, 15], {
      label: 'Tempo (BPM x10)',
      tip: 'Tempo in BPM (type e.g. 123.5). Setting it switches to GRID timing.',
      min: 200,
      max: 3000,
      pxPerUnit: 0.2,
      get: () => Math.round(app.project.tempo.bpm * 10),
      set: (v) => setTempo({ bpm: v / 10, mode: 'grid' }, 'tempo'),
      format: (v) => (v / 10).toFixed(1),
      entry: (text) => {
        const n = Number(text);
        if (!Number.isFinite(n) || n < 20 || n > 300) return false;
        setTempo({ bpm: n, mode: 'grid' }, 'tempo');
        return true;
      },
      anyText: true,
    });
    new Button(b, [244, y, 78, 15], 'TAP', {
      tip: 'Tap along to the beat (4 or more taps) to set the tempo.',
      onPress: () => {
        const now = performance.now() / 1000;
        taps = taps.filter((t) => now - t < 3);
        taps.push(now);
        const bpm = tapTempo(taps);
        if (bpm) setTempo({ bpm: Math.round(bpm * 10) / 10, mode: 'grid' }, 'tap tempo');
        else app.say(`Tap ${Math.max(1, 4 - taps.length)} more…`);
      },
    });
    y += 20;
    el('div', 'label small', b, [6, y + 3], 'BEATS/BAR');
    new NumBox(b, [64, y, 30, 15], {
      label: 'Beats per bar',
      tip: 'Time signature: beats per bar.',
      min: 2,
      max: 12,
      get: () => app.project.tempo.beatsPerBar,
      set: (v) => setTempo({ beatsPerBar: v }, 'beats per bar'),
    });
    el('div', 'label small', b, [102, y + 3], 'DOWNBEAT');
    new Button(b, [154, y, 30, 15], '-1', { tip: 'Move the downbeat (bar line) one beat earlier.', onPress: () => app.commit({ ...app.project, tempo: shiftDownbeat(app.project.tempo, -1) }, 'downbeat') });
    new Button(b, [186, y, 30, 15], '+1', { tip: 'Move the downbeat one beat later.', onPress: () => app.commit({ ...app.project, tempo: shiftDownbeat(app.project.tempo, 1) }, 'downbeat') });
    el('div', 'label small', b, [222, y + 3], 'NUDGE');
    new Button(b, [256, y, 32, 15], '-10', { tip: 'Shift the grid 10 ms earlier.', onPress: () => setTempo({ offset: Math.round((app.project.tempo.offset - 0.01) * 1000) / 1000 }, 'nudge grid') });
    new Button(b, [290, y, 32, 15], '+10', { tip: 'Shift the grid 10 ms later.', onPress: () => setTempo({ offset: Math.round((app.project.tempo.offset + 0.01) * 1000) / 1000 }, 'nudge grid') });

    // the section at the playhead
    y += 26;
    const t = app.preview.time;
    const i = p.sections.findIndex((s) => t >= s.start && t < s.end);
    const sec = p.sections[i];
    el('div', 'label', b, [6, y], 'SECTION AT PLAYHEAD');
    y += 14;
    if (sec) {
      el('div', 'label small', b, [6, y + 3, 316], `${i + 1}/${p.sections.length}  ${fmtTime(sec.start)}-${fmtTime(sec.end)}  GROUP ${sec.group}  ${Math.round(sec.confidence * 100)}%`);
      y += 18;
      el('div', 'label small', b, [6, y + 3], 'KIND');
      new GemSelect(b, [40, y, 110, 15], {
        label: 'Section kind',
        tip: 'What this section is. The director treats intros, choruses, drops and breakdowns differently. SECTION is neutral (labelled by letter).',
        options: SECTION_KINDS.map((k) => ({ value: k, label: k.toUpperCase() })),
        value: sec.kind,
        onChange: (v) => {
          const kind = v as SectionKind;
          const label = kind === 'section' ? sec.group : kind.toUpperCase();
          app.commit({ ...app.project, sections: app.project.sections.map((s) => (s.id === sec.id ? { ...s, kind, label, confidence: 1 } : s)), scenes: app.project.scenes.filter((sc) => sc.sectionId !== sec.id) }, 'section kind');
          app.say(`Section is now ${label}. Its scene was cleared: press DIRECT to generate it.`);
        },
      });
      new Button(b, [156, y, 80, 15], 'SPLIT HERE', { tip: 'Split the section at the playhead.', onPress: () => app.commit(splitSection(app.project, app.preview.time), 'split section') });
      new Button(b, [240, y, 82, 15], 'MERGE NEXT', { tip: 'Merge with the following section.', onPress: () => app.commit(mergeSectionWithNext(app.project, i), 'merge sections') }).disabled = i >= p.sections.length - 1;
    } else el('div', 'label small', b, [6, y + 3], 'NONE');
    y += 26;
    new Button(b, [6, y, 120, 15], 'RE-ANALYSE…', {
      tip: 'Run the analysis again (after changing beats per bar) and replace the structure with what it finds.',
      onPress: () => void app.reanalyse(true),
    });
    new Button(b, [130, y, 100, 15], 'LYRICS…', { tip: `Import lyrics (plain text or timestamped .lrc). ${p.lyrics.length} lines now.`, onPress: () => actions.importLyrics() });
    el('div', 'label small', b, [236, y + 3], `${p.lyrics.length} LYRIC LINES`);
  }

  app.on((c) => {
    if (!win.open) return;
    if ((c.has('project') || c.has('analysis') || c.has('song')) && !b.querySelector('.editing')) build();
  });
  return {
    win,
    show: () => {
      win.show();
      build();
    },
    rebuild: build,
  };
}
