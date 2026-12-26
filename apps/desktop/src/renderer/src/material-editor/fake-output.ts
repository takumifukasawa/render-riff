/** Test only: the output window as the material screen sees it: one file, its history, live params. */
import type { MaterialGetResult } from '../../../shared/api/methods-material';
import type { ShaderApiParam } from '../../../shared/api/doc-schemas';
import type { DocCallReply, DocCallRequest, EngineCommand } from '../host/protocol';
import type { EngineClient } from '../host/transport';
import type { MaterialTick } from './live';

type File = {
  version: 1;
  id: string;
  shader?: string;
  values?: Record<string, unknown>;
  textures?: Record<string, string>;
};
type Op = { op: 'set' | 'remove'; path: string[]; value?: unknown };

const BUILTIN = {
  ...{ color: [0.8, 0.8, 0.8], roughness: 0.5, metallic: 0 },
  ...{ emissive: [0, 0, 0], emissiveIntensity: 1, uvScale: [1, 1] },
};

export function createFakeOutput(files: Record<string, File>, params: ShaderApiParam[] = []) {
  const past = new Map<string, File[]>();
  const future = new Map<string, File[]>();
  const changed = new Set<(e: { api: string; name: string }) => void>();
  const defaults = { ...BUILTIN, ...Object.fromEntries(params.map((p) => [p.name, p.default])) };
  const out = {
    files,
    bad: null as string | null,
    /** Problems of a file that is valid. */
    problems: [] as string[],
    textures: undefined as MaterialGetResult['textures'],
    refuse: null as string | null,
    labels: [] as string[],
    steps: [] as string[],
    sent: [] as { id: string; value: unknown }[],
    live: {} as Record<string, unknown>,
    held: [] as string[],
    /** What the editor said it drags (`param.drag`). */
    dragged: new Set<string>(),
    valuesOf: (name: string) => ({ ...defaults, ...files[name]?.values }),
    tick: (): MaterialTick => ({ post: { ...out.live } as MaterialTick['post'], held: out.held }),
    /** The file changed: its values become the live ones, but for those being dragged. */
    put(name: string, file: File) {
      files[name] = file;
      const set = (id: string, v: unknown) => {
        if (!out.dragged.has(id)) out.live[id] = v;
      };
      for (const [k, v] of Object.entries(out.valuesOf(name)))
        if (Array.isArray(v) && v.length === 4)
          for (const [i, a] of ['x', 'y', 'z', 'w'].entries())
            set(`material.${name}.${k}_${a}`, v[i]);
        else set(`material.${name}.${k}`, v);
      for (const cb of [...changed]) cb({ api: 'material', name });
    },
    remove(name: string) {
      delete files[name];
      for (const cb of [...changed]) cb({ api: 'material', name });
    },
  };
  for (const name of Object.keys(files)) out.put(name, files[name]!);

  const get = (name: string): MaterialGetResult => ({
    name,
    status: out.bad === null ? 'ok' : 'bad',
    state: 'ready',
    meshCount: 2,
    sdfCount: 0,
    ...(out.bad === null ? { material: files[name], values: out.valuesOf(name) } : {}),
    problems: out.bad === null ? out.problems : [out.bad],
    ...(out.textures ? { textures: out.textures } : {}),
    params,
    meshes: [],
    sdfs: [],
    revision: 1,
    canUndo: (past.get(name)?.length ?? 0) > 0,
    canRedo: (future.get(name)?.length ?? 0) > 0,
  });
  const apply = (name: string, ops: Op[]) => {
    const file = structuredClone(files[name]!);
    for (const { op, path, value } of ops) {
      const [head, key] = path as ['values', string | undefined];
      if (key === undefined && op === 'remove') delete file[head];
      else if (key === undefined) file[head] = value as Record<string, unknown>;
      else if (op === 'set') file[head]![key] = value;
      else delete file[head]![key];
    }
    past.set(name, [...(past.get(name) ?? []), files[name]!]);
    future.set(name, []);
    out.put(name, file);
  };
  const step = (name: string, from: Map<string, File[]>, to: Map<string, File[]>) => {
    const file = from.get(name)?.pop();
    if (!file) return;
    to.set(name, [...(to.get(name) ?? []), files[name]!]);
    out.put(name, file);
  };
  const call = ({ method, params: p }: DocCallRequest): DocCallReply<unknown> => {
    const { name, ops, label } = p as { name: string; ops?: Op[]; label?: string };
    const no = (message: string) => ({ ok: false, error: { code: 'x', message } }) as never;
    if (!files[name]) return no(`no material "${name}"`);
    if (method === 'get') return { ok: true, result: get(name) };
    if (out.refuse) return no(out.refuse);
    if (method === 'apply') {
      apply(name, ops!);
      out.labels.push(label!);
    } else {
      out.steps.push(method);
      if (method === 'undo') step(name, past, future);
      else step(name, future, past);
    }
    return { ok: true, result: { status: 'ok', stage: null, errors: [], warnings: [] } };
  };
  const client = {
    request: async (_: string, req: DocCallRequest) => structuredClone(call(req)),
    send: (c: EngineCommand) => {
      if (c.type === 'param.drag')
        for (const id of c.ids)
          if (c.on) out.dragged.add(id);
          else out.dragged.delete(id);
      if (c.type !== 'param.set') return true;
      out.sent.push({ id: c.id, value: c.value });
      out.live[c.id] = c.value;
      return true;
    },
    on: (type: string, cb: (e: never) => void) => {
      if (type === 'doc.changed') changed.add(cb as never);
      return () => void changed.delete(cb as never);
    },
  } as unknown as EngineClient;
  return { ...out, client, out };
}
