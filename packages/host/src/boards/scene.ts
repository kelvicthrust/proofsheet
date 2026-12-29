// Frozen V1 inner scene format for the Excalidraw adapter. Scenes are untrusted input:
// only allowlisted element types and fields survive, and nothing may load or execute.
import { fail } from '../store/database.ts';

export type SceneElement = Record<string, unknown> & { id: string; type: string };
export type SceneFile = { id: string; mimeType: string; dataURL: string; created: number };
export type SceneData = {
  type: 'excalidraw';
  version: 2;
  elements: SceneElement[];
  appState: { viewBackgroundColor: string };
  files: Record<string, SceneFile>;
};

// iframe, embeddable and magicframe are deliberately absent.
const types = new Set([
  'rectangle',
  'diamond',
  'ellipse',
  'line',
  'arrow',
  'freedraw',
  'text',
  'image',
  'frame',
]);
const fields = [
  'id',
  'type',
  'x',
  'y',
  'width',
  'height',
  'angle',
  'strokeColor',
  'backgroundColor',
  'fillStyle',
  'strokeWidth',
  'strokeStyle',
  'roughness',
  'opacity',
  'groupIds',
  'frameId',
  'index',
  'roundness',
  'seed',
  'version',
  'versionNonce',
  'boundElements',
  'updated',
  'link',
  'locked',
  'text',
  'fontSize',
  'fontFamily',
  'textAlign',
  'verticalAlign',
  'containerId',
  'originalText',
  'autoResize',
  'lineHeight',
  'baseline',
  'points',
  'lastCommittedPoint',
  'startBinding',
  'endBinding',
  'startArrowhead',
  'endArrowhead',
  'elbowed',
  'fixedSegments',
  'startIsSpecial',
  'endIsSpecial',
  'polygon',
  'pressures',
  'simulatePressure',
  'fileId',
  'status',
  'scale',
  'crop',
  'name',
];
const color = /^(#[0-9a-f]{3,8}|[a-z]{1,30}|(rgb|hsl)a?\([0-9.,%\s/]+\))$/i;
const magic: Record<string, (bytes: Buffer) => boolean> = {
  'image/png': (b) => b.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])),
  'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/webp': (b) => b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP',
};

function invalid(message: string): never {
  fail(422, 'scene', message);
}
function record(value: unknown, what: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(what + ' must be an object.');
  return value as Record<string, unknown>;
}
function finite(value: unknown): void {
  if (typeof value === 'number' && !Number.isFinite(value)) invalid('Scene numbers must be finite.');
  if (typeof value === 'string' && !value.isWellFormed()) invalid('Scene text must be valid Unicode.');
  if (value && typeof value === 'object') for (const child of Object.values(value)) finite(child);
}
function paint(value: unknown, fallback: string): string {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !color.test(value)) invalid('Use a plain color value.');
  return value;
}
function safeLink(value: unknown): string | null {
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value) || !URL.canParse(value)) return null;
  return new URL(value).href;
}

export function sanitizeElements(input: unknown): SceneElement[] {
  if (!Array.isArray(input)) invalid('Scene elements must be a list.');
  const ids = new Set<string>();
  const elements: SceneElement[] = [];
  for (const raw of input) {
    const source = record(raw, 'An element');
    if (source.isDeleted === true) continue;
    if (typeof source.type !== 'string' || !types.has(source.type)) invalid('Unsupported element type.');
    if (typeof source.id !== 'string' || !source.id || ids.has(source.id))
      invalid('Elements need unique IDs.');
    ids.add(source.id);
    const element: Record<string, unknown> = {};
    for (const key of fields) if (source[key] !== undefined) element[key] = source[key];
    for (const key of ['x', 'y', 'width', 'height'])
      if (typeof element[key] !== 'number') invalid('Elements need geometry.');
    finite(element);
    element.isDeleted = false;
    element.link = safeLink(element.link);
    for (const key of ['strokeColor', 'backgroundColor'])
      if (element[key] !== undefined) element[key] = paint(element[key], 'transparent');
    elements.push(element as SceneElement);
  }
  return elements;
}

export function sanitizeScene(input: unknown): SceneData {
  const scene = record(input, 'A scene');
  const elements = sanitizeElements(scene.elements);
  const appState = scene.appState === undefined ? {} : record(scene.appState, 'appState');
  const supplied = scene.files === undefined ? {} : record(scene.files, 'files');
  const files: [string, SceneFile][] = [];
  const seen = new Set<string>();
  for (const element of elements) {
    if (element.type !== 'image') continue;
    const id = element.fileId;
    if (typeof id !== 'string' || !Object.hasOwn(supplied, id))
      invalid('Each image needs its embedded file.');
    if (seen.has(id)) continue;
    seen.add(id);
    const file = record(supplied[id], 'An embedded file');
    const match =
      typeof file.dataURL === 'string'
        ? /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]*={0,2})$/.exec(file.dataURL)
        : null;
    const mimeType = match?.[1];
    if (
      !match ||
      !mimeType ||
      file.mimeType !== mimeType ||
      !magic[mimeType]!(Buffer.from(match[2]!.slice(0, 16), 'base64'))
    )
      invalid('Images must be embedded PNG, JPEG or WebP data.');
    const created = typeof file.created === 'number' && Number.isFinite(file.created) ? file.created : 0;
    files.push([id, { id, mimeType, dataURL: match[0], created }]);
  }
  return {
    type: 'excalidraw',
    version: 2,
    elements,
    appState: { viewBackgroundColor: paint(appState.viewBackgroundColor, '#ffffff') },
    files: Object.fromEntries(files),
  };
}
