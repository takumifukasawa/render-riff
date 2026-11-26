import { ParamRegistry } from '@render-riff/params';
import { describe, expect, it } from 'vitest';
import { CameraRig } from './camera-rig';
import type { OrientationMode } from './pose-orientation';
import { bindCameraParams, CAMERA_PARAMS } from './camera-params';

describe('camera params (fit mode / crop offset)', () => {
  it('start from the rig and are applied live', () => {
    const rig = new CameraRig({ fitMode: 'letterbox', cropOffset: 0.25 });
    const { params } = bindCameraParams(rig);
    expect(params.get('fitMode')).toBe('letterbox');
    expect(params.get('cropOffset')).toBe(0.25);
    params.set('fitMode', 'crop');
    params.set('cropOffset', -0.5);
    expect(rig.fitMode).toBe('crop');
    expect(rig.cropOffset).toBe(-0.5);
  });

  it('are MIDI-bindable through the registry (global ids camera.*)', () => {
    const rig = new CameraRig();
    const { params } = bindCameraParams(rig);
    const reg = new ParamRegistry();
    reg.register(params);
    for (const id of ['camera.fitMode', 'camera.cropOffset'])
      expect(reg.resolve(id)?.decl.midi, id).toBe(true);
    // a knob: 0..1 -> -1..1; the enum picks its option
    reg.resolve('camera.cropOffset')!.set.setNormalized('cropOffset', 1);
    expect(rig.cropOffset).toBe(1);
    reg.resolve('camera.fitMode')!.set.setNormalized('fitMode', 1);
    expect(rig.fitMode).toBe('letterbox');
    reg.resolve('camera.fitMode')!.set.setNormalized('fitMode', 0);
    expect(rig.fitMode).toBe('crop');
  });

  it('orientationMode drives the orientation target (default landscape) and is MIDI-bindable', () => {
    const rig = new CameraRig();
    const target = { orientationMode: 'landscape' as OrientationMode };
    const { params } = bindCameraParams(rig, target);
    expect(params.get('orientationMode')).toBe('landscape');
    params.set('orientationMode', 'lock');
    expect(target.orientationMode).toBe('lock');
    params.set('orientationMode', 'auto4');
    expect(target.orientationMode).toBe('auto4');
    const reg = new ParamRegistry();
    reg.register(params);
    expect(reg.resolve('camera.orientationMode')?.decl.midi).toBe(true);
    reg.resolve('camera.orientationMode')!.set.setNormalized('orientationMode', 0);
    expect(target.orientationMode).toBe('landscape');
  });

  it('the fit changes the first-person frame (applied to the next frame)', () => {
    const rig = new CameraRig();
    rig.pushCapture({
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
    const crop = rig.frame(0, 1600, 900).fit;
    params.set('fitMode', 'letterbox');
    const box = rig.frame(0, 1600, 900).fit;
    expect(box).not.toEqual(crop);
    params.set('fitMode', 'crop');
    params.set('cropOffset', 1);
    expect(rig.frame(0, 1600, 900).fit).not.toEqual(crop);
  });

  it('declares exactly fitMode + cropOffset + orientationMode', () => {
    expect(CAMERA_PARAMS.params.map((d) => d.id)).toEqual([
      'fitMode',
      'cropOffset',
      'orientationMode',
    ]);
  });
});
