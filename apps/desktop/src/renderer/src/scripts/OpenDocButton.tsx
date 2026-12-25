/**
 * M4R: opens a material or post pass file in the system's editor for it: the Code tab holds GLSL
 * functions only, and a file that does not parse has to be fixed as text.
 */
import { Button } from '../kit';
import { openScriptInEditor } from './open-script';
import { getConsoleLog } from '../console/console-log';

export const OpenDocButton = ({ file }: { file: string }) => (
  <Button
    data-testid="open-doc-text"
    tip={`Open ${file} in the system's editor for .json files`}
    onClick={() => void openScriptInEditor(file, getConsoleLog(), 'file')}
  >
    Open in Editor
  </Button>
);
