/**
 * The inspector's sections as plain data (U03, decision 0013 "bones" #3). Pure (tested): the
 * components (inspector/Inspector.tsx) only render these specs.
 *
 * - Full pass is GENERATED from the `params` declarations of the host post chain
 *   (host/post-params.ts): one row per declaration, grouped by the declaration's `group`, so a new
 *   declared param shows up by itself with its declared label, type and range. P401: Post / Grade
 *   (`post` / `grade` groups) are the Post Process Volume actor's section (PostProcessRows.tsx,
 *   generated from the same declarations, writing the scene); the global "Post Process" section
 *   only selects the winning volume.
 * - Render / Output / MIDI / Editor look hold controls that are not params (commands, IPC): their
 *   rows are named here (label = what the search matches) and rendered by key.
 * - Lighting / Shadow (T415) are generated the same way from the stage-3 view's `lighting` /
 *   `shadow` declarations (the catalogue, `@render-riff/features`; values from the HUD's stage-3 params).
 * - SDF (T416) is generated the same way from the stage-3 view's `sdf` declarations (it was the
 *   reserved "SDF — 4c" section). The `reserved` field stays for later placeholders.
 * - The selection's sections come first (SC03: a scene entity's, entity-sections.ts), then the
 *   global sections.
 */
import { LIGHTING_PARAMS, SDF_PARAMS, SHADOW_PARAMS } from '@render-riff/features';
import type { ParamDecl, ParamSchema } from '@render-riff/params';
import {
  BLOOM_PARAMS,
  FULL_PASS_PARAM_DECLS,
  GRADE_PARAMS,
  TONEMAP_PARAMS,
} from '../host/post-params';
import { DEFAULT_MIDI_TARGETS } from '../midi/targets';
import { MIDI_SLOTS } from '../midi/mapping';
import { PRESETS } from '../look/presets';
import type { SelectionItem } from '../selection/selection';

/** A row generated from a param declaration. */
export type ParamRowSpec = {
  kind: 'param';
  /** Unique in the inspector (= the global param id). */
  key: string;
  label: string;
  /** Global param id (`bloom.intensity`): what `param.set` takes. */
  id: string;
  decl: ParamDecl;
  /** The (first) MIDI slot (0-based) that drives the param, or null. */
  midiSlot: number | null;
};

/** A row whose control is not a param (rendered by `key`). */
export type CustomRowSpec = {
  kind: 'custom';
  key: string;
  label: string;
  /** More words the search matches (option names, what the control does). */
  keywords?: readonly string[];
};

export type RowSpec = ParamRowSpec | CustomRowSpec;

export type SectionSpec = {
  /** Stable id (the remembered open state is keyed by it). */
  id: string;
  title: string;
  rows: readonly RowSpec[];
  /** Reserved for a later stage: shown disabled with this text, no rows. */
  reserved?: string;
  /**
   * SC03: a section of a selected scene entity (entity-sections.ts); its rows are rendered by the
   * entity row renderers, not CUSTOM_ROWS.
   */
  entity?: {
    id: string;
    component: string | null;
    /** SA01: the component item of a component section (its stable id). */
    componentId?: string;
    actor?: string;
    unknown?: boolean;
    autoEnabled?: boolean;
    /** C401 (entity-sections.ts): driven transform, the rows' section key, camera warnings. */
    driven?: string;
    sectionType?: string;
    warnings?: readonly string[];
    /** C402: the Main Camera's Live note (Transform read-only, Clear Live). */
    lock?: string;
    /** SA04: the fields a script overrides ("Driven by script"). */
    script?: readonly string[];
    /** TL11: the fields the timeline layer holds ("Driven by timeline"). */
    timeline?: readonly string[];
    /** SB03: a schema-defined (project script) component: one row per prop. */
    schema?: boolean;
    /** SC04: the disabled module defining this component (entity-sections.ts). */
    inactive?: string;
  };
};

/** Param sets of the host post chain with their registry namespaces (global id = ns.id). */
export const POST_PARAM_SOURCES: readonly (readonly [string, ParamSchema])[] = [
  ['bloom', BLOOM_PARAMS],
  ['tonemap', TONEMAP_PARAMS],
  ['grade', GRADE_PARAMS],
  ['fullpass', FULL_PASS_PARAM_DECLS],
];

/**
 * T415: the stage-3 view's deferred lighting / shadow params (registered by the stage-3 runtime;
 * `param.set` reaches them while stage 3 is open, the HUD reports their values).
 */
