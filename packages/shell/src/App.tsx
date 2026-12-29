import { DiagnosticsPanel, issueNote } from './diagnostics.tsx';
// D7 frame: Contents, header, stage, side rail with Outbox, and the parent-owned note composer.
import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type MouseEvent,
} from 'react';
import { useParams, useSearchParams } from 'react-router';
import type { Block } from '../../contracts/src/index.ts';
import { BlockView, Preview, rangeTarget, type Target } from './content.tsx';
import { createController, type Controller, type Snapshot } from './controller.ts';
import { newDraft, type Anchor, type Draft } from './drafts.ts';
import { clipScalar, domOutline, normalizeTitle } from './outline.ts';
import { Outbox, resumeMessage } from './outbox.tsx';
import { Editor, groupOf, NotesPane, questionKey, QuestionsPane } from './rail.tsx';

const controllers = new Map<string, Controller>();

function ProofsheetMark({ size = 24 }: { size?: number }) {
  return (
    <svg viewBox="0 0 64 64" width={size} height={size} role="img" aria-label="Proofsheet">
      <rect x="4" y="4" width="56" height="56" rx="14" fill="#171e3a" />
      <rect x="12" y="13" width="31" height="39" rx="4" fill="#fdfdfe" />
      <rect x="17" y="20" width="17" height="3.2" rx="1.6" fill="#c3cbd7" />
      <rect x="16" y="27.5" width="23" height="6.5" rx="2" fill="#d9e0fd" />
      <rect x="18" y="29.4" width="18" height="2.8" rx="1.4" fill="#2b40cf" />
      <rect x="17" y="38.5" width="19" height="3.2" rx="1.6" fill="#c3cbd7" />
      <rect x="17" y="44.5" width="12" height="3.2" rx="1.6" fill="#d8dee8" />
      <path
        d="M34 15h17a4 4 0 0 1 4 4v11a4 4 0 0 1-4 4h-7.5L38 39.5V34h-4a4 4 0 0 1-4-4V19a4 4 0 0 1 4-4z"
        fill="#2b40cf"
        stroke="#171e3a"
        strokeWidth="2.6"
        strokeLinejoin="round"
      />
      <rect x="36" y="21.5" width="13" height="2.6" rx="1.3" fill="#fdfdfe" />
      <rect x="36" y="26.5" width="8" height="2.6" rx="1.3" fill="#b7c6ff" />
      <circle cx="48.5" cy="27.8" r="2.2" fill="#f27a4b" />
    </svg>
  );
}

