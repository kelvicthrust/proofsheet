// The Messages tab: what was sent, how far it got, and what the agent replied.
import { useEffect, useId, useRef, useState } from 'react';
import type { Item, Question, State } from '../../contracts/src/index.ts';
import type { Controller, Snapshot } from './controller.ts';
import { Markdown } from './content.tsx';
import type { Draft } from './drafts.ts';
import { Thumb } from './files.tsx';
import { Chevron } from './icons.tsx';
import { Mark } from './outbox.tsx';
import { pickupOffer, sameOffer, type Offer } from './pickup.ts';
import { itemSummary } from './rail.tsx';
import {
  againDraft,
  outcomeWords,
  resultWords,
  sentWords,
  thread,
  timeWords,
  type ReplyEntry,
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
    <section className="turn reach" aria-label="Reach the agent" tabIndex={-1} ref={place}>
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

function Line({ line, turn, number, ...shared }: Shared & { line: SentLine; turn: Sent; number: number }) {
  const { controller, snap, where, showContext } = shared;
  const state = snap.state!;
  const [again, setAgain] = useState(false);
  const row = useRef<HTMLLIElement>(null);
  const { item, about, result } = line;
  const latest = state.revision === state.head && state.closed === 'open';
  const sameRevision = (line.originalRevision ?? turn.revision) === state.revision;
  const question = questionOf(about, state, sameRevision);
  const anchor = 'anchor' in about ? about.anchor : undefined;
  const here = anchor && sameRevision ? anchor.block : undefined;
  const words = itemSummary(about, question);
  const files = 'files' in item ? (item.files ?? []) : [];
  const waiting: Draft | undefined = Object.values(snap.drafts).find(
    ({ data }) => data.key.startsWith('n:') && data.follows === item.id && data.queued,
  )?.data;
  const frozen = snap.pending?.reserved.some((r) => r.key === waiting?.key);
  const approval = about.kind === 'approval';
  const more = [
    question?.prompt,
    'note' in about && about.kind === 'answer' ? about.note : undefined,
    here ? `On “${where(here)}”` : undefined,
  ].filter(Boolean);
  return (
    <li className="note" data-item={item.id} tabIndex={-1} ref={row}>
      {item.kind === 'message' ? (
        <span />
      ) : (
        <Mark item={about as Item & { question?: string }} number={number} />
      )}
      <div>
        <p className={item.kind === 'message' ? 'said-m' : 'v'}>
          {item.kind === 'reopen' ? `Reopened: ${words}` : words}
        </p>
        {item.kind === 'reopen' && item.note && <p className="m">{item.note}</p>}
        {more.map((text) => (
          <p className="m" key={text}>
            {text}
          </p>
        ))}
        {files.map((digest, i) => (
          <Thumb key={digest} controller={controller} digest={digest} name={`Sent image ${i + 1}`} />
        ))}
        {here && (
          <button
            type="button"
            className="link fu"
            data-action="show-context"
            onClick={() => showContext(here)}
          >
            Show in the review
          </button>
        )}
        {result && (
          <div className="out">
            <span className="tag" data-u={result.outcome === 'clarify' ? 'now' : 'done'}>
              {outcomeWords[result.outcome]}
            </span>
            {result.reason && (
              <div className="voice">
                <Markdown source={result.reason} />
              </div>
            )}
          </div>
        )}
        {line.reopened ? (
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
        ) : again && result ? (
          <Again
            controller={controller}
            snap={snap}
            line={line}
            revision={turn.revision}
            about={words}
            close={() => {
              setAgain(false);
              row.current?.focus({ preventScroll: true });
            }}
          />
        ) : (
          result &&
          latest &&
          !approval && (
            <button type="button" className="link fu" onClick={() => setAgain(true)}>
              {result.outcome === 'applied' || result.outcome === 'answered'
                ? 'Follow up or reopen…'
                : 'Follow up…'}
            </button>
          )
        )}
      </div>
    </li>
  );
}

function Lines({ turn, ...shared }: Shared & { turn: Sent }) {
  let notes = 0;
  return (
    <ul className="ex">
      {turn.lines.map((line) => (
        <Line
          key={line.item.id}
          line={line}
          turn={turn}
          number={'question' in line.about && line.about.question ? 0 : ++notes}
          {...shared}
        />
      ))}
    </ul>
  );
}

function Progress({ turn, ...shared }: Shared & { turn: Sent }) {
  const items = shared.snap.state!.openItems.filter((i) => i.batchId === turn.batchId);
  const working = items.some((i) => i.status === 'acknowledged');
  return (
    <article className="turn" data-batch={turn.batchId}>
      <header>
        <h3>{sentWords(turn.lines)}</h3>
        <time dateTime={turn.at}>{timeWords(turn.at)}</time>
      </header>
      <p className="now" role="status">
        <span className="ob-dot" data-k={working ? 'working' : 'waiting'} aria-hidden="true" />
        <b>{working ? 'The agent is working on it' : 'Waiting for the agent'}</b>
      </p>
      <ul className="steps">
        <li className="did">Saved {timeWords(turn.at)}</li>
        <li className={turn.pickedUp ? 'did' : undefined}>
          Picked up{turn.pickedUp ? ` ${timeWords(turn.pickedUp)}` : ''}
        </li>
        <li>Done</li>
      </ul>
      <Lines turn={turn} {...shared} />
    </article>
  );
}

function Folded({
  title,
  side,
  open,
  children,
  ...data
}: {
  title: string;
  side: string;
  open?: boolean;
  children: React.ReactNode;
  'data-batch'?: string;
  'data-section'?: string;
}) {
  // Contents load images, so they mount only once opened.
  const [shown, setShown] = useState(Boolean(open));
  return (
    <details className="past" open={open} onToggle={(e) => setShown(e.currentTarget.open)} {...data}>
      <summary>
        <Chevron />
        <span className="t">
          <b>{title}</b>
          <span className="s">{side}</span>
        </span>
      </summary>
      {shown && children}
    </details>
  );
}

const Voice = ({ entry }: { entry: ReplyEntry }) => (
  <div className="voice">
    <Markdown source={entry.body.text} />
  </div>
);

function repliedWords(entries: ReplyEntry[]) {
  const n = entries.length;
  return n === 1 ? 'Agent replied' : n === 2 ? 'Agent replied twice' : `Agent replied ${n} times`;
}

function TurnView({ turn, ...shared }: Shared & { turn: Turn }) {
  if (turn.kind === 'closure')
    return (
      <p className="plain-l">
        {turn.actor === 'owner' ? 'You' : 'The agent'} ended the review, {timeWords(turn.at)}
      </p>
    );
  if (turn.kind === 'reply')
    return (
      <article className="turn unread" data-unread>
        <header>
          <h3>Agent replied</h3>
          <span className="new">New</span>
          <time dateTime={turn.at}>{timeWords(turn.at)}</time>
        </header>
        <Voice entry={turn.entry} />
      </article>
    );
  if (turn.kind === 'replies') {
    const times = turn.entries.map((e) => timeWords(e.at));
    return (
      <Folded
        title={repliedWords(turn.entries)}
        side={times.length > 2 ? times.at(-1)! : times.join(' and ')}
      >
        <div className="old-voice">
          {turn.entries.map((entry) => (
            <Voice key={entry.sequence} entry={entry} />
          ))}
        </div>
      </Folded>
    );
  }
  if (turn.active) return <Progress turn={turn} {...shared} />;
  const last = turn.finished ?? turn.at;
  return (
    <Folded
      title={sentWords(turn.lines)}
      side={`${resultWords(turn.lines)}, ${timeWords(last)}`}
      open={turn.lines.some((l) => l.result?.outcome === 'clarify')}
      data-batch={turn.batchId}
    >
      <Lines turn={turn} {...shared} />
    </Folded>
  );
}

export function MessagesPane(shared: Shared) {
  const { controller, snap } = shared;
  const state = snap.state!;
  const [loaded, setLoaded] = useState(snap.entries.length > 0);
  useEffect(() => {
    void controller.actions.history().then(() => setLoaded(true));
  }, [state.cursor]);
  const { earlier, turns, unread } = thread(snap.entries, state);
  const sent = earlier.filter((t) => t.kind === 'sent').length;
  const first = turns.findIndex((t) => t.kind === 'reply');
  const n = unread.length;
  const view = (list: Turn[]) => list.map((turn) => <TurnView key={turn.sequence} turn={turn} {...shared} />);
  return (
    <div className="thread">
      {snap.notice && (
        <p className="stat2" role="status">
          {snap.notice}
        </p>
      )}
      {!snap.entries.some((e) => e.kind === 'batch' || e.kind === 'reply') && (
        <div className="msg">
          <p>
            {loaded
              ? 'Nothing sent yet. What you send and what the agent replies will show here.'
              : 'Loading messages…'}
          </p>
        </div>
      )}
      {earlier.length > 0 && (
        <Folded
          title="Earlier"
          side={`${sent} ${sent === 1 ? 'exchange' : 'exchanges'}, all done`}
          data-section="earlier"
        >
          <div className="nest">{view(earlier)}</div>
        </Folded>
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
                void controller.actions.decide({ kind: 'read', through: unread.at(-1)!.sequence });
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
