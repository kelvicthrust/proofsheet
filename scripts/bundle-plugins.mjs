import { relative, sep } from 'node:path';

export const ALLOWED_MERMAID_DIAGRAM_CHUNKS = [
  'flowDiagram-',
  'sequenceDiagram-',
  'classDiagram-v2-',
  'classDiagram-',
  'erDiagram-',
  'stateDiagram-v2-',
  'stateDiagram-',
  'ganttDiagram-',
  'timeline-definition-',
  'quadrantDiagram-',
  'xychartDiagram-',
  'c4Diagram-',
  'blockDiagram-',
  'journeyDiagram-',
  'sankeyDiagram-',
];

export const PRUNED_MERMAID_LAYOUT_CHUNKS = ['cose-bilkent-', 'swimlanes-'];

export const SUPPORTED_MERMAID_DIAGRAMS_LABEL =
  'flowchart, sequence, class, er, state, gantt, timeline, quadrant, xychart, c4, block, journey, and sankey';

export const ALLOWED_EXCALIDRAW_LOCALE_CHUNKS = ['en-', 'percentages-'];

const SORTED_ALLOWED_PREFIXES = [...ALLOWED_MERMAID_DIAGRAM_CHUNKS].sort((a, b) => b.length - a.length);
const EXCLUDED_EXCALIDRAW_FONT_DIRS = new Set(['Xiaolai', 'Assistant']);

const XIAOLAI_META_RE =
  /(\[[A-Za-z0-9_$]+(?:\.Xiaolai|\["Xiaolai"\])\]:\{metrics:\{[^}]+\},)(fallback:!0\})/g;
