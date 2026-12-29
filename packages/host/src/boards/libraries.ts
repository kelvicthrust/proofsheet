// Local .excalidrawlib catalog. Reads only regular files in one directory and never downloads.
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { validateLibraryCatalog } from '../../../contracts/src/index.ts';
import { sanitizeElements, type SceneElement } from './scene.ts';

const fileLimit = 10 * 1024 * 1024,
  totalLimit = 25 * 1024 * 1024,
  itemLimit = 5000;

export type LibraryItem = { ref: string; library: string; name: string; elements: SceneElement[] };
export type Catalog = {
  libraries: { id: string; count: number }[];
  items: LibraryItem[];
  skipped: { file: string; reason: string }[];
};

export function catalog(directory: string): Catalog {
  const result: Catalog = { libraries: [], items: [], skipped: [] };
  let names: string[];
  try {
    names = readdirSync(directory)
      .filter((n) => n.endsWith('.excalidrawlib'))
      .sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return result;
    throw error;
  }
  let total = 0;
  for (const file of names) {
    const skip = (reason: string) => {
      result.skipped.push({ file, reason });
    };
    try {
      const path = join(directory, file);
      const info = lstatSync(path);
      if (!info.isFile()) {
        skip('Not a regular file.');
        continue;
      }
      if (info.size > fileLimit) {
        skip('Larger than 10 MiB.');
        continue;
      }
      if (total + info.size > totalLimit) {
        skip('Libraries exceed 25 MiB combined.');
        continue;
      }
      const data = JSON.parse(readFileSync(path, 'utf8')) as {
        type?: unknown;
        library?: unknown;
        libraryItems?: unknown;
      };
      const entries = data?.libraryItems ?? data?.library;
      if (data?.type !== 'excalidrawlib' || !Array.isArray(entries)) {
        skip('Not an Excalidraw library.');
        continue;
      }
      const id = file.slice(0, -'.excalidrawlib'.length);
      // Version 1 entries are element lists; version 2 entries are named objects.
      const items = entries.map((entry: unknown, index): LibraryItem => {
        const named = Array.isArray(entry)
          ? { elements: entry }
          : (entry as { name?: unknown; elements?: unknown });
        const name =
          'name' in named && typeof named.name === 'string' && named.name.trim()
            ? named.name.trim()
            : `item-${index + 1}`;
        return { ref: `${id}/${name}`, library: id, name, elements: sanitizeElements(named.elements) };
      });
      if (result.items.length + items.length > itemLimit) {
        skip('Libraries exceed 5,000 items.');
        continue;
      }
      const library = { id, count: items.length };
      validateLibraryCatalog({ libraries: [library], items, skipped: [] });
      total += info.size;
      result.items.push(...items);
      result.libraries.push(library);
    } catch {
      skip('Unreadable or contains unsupported content.');
    }
  }
  return result;
}

/** Every term must match, ignoring case. `more` counts matches beyond the page. */
export function searchLibraries(
  items: LibraryItem[],
  query: { library?: string; search?: string; limit?: number } = {},
) {
  const terms = (query.search ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  const found = items.filter(
    (item) =>
      (!query.library || item.library === query.library) &&
      terms.every((term) => item.ref.toLowerCase().includes(term)),
  );
  const limit = query.limit ?? 50;
  return { refs: found.slice(0, limit).map((item) => item.ref), more: Math.max(0, found.length - limit) };
}

export type IconDirective = { nodeId: string; ref: string };

/** F6.07: Parses `%% lavish-icon <node-id> <library-id>/<item name>` (or proofsheet-icon). */
export function parseIconDirectives(mermaidSource: string): IconDirective[] {
  const directives: IconDirective[] = [];
  for (const line of mermaidSource.split(/\r?\n/)) {
    const match = /^\s*%%\s*(?:lavish|proofsheet)-icon\s+([A-Za-z0-9_.-]+)\s+([^\s/]+\/.+?)\s*$/i.exec(line);
    if (match) directives.push({ nodeId: match[1]!, ref: match[2]! });
  }
  return directives;
}
