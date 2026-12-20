import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  MAX_AUDIO_DEPTH,
  MAX_AUDIO_FILES,
  audioUrl,
  hasAudioExtension,
  isAudioPath,
} from '../shared/audio-files';
import {
  importAudioFiles,
  isAudioWatchEvent,
  parseAudioUrl,
  readAudioFile,
  scanAudio,
  serveAudio,
} from './audio-files';

let root = '';
let outside = '';
const put = (rel: string, data: string | Uint8Array = 'x') => {
  const p = join(root, rel);
  mkdirSync(join(p, '..'), { recursive: true });
  writeFileSync(p, data);
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'rr-audio-'));
  outside = mkdtempSync(join(tmpdir(), 'rr-audio-out-'));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

describe('shared helpers', () => {
  it('knows the formats', () => {
    expect(hasAudioExtension('a.WAV')).toBe(true);
    expect(hasAudioExtension('a.m4a')).toBe(true);
    expect(hasAudioExtension('.wav')).toBe(false);
    expect(hasAudioExtension('a.txt')).toBe(false);
  });
  it('isAudioPath wants audio/<plain segments>.<ext>', () => {
    expect(isAudioPath('audio/a.wav')).toBe(true);
    expect(isAudioPath('audio/sub/a.ogg')).toBe(true);
    for (const bad of [
      'a.wav',
      'audio/a.txt',
      'audio/../a.wav',
      'audio//a.wav',
      '/audio/a.wav',
      'audio\\a.wav',
      'other/a.wav',
      'audio/a.wav\0',
      42,
    ])
      expect(isAudioPath(bad)).toBe(false);
  });
  it('audioUrl encodes each segment and carries the mtime', () => {
    expect(audioUrl('audio/my song.wav', 12.7)).toBe('rr-audio://project/audio/my%20song.wav?v=12');
  });
});

describe('scanAudio', () => {
  it('lists audio files under audio/ only, sorted, with size and mtime', async () => {
    put('audio/b.wav', '1234');
    put('audio/a.flac', '12');
    put('audio/sub/c.mp3');
    put('audio/readme.txt');
    put('other/d.wav');
    const s = await scanAudio(root);
    expect(s.files.map((f) => f.file)).toEqual(['audio/a.flac', 'audio/b.wav', 'audio/sub/c.mp3']);
    expect(s.files[1]).toMatchObject({ name: 'b.wav', bytes: 4 });
    expect(s.files[1]!.mtimeMs).toBeGreaterThan(0);
    expect(s.truncated).toBe(false);
  });
  it('is empty without an audio folder', async () => {
    expect(await scanAudio(root)).toEqual({ files: [], truncated: false });
  });
  it('skips symlinks', async () => {
    put('audio/a.wav');
    writeFileSync(join(outside, 'x.wav'), 'x');
    symlinkSync(join(outside, 'x.wav'), join(root, 'audio', 'link.wav'));
    symlinkSync(outside, join(root, 'audio', 'dir'));
    expect((await scanAudio(root)).files.map((f) => f.file)).toEqual(['audio/a.wav']);
  });
  it('caps files and depth and says so', async () => {
    for (let i = 0; i < MAX_AUDIO_FILES + 3; i++) put(`audio/f${String(i).padStart(4, '0')}.wav`);
    const s = await scanAudio(root);
    expect(s.files).toHaveLength(MAX_AUDIO_FILES);
    expect(s.truncated).toBe(true);
    rmSync(join(root, 'audio'), { recursive: true });
    put(`audio/${Array.from({ length: MAX_AUDIO_DEPTH + 1 }, () => 'd').join('/')}/deep.wav`);
    const d = await scanAudio(root);
    expect(d.files).toEqual([]);
    expect(d.truncated).toBe(true);
  });
});

describe('parseAudioUrl', () => {
  it('reads the project path', () => {
    expect(parseAudioUrl(audioUrl('audio/sub/my song.wav', 5))).toEqual({
      ok: true,
      file: 'audio/sub/my song.wav',
    });
  });
  it('refuses a wrong host, an escape and a non-audio path', () => {
    expect(parseAudioUrl('rr-audio://x/audio/a.wav')).toMatchObject({ ok: false });
    expect(parseAudioUrl('rr-audio://project/audio/..%2f..%2fsecret.wav')).toMatchObject({
      ok: false,
    });
    expect(parseAudioUrl('rr-audio://project/audio/%2e%2e/a.wav')).toMatchObject({ ok: false });
    expect(parseAudioUrl('rr-audio://project/project.json')).toMatchObject({ ok: false });
    expect(parseAudioUrl('rr-audio://project/audio/a.txt')).toMatchObject({ ok: false });
    expect(parseAudioUrl('not a url')).toMatchObject({ ok: false });
    expect(parseAudioUrl('rr-audio://project/audio/%E0%A4%A.wav')).toMatchObject({ ok: false });
  });
});

