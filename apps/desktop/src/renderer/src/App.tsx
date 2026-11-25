import { EngineView } from './engine/EngineView';

export function App() {
  return (
    <main className="relative h-screen overflow-hidden bg-neutral-900 text-neutral-100">
      <EngineView />
      <h1 className="pointer-events-none absolute top-2 left-2 text-sm font-semibold">
        render-riff
      </h1>
    </main>
  );
}
