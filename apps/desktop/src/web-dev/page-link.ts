/**
 * The two pages of `npm run dev:web`: the output page is a frame of the editor's page, behind it
 * and transparent (a frame of the same origin keeps its animation frames; a second tab would be
 * stopped while hidden). The editor's page makes the channels `main/index.ts` makes in the app.
 */
import { roleFromSearch } from '../shared/app-windows';
import { CHANNELS } from '../shared/channels';
import { deliver } from './electron-browser';
import { linkOutputWindow } from './output-window';

const READY = 'rr-web:output-ready';
const GONE = 'rr-web:output-gone';
const PORTS = 'rr-web:ports';
/** The protocol channel, the Scene view's frames, the Game view's frames. */
const CHANNEL_COUNT = 3;
/** The app's output window (main/index.ts OUTPUT_SIZE). */
const OUTPUT_SIZE = { width: 1280, height: 800 };

const typeOf = (e: MessageEvent): unknown => (e.data as { type?: unknown } | null)?.type;

function startOutputPage(): void {
  window.addEventListener('message', (e) => {
    if (e.source === window.parent && e.origin === location.origin && typeOf(e) === PORTS)
      deliver(CHANNELS.enginePort, [], e.ports);
  });
  const tell = (type: string) => window.parent.postMessage({ type }, location.origin);
  window.addEventListener('pagehide', () => tell(GONE));
  tell(READY);
}

function startEditorPage(): void {
  const frame = document.createElement('iframe');
  frame.src = '/?role=output';
  frame.title = 'render-riff output';
  frame.tabIndex = -1;
  frame.allow = 'autoplay; midi';
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = `position:fixed;left:0;top:0;width:${OUTPUT_SIZE.width}px;height:${OUTPUT_SIZE.height}px;border:0;opacity:0;pointer-events:none;z-index:-1`;
  window.addEventListener('message', (e) => {
    if (e.source !== frame.contentWindow || e.origin !== location.origin) return;
    if (typeOf(e) === GONE) deliver(CHANNELS.engineLinkDown, []);
    if (typeOf(e) !== READY) return;
    const channels = Array.from({ length: CHANNEL_COUNT }, () => new MessageChannel());
    deliver(
      CHANNELS.enginePort,
      [],
      channels.map((c) => c.port1),
    );
    frame.contentWindow!.postMessage(
      { type: PORTS },
      location.origin,
      channels.map((c) => c.port2),
    );
  });
  document.body.append(frame);
  linkOutputWindow(frame);
  // the browser window has its own buttons: the title bar is here for its menus only
  const style = document.createElement('style');
  style.textContent = '.rr-caption { display: none !important; }';
  document.head.append(style);
}

export function startPageLink(): void {
  if (roleFromSearch(location.search) === 'output') startOutputPage();
  else startEditorPage();
}
