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

const EXCALIFONT_CHAR_WIDTH = 0.68;
const EXCALIFONT_LINE_HEIGHT = 1.38;
const BOX_PAD_X = 32;
const BOX_PAD_Y = 20;

function measureText(text: string, fontSize: number) {
  const lines = text.split(/\r?\n/);
  const longest = Math.max(1, ...lines.map((line) => [...line].length));
  return {
    width: Math.ceil(longest * fontSize * EXCALIFONT_CHAR_WIDTH),
    height: Math.ceil(lines.length * fontSize * EXCALIFONT_LINE_HEIGHT),
  };
}

/**
 * Expands Mermaid-generated Excalidraw containers (nodes and subgraph frames)
 * whose Mermaid-measured widths are narrower than Excalidraw's hand-drawn font.
 */
export function fitTextBoxes(elements: readonly BoardElement[]): BoardElement[] {
  const next = elements.map((el) => ({ ...el }));
  const byId = new Map(next.map((el) => [el.id, el]));

  for (const el of next) {
    if (el.type !== 'text' || typeof el.text !== 'string' || !el.text.trim()) continue;
    const fontSize = typeof el.fontSize === 'number' && el.fontSize > 0 ? el.fontSize : 16;
    const needed = measureText(el.text, fontSize);

    if (typeof el.containerId === 'string') {
      const box = byId.get(el.containerId);
      // Arrow labels also have a container. Moving its origin shifts the entire route.
      if (!box || !['rectangle', 'ellipse', 'diamond'].includes(box.type)) continue;
      if (typeof box.x === 'number' && typeof box.y === 'number' && typeof box.width === 'number') {
        const minW = needed.width + BOX_PAD_X;
        const minH = needed.height + BOX_PAD_Y;
        if (box.width < minW) {
          const delta = minW - box.width;
          box.x = box.x - delta / 2;
          box.width = minW;
        }
        if (typeof box.height === 'number' && box.height < minH) {
          const delta = minH - box.height;
          box.y = box.y - delta / 2;
          box.height = minH;
        }
        if (typeof el.width === 'number' && el.width < needed.width) {
          const delta = needed.width - el.width;
          if (typeof el.x === 'number') el.x = el.x - delta / 2;
          el.width = needed.width;
        }
        if (typeof el.height === 'number' && el.height < needed.height) {
          el.height = needed.height;
        }
      }
      continue;
    }

    // Subgraph / free text labels: widen text box and any directly enclosing frame.
    if (typeof el.width === 'number' && el.width < needed.width) {
      const delta = needed.width - el.width;
      if (typeof el.x === 'number') el.x = el.x - delta / 2;
      el.width = needed.width;
    }
    if (typeof el.x === 'number' && typeof el.y === 'number' && typeof el.width === 'number') {
      const left = el.x;
      const right = el.x + el.width;
      for (const frame of next) {
        if (
          frame.type !== 'rectangle' ||
          typeof frame.x !== 'number' ||
          typeof frame.y !== 'number' ||
          typeof frame.width !== 'number' ||
          typeof frame.height !== 'number'
        )
          continue;
        const withinY = el.y >= frame.y - 16 && el.y <= frame.y + 40;
        const overlapsX = right >= frame.x && left <= frame.x + frame.width;
        if (withinY && overlapsX) {
          const wantLeft = Math.min(frame.x, left - BOX_PAD_X / 2);
          const wantRight = Math.max(frame.x + frame.width, right + BOX_PAD_X / 2);
          frame.x = wantLeft;
          frame.width = wantRight - wantLeft;
        }
      }
    }
  }
  return next;
}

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
    const parsed = await parseMermaidToExcalidraw(source, { themeVariables: { fontSize: '15px' } });
    const directives = parseIconDirectives(source);
    const elements = fitTextBoxes(
      excalidraw.convertToExcalidrawElements(parsed.elements, { regenerateIds: directives.length === 0 }),
    );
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

/** Crisp static SVG render of Mermaid source. Rendered inside an img, so it never runs script. */
export function previewMermaid(source: string): Promise<string> {
  return serial(async () => {
    check(source);
    const mermaid = (await import('mermaid')).default;
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      theme: 'base',
      flowchart: { htmlLabels: false, padding: 14, nodeSpacing: 40, rankSpacing: 52 },
      themeVariables: {
        fontFamily: 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", sans-serif',
        fontSize: '14px',
        primaryColor: '#f5f7fc',
        primaryBorderColor: '#96a2b9',
        primaryTextColor: '#141a2b',
        lineColor: '#4c5770',
        secondaryColor: '#eff2f6',
        tertiaryColor: '#fdfdfe',
        clusterBkg: '#f8f9fc',
        clusterBorder: '#c3cbd7',
        edgeLabelBackground: '#ffffff',
      },
    });
    const { svg } = await mermaid.render(`board-preview-${crypto.randomUUID()}`, source);
    // Mermaid returns HTML markup. An img needs well-formed XML, so a bare <br> in a label would break it.
    const root = new DOMParser().parseFromString(svg, 'text/html').querySelector('svg');
    if (!root) throw new Error('Mermaid returned no diagram.');
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(root))}`;
  });
}
