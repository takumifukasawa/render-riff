/**
 * Transport for the UI <-> engine protocol (protocol.ts). An `EndpointPort` only posts envelopes
 * and receives them; since T411 the editor window and the output window talk over a real
 * `MessagePort` (one `MessageChannelMain` per connection, created by main), and the output page's
 * own UI (stage-3 canvas shell, capture debug view) over in-process ports to the same endpoint.
 *
 * - `createInProcessPorts()`: two linked ports in one page. Delivery is asynchronous (microtask)
 *   and FIFO per direction, like a MessagePort; payloads are structured-cloned by default.
 * - `messagePortEndpoint(port)`: a DOM `MessagePort` as an `EndpointPort`.
 * - `createEngineClient(port?)` (UI side): `send(command)`, `request(type, req)` -> Promise of the
 *   reply, `on(eventType, handler)`. Without a port, messages queue until `setPort`; a new port
 *   (the other window reloaded) replaces the old one and rejects the requests still pending on it.
 * - `createEngineEndpoint()` (engine side): `connect(port)` (any number of ports: events go to
 *   all, a reply only to the port that asked; `onConnect` runs for each new one, so the service
 *   can send a snapshot), `onCommand(type, handler)`, `handle(type, handler)` (sync or async
 *   reply; a throw rejects the request), `emit(event)`.
 *
 * Plain data + functions (no classes): the objects returned are closures over their state.
 */
import type {
  CommandOf,
  EngineCommand,
  EngineEvent,
  EngineEventType,
  EngineRequests,
  EngineRequestType,
  Envelope,
  EventOf,
} from './protocol';

export interface EndpointPort {
  /** `transfer`: buffers whose ownership moves with the message (D401 frame capture). */
  post(env: Envelope, transfer?: Transferable[]): void;
  /** Returns unsubscribe. */
  onMessage(cb: (env: Envelope) => void): () => void;
  close(): void;
}

export interface InProcessOptions {
  /** structuredClone every envelope (default true). */
  clone?: boolean;
}

/** Two linked in-process ports: [ui, engine]. */
export function createInProcessPorts(o: InProcessOptions = {}): [EndpointPort, EndpointPort] {
  const clone = o.clone ?? true;
  const make = () => {
    const listeners = new Set<(env: Envelope) => void>();
    const queue: Envelope[] = [];
    let scheduled = false;
    let closed = false;
    const flush = () => {
      scheduled = false;
      while (queue.length > 0) {
        const env = queue.shift()!;
        for (const l of [...listeners]) {
          try {
            l(env);
          } catch (e) {
            console.error('[transport] message handler failed', e);
          }
        }
      }
    };
    return {
      listeners,
      deliver(env: Envelope, transfer?: Transferable[]) {
        if (closed) return;
        queue.push(clone ? structuredClone(env, transfer ? { transfer } : undefined) : env);
        if (!scheduled) {
          scheduled = true;
          queueMicrotask(flush);
        }
      },
      close() {
        closed = true;
        queue.length = 0;
        listeners.clear();
      },
    };
  };
  const a = make();
  const b = make();
  const port = (self: ReturnType<typeof make>, peer: ReturnType<typeof make>): EndpointPort => ({
    post: (env, transfer) => peer.deliver(env, transfer),
    onMessage: (cb) => {
      self.listeners.add(cb);
      return () => void self.listeners.delete(cb);
    },
    close: () => {
      self.close();
      peer.close();
    },
  });
  return [port(a, b), port(b, a)];
}

/**
 * CS06: test-build tap on the messages a `messagePortEndpoint` receives (the frame trace records
 * when each arrived and how long its handlers ran). Null outside a trace: one check per message.
 */
let messageTap: ((env: Envelope, start: number, ms: number) => void) | null = null;
export function setMessagePortTap(
  tap: ((env: Envelope, start: number, ms: number) => void) | null,
): void {
  messageTap = tap;
}

/** A DOM `MessagePort` (a `MessageChannelMain` end handed over by the preload) as an EndpointPort. */
export function messagePortEndpoint(port: MessagePort): EndpointPort {
  const listeners = new Set<(env: Envelope) => void>();
  const onMessage = (e: MessageEvent) => {
    const tap = messageTap;
    const start = tap ? performance.now() : 0;
    for (const l of [...listeners]) {
      try {
        l(e.data as Envelope);
      } catch (err) {
        console.error('[transport] message handler failed', err);
      }
    }
    if (tap) tap(e.data as Envelope, start, performance.now() - start);
  };
  port.addEventListener('message', onMessage);
  port.start();
  return {
    post: (env, transfer) => port.postMessage(env, transfer ?? []),
    onMessage: (cb) => {
      listeners.add(cb);
      return () => void listeners.delete(cb);
    },
    close: () => {
      port.removeEventListener('message', onMessage);
      listeners.clear();
      port.close();
    },
  };
}

