/**
 * Which running app the bridge talks to (decision 0021 F): `--instance` wins; else the instance
 * whose worktree / project root contains the cwd (deepest root, then newest); else the only one;
 * else an error that lists them. The bridge never starts an app (focus rule).
 */
import { isAbsolute, parse, relative, resolve } from 'node:path';
import type { ApiInstance } from '../../../apps/desktop/src/main/api/discovery';
import type { ApiAppIdentity } from '../../../apps/desktop/src/main/api/identity';

export type Choice = { ok: true; instance: ApiInstance } | { ok: false; message: string };

export const noInstanceMessage = (app: ApiAppIdentity): string =>
  `No running ${app.displayName} app found (no live discovery file). The bridge never launches the app: start one with \`${app.startCommand}\`${app.startNote ? ` (${app.startNote})` : ''}, then retry.`;

function contains(root: string, path: string): boolean {
  const rel = relative(resolve(root), resolve(path));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/** Depth of the deepest root of `inst` containing `path`, or -1. */
function matchDepth(inst: ApiInstance, path: string): number {
  let best = -1;
  for (const root of [inst.worktreeRoot, inst.projectRoot]) {
    if (root && contains(root, path)) best = Math.max(best, resolve(root).length);
  }
  return best;
}

function bestMatch(instances: readonly ApiInstance[], path: string): ApiInstance | null {
  let best: ApiInstance | null = null;
  let bestDepth = -1;
  for (const inst of instances) {
    const d = matchDepth(inst, path);
    if (d < 0) continue;
    if (d > bestDepth || (d === bestDepth && best !== null && inst.startedAt > best.startedAt)) {
      best = inst;
      bestDepth = d;
    }
  }
  return best;
}

export function describeInstances(instances: readonly ApiInstance[]): string {
  return instances
    .map(
      (i) =>
        `  pid ${i.pid}  ${i.mode}  worktree ${i.worktreeRoot ?? '-'}  project ${i.projectRoot}`,
    )
    .join('\n');
}

/** A client without a working folder (Claude Desktop) starts the bridge at the filesystem root. */
const isFsRoot = (path: string): boolean => parse(resolve(path)).root === resolve(path);

export function chooseInstance(
  app: ApiAppIdentity,
  instances: readonly ApiInstance[],
  opts: { cwd: string; instance?: string | undefined },
): Choice {
  if (instances.length === 0) return { ok: false, message: noInstanceMessage(app) };
  if (opts.instance !== undefined) {
    if (/^\d+$/.test(opts.instance)) {
      const pid = Number(opts.instance);
      const hit = instances.find((i) => i.pid === pid);
      if (hit) return { ok: true, instance: hit };
      return {
        ok: false,
        message: `No running app with pid ${pid}. Running:\n${describeInstances(instances)}`,
      };
    }
    const hit = bestMatch(instances, opts.instance);
    if (hit) return { ok: true, instance: hit };
    return {
      ok: false,
      message: `No running app contains ${opts.instance}. Running:\n${describeInstances(instances)}`,
    };
  }
  // the root says nothing about which app is meant: never pick one by it
  const here = isFsRoot(opts.cwd) ? null : bestMatch(instances, opts.cwd);
  if (here) return { ok: true, instance: here };
  if (instances.length === 1) return { ok: true, instance: instances[0]! };
  return {
    ok: false,
    message: `Several apps are running and none contains ${opts.cwd}; choose one with --instance <pid|path>:\n${describeInstances(instances)}`,
  };
}
