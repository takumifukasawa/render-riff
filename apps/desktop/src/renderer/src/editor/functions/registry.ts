/**
 * Registry of the editable GLSL functions (T309): the stage-1 particle `acceleration` (the
 * free-particles lane), each VFX lane's `update`, and whatever later work adds (stage-3 3D grid
 * `fieldUpdate`, T308). The editor's function switcher lists `list()`; a new function appears
 * there as soon as it is registered, nothing else to touch.
 *
 * A function owns: a file (`sketches/<sketch>/<file>`), its default text, and `apply` (compile +
 * swap into whatever it drives, with its own RevisionGate / diagnostics inside the apply
 * controller it wraps). Per-function editor state (unsaved text, diagnostics) lives in
 * `FunctionSessions`. Pure TypeScript (no React, no GPU): vitest `registry.test.ts`.
 */
import { functionPath, type EditableFunction } from '../../functions/function-table';

export {
  functionPath,
  type EditableFunction,
  type FunctionApplyResult,
} from '../../functions/function-table';

export type FunctionRegistry = {
  readonly fns: EditableFunction[];
  readonly listeners: Set<() => void>;
};

export function createFunctionRegistry(): FunctionRegistry {
  const self: FunctionRegistry = {
    fns: [],
    listeners: new Set<() => void>(),
  };
  return self;
}

/** Registration order = switcher order. Returns an unregister function. */
export function registerFunctionRegistry(self: FunctionRegistry, fn: EditableFunction): () => void {
  if (self.fns.some((f) => f.id === fn.id)) throw new Error(`duplicate editable function ${fn.id}`);
  const clash = self.fns.find((f) => f.sketch === fn.sketch && f.file === fn.file);
  if (clash) throw new Error(`${fn.id} and ${clash.id} share ${functionPath(fn)}`);
  self.fns.push(fn);
  emitFunctionRegistry(self);
  return () => {
    const i = self.fns.indexOf(fn);
    if (i < 0) return;
    self.fns.splice(i, 1);
    emitFunctionRegistry(self);
  };
}

/**
 * PB06: the function `id` now reads / writes `<sketch>/<file>` (its file was renamed in the Project
 * panel). Keeps its place and id; the switcher and the Code tab follow. False when `id` is not
 * registered; throws when another function already has that path.
 */
export function retargetFunctionRegistry(
  self: FunctionRegistry,
  id: string,
  sketch: string,
  file: string,
): boolean {
  const i = self.fns.findIndex((f) => f.id === id);
  if (i < 0) return false;
  const next: EditableFunction = { ...self.fns[i]!, sketch, file };
  const clash = self.fns.find((f) => f.id !== id && f.sketch === sketch && f.file === file);
  if (clash) throw new Error(`${id} and ${clash.id} share ${functionPath(next)}`);
  self.fns[i] = next;
  emitFunctionRegistry(self);
  return true;
}

/** PB06: replace the function `id` by `fn` (another id), in the same place of the switcher. */
export function replaceFunctionRegistry(
  self: FunctionRegistry,
  id: string,
  fn: EditableFunction,
): boolean {
  const i = self.fns.findIndex((f) => f.id === id);
  if (i < 0) return false;
  if (
    self.fns.some(
      (f, j) => j !== i && (f.id === fn.id || (f.sketch === fn.sketch && f.file === fn.file)),
    )
  )
    throw new Error(`${fn.id} is already registered`);
  self.fns[i] = fn;
  emitFunctionRegistry(self);
  return true;
}

/** PB06: drop the function `id` (an SDF map file that was renamed away). */
export function unregisterFunctionRegistry(self: FunctionRegistry, id: string): boolean {
  const i = self.fns.findIndex((f) => f.id === id);
  if (i < 0) return false;
  self.fns.splice(i, 1);
  emitFunctionRegistry(self);
  return true;
}

export function listFunctionRegistry(self: FunctionRegistry): readonly EditableFunction[] {
  return [...self.fns];
}

export function findFunctionRegistry(
  self: FunctionRegistry,
  id: string,
): EditableFunction | undefined {
  return self.fns.find((f) => f.id === id);
}

/** The function after (`step` 1) or before (`step` -1) `id`, wrapping; `id` unknown = first. */
export function cycleFunctionRegistry(
  self: FunctionRegistry,
  id: string,
  step: 1 | -1 = 1,
): EditableFunction | undefined {
  const n = self.fns.length;
  if (n === 0) return undefined;
  const i = self.fns.findIndex((f) => f.id === id);
  return self.fns[i < 0 ? 0 : (i + step + n) % n];
}

export function subscribeFunctionRegistry(self: FunctionRegistry, cb: () => void): () => void {
  self.listeners.add(cb);
  return () => void self.listeners.delete(cb);
}

function emitFunctionRegistry(self: FunctionRegistry): void {
  for (const l of [...self.listeners]) l();
}
