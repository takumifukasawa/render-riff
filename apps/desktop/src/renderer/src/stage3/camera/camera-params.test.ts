import {
  getParam,
  setParam,
  setParamNormalized,
  createParamRegistry,
  registerParamSet,
  resolveParam,
} from '@render-riff/params';
import { describe, expect, expectTypeOf, it } from 'vitest';
import type { CameraFitMode } from '@render-riff/features';
import type { FitMode } from './projection';
import { DEFAULT_ORBIT, ORBIT_PARAM_IDS } from '@render-riff/scene';
import { createCameraRig, pushCaptureCameraRig, captureViewCameraRig } from './camera-rig';
import type { OrientationMode } from './pose-orientation';
import { bindCameraParams, CAMERA_PARAMS } from './camera-params';

describe('camera params (fit mode / crop offset)', () => {
  it('start from the rig and are applied live', () => {
    const rig = createCameraRig({ fitMode: 'letterbox', cropOffset: 0.25 });
    const { params } = bindCameraParams(rig);
    expect(getParam(params, 'fitMode')).toBe('letterbox');
    expect(getParam(params, 'cropOffset')).toBe(0.25);
    setParam(params, 'fitMode', 'crop');
    setParam(params, 'cropOffset', -0.5);
    expect(rig.fitMode).toBe('crop');
    expect(rig.cropOffset).toBe(-0.5);
  });

  it('are MIDI-bindable through the registry (global ids camera.*)', () => {
    const rig = createCameraRig();
    const { params } = bindCameraParams(rig);
    const reg = createParamRegistry();
    registerParamSet(reg, params);
    for (const id of ['camera.fitMode', 'camera.cropOffset'])
      expect(resolveParam(reg, id)?.decl.midi, id).toBe(true);
    // a knob: 0..1 -> -1..1; the enum picks its option
    setParamNormalized(resolveParam(reg, 'camera.cropOffset')!.set, 'cropOffset', 1);
    expect(rig.cropOffset).toBe(1);
    setParamNormalized(resolveParam(reg, 'camera.fitMode')!.set, 'fitMode', 1);
    expect(rig.fitMode).toBe('letterbox');
    setParamNormalized(resolveParam(reg, 'camera.fitMode')!.set, 'fitMode', 0);
    expect(rig.fitMode).toBe('crop');
  });

  it('orientationMode drives the orientation target (default landscape) and is MIDI-bindable', () => {
    const rig = createCameraRig();
    let mode: OrientationMode = 'landscape';
    const target = { get: () => mode, set: (m: OrientationMode) => void (mode = m) };
    const { params } = bindCameraParams(rig, target);
    expect(getParam(params, 'orientationMode')).toBe('landscape');
    setParam(params, 'orientationMode', 'lock');
    expect(mode).toBe('lock');
    setParam(params, 'orientationMode', 'auto4');
    expect(mode).toBe('auto4');
    const reg = createParamRegistry();
    registerParamSet(reg, params);
    expect(resolveParam(reg, 'camera.orientationMode')?.decl.midi).toBe(true);
    setParamNormalized(resolveParam(reg, 'camera.orientationMode')!.set, 'orientationMode', 0);
    expect(mode).toBe('landscape');
  });

  it('the fit changes the first-person frame (applied to the next frame)', () => {
    const rig = createCameraRig();
    pushCaptureCameraRig(rig, {
      time: 0,
      localMs: 0,
      cameraToWorld: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      intrinsics: {
        fx: 1500,
        fy: 1500,
        cx: 960,
        cy: 720,
        referenceWidth: 1920,
        referenceHeight: 1440,
      },
    });
    const { params } = bindCameraParams(rig);
    const crop = captureViewCameraRig(rig, 0, 1600, 900).fit;
    setParam(params, 'fitMode', 'letterbox');
    const box = captureViewCameraRig(rig, 0, 1600, 900).fit;
    expect(box).not.toEqual(crop);
    setParam(params, 'fitMode', 'crop');
    setParam(params, 'cropOffset', 1);
    expect(captureViewCameraRig(rig, 0, 1600, 900).fit).not.toEqual(crop);
  });

  it('declares exactly fitMode + cropOffset + orientationMode + the C401 orbit params', () => {
    expect(CAMERA_PARAMS.params.map((d) => d.id)).toEqual([
      'fitMode',
      'cropOffset',
      'orientationMode',
      'orbitYaw',
      'orbitPitch',
      'orbitDistance',
    ]);
    // the ids the default Orbit Camera references (packages/scene ORBIT_PARAM_IDS)
    expect(Object.values(ORBIT_PARAM_IDS)).toEqual(
      ['orbitYaw', 'orbitPitch', 'orbitDistance'].map((id) => `camera.${id}`),
    );
    const byId = new Map(CAMERA_PARAMS.params.map((d) => [d.id, d]));
    expect(byId.get('orbitYaw')).toMatchObject({ default: DEFAULT_ORBIT.yaw, midi: true });
    expect(byId.get('orbitPitch')).toMatchObject({ default: DEFAULT_ORBIT.pitch, midi: true });
    expect(byId.get('orbitDistance')).toMatchObject({
      default: DEFAULT_ORBIT.distance,
      midi: true,
    });
  });
});

describe('camera params (catalogue, X1-5)', () => {
  it("the catalogue's fit modes are the projection's", () => {
    expectTypeOf<CameraFitMode>().toEqualTypeOf<FitMode>();
  });
});