type Pending = {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer?: ReturnType<typeof setTimeout>;
};

/** UI side of the protocol. */
export interface EngineClient {
  /** False = the command was refused (the link is down), not queued and not sent. */
  send(cmd: EngineCommand): boolean;
  request<T extends EngineRequestType>(
    type: T,
    req: EngineRequests[T]['req'],
  ): Promise<EngineRequests[T]['res']>;
  /** Subscribe to one event type; returns unsubscribe (usable as a React effect cleanup). */
  on<T extends EngineEventType>(type: T, handler: (e: EventOf<T>) => void): () => void;
  /**
   * Use `port` from now on (null = none: messages queue). The previous port is closed and the
   * requests pending on it reject ("engine connection reset"): their replies would never come.
   */
  setPort(port: EndpointPort | null): void;
  /**
   * The other window went away (output window closed / reloading): drop the port, reject the
   * pending requests with `why`, and refuse commands and requests until `setPort` gives a new port
   * (not queued: a stale command must not replay into a restored output). Subscribers of
   * `engine.status` get a local `unlinked` status so the UI can say so.
   */
  setLinkDown(why: string): void;
  connected(): boolean;
  close(): void;
}

/** Messages sent while no port is attached (start-up); beyond this the oldest are dropped. */
const MAX_QUEUED = 1024;

export interface EngineClientOptions {
  /** A request with no reply after this long rejects (default 60 s; the engine may be restoring). */
  requestTimeoutMs?: number;
}

export function createEngineClient(
  initial: EndpointPort | null = null,
  opts: EngineClientOptions = {},
): EngineClient {
  const timeoutMs = opts.requestTimeoutMs ?? 60_000;
  /** After `setLinkDown`, until the next port. */
  let down: string | null = null;
  let nextId = 1;
  let port: EndpointPort | null = null;
  let unsub: () => void = () => {};
  let closed = false;
  const queue: Envelope[] = [];
  const pending = new Map<number, Pending>();
  const handlers = new Map<EngineEventType, Set<(e: EngineEvent) => void>>();

  const rejectAll = (why: string) => {
    for (const p of pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error(why));
    }
    pending.clear();
  };
  const receive = (env: Envelope) => {
    if (env.kind === 'event') {
      for (const h of [...(handlers.get(env.msg.type) ?? [])]) h(env.msg);
    } else if (env.kind === 'response') {
      const p = pending.get(env.id);
      if (!p) return;
      pending.delete(env.id);
      clearTimeout(p.timer);
      if (env.ok) p.resolve(env.res);
      else p.reject(new Error(env.error));
    }
  };
  const post = (env: Envelope) => {
    if (closed) throw new Error('engine client closed');
    if (down !== null) throw new Error(`engine not connected: ${down}`);
    if (port) port.post(env);
    else {
      queue.push(env);
      if (queue.length > MAX_QUEUED) queue.shift();
    }
  };

  const client: EngineClient = {
    send: (cmd) => {
      if (down !== null) {
        console.warn(`[engine] ${cmd.type} not sent: ${down}`);
        return false;
      }
      post({ kind: 'command', msg: cmd });
      return true;
    },
    request: (type, req) => {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        const entry: Pending = { resolve: resolve as (v: unknown) => void, reject };
        pending.set(id, entry);
        try {
          post({ kind: 'request', id, type, req });
          entry.timer = setTimeout(() => {
            if (pending.delete(id))
              reject(
                new Error(`engine request ${type} timed out (no reply from the output window)`),
              );
          }, timeoutMs);
        } catch (e) {
          pending.delete(id);
          reject(e instanceof Error ? e : new Error(String(e)));
        }
      });
    },
    on: (type, handler) => {
      let set = handlers.get(type);
      if (!set) handlers.set(type, (set = new Set()));
      const h = handler as (e: EngineEvent) => void;
      set.add(h);
      return () => void set.delete(h);
    },
    setPort: (next) => {
      if (next === port) return;
      unsub();
      unsub = () => {};
      if (port) {
        port.close();
        rejectAll('engine connection reset (the other window reloaded): apply again');
      }
      port = next;
      if (!port) return;
      down = null;
      unsub = port.onMessage(receive);
      while (queue.length > 0) port.post(queue.shift()!);
    },
    setLinkDown: (why) => {
      unsub();
      unsub = () => {};
      port?.close();
      port = null;
      queue.length = 0;
      down = why;
      rejectAll(`engine connection lost: ${why}`);
      for (const h of [...(handlers.get('engine.status') ?? [])])
        h({ type: 'engine.status', status: { state: 'unlinked', reason: why } });
    },
    connected: () => port !== null,
    close: () => {
      unsub();
      closed = true;
      queue.length = 0;
      rejectAll('engine client closed');
    },
  };
  if (initial) client.setPort(initial);
  return client;
}

