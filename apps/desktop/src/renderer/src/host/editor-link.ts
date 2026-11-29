/**
 * OUTPUT window: its side of the editor link (T411; R413, review 4b F3). One editor at a time: a
 * new link (either window (re)loaded) replaces the previous one, and a link-down notice from main
 * (the editor crashed, closed or started reloading) drops it at once. Dropping it also hands the
 * engine service a null scene-view frame port, so the Scene view tab counts as closed: the output
 * stops rendering the tab view and posting frames nobody receives. The output itself keeps
 * rendering (decision 0014 Q17: the last scene it received).
 *
 * Plain data + functions (no class).
 */
type Closable = { close(): void };

export type EditorLinkDeps<P extends Closable> = {
  /** Serve the engine endpoint on this port; returns the disconnect. */
  connect(port: P): () => void;
  /** The engine service's `linkSceneTab` (null = no editor: the tab is closed). */
  linkSceneTab(frames: MessagePort | null): void;
  /** P404: the engine service's `linkGameTab` (null = no editor: the Game view tab is closed). */
  linkGameTab?(frames: MessagePort | null): void;
  log?: (line: string) => void;
};

export type EditorLink<P extends Closable> = {
  link(port: P, frames: MessagePort | null, gameFrames?: MessagePort | null): void;
  down(): void;
  linked(): boolean;
};

export function createEditorLink<P extends Closable>(d: EditorLinkDeps<P>): EditorLink<P> {
  let detach: (() => void) | null = null;
  let port: P | null = null;
  const drop = () => {
    detach?.();
    port?.close();
    detach = null;
    port = null;
  };
  return {
    link: (p, frames, gameFrames = null) => {
      drop();
      port = p;
      // SC08: the scene-view frame port of this link (the previous one is closed); the tab is
      // shown again only when the new editor says so, which can only arrive on the port below
      d.linkSceneTab(frames);
      d.linkGameTab?.(gameFrames); // P404: the same for the Game view tab
      detach = d.connect(p);
      d.log?.('[engine] editor linked');
    },
    down: () => {
      if (!port) return;
      drop();
      d.linkSceneTab(null);
      d.linkGameTab?.(null);
      d.log?.('[engine] editor link down: Scene view tab closed');
    },
    linked: () => port !== null,
  };
}
