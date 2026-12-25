import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { chordsOverlap, parseChord, type Platform } from './chord';
import { KEYMAP, keymapFor, type WindowKind } from './keymap';
import { createCommandRegistry, registerCommand } from './registry';
import { attachKeymap, dispatchKey } from './window-commands';

const WINDOWS: readonly WindowKind[] = ['editor', 'output'];
const PLATFORMS: readonly Platform[] = ['mac', 'other'];

const ev = (key: string, m = '', code?: string) => ({
  key,
  ...(code ? { code } : {}),
  metaKey: m.includes('M'),
  ctrlKey: m.includes('C'),
  shiftKey: m.includes('S'),
  altKey: m.includes('A'),
  preventDefault: vi.fn(),
  stopPropagation: vi.fn(),
});

/** A registry with every keymap command recording its runs. */
function recorder() {
  const reg = createCommandRegistry();
  const runs: { id: string; args: unknown }[] = [];
  for (const id of new Set(KEYMAP.map((e) => e.command))) {
    registerCommand(reg, {
      id,
      title: id,
      run: (args) => runs.push({ id, args }),
      // TB5: the timeline keys act only with the Timeline panel focused (not here)
      ...(id.startsWith('timeline.') || id.startsWith('vfx.') ? { enabled: () => false } : {}),
    });
  }
  return { reg, runs };
}

const entries = (kind: WindowKind) =>
  keymapFor(kind).map((entry) => ({ entry, chord: parseChord(entry.key) }));

describe('keymap table (U01)', () => {
  it('no two rows of the same window share a key (both platforms)', () => {
    for (const w of WINDOWS)
      for (const p of PLATFORMS) {
        const rows = keymapFor(w);
        for (let i = 0; i < rows.length; i++)
          for (let j = i + 1; j < rows.length; j++) {
            const a = rows[i]!;
            const b = rows[j]!;
            // TB5: a panel-scoped row may precede a row with the same chord (scene.undo)
            // G3-5: and rows of two different panels (the focus is in one of them)
            if (a.scope !== undefined && b.scope !== a.scope) continue;
            // CE6: F frames the keys while Curves is shown (the row is disabled in Dope), else all
            if (a.command === 'timeline.frameSelection' && b.command === 'timeline.frameAll')
              continue;
            // CA7 / KC2: a marker or key row (K, Mod+C, Mod+V, Mod+D) is enabled only with
            // something to act on, else the row after it runs
            if (
              /^timeline\.(addMarker|copyMarkers|pasteMarkers|copyKeys|pasteKeys|duplicateKeys)$/.test(
                a.command,
              )
            )
              continue;
            expect(
              chordsOverlap(parseChord(a.key), parseChord(b.key), p),
              `${w}/${p}: ${a.key} (${a.command}) vs ${b.key} (${b.command})`,
            ).toBe(false);
          }
      }
  });

  it('every row parses and names a window', () => {
    for (const e of KEYMAP) {
      expect(() => parseChord(e.key)).not.toThrow();
      expect(e.windows.length).toBeGreaterThan(0);
    }
  });

  it('the output page binds only its own keys (fullscreen, panic, stage-3, capture debug, Restart)', () => {
    expect(new Set(keymapFor('output').map((e) => e.command))).toEqual(
      new Set([
        'output.toggleFullscreen',
        'scene.restart', // C403
        'play.toggle', // P404
        'play.standalone', // P404
        'panic.bypass',
        'panic.blackout',
        'stage3.toggle',
        'captureDebug.toggle',
      ]),
    );
  });

  it('every command in the table is registered somewhere in the renderer', () => {
    const root = join(__dirname, '..');
    const src: string[] = [];
    const walk = (dir: string) => {
      for (const n of readdirSync(dir)) {
        const p = join(dir, n);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.tsx?$/.test(n) && !/\.test\.tsx?$/.test(n) && !p.endsWith('keymap.ts'))
          src.push(readFileSync(p, 'utf8'));
      }
    };
    walk(root);
    const all = src.join('\n');
    for (const id of new Set(KEYMAP.map((e) => e.command)))
      // a hook (`useCommand('id'`) or a window-level registration (`id: 'id'`, AI02)
      expect(all, id).toMatch(new RegExp(`(useCommand\\(\\s*|\\bid: )'${id.replace('.', '\\.')}'`));
  });
});

