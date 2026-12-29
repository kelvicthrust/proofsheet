// Pure, dependency-free Markdown block & inline parser for Proofsheet prose.
// Produces a typed AST rendered strictly as React nodes (never innerHTML).

export type TableAlign = 'left' | 'center' | 'right' | null;

export type ListItem = {
  lines: string[];
  children: ListBlock[];
};

export type ListBlock = {
  kind: 'list';
  ordered: boolean;
  start: number;
  items: ListItem[];
};

export type MarkdownBlock =
  | { kind: 'code'; language: string; body: string }
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'hr' }
  | { kind: 'blockquote'; blocks: MarkdownBlock[] }
  | { kind: 'table'; headers: string[]; align: TableAlign[]; rows: string[][] }
  | ListBlock
  | { kind: 'paragraph'; lines: string[] };

export type InlineNode =
  | { kind: 'text'; value: string }
  | { kind: 'code'; value: string }
  | { kind: 'bold'; children: InlineNode[] }
  | { kind: 'em'; children: InlineNode[] }
  | { kind: 'link'; href: string; children: InlineNode[] };

const HEADING_RE = /^(#{1,6})\s+(.*)$/;
const HR_RE = /^\s{0,3}(?:-\s*){3,}$|^\s{0,3}(?:\*\s*){3,}$|^\s{0,3}(?:_\s*){3,}$/;
const FENCE_RE = /^(\s*)(`{3,}|~{3,})([^\n]*)$/;
const LIST_RE = /^(\s*)(?:([-*+])|(\d{1,9})\.)\s+(.*)$/;
const BLOCKQUOTE_RE = /^\s{0,3}>\s?(.*)$/;
const TABLE_SEP_CELL_RE = /^:?-{3,}:?$/;

function splitTableRow(line: string): string[] | null {
  const trimmed = line.trim();
  if (!trimmed.includes('|')) return null;
  let body = trimmed;
  if (body.startsWith('|')) body = body.slice(1);
  if (body.endsWith('|') && !body.endsWith('\\|')) body = body.slice(0, -1);
  const cells: string[] = [];
  let current = '';
  let inCode = false;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!;
    if (ch === '\\' && !inCode && body[i + 1] === '|') {
      current += '|';
      i++;
      continue;
    }
    if (ch === '`') {
      inCode = !inCode;
      current += ch;
      continue;
    }
    if (ch === '|' && !inCode) {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

function parseTableSeparator(line: string, expectedCols: number): TableAlign[] | null {
  const cells = splitTableRow(line);
  if (!cells || cells.length !== expectedCols || cells.length === 0) return null;
  const aligns: TableAlign[] = [];
  for (const cell of cells) {
    if (!TABLE_SEP_CELL_RE.test(cell)) return null;
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    aligns.push(left && right ? 'center' : right ? 'right' : left ? 'left' : null);
  }
  return aligns;
}

function isBlockStart(lines: string[], index: number): boolean {
  const line = lines[index]!;
  if (!line.trim()) return true;
  if (FENCE_RE.test(line) || HEADING_RE.test(line) || HR_RE.test(line) || BLOCKQUOTE_RE.test(line)) {
    return true;
  }
  if (LIST_RE.test(line)) return true;
  if (index + 1 < lines.length) {
    const header = splitTableRow(line);
    if (header && parseTableSeparator(lines[index + 1]!, header.length)) return true;
  }
  return false;
}

function parseList(
  lines: string[],
  startIndex: number,
  baseIndent: number,
  ordered: boolean,
): { block: ListBlock; next: number } {
  const firstMatch = LIST_RE.exec(lines[startIndex]!)!;
  const startNum = ordered ? Number(firstMatch[3] ?? '1') : 1;
  const items: ListItem[] = [];
  let i = startIndex;

  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      // Look ahead past blank lines to see if this list continues at the same indent & kind.
      let look = i + 1;
      while (look < lines.length && !lines[look]!.trim()) look++;
      if (look >= lines.length) break;
      const nextMatch = LIST_RE.exec(lines[look]!);
      if (nextMatch && nextMatch[1]!.length === baseIndent && Boolean(nextMatch[3]) === ordered) {
        i = look;
        continue;
      }
      break;
    }

    const match = LIST_RE.exec(line);
    if (!match) break;
    const indent = match[1]!.length;
    const isOrdered = Boolean(match[3]);
    if (indent < baseIndent) break;
    if (indent === baseIndent && isOrdered !== ordered) break;
    if (indent > baseIndent) {
      // Nested list belonging to the previous item (if any).
      const prev = items[items.length - 1];
      if (!prev) break;
      const nested = parseList(lines, i, indent, isOrdered);
      prev.children.push(nested.block);
      i = nested.next;
      continue;
    }

    const item: ListItem = { lines: [match[4]!], children: [] };
    items.push(item);
    i++;

    // Collect nested lists or indented continuation lines for this item.
    while (i < lines.length) {
      const nextLine = lines[i]!;
      if (!nextLine.trim()) break;
      const subMatch = LIST_RE.exec(nextLine);
      if (subMatch) {
        const subIndent = subMatch[1]!.length;
        if (subIndent > baseIndent) {
          const nested = parseList(lines, i, subIndent, Boolean(subMatch[3]));
          item.children.push(nested.block);
          i = nested.next;
          continue;
        }
        break;
      }
      if (
        FENCE_RE.test(nextLine) ||
        HEADING_RE.test(nextLine) ||
        HR_RE.test(nextLine) ||
        BLOCKQUOTE_RE.test(nextLine)
      ) {
        break;
      }
      // Check if a GFM table starts here.
      if (i + 1 < lines.length) {
        const maybeHeader = splitTableRow(nextLine);
        if (maybeHeader && parseTableSeparator(lines[i + 1]!, maybeHeader.length)) break;
      }
      const leadingSpaces = nextLine.match(/^(\s*)/)![1]!.length;
      if (leadingSpaces > baseIndent) {
        item.lines.push(nextLine.trim());
        i++;
        continue;
      }
      break;
    }
  }

  return { block: { kind: 'list', ordered, start: startNum, items }, next: i };
}

