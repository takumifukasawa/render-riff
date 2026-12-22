// Capture utility-process entry (electron-vite main-side entry, forked once by main).
// Owns discovery (usbmux + Bonjour), the link to the iPhone, the bounded inbound queue and stats,
// plus recording to / playback from .rrclip files (same forwarder + port as live).
// Requests come over parentPort; frames go straight to the renderer over a MessagePort that
// main hands over with a `frame-port` message (one per renderer load).
import type { MessagePortMain } from 'electron';
import type { CaptureRequest, CaptureUtilityMessage } from '../shared/capture';
import { createBonjourBrowser } from './capture/discovery';
import type { FramePortLike } from './capture/forwarder';
import { createCaptureService } from './capture/service';
import { createUsbmuxClient } from './capture/usbmux';

const parentPort = process.parentPort;

/** `--recordings-dir=<path>` from main (`<userData>/recordings`). */
const recordingsDir =
  process.argv.find((a) => a.startsWith('--recordings-dir='))?.slice('--recordings-dir='.length) ??
  null;

/** F5-9a: a fake usbmuxd socket; main passes it to e2e builds only (`captureUtilityArgs`). */
const usbmuxdSocket =
  process.argv.find((a) => a.startsWith('--usbmuxd-socket='))?.slice('--usbmuxd-socket='.length) ??
  undefined;

function send(m: CaptureUtilityMessage): void {
  parentPort.postMessage(m);
}

function wrapPort(port: MessagePortMain): FramePortLike {
  return {
    postMessage: (m) => port.postMessage(m),
    onMessage: (cb) => {
      port.on('message', (e) => cb(e.data));
      port.start();
    },
    close: () => port.close(),
  };
}

const service = createCaptureService({
  usbmux:
    usbmuxdSocket !== undefined
      ? createUsbmuxClient({ socketPath: usbmuxdSocket })
      : process.platform === 'darwin'
        ? createUsbmuxClient()
        : null,
  bonjour: createBonjourBrowser(),
  recordingsDir,
  emitStatus: (status) => send({ type: 'status', status }),
});

parentPort.on('message', (e) => {
  const m = e.data as { type?: unknown } | null;
  if (m?.type === 'frame-port') {
    const port = e.ports[0];
    if (port) service.attachPort(wrapPort(port));
    return;
  }
  void service.handle(m as CaptureRequest).then(send);
});
