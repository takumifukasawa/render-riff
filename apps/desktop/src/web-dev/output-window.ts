/**
 * The output window of the browser version: a popup that shows what the output page (a hidden frame
 * of the editor's page) draws. The browser allows it within a few seconds of a click.
 */
import { WEB_EVENTS, type WebOutput } from './protocol';

const NAME = 'render-riff-web-output';
const POLL_MS = 250;

/** The canvas on top: the stage-3 view's while it is open, else the sketch's. */
function shownCanvas(frame: HTMLIFrameElement): HTMLCanvasElement | null {
  const shown = [
    ...(frame.contentDocument?.querySelectorAll<HTMLCanvasElement>(
      '[data-slot="output"] canvas.block',
    ) ?? []),
  ].filter((c) => c.getClientRects().length > 0);
  return shown.at(-1) ?? null;
}

export function linkOutputWindow(frame: HTMLIFrameElement): void {
  const hot = import.meta.hot!;
  let win: Window | null = null;
  let timer: ReturnType<typeof setInterval> | undefined;
  const tell = (open: boolean) => hot.send(WEB_EVENTS.output, { open } satisfies WebOutput);

  const close = () => {
    clearInterval(timer);
    win?.close();
    win = null;
  };
  const open = () => {
    close();
    const { clientWidth: width, clientHeight: height } = frame;
    win = window.open('', NAME, `popup,width=${width},height=${height}`);
    if (!win) {
      console.warn('the browser blocked the output window: allow popups for this address');
      return tell(false);
    }
    const doc = win.document;
    doc.title = 'render-riff output';
    doc.body.style.cssText = 'margin:0;background:#000;overflow:hidden';
    const video = doc.createElement('video');
    video.muted = true;
    video.autoplay = true;
    video.style.cssText = 'display:block;width:100vw;height:100vh;object-fit:contain';
    video.addEventListener('dblclick', () => {
      void (doc.fullscreenElement ? doc.exitFullscreen() : video.requestFullscreen());
    });
    doc.body.replaceChildren(video);
    let source: HTMLCanvasElement | null = null;
    const follow = () => {
      if (!win || win.closed) {
        close();
        return tell(false);
      }
      const now = shownCanvas(frame); // another one after the view changed or the output reloaded
      if (now === source) return;
      source = now;
      video.srcObject = now?.captureStream() ?? null;
    };
    follow();
    timer = setInterval(follow, POLL_MS);
    tell(true);
  };
  hot.on(WEB_EVENTS.output, (m: WebOutput) => (m.open ? open() : close()));
  window.addEventListener('pagehide', close);
}
