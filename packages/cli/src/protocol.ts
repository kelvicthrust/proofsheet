import { parseStrict } from '../../contracts/src/index.ts';
// Local IPC framing: a four-byte unsigned big-endian length, then UTF-8 JSON.

import { CliError } from './errors.ts';

export const PROTOCOL = 1;
export const VERSION = '0.1.12';
export const MAX_FRAME = 8 * 1024 * 1024;

export function encodeFrame(value: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(value), 'utf8');
  if (body.length > MAX_FRAME) throw new CliError(413, 'too_large', 'IPC message exceeds 8 MiB');
  const header = Buffer.alloc(4);
  header.writeUInt32BE(body.length);
  return Buffer.concat([header, body]);
}

export class FrameDecoder {
  #buffer: Buffer = Buffer.alloc(0);

  push(chunk: Buffer): unknown[] {
    this.#buffer = Buffer.concat([this.#buffer, chunk]);
    const frames: unknown[] = [];
    while (this.#buffer.length >= 4) {
      const length = this.#buffer.readUInt32BE(0);
      if (length > MAX_FRAME) throw new CliError(413, 'too_large', 'IPC message exceeds 8 MiB');
      if (this.#buffer.length < 4 + length) break;
      const body = this.#buffer.subarray(4, 4 + length).toString('utf8');
      this.#buffer = this.#buffer.subarray(4 + length);
      try {
        frames.push(parseStrict(body));
      } catch {
        throw new CliError(400, 'malformed', 'IPC message is not JSON');
      }
    }
    return frames;
  }
}
