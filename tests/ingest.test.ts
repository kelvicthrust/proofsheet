import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, mkdir, rm, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { capture, inspectPacket } from '../packages/host/src/ingest.ts';
test('Q7 identity binds the original modal bytes', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'proofsheet test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, '-review.json');
  await writeFile(file, await readFile('docs/tech/packet.example.json'));
  await writeFile(join(root, 'modal.html'), await readFile('docs/parity/fixtures/modal.html'));
  assert.equal(
    (await inspectPacket(file, root)).digest,
    JSON.parse(await readFile('docs/tech/batch.example.json', 'utf8')).digest,
  );
  await rm(join(root, 'modal.html'));
  await symlink(join(process.cwd(), 'docs/parity/fixtures/modal.html'), join(root, 'modal.html'));
  await assert.rejects(inspectPacket(file, root));
  await assert.rejects(inspectPacket(join(process.cwd(), 'docs/tech/packet.example.json'), root));
});
test('legacy HTML resolves confined nested CSS without network', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'assets-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'styles'));
  const file = join(root, 'review.html');
  await writeFile(file, '<link rel="stylesheet" href="styles/a.css"><p>Demo</p>');
  await writeFile(join(root, 'styles/a.css'), 'body {background:url(../icon.png)}');
  await assert.rejects(capture(file, root));
  await writeFile(join(root, 'icon.png'), 'pixel');
  const a = await capture(file, root);
  assert.match(a.bytes.get(a.blobs.html)!.toString(), /data:text\/css/);
  await writeFile(join(root, 'styles/a.css'), '@import "a.css";');
  await assert.rejects(capture(file, root));
});
