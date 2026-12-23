/**
 * VX1: who writes the `local.<name>` a module reads. Pure; shared by the expression compile
 * (custom-module.ts `loadCustomModules`, which needs the local's type) and the validation
 * (schema.ts), so both pick the same writer.
 */
import type { OutputPort } from './blocks';

/** One stack entry as a possible writer. */
export type StackWriter = {
  id: string;
  enabled: boolean;
  /** Null: not known, the entry does not resolve (a module file that does not compile, ...). */
  outputs: readonly OutputPort[] | null;
  /** With `outputs` null: the locals its header says it writes; null / absent = not known either. */
  declared?: readonly string[] | null;
};

export type LocalLookup =
  | { kind: 'found'; module: string; output: OutputPort }
  /** The writer may be an entry that does not resolve (it has its own error). */
  | { kind: 'unknown' }
  /** `disabled`: ids of the earlier disabled entries that would write it. */
  | { kind: 'missing'; disabled: string[] };

/**
 * The writer of `local.<name>` for the module after `earlier` (the entries before it in its stage,
 * in stack order): the last enabled one that writes it.
 */
export function lastLocalWriter(earlier: readonly StackWriter[], name: string): LocalLookup {
  const disabled: string[] = [];
  for (let i = earlier.length - 1; i >= 0; i--) {
    const w = earlier[i]!;
    const output = w.outputs?.find((o) => o.name === name);
    if (!w.enabled) {
      if (output || w.declared?.includes(name)) disabled.unshift(w.id);
    } else if (output) return { kind: 'found', module: w.id, output };
    else if (w.outputs === null && (w.declared?.includes(name) ?? true)) return { kind: 'unknown' };
  }
  return { kind: 'missing', disabled };
}

/** Why `local.<name>` cannot be read in `stage` (after `reads local.<name>, but `). */
export function missingLocalReason(stage: string, disabled: readonly string[]): string {
  if (disabled.length === 0) return `no earlier ${stage} module writes it`;
  const ids = disabled.map((id) => `${stage}.${id}`).join(', ');
  return `no earlier enabled ${stage} module writes it (${ids} ${disabled.length > 1 ? 'are' : 'is'} disabled)`;
}

/** The WGSL of a found local inside the kernel (`n_<writer id>.<field>`, codegen.ts). */
export const localWgsl = (module: string, output: OutputPort): string =>
  `n_${module}.${output.field ?? output.name}`;