export const STAGE3_PARAM_SOURCES: readonly (readonly [string, ParamSchema])[] = [
  ['lighting', LIGHTING_PARAMS],
  ['shadow', SHADOW_PARAMS],
  ['sdf', SDF_PARAMS], // T416
];

/** Every param source of the generated global sections. */
export const GLOBAL_PARAM_SOURCES: readonly (readonly [string, ParamSchema])[] = [
  ...POST_PARAM_SOURCES,
  ...STAGE3_PARAM_SOURCES,
];

/** Declaration `group` -> section (id + title), in inspector order. */
/**
 * P401: Post / Grade are no longer global sections: they are the Post Process Volume actor's
 * section (scene data, scene undo). The global "Post Process" section (`POST_VOLUME_SECTION`)
 * only names the winning volume and selects it (or adds one).
 */
export const PARAM_GROUP_SECTIONS: readonly { group: string; id: string; title: string }[] = [
  { group: 'fullpass', id: 'fullpass', title: 'Full pass' },
];

/** P401: the global shortcut section to the winning Post Process Volume (first global section). */
export const POST_VOLUME_SECTION: SectionSpec = {
  id: 'post-volume',
  title: 'Post Process',
  rows: [
    {
      kind: 'custom',
      key: 'post-volume',
      label: 'Volume',
      // the volume's fields (search finds where they went)
      keywords: [
        'post',
        'grade',
        'volume',
        'lut',
        ...POST_PARAM_SOURCES.filter(([ns]) => ns !== 'fullpass').flatMap(([ns, schema]) =>
          schema.params.flatMap((d) => [d.label, `${ns}.${d.id}`]),
        ),
      ],
    },
  ],
};

/** T415: generated sections placed after the fixed ones (where the reserved Lights 4b was). */
export const LATE_PARAM_GROUP_SECTIONS: readonly { group: string; id: string; title: string }[] = [
  { group: 'lighting', id: 'lighting', title: 'Lighting' },
  { group: 'shadow', id: 'shadow', title: 'Shadow' },
  // T416: replaces the reserved "SDF — 4c" (same place: last)
  { group: 'sdf', id: 'sdf', title: 'SDF' },
];

/** Test id / DOM key of a param: the id with `.` -> `-` (`param-bloom-intensity`). */
export const paramKey = (id: string): string => id.replace(/\./g, '-');

/** Every declared post param as a row, in declaration order. */
export function paramRows(
  sources: readonly (readonly [string, ParamSchema])[] = POST_PARAM_SOURCES,
  targets: readonly (string | null)[] = DEFAULT_MIDI_TARGETS,
): ParamRowSpec[] {
  return sources.flatMap(([ns, schema]) =>
    schema.params.map((decl): ParamRowSpec => {
      const id = `${ns}.${decl.id}`;
      const slot = targets.indexOf(id);
      return {
        kind: 'param',
        key: id,
        label: decl.label,
        id,
        decl,
        midiSlot: slot < 0 ? null : slot,
      };
    }),
  );
}

const custom = (key: string, label: string, keywords?: readonly string[]): CustomRowSpec =>
  keywords ? { kind: 'custom', key, label, keywords } : { kind: 'custom', key, label };

/** Extra (non-param) rows appended to a generated section (P401: the LUT file moved to the volume). */
const EXTRA_ROWS: Readonly<Record<string, readonly CustomRowSpec[]>> = {};

export function midiSlotLabel(i: number): string {
  return `Slot ${i + 1}`;
}

/** Where a global section is shown: in the Scene's Inspector or in the Settings panel. */
export type SectionPlace = 'scene' | 'settings' | 'midi';

/**
 * The one table that decides the place of every global section (plan inspector-scene-settings:
 * switching a section is one line). Scene = what belongs to looking at / shaping the scene;
 * Settings = the app and the project. Note: fullpass / lighting / shadow / sdf are live values
 * (not saved in the scene file); see the plan's "調べた結果".
 */
export const SECTION_PLACE: Readonly<Record<string, SectionPlace>> = {
  'post-volume': 'settings',
  fullpass: 'settings',
  lighting: 'settings',
  shadow: 'settings',
  sdf: 'settings',
  output: 'settings',
  render: 'settings',
  // the MIDI module (render-riff/midi, decision 0022) has its own panel (midi/MidiPanel.tsx)
  midi: 'midi',
  modules: 'settings',
  look: 'settings',
};

