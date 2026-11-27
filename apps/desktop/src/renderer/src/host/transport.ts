/**
 * Transport for the UI <-> engine protocol (protocol.ts). `MessagePort`-shaped on purpose: an
 * `EndpointPort` only posts envelopes and receives them, so T411 can put a real `MessagePort`
 * (MessageChannelMain between the editor and the output window) behind the same two endpoints.
 *
 * - `createInProcessPorts()`: two linked ports in one page. Delivery is asynchronous (microtask)
 *   and FIFO per direction, like a MessagePort; payloads are structured-cloned by default so a
 *   non-cloneable payload fails here already, not only after the window split.
 * - `EngineClient` (UI side): `send(command)`, `request(type, req)` -> Promise of the reply,
 *   `on(eventType, handler)`.
 * - `EngineEndpoint` (engine side): `onCommand(type, handler)`, `handle(type, handler)` (sync or
 *   async reply; a throw rejects the request), `emit(event)`.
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
  post(env: Envelope): void;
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
      deliver(env: Envelope) {
        if (closed) return;
        queue.push(clone ? structuredClone(env) : env);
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
    post: (env) => peer.deliver(env),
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

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void };

/** UI side of the protocol. */
export class EngineClient {
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private readonly handlers = new Map<EngineEventType, Set<(e: EngineEvent) => void>>();
  private readonly unsub: () => void;

  constructor(private readonly port: EndpointPort) {
    this.unsub = port.onMessage((env) => this.receive(env));
  }

  send(cmd: EngineCommand): void {
    this.port.post({ kind: 'command', msg: cmd });
  }

  request<T extends EngineRequestType>(
    type: T,
    req: EngineRequests[T]['req'],
  ): Promise<EngineRequests[T]['res']> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      try {
        this.port.post({ kind: 'request', id, type, req });
      } catch (e) {
        this.pending.delete(id);
        reject(e instanceof Error ? e : new Error(String(e)));
      }
    });
  }

  /** Subscribe to one event type; returns unsubscribe (usable as a React effect cleanup). */
  on<T extends EngineEventType>(type: T, handler: (e: EventOf<T>) => void): () => void {
    let set = this.handlers.get(type);
    if (!set) this.handlers.set(type, (set = new Set()));
    const h = handler as (e: EngineEvent) => void;
    set.add(h);
    return () => void set.delete(h);
  }

  close(): void {
    this.unsub();
    for (const p of this.pending.values()) p.reject(new Error('engine client closed'));
    this.pending.clear();
  }

  private receive(env: Envelope): void {
    if (env.kind === 'event') {
      for (const h of [...(this.handlers.get(env.msg.type) ?? [])]) h(env.msg);
    } else if (env.kind === 'response') {
      const p = this.pending.get(env.id);
      if (!p) return;
      this.pending.delete(env.id);
      if (env.ok) p.resolve(env.res);
      else p.reject(new Error(env.error));
    }
  }
}

type CommandHandler = (cmd: EngineCommand) => void;
type RequestHandler = (req: unknown) => unknown;

/** Engine side of the protocol. */
export class EngineEndpoint {
  private readonly commands = new Map<EngineCommand['type'], CommandHandler>();
  private readonly requests = new Map<EngineRequestType, RequestHandler>();
  private readonly unsub: () => void;
  /** Commands with no handler (dev aid; logged once per type). */
  private readonly warned = new Set<string>();

  constructor(
    private readonly port: EndpointPort,
    private readonly log: Pick<Console, 'warn' | 'error'> = console,
  ) {
    this.unsub = port.onMessage((env) => this.receive(env));
  }

  onCommand<T extends EngineCommand['type']>(type: T, handler: (cmd: CommandOf<T>) => void): void {
    this.commands.set(type, handler as CommandHandler);
  }

  handle<T extends EngineRequestType>(
    type: T,
    handler: (
      req: EngineRequests[T]['req'],
    ) => EngineRequests[T]['res'] | Promise<EngineRequests[T]['res']>,
  ): void {
    this.requests.set(type, handler as RequestHandler);
  }

  emit(event: EngineEvent): void {
    this.port.post({ kind: 'event', msg: event });
  }

  close(): void {
    this.unsub();
  }

  private receive(env: Envelope): void {
    if (env.kind === 'command') {
      const h = this.commands.get(env.msg.type);
      if (!h) {
        if (!this.warned.has(env.msg.type)) {
          this.warned.add(env.msg.type);
          this.log.warn(`[engine] no handler for command ${env.msg.type}`);
        }
        return;
      }
      try {
        h(env.msg);
      } catch (e) {
        this.log.error(`[engine] command ${env.msg.type} failed`, e);
      }
    } else if (env.kind === 'request') {
      void this.answer(env.id, env.type, env.req);
    }
  }

  private async answer(id: number, type: EngineRequestType, req: unknown): Promise<void> {
    const h = this.requests.get(type);
    try {
      if (!h) throw new Error(`no handler for request ${type}`);
      const res = await h(req);
      this.port.post({ kind: 'response', id, ok: true, res });
    } catch (e) {
      this.port.post({
        kind: 'response',
        id,
        ok: false,
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }
}

/** A linked client + endpoint over in-process ports. */
export function createInProcessTransport(
  o: InProcessOptions & { log?: Pick<Console, 'warn' | 'error'> } = {},
): { client: EngineClient; endpoint: EngineEndpoint } {
  const [ui, engine] = createInProcessPorts(o);
  return { client: new EngineClient(ui), endpoint: new EngineEndpoint(engine, o.log) };
}
