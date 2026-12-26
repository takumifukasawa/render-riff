/**
 * M3a (plan f4-m3-materials.md D8): the live params of the materials, `material.<id>.<param>`: the
 * built-in values and what the shader declares. Declared default < the file's `values` < live < the
 * mesh's own values.
 *
 * A material has two values: the file's (`MaterialEntry.now`, what the editor is told) and the one
 * the meshes are drawn with (`drawnMaterial`, the live values on top). A live write moves the
 * revision the meshes and the timelines' base values follow, nothing else: no file is synced, no
 * pipeline built and nobody told or kept waiting.
 *
 * The params live as long as the entry, not as long as a mesh names the material: a script that
 * switches materials keeps the values and what the timeline holds. That includes a shader whose
 * slot went to another material meanwhile: the declaration last known counts until it is back.
 *
 * The previous page's live values (a reload) go to the materials of the first sync only.
 * Plain data + functions.
 */
import {
  addDeclaredParam,
  type DeclaredParamSlot,
  type LiveParamDecls,
} from '@render-riff/features';
import {
  defineParams,
  resetParams,
  sameValue,
  subscribeParams,
  type ParamDecl,
  type ParamValue,
} from '@render-riff/params';
import {
  BUILTIN_MATERIAL_VALUES,
  BUILTIN_MESH_MATERIAL,
  MAX_EMISSIVE_INTENSITY,
  resolveMaterialValues,
  type MaterialDeclaration,
  type MaterialFile,
  type MaterialParamValue,
  type MeshMaterialValues,
} from '@render-riff/scene';
import { BUILTIN_MATERIAL, type MeshMaterial } from '../stage3/scene/mesh-material-source';
import {
  dropFileParams,
  moveFileValues,
  movedValues,
  resumeFileParam,
  takeFileParams,
  type FileParams,
} from './file-param-sets';
import type { MaterialEntry, Materials } from './material-files';

/** Namespace of the params, and of their ids in the session values. */
const NAMESPACE = 'material';

/** The live side of a material (`MaterialEntry.liveSet`). */
export type LiveMaterial = FileParams & {
  /** Where the declared params go. */
  slots: readonly DeclaredParamSlot[];
  /** The declaration they were made from, and its shader. */
  shader: string | undefined;
  declaration: MaterialDeclaration | null | undefined;
  /** What the meshes are drawn with; null = look again. */
  drawn: MeshMaterial | null;
};

export const createLiveMaterial = (): LiveMaterial => ({
  params: null,
  removeParams: () => {},
  slots: [],
  shader: undefined,
  declaration: undefined,
  drawn: null,
});

/** The live params of material `id` whose file asks for `values`. */
export function materialParamDecls(
  id: string,
  values: Partial<MeshMaterialValues>,
  declaration: MaterialDeclaration | null | undefined,
): LiveParamDecls {
  const group = `material ${id}`;
  const v = { ...BUILTIN_MESH_MATERIAL, ...values };
  const knob = (name: 'roughness' | 'metallic' | 'emissiveIntensity', max: number): ParamDecl => ({
    id: name,
    label: name,
    group,
    type: 'float',
    default: v[name],
    min: 0,
    max,
    midi: true,
  });
  const rgb = (name: 'color' | 'emissive', description: string, max?: number): ParamDecl => ({
    id: name,
    label: name,
    group,
    type: 'vec3',
    default: v[name],
    min: 0,
    ...(max === undefined ? {} : { max }),
    ui: 'color',
    description,
  });
  const out: LiveParamDecls = {
    decls: [
      rgb('color', 'sRGB r, g, b', 1),
      knob('roughness', 1),
      knob('metallic', 1),
      rgb('emissive', 'linear r, g, b, may be above 1'),
      { ...knob('emissiveIntensity', MAX_EMISSIVE_INTENSITY), description: 'times emissive' },
      {
        ...{ id: 'uvScale', label: 'uvScale', group, type: 'vec2', default: v.uvScale },
        description: 'repeats of the textures along u, v',
      },
    ],
    slots: [],
    problems: [],
  };
  for (const p of declaration?.params ?? [])
    addDeclaredParam(out, p, group, values.user!.get(p.name)!);
  return out;
}

/** `e.now` changed (the file, or what its shader declares): the live params follow. */
export function followMaterialFile(self: Materials, e: MaterialEntry): void {
  const { liveSet: v, now } = e;
  v.drawn = null;
  // nothing is known of a material that never had a file (`default`: the built-in look)
  if (!self.d.params || (!e.live && now !== BUILTIN_MATERIAL)) return;
  const file: MaterialFile['values'] = e.live?.values ?? {};
  const shader = e.live?.shader;
  let { declaration } = now;
  let values = now.values ?? {};
  if (declaration === null && v.declaration && v.shader === shader) {
    declaration = v.declaration; // its slot was given back
    values = resolveMaterialValues(file, declaration);
  }
  const { decls, slots, problems } = materialParamDecls(e.id, values, declaration);
  const known = v.params;
  const schema = defineParams(`${NAMESPACE}.${e.id}`, decls);
  const { set, added, lost } = takeFileParams(self.d.params, v, schema);
  if (!known)
    subscribeParams(set, () => {
      // nobody has read it since the last change: they will
      if (v.drawn === null) return;
      v.drawn = null;
      self.revision++;
    });
  v.slots = slots;
  v.shader = shader;
  v.declaration = declaration;
  e.ignored.push(...problems);
  if (lost.length > 0) self.d.onParamsGone?.(lost);
  if (self.resumed?.has(e.id)) for (const id of added) resumeFileParam(self.saved, set, id);
}

