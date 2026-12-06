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
  };
}

/** The live instances (stale files are ignored, not pruned: the app owns them). */
export const liveInstances = (b: Bridge) => listApiInstances(b.dir);

async function ensure(b: Bridge): Promise<RpcClient> {
  if (b.client && !b.client.closed) return b.client;
  const choice = chooseInstance(liveInstances(b), { cwd: b.cwd, instance: b.instance });
  if (!choice.ok) throw createRpcError('noInstance', choice.message);
  try {
    b.client = await connectInstance(choice.instance);
  } catch (e) {
    if (isRpcError(e)) throw e;
    throw createRpcError(
      'noInstance',
      `Cannot reach the app (pid ${choice.instance.pid}) at its socket: ${(e as Error).message}`,
    );
  }
  return b.client;
}

/** `rr.hello` of the chosen app (connects when needed). */
export async function bridgeHello(b: Bridge): Promise<HelloResult> {
  const c = await ensure(b);
  return c.hello!;
}

export async function bridgeCall(b: Bridge, method: string, params?: unknown): Promise<unknown> {
  const c = await ensure(b);
  try {
    return await callRpc(c, method, params);
  } catch (e) {
    // a connection that died under us: drop it so the next call reconnects
    if (c.closed) b.client = null;
    throw e;
  }
}

export function closeBridge(b: Bridge): void {
  if (b.client) closeRpc(b.client);
  b.client = null;
}
