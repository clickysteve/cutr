/**
 * CUTR's colour palettes: Slop Factory Core's palette system (model, presets, files, editor),
 * with Core's shared roles. ATARI (black and white) is the default. Purely cosmetic: the video
 * preview is always shown in full colour.
 */
import { applyPalette, PaletteLibrary, paletteEditor, SHARED_PRESETS, SHARED_ROLES, SWAP_INK_PAPER, type PaletteConfig } from '@slopfactory/core/palette';
import { saveFile } from './files';
import { MWindow } from './widgets';

export const CUTR_PALETTES: PaletteConfig = {
  app: 'cutr',
  roles: [...SHARED_ROLES],
  builtIns: [...SHARED_PRESETS],
  // palettes made in the other Slop Factory applications import by the roles they share
  accept: ['emmm-palette', 'downbeat-palette', 'breakery-palette', 'anvil-palette'],
  extraCss: () => `@keyframes mrefuse{0%,49%{filter:none;${SWAP_INK_PAPER}}50%,100%{filter:none}}\n`,
};

export function paletteLibrary(): PaletteLibrary {
  return new PaletteLibrary(CUTR_PALETTES);
}

export function paletteWindow(parent: HTMLElement, lib: PaletteLibrary, at: { x: number; y: number }, onChange: () => void) {
  const holder = document.createElement('div');
  const ed = paletteEditor(holder, lib, {
    apply: (c) => {
      applyPalette(lib.config, c);
      onChange();
    },
    save: (name, text) => void saveFile(name, new Blob([text], { type: 'application/json' })),
  });
  const win = new MWindow(parent, { title: 'PALETTE', x: at.x, y: at.y, w: ed.width + 4, h: ed.height + 22, closable: true });
  win.body.appendChild(holder);
  win.close();
  return {
    win,
    show(): void {
      ed.refresh();
      ed.reset();
      win.show();
    },
    toggle(): void {
      if (win.open) win.close();
      else this.show();
    },
  };
}
