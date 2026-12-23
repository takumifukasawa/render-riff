/**
 * The bridge's session: finds the instance (instance.ts), connects (client.ts), caches the
 * connection and reconnects once when the app went away. Shared by the MCP server and `--call`.
 * Never launches the app.
 */
import { discoveryDir, listApiInstances } from '../../../apps/desktop/src/main/api/discovery';
import {
  callRpc,
  closeRpc,
  connectInstance,
  createRpcError,
  isRpcError,
  type HelloResult,
  type RpcClient,
} from './client';
import { chooseInstance } from './instance';

export type Bridge = {
  readonly cwd: string;
  readonly instance: string | undefined;
  readonly dir: string;
  client: RpcClient | null;
  /** The connect in flight: concurrent first calls share it (one socket, one hello). */
  connecting: Promise<RpcClient> | null;
};

export function createBridge(opts: {
  cwd?: string;
  instance?: string | undefined;
  env?: Readonly<Record<string, string | undefined>>;
}): Bridge {
  return {
    cwd: opts.cwd ?? process.cwd(),
    instance: opts.instance,
    dir: discoveryDir(opts.env ?? process.env),
    client: null,
    connecting: null,
  };
}

/** The live instances (stale files are ignored, not pruned: the app owns them). */
export const liveInstances = (b: Bridge) => listApiInstances(b.dir);

/**
 * Choose an instance and connect. An instance whose socket does not answer (a crashed app whose
 * pid was reused, a file left behind) is skipped and the next matching one is tried.
 */
async function connectChosen(b: Bridge): Promise<RpcClient> {
  const failed: string[] = [];
  let rest = liveInstances(b);
  for (;;) {
    const choice = chooseInstance(rest, { cwd: b.cwd, instance: b.instance });
    if (!choice.ok) {
      throw createRpcError(
        'noInstance',
        failed.length > 0
          ? `Cannot reach any matching app:\n${failed.join('\n')}\nStart one with \`npm run dev:bg\` (stale discovery files are cleaned by the app).`
          : choice.message,
      );
    }
    try {
      return await connectInstance(choice.instance);
    } catch (e) {
      if (isRpcError(e)) throw e;
      failed.push(
        `  pid ${choice.instance.pid}: socket does not answer (${(e as Error).message}); skipped`,
      );
      rest = rest.filter((i) => i.pid !== choice.instance.pid);
    }
  }
}

function ensure(b: Bridge): Promise<RpcClient> {
  if (b.client && !b.client.closed) return Promise.resolve(b.client);
  if (b.connecting) return b.connecting;
  const p = connectChosen(b).then(
    (c) => {
      b.client = c;
      b.connecting = null;
      return c;
    },
    (e) => {
      b.connecting = null;
      throw e;
    },
  );
  b.connecting = p;
  return p;
}

/** `rr.hello` of the chosen app (connects when needed). */
export async function bridgeHello(b: Bridge): Promise<HelloResult> {
  const c = await ensure(b);
  return c.hello!;
}

const RECOVER =
  'The app went away during the call (restarted?). Check it is running (`npm run dev:bg`) and retry the call.';

const READ_ONLY_NAMES: ReadonlySet<string> = new Set([
  'rr.hello',
  'rr.status',
  'console.read',
  'diagnostics.get',
  'scripts.status',
  'timeline.state',
  'capture',
  // G1c: a dry run and the module catalogue (vfx.get / list match the pattern below)
  'vfx.check',
  'vfx.blocks',
  // VX3b: reads particle values (the probe it opens closes by itself)
  'vfx.sample',
]);

/** Methods that only read: running one twice is harmless, so it may be resent after a drop. */
export const isReadOnlyMethod = (method: string): boolean =>
  READ_ONLY_NAMES.has(method) || /\.(get|list)$/.test(method);

const maybeRan = (method: string) =>
  createRpcError(
    'connectionLost',
    `The connection to the app dropped while \`${method}\` was in flight: it may or may not have run. ` +
      'Re-read the state (e.g. `scene.get`) before retrying. The next call reconnects.',
  );

/**
 * A call. When the connection died it reconnects within the call and resends only if the request
 * was never written (`notSent`) or the method is read-only; otherwise a call that may have run
 * (scene.apply, commands.run, ...) fails instead of running twice.
 */
export async function bridgeCall(b: Bridge, method: string, params?: unknown): Promise<unknown> {
  let c = await ensure(b);
  try {
    return await callRpc(c, method, params);
  } catch (e) {
    if (!c.closed) throw e; // an app error: not a connection problem
    b.client = null;
    const notSent = isRpcError(e) && e.code === 'notSent';
    if (!notSent && !isReadOnlyMethod(method)) throw maybeRan(method);
    try {
      c = await ensure(b);
      return await callRpc(c, method, params);
    } catch (e2) {
      if (c.closed) b.client = null;
      if (isRpcError(e2) && (e2.code === 'noInstance' || c.closed)) {
        throw createRpcError(e2.code, `${e2.message}\n${RECOVER}`, e2.data);
      }
      throw e2;
    }
  }
}

export function closeBridge(b: Bridge): void {
  if (b.client) closeRpc(b.client);
  b.client = null;
  b.connecting = null;
}
