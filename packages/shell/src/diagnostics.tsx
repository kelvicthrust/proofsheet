// F5: layout detector, first-check gate and warning inbox. Only the document surface is inspected,
// so nothing this panel draws can change the next result.
import { useEffect, useRef, useState } from 'react';
import type { Report, State } from '../../contracts/src/index.ts';
import './diagnostics.css';

type Finding = Report['findings'][number];
type Issue = State['issues'][number];

const SETTLE = 180;
const WAIT_BUDGET = 2000;
const MOTION_BUDGET = 4000;
const SAMPLE_GAP = 120;
const BOOT_GUARD = 12_000;
const PER_CHECK = 200;
const PER_REQUEST = 50;

const CONTROLS = 'button,a[href],input,select,textarea,summary,video,audio';
const REPLACED = 'img,video,canvas,svg';
// Status banners and visually hidden or decorative content are not authored layout.
const IGNORED = '.old,.vh,[aria-hidden="true"],details:not([open]) > :not(summary)';

const viewportClass = (): Report['viewport'] =>
  innerWidth <= 640 ? 'mobile' : innerWidth <= 1024 ? 'compact' : 'desktop';
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const scrolls = (overflow: string) => overflow === 'auto' || overflow === 'scroll';
const clips = (overflow: string) => overflow === 'hidden' || overflow === 'clip';

const siblings = (parent: Element, tag: string) =>
  [...parent.children].filter((e) => e.localName === tag && !e.matches('.old'));

/** A tag path from the containing block, which survives revisions better than a path from the page. */
function targetOf(element: Element, root: Element): string {
  const block = element.closest<HTMLElement>('[data-block]');
  const base = block ?? root;
  const path: string[] = [];
  for (let node = element; node !== base && node.parentElement; node = node.parentElement) {
    path.unshift(`${node.localName}:${siblings(node.parentElement, node.localName).indexOf(node) + 1}`);
  }
  return [block ? `block:${block.dataset.block}` : 'page', ...path].join('/');
}

/** Walks the path by hand. A stored target is never used as a selector. */
function locate(root: Element, target: string): Element | null {
  const [head, ...path] = target.split('/');
  let node: Element | null =
    head === 'page'
      ? root
      : ([...root.querySelectorAll<HTMLElement>('[data-block]')].find(
          (e) => `block:${e.dataset.block}` === head,
        ) ?? null);
  for (const step of path) {
    const [tag = '', index] = step.split(':');
    node = node && (siblings(node, tag)[Number(index) - 1] ?? null);
  }
  return node;
}

/**
 * What remains of a box after every ancestor between it and the root. A scrolling ancestor keeps
 * content reachable on its axis. A clipping one does not.
 */
function exposure(box: DOMRect, first: Element | null, root: HTMLElement) {
  let { left, right, top, bottom } = box;
  let scrollX = false;
  let scrollY = false;
  let cut = false;
  let lost = false;
  for (let node = first; node && node !== root; node = node.parentElement) {
    const style = getComputedStyle(node);
    const edge = node.getBoundingClientRect();
    if (scrolls(style.overflowX)) {
      scrollX = true;
      left = Math.max(left, edge.left);
      right = Math.min(right, edge.right);
    } else if (!scrollX && clips(style.overflowX)) {
      lost ||= box.right <= edge.left || box.left >= edge.right;
      cut ||= box.left < edge.left - 2 || box.right > edge.right + 2;
      left = Math.max(left, edge.left);
      right = Math.min(right, edge.right);
    }
    if (scrolls(style.overflowY)) {
      scrollY = true;
      top = Math.max(top, edge.top);
      bottom = Math.min(bottom, edge.bottom);
    } else if (!scrollY && clips(style.overflowY)) {
      lost ||= box.bottom <= edge.top || box.top >= edge.bottom;
      cut ||= box.top < edge.top - 2 || box.bottom > edge.bottom + 2;
      top = Math.max(top, edge.top);
      bottom = Math.min(bottom, edge.bottom);
    }
  }
  // Nothing scrolls to content left of or above the start of the page.
  const origin = root.getBoundingClientRect();
  lost ||=
    (!scrollX && box.right <= origin.left - root.scrollLeft) ||
    (!scrollY && box.bottom <= origin.top - root.scrollTop);
  return { lost, cut, visible: right - left > 1 && bottom - top > 1 ? { left, right, top, bottom } : null };
}

function intentional(element: Element, root: Element) {
  for (let node: Element | null = element; node && node !== root; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (style.textOverflow === 'ellipsis' || (style.webkitLineClamp && style.webkitLineClamp !== 'none'))
      return true;
  }
  return false;
}

