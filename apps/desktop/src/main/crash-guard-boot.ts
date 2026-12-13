// X1-7: imported FIRST by index.ts so the guard is installed before the other modules run.
import process from 'node:process';
import { installCrashGuard } from './crash-guard';

installCrashGuard(process, process.env, (text) => process.stderr.write(text));
