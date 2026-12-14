/**
 * DIRECTOR RULES: the window. A level per effect family (OFF / LOW / NORMAL / HIGH) and a
 * ceiling on its intensity; presets and saved rule sets; whether the director follows the rules
 * when it generates, and whether they also act on the existing arrangement (reversibly). The
 * advanced view switches individual ingredients.
 */
import type { App } from '../app/app';
import { availableIngredients, cloneRules, FAMILIES, levelOf, LEVELS, maxOf, parseRules, RULE_PRESETS } from '../control/rules';
import type { RuleLevel, RuleSet } from '../control/types';
import { INGREDIENTS } from '../director/ingredients';
import { promptDialog, alertDialog } from './dialogs';
import { el, setTip } from './dom';
import { chooseFiles, saveFile } from './files';
import { GemSelect } from './gemSelect';
import { check, heading } from './kit';
import { Button, RangeBar } from './widgets';
import type { Workspace } from './workspace';
import { Rng } from '../util/rng';

const LS = 'cutr.rules';

function loadSaved(): RuleSet[] {
  try {
    const a = JSON.parse(localStorage.getItem(LS) ?? '[]') as unknown[];
    return Array.isArray(a) ? a.map(parseRules) : [];
  } catch {
    return [];
  }
}
function storeSaved(r: RuleSet[]): void {
  try {
    localStorage.setItem(LS, JSON.stringify(r));
  } catch {
    /* private mode */
  }
}

