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
export type FakeLink = CaptureLink & {
  sent: Message[];
  closed: boolean;
  /** closeAfterFlush() was used (the session wants `stop` flushed before the socket goes). */
  flushedClose: boolean;
  closeError: Error | undefined;
  msgCbs: ((m: RawMessage) => void)[];
  closeCbs: ((err?: Error) => void)[];
  opened: boolean;
  readonly kind: LinkKind;
  readonly endpoint: string;
  readonly fail: (() => Error | null) | null;
  connect(): Promise<void>;
  send(bytes: Uint8Array): void;
  close(err?: Error): void;
  closeAfterFlush(): void;
  onMessage(cb: (m: RawMessage) => void): void;
  onClose(cb: (err?: Error) => void): void;
};

export function createFakeLink(
  kind: LinkKind,
  endpoint: string,
  fail: (() => Error | null) | null = null,
): FakeLink {
  const self: FakeLink = {
    sent: [],
    closed: false,
    flushedClose: false,
    closeError: undefined,
    msgCbs: [],
    closeCbs: [],
    opened: false,
    kind,
    endpoint,
    fail,
    connect: () => connectFakeLink(self),
    send: (bytes) => sendFakeLink(self, bytes),
    close: (err) => closeFakeLink(self, err),
    closeAfterFlush: () => closeAfterFlushFakeLink(self),
    onMessage: (cb) => onMessageFakeLink(self, cb),
    onClose: (cb) => onCloseFakeLink(self, cb),
  };
  return self;
}

export function connectFakeLink(self: FakeLink): Promise<void> {
  const err = self.fail?.() ?? null;
  if (err) return Promise.reject(err);
  self.opened = true;
  return Promise.resolve();
}

export function sendFakeLink(self: FakeLink, bytes: Uint8Array): void {
  if (self.closed) return;
  const raw = decodeMessageBytes(bytes);
  self.sent.push(decodeMessage(raw));
}

export function closeFakeLink(self: FakeLink, err?: Error): void {
  if (self.closed) return;
  self.closed = true;
  self.closeError = err;
  if (self.opened) for (const cb of self.closeCbs) cb(err);
}

export function closeAfterFlushFakeLink(self: FakeLink): void {
  self.flushedClose = true;
  closeFakeLink(self);
}

export function onMessageFakeLink(self: FakeLink, cb: (m: RawMessage) => void): void {
  self.msgCbs.push(cb);
}

export function onCloseFakeLink(self: FakeLink, cb: (err?: Error) => void): void {
  self.closeCbs.push(cb);
}

// --- device side ---
export function deliverFrameFakeLink(
  self: FakeLink,
  frameId: number,
  sentAt?: number,
  sessionId?: string,
): void {
  deliverRawFakeLink(self, {
    kind: MessageKind.frame,
    payload: framePayload(frameId, sentAt, sessionId),
  });
}

export function deliverControlFakeLink(self: FakeLink, m: ControlMessage): void {
  deliverRawFakeLink(self, { kind: MessageKind[m.kind], payload: encodeControlPayload(m) });
}

export function deliverRawFakeLink(self: FakeLink, raw: RawMessage): void {
  if (self.closed) return;
  for (const cb of self.msgCbs) cb(raw);
}

export function remoteCloseFakeLink(self: FakeLink, err?: Error): void {
  closeFakeLink(self, err);
}

export function sentKindsFakeLink(self: FakeLink): string[] {
  return self.sent.map((m) => m.kind);
}
/** A LinkSpec whose links are recorded; `fail` decides per attempt whether connect() rejects. */
export type FakeEndpoint = LinkSpec & {
  links: FakeLink[];
  fail: (() => Error | null) | null;
  readonly kind: LinkKind;
  readonly endpoint: string;
  create(): FakeLink;
};

export function createFakeEndpoint(kind: LinkKind, endpoint: string): FakeEndpoint {
  const self: FakeEndpoint = {
    links: [],
    fail: null,
    kind,
    endpoint,
    create: () => createLinkFakeEndpoint(self),
  };
  return self;
}

export function createLinkFakeEndpoint(self: FakeEndpoint): FakeLink {
  const l = createFakeLink(self.kind, self.endpoint, self.fail);
  self.links.push(l);
  return l;
}

export function lastFakeEndpoint(self: FakeEndpoint): FakeLink {
  const l = self.links.at(-1);
  if (!l) throw new Error(`no link created for ${self.endpoint}`);
  return l;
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
