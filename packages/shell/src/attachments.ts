// Pure image rules: what may be attached, and the digest that names its bytes. No storage here.
export type FileRef = { digest: string; size: number; mediaType: string; name: string };
export type Prepared = { ref: FileRef; bytes: ArrayBuffer };

const MiB = 1024 * 1024;
export const MAX_FILES = 4;
export const MAX_FILE_BYTES = 10 * MiB;
export const MAX_ITEM_BYTES = 25 * MiB;
export const MAX_PIXELS = 40_000_000;
export const ACCEPT = 'image/png,image/jpeg,image/webp';

/** The type comes from the bytes, never from the name or the browser's guess. */
export function sniffType(bytes: Uint8Array): 'image/png' | 'image/jpeg' | 'image/webp' | null {
  const has = (at: number, values: number[]) => values.every((v, i) => bytes[at + i] === v);
  if (has(0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (has(0, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (has(0, [0x52, 0x49, 0x46, 0x46]) && has(8, [0x57, 0x45, 0x42, 0x50])) return 'image/webp';
  return null;
}

/** Why this set cannot travel on one item, or an empty string. */
export function limitProblem(files: readonly { size: number }[]): string {
  if (files.length > MAX_FILES) return `Attach up to ${MAX_FILES} images to one item.`;
  if (files.some((f) => f.size > MAX_FILE_BYTES)) return 'Each image must be 10 MiB or smaller.';
  if (files.reduce((sum, f) => sum + f.size, 0) > MAX_ITEM_BYTES)
    return 'Images on one item must total 25 MiB or less.';
  return '';
}

/** One entry per digest, keeping the first. */
export function uniqueFiles(files: readonly FileRef[]): FileRef[] {
  const first = new Map<string, FileRef>();
  for (const file of files) if (!first.has(file.digest)) first.set(file.digest, file);
  return [...first.values()];
}

export async function digestOf(bytes: ArrayBuffer): Promise<string> {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');
}

export type Decode = (bytes: ArrayBuffer, mediaType: string) => Promise<{ width: number; height: number }>;
const browserDecode: Decode = async (bytes, type) => {
  const image = await createImageBitmap(new Blob([bytes], { type }));
  const size = { width: image.width, height: image.height };
  image.close();
  return size;
};

/** Size is checked before any byte is read. */
export async function prepare(file: File, decode: Decode = browserDecode): Promise<Prepared> {
  if (!file.size) throw new Error('This file is empty.');
  const tooLarge = limitProblem([file]);
  if (tooLarge) throw new Error(tooLarge);
  const bytes = await file.arrayBuffer();
  if (bytes.byteLength !== file.size) throw new Error('This file changed while being read.');
  const mediaType = sniffType(new Uint8Array(bytes, 0, Math.min(bytes.byteLength, 12)));
  if (!mediaType) throw new Error('Use a PNG, JPEG or WebP image.');
  const size = await decode(bytes, mediaType).catch(() => {
    throw new Error('This image could not be read.');
  });
  if (![size.width, size.height].every((n) => Number.isSafeInteger(n) && n > 0))
    throw new Error('This image could not be read.');
  if (size.width * size.height > MAX_PIXELS) throw new Error('This image is larger than 40 megapixels.');
  return {
    ref: {
      digest: await digestOf(bytes),
      size: bytes.byteLength,
      mediaType,
      name: file.name || 'Pasted image',
    },
    bytes,
  };
}