export function parseMarkdown(source: string): MarkdownBlock[] {
  const lines = source.replaceAll('\r\n', '\n').split('\n');
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i++;
      continue;
    }

    // Fenced code block
    const fence = FENCE_RE.exec(line);
    if (fence) {
      const marker = fence[2]!;
      const closeRe = new RegExp(`^\\s*${marker[0]}{${marker.length},}\\s*$`);
      const language = fence[3]!.trim();
      const bodyLines: string[] = [];
      i++;
      while (i < lines.length && !closeRe.test(lines[i]!)) {
        bodyLines.push(lines[i]!);
        i++;
      }
      if (i < lines.length) i++;
      blocks.push({ kind: 'code', language, body: bodyLines.join('\n') });
      continue;
    }

    // Heading
    const heading = HEADING_RE.exec(line);
    if (heading) {
      blocks.push({ kind: 'heading', level: heading[1]!.length, text: heading[2]!.trim() });
      i++;
      continue;
    }

    // Horizontal rule
    if (HR_RE.test(line)) {
      blocks.push({ kind: 'hr' });
      i++;
      continue;
    }

    // Blockquote
    if (BLOCKQUOTE_RE.test(line)) {
      const quoted: string[] = [];
      while (i < lines.length) {
        const q = BLOCKQUOTE_RE.exec(lines[i]!);
        if (!q) break;
        quoted.push(q[1]!);
        i++;
      }
      blocks.push({ kind: 'blockquote', blocks: parseMarkdown(quoted.join('\n')) });
      continue;
    }

    // GFM pipe table
    if (i + 1 < lines.length) {
      const headers = splitTableRow(line);
      const align = headers ? parseTableSeparator(lines[i + 1]!, headers.length) : null;
      if (headers && align) {
        i += 2;
        const rows: string[][] = [];
        while (i < lines.length && lines[i]!.trim()) {
          const row = splitTableRow(lines[i]!);
          if (!row) break;
          // Normalize row length to match header columns.
          const normalized = headers.map((_, col) => row[col] ?? '');
          rows.push(normalized);
          i++;
        }
        blocks.push({ kind: 'table', headers, align, rows });
        continue;
      }
    }

    // List (ordered or unordered, supporting nested mixed sublists)
    const listMatch = LIST_RE.exec(line);
    if (listMatch) {
      const parsed = parseList(lines, i, listMatch[1]!.length, Boolean(listMatch[3]));
      blocks.push(parsed.block);
      i = parsed.next;
      continue;
    }

    // Paragraph (stop cleanly at any block boundary)
    const para: string[] = [line];
    i++;
    while (i < lines.length && !isBlockStart(lines, i)) {
      para.push(lines[i]!);
      i++;
    }
    blocks.push({ kind: 'paragraph', lines: para });
  }

  return blocks;
}

