/** Undo / redo over whole project states (projects hold no media bytes, so this is cheap). */
import type { Project } from './schema';

export class History {
  private past: { p: Project; label: string }[] = [];
  private future: { p: Project; label: string }[] = [];
  constructor(private limit = 200) {}

  /** Record the state before a change. */
  push(before: Project, label: string): void {
    this.past.push({ p: before, label });
    if (this.past.length > this.limit) this.past.shift();
    this.future = [];
  }
  undo(current: Project): { p: Project; label: string } | null {
    const e = this.past.pop();
    if (!e) return null;
    this.future.push({ p: current, label: e.label });
    return e;
  }
  redo(current: Project): { p: Project; label: string } | null {
    const e = this.future.pop();
    if (!e) return null;
    this.past.push({ p: current, label: e.label });
    return e;
  }
  get canUndo(): boolean { return this.past.length > 0; }
  get canRedo(): boolean { return this.future.length > 0; }
  get undoLabel(): string | null { return this.past.at(-1)?.label ?? null; }
  get redoLabel(): string | null { return this.future.at(-1)?.label ?? null; }
  clear(): void { this.past = []; this.future = []; }
}
