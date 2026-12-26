/**
 * M4S (plan f4-m4-materials.md S2, V6): an SDF object made before materials stores a colour, most
 * often the default one, and a stored colour wins over the material's. So the first material an SDF
 * object gets takes a colour that is still the default off, in the same edit; a colour somebody
 * chose stays. The editor and the API send their ops through here. Pure.
 */
import { DEFAULT_SDF_COLOR } from './mesh-material';
import type { SceneOp } from './ops';
import type { Scene } from './types';

type SetOp = Extract<SceneOp, { op: 'set' }>;

/** Whether `op` writes the colour at `<component>.data.color`, or something around it. */
const writesColor = (op: SceneOp, id: string, component: readonly (string | number)[]): boolean =>
  op.op === 'set' &&
  op.id === id &&
  op.path[0] === 'components' &&
  (op.path.length < 2 || component.includes(op.path[1]!)) &&
  (op.path.length < 4 || op.path[3] === 'color');

/** The op that takes the default colour off the SDF object `op` gives its first material (null: none). */
function dropColorOp(scene: Scene, ops: readonly SceneOp[], op: SetOp): SetOp | null {
  const [list, key, data, field] = op.path;
  const names = op.path.length === 4 && list === 'components' && data === 'data';
  if (!names || field !== 'material' || op.value == null) return null;
  const components = scene.entities.find((e) => e.id === op.id)?.components ?? [];
  const at = typeof key === 'number' ? key : components.findIndex((c) => c.id === key);
  const c = components[at];
  if (c?.type !== 'sdf' || c.data['material'] !== undefined) return null;
  const color = c.data['color'];
  if (!Array.isArray(color) || !DEFAULT_SDF_COLOR.every((v, i) => color[i] === v)) return null;
  if (ops.some((o) => writesColor(o, op.id, [c.id, at]))) return null;
  return { op: 'set', id: op.id, path: ['components', c.id, 'data', 'color'] };
}

/** `ops` on `scene`, with those that make a first material show (the same array when there are none). */
export function withMaterialColors(scene: Scene, ops: readonly SceneOp[]): readonly SceneOp[] {
  let out: SceneOp[] | null = null;
  const done = new Set<string>();
  ops.forEach((op, i) => {
    const drop = op.op === 'set' && !done.has(op.id) ? dropColorOp(scene, ops, op) : null;
    if (drop) {
      out ??= ops.slice(0, i);
      done.add(drop.id);
      out.push(op, drop);
    } else out?.push(op);
  });
  return out ?? ops;
}
