import { DiagnosticsPanel, issueNote } from './diagnostics.tsx';
// D7 frame: Contents, header, stage, side rail with its tabs and Outbox, and the parent-owned note composer.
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
import { BlockView, Preview } from './content.tsx';
import { aim, elementTarget, locate, markPicked, rangeTarget, type Target } from './targeting.ts';
import { createController, type Controller, type Snapshot } from './controller.ts';
import { newDraft, type Draft } from './drafts.ts';
import { Gate, ProofsheetMark } from './Gate.tsx';
import { PrototypeMenu } from './PrototypeMenu.tsx';
import { clipScalar, domOutline, normalizeTitle } from './outline.ts';
import { flash, bringIntoView } from './highlight.ts';
import { Fold } from './icons.tsx';
import { MessagesPane, resumeMessage } from './messages.tsx';
import { Outbox, OutboxBar, outboxOf } from './outbox.tsx';
import { useKeyboard } from './keyboard.ts';
import { isWaiting, questionKey } from './approvals.ts';
import { Editor, groupOf, NotesPane, QuestionsPane } from './rail.tsx';

const controllers = new Map<string, Controller>();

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

type Tab = 'questions' | 'notes' | 'messages';
const tabs: Tab[] = ['questions', 'notes', 'messages'];
const onPhone = () => matchMedia('(max-width:760px)').matches;

const hide = (id: string) => {
  const element = document.getElementById(id);
  if (element?.matches(':popover-open')) element.hidePopover();
};

