import { describe, expect, it } from 'vitest';
import {
  chordsOverlap,
  codeMirrorKeys,
  formatChord,
  matchChord,
  parseChord,
  platformFromNavigator,
} from './chord';

const k = (key: string, m: string = '', code?: string) => ({
  key,
  ...(code ? { code } : {}),
  metaKey: m.includes('M'),
  ctrlKey: m.includes('C'),
  shiftKey: m.includes('S'),
  altKey: m.includes('A'),
});

describe('parseChord', () => {
  it('reads modifiers in any order and lower-cases the key', () => {
    expect(parseChord('Mod+Shift+D')).toEqual({
      mod: true,
      ctrl: false,
      meta: false,
      shift: true,
      alt: false,
      key: 'd',
    });
    expect(parseChord('Shift+Alt+Mod+F')).toEqual(parseChord('Mod+Alt+Shift+F'));
    expect(parseChord('Mod+Enter').key).toBe('enter');
    expect(parseChord('Cmd+K').meta).toBe(true);
    expect(parseChord('Ctrl+Tab').ctrl).toBe(true);
  });

  it('rejects unknown modifiers and empty keys', () => {
    expect(() => parseChord('Hyper+D')).toThrow(/Hyper/);
    expect(() => parseChord('Mod+')).toThrow();
    expect(() => parseChord('')).toThrow();
  });
});

describe('matchChord: Mod = Cmd on macOS, Ctrl elsewhere', () => {
  const d = parseChord('Mod+Shift+D');
  it('macOS: Cmd; elsewhere: Ctrl; the other one is accepted too (before U01; e2e press Control)', () => {
    expect(matchChord(d, k('D', 'MS'), 'mac')).toBe(true);
    expect(matchChord(d, k('d', 'CS'), 'other')).toBe(true);
    expect(matchChord(d, k('d', 'CS'), 'mac')).toBe(true);
    expect(matchChord(d, k('d', 'MS'), 'other')).toBe(true);
  });
  it('shift and alt must match exactly; no modifier = no match', () => {
    for (const p of ['mac', 'other'] as const) {
      expect(matchChord(d, k('d', 'C'), p)).toBe(false);
      expect(matchChord(d, k('d', 'S'), p)).toBe(false);
      expect(matchChord(d, k('d', 'CSA'), p)).toBe(false);
      expect(matchChord(d, k('p', 'CS'), p)).toBe(false);
    }
  });
  it('plain chords reject Cmd / Ctrl', () => {
    const g = parseChord('G');
    expect(matchChord(g, k('g'), 'mac')).toBe(true);
    expect(matchChord(g, k('g', 'M'), 'mac')).toBe(false);
    expect(matchChord(g, k('g', 'C'), 'other')).toBe(false);
  });
  it('Mod+1 is the digit without Shift', () => {
    const one = parseChord('Mod+1');
    expect(matchChord(one, k('1', 'M'), 'mac')).toBe(true);
    expect(matchChord(one, k('1', 'C'), 'other')).toBe(true);
    expect(matchChord(one, k('1', 'MS'), 'mac')).toBe(false);
    expect(matchChord(one, k('0', 'M'), 'mac')).toBe(false);
  });
  it('with Alt held the physical key (code) counts: macOS Alt changes event.key', () => {
    const prev = parseChord('Mod+Alt+Shift+F');
    expect(matchChord(prev, k('Ï', 'MSA', 'KeyF'), 'mac')).toBe(true);
    // without Alt only event.key counts (other keyboard layouts keep their letters)
    expect(matchChord(parseChord('Mod+Shift+F'), k('u', 'MS', 'KeyF'), 'mac')).toBe(false);
  });
  it('explicit Ctrl / Cmd chords', () => {
    const ctrlTab = parseChord('Ctrl+Tab');
    expect(matchChord(ctrlTab, k('Tab', 'C'), 'mac')).toBe(true);
    expect(matchChord(ctrlTab, k('Tab', 'M'), 'mac')).toBe(false);
    expect(matchChord(ctrlTab, k('Tab', 'C'), 'other')).toBe(true);
    const modCtrl = parseChord('Mod+Ctrl+F');
    expect(matchChord(modCtrl, k('f', 'MC'), 'mac')).toBe(true);
    expect(matchChord(modCtrl, k('f', 'C'), 'mac')).toBe(false);
    const cmdK = parseChord('Cmd+K');
    expect(matchChord(cmdK, k('k', 'M'), 'mac')).toBe(true);
    expect(matchChord(cmdK, k('k', 'C'), 'mac')).toBe(false);
  });
});

