// @vitest-environment jsdom
// F6-R1: opened over file://, Chrome blocks the module script (origin null) and main.ts never
// runs. public/file-protocol.js is a classic script (allowed by `script-src 'self'`) that shows
// the table's file:// text by itself; over http(s) it does nothing.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { failureMessage } from './failures';

const src = readFileSync(join(__dirname, '..', 'public', 'file-protocol.js'), 'utf8');
const html = readFileSync(join(__dirname, '..', 'index.html'), 'utf8');

function run(protocol: string): HTMLElement {
  document.body.innerHTML = '<div id="player"></div>';
  // the script reads the globals `location` and `document`: the parameters stand in for them
  new Function('location', 'document', src)({ protocol }, document);
  return document.getElementById('player')!;
}

describe('file:// check (F6-R1)', () => {
  it('file: shows the table text as the fatal message', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const root = run('file:');
    const box = root.querySelector('.rr-player-fatal[role=alert]');
    expect(box?.textContent).toBe(
      failureMessage({ kind: 'fetch', path: 'export.json', fileProtocol: true }).text,
    );
  });

  it('http(s): nothing', () => {
    expect(run('http:').children).toHaveLength(0);
    expect(run('https:').children).toHaveLength(0);
  });

  it('the page loads it as a classic script from the folder, before the module', () => {
    const classic = /<script src="\.\/file-protocol\.js"><\/script>/.exec(html);
    expect(classic).not.toBeNull();
    expect(html.indexOf('file-protocol.js')).toBeLessThan(html.indexOf('type="module"'));
  });
});