describe('readAudioFile / serveAudio', () => {
  it('serves the bytes with the content type', async () => {
    put('audio/a.wav', 'RIFFdata');
    const r = await serveAudio(root, audioUrl('audio/a.wav', 1));
    expect(r.status).toBe(200);
    expect(r.contentType).toBe('audio/wav');
    expect(Buffer.from(r.body as Uint8Array).toString()).toBe('RIFFdata');
  });
  it('404 for a missing file, 400 for a bad url', async () => {
    expect((await serveAudio(root, audioUrl('audio/none.wav'))).status).toBe(404);
    expect((await serveAudio(root, 'rr-audio://project/audio/..%2fa.wav')).status).toBe(400);
  });
  it('does not follow a file symlink out of audio/', async () => {
    mkdirSync(join(root, 'audio'));
    writeFileSync(join(outside, 'secret.wav'), 'SECRET');
    symlinkSync(join(outside, 'secret.wav'), join(root, 'audio', 'leak.wav'));
    const r = await serveAudio(root, audioUrl('audio/leak.wav'));
    expect(r.status).toBe(403);
    expect(r.body).not.toBeInstanceOf(Uint8Array);
  });
  it('does not follow a folder symlink out of audio/', async () => {
    mkdirSync(join(root, 'audio'));
    writeFileSync(join(outside, 'secret.wav'), 'SECRET');
    symlinkSync(outside, join(root, 'audio', 'dir'));
    expect((await serveAudio(root, audioUrl('audio/dir/secret.wav'))).status).toBe(403);
  });
  it('does not serve when audio/ itself is a link out of the project', async () => {
    writeFileSync(join(outside, 'secret.wav'), 'SECRET');
    symlinkSync(outside, join(root, 'audio'));
    expect((await serveAudio(root, audioUrl('audio/secret.wav'))).status).toBe(403);
  });
  it('refuses a directory named like a file', async () => {
    mkdirSync(join(root, 'audio', 'd.wav'), { recursive: true });
    expect((await readAudioFile(root, 'audio/d.wav')).ok).toBe(false);
  });
  it('never serves a file outside audio/ even with a crafted path', async () => {
    put('project.json', '{}');
    for (const f of ['project.json', 'audio/../project.json', '../project.json'])
      expect((await readAudioFile(root, f)).ok).toBe(false);
  });
});

describe('importAudioFiles', () => {
  it('copies audio files in, renaming on a clash, and skips the rest with a reason', async () => {
    put('audio/a.wav', 'old');
    writeFileSync(join(outside, 'a.wav'), 'new');
    writeFileSync(join(outside, 'b.FLAC'), 'bb');
    writeFileSync(join(outside, 'c.txt'), 'c');
    const r = await importAudioFiles(root, [
      join(outside, 'a.wav'),
      join(outside, 'b.FLAC'),
      join(outside, 'c.txt'),
      join(outside, 'missing.wav'),
      'relative.wav',
    ]);
    if (!r.ok) throw new Error(r.reason);
    expect(r.imported).toEqual([
      { from: join(outside, 'a.wav'), file: 'audio/a-2.wav' },
      { from: join(outside, 'b.FLAC'), file: 'audio/b.FLAC' },
    ]);
    expect(r.skipped.map((s) => s.from)).toEqual([
      join(outside, 'c.txt'),
      join(outside, 'missing.wav'),
      'relative.wav',
    ]);
    expect(readFileSync(join(root, 'audio', 'a.wav'), 'utf8')).toBe('old');
    expect(readFileSync(join(root, 'audio', 'a-2.wav'), 'utf8')).toBe('new');
  });
  it('creates audio/ and refuses a non-array', async () => {
    writeFileSync(join(outside, 'a.ogg'), 'o');
    const r = await importAudioFiles(root, [join(outside, 'a.ogg')]);
    expect(r.ok && r.imported[0]!.file).toBe('audio/a.ogg');
    expect((await importAudioFiles(root, 'x')).ok).toBe(false);
  });
  it('does not write through an audio/ link that leaves the project', async () => {
    symlinkSync(outside, join(root, 'audio'));
    const src = mkdtempSync(join(tmpdir(), 'rr-audio-src-'));
    try {
      writeFileSync(join(src, 'a.wav'), 'x');
      const r = await importAudioFiles(root, [join(src, 'a.wav')]);
      expect(r.ok).toBe(false);
    } finally {
      rmSync(src, { recursive: true, force: true });
    }
  });
});

describe('isAudioWatchEvent', () => {
  it('reacts to audio files, folders and unknown names', () => {
    expect(isAudioWatchEvent('a.wav')).toBe(true);
    expect(isAudioWatchEvent('sub')).toBe(true);
    expect(isAudioWatchEvent(null)).toBe(true);
    expect(isAudioWatchEvent('.DS_Store')).toBe(false);
    expect(isAudioWatchEvent('notes.txt')).toBe(false);
  });
});