/** What each MIDI slot drives (VM1: midi/use-midi-targets.ts; absent = the built-in defaults). */
export type MidiTargets = readonly (string | null)[];

/** The global sections placed in the Scene's Inspector, in the global order. */
export function sceneSections(targets?: MidiTargets): SectionSpec[] {
  return allGlobalSections(targets).filter((s) => SECTION_PLACE[s.id] === 'scene');
}

/** The global sections placed in the Settings panel, in the global order. */
export function settingsSections(targets?: MidiTargets): SectionSpec[] {
  return allGlobalSections(targets).filter((s) => SECTION_PLACE[s.id] === 'settings');
}

/** The global sections placed in the MIDI panel (the MIDI module's), in the global order. */
export function midiSections(targets?: MidiTargets): SectionSpec[] {
  return allGlobalSections(targets).filter((s) => SECTION_PLACE[s.id] === 'midi');
}

/** Every global section from one definition, in the order of decision 0013. */
function allGlobalSections(targets: MidiTargets = DEFAULT_MIDI_TARGETS): SectionSpec[] {
  const rows = paramRows(GLOBAL_PARAM_SOURCES, targets);
  const section = (s: { group: string; id: string; title: string }): SectionSpec => ({
    id: s.id,
    title: s.title,
    rows: [...rows.filter((r) => r.decl.group === s.group), ...(EXTRA_ROWS[s.id] ?? [])],
  });
  const generated = PARAM_GROUP_SECTIONS.map(section);
  return [
    POST_VOLUME_SECTION,
    ...generated,
    {
      id: 'output',
      title: 'Output',
      rows: [
        custom('output-display', 'Display', ['placement', 'projector', 'beside', 'external']),
        custom('output-on-top', 'Always on top'),
        custom('output-fullscreen', 'Fullscreen', ['borderless']),
        // P404: shown by Play Standalone / Window > Output Window; it renders while hidden
        custom('output-window', 'Output window', ['show', 'hide', 'standalone']),
        custom('output-start-standalone', 'Start in Play Standalone', ['play', 'show']),
        // CA4 (0037 §3.10): the A/V sync offset of the timeline's audio clock
        custom('output-av-offset', 'A/V offset', ['audio', 'sync', 'latency', 'delay']),
        // U06: Bypass / Black only in the header (latching panics, both layouts)
      ],
    },
    {
      id: 'render',
      title: 'Render',
      rows: [
        custom('render-resolution', 'Resolution', ['720p', '1080p', '4k', 'native']),
        custom('monitor-windows', 'Monitor windows', ['game']),
        custom('scene-post', 'Scene view post'),
        custom('scene-scale', 'Scene view resolution', ['scale']),
        custom('scene-rate', 'Scene view rate', ['divisor', 'fps']),
      ],
    },
    {
      id: 'midi',
      title: 'MIDI',
      rows: [
        custom('midi-device', 'Device'),
        ...Array.from({ length: MIDI_SLOTS }, (_, i) =>
          custom(`midi-slot-${i}`, midiSlotLabel(i), ['learn', 'target', targets[i] ?? 'unbound']),
        ),
        custom('midi-reset', 'Reset mapping'),
        // SC03: the debug keymap (keyboard -> a virtual MIDI device in the Game view)
        custom('midi-keymap', 'Keyboard device', ['keymap', 'debug', 'virtual']),
        custom('midi-keymap-json', 'Keymap', ['json', 'keys']),
      ],
    },
    {
      // SC04 / F5-6: a switch per plugin (writes project.json settings.modules through main)
      id: 'modules',
      title: 'Modules',
      rows: [custom('modules-list', 'Modules', ['plugin', 'enabled', 'disabled', 'dependency'])],
    },
    {
      id: 'look',
      title: 'Editor look',
      rows: [
        // UI06: the project's own look (Dense by default), one row per value; "Start from" copies
        // a preset into it (UI09: no show cues)
        custom('look-start', 'Start from', ['preset', ...PRESETS.map((p) => p.name)]),
        custom('look-fg', 'Text colour', ['color', 'foreground']),
        custom('look-font-size', 'Font size', ['text']),
        custom('look-line-height', 'Line height', ['leading']),
        custom('look-line-bg', 'Line background', ['color', 'backdrop']),
        custom('look-line-bg-alpha', 'Line background opacity', ['alpha', 'backdrop']),
        custom('look-text-shadow', 'Text shadow', ['outline', 'glow']),
        custom('look-opacity', 'Code opacity', ['hidden', 'alpha']),
        custom('look-layout', 'Code layout', ['overlay', 'split']),
      ],
    },
    ...LATE_PARAM_GROUP_SECTIONS.map(section),
  ];
}

