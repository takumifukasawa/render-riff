/// <reference types="vite/client" />
// `?raw` imports (WGSL / GLSL fixtures) and `import.meta.env` in the renderer.

// UI07: the design reference page's usage map, built by the `usage-map` plugin of electron.vite.config.ts
// (the shape is scripts/usage-map.d.mts `UsageMap`)
declare module 'virtual:usage-map' {
  const map: {
    parts: string[];
    panels: {
      id: string;
      files: number;
      parts: Record<string, number>;
      classes: Record<string, number>;
      own: { file: string; kind: string; line: number }[];
      exempt: { file: string; kind: string; line: number; reason: string }[];
      style: { inline: number; utilities: number };
    }[];
  };
  export default map;
}
