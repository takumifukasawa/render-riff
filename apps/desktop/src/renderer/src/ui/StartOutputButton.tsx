// OUT2: the "Output not running" empty state's action (Scene view, Game view): runs `output.start`.
import { Button } from '../kit';
import { execCommand } from '../commands/registry';
import { getWindowCommands } from '../commands/window-commands';

export function StartOutputButton() {
  return (
    <Button
      className="rr-spaced"
      data-testid="start-output"
      onClick={() => execCommand(getWindowCommands(), 'output.start')}
    >
      Start output
    </Button>
  );
}
