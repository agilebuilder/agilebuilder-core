import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { templateGit } from './git.js';

test('respects an explicitly isolated caller Git configuration', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'ag-qa-git-config-'));
  const config = join(directory, 'gitconfig');
  const previous = process.env.GIT_CONFIG_GLOBAL;
  try {
    await writeFile(config, '[qa]\n marker = isolated\n');
    process.env.GIT_CONFIG_GLOBAL = config;
    assert.equal((await templateGit(directory).raw(['config', '--global', '--get', 'qa.marker'])).trim(), 'isolated');
  } finally {
    if (previous === undefined) delete process.env.GIT_CONFIG_GLOBAL;
    else process.env.GIT_CONFIG_GLOBAL = previous;
    await rm(directory, { recursive: true, force: true });
  }
});
