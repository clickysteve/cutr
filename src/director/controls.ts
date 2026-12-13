/** The fourteen director controls: inputs to generation, not live effect knobs. */
import type { ControlId, Controls } from '../project/schema';

export interface ControlDef {
  id: ControlId;
  name: string;
  /** what it changes in the generated video */
  tip: string;
}

export const CONTROLS: ControlDef[] = [
  { id: 'cutRate', name: 'CUT RATE', tip: 'How often the picture changes. Low holds shots for phrases; high cuts on beats and half-beats.' },
  { id: 'intensity', name: 'INTENSITY', tip: 'How hard each look is pushed: amount of feedback, distortion and processing per shot.' },
  { id: 'chaos', name: 'CHAOS', tip: 'Irregularity: uneven shot lengths, off-grid cuts, unexpected parameter jumps.' },
  { id: 'sync', name: 'SYNC', tip: 'How tightly cuts and movement lock to beats and onsets. Low drifts free of the grid.' },
  { id: 'continuity', name: 'CONTINUITY', tip: 'How much consecutive shots share sources and looks. High feels like one scene; low like channel hopping.' },
  { id: 'variation', name: 'VARIATION', tip: 'How different repeated sections are. Low makes every chorus look the same; high reinvents each one.' },
  { id: 'motion', name: 'MOTION', tip: 'Camera-like movement: zooms, drifts, rotation and source speed.' },
  { id: 'feedback', name: 'FEEDBACK', tip: 'Preference for video feedback looks: tunnels, trails, recursion.' },
  { id: 'decay', name: 'DECAY', tip: 'How long reactions last. Low snaps back after each hit; high leaves trails and smears.' },
  { id: 'digital', name: 'DIGITAL', tip: 'Analogue tape and broadcast faults (low) versus digital glitch, blocks and sorting (high).' },
  { id: 'colour', name: 'COLOUR', tip: 'From monochrome (low) through natural to saturated, shifting colour (high).' },
  { id: 'restraint', name: 'RESTRAINT', tip: 'Holds effects back for the moments that earn them. High saves the big looks for drops and choruses.' },
  { id: 'dynamics', name: 'DYNAMICS', tip: 'How much the music\'s energy arc shapes the video: quiet sections calmer, loud sections wilder.' },
  { id: 'surprise', name: 'SURPRISE', tip: 'Chance of wildcard shots and rare looks that break the personality\'s habits.' },
];

export const CONTROL_IDS = CONTROLS.map((c) => c.id);

export const NEUTRAL_CONTROLS: Controls = Object.fromEntries(CONTROL_IDS.map((id) => [id, 0.5])) as Controls;

/** Fill missing or out-of-range values (for loaded projects and custom personalities). */
export function sanitiseControls(c: Partial<Record<string, unknown>> | undefined, fallback: Controls = NEUTRAL_CONTROLS): Controls {
  const out = { ...fallback };
  for (const id of CONTROL_IDS) {
    const v = c?.[id];
    if (typeof v === 'number' && Number.isFinite(v)) out[id] = Math.min(1, Math.max(0, v));
  }
  return out;
}

/** Settings that may produce harsh flashing even with the safety limiter (for a warning). */
export function flashRisk(c: Controls, reducedFlashing: boolean): string | null {
  const score = c.cutRate * 0.4 + c.chaos * 0.25 + c.intensity * 0.2 + c.surprise * 0.15 - c.restraint * 0.3;
  if (!reducedFlashing && score > 0.55) return 'These settings with reduced flashing OFF can produce rapid flashing and strobing.';
  if (score > 0.75) return 'Very fast cutting: even with reduced flashing on, the picture will change rapidly.';
  return null;
}
