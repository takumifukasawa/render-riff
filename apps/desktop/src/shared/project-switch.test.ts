import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  PACKAGED_SAMPLE_DIR,
  SAMPLE_PROJECT_ENTRIES,
  isProjectMenuRequest,
  isProjectSwitch,
} from './project-switch';

describe('project switch vocabulary (PJ02)', () => {
  it('accepts only the File menu requests the editor has commands for', () => {
    expect(isProjectMenuRequest({ command: 'project.new' })).toBe(true);
    expect(isProjectMenuRequest({ command: 'project.open' })).toBe(true);
    expect(isProjectMenuRequest({ command: 'project.openRecent', path: '/p' })).toBe(true);
    expect(isProjectMenuRequest({ command: 'project.openRecent' })).toBe(false);
    expect(isProjectMenuRequest({ command: 'project.new', path: '/p' })).toBe(false);
    expect(isProjectMenuRequest({ command: 'layout.toggle' })).toBe(false);
    expect(isProjectMenuRequest(null)).toBe(false);
  });

  it('validates a switch target', () => {
    expect(isProjectSwitch({ kind: 'sample' })).toBe(true);
    expect(isProjectSwitch({ kind: 'new', path: '/p' })).toBe(true);
    expect(isProjectSwitch({ kind: 'open', path: '' })).toBe(false);
    expect(isProjectSwitch({ kind: 'delete', path: '/p' })).toBe(false);
    expect(isProjectSwitch('sample')).toBe(false);
  });

  it('the packaged app ships the sample project: electron-builder.yml filters match the entries', () => {
    const yml = readFileSync(join(import.meta.dirname, '../../electron-builder.yml'), 'utf8');
    const block = yml.slice(yml.indexOf(`to: ${PACKAGED_SAMPLE_DIR}`));
    expect(yml).toContain('from: ../../sketches');
    for (const e of SAMPLE_PROJECT_ENTRIES) {
      const pattern = e.endsWith('.json') ? e : `${e}/**`;
      expect(block, e).toContain(`- ${pattern}`);
    }
  });
});