describe('chordsOverlap', () => {
  it('same chord, written differently', () => {
    expect(chordsOverlap(parseChord('Mod+Shift+F'), parseChord('Shift+Mod+f'), 'mac')).toBe(true);
  });
  it('Ctrl+X / Cmd+X and Mod+X can be the same key press', () => {
    expect(chordsOverlap(parseChord('Ctrl+X'), parseChord('Mod+X'), 'mac')).toBe(true);
    expect(chordsOverlap(parseChord('Cmd+X'), parseChord('Mod+X'), 'other')).toBe(true);
    expect(chordsOverlap(parseChord('Cmd+X'), parseChord('Ctrl+X'), 'mac')).toBe(false);
  });
  it('different keys or modifiers do not overlap', () => {
    expect(chordsOverlap(parseChord('Mod+Shift+F'), parseChord('Mod+Alt+Shift+F'), 'mac')).toBe(
      false,
    );
    expect(chordsOverlap(parseChord('Mod+Shift+F'), parseChord('Mod+F'), 'mac')).toBe(false);
  });
});

describe('punctuation keys (U04)', () => {
  it('Mod+Shift+. matches the shifted character by its physical key; Mod+. does not take Shift', () => {
    const black = parseChord('Mod+Shift+.');
    const bypass = parseChord('Mod+.');
    expect(
      matchChord(black, { key: '>', code: 'Period', metaKey: true, shiftKey: true }, 'mac'),
    ).toBe(true);
    expect(
      matchChord(black, { key: '.', code: 'Period', ctrlKey: true, shiftKey: true }, 'other'),
    ).toBe(true);
    expect(
      matchChord(black, { key: '>', code: 'Comma', metaKey: true, shiftKey: true }, 'mac'),
    ).toBe(false);
    expect(matchChord(bypass, { key: '.', code: 'Period', metaKey: true }, 'mac')).toBe(true);
    expect(
      matchChord(bypass, { key: '>', code: 'Period', metaKey: true, shiftKey: true }, 'mac'),
    ).toBe(false);
    expect(chordsOverlap(black, bypass, 'mac')).toBe(false);
    expect(formatChord(black, 'mac')).toBe('Cmd+Shift+.');
  });
});

describe('formatChord / codeMirrorKeys / platform', () => {
  it('labels follow the platform', () => {
    expect(formatChord(parseChord('Mod+Shift+D'), 'mac')).toBe('Cmd+Shift+D');
    expect(formatChord(parseChord('Mod+Shift+D'), 'other')).toBe('Ctrl+Shift+D');
    expect(formatChord(parseChord('Mod+Enter'), 'mac')).toBe('Cmd+Enter');
  });
  it('CodeMirror bindings: Mod = a Cmd and a Ctrl binding', () => {
    expect(codeMirrorKeys(parseChord('Mod+Enter'), 'mac')).toEqual(['Meta-Enter', 'Ctrl-Enter']);
    expect(codeMirrorKeys(parseChord('Mod+S'), 'other')).toEqual(['Meta-s', 'Ctrl-s']);
    expect(codeMirrorKeys(parseChord('Shift+Mod+S'), 'other')).toEqual([
      'Shift-Meta-s',
      'Shift-Ctrl-s',
    ]);
    expect(codeMirrorKeys(parseChord('Ctrl+Tab'), 'mac')).toEqual(['Ctrl-Tab']);
    expect(codeMirrorKeys(parseChord('Mod+Ctrl+F'), 'mac')).toEqual(['Ctrl-Meta-f']);
  });
  it('platformFromNavigator', () => {
    expect(platformFromNavigator({ platform: 'MacIntel' })).toBe('mac');
    expect(platformFromNavigator({ platform: 'Win32' })).toBe('other');
    expect(platformFromNavigator(undefined)).toBe('other');
  });
});
