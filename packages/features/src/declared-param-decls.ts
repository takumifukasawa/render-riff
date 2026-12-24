/**
 * M3a: the live params a project file makes from what its shader declares: a post pass
 * (`post.<id>.<param>`, post-file.ts) and a material (`material.<id>.<param>`,
 * host/material-live.ts of the app). Their `default` is the value the file asks for, so "back to
 * the default" is "back to the file". A `vec4` has no live type and becomes 4 floats `<name>_x` ..
 * `_w`, as a VFX module's does. Pure.
 */
import { declErrors, type ParamDecl, type ParamValue } from '@render-riff/params';
import type { MaterialParam, MaterialParamValue } from '@render-riff/scene';

/**
 * A live param and the float (floats, for a vector) of the shader's user floats it feeds. `fixed`:
 * the param cannot be live (see `problems`), the shader gets this value.
 */
export type DeclaredParamSlot = {
  readonly id: string;
  /** The declared param, and which number of a `vec4` this is. */
  readonly name: string;
  readonly part?: number;
  readonly offset: number;
  readonly fixed?: ParamValue;
};

export type LiveParamDecls = {
  readonly decls: ParamDecl[];
  readonly slots: DeclaredParamSlot[];
  readonly problems: string[];
};

const VEC4_PARTS = ['x', 'y', 'z', 'w'];

/** Add the declared param `p`, whose value in the file is `value`, to `out`. */
export function addDeclaredParam(
  out: LiveParamDecls,
  p: MaterialParam,
  group: string,
  value: MaterialParamValue,
): void {
  if (p.type !== 'vec4') {
    addDecl(out, { name: p.name, offset: p.offset }, declOf(p, p.name, group, value));
    return;
  }
  VEC4_PARTS.forEach((letter, part) => {
    const id = `${p.name}_${letter}`;
    const one = (value as readonly number[])[part]!;
    const decl = declOf({ ...p, type: 'float' }, id, group, one, false);
    addDecl(out, { name: p.name, part, offset: p.offset + part }, decl);
  });
}

function addDecl(
  { decls, slots, problems }: LiveParamDecls,
  at: Pick<DeclaredParamSlot, 'name' | 'part' | 'offset'>,
  decl: ParamDecl,
): void {
  const { id } = decl;
  const why = decls.some((d) => d.id === id)
    ? clashOf(at, id, slots)
    : declErrors(decl)[0]?.replace(/^param "[^"]*": /, '');
  if (why === undefined) {
    decls.push(decl);
    slots.push({ id, ...at });
    return;
  }
  problems.push(`param ${id}: ${why} (it keeps the file's value)`);
  slots.push({ id, ...at, fixed: decl.default });
}

/**
 * `foo_x` and a vec4 `foo` ask for one live id: the first declared has it. No other id is made up
 * for the second one: timelines and MIDI slots save ids, and that one would lead to another param,
 * or to none, once either is renamed or taken out of the shader.
 */
function clashOf(
  at: Pick<DeclaredParamSlot, 'name' | 'part'>,
  id: string,
  slots: readonly DeclaredParamSlot[],
): string {
  const say = (s: Pick<DeclaredParamSlot, 'name' | 'part'>) =>
    s.part === undefined ? `param ${s.name}` : `${VEC4_PARTS[s.part]} of the vec4 ${s.name}`;
  const owner = slots.find((s) => s.id === id && s.fixed === undefined);
  const has = owner ? say(owner) : 'another param';
  return `${say(at)} is not live, ${has} has this live id: rename ${at.name}${owner ? ` or ${owner.name}` : ''}`;
}

/** MIDI: a float / int with both ends of its range (a channel of a vector is not offered). */
function declOf(
  p: MaterialParam,
  id: string,
  group: string,
  value: MaterialParamValue,
  bindable = true,
): ParamDecl {
  const base = {
    id,
    label: id,
    group,
    description: p.doc,
    ...(p.unit !== null ? { unit: p.unit } : {}),
  };
  const whole = p.type === 'int'; // an int param counts from its min: it must be a whole number
  const range = {
    ...(p.min !== null ? { min: whole ? Math.ceil(p.min) : p.min } : {}),
    ...(p.max !== null ? { max: whole ? Math.floor(p.max) : p.max } : {}),
  };
  const midi = bindable && p.min !== null && p.max !== null ? { midi: true } : {};
  switch (p.type) {
    case 'bool':
      return { ...base, type: 'bool', default: value as boolean };
    case 'vec2':
      return { ...base, ...range, type: 'vec2', default: value as [number, number] };
    case 'vec3':
      return {
        ...base,
        ...range,
        ...(p.ui !== undefined ? { ui: p.ui } : {}),
        type: 'vec3',
        default: value as [number, number, number],
      };
    case 'int':
      return { ...base, ...range, ...midi, type: 'int', default: value as number };
    default:
      return { ...base, ...range, ...midi, type: 'float', default: value as number };
  }
}
