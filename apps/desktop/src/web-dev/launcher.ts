/** What `scripts/web-dev.mjs` keeps while the dev server restarts (its `globalThis.__rrWebDev`). */
export type WebDevLauncher = {
  /** Opens a copy of the project that `projects.json` names as the last one. */
  openRecorded(): void;
  /** The original of a file in the open copy. */
  original(abs: string): string;
  stop: () => Promise<void>;
};

/** Null in a test: no launcher, the project folder itself is open. */
export const webDevLauncher = (): WebDevLauncher | null =>
  (globalThis as { __rrWebDev?: WebDevLauncher }).__rrWebDev ?? null;
