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
      space: 'local',
      snap: 1,
      gizmos: true,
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
      space: 'local',
      snap: 0.25,
      gizmos: true,
    });
    expect(cb).toHaveBeenCalledTimes(1);
    setGizmoSettings(s, { space: 'local' });
    setGizmoSettings(s, { snap: 0.33 }); // not offered: ignored
    expect(storage.setItem).toHaveBeenCalledTimes(1);
    expect(createGizmoSettingsStore(storage).state.space).toBe('local');
  });
});