describe('dispatchKey', () => {
  it('editor: the moved shortcuts run their commands (Cmd on macOS, Ctrl elsewhere)', () => {
    const cases: [ReturnType<typeof ev>, string, unknown?][] = [
      [ev('L', 'MS'), 'layout.toggle'],
      [ev('l', 'CS'), 'layout.toggle'],
      [ev('D', 'MS'), 'captureDebug.toggle'],
      [ev('C', 'MS'), 'stage3.toggle'],
      [ev('P', 'CS'), 'panic.bypass'],
      [ev('K', 'MS'), 'panic.blackout'],
      // U04 show keys; Shift+. arrives as '>' on US layouts (matched on the physical key)
      [ev('.', 'M', 'Period'), 'panic.bypass'],
      [ev('.', 'C', 'Period'), 'panic.bypass'],
      [ev('>', 'MS', 'Period'), 'panic.blackout'],
      [ev('.', 'CS', 'Period'), 'panic.blackout'],
      [ev('F', 'MS', 'KeyF'), 'function.next'],
      [ev('Ï', 'MSA', 'KeyF'), 'function.previous'],
      [ev('F5'), 'layout.toggleShowProduction'],
      // V02: the proposed function keys of decision 0013 (real Ctrl on macOS too)
      [ev('Tab', 'C', 'Tab'), 'function.next'],
      [ev('Tab', 'CS', 'Tab'), 'function.previous'],
    ];
    for (const p of PLATFORMS)
      for (const [e, id, args] of cases) {
        const { reg, runs } = recorder();
        expect(dispatchKey(reg, entries('editor'), e, p), `${p} ${e.key}`).toBe(id);
        expect(runs).toEqual([{ id, args }]);
        expect(e.preventDefault).toHaveBeenCalled();
        expect(e.stopPropagation).toHaveBeenCalled();
      }
  });

  it('output: the panic show keys work there too (U04)', () => {
    const { reg, runs } = recorder();
    expect(dispatchKey(reg, entries('output'), ev('.', 'M', 'Period'), 'mac')).toBe('panic.bypass');
    expect(dispatchKey(reg, entries('output'), ev('>', 'CS', 'Period'), 'other')).toBe(
      'panic.blackout',
    );
    expect(runs.map((r) => r.id)).toEqual(['panic.bypass', 'panic.blackout']);
  });

  it('C403: Mod+Alt+R restarts in both windows (macOS Option+R arrives as ®); Mod+R / Mod+Shift+R stay the reloads', () => {
    for (const w of WINDOWS)
      for (const p of PLATFORMS) {
        const { reg, runs } = recorder();
        const mod = p === 'mac' ? 'M' : 'C';
        expect(dispatchKey(reg, entries(w), ev('®', `${mod}A`, 'KeyR'), p), `${w} ${p}`).toBe(
          'scene.restart',
        );
        expect(dispatchKey(reg, entries(w), ev('r', mod, 'KeyR'), p)).toBeNull();
        expect(dispatchKey(reg, entries(w), ev('R', `${mod}S`, 'KeyR'), p)).toBeNull();
        expect(runs.map((r) => r.id)).toEqual(['scene.restart']);
      }
  });

  it('P404: Mod+P plays / stops, Mod+Alt+P plays Standalone, in both windows; Mod+Shift+P stays Safe', () => {
    for (const w of WINDOWS)
      for (const p of PLATFORMS) {
        const { reg, runs } = recorder();
        const mod = p === 'mac' ? 'M' : 'C';
        expect(dispatchKey(reg, entries(w), ev('p', mod, 'KeyP'), p), `${w} ${p}`).toBe(
          'play.toggle',
        );
        // macOS Option+P arrives as π
        expect(dispatchKey(reg, entries(w), ev('π', `${mod}A`, 'KeyP'), p)).toBe('play.standalone');
        expect(dispatchKey(reg, entries(w), ev('P', `${mod}S`, 'KeyP'), p)).toBe('panic.bypass');
        expect(runs.map((r) => r.id)).toEqual(['play.toggle', 'play.standalone', 'panic.bypass']);
      }
  });

  it('output: Cmd/Ctrl+Shift+F is the fullscreen toggle (not the function switch)', () => {
    const { reg, runs } = recorder();
    expect(dispatchKey(reg, entries('output'), ev('F', 'MS'), 'mac')).toBe(
      'output.toggleFullscreen',
    );
    expect(dispatchKey(reg, entries('output'), ev('f', 'CSA', 'KeyF'), 'mac')).toBeNull();
    expect(dispatchKey(reg, entries('output'), ev('l', 'CS'), 'mac')).toBeNull();
    expect(runs.map((r) => r.id)).toEqual(['output.toggleFullscreen']);
  });

  it('unbound chords and editor-focus rows are left alone', () => {
    const { reg, runs } = recorder();
    for (const e of [
      ev('f', 'M'), // Cmd+F
      ev('f', 'S'), // no modifier
      ev('0', 'C'), // Cmd/Ctrl+0
      ev('1', 'CS'), // Shift
      ev('f'), // plain F (stage-3 re-frame)
      ev('Enter', 'M'), // Cmd+Enter: CodeMirror binds it
      ev('s', 'C'), // Cmd+S: CodeMirror binds it
    ]) {
      expect(dispatchKey(reg, entries('editor'), e, 'mac'), e.key).toBeNull();
      expect(e.preventDefault).not.toHaveBeenCalled();
    }
    expect(runs).toEqual([]);
  });

  it('Cmd/Ctrl+1..9 are unbound (UI09: the look show cues were removed)', () => {
    const { reg, runs } = recorder();
    for (const d of ['1', '2', '9'])
      for (const [e, plat] of [
        [ev(d, 'M'), 'mac'],
        [ev(d, 'C'), 'other'],
      ] as const) {
        expect(dispatchKey(reg, entries('editor'), e, plat)).toBeNull();
        expect(e.preventDefault).not.toHaveBeenCalled();
      }
    expect(runs).toEqual([]);
  });

  it('V02: key auto-repeat runs nothing but still consumes the key (panics latch, F5 does not flip)', () => {
    for (const [e, id] of [
      [ev('>', 'MS', 'Period'), 'panic.blackout'],
      [ev('.', 'C', 'Period'), 'panic.bypass'],
      [ev('K', 'MS'), 'panic.blackout'],
      [ev('F5'), 'layout.toggleShowProduction'],
      [ev('F', 'MS', 'KeyF'), 'function.next'],
    ] as const) {
      const { reg, runs } = recorder();
      const held = { ...e, repeat: true };
      expect(dispatchKey(reg, entries('editor'), held, 'mac'), id).toBeNull();
      expect(runs, id).toEqual([]);
      // CodeMirror / the page must not see the held chord either (Cmd+. would reach the editor)
      expect(held.preventDefault, id).toHaveBeenCalled();
      expect(held.stopPropagation, id).toHaveBeenCalled();
    }
  });

  it('V02: Ctrl+Tab is not taken by Cmd+Tab (macOS app switcher) or plain Tab', () => {
    const { reg, runs } = recorder();
    expect(dispatchKey(reg, entries('editor'), ev('Tab', 'M', 'Tab'), 'mac')).toBeNull();
    expect(dispatchKey(reg, entries('editor'), ev('Tab', '', 'Tab'), 'mac')).toBeNull();
    expect(runs).toEqual([]);
  });

  it('SH2: Ctrl+P / Ctrl+O go to the palette, and on macOS to the code editor, while focused', () => {
    // only `closest` is asked of the focused element
    const at = (sel: string | null) =>
      ({ closest: (s: string) => (s === sel ? {} : null) }) as unknown as Element;
    const palette = at('[data-slot="palette"]');
    const code = at('.cm-editor');
    const elsewhere = at(null);
    for (const [k, id] of [
      ['p', 'play.toggle'],
      ['o', 'project.open'],
    ] as const) {
      const run = (m: string, plat: Platform, focus: Element, repeat = false) => {
        const e = { ...ev(k, m), repeat };
        const ran = dispatchKey(recorder().reg, entries('editor'), e, plat, focus);
        expect(e.preventDefault).toHaveBeenCalledTimes(ran === null ? 0 : 1);
        return ran;
      };
      for (const plat of PLATFORMS) {
        expect(run('C', plat, palette)).toBeNull();
        expect(run('C', plat, palette, true)).toBeNull(); // held: the palette repeats, not consumed
        expect(run('M', plat, palette)).toBe(id);
        expect(run('C', plat, elsewhere)).toBe(id);
        expect(run('M', plat, code)).toBe(id);
      }
      expect(run('C', 'mac', code)).toBeNull();
      expect(run('C', 'other', code)).toBe(id);
    }
    // the other rows do not change: Ctrl+Shift+P is a panic key everywhere
    const e = ev('P', 'CS', 'KeyP');
    expect(dispatchKey(recorder().reg, entries('editor'), e, 'mac', code)).toBe('panic.bypass');
  });

  it('attachKeymap listens in the capture phase and detaches', () => {
    const add = vi.fn();
    const remove = vi.fn();
    const off = attachKeymap(
      { addEventListener: add, removeEventListener: remove },
      createCommandRegistry(),
      'editor',
      'mac',
    );
    expect(add).toHaveBeenCalledWith('keydown', expect.any(Function), true);
    off();
    expect(remove).toHaveBeenCalledWith('keydown', add.mock.calls[0]![1], true);
  });
});
