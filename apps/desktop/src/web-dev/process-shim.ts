/** The preload reads `process.versions` once, when it is loaded (boot.ts removes this after). */
(globalThis as { process?: unknown }).process = { versions: {} };
export {};