export function detect(root: HTMLElement): { findings: Finding[]; truncated: number } {
  const found = new Map<string, Finding>();
  const add = (rule: string, element: Element | null, severity: Finding['severity'], reason: string) => {
    const target = element ? targetOf(element, root) : 'page';
    found.set(`${rule} ${target}`, { rule, target, severity, reason });
  };
  if (root.scrollWidth > root.clientWidth + 1)
    add('page-overflow', null, 'warning', 'The document scrolls sideways.');

  const lines: { element: Element; left: number; right: number; top: number; bottom: number }[] = [];
  const range = document.createRange();
  for (const element of root.querySelectorAll('*')) {
    if (element.closest(IGNORED) || element.parentElement?.closest('svg')) continue;
    if (!element.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
    if (getComputedStyle(element).clipPath.startsWith('inset(50%')) continue;

    const control = element.matches(CONTROLS);
    if (control || element.matches(REPLACED)) {
      const box = element.getBoundingClientRect();
      if (box.width > 1 && box.height > 1) {
        const { lost, cut } = exposure(box, element.parentElement, root);
        if (lost) add('unreachable', element, 'error', 'This content cannot be reached by scrolling.');
        else if (cut && control) add('clipped-control', element, 'error', 'This control is partly cut off.');
      }
    }

    for (const node of element.childNodes) {
      if (node.nodeType !== Node.TEXT_NODE || !node.textContent?.trim()) continue;
      range.selectNodeContents(node);
      for (const box of range.getClientRects()) {
        if (box.width <= 1 || box.height <= 1) continue;
        const { lost, cut, visible } = exposure(box, element, root);
        if ((lost || cut) && !intentional(element, root)) {
          if (lost) add('unreachable', element, 'error', 'This content cannot be reached by scrolling.');
          else add('clipped-text', element, 'warning', 'Some of this text is cut off.');
        }
        if (visible) lines.push({ element, ...visible });
      }
    }
  }

  lines.sort((a, b) => a.top - b.top);
  for (const [i, a] of lines.entries()) {
    for (let j = i + 1; j < lines.length && lines[j]!.top < a.bottom; j++) {
      const b = lines[j]!;
      if (a.element.contains(b.element) || b.element.contains(a.element)) continue;
      const width = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      const height = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      // Tight line heights let neighbouring line boxes touch, so require a real intrusion.
      if (width <= 2 || height <= 0.3 * Math.min(a.bottom - a.top, b.bottom - b.top)) continue;
      const later =
        a.element.compareDocumentPosition(b.element) & Node.DOCUMENT_POSITION_FOLLOWING
          ? b.element
          : a.element;
      add('overlap', later, 'warning', 'This text overlaps other text.');
    }
  }

  const all = [...found.values()].sort((a, b) => a.severity.localeCompare(b.severity));
  return { findings: all.slice(0, PER_CHECK), truncated: Math.max(0, all.length - PER_CHECK) };
}

const onScreen = (root: HTMLElement) =>
  root.clientWidth > 0 && getComputedStyle(root).visibility !== 'hidden';
const loading = (root: HTMLElement) =>
  root.querySelector('.shot.missing') !== null ||
  [...root.querySelectorAll('img')].some((img) => !img.complete);

/** Waits for fonts, assets and finite motion, then keeps only what two samples agree on. Null means nothing was checked. */
export async function inspect(root: HTMLElement, signal: AbortSignal) {
  if (!onScreen(root)) return null;
  const started = performance.now();
  const fonts = await Promise.race([
    document.fonts.ready.then(() => true),
    pause(WAIT_BUDGET).then(() => false),
  ]);
  while (loading(root) && performance.now() - started < WAIT_BUDGET && !signal.aborted) await pause(100);
  const moving = root
    .getAnimations({ subtree: true })
    .filter(
      (a) => a.playState === 'running' && Number.isFinite(Number(a.effect?.getComputedTiming().endTime)),
    );
  const still = await Promise.race([
    Promise.allSettled(moving.map((a) => a.finished)).then(() => true),
    pause(MOTION_BUDGET).then(() => false),
  ]);
  if (signal.aborted || !onScreen(root)) return null;
  const first = detect(root);
  await pause(SAMPLE_GAP);
  if (signal.aborted || !onScreen(root)) return null;
  const second = detect(root);
  const key = (f: Finding) => `${f.rule} ${f.target}`;
  const before = new Set(first.findings.map(key));
  const findings = second.findings.filter((f) => before.has(key(f)));
  const stable = findings.length === first.findings.length && findings.length === second.findings.length;
  return {
    findings,
    truncated: second.truncated,
    complete: fonts && still && stable && !second.truncated && !loading(root),
  };
}

/** Text for the queued feedback item, so the agent receives more than opaque IDs. */
export function issueNote(issues: State['issues'], ids: readonly string[]): string {
  return issues
    .filter((i) => ids.includes(i.id))
    .map((i) => `${i.severity}, ${i.viewport} width, ${i.rule} at ${i.target}: ${i.reason}`)
    .join('\n');
}

/** Reviews that have already had their first-check mask in this page. */
const revealed = new Set<string>();

export function DiagnosticsPanel({
  state,
  post,
  dismiss,
  queue,
}: {
  state: State;
  post: (report: Report) => Promise<void>;
  dismiss: (issue: string) => void;
  queue: (ids: string[]) => void;
}) {
  const writable = state.closed === 'open' && state.revision === state.head;
  const review = `${state.serviceId}:${state.review}`;
  const [gate, setGate] = useState(
    () => writable && !revealed.has(review) && new URLSearchParams(location.search).get('gate') !== '0',
  );
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState('');
  const [run, setRun] = useState(0);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const dialog = useRef<HTMLDialogElement>(null);
  const sent = useRef(new Map<string, string>());
  const reveal = () => {
    revealed.add(review);
    setGate(false);
  };
  const latest = useRef({ state, post, reveal });
  latest.current = { state, post, reveal };

  useEffect(() => {
    if (!gate) return;
    const element = dialog.current!;
    element.showModal();
    const boot = setTimeout(() => latest.current.reveal(), BOOT_GUARD);
    return () => {
      clearTimeout(boot);
      element.close();
    };
  }, [gate]);

  // Runs on a new revision and on changes to what is on screen. It never watches its own output.
  useEffect(() => {
    const root = document.getElementById('view-document');
    if (!writable || !root) return latest.current.reveal();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let current: AbortController | undefined;
    const check = async (signal: AbortSignal) => {
      const result = await inspect(root, signal);
      if (signal.aborted) return;
      latest.current.reveal();
      if (!result) return setNote('The document was not on screen, so it was not checked.');
      const { findings, complete, truncated } = result;
      setNote(
        truncated
          ? `${truncated} more findings exceed ${PER_CHECK} per check and were not recorded.`
          : complete
            ? ''
            : 'The last check was incomplete, so it cleared no warnings.',
      );
      const { state, post } = latest.current;
      const viewport = viewportClass();
      if (!findings.length && !state.issues.some((i) => i.viewport === viewport && i.status !== 'resolved'))
        return;
      const key = `${state.epoch}:${state.revision}:${viewport}`;
      const signature = JSON.stringify([complete, findings]);
      if (sent.current.get(key) === signature) return;
      sent.current.set(key, signature);
      try {
        await post({
          operationId: crypto.randomUUID(),
          epoch: state.epoch,
          revision: state.revision,
          viewport,
          complete,
          findings,
        });
        setProblem('');
      } catch {
        sent.current.delete(key);
        setProblem('Results could not be saved on the host. Check again to retry.');
      }
    };
    const schedule = () => {
      clearTimeout(timer);
      current?.abort();
      timer = setTimeout(() => {
        if (document.visibilityState !== 'visible') return;
        current = new AbortController();
        check(current.signal).catch(() => {
          latest.current.reveal();
          setProblem('The layout check could not run in this browser.');
        });
      }, SETTLE);
    };
    // The surface class changes when the reader switches between Document and Prototype.
    const surface = new MutationObserver(schedule);
    surface.observe(root, { attributes: true, attributeFilter: ['class'] });
    addEventListener('resize', schedule);
    document.addEventListener('visibilitychange', schedule);
    document.fonts.addEventListener('loadingdone', schedule);
    root.addEventListener('load', schedule, true);
    root.addEventListener('toggle', schedule, true);
    schedule();
    return () => {
      clearTimeout(timer);
      current?.abort();
      surface.disconnect();
      removeEventListener('resize', schedule);
      document.removeEventListener('visibilitychange', schedule);
      document.fonts.removeEventListener('loadingdone', schedule);
      root.removeEventListener('load', schedule, true);
      root.removeEventListener('toggle', schedule, true);
    };
  }, [state.epoch, state.revision, writable, run]);

  const unresolved = state.issues.filter(
    (i) => i.status === 'open' || i.status === 'recurring' || i.status === 'queued',
  );
  const queueable = (issue: Issue) =>
    writable && issue.status !== 'queued' && issue.lastRevision === state.head;
  const selectable = unresolved.filter(queueable);
  const chosen = selectable
    .filter((i) => selected.has(i.id))
    .map((i) => i.id)
    .slice(0, PER_REQUEST);
  const remaining = selectable.length - chosen.length;

  const toggle = (id: string) => {
    const next = new Set(chosen);
    if (!next.delete(id)) next.add(id);
    setSelected(next);
  };

  const show = (issue: Issue) => {
    document.querySelector<HTMLElement>('[data-surface="document"]')?.click();
    requestAnimationFrame(() => {
      const root = document.getElementById('view-document');
      const element = root && locate(root, issue.target);
      if (!(element instanceof HTMLElement))
        return setNote(`That element is not here. It was found at the ${issue.viewport} width.`);
      document.getElementById('diag-inbox')?.hidePopover();
      for (let node = element.closest('details'); node; node = node.parentElement?.closest('details') ?? null)
        node.open = true;
      element.scrollIntoView({ block: 'center', inline: 'center' });
      if (!element.hasAttribute('tabindex')) element.tabIndex = -1;
      element.focus({ preventScroll: true });
      const outline = { outline: '3px solid var(--ask)', outlineOffset: '2px' };
      element.animate([outline, outline], { duration: 2500 });
    });
  };

  return (
    <>
      {(unresolved.length > 0 || problem) && (
        <button
          type="button"
          className="tool diag-trigger"
          popoverTarget="diag-inbox"
          aria-label={`Layout warnings, ${unresolved.length} unresolved`}
        >
          Layout<span className="n">{unresolved.length || '!'}</span>
        </button>
      )}
      <div id="diag-inbox" popover="auto" role="dialog" aria-label="Layout warnings">
        <div className="diag-h">
          <h2>Layout warnings</h2>
          {selectable.length > 0 && (
            <button
              type="button"
              className="link"
              onClick={() =>
                setSelected(new Set(chosen.length ? [] : selectable.slice(0, PER_REQUEST).map((i) => i.id)))
              }
            >
              {chosen.length ? 'Clear' : 'Select all'}
            </button>
          )}
          <button
            type="button"
            className="x"
            aria-label="Close layout warnings"
            popoverTarget="diag-inbox"
            popoverTargetAction="hide"
          >
            ×
          </button>
        </div>
        <p className="diag-note" role="status">
          {problem ? `${problem} ` : ''}
          {note}
          {state.issues.length >= PER_CHECK
            ? ` The inbox is full at ${PER_CHECK} records, so new warnings may be missing.`
            : ''}
        </p>
        <ul className="diag-list">
          {unresolved.map((issue) => (
            <li key={issue.id}>
              <input
                type="checkbox"
                aria-label={`Select: ${issue.reason} ${issue.target}`}
                checked={chosen.includes(issue.id)}
                disabled={!queueable(issue) || (chosen.length >= PER_REQUEST && !chosen.includes(issue.id))}
                onChange={() => toggle(issue.id)}
              />
              <div>
                <p>
                  <b>{issue.severity === 'error' ? 'Error' : 'Warning'}</b> · {issue.reason}
                </p>
                <p className="diag-meta">
                  {issue.viewport} width · {issue.rule} · {issue.target}
                </p>
                <p className="diag-meta">
                  {issue.status} · last seen in revision {issue.lastRevision}
                  {issue.lastRevision !== state.head ? ', not rechecked since' : ''}
                </p>
                <p className="diag-a">
                  <button type="button" className="link" onClick={() => show(issue)}>
                    Show
                  </button>
                  {writable && (
                    <button type="button" className="link" onClick={() => dismiss(issue.id)}>
                      Dismiss until next revision
                    </button>
                  )}
                </p>
              </div>
            </li>
          ))}
        </ul>
        {chosen.length >= PER_REQUEST && remaining > 0 && (
          <p className="diag-note">
            {PER_REQUEST} selected. Queue the other {remaining} in a second request.
          </p>
        )}
        <div className="diag-f">
          {writable && (
            <button
              type="button"
              className="btn alt"
              onClick={() => {
                sent.current.clear();
                setRun(run + 1);
              }}
            >
              Check again
            </button>
          )}
          <button
            type="button"
            className="btn"
            disabled={!chosen.length}
            onClick={() => {
              queue(chosen);
              setSelected(new Set());
              document.getElementById('diag-inbox')?.hidePopover();
            }}
          >
            Queue feedback{chosen.length ? ` (${chosen.length})` : ''}
          </button>
        </div>
      </div>
      {gate && (
        <dialog
          className="diag-gate"
          ref={dialog}
          aria-label="Checking the layout"
          onCancel={(e) => {
            e.preventDefault();
            reveal();
          }}
        >
          <p role="status">Checking the layout…</p>
          <button type="button" className="btn alt" onClick={reveal}>
            Show anyway
          </button>
        </dialog>
      )}
    </>
  );
}
