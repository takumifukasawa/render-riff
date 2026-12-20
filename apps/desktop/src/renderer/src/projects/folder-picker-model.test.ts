import { describe, expect, it } from 'vitest';
import { TYPE_AHEAD_EMPTY } from '../kit/menu-model';
import {
  cleanTypedPath,
  folderCountText,
  folderLabel,
  folderListKey,
  joinFolder,
  looksAbsolute,
  separatorOf,
} from './folder-picker-model';

const names = ['Alpha', 'apple', 'Beta', 'cat'];
const key = (k: string, sel: number | null, extra: object = {}) =>
  folderListKey(names, sel, { key: k, ...extra }, TYPE_AHEAD_EMPTY, 1000);

describe('folder list keyboard (UI04)', () => {
  it('arrows / Home / End move the selection (wrapping), starting from none', () => {
    expect(key('ArrowDown', null)).toEqual({ type: 'select', index: 0 });
    expect(key('ArrowDown', 3)).toEqual({ type: 'select', index: 0 });
    expect(key('ArrowUp', null)).toEqual({ type: 'select', index: 3 });
    expect(key('Home', 2)).toEqual({ type: 'select', index: 0 });
    expect(key('End', 0)).toEqual({ type: 'select', index: 3 });
  });
  it('Enter / Right go into the selected folder, nothing without a selection', () => {
    expect(key('Enter', 2)).toEqual({ type: 'open', index: 2 });
    expect(key('ArrowRight', 1)).toEqual({ type: 'open', index: 1 });
    expect(key('Enter', null)).toEqual({ type: 'none' });
  });
  it('Backspace / Left / Alt+Up go to the parent folder', () => {
    expect(key('Backspace', 1)).toEqual({ type: 'up' });
    expect(key('ArrowLeft', null)).toEqual({ type: 'up' });
    expect(key('ArrowUp', 2, { altKey: true })).toEqual({ type: 'up' });
  });
  it('a letter jumps to the next folder starting with it (case-insensitive)', () => {
    const a = key('a', null);
    expect(a).toMatchObject({ type: 'select', index: 0 });
    const c = key('c', 0);
    expect(c).toMatchObject({ type: 'select', index: 3 });
    expect(key('z', 0)).toEqual({ type: 'none' });
    expect(key('a', 0, { ctrlKey: true })).toEqual({ type: 'none' });
  });
  it('an empty folder list selects nothing', () => {
    expect(folderListKey([], null, { key: 'ArrowDown' }, TYPE_AHEAD_EMPTY, 0)).toEqual({
      type: 'none',
    });
  });
});

describe('folder paths (UI04)', () => {
  it("joins with the path's own separator, once at a root", () => {
    expect(joinFolder('/Users/me', 'work')).toBe('/Users/me/work');
    expect(joinFolder('/', 'usr')).toBe('/usr');
    expect(joinFolder('C:\\Users\\me', 'work')).toBe('C:\\Users\\me\\work');
    expect(joinFolder('C:\\', 'Users')).toBe('C:\\Users');
    expect(separatorOf('/a/b')).toBe('/');
    expect(separatorOf('D:\\x')).toBe('\\');
  });
  it('names a folder by its last segment', () => {
    expect(folderLabel('/Users/me/work')).toBe('work');
    expect(folderLabel('C:\\Users\\me')).toBe('me');
    expect(folderLabel('/')).toBe('/');
  });
  it('knows an absolute typed path and cleans pasted quotes / spaces', () => {
    for (const p of ['/a', 'C:\\a', 'C:/a', '\\\\srv\\share'])
      expect(looksAbsolute(p), p).toBe(true);
    for (const p of ['a/b', '~/a', '', 'C:a']) expect(looksAbsolute(p), p).toBe(false);
    expect(cleanTypedPath('  "/Users/me/my dir"  ')).toBe('/Users/me/my dir');
    expect(cleanTypedPath("'/x'")).toBe('/x');
    expect(cleanTypedPath(' /x ')).toBe('/x');
  });
  it('counts folders and says when the list was cut', () => {
    expect(folderCountText(0, null)).toBe('No folders');
    expect(folderCountText(1, null)).toBe('1 folder');
    expect(folderCountText(5, null)).toBe('5 folders');
    expect(folderCountText(1000, 'entries')).toMatch(/too large/);
    expect(folderCountText(3, 'time')).toMatch(/slow/);
  });
});
