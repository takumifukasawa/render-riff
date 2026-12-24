/**
 * Opening the endpoint of a running app (decision 0021 A / F / G; S1b): clean up after crashed
 * instances, listen, then write the discovery file; and the way back. Separate from the router,
 * which works without it. Plain Node: the app calls `closeOpenedEndpoint` when it quits and
 * `closeOpenedEndpointSync` when the process exits.
 */
import { tmpdir } from 'node:os';
import { dirname } from 'node:path';
import type { ApiCallLog } from './call-log';
import {
  apiSocketPath,
  createApiToken,
  discoveryDir,
  DISCOVERY_VERSION,
  pruneDeadSockets,
  pruneStaleApiInstances,
  removeApiInstance,
  writeApiInstance,
  type ApiInstance,
} from './discovery';
import {
  removeSocketFileSync,
  startApiEndpoint,
  stopApiEndpoint,
  type ApiEndpoint,
} from './endpoint';
import type { ApiAppIdentity } from './identity';

/** What the app tells about itself in its discovery file. */
export type ApiInstanceInfo = Pick<
  ApiInstance,
  'projectRoot' | 'worktreeRoot' | 'appVersion' | 'apiVersion' | 'mode'
>;

export type OpenApiEndpointOptions = {
  identity: ApiAppIdentity;
  hello: () => unknown;
  dispatch: (method: string, params: unknown) => Promise<unknown>;
  audit?: ApiCallLog;
  /** Read once the endpoint listens. */
  describe: () => ApiInstanceInfo;
  log: (line: string) => void;
  /** Default: the app's per-user discovery directory. */
  dir?: string;
};

export type OpenedEndpoint = {
  readonly socket: string;
  /** The discovery file once it is written; null when the endpoint failed (logged) or closed. */
  opened: Promise<string | null>;
  endpoint: ApiEndpoint | null;
  file: string | null;
  closing: boolean;
};

export function openApiEndpoint(o: OpenApiEndpointOptions): OpenedEndpoint {
  const { identity, log } = o;
  const self = process.pid;
  const token = createApiToken();
  const socket = apiSocketPath(identity, self);
  const dir = o.dir ?? discoveryDir(identity);

  const state: OpenedEndpoint = {
    socket,
    opened: Promise.resolve(null),
    endpoint: null,
    file: null,
    closing: false,
  };

  // housekeeping first (0021 F): files / sockets of crashed instances; best effort, never fatal.
  // Then listen: a path that cannot be prepared rejects here (endpoint off, the app goes on).
  const open = async (): Promise<string | null> => {
    try {
      const gone = await pruneStaleApiInstances(identity, dir, { self });
      const socks = pruneDeadSockets(identity, [dirname(socket), tmpdir(), '/tmp'], { self });
      if (gone.length + socks.length > 0)
        log(`[api] removed ${gone.length} stale instance(s), ${socks.length} stale socket(s)`);
    } catch (e) {
      log(`[api] stale instance cleanup failed: ${String(e)}`);
    }
    try {
      const ep = await startApiEndpoint({
        path: socket,
        token,
        helloMethod: identity.helloMethod,
        hello: o.hello,
        dispatch: o.dispatch,
        log,
        ...(o.audit ? { audit: o.audit } : {}),
      });
      if (state.closing) {
        void stopApiEndpoint(ep);
        return null;
      }
      state.endpoint = ep;
      state.file = writeApiInstance(dir, {
        kind: identity.discoveryKind,
        version: DISCOVERY_VERSION,
        pid: self,
        socket,
        token,
        ...o.describe(),
        startedAt: Date.now(),
      });
      // never the token: only where the instance is described
      log(`[api] listening (discovery ${state.file})`);
      return state.file;
    } catch (e) {
      log(`[api] endpoint failed to start: ${String(e)}`);
      return null;
    }
  };
  state.opened = open();
  return state;
}

/** The app quits: take the discovery file away, stop listening. */
export function closeOpenedEndpoint(s: OpenedEndpoint): Promise<void> {
  s.closing = true;
  if (s.file) removeApiInstance(s.file);
  s.file = null;
  const ep = s.endpoint;
  s.endpoint = null;
  return ep ? stopApiEndpoint(ep) : Promise.resolve();
}

/** Synchronous last-resort cleanup (process `exit`). */
export function closeOpenedEndpointSync(s: OpenedEndpoint): void {
  if (s.file) removeApiInstance(s.file);
  s.file = null;
  removeSocketFileSync(s.socket);
}
