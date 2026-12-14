/** Making projects, and seeding a project's editable timing and structure from the analysis. */
import type { SongAnalysis } from '../analysis/model';
import { sectionLabel } from '../analysis/structure';
import { NEUTRAL_CONTROLS } from '../director/controls';
import { newControls } from '../control/defaults';
import { PERSONALITY_BY_ID } from '../director/personalities';
import type { TempoMapData } from '../timing/tempo';
import { newId } from '../util/rng';
import { GENERATOR_VERSION, PROJECT_FORMAT, PROJECT_VERSION_BASE, type Project, type Section } from './schema';

export function newProject(name = 'UNTITLED', personality = 'public-access'): Project {
  const now = new Date().toISOString();
  const p = PERSONALITY_BY_ID[personality];
  return {
    format: PROJECT_FORMAT,
    version: PROJECT_VERSION_BASE,
    generator: GENERATOR_VERSION,
    id: newId('p'),
    name,
    created: now,
    modified: now,
    song: null,
    tempo: { mode: 'free', bpm: 120, offset: 0, beatsPerBar: 4 },
    sections: [],
    media: [],
    director: {
      personality,
      controls: p ? { ...p.controls } : { ...NEUTRAL_CONTROLS },
      seed: 1 + Math.floor(Math.random() * 999_999),
      reducedFlashing: true,
      useMedia: true,
    },
    scenes: [],
    titles: [],
    markers: [],
    lyrics: [],
    stems: [],
    output: { aspect: '16:9', height: 720, fps: 30, quality: 0.7, previewHeight: 360 },
    personalities: [],
    notes: {},
    controls: newControls('protected'),
    colourPersonalities: [],
  };
}

/** Tempo map from the analysis: a grid when steady, tracked beats when not, free when unsure. */
export function tempoFromAnalysis(a: SongAnalysis, beatsPerBar = 4): TempoMapData {
  const t = a.tempo;
  if (t.confidence < 0.3 || t.beats.length < 8) return { mode: 'free', bpm: t.bpm || 120, offset: 0, beatsPerBar };
  if (t.steady) return { mode: 'grid', bpm: t.bpm, offset: t.gridOffset, beatsPerBar };
  return { mode: 'detected', bpm: t.bpm, offset: t.gridOffset, beatsPerBar, beats: t.beats.slice(), downbeat: t.downbeat };
}

export function sectionsFromAnalysis(a: SongAnalysis): Section[] {
  const out = a.sections.map((s, i) => ({
    id: `sec${i}_${Math.round(s.start * 100)}`,
    start: Math.round(s.start * 1000) / 1000,
    end: Math.round(s.end * 1000) / 1000,
    label: sectionLabel(s),
    kind: s.kind,
    group: s.group,
    confidence: Math.round(s.confidence * 100) / 100,
    energy: Math.round(s.energy * 100) / 100,
  }));
  if (out.length) {
    out[0]!.start = 0;
    out[out.length - 1]!.end = Math.round(a.duration * 1000) / 1000;
  }
  return out;
}

/** Install an analysis into a project (song timing and structure; scenes are cleared). */
export function applyAnalysis(p: Project, a: SongAnalysis): Project {
  return { ...p, tempo: tempoFromAnalysis(a, p.tempo.beatsPerBar || 4), sections: sectionsFromAnalysis(a), scenes: [], titles: p.titles.filter((t) => t.origin === 'user') };
}

export function touch(p: Project): Project {
  return { ...p, modified: new Date().toISOString() };
}
