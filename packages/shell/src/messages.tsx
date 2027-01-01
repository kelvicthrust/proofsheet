// The Messages tab: what was sent, how far it got, and what the agent replied.
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { Question, State } from '../../contracts/src/index.ts';
import type { Controller, Snapshot } from './controller.ts';
import { Markdown } from './content.tsx';
import type { Draft } from './drafts.ts';
import { Thumb } from './files.tsx';
import { Ask, Chevron, Tick } from './icons.tsx';
import { pickupOffer, sameOffer, type Offer } from './pickup.ts';
import { itemSummary } from './rail.tsx';
import {
  againDraft,
  outcomeWords,
  resultWords,
  sentWords,
  thread,
  timeWords,
  type Outcome,
  type Sent,
  type SentItem,
  type SentLine,
  type Turn,
} from './thread.ts';

export const resumeMessage = (review: string) =>
  `Resume Proofsheet review ${review} on this host and check outstanding feedback.`;

type Shared = {
  controller: Controller;
  snap: Snapshot;
  where: (block: string) => string;
  showContext: (block: string) => void;
};

async function copy(text: string, notify: (s: string) => void) {
  try {
    await navigator.clipboard.writeText(text);
    notify('Copied.');
  } catch {
    notify(`Copy this text: ${text}`);
  }
}

/** Feedback is waiting and nobody is listening: say so, and offer the ways to reach the agent. */
function Pickup({ controller, snap }: { controller: Controller; snap: Snapshot }) {
  const [confirmation, setConfirmation] = useState<Offer | null>(null);
  const place = useRef<HTMLElement>(null);
  const state = snap.state!;
  const contact = state.recontact;
  const offer = pickupOffer(state);
  const live = snap.online && !snap.parked && snap.ending === 'idle';
  const confirming = live && sameOffer(offer, confirmation);
  useEffect(() => {
    if (!confirming) setConfirmation(null);
  }, [confirming]);
  if (state.presence.listener !== 'absent') return null;
  if (!state.openItems.length && !snap.sent.some((s) => s.receipt.sequence > state.cursor)) return null;
  const local = snap.reconnect;
  const status = local?.busy
    ? 'pending'
    : contact.state === 'idle' && local && sameOffer(local.offer, offer)
      ? local.state
      : contact.state;
  const words: Record<string, string> = {
    pending: 'Notifying the chat…',
    requested:
      contact.delivery === 'nextTurn' ? 'The chat will see this on its next turn.' : 'The chat was notified.',
    unknown: 'Could not confirm that the chat was notified.',
    unavailable: 'The original chat is unavailable.',
  };
  const eligible = status === 'idle' && offer && local?.offer.batchId !== offer.batchId;
  return (
    <section className="reach" aria-label="Reach the agent" tabIndex={-1} ref={place}>
      <p>The agent isn’t listening right now. Everything you sent is saved.</p>
      {state.closed !== 'open' && <p>The review has ended. Copy the message to recover final work.</p>}
      {contact.retryAfter && <p>Check again after {timeWords(contact.retryAfter)}.</p>}
      {(words[status] || contact.retryAfter || !live) && (
        <p role="status">
          {words[status]}{' '}
          <button type="button" className="link" disabled={local?.busy} onClick={controller.actions.check}>
            Check again
          </button>
        </p>
      )}
      {eligible && confirming && confirmation ? (
        <div role="group" aria-label="Confirm notifying the chat">
          <p>
            Ask the original {confirmation.source} “<bdi>{confirmation.target}</bdi>” to pick up what you
            sent, by {confirmation.method}. {confirmation.usage}
          </p>
          <div className="acts r">
            <button
              type="button"
              className="btn q2"
              onClick={() => {
                setConfirmation(null);
                place.current?.focus({ preventScroll: true });
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                setConfirmation(null);
                void controller.actions.reconnect(confirmation);
              }}
            >
              Notify the chat
            </button>
          </div>
        </div>
      ) : (
        <p className="acts">
          {eligible && (
            <button type="button" className="btn alt" disabled={!live} onClick={() => setConfirmation(offer)}>
              Notify the original chat…
            </button>
          )}
          <button
            type="button"
            className="link"
            onClick={() => void copy(resumeMessage(state.review), controller.actions.notify)}
          >
            Copy resume message
          </button>
        </p>
      )}
    </section>
  );
}