/** What the meshes that name the material are drawn with now. */
export const drawnMaterial = (e: MaterialEntry): MeshMaterial => (e.liveSet.drawn ??= withLive(e));

/** `now` with the live values that are not the file's; `now` itself when there are none. */
function withLive({ now, liveSet: { params, slots } }: MaterialEntry): MeshMaterial {
  if (!params) return now;
  const live = (id: string): ParamValue | null => {
    const v = params.vals[id]!;
    return sameValue(v, params.schema.get(id)!.default) ? null : v;
  };
  let own: Record<string, unknown> | null = null;
  for (const id of BUILTIN_MATERIAL_VALUES) {
    const v = live(id);
    if (v !== null) (own ??= { ...now.values })[id] = v;
  }
  let user: Map<string, MaterialParamValue> | null = null;
  if (now.declaration)
    for (const s of slots) {
      const v = s.fixed === undefined ? live(s.id) : null;
      if (v === null) continue;
      user ??= new Map(now.values!.user);
      if (s.part === undefined) user.set(s.name, v as MaterialParamValue);
      else {
        const all = [...(user.get(s.name) as readonly number[])];
        all[s.part] = v as number;
        user.set(s.name, all);
      }
    }
  if (!own && !user) return now;
  return { ...now, values: { ...now.values, ...own, ...(user ? { user } : {}) } };
}

/** The entry of `e` is given up. */
export function dropMaterialParams(self: Materials, e: MaterialEntry): void {
  const gone = dropFileParams(e.liveSet);
  if (gone.length > 0) self.d.onParamsGone?.(gone);
}

/**
 * M4R: the file of material `from` is that of `to` now: the live values that are not the file's go on
 * as `to`'s, whether its file was read yet or not. The params of `from` go as soon as no mesh is
 * drawn with it (`dropRenamedMaterials`).
 */
export function renameMaterialLive(self: Materials, from: string, to: string): void {
  if (from === to) return;
  const old = self.entries.get(from)?.liveSet.params;
  const set = self.entries.get(to)?.liveSet.params ?? null;
  const values = old ? movedValues(old) : new Map<string, ParamValue>();
  moveFileValues(self.saved, `${NAMESPACE}.${from}`, `${NAMESPACE}.${to}`, values, set);
  // (before the first sync nothing was dropped yet)
  if (self.resumed) self.resumed = new Set([...self.resumed, to]);
  self.renamed.delete(to);
  if (self.entries.has(from)) self.renamed.add(from);
}

/** Restart, another scene: the live values go back to the files'. */
export function restartMaterials(self: Materials): void {
  self.saved.clear();
  for (const e of self.entries.values()) if (e.liveSet.params) resetParams(e.liveSet.params);
}

/** The first sync: the materials in use take the previous page's values, the others lose them. */
export function resumeFirstMaterials(self: Materials, used: ReadonlySet<string>): void {
  if (self.resumed) return;
  self.resumed = new Set(used);
  const gone = [...self.saved.keys()].filter((id) => !used.has(materialOf(id)));
  for (const id of gone) self.saved.delete(id);
  if (gone.length > 0) self.d.onParamsGone?.(gone);
}

const materialOf = (id: string): string => id.split('.')[1] ?? '';
export const isMaterialLiveParam = (id: string): boolean => id.startsWith(`${NAMESPACE}.`);

/**
 * The value the previous page had for the param `id` of a material: set now, or when the file or the
 * shader declares it. False = the material was not in use at the first sync: the value is dropped.
 */
export function resumeMaterialValue(self: Materials, id: string, value: ParamValue): boolean {
  const material = materialOf(id);
  if (self.resumed && !self.resumed.has(material)) return false;
  self.saved.set(id, value);
  const set = self.entries.get(material)?.liveSet.params;
  if (set?.schema.get(id.slice(set.id.length + 1))) resumeFileParam(self.saved, set, id);
  return true;
}

/**
 * A live write of `id`, which no set has (yet): kept for a material whose file is not read or whose
 * shader is not compiled. The editor ends a drag that a reload of this page cut that early. False =
 * there is no such param.
 */
export function keepEarlyMaterialValue(self: Materials, id: string, value: ParamValue): boolean {
  const live = self.entries.get(materialOf(id))?.liveSet;
  if (live?.params && live.declaration !== null) return false; // all it has is known
  return resumeMaterialValue(self, id, value);
}
