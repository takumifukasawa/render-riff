/** Vite `?raw` imports (tests read a module's source text, e.g. to check its imports). */
declare module '*?raw' {
  const source: string;
  export default source;
}