/** The question as it was asked. Its wording may have changed since, unless this answer still stands. */
function questionOf(
  item: SentItem,
  { packet, questions }: State,
  sameRevision: boolean,
): Question | undefined {
  if (!('question' in item)) return undefined;
  const stands = questions.some((q) => q.state === 'answered' && q.answer.itemId === item.id);
  return sameRevision || stands ? packet.questions.find((q) => q.id === item.question) : undefined;
}

/** One choice per finished note: add to it, or send it back. Either waits in the Outbox. */
function Again({
  controller,
  snap,
  line,
  revision,
  about,
  close,
}: Pick<Shared, 'controller' | 'snap'> & {
  line: SentLine;
  revision: number;
  about: string;
  close: () => void;
}) {
  const id = useId();
  const state = snap.state!;
  const finished = line.result!.outcome === 'applied' || line.result!.outcome === 'answered';
  const [kind, setKind] = useState<'follow' | 'reopen'>(finished ? 'reopen' : 'follow');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const add = async () => {
    setSaving(true);
    const draft = againDraft(kind, line, revision, state, about, note);
    const problem = await controller.actions.add(
      draft,
      state.packet.questions.find((q) => q.id === draft.questionId),
    );
    setSaving(false);
    if (problem) setError(problem);
    else close();
  };
  return (
    <div
      className="again"
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.nativeEvent.isComposing) return;
        e.stopPropagation();
        close();
      }}
    >
      {finished && (
        <fieldset>
          <legend className="vh">What should happen to this note?</legend>
          <label className="opt">
            <input type="radio" name={id} checked={kind === 'follow'} onChange={() => setKind('follow')} />
            <span>Follow up</span>
            <small>The note stays done. Your message is added.</small>
          </label>
          <label className="opt">
            <input
              type="radio"
              name={id}
              autoFocus
              checked={kind === 'reopen'}
              onChange={() => setKind('reopen')}
            />
            <span>Reopen</span>
            <small>The note goes back to the agent as not finished.</small>
          </label>
        </fieldset>
      )}
      <label className="fl" htmlFor={`${id}-note`}>
        {kind === 'reopen' ? 'What still needs work? (optional)' : 'Your message'}
      </label>
      <textarea
        id={`${id}-note`}
        rows={2}
        autoFocus={!finished}
        value={note}
        onChange={(e) => {
          setError('');
          setNote(e.target.value);
        }}
      />
      {error && (
        <p className="warn-line" role="alert">
          {error}
        </p>
      )}
      <div className="acts r">
        <button type="button" className="btn q2" onClick={close}>
          Cancel
        </button>
        <button
          type="button"
          className="btn"
          disabled={saving || (kind === 'follow' && !note.trim())}
          onClick={() => void add()}
        >
          Add to Outbox
        </button>
      </div>
    </div>
  );
}

/** What the item says, and the question as it was asked while that wording is still known. */
function wordsOf(line: SentLine, turnRevision: number, state: State) {
  const sameRevision = (line.originalRevision ?? turnRevision) === state.revision;
  const question = questionOf(line.about, state, sameRevision);
  const id = 'question' in line.about ? line.about.question : undefined;
  return {
    sameRevision,
    fallback: !question && Boolean(id),
    asked: question?.prompt ?? (id && `Question ${id}`),
    words: itemSummary(line.about, question),
  };
}

/** One thing the owner sent, as they put it. */
function Said({ line, turn, number, ...shared }: Shared & { line: SentLine; turn: Sent; number: number }) {
  const { controller, snap, where, showContext } = shared;
  const { item, about, follows } = line;
  const { sameRevision, asked, words, fallback } = wordsOf(line, turn.revision, snap.state!);
  const here = 'anchor' in about && sameRevision ? about.anchor?.block : undefined;
  const files = 'files' in item ? (item.files ?? []) : [];
  // Its question may have changed since, even if this follow-up is from the current revision.
  const before = follows && wordsOf({ ...line, ...follows }, follows.originalRevision, snap.state!).words;
  return (
    <li className="it" data-item={item.id}>
      {number > 0 && <span className="pin">{number}</span>}
      <div>
        {asked && (
          <p className="q-l" title={fallback ? asked : undefined}>
            {asked}
          </p>
        )}
        {before && <p className="q-l">Follow-up to “{before}”</p>}
        <p className={asked ? 'said-m v' : 'said-m'}>
          {item.kind === 'reopen' ? `Reopened: ${words}` : words}
        </p>
        {about.kind === 'answer' && about.note && <p className="said-m">{about.note}</p>}
        {item.kind === 'reopen' && item.note && <p className="said-m">{item.note}</p>}
        {files.map((digest, i) => (
          <Thumb key={digest} controller={controller} digest={digest} name={`Sent image ${i + 1}`} />
        ))}
        {here && (
          <button type="button" className="link" data-action="show-context" onClick={() => showContext(here)}>
            On “{where(here)}”<span className="vh">, show in the review</span>
          </button>
        )}
      </div>
    </li>
  );
}

