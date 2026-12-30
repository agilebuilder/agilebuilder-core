// Resolve nested tests consistently on Windows and POSIX, including Node 20.
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

const root = process.argv[2];
if (root !== 'src' && root !== 'dist') throw new Error('Specify src or dist');
const source = root === 'src';
const files = readdirSync(root, { recursive: true })
  .filter(file => file.endsWith(source ? '.test.ts' : '.test.js'))
  .sort()
  .map(file => join(root, file));
if (!files.length) throw new Error('No test files found');
const run = spawnSync(process.execPath, [
  ...(source ? ['--import', 'tsx'] : []), '--test', ...files,
], { stdio: 'inherit' });
if (run.error) throw run.error;
process.exitCode = run.status ?? 1;
