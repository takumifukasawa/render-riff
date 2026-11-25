import { useEffect, useState } from 'react';
import { DiagnosticsPanel } from './editor/DiagnosticsPanel';
import type { EditorDiagnostic } from './editor/diagnostics';
import { EditorView } from './editor/EditorView';
import { OperatorPanel } from './layout/OperatorPanel';
import { PlaceholderVisual, Stage } from './layout/Stage';
import { useLook } from './look/useLook';

const SKETCH = 'default';
const EMPTY: readonly EditorDiagnostic[] = [];

export function App() {
  const look = useLook();
  const [doc, setDoc] = useState<string | null>(null);
  // T06 wires the compiler/engine here; until then there are no diagnostics to show.
  const [diagnostics] = useState<readonly EditorDiagnostic[]>(EMPTY);

  useEffect(() => {
    const api = window.api?.sketch;
    if (!api) return;
    let live = true;
    void api.load(SKETCH).then((t) => live && setDoc(t));
    // External edits reload the text only; applying stays an explicit Cmd/Ctrl+Enter.
    const off = api.onExternalChange((c) => {
      if (c.name !== SKETCH) return;
      console.info('[sketch] external change reloaded', c.text.length);
      setDoc(c.text);
    });
    return () => {
      live = false;
      off();
    };
  }, []);

  if (doc === null) return <main className="h-screen bg-neutral-900" />;
  return (
    <main className="flex h-screen flex-col bg-black">
      <div className="min-h-0 flex-1">
        <Stage
          mode={look.mode}
          // T06: replace PlaceholderVisual with the engine canvas.
          visual={<PlaceholderVisual />}
          editor={
            <EditorView
              doc={doc}
              diagnostics={diagnostics}
              onApply={(text) => console.info('[editor] apply', text.length)}
              onSave={(text) => void window.api?.sketch.save(SKETCH, text)}
            />
          }
        />
      </div>
      <DiagnosticsPanel diagnostics={diagnostics} />
      <OperatorPanel
        presetId={look.presetId}
        onPreset={look.choose}
        mode={look.mode}
        onToggleLayout={look.toggleLayout}
      />
    </main>
  );
}
