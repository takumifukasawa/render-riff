// OUT2: `output.start` ("Start output"): shows the output window, creating it again when the user
// closed it. Same main-process path as Play Standalone / Window > Output Window (`placement.show`).
import { registerCommands, type CommandRegistry } from '../commands/registry';

export function registerOutputStartCommand(reg: CommandRegistry): () => void {
  return registerCommands(reg, [
    {
      id: 'output.start',
      title: 'Start output',
      run: () => void window.api?.placement?.show?.().catch(() => {}),
      effects: ['output'],
    },
  ]);
}
