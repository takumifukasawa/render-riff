// F6-7: the player page's CSP (plan f6-export "書き出し先のフォルダの安全"): no inline script or
// style, requests / images / media from the folder's origin only. Checked on index.html (the
// build copies the meta tag as is; vite.config.ts writes no inline script).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const html = readFileSync(join(__dirname, '..', 'index.html'), 'utf8');

function csp(): Map<string, string[]> {
  const m = /<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(html);
  if (!m) throw new Error('index.html has no CSP meta tag');
  return new Map(
    m[1]!
      .split(';')
      .map((d) => d.trim().split(/\s+/))
      .filter((d) => d[0])
      .map(([name, ...values]) => [name!, values]),
  );
}

describe('player page CSP (F6-7)', () => {
  it('limits every fetch directive to the folder origin; nothing unsafe', () => {
    const p = csp();
    for (const d of [
      'default-src',
      'script-src',
      'style-src',
      'connect-src',
      'img-src',
      'media-src',
    ])
      expect(p.get(d), d).toEqual(["'self'"]);
    expect(p.get('object-src')).toEqual(["'none'"]);
    expect(p.get('base-uri')).toEqual(["'none'"]);
    expect([...p.values()].flat().filter((v) => /unsafe|\*|data:|blob:|https?:/.test(v))).toEqual(
      [],
    );
  });

  it('has no inline script or style in the page', () => {
    const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)];
    expect(scripts.length).toBeGreaterThan(0);
    for (const [, attrs, body] of scripts) {
      expect(attrs).toMatch(/\bsrc="/);
      expect(body!.trim()).toBe('');
    }
    expect(html).not.toMatch(/<style\b|\sstyle="|\son[a-z]+="/);
  });
});
