// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { chooseFallback, createFallbackElement } from './fallback-media';

describe('chooseFallback (F6-10)', () => {
  it('video for mp4 / webm, image for png / jpg', () => {
    expect(chooseFallback('fallback.mp4')).toEqual({ kind: 'video', path: 'fallback.mp4' });
    expect(chooseFallback('fallback.webm')?.kind).toBe('video');
    expect(chooseFallback('fallback.png')).toEqual({ kind: 'image', path: 'fallback.png' });
    expect(chooseFallback('fallback.jpg')?.kind).toBe('image');
  });
  it('anything else is none (absent, other names, paths, other origins)', () => {
    for (const v of [
      undefined,
      null,
      3,
      '',
      'fallback.gif',
      'a/fallback.mp4',
      '../fallback.mp4',
      'https://x/fallback.mp4',
      'fallback.mp4 ',
    ])
      expect(chooseFallback(v)).toBeNull();
  });
});

describe('createFallbackElement', () => {
  it('video: muted, loop, playsinline, autoplay', () => {
    const v = createFallbackElement(
      document,
      { kind: 'video', path: 'fallback.mp4' },
      './fallback.mp4',
    ) as HTMLVideoElement;
    expect(v.tagName).toBe('VIDEO');
    expect(v.muted && v.loop && v.autoplay && v.playsInline).toBe(true);
    expect(v.hasAttribute('playsinline')).toBe(true);
  });
  it('image: img', () => {
    const i = createFallbackElement(
      document,
      { kind: 'image', path: 'fallback.png' },
      './fallback.png',
    );
    expect(i.tagName).toBe('IMG');
  });
});