/** The sections of one selected item (none for a kind nobody resolves). */
export type SelectionSectionsOf = (item: SelectionItem) => readonly SectionSpec[];

/**
 * The sections of the selected items in selection order (SC03: `entity` items through
 * `sectionsOf`; other kinds have none yet). With several items only the first one's are shown
 * (multi-object editing is not designed yet), so section ids never repeat.
 */
export function selectionSections(
  items: readonly SelectionItem[],
  sectionsOf: SelectionSectionsOf = () => [],
): SectionSpec[] {
  const first = items[0];
  return first ? [...sectionsOf(first)] : [];
}

/**
 * What the inspector shows (decision 0034): the selection's sections only while something is
 * selected (search included); with nothing selected, the Scene sections (none now: every global
 * section is in the Settings panel, settings/SettingsPanel.tsx).
 */
export function inspectorSections(
  items: readonly SelectionItem[],
  sectionsOf?: SelectionSectionsOf,
  targets?: MidiTargets,
): SectionSpec[] {
  return items.length > 0 ? selectionSections(items, sectionsOf) : sceneSections(targets);
}

/** The line shown when no section is listed: a search with no hit, or a selection without sections. */
export function inspectorEmptyText(query: string, hasSelection: boolean): string {
  const q = query.trim();
  if (q !== '') return `Nothing matches “${q}”`;
  return hasSelection
    ? 'Nothing to edit for this item.'
    : 'Select an item in the Hierarchy. Settings are in Window > Panels > Settings.';
}

const norm = (s: string) => s.toLowerCase().trim();

function rowMatches(r: RowSpec, q: string): boolean {
  if (norm(r.label).includes(q)) return true;
  if (r.kind === 'param') return r.id.toLowerCase().includes(q);
  return (r.keywords ?? []).some((k) => norm(k).includes(q));
}

/**
 * Sections and rows matching the search `query` (case-insensitive substring): a section whose
 * title matches keeps all its rows; otherwise only its matching rows, and it is dropped when none
 * match. Reserved sections match by title only. An empty query keeps everything.
 */
export function filterSections(sections: readonly SectionSpec[], query: string): SectionSpec[] {
  const q = norm(query);
  if (q === '') return [...sections];
  const out: SectionSpec[] = [];
  for (const s of sections) {
    if (norm(s.title).includes(q) || (s.reserved && norm(s.reserved).includes(q))) {
      out.push(s);
      continue;
    }
    const rows = s.rows.filter((r) => rowMatches(r, q));
    if (rows.length > 0) out.push({ ...s, rows });
  }
  return out;
}

/** Current value of a colour / vector param as numbers (default until the HUD reports it). */
export function vectorValue(v: unknown, fallback: readonly number[]): number[] {
  return Array.isArray(v) && v.length === fallback.length && v.every((x) => typeof x === 'number')
    ? (v as number[])
    : [...fallback];
}

/** The same vector with component `i` replaced. */
export function withComponent(c: readonly number[], i: number, v: number): number[] {
  const out = [...c];
  out[i] = v;
  return out;
}

/** Slider range / step of a float / int / vector declaration. */
export function sliderRange(d: ParamDecl): { min: number; max: number; step: number } {
  if (d.type === 'color') {
    const max = d.max ?? 1;
    return { min: 0, max, step: max / 100 };
  }
  if (d.type === 'float' || d.type === 'int' || d.type === 'vec2' || d.type === 'vec3') {
    const min = d.min ?? 0;
    const max = d.max ?? 1;
    const step = d.step ?? (d.type === 'int' ? 1 : (max - min) / 200);
    return { min, max, step };
  }
  return { min: 0, max: 1, step: 1 };
}

/** Short text of a number value for the row's readout. */
export function formatValue(v: number, d: ParamDecl): string {
  if (d.type === 'int') return String(Math.round(v));
  const { step } = sliderRange(d);
  const digits = step >= 1 ? 0 : step >= 0.1 ? 1 : step >= 0.01 ? 2 : 3;
  const unit = 'unit' in d && d.unit ? ` ${d.unit}` : '';
  return `${v.toFixed(digits)}${unit}`;
}
