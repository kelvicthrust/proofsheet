import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { snapshot } from '../packages/cli/src/portable.ts';

test('offline snapshot requires exact content confirmation and never overwrites', async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), 'ps-export-'));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const path = join(workspace, 'source.html'),
    dest = join(workspace, 'offline.html'),
    root = join(workspace, 'state');
  await writeFile(path, '<p>Hello</p>');
  const result = await snapshot({ workspace, path }, dest, root);
  assert.equal(result.exported, false);
  await assert.rejects(readFile(dest));
  assert('confirmation' in result);
  assert((await snapshot({ workspace, path }, dest, root, result.confirmation)).exported);
  const text = await readFile(dest, 'utf8');
  assert(text.includes('sandbox="allow-scripts"'));
  assert(!text.includes(workspace));
  await assert.rejects(snapshot({ workspace, path }, dest, root, result.confirmation));
  await writeFile(path, '<p>Changed</p>');
  await assert.rejects(snapshot({ workspace, path }, dest, root, result.confirmation), /changed/);
});