/** Long sends start short, so the reply stays close. */
const SHOWN = 4;

function SentTurn({ turn, ...shared }: Shared & { turn: Sent }) {
  const [all, setAll] = useState(turn.lines.length <= SHOWN + 1);
  const items = shared.snap.state!.openItems.filter((i) => i.batchId === turn.batchId);
  const working = items.some((i) => i.status === 'acknowledged');
  let notes = 0;
  const lines = turn.lines.map((line) => ({
    line,
    number:
      line.item.kind === 'message' || line.follows || ('question' in line.about && line.about.question)
        ? 0
        : ++notes,
  }));
  return (
    <article className="turn mine" data-batch={turn.batchId}>
      <h3 className="vh">{sentWords(turn.lines)}</h3>
      <ul className="bub">
        {(all ? lines : lines.slice(0, SHOWN)).map(({ line, number }) => (
          <Said key={line.item.id} line={line} turn={turn} number={number} {...shared} />
        ))}
        {!all && (
          <li className="it">
            <button type="button" className="link" onClick={() => setAll(true)}>
              Show all {lines.length}
            </button>
          </li>
        )}
      </ul>
      {turn.active ? (
        <>
          <p className="now" role="status">
            <span className="ob-dot" data-k={working ? 'working' : 'waiting'} aria-hidden="true" />
            <b>{working ? 'The agent is working on it' : 'Waiting for the agent'}</b>
          </p>
          <p className="when">
            Saved {timeWords(turn.at)}
            {turn.pickedUp && `, picked up ${timeWords(turn.pickedUp)}`}
          </p>
        </>
      ) : (
        <p className="when">Sent {timeWords(turn.at)}</p>
      )}
    </article>
  );
}

/** What the agent did with one item, and the way to answer that. */
function Result({
  outcome: { line, result, current },
  controller,
  snap,
}: Pick<Shared, 'controller' | 'snap'> & { outcome: Outcome }) {
  const state = snap.state!;
  const [again, setAgain] = useState(false);
  const row = useRef<HTMLLIElement>(null);
  const { item, about } = line;
  // A batch and its items share one revision, which the line keeps.
  const revision = line.originalRevision ?? state.revision;
  const { asked, words, fallback } = wordsOf(line, revision, state);
  const finished = result.outcome === 'applied' || result.outcome === 'answered';
  const needs = result.outcome === 'clarify' && current && !line.followed && !line.reopened;
  const waiting: Draft | undefined = Object.values(snap.drafts).find(
    ({ data }) => data.key.startsWith('n:') && data.follows === item.id && data.queued,
  )?.data;
  const frozen = snap.pending?.reserved.some((r) => r.key === waiting?.key);
  const open = state.revision === state.head && state.closed === 'open';
  const can = current && open && about.kind !== 'approval' && !line.reopened && !waiting && !again;
  const subject = asked ?? words;
  const label =
    result.outcome !== 'clarify' || needs
      ? outcomeWords[result.outcome]
      : line.followed
        ? 'You followed up'
        : 'Asked for clarification';
  return (
    <li className={needs ? 'res needs' : 'res'} tabIndex={-1} ref={row}>
      {finished ? <Tick /> : <Ask />}
      <div>
        <p className="what">
          <b>{label}:</b> {fallback ? <span title={subject}>{subject}</span> : subject}
        </p>
        {result.reason && (
          <div className="why">
            <Markdown source={result.reason} />
          </div>
        )}
      </div>
      {can && (
        <button
          type="button"
          className="link fu"
          aria-label={`Follow up on “${subject}”`}
          onClick={() => setAgain(true)}
        >
          Follow up
        </button>
      )}
      {!current ? null : line.reopened ? (
        <p className="undo">You reopened this.</p>
      ) : frozen ? (
        <p className="undo" role="status">
          Waiting for confirmation of this send.
        </p>
      ) : waiting ? (
        <p className="undo" role="status">
          {waiting.reopen ? 'Reopens when you send.' : 'Your follow-up goes with your next send.'}{' '}
          <button type="button" className="link" onClick={() => controller.actions.discard(waiting)}>
            Undo
          </button>
        </p>
      ) : again ? (
        <Again
          controller={controller}
          snap={snap}
          line={line}
          revision={revision}
          about={words}
          close={() => {
            setAgain(false);
            row.current?.focus({ preventScroll: true });
          }}
        />
      ) : null}
    </li>
  );
}

