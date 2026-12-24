/** The router typed with render-riff's windows (S1b): the app's handler files use this one. */
import type { AppRole } from '../../shared/app-windows';
import type { ApiRouter as Router } from 'app-mcp-bridge/host';

export type ApiRouter = Router<AppRole>;
