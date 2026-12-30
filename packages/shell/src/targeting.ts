// What a click in the document annotates. Hover, click, placement and the open-note marker all resolve here,
// so the element that lights up is always the element the note is anchored to.
import type { Block } from '../../contracts/src/index.ts';
import type { Anchor } from './drafts.ts';

export type Target = { anchor: Anchor; where: string; quote: string };

// Question labels and revision badges can change without changing the passage.
const chrome = 'button.tag, button.pin, span.new';
const units = 'td, th, caption, li, p, pre, h2, h3, h4, h5, h6';
const refined: Block['kind'][] = ['prose', 'list', 'steps', 'decision', 'table', 'comparison'];
const labels: Record<string, string> = {
  TD: 'Table cell',
  TH: 'Table header',
  CAPTION: 'Table caption',
  LI: 'List item',
  PRE: 'Code',
};
const MAX_QUOTE = 65_536;

const elementOf = (node: Node) => (node instanceof Element ? node : node.parentElement);
const blockOf = (node: Node) => elementOf(node)?.closest<HTMLElement>('[data-block]') ?? null;

function rangeText(range: Range): string {
  const fragment = range.cloneContents();
  fragment.querySelectorAll(chrome).forEach((node) => node.remove());
  return fragment.textContent ?? '';
}
function contents(node: Node): Range {
  const range = document.createRange();
  range.selectNodeContents(node);
  return range;
}

/** The smallest annotatable element under the pointer: a cell, list item or paragraph, else its block. */
export function aim(target: Element, blocks: Block[]): HTMLElement | null {
  if (target.closest('button,a,input,summary,.shot')) return null;
  const block = blockOf(target);
  if (!block) return null;
  const kind = blocks.find((b) => b.id === block.dataset.block)?.kind;
  if (!kind || !refined.includes(kind)) return block;
  const unit = target.closest<HTMLElement>(units);
  if (!unit || !block.contains(unit)) return block;
  const text = rangeText(contents(unit));
  if (!text.trim() || text.length > MAX_QUOTE) return block;
  if (unit.matches('td[data-row]')) return unit;
  // A block that is one paragraph keeps the simpler whole-block anchor.
  return text === rangeText(contents(block)) ? block : unit;
}

/** The anchor for an element returned by aim. */
export function elementTarget(element: HTMLElement): Target | null {
  const { block, row, column } = element.dataset;
  if (block) {
    return {
      anchor: { block, kind: 'block' } as Anchor,
      where: 'Passage',
      quote: rangeText(contents(element)),
    };
  }
  const where = labels[element.tagName] ?? (/^H\d$/.test(element.tagName) ? 'Heading' : 'Passage');
  if (row) {
    const quote = element.textContent!;
    const id = blockOf(element)!.dataset.block!;
    return {
      anchor: { block: id, kind: 'cell', row, column: Number(column), quote } as Anchor,
      where,
      quote,
    };
  }
  const target = rangeTarget(contents(element));
  return target && { ...target, where };
}

/** One-based Unicode scalar offsets within the block's rendered text, end exclusive. */
export function rangeTarget(range: Range): Target | null {
  const block = blockOf(range.startContainer);
  if (!block || block !== blockOf(range.endContainer) || !range.toString().trim()) return null;
  if ([range.startContainer, range.endContainer].some((node) => elementOf(node)?.closest(chrome)))
    return null;
  const before = contents(block);
  before.setEnd(range.startContainer, range.startOffset);
  const rest = contents(block);
  rest.setStart(range.endContainer, range.endOffset);
  const quote = rangeText(range);
  if (!quote.trim()) return null;
  const prefix = rangeText(before);
  const start = [...prefix].length + 1;
  const context = {
    before: [...prefix].slice(-60).join(''),
    after: [...rangeText(rest)].slice(0, 60).join(''),
  };
  return {
    anchor: {
      block: block.dataset.block!,
      kind: 'range',
      start,
      end: start + [...quote].length,
      quote,
      ...(context.before ? { before: context.before } : {}),
      ...(context.after ? { after: context.after } : {}),
    } as Anchor,
    where: 'Selected text',
    quote,
  };
}

/** Finds what an anchor points at: an element, or a range when only part of an element was selected. */
export function locate(anchor: Anchor): HTMLElement | Range | null {
  const block = document.getElementById(`block-${anchor.block}`);
  if (!block) return null;
  if (anchor.kind === 'cell') {
    const cells = block.querySelectorAll<HTMLElement>('td[data-row]');
    return (
      [...cells].find((c) => c.dataset.row === anchor.row && Number(c.dataset.column) === anchor.column) ??
      block
    );
  }
  if (anchor.kind !== 'range') return block;

  const range = document.createRange();
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  let seen = 0;
  let started = false;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (elementOf(node)!.closest(chrome)) continue;
    const scalars = [...node.nodeValue!];
    const offset = (scalar: number) => scalars.slice(0, scalar - 1 - seen).join('').length;
    if (!started && anchor.start <= seen + scalars.length) {
      range.setStart(node, offset(anchor.start));
      started = true;
    }
    if (started && anchor.end - 1 <= seen + scalars.length) {
      range.setEnd(node, offset(anchor.end));
      const unit = elementOf(range.commonAncestorContainer)!.closest<HTMLElement>(units);
      const whole = unit && block.contains(unit) && rangeText(contents(unit)) === anchor.quote;
      return whole ? unit : range;
    }
    seen += scalars.length;
  }
  return block;
}

/** Marks the target of the open note until the returned function runs. */
export function markPicked(target: HTMLElement | Range): () => void {
  if (target instanceof HTMLElement) {
    target.dataset.picked = '';
    return () => delete target.dataset.picked;
  }
  // Older browsers without custom highlights still show the quote in the note.
  if (!('highlights' in CSS)) return () => {};
  CSS.highlights.set('picked', new Highlight(target));
  return () => CSS.highlights.delete('picked');
}
