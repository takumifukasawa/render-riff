/**
 * The material screen on the design reference page: the REAL `MaterialView` over a document store
 * whose `get` answers one fixed material file (no output window on this page).
 */
import { useEffect, useState } from 'react';
import type { MaterialGetResult } from '../../../shared/api/methods-material';
import type { TextureSnapshot } from '../../../shared/texture-files';
import { connectDocEdit, createDocEditStore, openDocEdit } from '../doc-edit/store';
import type { MaterialsReport } from '../host/protocol/material-report';
import { createMaterialLive } from '../material-editor/live';
import { MaterialView } from '../material-editor/MaterialInspector';
import { MATERIAL_DOC } from '../material-editor/model';
import type { MaterialEditStore } from '../material-editor/page';

const VALUES = {
  color: [0.8, 0.8, 0.8],
  roughness: 0.4,
  metallic: 0,
  emissive: [0, 0, 0],
  emissiveIntensity: 1,
  level: 0.5,
  tint: [1, 0.5, 0.2],
  uvScale: [1, 1],
};

const MATERIAL: MaterialGetResult = {
  name: 'wash',
  status: 'ok',
  state: 'ready',
  meshCount: 2,
  sdfCount: 0,
  material: {
    version: 1,
    id: 'wash',
    shader: 'wash.glsl',
    values: { roughness: 0.4, level: 0.5, tint: VALUES.tint },
    textures: { color: 'wood.png', mask: 'gone.png' },
  },
  values: VALUES,
  problems: [],
  params: [
    { name: 'level', type: 'float', default: 1, min: 0, max: 1, doc: 'Brightness.' },
    { name: 'tint', type: 'vec3', default: [1, 1, 1], min: 0, max: 1, doc: 'Albedo.', ui: 'color' },
  ],
  textures: [{ name: 'mask', doc: 'Where the tint is.', colorSpace: 'linear' }],
  meshes: [],
  sdfs: [],
  revision: 1,
  canUndo: false,
  canRedo: false,
};

const REPORT: MaterialsReport = { files: ['wash.glsl'], materials: [], project: ['wash'] };

const IMAGES: TextureSnapshot = {
  seq: 1,
  files: [{ file: 'wood.png', bytes: 1, mtimeMs: 1 }],
  truncated: false,
};

const noop = () => {};

function fixtureStore(): MaterialEditStore {
  const refuse = async () => ({
    ok: false as const,
    error: { code: 'noOutput' as const, message: 'The design reference edits nothing' },
  });
  return createDocEditStore<MaterialGetResult>(
    MATERIAL_DOC,
    {
      get: async () => ({ ok: true as const, result: MATERIAL }),
      apply: refuse,
      undo: refuse,
      redo: refuse,
    },
    { begin: noop, move: noop, end: noop, cancel: noop },
  );
}

export function MaterialFixture() {
  const [s] = useState(() => ({ store: fixtureStore(), live: createMaterialLive() }));
  useEffect(() => {
    const off = connectDocEdit(s.store, {
      isShown: () => true,
      subscribeShown: () => noop,
      subscribeLink: (cb) => (cb(true), noop),
      subscribeChanged: () => noop,
    });
    openDocEdit(s.store, MATERIAL.name);
    return off;
  }, [s]);
  return (
    <MaterialView
      id={MATERIAL.name}
      {...s}
      users={MATERIAL.meshCount}
      report={REPORT}
      images={IMAGES}
    />
  );
}