function ReplyTurn({
  turn,
  ...shared
}: Pick<Shared, 'controller' | 'snap'> & { turn: Extract<Turn, { kind: 'reply' }> }) {
  const { outcomes } = turn;
  const list = (
    <ul className="results">
      {outcomes.map((outcome) => (
        <Result key={outcome.line.item.id} outcome={outcome} {...shared} />
      ))}
    </ul>
  );
  const done = outcomes.every(({ result }) => result.outcome === 'applied' || result.outcome === 'answered');
  // New results with something to read stay open until they have been read.
  const [open] = useState(turn.unread && outcomes.some(({ result }) => result.reason));
  return (
    <article
      className={turn.unread ? 'turn theirs unread' : 'turn theirs'}
      data-unread={turn.unread ? '' : undefined}
    >
      <h3>
        Agent <time dateTime={turn.at}>{timeWords(turn.at)}</time>
        {turn.unread && <span className="vh">, new</span>}
      </h3>
      {outcomes.length > 1 && done ? (
        <details className="all" open={open}>
          <summary>
            <Tick />
            <b>{resultWords(outcomes)}</b>
            <Chevron />
          </summary>
          {list}
        </details>
      ) : (
        outcomes.length > 0 && list
      )}
      <div className="voice">
        <Markdown source={turn.text} />
      </div>
    </article>
  );
}

function TurnView({ turn, ...shared }: Shared & { turn: Turn }) {
  if (turn.kind === 'closure')
    return (
      <p className="ended">
        {turn.actor === 'owner' ? 'You' : 'The agent'} ended the review, {timeWords(turn.at)}
      </p>
    );
  return turn.kind === 'reply' ? (
    <ReplyTurn turn={turn} controller={shared.controller} snap={shared.snap} />
  ) : (
    <SentTurn turn={turn} {...shared} />
  );
}

type Place = { bottom: number; own: number; height: number; placed: boolean; last: number; resized: number };

/** Puts what was at the bottom back there. */
function hold(pane: HTMLElement, now: Place) {
  pane.scrollTop = now.bottom - pane.clientHeight;
  now.own = pane.scrollTop;
}

/** Notes where the reader has scrolled to. */
function noteScroll(pane: HTMLElement, now: Place) {
  if (pane.scrollTop === now.own) return;
  // Safari starts from the top again when the panel changes shape for the keyboard.
  if (performance.now() - now.resized < 150) return hold(pane, now);
  now.own = pane.scrollTop;
  now.bottom = pane.scrollTop + pane.clientHeight;
}

/**
 * Opens at the first new reply, or at the end. After that only the owner scrolls, except that a new
 * turn is followed from the end, and what sat above the Outbox stays there as the Outbox grows.
 */
