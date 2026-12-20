// SC04: the gizmo settings (editor setting `rr.sceneView`): world / 0.25 by default, bad values
// fall back, changes are stored and notified.
import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_GIZMO_SETTINGS,
  GIZMO_SETTINGS_KEY,
  createGizmoSettingsStore,
  parseGizmoSettings,
  setGizmoSettings,
  subscribeGizmoSettings,
} from './gizmo-settings';

describe('gizmo settings (SC04)', () => {
  it('defaults: world axes, snap 0.25; bad / unknown values fall back', () => {
    expect(DEFAULT_GIZMO_SETTINGS).toMatchObject({ space: 'world', snap: 0.25 });
    expect(parseGizmoSettings(null)).toBe(DEFAULT_GIZMO_SETTINGS);
    expect(parseGizmoSettings('{')).toBe(DEFAULT_GIZMO_SETTINGS);
    expect(parseGizmoSettings('{"version":2,"space":"local"}')).toBe(DEFAULT_GIZMO_SETTINGS);
    expect(parseGizmoSettings('{"version":1,"space":"up","snap":0.3}')).toEqual(
      DEFAULT_GIZMO_SETTINGS,
    );
    expect(parseGizmoSettings('{"version":1,"space":"local","snap":1}')).toEqual({
      version: 1,
      tool: 'move',
      space: 'local',
      snap: 1,
      gizmos: true,
      viewMode: 'lit',
      flags: { bloom: true, shadows: true, lighting: true, sdf: true, particles: true },
    });
  });

  it('the Gizmos toggle (V401): on by default, persisted, a bad value falls back to on', () => {
    expect(DEFAULT_GIZMO_SETTINGS.gizmos).toBe(true);
    expect(parseGizmoSettings('{"version":1,"gizmos":false}').gizmos).toBe(false);
    expect(parseGizmoSettings('{"version":1,"gizmos":"no"}').gizmos).toBe(true);
    const data = new Map<string, string>();
    const storage = {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
    };
    const s = createGizmoSettingsStore(storage);
    setGizmoSettings(s, { gizmos: false });
    expect(createGizmoSettingsStore(storage).state.gizmos).toBe(false);
  });

  it('a change is stored and notified; no change, no write', () => {
    const data = new Map<string, string>();
    const storage = {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: vi.fn((k: string, v: string) => void data.set(k, v)),
    };
    const s = createGizmoSettingsStore(storage);
    const cb = vi.fn();
    subscribeGizmoSettings(s, cb);
    setGizmoSettings(s, { space: 'local' });
    expect(JSON.parse(data.get(GIZMO_SETTINGS_KEY)!)).toEqual({
      version: 1,
      tool: 'move',
      space: 'local',
      snap: 0.25,
      gizmos: true,
      viewMode: 'lit',
      flags: { bloom: true, shadows: true, lighting: true, sdf: true, particles: true },
    });
    expect(cb).toHaveBeenCalledTimes(1);
    setGizmoSettings(s, { space: 'local' });
    setGizmoSettings(s, { snap: 0.33 }); // not offered: ignored
    expect(storage.setItem).toHaveBeenCalledTimes(1);
    expect(createGizmoSettingsStore(storage).state.space).toBe('local');
  });

  it('G401: the tool (W Move / E Rotate / R Scale): move by default, persisted, a bad value falls back', () => {
    expect(DEFAULT_GIZMO_SETTINGS.tool).toBe('move');
    expect(parseGizmoSettings('{"version":1,"tool":"rotate"}').tool).toBe('rotate');
    // SV02g: the Scale tool
    expect(parseGizmoSettings('{"version":1,"tool":"scale"}').tool).toBe('scale');
    expect(parseGizmoSettings('{"version":1,"tool":"shear"}').tool).toBe('move');
    const data = new Map<string, string>();
    const storage = {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
    };
    setGizmoSettings(createGizmoSettingsStore(storage), { tool: 'rotate' });
    expect(createGizmoSettingsStore(storage).state.tool).toBe('rotate');
    setGizmoSettings(createGizmoSettingsStore(storage), { tool: 'scale' });
    expect(createGizmoSettingsStore(storage).state.tool).toBe('scale');
  });

  it('V402: viewMode + Show Flags default to Lit / all on, persist, bad values fall back', () => {
    expect(DEFAULT_GIZMO_SETTINGS.viewMode).toBe('lit');
    expect(Object.values(DEFAULT_GIZMO_SETTINGS.flags).every(Boolean)).toBe(true);
    const bad = parseGizmoSettings(
      '{"version":1,"viewMode":"nope","flags":{"bloom":false,"shadows":"x","what":false}}',
    );
    expect(bad.viewMode).toBe('lit');
    expect(bad.flags).toEqual({ ...DEFAULT_GIZMO_SETTINGS.flags, bloom: false });
    const data = new Map<string, string>();
    const storage = {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
    };
    const s = createGizmoSettingsStore(storage);
    const cb = vi.fn();
    subscribeGizmoSettings(s, cb);
    setGizmoSettings(s, { viewMode: 'wireframe', flags: { shadows: false } });
    setGizmoSettings(s, { flags: { sdf: false } }); // merged, not replaced
    setGizmoSettings(s, { flags: { sdf: false } }); // no change: no write, no notify
    expect(cb).toHaveBeenCalledTimes(2);
    const back = createGizmoSettingsStore(storage).state;
    expect(back.viewMode).toBe('wireframe');
    expect(back.flags).toEqual({ ...DEFAULT_GIZMO_SETTINGS.flags, shadows: false, sdf: false });
  });
});
