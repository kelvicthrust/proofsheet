// Browser-only adapter. The large libraries load on first use.
import type { ComponentType } from 'react';
import type { BoardElement, SceneData } from './model.ts';

export type ExcalidrawModule = {
  Excalidraw: ComponentType<Record<string, unknown>>;
  convertToExcalidrawElements: (skeleton: unknown, options?: { regenerateIds: boolean }) => BoardElement[];
  exportToBlob: (input: Record<string, unknown>) => Promise<Blob>;
};
type BinaryFile = { id: string; mimeType: string; dataURL: string; created?: number };

export async function loadExcalidraw(): Promise<ExcalidrawModule> {
  // Without a local asset path the editor fetches fonts from a public CDN.
  (window as unknown as { EXCALIDRAW_ASSET_PATH?: string }).EXCALIDRAW_ASSET_PATH ??= '/excalidraw/';
  return (await import('@excalidraw/excalidraw')) as unknown as ExcalidrawModule;
}

// Labels and node shapes that would make Mermaid fetch something.
const external =
  /<\s*\/?\s*(img|image|script|iframe|object|embed|link|style|video|audio|source)\b|\burl\s*\(|@import|@\{[^}]*\b(img|icon)\s*:|!\[[^\]]*\]\(/i;
function check(source: string) {
  if (external.test(source))
    throw new Error('This diagram refers to external or active content, so it is shown as source only.');
}

// Mermaid is a shared singleton, so renders run one at a time.
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(task: () => Promise<T>): Promise<T> {
  const next = queue.then(task);
  queue = next.catch(() => {});
  return next;
}

// Unsupported diagram types arrive as SVG. The host stores raster images only.
async function raster(file: BinaryFile, width: number, height: number): Promise<BinaryFile> {
  if (file.mimeType !== 'image/svg+xml') return file;
  const image = new Image();
  image.src = file.dataURL;
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(width * 2);
  canvas.height = Math.ceil(height * 2);
  canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
  return { ...file, mimeType: 'image/png', dataURL: canvas.toDataURL('image/png') };
}

export type LocalLibraryItem = {
  ref: string;
  library: string;
  name: string;
  elements: BoardElement[];
};

/** F6.07: Parses `%% lavish-icon <node-id> <library-id>/<item name>` (or proofsheet-icon). */
export function parseIconDirectives(source: string): { nodeId: string; ref: string }[] {
  const out: { nodeId: string; ref: string }[] = [];
  for (const line of source.split(/\r?\n/)) {
    const m = /^\s*%%\s*(?:lavish|proofsheet)-icon\s+([A-Za-z0-9_.-]+)\s+([^\s/]+\/.+?)\s*$/i.exec(line);
    if (m) out.push({ nodeId: m[1]!, ref: m[2]! });
  }
  return out;
}

export function convertMermaid(source: string, libraryItems: LocalLibraryItem[] = []): Promise<SceneData> {
  return serial(async () => {
    check(source);
    const [{ parseMermaidToExcalidraw }, excalidraw] = await Promise.all([
      import('@excalidraw/mermaid-to-excalidraw'),
      loadExcalidraw(),
    ]);
    const parsed = await parseMermaidToExcalidraw(source);
    const directives = parseIconDirectives(source);
    const elements = [
      ...excalidraw.convertToExcalidrawElements(parsed.elements, { regenerateIds: directives.length === 0 }),
    ];
    // F6.07: overlay local library icon elements on named flowchart nodes when present.
    for (const directive of directives) {
      const item = libraryItems.find((entry) => entry.ref.toLowerCase() === directive.ref.toLowerCase());
      if (!item || !item.elements.length) continue;
      const target = elements.find(
        (el) => el.id === directive.nodeId || String(el.id).endsWith(`_${directive.nodeId}`),
      );
      if (!target || typeof target.x !== 'number' || typeof target.y !== 'number') continue;
      const baseX = target.x + Number(target.width ?? 0) - 24;
      const baseY = target.y - 12;
      const left = Math.min(...item.elements.map((e) => Number(e.x ?? 0)));
      const top = Math.min(...item.elements.map((e) => Number(e.y ?? 0)));
      for (const [idx, iconEl] of item.elements.entries()) {
        elements.push({
          ...iconEl,
          id: `icon-${directive.nodeId}-${idx}-${crypto.randomUUID().slice(0, 8)}`,
          x: baseX + Number(iconEl.x ?? 0) - left,
          y: baseY + Number(iconEl.y ?? 0) - top,
        });
      }
    }
    const files: Record<string, BinaryFile> = {};
    for (const file of Object.values((parsed.files ?? {}) as unknown as Record<string, BinaryFile>)) {
      const element = elements.find((e) => e.fileId === file.id);
      if (element)
        files[file.id] = {
          ...(await raster(file, Number(element.width), Number(element.height))),
          created: Date.now(),
        };
    }
    return { type: 'excalidraw', version: 2, elements, appState: { viewBackgroundColor: '#ffffff' }, files };
  });
}

/** Static preview for when no editable scene can be built. An img never runs script. */
export function previewMermaid(source: string): Promise<string> {
  return serial(async () => {
    check(source);
    const mermaid = (await import('mermaid')).default;
    mermaid.initialize({ startOnLoad: false, securityLevel: 'strict' });
    const { svg } = await mermaid.render(`board-preview-${crypto.randomUUID()}`, source);
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  });
}