function Gate({
  review,
  phase,
  problem,
  retry,
}: {
  review: string;
  phase: 'loading' | 'pair' | 'error';
  problem: string;
  retry: () => void;
}) {
  const [copied, setCopied] = useState<'prompt' | 'cmd' | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const copy = (kind: 'prompt' | 'cmd', text: string) => {
    void navigator.clipboard?.writeText(text);
    setCopied(kind);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(null), 1600);
  };

  const isPair = phase === 'pair';
  const isError = phase === 'error';
  const notSignedIn = isPair && /not signed in/i.test(problem);
  const stamp =
    phase === 'loading'
      ? 'Opening'
      : isError
        ? 'Host Offline'
        : notSignedIn
          ? 'Sign-In Needed'
          : 'Link Expired';
  const headline =
    phase === 'loading'
      ? 'Opening your review…'
      : isError
        ? 'Can’t reach the Proofsheet host right now.'
        : notSignedIn
          ? 'Sign in to open this review.'
          : 'This sign-in link timed out — your sheet is still waiting.';
  const detail = isPair
    ? 'Sign-in links work once and expire after 30 minutes. Ask your agent for a fresh link to pick up right where you left off.'
    : 'The local service may have stopped or your private connection paused. Retry here, or ask your agent to bring the host back up.';
  const command = isPair ? `proofsheet link --review ${review}` : `proofsheet resume --review ${review}`;
  const prompt = isPair
    ? `Issue a fresh Proofsheet sign-in link for review ${review}.`
    : resumeMessage(review);

  return (
    <main className="gate">
      <article className="gate-sheet">
        <svg className="gate-crop tl" viewBox="0 0 14 14" aria-hidden="true">
          <path d="M1 13V1h12" fill="none" stroke="currentColor" strokeWidth="1.2" />
        </svg>
        <svg className="gate-crop tr" viewBox="0 0 14 14" aria-hidden="true">
          <path d="M1 13V1h12" fill="none" stroke="currentColor" strokeWidth="1.2" />
        </svg>
        <svg className="gate-crop bl" viewBox="0 0 14 14" aria-hidden="true">
          <path d="M1 13V1h12" fill="none" stroke="currentColor" strokeWidth="1.2" />
        </svg>
        <svg className="gate-crop br" viewBox="0 0 14 14" aria-hidden="true">
          <path d="M1 13V1h12" fill="none" stroke="currentColor" strokeWidth="1.2" />
        </svg>

        <div className="gate-top">
          <span className="gate-brand">
            <ProofsheetMark size={24} />
            Proofsheet
          </span>
          <span className="gate-stamp" data-kind={phase}>
            {stamp}
          </span>
        </div>

        <h1>{headline}</h1>

        {phase === 'loading' ? (
          <p className="gate-lead" role="status">
            Verifying your session with the host…
          </p>
        ) : (
          <>
            <p className="gate-lead">
              {problem && (
                <>
                  <span role="alert">{problem}</span>{' '}
                </>
              )}
              {detail}
            </p>

            <div className="gate-actions">
              {isError && (
                <button type="button" className="btn gate-btn-primary" onClick={retry}>
                  <svg className="i" viewBox="0 0 16 16" aria-hidden="true">
                    <path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.5v2.8h-2.8" />
                  </svg>
                  Try again
                </button>
              )}
              <button
                type="button"
                className={isError ? 'btn alt gate-btn-secondary' : 'btn gate-btn-primary'}
                data-copied={copied === 'prompt' ? '1' : undefined}
                onClick={() => copy('prompt', prompt)}
              >
                <svg className="i" viewBox="0 0 16 16" aria-hidden="true">
                  <path d="M2.5 3.5h11v8H6l-3.5 2.5v-10.5z" />
                </svg>
                {copied === 'prompt'
                  ? 'Copied to clipboard'
                  : isPair
                    ? 'Copy message for agent'
                    : 'Copy resume message'}
              </button>
            </div>

            <div className="gate-cmd-wrap">
              <span className="gate-cmd-label">Or run on the agent’s computer</span>
              <div className="gate-cmd">
                <code>{command}</code>
                <button
                  type="button"
                  className="gate-copy"
                  data-copied={copied === 'cmd' ? '1' : undefined}
                  onClick={() => copy('cmd', command)}
                >
                  <svg className="i" viewBox="0 0 16 16" aria-hidden="true">
                    <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
                    <path d="M3.5 10.5H3a1.5 1.5 0 0 1-1.5-1.5V3A1.5 1.5 0 0 1 3 1.5h6A1.5 1.5 0 0 1 10.5 3v.5" />
                  </svg>
                  {copied === 'cmd' ? 'Copied' : 'Copy'}
                </button>
              </div>
            </div>

            <footer className="gate-foot">
              <span className="gate-safe">
                <svg className="i" viewBox="0 0 16 16" aria-hidden="true">
                  <path d="M3 8.5l3.2 3.2L13 4.8" />
                </svg>
                {isPair
                  ? 'Saved feedback and unsent drafts on this device are untouched.'
                  : 'Unsent drafts stay safely on this device until you reconnect.'}
              </span>
              <span className="gate-id">ID {review.slice(0, 8)}</span>
            </footer>
          </>
        )}
      </article>
    </main>
  );
}

export function ReviewRoute({ grant }: { grant: string | null }) {
  const review = useParams().review!;
  let controller = controllers.get(review);
  if (!controller) controllers.set(review, (controller = createController(review, grant)));
  const snap = useSyncExternalStore(controller.subscribe, controller.get);
  useEffect(() => controller.start(), [controller]);
  if (snap.phase === 'ready' && snap.state) return <Shell key={review} controller={controller} snap={snap} />;
  return (
    <Gate
      review={review}
      phase={snap.phase === 'ready' ? 'loading' : snap.phase}
      problem={snap.problem}
      retry={controller.actions.check}
    />
  );
}

const hide = (id: string) => {
  const element = document.getElementById(id);
  if (element?.matches(':popover-open')) element.hidePopover();
};

