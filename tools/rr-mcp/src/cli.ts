#!/usr/bin/env -S npx tsx
/**
 * rr-mcp: the MCP stdio bridge to a running Render Riff app (F7, decision 0021 E / F), and
 * `--call <method> [json]` for shells. It never launches Electron: with no app running it says so.
 */
import { runCli } from 'app-mcp-bridge/mcp';
import { RENDER_RIFF_API_IDENTITY } from '../../../apps/desktop/src/main/api/app-identity';
import { RENDER_RIFF_MCP } from './app';

runCli({ bin: 'rr-mcp', identity: RENDER_RIFF_API_IDENTITY, app: RENDER_RIFF_MCP });
