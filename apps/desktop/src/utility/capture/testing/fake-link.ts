// In-memory CaptureLink for session tests: the test plays the device side.
import {
  ARKIT_CONVENTIONS,
  CLOCK_BASE,
  MessageKind,
  decodeMessage,
  decodeMessageBytes,
  encodeControlPayload,
  encodeFramePayload,
  type ControlMessage,
  type Message,
  type RawMessage,
} from '@render-riff/frame-format';
import type { LinkKind } from '../../../shared/capture';
import type { CaptureLink, LinkSpec } from '../link';

export function framePayload(frameId: number, sentAt = Date.now(), sessionId?: string): Uint8Array {
  return encodeFramePayload(
    {
      frameId,
      timestamps: { arkit: frameId / 30, sentAt, clockBase: { ...CLOCK_BASE } },
      intrinsics: { fx: 1, fy: 1, cx: 1, cy: 1, referenceWidth: 2, referenceHeight: 2 },
      cameraToWorld: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      conventions: { ...ARKIT_CONVENTIONS },
      trackingState: 'normal',
      ...(sessionId === undefined ? {} : { sessionId }),
    },
    [
      { name: 'rgb', format: 'jpeg', width: 2, height: 2, data: Uint8Array.from([0xff, 0xd8]) },
      { name: 'depth', format: 'f32', width: 2, height: 2, data: new Float32Array(4) },
    ],
  );
}

export class FakeLink implements CaptureLink {
  sent: Message[] = [];
  closed = false;
  /** closeAfterFlush() was used (the session wants `stop` flushed before the socket goes). */
  flushedClose = false;
  closeError: Error | undefined;
  private msgCbs: ((m: RawMessage) => void)[] = [];
  private closeCbs: ((err?: Error) => void)[] = [];
  private opened = false;

  constructor(
    readonly kind: LinkKind,
    readonly endpoint: string,
    private readonly fail: (() => Error | null) | null = null,
  ) {}

  connect(): Promise<void> {
    const err = this.fail?.() ?? null;
    if (err) return Promise.reject(err);
    this.opened = true;
    return Promise.resolve();
  }

  send(bytes: Uint8Array): void {
    if (this.closed) return;
    const raw = decodeMessageBytes(bytes);
    this.sent.push(decodeMessage(raw));
  }

  close(err?: Error): void {
    if (this.closed) return;
    this.closed = true;
    this.closeError = err;
    if (this.opened) for (const cb of this.closeCbs) cb(err);
  }

  closeAfterFlush(): void {
    this.flushedClose = true;
    this.close();
  }

  onMessage(cb: (m: RawMessage) => void): void {
    this.msgCbs.push(cb);
  }

  onClose(cb: (err?: Error) => void): void {
    this.closeCbs.push(cb);
  }

  // --- device side ---
  deliverFrame(frameId: number, sentAt?: number, sessionId?: string): void {
    this.deliverRaw({
      kind: MessageKind.frame,
      payload: framePayload(frameId, sentAt, sessionId),
    });
  }

  deliverControl(m: ControlMessage): void {
    this.deliverRaw({ kind: MessageKind[m.kind], payload: encodeControlPayload(m) });
  }

  deliverRaw(raw: RawMessage): void {
    if (this.closed) return;
    for (const cb of this.msgCbs) cb(raw);
  }

  remoteClose(err?: Error): void {
    this.close(err);
  }

  sentKinds(): string[] {
    return this.sent.map((m) => m.kind);
  }
}

/** A LinkSpec whose links are recorded; `fail` decides per attempt whether connect() rejects. */
export class FakeEndpoint implements LinkSpec {
  links: FakeLink[] = [];
  fail: (() => Error | null) | null = null;
  constructor(
    readonly kind: LinkKind,
    readonly endpoint: string,
  ) {}
  create(): FakeLink {
    const l = new FakeLink(this.kind, this.endpoint, this.fail);
    this.links.push(l);
    return l;
  }
  get last(): FakeLink {
    const l = this.links.at(-1);
    if (!l) throw new Error(`no link created for ${this.endpoint}`);
    return l;
  }
}

export function until(cond: () => boolean, ms = 2000, what = 'condition'): Promise<void> {
  const t0 = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      if (cond()) resolve();
      else if (Date.now() - t0 > ms) reject(new Error(`timeout waiting for ${what}`));
      else setTimeout(tick, 2);
    };
    tick();
  });
}