function useThreadScroll(ready: boolean, last: number, ownLast: boolean, unread: number) {
  const at = useRef<Place>({ bottom: 0, own: 0, height: 0, placed: false, last: 0, resized: 0 });
  const place = (pane: HTMLElement) => {
    const now = at.current;
    // On later arrivals, don't jump back to a new-replies bar the reader has passed.
    const fresh = !now.placed || (!ownLast && unread === 1) ? pane.querySelector('.fresh') : null;
    pane.scrollTop = fresh
      ? fresh.getBoundingClientRect().top - pane.getBoundingClientRect().top + pane.scrollTop
      : pane.scrollHeight;
    Object.assign(now, { own: pane.scrollTop, bottom: pane.scrollTop + pane.clientHeight, placed: true });
  };
  const placing = useRef(place);
  useLayoutEffect(() => {
    placing.current = place;
  });
  useLayoutEffect(() => {
    const pane = document.getElementById('pane')!;
    const now = at.current;
    if (!ready) return;
    // A closed phone panel has no height. It reopens where it was, unless something came meanwhile.
    if (!pane.clientHeight) {
      if (last !== now.last) now.placed = false;
      return;
    }
    // A reply can arrive before the browser reports the last scroll.
    noteScroll(pane, now);
    const followed = now.bottom >= now.height - 40;
    if (!now.placed || (last !== now.last && (ownLast || followed))) place(pane);
    now.last = last;
    now.height = pane.scrollHeight;
  }, [ready, last]);
  useEffect(() => {
    const pane = document.getElementById('pane')!;
    const now = at.current;
    const scrolled = () => noteScroll(pane, now);
    const sizes = new ResizeObserver(() => {
      now.resized = performance.now();
      if (!pane.clientHeight || !ready) return;
      if (!now.placed) placing.current(pane);
      else {
        now.bottom = Math.max(now.bottom, pane.clientHeight);
        hold(pane, now);
      }
      now.last ||= last;
      now.height = pane.scrollHeight;
    });
    // Expanding older exchanges or marking replies read changes the content without resizing the pane.
    const content = new ResizeObserver(() => {
      if (pane.clientHeight) now.height = pane.scrollHeight;
    });
    content.observe(pane.querySelector('.thread')!);
    pane.addEventListener('scroll', scrolled);
    sizes.observe(pane);
    return () => {
      pane.removeEventListener('scroll', scrolled);
      sizes.disconnect();
      content.disconnect();
    };
  }, [ready]);
}

export function MessagesPane(shared: Shared) {
  const { controller, snap } = shared;
  const state = snap.state!;
  // On tab return, stale history must not consume the initial scroll placement.
  const [loaded, setLoaded] = useState(snap.entries.at(-1)?.sequence === state.cursor);
  useEffect(() => {
    let current = true;
    void controller.actions.history().then(() => {
      if (current) setLoaded(true);
    });
    return () => {
      current = false;
    };
  }, [state.cursor]);
  const { earlier, turns, unread } = thread(snap.entries, state);
  const sent = earlier.filter((t) => t.kind === 'sent').length;
  const first = turns.findIndex((t) => t.kind === 'reply' && t.unread);
  const n = unread.length;
  const end = turns.at(-1);
  useThreadScroll(loaded, end?.sequence ?? 0, end?.kind === 'sent', n);
  // Contents load images, so they mount only once opened.
  const [older, setOlder] = useState(false);
  const view = (list: Turn[]) => list.map((turn) => <TurnView key={turn.sequence} turn={turn} {...shared} />);
  return (
    <div className="thread">
      {snap.notice && (
        <p className="notice" role="status">
          {snap.notice}
        </p>
      )}
      {!snap.entries.some((e) => e.kind === 'batch' || e.kind === 'reply') && (
        <p className="empty">
          {loaded
            ? 'Nothing sent yet. What you send and what the agent replies will show here.'
            : 'Loading messages…'}
        </p>
      )}
      {earlier.length > 0 && (
        <details className="earlier" data-section="earlier" onToggle={(e) => setOlder(e.currentTarget.open)}>
          <summary>
            <Chevron />
            {sent} earlier {sent === 1 ? 'exchange' : 'exchanges'}
          </summary>
          {older && view(earlier)}
        </details>
      )}
      {view(first < 0 ? turns : turns.slice(0, first))}
      {n > 0 && (
        <section aria-label="New replies" className="fresh">
          <div className="newbar">
            <b>{n === 1 ? '1 new reply' : `${n} new replies`}</b>
            <button
              type="button"
              className="link"
              onClick={() => {
                // This bar is about to go.
                document.getElementById('tab-messages')?.focus({ preventScroll: true });
                void controller.actions.decide({ kind: 'read', through: unread.at(-1)! });
              }}
            >
              {n === 1 ? 'Mark as read' : n === 2 ? 'Mark both as read' : 'Mark all as read'}
            </button>
          </div>
          {view(turns.slice(first))}
        </section>
      )}
      <Pickup controller={controller} snap={snap} />
    </div>
  );
}