function Shell({ controller, snap }: { controller: Controller; snap: Snapshot }) {
  const state = snap.state!;
  const { packet } = state;
  const [params, setParams] = useSearchParams();
  const [tab, setTab] = useState<Tab>('questions');
  const [surface, setSurface] = useState<'document' | 'prototype'>('document');
  const [active, setActive] = useState<string | null>(() => {
    const unresolved = state.packet.questions.filter(
      (q) =>
        !isWaiting(q, { ...snap, state }) &&
        groupOf(
          q,
          state.questions.find((x) => x.id === q.id),
        ) !== 'settled',
    );
    return (unresolved.find((q) => q.required) ?? unresolved[0])?.id ?? null;
  });
  const [sending, setSending] = useState(false);
  const [notify, setNotify] = useState(true);
  const tight = useKeyboard();
  const [activeNote, setActiveNote] = useState<string | null>(null);
  const [annotating, setAnnotating] = useState(false);
  const [atTop, setAtTop] = useState(true);
  const [activeSection, setActiveSection] = useState<string | null>(null);
  const jumpTop = useRef<number | null>(null);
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
    // A phone returns to the page, so the Outbox is closed there too.
    if (!next && onPhone()) setSending(false);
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
    setSending(false);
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
    if (!composing) {
      hide('composer');
      return;
    }
    element.showPopover();
    element.style.left = element.style.top = element.style.maxHeight = '';
    const stage = document.getElementById('stage')!;
    // Beside the target when it is on screen, else in the stage's lower corner.
    const start = stage.getBoundingClientRect();
    const target =
      surface === 'document' && composing.anchor
        ? locate(composing.anchor)?.getBoundingClientRect()
        : undefined;
    const under = target && target.bottom + 12 + element.offsetHeight <= start.bottom - 8;
    // The note grows as it is typed. Fit it again each time so its buttons stay on screen.
    const fit = () => {
      if (matchMedia('(max-width:760px)').matches) {
        element.style.left = element.style.top = element.style.maxHeight = '';
        return;
      }
      const room = stage.getBoundingClientRect();
      element.style.maxHeight = `${room.height - 16}px`;
      const width = element.offsetWidth;
      const height = element.offsetHeight;
      const left = target ? target.left : room.right - width - 16;
      // Under its target it grows down. Above it, or in the corner, it grows up.
      const top = under ? target.bottom + 12 : (target ? target.top - 12 : room.bottom - 16) - height;
      element.style.left = `${Math.max(room.left + 10, Math.min(left, room.right - width - 10))}px`;
      element.style.top = `${Math.max(room.top + 8, Math.min(top, room.bottom - height - 8))}px`;
    };
    fit();
    const sizes = new ResizeObserver(fit);
    sizes.observe(element, { box: 'border-box' });
    sizes.observe(stage);
    return () => sizes.disconnect();
  }, [composing?.key]);
  // Keep the exact target marked while its note is open.
  useEffect(() => {
    const target = surface === 'document' && composing?.anchor && locate(composing.anchor);
    return target ? markPicked(target) : undefined;
  }, [composing?.key, surface]);

  const aimed = useRef<HTMLElement | null>(null);
  const aimAt = (element: HTMLElement | null) => {
    if (aimed.current === element) return;
    delete aimed.current?.dataset.aim;
    aimed.current = element;
    if (element) element.dataset.aim = '';
  };
  useEffect(() => {
    if (!annot) aimAt(null);
  }, [annot]);

  // Contents passes the entry to bring to the top. Other links show and highlight their section.
  const reveal = (block: string, entry?: string) => {
    setUp(false);
    setBack(view.current?.scrollTop ?? 0);
    jumpTop.current = null;
    if (!entry && previews.some((p) => p.id === block)) {
      setPreview(block);
      setSurface('prototype');
      requestAnimationFrame(() => {
        const frame = document.querySelector<HTMLElement>('#view-prototype .frame');
        if (frame) flash(frame);
      });
      return;
    }
    setSurface('document');
    requestAnimationFrame(() => {
      const element = document.getElementById(`block-${block}`);
      if (entry && view.current) {
        document.getElementById(entry)?.scrollIntoView({ block: 'start' });
        jumpTop.current = view.current.scrollTop;
        setActiveSection(entry);
      } else if (element && view.current) {
        bringIntoView(element, view.current);
        flash(element);
      }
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
  }, [surface]);

  // A new revision or review view starts where the address points, else where this tab left off.
  const place = `proofsheet:view:${state.serviceId}:${state.review}:${state.epoch}:${state.revision}`;
  useEffect(() => {
    jumpTop.current = null;
    const block = params.get('block');
    if (block) document.getElementById(`block-${block}`)?.scrollIntoView();
    else if (view.current) view.current.scrollTop = Number(sessionStorage.getItem(place) ?? 0);
    setAtTop((view.current?.scrollTop ?? 0) < 8);
    setComposing(null);
  }, [place]);

  const updateScroll = (scroller: HTMLElement) => {
    sessionStorage.setItem(place, String(Math.round(scroller.scrollTop)));
    setAtTop(scroller.scrollTop < 8);
    markCurrent(scroller);
  };

  // Contents marks one entry: the last document or heading to reach the top of the reading area.
  const markCurrent = (scroller: HTMLElement) => {
    // Nearby headings and short final entries can share a destination. Keep the pick until movement.
    if (jumpTop.current === scroller.scrollTop) return;
    jumpTop.current = null;
    const entries = packet.documents.flatMap((d) => [
      `document-${d.id}`,
      ...d.blocks.filter((b) => b.kind === 'heading').map((b) => `block-${b.id}`),
    ]);
    const cutoff = scroller.getBoundingClientRect().top + 60;
    const reached = entries.filter((id) => {
      const el = document.getElementById(id);
      return el && el.getBoundingClientRect().top <= cutoff;
    });
    let current = reached.at(-1) ?? entries[0]!;
    if (scroller.scrollTop > 0 && scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1)
      current = entries.at(-1)!;
    setActiveSection(current);
  };

  const jump = (entry: string, block: string) => {
    hide('toc');
    reveal(block, entry);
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
          requestAnimationFrame(() =>
            document.getElementById('phoneQuestions')?.focus({ preventScroll: true }),
          );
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
    if (!annot || !getSelection()?.isCollapsed) return;
    const element = aim(e.target as Element, blocks);
    const target = element && elementTarget(element);
    if (!target) return;
    e.preventDefault();
    annotate(target);
  };

  const open = state.packet.questions.filter(
    (q) =>
      !isWaiting(q, { ...snap, state }) &&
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
  const notes = drafts.filter((d) => d.key.startsWith('n:')).length;
  const box = outboxOf(snap);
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
  const awaitingAgent = openReceived + openAcked;
  const agentWorking = state.presence.listener === 'busy' && awaitingAgent > 0;
  const activity: 'sending' | 'retry' | 'working' | 'waiting' | 'replied' | 'idle' = stuck
    ? 'retry'
    : snap.pending
      ? 'sending'
      : !snap.online || snap.parked
        ? 'idle'
        : agentWorking
          ? 'working'
          : awaitingAgent > 0
            ? 'waiting'
            : state.unreadCount > 0
              ? 'replied'
              : 'idle';
  const notifying =
    activity === 'waiting' && (Boolean(snap.reconnect?.busy) || state.recontact.state === 'pending');
  const requested = activity === 'waiting' && !notifying && state.recontact.state === 'requested';
  const activityLabel =
    activity === 'retry'
      ? 'Not sent'
      : activity === 'sending'
        ? 'Sending feedback…'
        : activity === 'working'
          ? 'Agent working…'
          : notifying
            ? 'Notifying agent…'
            : requested
              ? 'Chat notified · waiting for agent'
              : activity === 'waiting'
                ? 'Sent · waiting for agent'
                : activity === 'replied'
                  ? `Agent replied (${state.unreadCount} new)`
                  : '';
  const activeContext = packet.questions.find((q) => q.id === active);

  const editDraft = (draft: Draft) => {
    setSending(false);
    setUp(true);
    if (draft.questionId && draft.key === questionKey(draft.questionId)) {
      setTab('questions');
      setActive(draft.questionId);
    } else {
      setTab('notes');
      setActiveNote(draft.key);
    }
  };
  // A phone has no collapsed panel, so opening it there keeps the desktop choice.
  const uncollapse = () => {
    if (!onPhone()) setCollapsed(false);
  };
  const openTab = (next: Tab) => {
    setTab(next);
    uncollapse();
    setUp(true);
  };
  const openOutbox = () => {
    uncollapse();
    setUp(true);
    setSending(true);
  };
  const closeOutbox = () => {
    setSending(false);
    requestAnimationFrame(() => document.getElementById('outboxBtn')?.focus({ preventScroll: true }));
  };
  const tabKeys = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const step = e.key === 'ArrowRight' ? 1 : tabs.length - 1;
    const next = tabs[(tabs.indexOf(tab) + step) % tabs.length]!;
    setTab(next);
    document.getElementById(`tab-${next}`)?.focus();
  };
  // What was just above the Outbox stays just above it as the panel opens and grows.
  const pane = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = pane.current!;
    if (tab !== 'messages') return;
    // Where the bottom edge was in the content. Only the owner's own scrolling moves it.
    let bottom = element.scrollTop + element.clientHeight;
    let own = element.scrollTop;
    let resized = 0;
    const hold = () => {
      element.scrollTop = bottom - element.clientHeight;
      own = element.scrollTop;
    };
    const scrolled = () => {
      if (element.scrollTop === own) return;
      // Safari starts from the top again when the panel changes shape for the keyboard.
      if (performance.now() - resized < 150) hold();
      else bottom = element.scrollTop + element.clientHeight;
    };
    const sizes = new ResizeObserver(() => {
      resized = performance.now();
      // A closed phone panel has no height, so its first real size starts from the top.
      bottom = Math.max(bottom, element.clientHeight);
      hold();
    });
    element.addEventListener('scroll', scrolled);
    sizes.observe(element);
    return () => {
      element.removeEventListener('scroll', scrolled);
      sizes.disconnect();
    };
  }, [tab]);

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
      {surface === 'document' && (
        <nav className="nav" id="nav" aria-label="Contents" data-top={atTop ? '' : undefined}>
          <button
            type="button"
            className="tool"
            id="tocBtn"
            aria-label="Contents"
            popoverTarget="toc"
            onClick={() => view.current && markCurrent(view.current)}
          >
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
                  aria-current={activeSection === `document-${d.id}` ? 'location' : undefined}
                  onClick={() => {
                    setParams({ revision: String(state.revision), document: d.id }, { replace: true });
                    jump(`document-${d.id}`, d.blocks[0]!.id);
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
                        aria-current={activeSection === `block-${b.id}` ? 'location' : undefined}
                        onClick={() => {
                          setParams(
                            { revision: String(state.revision), document: d.id, block: b.id },
                            { replace: true },
                          );
                          jump(`block-${b.id}`, b.id);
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
      )}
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
            <button
              type="button"
              data-surface="document"
              aria-current={surface === 'document' ? 'page' : undefined}
              onClick={() => setSurface('document')}
            >
              Document
            </button>
            <PrototypeMenu
              previews={previews}
              selectedId={current?.id}
              active={surface === 'prototype'}
              onActivate={() => setSurface('prototype')}
              onSelect={(id) => {
                setPreview(id);
                setSurface('prototype');
              }}
            />
          </nav>
        )}
        <span className="brk" />
        {activity !== 'idle' && (
          <button
            type="button"
            className="live-pill"
            id="activityPill"
            data-k={activity}
            onClick={() => (activity === 'retry' ? openOutbox() : openTab('messages'))}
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
            {(box.count > 0 || state.unreadCount > 0 || outstanding.length > 0) && (
              <span className="n">{box.count || state.unreadCount || outstanding.length}</span>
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
            onPointerOver={(e) => {
              if (annot) aimAt(aim(e.target as Element, blocks));
            }}
            onPointerLeave={() => aimAt(null)}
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
            <h1 id={packet.documents.length === 1 ? `document-${packet.documents[0]!.id}` : undefined}>
              {packet.title}
            </h1>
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
              <section
                key={d.id}
                id={packet.documents.length > 1 ? `document-${d.id}` : undefined}
                aria-label={d.title}
              >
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
                            data-u={activeContext.required ? 'now' : undefined}
                            aria-current="true"
                            onClick={() => {
                              openTab('questions');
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

      <aside
        className={`side${up ? ' up' : ''}${sending ? ' sending' : ''}`}
        id="side"
        aria-label="Side queue"
      >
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
        <div
          id="sheetBar"
          role="group"
          aria-label="Review panel"
          onPointerDown={(e) => {
            swipeY.current = e.clientY;
          }}
          onPointerUp={(e) => {
            if (swipeY.current !== null && swipeY.current - e.clientY >= 48) setUp(true);
            swipeY.current = null;
          }}
        >
          <button type="button" id="phoneQuestions" onClick={() => openTab('questions')}>
            Questions <span className="n">{outstanding.length || ''}</span>
          </button>
          <button type="button" id="phoneMessages" onClick={() => openTab('messages')}>
            Messages <span className="n">{state.unreadCount || ''}</span>
          </button>
          <button type="button" id="phoneOutbox" data-s={box.kind} onClick={openOutbox}>
            {box.failed ? 'Not sent' : 'Outbox'} {!box.failed && box.count > 0 && <span>{box.count}</span>}
          </button>
        </div>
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
                document.getElementById('phoneQuestions')?.focus({ preventScroll: true }),
              );
            }
            swipeY.current = null;
          }}
        >
          {(
            [
              ['questions', 'Questions', outstanding.length],
              ['notes', 'Notes', notes],
              ['messages', 'Messages', state.unreadCount],
            ] as const
          ).map(([id, label, count]) => (
            <button
              type="button"
              role="tab"
              key={id}
              id={`tab-${id}`}
              aria-controls="pane"
              aria-selected={tab === id}
              tabIndex={tab === id ? 0 : -1}
              onClick={() => setTab(id)}
            >
              {label} <span className="n">{count || ''}</span>
            </button>
          ))}
          <button
            type="button"
            className="x rail-collapse"
            id="collapseRail"
            aria-label="Collapse side queue"
            title="Collapse side queue"
            onClick={() => setCollapsed(true)}
          >
            <Fold />
          </button>
          <button
            type="button"
            className="x"
            id="fold"
            aria-label="Close the queue"
            onClick={() => {
              setUp(false);
              requestAnimationFrame(() =>
                document.getElementById('phoneQuestions')?.focus({ preventScroll: true }),
              );
            }}
          >
            ×
          </button>
        </div>
        <div
          className={`pane${tab === 'messages' ? ' flush' : ''}`}
          id="pane"
          ref={pane}
          role="tabpanel"
          tabIndex={-1}
          aria-labelledby={`tab-${tab}`}
        >
          {tab === 'messages' ? (
            <MessagesPane controller={controller} snap={snap} where={where} showContext={reveal} />
          ) : tab === 'questions' ? (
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
        {sending ? (
          <Outbox
            controller={controller}
            snap={snap}
            box={box}
            tight={tight}
            notify={notify}
            setNotify={setNotify}
            close={closeOutbox}
            edit={editDraft}
            onSent={() => {
              setSending(false);
              setTab('messages');
              requestAnimationFrame(() =>
                document.getElementById('tab-messages')?.focus({ preventScroll: true }),
              );
            }}
          />
        ) : (
          <OutboxBar box={box} open={openOutbox} />
        )}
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
        {snap.notice || snap.said}
      </div>
    </>
  );
}