const XIAOLAI_URI_RE = /(["'])\.\/fonts\/Xiaolai\/[^"']+\.woff2\1/g;
const CDN_FALLBACK_RE =
  /return ([A-Za-z0-9_$]+)\.push\(new URL\(([A-Za-z0-9_$]+),([A-Za-z0-9_$]+)\.ASSETS_FALLBACK_URL\)\),\1/g;

const VIRTUAL_PRUNED_MERMAID = '\0proofsheet:pruned-mermaid';
const VIRTUAL_PRUNED_LAYOUT = '\0proofsheet:pruned-mermaid-layout';
const VIRTUAL_KATEX_STUB = '\0proofsheet:math-fallback';
const VIRTUAL_LOCALE_STUB = '\0proofsheet:excalidraw-locale-fallback';

export function shouldCopyExcalidrawFont(fontsRoot, sourcePath) {
  const rel = relative(fontsRoot, sourcePath);
  if (!rel) return true;
  return !rel.split(sep).some((segment) => EXCLUDED_EXCALIDRAW_FONT_DIRS.has(segment));
}

export function stripXiaolaiFontMetadata(code) {
  let metadataReplaced = false;
  let cdnFallbackGuarded = false;
  let uriCount = 0;

  const withLocalMeta = code.replace(XIAOLAI_META_RE, (_match, head, tail) => {
    metadataReplaced = true;
    return `${head}local:!0,${tail}`;
  });

  const withoutUnconditionalCdn = withLocalMeta.replace(CDN_FALLBACK_RE, (_match, list, uri, owner) => {
    cdnFallbackGuarded = true;
    return `return ${list}.length||${list}.push(new URL(${uri},${owner}.ASSETS_FALLBACK_URL)),${list}`;
  });

  const transformed = withoutUnconditionalCdn.replace(XIAOLAI_URI_RE, (_match, quote) => {
    uriCount += 1;
    return `${quote}local:${quote}`;
  });

  return { code: transformed, metadataReplaced, cdnFallbackGuarded, uriCount };
}

export function stripExcalidrawXiaolaiPlugin() {
  let sawMetadata = false;
  let sawCdnFallback = false;
  let totalUrisReplaced = 0;

  return {
    name: 'proofsheet-strip-excalidraw-xiaolai',
    enforce: 'pre',
    transform(code, id) {
      const normalized = id.replaceAll('\\', '/');
      if (!normalized.includes('/@excalidraw/excalidraw/') || !code.includes('./fonts/Xiaolai/')) {
        return null;
      }
      const result = stripXiaolaiFontMetadata(code);
      if (result.metadataReplaced) sawMetadata = true;
      if (result.cdnFallbackGuarded) sawCdnFallback = true;
      totalUrisReplaced += result.uriCount;
      return { code: result.code, map: null };
    },
    buildEnd(error) {
      if (error) return;
      if (!sawMetadata || !sawCdnFallback || totalUrisReplaced === 0) {
        throw new Error(
          `Expected to strip Excalidraw Xiaolai font registration and CDN fallback during build (metadata=${sawMetadata}, cdnFallback=${sawCdnFallback}, uris=${totalUrisReplaced}).`,
        );
      }
    },
  };
}

export function isAllowedExcalidrawLocaleChunk(fileName) {
  return ALLOWED_EXCALIDRAW_LOCALE_CHUNKS.some((prefix) => fileName.startsWith(prefix));
}

export function pruneExcalidrawLocalesPlugin() {
  const matchedAllowed = new Set();
  const prunedLocales = new Set();

  return {
    name: 'proofsheet-prune-excalidraw-locales',
    enforce: 'pre',
    resolveId(source, importer) {
      const normalizedImporter = importer?.replaceAll('\\', '/') ?? '';
      if (
        normalizedImporter.includes('/@excalidraw/excalidraw/') &&
        source.startsWith('./locales/') &&
        source.endsWith('.js')
      ) {
        const fileName = source.slice('./locales/'.length);
        const matched = ALLOWED_EXCALIDRAW_LOCALE_CHUNKS.find((prefix) => fileName.startsWith(prefix));
        if (matched) {
          matchedAllowed.add(matched);
          return null;
        }
        prunedLocales.add(fileName);
        return VIRTUAL_LOCALE_STUB;
      }
      return null;
    },
    load(id) {
      if (id === VIRTUAL_LOCALE_STUB) {
        return 'export default {};';
      }
      return null;
    },
    buildEnd(error) {
      if (error) return;
      const missing = ALLOWED_EXCALIDRAW_LOCALE_CHUNKS.filter((prefix) => !matchedAllowed.has(prefix));
      if (missing.length > 0) {
        throw new Error(
          `Expected Excalidraw locale chunks were not resolved during build: ${missing.join(', ')}`,
        );
      }
      if (prunedLocales.size === 0) {
        throw new Error(
          'Expected non-English Excalidraw locale chunks to be pruned during build, but none matched.',
        );
      }
    },
  };
}

export function isAllowedMermaidChunk(fileName) {
  return SORTED_ALLOWED_PREFIXES.some((prefix) => fileName.startsWith(prefix));
}

export function pruneMermaidBundlePlugin() {
  const matchedPrefixes = new Set();
  const prunedChunks = new Set();
  const prunedLayouts = new Set();
  let stubbedKatex = false;

  return {
    name: 'proofsheet-prune-mermaid-bundle',
    enforce: 'pre',
    resolveId(source, importer) {
      const normalizedImporter = importer?.replaceAll('\\', '/') ?? '';
      if (source === 'katex' && normalizedImporter.includes('/mermaid/')) {
        stubbedKatex = true;
        return VIRTUAL_KATEX_STUB;
      }
      if (normalizedImporter.includes('/mermaid/dist/chunks/mermaid.core/') && source.startsWith('./')) {
        const fileName = source.slice(2);
        const layoutPrefix = PRUNED_MERMAID_LAYOUT_CHUNKS.find((prefix) => fileName.startsWith(prefix));
        if (layoutPrefix) {
          prunedLayouts.add(layoutPrefix);
          return VIRTUAL_PRUNED_LAYOUT;
        }
      }
      if (
        normalizedImporter.endsWith('/mermaid/dist/mermaid.core.mjs') &&
        source.startsWith('./chunks/mermaid.core/')
      ) {
        const fileName = source.slice('./chunks/mermaid.core/'.length);
        if (fileName.startsWith('chunk-')) return null;
        const matched = SORTED_ALLOWED_PREFIXES.find((prefix) => fileName.startsWith(prefix));
        if (matched) {
          matchedPrefixes.add(matched);
          return null;
        }
        prunedChunks.add(fileName);
        return VIRTUAL_PRUNED_MERMAID;
      }
      return null;
    },
    load(id) {
      if (id === VIRTUAL_KATEX_STUB) {
        return [
          'const ESCAPE = { "&": "&amp;", "<": "&lt;", ">": "&gt;", \'"\': "&quot;", "\'": "&#39;" };',
          'export default {',
          '  renderToString(expression) {',
          '    return String(expression ?? "").replace(/[&<>"\']/g, (ch) => ESCAPE[ch]);',
          '  },',
          '};',
        ].join('\n');
      }
      if (id === VIRTUAL_PRUNED_LAYOUT) {
        return [
          'export function render() {',
          '  throw new Error("This Mermaid layout algorithm is not bundled in Proofsheet.");',
          '}',
        ].join('\n');
      }
      if (id === VIRTUAL_PRUNED_MERMAID) {
        const msg = JSON.stringify(
          `This Mermaid diagram type is not bundled in Proofsheet. Supported types: ${SUPPORTED_MERMAID_DIAGRAMS_LABEL}.`,
        );
        return [
          'export const diagram = {',
          '  db: { clear() {} },',
          '  renderer: { draw() {} },',
          `  parser: { parse() { throw new Error(${msg}); } },`,
          '};',
        ].join('\n');
      }
      return null;
    },
    buildEnd(error) {
      if (error) return;
      const missing = ALLOWED_MERMAID_DIAGRAM_CHUNKS.filter((prefix) => !matchedPrefixes.has(prefix));
      if (missing.length > 0) {
        throw new Error(
          `Expected Mermaid diagram chunks were not resolved during build: ${missing.join(', ')}`,
        );
      }
      const missingLayouts = PRUNED_MERMAID_LAYOUT_CHUNKS.filter((prefix) => !prunedLayouts.has(prefix));
      if (missingLayouts.length > 0) {
        throw new Error(
          `Expected unused Mermaid layout chunks were not pruned during build: ${missingLayouts.join(', ')}`,
        );
      }
      if (prunedChunks.size === 0) {
        throw new Error(
          'Expected unused Mermaid diagram chunks to be pruned during build, but none matched.',
        );
      }
      if (!stubbedKatex) {
        throw new Error('Expected Mermaid KaTeX import to be stubbed during build, but it was not resolved.');
      }
    },
  };
}
