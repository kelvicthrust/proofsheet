import { constants, closeSync, openSync, fstatSync, readFileSync } from 'node:fs';
import { mkdir, lstat, open, link, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { digest } from './ingest.ts';
import { fail } from '../../contracts/src/index.ts';

export function objectPath(root: string, hash: string) {
  if (!/^[a-f0-9]{64}$/.test(hash)) fail(400, 'digest', 'Invalid object digest.');
  return join(root, 'objects', hash);
}
export function checkObject(root: string, hash: string) {
  const fd = openSync(
    objectPath(root, hash),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > 256 * 1024 * 1024) fail(503, 'object', 'Stored bytes unavailable.');
    const bytes = readFileSync(fd);
    if (digest(bytes) !== hash) fail(503, 'corrupt', 'Object digest mismatch.');
    return bytes;
  } finally {
    closeSync(fd);
  }
}
// Link an fsynced private temporary inode without overwriting another producer.
export async function putObject(root: string, hash: string, bytes: Uint8Array) {
  if (digest(bytes) !== hash) fail(422, 'digest', 'File content changed.');
  const dest = objectPath(root, hash),
    dir = join(root, 'objects');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const st = await lstat(dir);
  if (!st.isDirectory() || st.uid !== process.getuid?.() || st.mode & 0o077)
    fail(403, 'permissions', 'Unsafe object directory.');
  const file = join(dir, '.stage-' + randomUUID());
  const handle = await open(file, 'wx', 0o600);
  try {
    await handle.writeFile(bytes);
    await handle.sync();
    try {
      await link(file, dest);
    } catch (e: any) {
      if (e.code !== 'EEXIST') throw e;
      checkObject(root, hash);
    }
    const directory = await open(dir, 'r');
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
  } finally {
    await handle.close();
    await unlink(file);
  }
}