function Shell({ controller, snap }: { controller: Controller; snap: Snapshot }) {
  const state = snap.state!;
  const { packet } = state;
  const [params, setParams] = useSearchParams();
  const [tab, setTab] = useState<'questions' | 'notes'>('questions');
  const [surface, setSurface] = useState<'document' | 'prototype'>('document');
  const [active, setActive] = useState<string | null>(() => {
    const unresolved = state.packet.questions.filter(
      (q) =>
        groupOf(
          q,
          state.questions.find((x) => x.id === q.id),
        ) !== 'settled',
    );
    return (unresolved.find((q) => q.required) ?? unresolved[0])?.id ?? null;
  });
  const [activeNote, setActiveNote] = useState<string | null>(null);
  const [annotating, setAnnotating] = useState(false);
  const [atTop, setAtTop] = useState(true);
  const [activeSection, setActiveSection] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem('proofsheet:rail-collapsed') === '1';
    } catch {
      return false;
    }
  });
  const [railWidth, setRailWidth] = useState<number | null>(() => {
    try {
      const saved = Number(localStorage.getItem('proofsheet:rail-width'));
      return Number.isFinite(saved) && saved >= 300 && saved <= 560 ? saved : null;
    } catch {
      return null;
    }
  });
  const sheetKey = `proofsheet:sheet:${state.review}`;
  const [up, setUpState] = useState(() => {
    try {
      return sessionStorage.getItem(sheetKey) === '1';
    } catch {
      return false;
    }
  });
  const setUp = (next: boolean) => {
    setUpState(next);
    try {
      sessionStorage.setItem(sheetKey, next ? '1' : '0');
    } catch {}
  };
  const swipeY = useRef<number | null>(null);
  const [composing, setComposing] = useState<Draft | null>(null);
  const [selection, setSelection] = useState<Target | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [back, setBack] = useState<number | null>(null);
  const view = useRef<HTMLElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const activeComposer = useRef<string | undefined>(undefined);

  const readOnly = state.closed !== 'open' || state.revision !== state.head;
  const annot = annotating && !readOnly;
  const blocks = packet.documents.flatMap((d) => d.blocks);
  const previews = blocks.filter((b): b is Extract<Block, { kind: 'preview' }> => b.kind === 'preview');
  const current = previews.find((b) => b.id === preview) ?? previews[0];

  const where = (id: string) => {
    let heading = packet.title;
    for (const b of blocks) {
      if (b.kind === 'heading') heading = b.title;
      if (b.id === id) break;
    }
    return heading;
  };

  // The composer's draft is local until something is typed, then it lives in the store.
  const note = composing && (snap.drafts[composing.key]?.data ?? composing);
  const compose = (draft: Draft) => {
    opener.current = document.activeElement as HTMLElement | null;
    hide('outbox');
    setUp(false);
    setSelection(null);
    activeComposer.current = draft.key;
    setComposing(draft);
  };
  const annotate = (target: Target) =>
    compose(
      newDraft(`n:${crypto.randomUUID()}`, state.revision, {
        anchor: target.anchor,
        quote: clipScalar(target.quote, 240),
        where: `${target.where} · ${where(target.anchor.block)}`,
      }),
    );
  const closeComposer = () => {
    activeComposer.current = undefined;
    setComposing(null);
    opener.current?.focus({ preventScroll: true });
  };
  useEffect(() => {
    const element = document.getElementById('composer')!;
    if (!composing) return hide('composer');
    element.showPopover();
    element.style.left = element.style.top = '';
    if (matchMedia('(max-width:760px)').matches) return;
    // Beside the target when it is on screen, else in the stage's lower corner.
    const stage = document.getElementById('stage')!.getBoundingClientRect();
    const target =
      surface === 'document' && composing.anchor
        ? document.getElementById(`block-${composing.anchor.block}`)?.getBoundingClientRect()
        : undefined;
    const width = element.offsetWidth;
    const height = element.offsetHeight;
    const left = target ? target.left : stage.right - width - 16;
    const below = target ? target.bottom + 12 : stage.bottom - height - 16;
    const top = target && below + height > stage.bottom - 8 ? target.top - height - 12 : below;
    element.style.left = `${Math.max(stage.left + 10, Math.min(left, stage.right - width - 10))}px`;
    element.style.top = `${Math.max(stage.top + 8, Math.min(top, stage.bottom - height - 8))}px`;
  }, [composing?.key]);

  const reveal = (block: string) => {
    setUp(false);
    setBack(view.current?.scrollTop ?? 0);
    if (previews.some((p) => p.id === block)) {
      setPreview(block);
      setSurface('prototype');
      return;
    }
    setSurface('document');
    requestAnimationFrame(() => {
      const element = document.getElementById(`block-${block}`);
      element?.scrollIntoView({ block: 'center' });
      element?.focus({ preventScroll: true });
    });
  };

  // F1.04: normalized head title capped at 120 chars; restore on unmount.
  useEffect(() => {
    const clean = normalizeTitle(packet.title);
    document.title = clean ? `${clean} · Proofsheet` : 'Proofsheet';
    return () => {
      document.title = 'Proofsheet';
    };
  }, [packet.title]);

  // F2.05: desktop rail collapse & width persistence.
  useEffect(() => {
    document.body.classList.toggle('rail-collapsed', collapsed);
    try {
      localStorage.setItem('proofsheet:rail-collapsed', collapsed ? '1' : '0');
    } catch {}
    return () => document.body.classList.remove('rail-collapsed');
  }, [collapsed]);

  useEffect(() => {
    if (railWidth) document.body.style.setProperty('--rail', `${railWidth}px`);
    else document.body.style.removeProperty('--rail');
    try {
      if (railWidth) localStorage.setItem('proofsheet:rail-width', String(railWidth));
    } catch {}
  }, [railWidth]);

  // D7: position #toc popover right below #tocBtn on open.
  useEffect(() => {
    const toc = document.getElementById('toc');
    if (!toc) return;
    const place = (e: Event) => {
      if ((e as ToggleEvent).newState !== 'open') return;
      const r = document.getElementById('tocBtn')!.getBoundingClientRect();
      toc.style.top = `${r.bottom + 6}px`;
      toc.style.left = `${Math.max(8, Math.min(r.left, innerWidth - 308))}px`;
    };
    toc.addEventListener('beforetoggle', place);
    return () => toc.removeEventListener('beforetoggle', place);
  }, []);

  // A new revision or review view starts where the address points, else where this tab left off.
  const place = `proofsheet:view:${state.serviceId}:${state.review}:${state.epoch}:${state.revision}`;
  useEffect(() => {
    const block = params.get('block');
    if (block) document.getElementById(`block-${block}`)?.scrollIntoView();
    else if (view.current) view.current.scrollTop = Number(sessionStorage.getItem(place) ?? 0);
    setAtTop((view.current?.scrollTop ?? 0) < 8);
    setComposing(null);
  }, [place]);

  const updateScroll = (scroller: HTMLElement) => {
    sessionStorage.setItem(place, String(Math.round(scroller.scrollTop)));
    setAtTop(scroller.scrollTop < 8);
    const cutoff = scroller.getBoundingClientRect().top + 60;
    const headings = blocks.filter((b) => b.kind === 'heading');
    let cur: string | null = null;
    for (const h of headings) {
      const el = document.getElementById(`block-${h.id}`);
      if (el && el.getBoundingClientRect().top <= cutoff) cur = h.id;
    }
    setActiveSection(cur);
  };

  useEffect(() => {
    const key = (e: globalThis.KeyboardEvent) => {
      if (e.isComposing) return;
      if (
        (e.ctrlKey || e.metaKey) &&
        e.key.toLowerCase() === 'i' &&
        !(e.target as HTMLElement).closest('textarea,input,select')
      ) {
        e.preventDefault();
        setAnnotating((v) => !v);
      } else if (e.key === 'Escape') {
        if ((e.target as HTMLElement).closest('[popover]') || document.querySelector(':popover-open')) return;
        if (annotating) setAnnotating(false);
        else if (up && matchMedia('(max-width:760px)').matches) {
          setUp(false);
          requestAnimationFrame(() => document.getElementById('sheetBar')?.focus({ preventScroll: true }));
        }
      }
    };
    const selected = () => {
      const s = getSelection();
      if (!s || s.isCollapsed || !s.rangeCount || !view.current?.contains(s.anchorNode))
        return setSelection(null);
      setSelection(rangeTarget(s.getRangeAt(0)));
    };
    addEventListener('keydown', key);
    document.addEventListener('selectionchange', selected);
    return () => {
      removeEventListener('keydown', key);
      document.removeEventListener('selectionchange', selected);
    };
  }, [annotating, up]);

  // A file dropped outside an editor must not navigate away from unsent work.
  useEffect(() => {
    const guard = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes('Files')) e.preventDefault();
    };
    addEventListener('dragover', guard);
    addEventListener('drop', guard);
    return () => {
      removeEventListener('dragover', guard);
      removeEventListener('drop', guard);
    };
  }, []);

  useEffect(() => {
    document.body.classList.toggle('has-proto', previews.length > 0);
    document.body.classList.toggle('has-rev', state.head > 1);
  }, [previews.length, state.head]);

  const pickBlock = (e: MouseEvent | KeyboardEvent) => {
    const target = e.target as HTMLElement;
    if (!annot || target.closest('button,a,input,summary,.shot') || !getSelection()?.isCollapsed) return;
    const block = target.closest<HTMLElement>('[data-block]');
    if (!block) return;
    e.preventDefault();
    const id = block.dataset.block!;
    const cell = target.closest<HTMLElement>('td[data-row]');
    const anchor = cell
      ? {
          block: id,
          kind: 'cell',
          row: cell.dataset.row!,
          column: Number(cell.dataset.column),
          quote: cell.textContent!,
        }
      : { block: id, kind: 'block' };
    annotate({
      anchor: anchor as Anchor,
      where: cell ? 'Table cell' : 'Passage',
      quote: (cell ?? block).textContent ?? '',
    });
  };

  const open = state.packet.questions.filter(
    (q) =>
      groupOf(
        q,
        state.questions.find((s) => s.id === q.id),
      ) !== 'settled',
  );
  const drafts = Object.values(snap.drafts).map((r) => r.data);
  const outstanding = open.filter((q) => {
    const draft = snap.drafts[questionKey(q.id)]?.data;
    return !draft || draft.queued?.item.kind !== 'answer' || draft.version !== draft.queued.version;
  });
  const urgent = outstanding.filter((q) => q.required);
  const notes = drafts.filter((d) => d.key.startsWith('n:')).length;
  const unsent =
    drafts.filter((d) => d.queued).length + (snap.message.text.trim() || snap.message.files?.length ? 1 : 0);
  // Draft notes stay findable at the passage they are anchored to.
  const pins = (block: string) =>
    Object.values(snap.drafts)
      .map((r) => r.data)
      .filter((d) => d.key.startsWith('n:'))
      .map(
        (d, i) =>
          d.anchor?.block === block && (
            // The number is drawn by CSS so it never enters the block's text, which anchors quote.
            <button
              type="button"
              key={d.key}
              className="pin"
              data-n={i + 1}
              data-s={d.queued ? 'queued' : 'draft'}
              aria-label={`Open note ${i + 1}`}
              onClick={(e) => {
                e.stopPropagation();
                editDraft(d);
              }}
            />
          ),
      );
  const stuck = snap.pending && snap.delivery !== 'sending';
  const openReceived = state.openItems.filter((i) => i.status === 'received').length;
  const openAcked = state.openItems.filter((i) => i.status === 'acknowledged').length;
  const agentWorking = state.presence.listener === 'busy' || openAcked > 0;
  const activity: 'sending' | 'retry' | 'working' | 'waiting' | 'replied' | 'idle' = stuck
    ? 'retry'
    : snap.pending
      ? 'sending'
      : agentWorking
        ? 'working'
        : openReceived > 0
          ? 'waiting'
          : state.unreadCount > 0
            ? 'replied'
            : 'idle';
  const activityLabel =
    activity === 'retry'
      ? 'Delivery needs retry'
      : activity === 'sending'
        ? 'Sending feedback…'
        : activity === 'working'
          ? 'Agent working…'
          : activity === 'waiting'
            ? `Sent · waiting for agent (${openReceived})`
            : activity === 'replied'
              ? `Agent replied (${state.unreadCount} unread)`
              : '';
  const activeContext = packet.questions.find((q) => q.id === active);

  const editDraft = (draft: Draft) => {
    hide('outbox');
    setUp(true);
    if (draft.questionId && draft.key === questionKey(draft.questionId)) {
      setTab('questions');
      setActive(draft.questionId);
    } else {
      setTab('notes');
      setActiveNote(draft.key);
    }
  };
  const chooseTab = (next: 'questions' | 'notes') => setTab(next);
  const tabKeys = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const next = tab === 'questions' ? 'notes' : 'questions';
    setTab(next);
    document.getElementById(`tab-${next}`)?.focus();
  };

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      controller.actions.notify(`Copied ${label}.`);
    } catch {
      controller.actions.notify(`Copy ${label}: ${clipScalar(text, 120)}`);
    }
  };

  return (
    <>
      <nav
        className="nav"
        id="nav"
        aria-label="Contents"
        data-top={atTop && surface === 'document' ? '' : undefined}
      >
        <button type="button" className="tool" id="tocBtn" aria-label="Contents" popoverTarget="toc">
          <svg className="i" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M2.5 4h11M2.5 8h11M2.5 12h7" />
          </svg>
          <span>Contents</span>
        </button>
        <div id="toc" popover="auto">
          {packet.documents.map((d) => (
            <div key={d.id}>
              <button
                type="button"
                aria-current={activeSection === null ? 'location' : undefined}
                onClick={() => {
                  hide('toc');
                  setParams({ revision: String(state.revision), document: d.id }, { replace: true });
                  reveal(d.blocks[0]!.id);
                }}
              >
                {d.title}
              </button>
              {d.blocks.map(
                (b) =>
                  b.kind === 'heading' && (
                    <button
                      type="button"
                      key={b.id}
                      aria-current={activeSection === b.id ? 'location' : undefined}
                      onClick={() => {
                        hide('toc');
                        setParams(
                          { revision: String(state.revision), document: d.id, block: b.id },
                          { replace: true },
                        );
                        reveal(b.id);
                      }}
                    >
                      {b.title}
                    </button>
                  ),
              )}
            </div>
          ))}
        </div>
      </nav>
      <header className="top">
        <span className="logo">
          <ProofsheetMark size={24} />
        </span>
        <span id="example" title={packet.title}>
          {packet.title}
        </span>
        {state.head > 1 && (
          <select
            className="sel"
            id="revision"
            aria-label="Revision"
            value={state.revision}
            onChange={(e) => void controller.actions.view(Number(e.target.value))}
          >
            {Array.from({ length: state.head }, (_, i) => state.head - i).map((r) => (
              <option key={r} value={r}>
                R{r}
                {r === state.head ? ', latest' : ''}
              </option>
            ))}
          </select>
        )}
        {previews.length > 0 && (
          <nav className="tabs" id="tabs" aria-label="Review material">
            {(['document', 'prototype'] as const).map((name) => (
              <button
                type="button"
                key={name}
                data-surface={name}
                aria-current={surface === name ? 'page' : undefined}
                onClick={() => setSurface(name)}
              >
                {name === 'document' ? (
                  'Document'
                ) : (
                  <>
                    Prototype
                    {previews.length > 1 && <span className="tab-n">{previews.length}</span>}
                  </>
                )}
              </button>
            ))}
          </nav>
        )}
        <span className="brk" />
        {activity !== 'idle' && (
          <button
            type="button"
            className="live-pill"
            id="activityPill"
            data-k={activity}
            popoverTarget="outbox"
            aria-label={activityLabel}
          >
            <span className="ob-dot" data-k={activity} aria-hidden="true" />
            <span>{activityLabel}</span>
          </button>
        )}
        <button
          type="button"
          className="tool"
          id="annotate"
          data-action="annotate"
          aria-pressed={annot}
          disabled={readOnly}
          title={readOnly ? 'Older or closed reviews are read-only' : ''}
          onClick={() => setAnnotating(!annot)}
        >
          <svg className="i" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M4.2 2.4h7.6a2 2 0 012 2v4.5a2 2 0 01-2 2H7.7l-3.1 2.8v-2.8h-.4a2 2 0 01-2-2V4.4a2 2 0 012-2z" />
          </svg>
          Annotate
        </button>
        <DiagnosticsPanel
          state={state}
          post={controller.actions.report}
          dismiss={(issue) => void controller.actions.decide({ kind: 'dismiss', issue })}
          queue={(ids) => void controller.actions.diagnostics(ids, issueNote(state.issues, ids))}
        />
        <button
          type="button"
          className="tool"
          id="moreBtn"
          aria-label="Review actions"
          popoverTarget="moreMenu"
        >
          ⋯
        </button>
        <div id="moreMenu" popover="auto" role="menu" aria-label="Review actions">
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              hide('moreMenu');
              void copyText(state.review, 'review ID');
            }}
          >
            Copy review ID
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              hide('moreMenu');
              const root = document.getElementById('doc');
              if (root) void copyText(domOutline(root), 'DOM outline');
            }}
          >
            Copy DOM outline
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              hide('moreMenu');
              void copyText(resumeMessage(state.review), 'resume message');
            }}
          >
            Copy resume message
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              hide('moreMenu');
              controller.actions.check();
            }}
          >
            Reload review
          </button>
        </div>
        {collapsed && (
          <button
            type="button"
            className="tool rail-restore"
            id="railRestore"
            onClick={() => setCollapsed(false)}
          >
            Queue
            {(unsent > 0 || state.unreadCount > 0 || outstanding.length > 0) && (
              <span className="n">{unsent || state.unreadCount || outstanding.length}</span>
            )}
          </button>
        )}
      </header>
      <main className="stage" id="stage">
        <section
          className={`surface${surface === 'document' ? ' on' : ''}`}
          id="view-document"
          aria-label="Document"
          inert={surface !== 'document'}
          ref={view}
          onScroll={(e) => updateScroll(e.currentTarget)}
        >
          <article
            className={`doc${annot ? ' annotating' : ''}`}
            id="doc"
            onClick={pickBlock}
            onKeyDown={(e) => {
              if (e.key === 'Enter') pickBlock(e);
            }}
          >
            {(!snap.online || snap.parked) && (
              <p className="old" role="status">
                {snap.online ? 'Paused' : 'Disconnected'}. Last confirmed{' '}
                {snap.confirmedAt ? new Date(snap.confirmedAt).toLocaleTimeString() : 'never'}. Drafts stay on
                this device.{' '}
                <button type="button" className="link" onClick={controller.actions.check}>
                  Reconnect
                </button>
              </p>
            )}
            {state.revision !== state.head && (
              <div className="old">
                <p>You are reading revision {state.revision}, read-only.</p>
                <button
                  type="button"
                  className="btn"
                  onClick={() => void controller.actions.view(state.head)}
                >
                  Show revision {state.head}
                </button>
              </div>
            )}
            {state.closed !== 'open' && (
              <p className="old">This review was ended by the {state.closed}. Submitted work is kept.</p>
            )}
            {snap.storageError && (
              <p className="old" role="alert">
                {snap.storageError}
              </p>
            )}
            {snap.notice && (
              <p className="old" role="status">
                {snap.notice}{' '}
                <button type="button" className="link" onClick={() => controller.actions.notify('')}>
                  Dismiss
                </button>
              </p>
            )}
            <h1>{packet.title}</h1>
            <p className="by">
              {packet.project} · revision {state.revision}
            </p>
            <p className="lede">{packet.summary}</p>
            <p>{packet.outcome}</p>
            {packet.changes.length > 0 && (
              <div>
                <h2 className="pts-h">What changed in revision {state.revision}</h2>
                <ul className="points">
                  {packet.changes.map((c) => (
                    <li key={c.block}>
                      <b>{where(c.block)}.</b> {c.summary}
                      <button
                        type="button"
                        className="jump"
                        aria-label={`Go to changed section: ${where(c.block)}`}
                        onClick={() => reveal(c.block)}
                      >
                        <svg className="i" viewBox="0 0 16 16" aria-hidden="true">
                          <path d="M8 3v9.5M4 8.8l4 4 4-4" />
                        </svg>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {packet.documents.map((d) => (
              <section key={d.id} aria-label={d.title}>
                {packet.documents.length > 1 && <h2 className="doc-title">{d.title}</h2>}
                {d.blocks.map((b) => (
                  <BlockView
                    key={`${state.revision}:${b.id}`}
                    controller={controller}
                    state={state}
                    block={b}
                    annotating={annot}
                    annotate={annotate}
                    openPreview={(id) => {
                      setPreview(id);
                      setSurface('prototype');
                    }}
                    tag={
                      <>
                        {activeContext?.context === b.id && (
                          <button
                            type="button"
                            className="tag"
                            data-u="now"
                            aria-current="true"
                            onClick={() => {
                              setTab('questions');
                              setUp(true);
                            }}
                          >
                            {activeContext.id}
                          </button>
                        )}
                        {pins(b.id)}
                      </>
                    }
                  />
                ))}
              </section>
            ))}
            {packet.sources.length > 0 && (
              <>
                <h2>Sources</h2>
                <ul className="md-list">
                  {packet.sources.map((s) => (
                    <li key={s.id}>
                      {s.title}: <code>{s.uri}</code>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </article>
        </section>
        <section
          className={`surface${surface === 'prototype' ? ' on' : ''}`}
          id="view-prototype"
          aria-label="Prototype"
          inert={surface !== 'prototype'}
        >
          {current && (
            <div className="proto">
              {previews.length > 1 && (
                <div className="proto-bar">
                  <label className="proto-label" htmlFor="protoSelect">
                    Prototype
                  </label>
                  <select
                    id="protoSelect"
                    className="sel proto-sel"
                    aria-label="Choose prototype"
                    value={current.id}
                    onChange={(e) => setPreview(e.target.value)}
                  >
                    {previews.map((p, index) => (
                      <option key={p.id} value={p.id}>
                        {index + 1} / {previews.length} · {p.title}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <Preview
                key={`${state.revision}:${current.id}`}
                controller={controller}
                state={state}
                block={current}
                annotating={annot && surface === 'prototype'}
                annotate={annotate}
              />
            </div>
          )}
        </section>
        {back !== null && (
          <button
            type="button"
            className="float"
            onClick={() => {
              setSurface('document');
              if (view.current) view.current.scrollTop = back;
              setBack(null);
            }}
          >
            Back to your place
          </button>
        )}
      </main>

      <aside className={`side${up ? ' up' : ''}`} id="side" aria-label="Side queue">
        <div
          className="rail-resize"
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize side queue"
          onPointerDown={(e) => {
            if (matchMedia('(max-width:760px)').matches) return;
            e.preventDefault();
            const startX = e.clientX;
            const startWidth = document.getElementById('side')!.getBoundingClientRect().width;
            const move = (ev: PointerEvent) => {
              const next = Math.round(Math.max(300, Math.min(560, startWidth + (startX - ev.clientX))));
              setRailWidth(next);
            };
            const stop = () => {
              removeEventListener('pointermove', move);
              removeEventListener('pointerup', stop);
            };
            addEventListener('pointermove', move);
            addEventListener('pointerup', stop);
          }}
        />
        <button
          type="button"
          id="sheetBar"
          aria-expanded={up}
          onClick={() => setUp(true)}
          onPointerDown={(e) => {
            swipeY.current = e.clientY;
          }}
          onPointerUp={(e) => {
            if (swipeY.current !== null && swipeY.current - e.clientY >= 48) setUp(true);
            swipeY.current = null;
          }}
        >
          {urgent[0] && (
            <span className="tag" data-u="now">
              {urgent[0].id}
            </span>
          )}
          <span className="t">
            {urgent.length ? 'Needs your answer' : outstanding.length ? 'Can wait' : 'Questions and notes'}
            <small>
              {[
                urgent.length ? `${urgent.length} blocking` : '',
                outstanding.length > urgent.length ? `${outstanding.length - urgent.length} later` : '',
                notes ? `${notes} notes` : '',
              ]
                .filter(Boolean)
                .join(' · ') || 'Tap to open'}
            </small>
          </span>
        </button>
        <div
          className="side-t"
          role="tablist"
          aria-label="Side queue"
          onKeyDown={tabKeys}
          onPointerDown={(e) => {
            swipeY.current = e.clientY;
          }}
          onPointerUp={(e) => {
            if (
              swipeY.current !== null &&
              e.clientY - swipeY.current >= 48 &&
              matchMedia('(max-width:760px)').matches
            ) {
              setUp(false);
              requestAnimationFrame(() =>
                document.getElementById('sheetBar')?.focus({ preventScroll: true }),
              );
            }
            swipeY.current = null;
          }}
        >
          <button
            type="button"
            role="tab"
            id="tab-questions"
            aria-controls="pane"
            aria-selected={tab === 'questions'}
            tabIndex={tab === 'questions' ? 0 : -1}
            onClick={() => chooseTab('questions')}
          >
            Questions<span className="n">{outstanding.length || ''}</span>
          </button>
          <button
            type="button"
            role="tab"
            id="tab-notes"
            aria-controls="pane"
            aria-selected={tab === 'notes'}
            tabIndex={tab === 'notes' ? 0 : -1}
            onClick={() => chooseTab('notes')}
          >
            <span>
              <span className="your">Your </span>
              <span className="nt">notes</span>
            </span>
            <span className="n">{notes || ''}</span>
          </button>
          <button
            type="button"
            className="x rail-collapse"
            id="collapseRail"
            aria-label="Collapse side queue"
            title="Collapse side queue"
            onClick={() => setCollapsed(true)}
          >
            »
          </button>
          <button
            type="button"
            className="x"
            id="fold"
            aria-label="Close the queue"
            onClick={() => {
              setUp(false);
              requestAnimationFrame(() =>
                document.getElementById('sheetBar')?.focus({ preventScroll: true }),
              );
            }}
          >
            ×
          </button>
        </div>
        <div className="pane" id="pane" role="tabpanel" tabIndex={-1} aria-labelledby={`tab-${tab}`}>
          {tab === 'questions' ? (
            <QuestionsPane
              controller={controller}
              snap={snap}
              active={active}
              setActive={setActive}
              showContext={reveal}
            />
          ) : (
            <NotesPane
              controller={controller}
              snap={snap}
              active={activeNote}
              setActive={setActiveNote}
              showContext={reveal}
              annotate={() => {
                setAnnotating(true);
                setUp(false);
              }}
            />
          )}
        </div>
        <Outbox
          controller={controller}
          snap={snap}
          edit={editDraft}
          followUp={compose}
          showContext={reveal}
        />
        <div className="side-f" id="sideFoot">
          <button
            type="button"
            id="outboxBtn"
            data-action="outbox"
            popoverTarget="outbox"
            data-s={
              stuck
                ? 'retry'
                : unsent
                  ? 'ready'
                  : activity === 'sending' || activity === 'working'
                    ? 'working'
                    : activity === 'waiting'
                      ? 'waiting'
                      : activity === 'replied'
                        ? 'replied'
                        : ''
            }
          >
            {(activity === 'sending' ||
              activity === 'working' ||
              activity === 'waiting' ||
              activity === 'replied') &&
              !unsent &&
              !stuck && <span className="ob-dot" data-k={activity} aria-hidden="true" />}
            <span id="obLabel">
              {stuck
                ? 'Outbox: retry'
                : snap.pending
                  ? 'Sending…'
                  : unsent
                    ? 'Outbox'
                    : activity === 'working'
                      ? 'Agent working…'
                      : activity === 'waiting'
                        ? 'Sent'
                        : activity === 'replied'
                          ? 'Agent replied'
                          : 'Outbox'}
            </span>
            <span id="obSub">
              {stuck
                ? 'Pending on this device'
                : snap.pending
                  ? 'Saving on host'
                  : unsent
                    ? 'Review and send'
                    : activity === 'working'
                      ? openAcked > 0
                        ? `${openAcked} ${openAcked === 1 ? 'item' : 'items'} in progress`
                        : 'Reading your feedback'
                      : activity === 'waiting'
                        ? `Waiting for agent · ${openReceived} open`
                        : activity === 'replied'
                          ? `${state.unreadCount} unread in conversation`
                          : 'Nothing queued'}
            </span>
            {!snap.pending && unsent > 0 && (
              <span className="n" id="obCount">
                {unsent}
              </span>
            )}
            <svg className="i" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M4 10l4-4 4 4" />
            </svg>
          </button>
        </div>
      </aside>

      {selection && !composing && !readOnly && (
        <button
          type="button"
          className="btn"
          id="pick"
          data-action="annotate-selection"
          onPointerDown={(e) => e.preventDefault()}
          onClick={() => {
            annotate(selection);
            getSelection()?.removeAllRanges();
          }}
        >
          Add note
        </button>
      )}
      <div
        id="composer"
        popover="manual"
        role="dialog"
        aria-label="Note"
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            closeComposer();
          }
        }}
      >
        {note && (
          <>
            <div className="cp-h">
              <span className="pin">✎</span>
              <span>{note.where}</span>
              <button
                type="button"
                className="x"
                aria-label="Close and keep the draft"
                onClick={closeComposer}
              >
                ×
              </button>
            </div>
            {note.quote && <p className="quote">{note.quote}</p>}
            <Editor
              key={note.key}
              autoFocus
              controller={controller}
              snap={snap}
              draft={note}
              question={packet.questions.find((q) => q.id === note.questionId)}
              onQueued={() => {
                if (activeComposer.current === note.key) closeComposer();
              }}
            />
          </>
        )}
      </div>
      <div className="vh" role="status" aria-live="polite" id="live">
        {snap.notice}
      </div>
    </>
  );
}
