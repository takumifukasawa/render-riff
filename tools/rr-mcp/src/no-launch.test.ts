// The bridge never launches Electron (focus rule, decision 0021 E): no process spawning and no
// Electron import anywhere in its sources.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

it('the bridge sources import neither child_process nor electron', () => {
  const dir = dirname(fileURLToPath(import.meta.url));
  const files = readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));
  expect(files.length).toBeGreaterThan(3);
  for (const f of files) {
    const text = readFileSync(join(dir, f), 'utf8');
    expect(text, f).not.toMatch(/from ['"](node:)?child_process['"]/);
    expect(text, f).not.toMatch(/from ['"]electron['"]/);
    expect(text, f).not.toMatch(/\b(spawn|exec|execFile|fork)\(/);
  }
});