export function rulesWindow(ws: Workspace, app: App, screen: HTMLElement) {
  const win = ws.add({ id: 'rules', title: 'DIRECTOR RULES', x: 500, y: 24, w: 384, h: 500, closable: true, open: false });
  const b = win.body;
  let saved = loadSaved();
  let advanced = false;

  const rules = () => app.controls.rules;
  const setRules = (r: RuleSet, label: string | null) => {
    const c = structuredClone(app.controls);
    c.rules = r;
    app.setControls(c, label);
  };
  const mod = (label: string, f: (r: RuleSet) => void) => {
    const r = cloneRules(rules());
    f(r);
    setRules(r, label);
  };

  el('div', 'label small', b, [6, 7], 'RULES');
  const preset = new GemSelect(b, [44, 4, 150, 15], {
    label: 'Rule set',
    tip: 'Built-in rule sets and the ones you saved.',
    onChange: (v) => {
      const [kind, i] = v.split(':');
      const r = kind === 'b' ? RULE_PRESETS[Number(i)] : saved[Number(i)];
      if (r) setRules(cloneRules(r), `rules ${r.name}`);
    },
  });
  new Button(b, [198, 4, 56, 15], 'SAVE…', {
    tip: 'Save these rules under a name (kept in this browser; EXPORT for a file).',
    onPress: async () => {
      const name = await promptDialog(screen, 'Name for these rules:', rules().name === 'ANYTHING GOES' ? 'MY RULES' : rules().name, 'Save');
      if (!name) return;
      const r = { ...cloneRules(rules()), name: name.toUpperCase().slice(0, 30) };
      saved = [...saved.filter((x) => x.name !== r.name), r];
      storeSaved(saved);
      setRules(r, 'name rules');
      refreshOptions();
    },
  });
  new Button(b, [256, 4, 60, 15], 'DUPLICATE', {
    tip: 'Save a copy of these rules.',
    onPress: () => {
      const r = { ...cloneRules(rules()), name: (rules().name + ' COPY').slice(0, 30) };
      saved = [...saved, r];
      storeSaved(saved);
      setRules(r, 'duplicate rules');
      refreshOptions();
    },
  });
  new Button(b, [318, 4, 58, 15], 'DELETE', {
    tip: 'Delete the saved rule set with this name (built-in sets cannot be deleted).',
    onPress: () => {
      const n = rules().name;
      if (!saved.some((x) => x.name === n)) return app.say('Only rule sets you saved can be deleted.');
      saved = saved.filter((x) => x.name !== n);
      storeSaved(saved);
      refreshOptions();
      app.say(`Deleted the rule set ${n} (the project keeps its current rules).`);
    },
  });

  const bw = 60;
  const ops: [string, string, (r: RuleSet) => void][] = [
    ['ALL ON', 'ENABLE ALL: every family at NORMAL.', (r) => { r.levels = {}; r.ingredientsOff = []; }],
    ['ALL OFF', 'DISABLE ALL: every family OFF (the director falls back to clean looks).', (r) => { for (const f of FAMILIES) r.levels[f.id] = 'off'; }],
    ['INVERT', 'Families that are off come on, and those that are on go off.', (r) => { for (const f of FAMILIES) r.levels[f.id] = levelOf(r, f.id) === 'off' ? 'normal' : 'off'; }],
    ['RESET', 'Back to ANYTHING GOES.', (r) => { r.levels = {}; r.max = {}; r.ingredientsOff = []; r.name = 'ANYTHING GOES'; }],
    ['RANDOMISE', 'A random rule set (most families stay on).', (r) => { const g = new Rng(Date.now() >>> 0); for (const f of FAMILIES) r.levels[f.id] = g.weighted(LEVELS, (l) => (l === 'normal' ? 4 : l === 'off' ? 1.2 : 1.5)); r.name = 'RANDOM'; }],
  ];
  ops.forEach(([t, tip, f], i) => new Button(b, [6 + i * (bw + 2), 22, bw, 15], t, { tip, onPress: () => mod(t.toLowerCase(), f) }));
  new Button(b, [316, 22, 60, 15], 'EXPORT', {
    tip: 'Save these rules as a file.',
    onPress: () => void saveFile(`${rules().name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.cutr-rules.json`, new Blob([JSON.stringify({ format: 'cutr-rules', version: 1, rules: rules() }, null, 1)], { type: 'application/json' }), 'CUTR rules'),
  });

  const gen = check(b, 8, 42, 170, 'USE FOR FUTURE GENERATION', 'The director follows these rules when it generates (DIRECT, REDIRECT, MUTATE and the rest, and the rerolls).', () => app.controls.rulesGenerate !== false, (v) => {
    const c = structuredClone(app.controls);
    c.rulesGenerate = v;
    app.setControls(c, v ? 'rules for generation' : 'generation ignores rules');
  });
  const ex = check(b, 184, 42, 192, 'APPLY TO EXISTING ARRANGEMENT', 'Also hold the existing video to these rules, without regenerating it: switched-off families are suppressed after automation, audio reaction and transitions, so nothing can bring them back. Untick to get the arrangement back exactly.', () => app.controls.rulesExisting, (v) => {
    const c = structuredClone(app.controls);
    c.rulesExisting = v;
    app.setControls(c, v ? 'apply rules to existing' : 'rules off existing');
  });
  const advB = new Button(b, [6, 58, 80, 14], 'ADVANCED', { tip: 'Switch individual ingredients instead of whole families.', onPress: () => { advanced = !advanced; build(); } });
  new Button(b, [90, 58, 60, 14], 'IMPORT', {
    tip: 'Load rules from a .cutr-rules.json file.',
    onPress: async () => {
      const [f] = await chooseFiles('.json,application/json');
      if (!f) return;
      try {
        const o = JSON.parse(await f.text()) as { rules?: unknown };
        const r = parseRules(o.rules ?? o);
        saved = [...saved.filter((x) => x.name !== r.name), r];
        storeSaved(saved);
        setRules(r, 'import rules');
        refreshOptions();
      } catch {
        void alertDialog(screen, 'That file is not a CUTR rules file.');
      }
    },
  });
  const avail = el('div', 'label small', b, [156, 61, 220]);

  const list = el('div', 'abs', b, [0, 76, 384, 380]);
  let rows: (() => void)[] = [];

  function familyRows(): void {
    heading(list, 6, 0, 370, 'FAMILY                       OFF   LOW  NORM  HIGH   CEILING');
    rows = FAMILIES.map((f, i) => {
      const y = 14 + i * 13.4;
      const lab = el('div', 'label small', list, [8, y + 2, 120], f.label);
      setTip(lab, f.tip + (f.discrete ? ' (On or off: LOW and HIGH act like NORMAL.)' : ''));
      const btns = LEVELS.map((l, j) => new Button(list, [134 + j * 32, Math.round(y), 30, 12], l === 'normal' ? 'NORM' : l.toUpperCase(), { tip: `${f.label}: ${l.toUpperCase()}`, onPress: () => mod(`${f.label.toLowerCase()} ${l}`, (r) => { if (l === 'normal') delete r.levels[f.id]; else r.levels[f.id] = l as RuleLevel; r.name = r.name.endsWith('*') ? r.name : r.name + '*'; }) }));
      const bar = new RangeBar(list, [266, Math.round(y), 104, 12], {
        label: `${f.label} ceiling`,
        tip: `The most ${f.label.toLowerCase()} may ever do, as a share of its full range (100 = no ceiling).`,
        get: () => maxOf(rules(), f.id),
        set: (v, final) => {
          app.beginGesture(`${f.label.toLowerCase()} ceiling`);
          const r = cloneRules(rules());
          if (v >= 0.995) delete r.max[f.id];
          else r.max[f.id] = Math.round(v * 100) / 100;
          setRules(r, null);
          if (final) app.endGesture();
        },
        format: (v) => (v >= 0.995 ? 'ANY' : String(Math.round(v * 100))),
      });
      return () => {
        const lv = levelOf(rules(), f.id);
        LEVELS.forEach((l, j) => (btns[j]!.on = l === lv));
        bar.update();
      };
    });
  }

  function ingredientRows(): void {
    heading(list, 6, 0, 370, 'INGREDIENTS (TICKED: THE DIRECTOR MAY USE IT)');
    rows = INGREDIENTS.map((ing, i) => {
      const col = i % 2, row = Math.floor(i / 2);
      const c = check(list, 8 + col * 184, 16 + row * 14, 180, ing.name, `${ing.name}: allowed when ticked (and its family is not OFF).`, () => !rules().ingredientsOff.includes(ing.id), (v) => mod(`${ing.name.toLowerCase()} ${v ? 'on' : 'off'}`, (r) => { r.ingredientsOff = v ? r.ingredientsOff.filter((x) => x !== ing.id) : [...r.ingredientsOff, ing.id]; }));
      return () => c.update();
    });
  }

  function build(): void {
    list.replaceChildren();
    if (advanced) ingredientRows();
    else familyRows();
    advB.on = advanced;
    refresh();
  }

  function refreshOptions(): void {
    preset.setOptions([...RULE_PRESETS.map((r, i) => ({ value: `b:${i}`, label: r.name, group: 'BUILT IN' })), ...saved.map((r, i) => ({ value: `u:${i}`, label: r.name, group: 'YOURS' }))]);
    const n = rules().name;
    const bi = RULE_PRESETS.findIndex((r) => r.name === n);
    const ui = saved.findIndex((r) => r.name === n);
    preset.value = bi >= 0 ? `b:${bi}` : ui >= 0 ? `u:${ui}` : '';
  }

  function refresh(): void {
    for (const r of rows) r();
    gen.update();
    ex.update();
    const ok = availableIngredients(rules(), INGREDIENTS.map((x) => x.id)).length;
    avail.textContent = ok ? `${ok} OF ${INGREDIENTS.length} INGREDIENTS AVAILABLE` : `NO INGREDIENT ALLOWED: SHOTS GET A CLEAN LOOK`;
    avail.classList.toggle('warn', !ok);
    win.setTitle(`DIRECTOR RULES · ${rules().name}`);
  }

  app.on((c) => {
    if (c.has('project')) {
      refreshOptions();
      refresh();
    }
  });
  refreshOptions();
  build();
  return { win };
}
