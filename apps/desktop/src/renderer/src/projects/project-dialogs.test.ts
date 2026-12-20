import { describe, expect, it, vi } from 'vitest';
import {
  createProjectDialogs,
  projectFlowUi,
  requestFolder,
  requestImport,
} from './project-dialogs';

const req = { kind: 'open' as const, start: '/h', places: [], confirm: vi.fn() };

describe('project dialogs store (UI04)', () => {
  it('a folder request is open until it resolves, then cleared', async () => {
    const s = createProjectDialogs();
    const seen = vi.fn();
    s.listeners.add(seen);
    const p = requestFolder(s, req);
    expect(s.folder?.start).toBe('/h');
    s.folder!.resolve('/h/proj');
    expect(await p).toBe('/h/proj');
    expect(s.folder).toBeNull();
    expect(seen).toHaveBeenCalledTimes(2);
  });
  it('a second request cancels the first', async () => {
    const s = createProjectDialogs();
    const first = requestFolder(s, req);
    const second = requestFolder(s, { ...req, start: '/other' });
    expect(await first).toBeNull();
    expect(s.folder?.start).toBe('/other');
    s.folder!.resolve(null);
    expect(await second).toBeNull();
    expect(s.folder).toBeNull();
  });
  it('the import question resolves its answer; a replaced one is cancelled', async () => {
    const s = createProjectDialogs();
    const summary = { total: 2, folders: [{ folder: '.', count: 2 }] };
    const a = requestImport(s, summary);
    const b = requestImport(s, summary);
    expect(await a).toBe('cancel');
    s.importAsk!.resolve({ import: true });
    expect(await b).toEqual({ import: true });
    expect(s.importAsk).toBeNull();
  });
  it('the flow ui is backed by the store', async () => {
    const s = createProjectDialogs();
    const ui = projectFlowUi(s);
    const p = ui.pickFolder('new', '/h', [], vi.fn());
    expect(s.folder?.kind).toBe('new');
    s.folder!.resolve('/h/x');
    expect(await p).toBe('/h/x');
  });
});
