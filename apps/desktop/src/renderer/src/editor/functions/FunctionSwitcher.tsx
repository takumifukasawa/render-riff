// Retired (U05): the editable functions are switched with the tabs above the code editor
// (FunctionTabs.tsx). Kept as an empty component only so `layout/OperatorPanel.tsx`, which still
// imports it until U03 deletes that file, keeps compiling; delete this file with OperatorPanel.
import type { EditableFunction } from './registry';

export interface FunctionSwitcherProps {
  functions: readonly EditableFunction[];
  activeId: string;
  /** Ids with unsaved edits. */
  dirtyIds: readonly string[];
  onSelect: (id: string) => void;
}

export function FunctionSwitcher(props: FunctionSwitcherProps): null {
  void props;
  return null;
}