/** Engine side of the protocol. */
export interface EngineEndpoint {
  onCommand<T extends EngineCommand['type']>(type: T, handler: (cmd: CommandOf<T>) => void): void;
  handle<T extends EngineRequestType>(
    type: T,
    handler: (
      req: EngineRequests[T]['req'],
    ) => EngineRequests[T]['res'] | Promise<EngineRequests[T]['res']>,
  ): void;
  /** To every connected port. */
  emit(event: EngineEvent): void;
  /** Serve `port` too; returns detach (stops reading it; the port itself is left open). */
  connect(port: EndpointPort): () => void;
  /** Runs after every `connect` (the service sends its state snapshot). Returns unsubscribe. */
  onConnect(cb: () => void): () => void;
  close(): void;
}

type CommandHandler = (cmd: EngineCommand) => void;
type RequestHandler = (req: unknown) => unknown;

/** Replies registered by `withTransfer`: their transfer lists. */
const TRANSFERS = new WeakMap<object, Transferable[]>();

/**
 * A request reply whose `transfer` list moves with it (ArrayBuffers / ImageBitmaps: no copy on the
 * engine side's main thread, D401 frame capture). Returns `res` itself.
 */
export function withTransfer<T extends object>(res: T, transfer: Transferable[]): T {
  TRANSFERS.set(res, transfer);
  return res;
}

export function createEngineEndpoint(
  log: Pick<Console, 'warn' | 'error'> = console,
): EngineEndpoint {
  const commands = new Map<EngineCommand['type'], CommandHandler>();
  const requests = new Map<EngineRequestType, RequestHandler>();
  const ports = new Map<EndpointPort, () => void>();
  const connectListeners = new Set<() => void>();
  /** Commands with no handler (dev aid; logged once per type). */
  const warned = new Set<string>();

  const answer = async (from: EndpointPort, id: number, type: EngineRequestType, req: unknown) => {
    const h = requests.get(type);
    let env: Envelope;
    let transfer: Transferable[] | undefined;
    try {
      if (!h) throw new Error(`no handler for request ${type}`);
      const res = await h(req);
      if (res && typeof res === 'object') transfer = TRANSFERS.get(res);
      env = { kind: 'response', id, ok: true, res };
    } catch (e) {
      env = { kind: 'response', id, ok: false, error: e instanceof Error ? e.message : String(e) };
    }
    // the asker may have gone (window reloaded) while the request ran
    if (ports.has(from)) from.post(env, transfer);
  };
  const receive = (from: EndpointPort, env: Envelope) => {
    if (env.kind === 'command') {
      const h = commands.get(env.msg.type);
      if (!h) {
        if (!warned.has(env.msg.type)) {
          warned.add(env.msg.type);
          log.warn(`[engine] no handler for command ${env.msg.type}`);
        }
        return;
      }
      try {
        h(env.msg);
      } catch (e) {
        log.error(`[engine] command ${env.msg.type} failed`, e);
      }
    } else if (env.kind === 'request') {
      void answer(from, env.id, env.type, env.req);
    }
  };

  return {
    onCommand: (type, handler) => void commands.set(type, handler as CommandHandler),
    handle: (type, handler) => void requests.set(type, handler as RequestHandler),
    emit: (event) => {
      for (const p of [...ports.keys()]) {
        try {
          p.post({ kind: 'event', msg: event });
        } catch (e) {
          log.error(`[engine] emit ${event.type} failed`, e);
        }
      }
    },
    connect: (port) => {
      if (!ports.has(port))
        ports.set(
          port,
          port.onMessage((env) => receive(port, env)),
        );
      for (const cb of [...connectListeners]) {
        try {
          cb();
        } catch (e) {
          log.error('[engine] onConnect handler failed', e);
        }
      }
      return () => {
        ports.get(port)?.();
        ports.delete(port);
      };
    },
    onConnect: (cb) => {
      connectListeners.add(cb);
      return () => void connectListeners.delete(cb);
    },
    close: () => {
      for (const u of ports.values()) u();
      ports.clear();
    },
  };
}

/** A linked client + endpoint over in-process ports. */
export function createInProcessTransport(
  o: InProcessOptions & { log?: Pick<Console, 'warn' | 'error'> } = {},
): { client: EngineClient; endpoint: EngineEndpoint } {
  const [ui, engine] = createInProcessPorts(o);
  const endpoint = createEngineEndpoint(o.log);
  endpoint.connect(engine);
  return { client: createEngineClient(ui), endpoint };
}
