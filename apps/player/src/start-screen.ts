/**
 * F6-6 PROVISIONAL (Q-F66 not answered yet; built as the plan's recommended option (a) in its
 * smallest form): a click-to-start overlay (a user gesture is needed before audio may play) and a
 * fullscreen toggle (button + `f`). Option (b)'s transport bar would replace this module.
 */

/**
 * Shows the overlay; `onStart` runs once on its click (or Enter / Space). The overlay stays, as
 * "loading", until the promise it returns settles (M2e: the first compiles). Returns remove.
 */
export function showStartScreen(
  root: HTMLElement,
  title: string,
  onStart: () => Promise<unknown>,
): () => void {
  const doc = root.ownerDocument;
  const overlay = doc.createElement('button');
  overlay.type = 'button';
  overlay.className = 'rr-player-start';
  overlay.textContent = `${title} - click to start`;
  const remove = () => overlay.remove();
  overlay.addEventListener(
    'click',
    () => {
      overlay.disabled = true;
      overlay.textContent = `${title} - loading`;
      void onStart().then(remove, remove);
    },
    { once: true },
  );
  root.appendChild(overlay);
  overlay.focus();
  return remove;
}

/** Fullscreen on / off for `target`: a corner button and the `f` key. Returns remove. */
export function addFullscreenToggle(root: HTMLElement, target: HTMLElement): () => void {
  const doc = root.ownerDocument;
  const toggle = () => {
    if (doc.fullscreenElement) void doc.exitFullscreen();
    else void target.requestFullscreen?.().catch(() => {});
  };
  const button = doc.createElement('button');
  button.type = 'button';
  button.className = 'rr-player-fullscreen';
  button.title = 'Fullscreen (F)';
  button.textContent = '⛶';
  button.addEventListener('click', toggle);
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'f' && !e.metaKey && !e.ctrlKey && !e.altKey) toggle();
  };
  doc.addEventListener('keydown', onKey);
  root.appendChild(button);
  return () => {
    button.remove();
    doc.removeEventListener('keydown', onKey);
  };
}