function findMatching(text: string, from: number, marker: string): number {
  let i = from;
  while (i < text.length) {
    if (text[i] === '`') {
      const endCode = text.indexOf('`', i + 1);
      if (endCode !== -1) {
        i = endCode + 1;
        continue;
      }
    }
    if (text.startsWith(marker, i)) return i;
    i++;
  }
  return -1;
}

export function parseInline(text: string, depth = 0): InlineNode[] {
  if (!text) return [];
  if (depth > 4) return [{ kind: 'text', value: text }];
  const nodes: InlineNode[] = [];
  let buf = '';
  const flush = () => {
    if (buf) {
      nodes.push({ kind: 'text', value: buf });
      buf = '';
    }
  };

  let i = 0;
  while (i < text.length) {
    // Inline code span
    if (text[i] === '`') {
      const end = text.indexOf('`', i + 1);
      if (end > i + 1) {
        flush();
        nodes.push({ kind: 'code', value: text.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }

    // Bold (**...**), supporting nested inline code/em inside
    if (text[i] === '*' && text[i + 1] === '*') {
      const end = findMatching(text, i + 2, '**');
      if (end > i + 2) {
        flush();
        nodes.push({ kind: 'bold', children: parseInline(text.slice(i + 2, end), depth + 1) });
        i = end + 2;
        continue;
      }
    }

    // Italic (*...*)
    if (text[i] === '*' && text[i + 1] !== '*' && text[i + 1] !== ' ') {
      const end = findMatching(text, i + 1, '*');
      if (end > i + 1 && text[end - 1] !== ' ' && text[end + 1] !== '*') {
        flush();
        nodes.push({ kind: 'em', children: parseInline(text.slice(i + 1, end), depth + 1) });
        i = end + 1;
        continue;
      }
    }

    // Italic (_..._) bounded by non-word chars so snake_case stays literal
    if (
      text[i] === '_' &&
      text[i + 1] !== '_' &&
      text[i + 1] !== ' ' &&
      (i === 0 || !/\w/.test(text[i - 1]!))
    ) {
      const end = findMatching(text, i + 1, '_');
      if (end > i + 1 && text[end - 1] !== ' ' && (end + 1 >= text.length || !/\w/.test(text[end + 1]!))) {
        flush();
        nodes.push({ kind: 'em', children: parseInline(text.slice(i + 1, end), depth + 1) });
        i = end + 1;
        continue;
      }
    }

    // Safe HTTP(S) links: [label](https://...)
    if (text[i] === '[') {
      const closeBracket = text.indexOf(']', i + 1);
      if (closeBracket > i + 1 && text[closeBracket + 1] === '(') {
        const closeParen = text.indexOf(')', closeBracket + 2);
        if (closeParen > closeBracket + 2) {
          const href = text.slice(closeBracket + 2, closeParen);
          if (/^https?:\/\/[^\s)]+$/.test(href)) {
            flush();
            nodes.push({
              kind: 'link',
              href,
              children: parseInline(text.slice(i + 1, closeBracket), depth + 1),
            });
            i = closeParen + 1;
            continue;
          }
        }
      }
    }

    buf += text[i]!;
    i++;
  }

  flush();
  return nodes;
}
