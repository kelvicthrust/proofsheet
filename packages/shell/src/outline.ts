// Pure text clipping (Unicode scalar safe), head title normalization (F1.04),
// and redacted DOM outline extraction (F3.07 / F7.04).

/** Clips text by Unicode scalar values so emoji/surrogate pairs are never split. */
export function clipScalar(text: string, max: number): string {
  const chars = [...text];
  return chars.length <= max ? text : chars.slice(0, max).join('');
}

/** Normalizes control characters and whitespace and caps at 120 code points (F1.04). */
export function normalizeTitle(raw: string): string {
  const clean = raw
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return clipScalar(clean, 120);
}

const EXCLUDED_SELECTOR =
  '.old,.vh,button.tag,button.pin,span.new,[popover],#side,#nav,#composer,#outbox,#diag-inbox,#pick';

export type OutlineNode = {
  uid: number;
  depth: number;
  tag: string;
  text: string;
};

/** Walks an authored DOM root through depth 6 with up to 80 code points per node, excluding review UI. */
export function domOutline(root: Element, maxDepth = 6, maxChars = 80): string {
  let uid = 0;
  const lines: string[] = [];

  function ownText(el: Element): string {
    let acc = '';
    for (const child of el.childNodes) {
      if (child.nodeType === 3) acc += child.textContent ?? '';
    }
    return clipScalar(acc.replace(/\s+/g, ' ').trim(), maxChars);
  }

  function walk(el: Element, depth: number) {
    if (depth > maxDepth) return;
    if (depth > 0 && el.matches(EXCLUDED_SELECTOR)) return;
    const id = ++uid;
    const tag = el.localName;
    const text = ownText(el);
    const indent = '  '.repeat(depth);
    lines.push(`${indent}uid=${id} ${tag}${text ? ` ${JSON.stringify(text)}` : ''}`);
    if (depth === maxDepth) return;
    for (const child of el.children) walk(child, depth + 1);
  }

  walk(root, 0);
  return lines.join('\n');
}
