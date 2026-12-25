/**
 * M4R: the name of a new material, asked in the place of the Material select of a mesh: Enter or
 * Create makes the file and gives it to every selected mesh (one undo step), Escape or Cancel leaves
 * everything as it was. A refused name says why and can be corrected.
 */
import { useEffect, useRef, useState } from 'react';
import { selectedEntityIds } from '../hierarchy/hierarchy-state';
import { getEngineClient } from '../host/engine-client';
import { Button, TextField } from '../kit';
import { createMaterialFile } from '../material-editor/new-material';
import { assignMaterial } from '../scene/assign-material';
import type { EditorScene } from '../scene/scene-store';
import { getAppSelection, getSelection } from '../selection/selection';
import { Note } from './controls';

export function NewMaterialField(p: {
  store: EditorScene;
  /** The mesh whose row it is. */
  entity: string;
  initial: string;
  onDone: () => void;
}) {
  const [name, setName] = useState(p.initial);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  const create = async () => {
    if (busy) return;
    const selected = selectedEntityIds(getSelection(getAppSelection()));
    const meshes = selected.includes(p.entity) ? selected : [p.entity];
    const made = name.trim();
    setBusy(true);
    const r = await createMaterialFile(getEngineClient(), made);
    setBusy(false);
    if (!r.ok) return setProblem(r.reason);
    assignMaterial(p.store, meshes, made);
    p.onDone();
  };
  return (
    <form
      role="group"
      aria-label="New material"
      className="flex min-w-0 flex-1 flex-col"
      onSubmit={(e) => {
        e.preventDefault();
        void create();
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.preventDefault();
        e.stopPropagation();
        p.onDone();
      }}
    >
      <div className="rr-row">
        <TextField
          ref={ref}
          invalid={problem !== null}
          aria-label="New material name"
          data-testid="inspector-new-material-name"
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            setProblem(null);
          }}
        />
        <Button type="submit" data-testid="inspector-new-material-ok" disabled={busy}>
          Create
        </Button>
        <Button data-testid="inspector-new-material-cancel" onClick={p.onDone}>
          Cancel
        </Button>
      </div>
      {problem !== null && (
        <Note tone="error" testId="inspector-new-material-problem">
          {problem}
        </Note>
      )}
    </form>
  );
}
