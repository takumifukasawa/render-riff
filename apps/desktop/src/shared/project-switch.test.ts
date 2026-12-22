import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  PACKAGED_SAMPLE_DIR,
  SAMPLE_PROJECT_ENTRIES,
  isProjectMenuRequest,
  isProjectSwitch,
  isRecentProjectList,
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
    // PF02 F8: File > New Scene... / Open Scene... (no argument: the editor asks in its palette)
    expect(isProjectMenuRequest({ command: 'scene.new' })).toBe(true);
    expect(isProjectMenuRequest({ command: 'scene.open' })).toBe(true);
    expect(isProjectMenuRequest({ command: 'scene.open', path: 'scenes/x.scene.json' })).toBe(
      false,
    );
    // F6-8: File > Export Web Player... (no argument: main asks for the folder)
    expect(isProjectMenuRequest({ command: 'export.webPlayer' })).toBe(true);
    expect(isProjectMenuRequest({ command: 'export.webPlayer', path: '/out' })).toBe(false);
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

describe('isRecentProjectList (RV01: main pushes the list to the editor)', () => {
  it('accepts a bounded list of {path, name, exists}, nothing else', () => {
    expect(isRecentProjectList([])).toBe(true);
    expect(isRecentProjectList([{ path: '/a', name: 'A', exists: true }])).toBe(true);
    expect(isRecentProjectList([{ path: '/a', name: 'A' }])).toBe(false);
    expect(isRecentProjectList([{ path: 1, name: 'A', exists: true }])).toBe(false);
    expect(isRecentProjectList({ length: 0 })).toBe(false);
    expect(isRecentProjectList(Array(1000).fill({ path: '/a', name: 'A', exists: true }))).toBe(
      false,
    );
  });
});
