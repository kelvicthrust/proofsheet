// Questions and Notes, plus the one editor they share.
import { useId, useState, type ReactNode } from 'react';
import type { Question, State } from '../../contracts/src/index.ts';
import type { Controller, Snapshot } from './controller.ts';
import { blockers, isWaiting, questionKey, waitingText, withAgent } from './approvals.ts';
import { buildItem, statusOf, type Draft } from './drafts.ts';
import { Attachments, imageTarget } from './files.tsx';

type QuestionState = State['questions'][number];
export const groupOf = (q: Question, s: QuestionState | undefined) =>
  s?.state === 'answered' || s?.state === 'approved' ? 'settled' : q.required ? 'now' : 'later';

function answerText(value: unknown, q?: Question): string {
  const a = value as {
    kind: string;
    values?: string[];
    text?: string;
    rows?: { id: string; value: string; note?: string }[];
  };
  const label = (v: string) => (q && 'options' in q ? (q.options.find((o) => o.value === v)?.label ?? v) : v);
  return (
    a.values?.map(label).join(', ') ??
    a.text ??
    a.rows?.map((r) => `${r.id}: ${label(r.value)}${r.note ? ` (${r.note})` : ''}`).join(', ') ??
    ''
  );
}
export const itemSummary = (item: unknown, q?: Question) => {
  const i = item as { kind: string; answer?: unknown; note?: string; files?: string[]; revision?: number };
  return i.answer
    ? answerText(i.answer, q)
    : i.kind === 'clarify'
      ? `Asks to clarify: ${i.note}`
      : i.kind === 'defer'
        ? `Deferred: ${i.note}`
        : i.kind === 'approval'
          ? `Approved revision ${i.revision}`
          : (i.note ?? imageCount(i.files?.length));
};
export const imageCount = (n = 0) => (n ? `${n} ${n === 1 ? 'image' : 'images'}` : '');

export function Conflict({ controller, snap, id }: { controller: Controller; snap: Snapshot; id: string }) {
  const theirs = snap.conflicts[id];
  if (!theirs) return null;
  return (
    <div className="conflict" role="alert">
      <p>This was also edited in another tab. The other version:</p>
      <p className="said">
        {[theirs.values.join(', '), theirs.text, theirs.note, imageCount(theirs.files?.length)]
          .filter(Boolean)
          .join(' · ') || '(empty)'}
      </p>
      <button type="button" className="btn alt" onClick={() => controller.actions.resolve(id, false)}>
        Use other
      </button>
      <button type="button" className="btn" onClick={() => controller.actions.resolve(id, true)}>
        Keep this one
      </button>
    </div>
  );
}

export function Editor({
  controller,
  snap,
  draft,
  question,
  autoFocus,
  onQueued,
  action,
  confirm,
}: {
  controller: Controller;
  snap: Snapshot;
  draft: Draft;
  question?: Question;
  autoFocus?: boolean;
  onQueued?: () => void;
  /** Another action beside Queue, and the confirmation that replaces both while it is open. */
  action?: ReactNode;
  confirm?: ReactNode;
}) {
  const id = useId();
  const [error, setError] = useState('');
  const state = snap.state!;
  const version = question ? state.questions.find((q) => q.id === question.id)?.version : undefined;
  const status = statusOf(draft, version);
  const readOnly = state.closed !== 'open' || state.revision !== state.head;
  const change = (patch: Partial<Draft>) => {
    setError('');
    controller.actions.edit(draft, patch);
  };
  const doQueue = async () => {
    const problem = await controller.actions.queue(draft, question);
    setError(problem);
    if (!problem) onQueued?.();
  };
  const sending = snap.pending?.reserved.some((r) => r.key === draft.key && r.version === draft.version);
  const saving = snap.queueing.includes(draft.key);
  const reading = snap.adding.some((a) => a.target === draft.key);
  const canQueue =
    !readOnly &&
    !saving &&
    !reading &&
    !snap.storageError &&
    !snap.conflicts[draft.key] &&
    ['draft', 'edited', 'stale'].includes(status);
  const comment =
    draft.questionId &&
    draft.mode === 'answer' &&
    buildItem(draft, question, version ?? 0, 'x').item?.kind === 'comment';
  const label = saving
    ? 'Saving…'
    : sending
      ? 'Sending…'
      : status === 'queued'
        ? 'Queued'
        : status === 'edited' || status === 'stale'
          ? 'Update queue'
          : !question
            ? 'Queue note'
            : draft.mode !== 'answer'
              ? 'Queue request'
              : comment
                ? 'Queue comment'
                : question.kind === 'approval'
                  ? 'Queue comment'
                  : 'Queue answer';
  const words = sending
    ? 'Sending. New typing goes in your next send'
    : status === 'queued'
      ? 'Queued, not sent'
      : status === 'edited'
        ? 'Changed since you queued it'
        : status === 'stale'
          ? 'The question changed. Check and update'
          : status === 'draft'
            ? 'Draft, not queued'
            : question && question.kind !== 'approval'
              ? 'Not answered'
              : '';
  const toggle = (value: string, on: boolean) =>
    change({
      values: on ? [...draft.values, value] : draft.values.filter((v) => v !== value),
      mode: 'answer',
    });
  const recommended =
    question && 'recommend' in question ? ([] as string[]).concat(question.recommend ?? []) : [];

  return (
    <div
      {...imageTarget(controller, draft, readOnly)}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          if (canQueue) doQueue();
        }
      }}
    >
      <Conflict controller={controller} snap={snap} id={draft.key} />
      {question && (question.kind === 'single' || question.kind === 'multiple') && (
        <fieldset disabled={readOnly}>
          <legend className="vh">{question.prompt}</legend>
          {question.options.map((o) => (
            <label className="opt" key={o.value}>
              <input
                type={question.kind === 'single' ? 'radio' : 'checkbox'}
                name={id}
                value={o.value}
                checked={!draft.custom && draft.values.includes(o.value)}
                onChange={(e) =>
                  question.kind === 'single'
                    ? change({ values: [o.value], custom: false, mode: 'answer' })
                    : toggle(o.value, e.target.checked)
                }
              />
              <span>
                {o.label}
                {recommended.includes(o.value) && (
                  <>
                    {' '}
                    <em>Recommended</em>
                  </>
                )}
              </span>
              <small>{o.consequence}</small>
            </label>
          ))}
          {question.kind === 'single' && question.custom && (
            <label className="opt">
              <input
                type="radio"
                name={id}
                checked={draft.custom}
                onChange={() => change({ custom: true, values: [], mode: 'answer' })}
              />
              <span>Something else</span>
            </label>
          )}
        </fieldset>
      )}
      {question && (question.kind === 'text' || (question.kind === 'single' && draft.custom)) && (
        <>
          <label className="fl" htmlFor={`${id}-text`}>
            Your answer
          </label>
          <textarea
            id={`${id}-text`}
            rows={2}
            readOnly={readOnly}
            placeholder={question.kind === 'text' ? question.hint : undefined}
            value={draft.text}
            onChange={(e) => change({ text: e.target.value, mode: 'answer' })}
          />
        </>
      )}
      {question?.kind === 'dispositions' &&
        question.rows.map((row) => {
          const value = draft.rows[row.id] ?? { value: '', note: '' };
          const put = (patch: Partial<typeof value>) =>
            change({ rows: { ...draft.rows, [row.id]: { ...value, ...patch } }, mode: 'answer' });
          return (
            <fieldset key={row.id} disabled={readOnly}>
              <legend className="fl">{row.label}</legend>
              <select
                className="sel"
                aria-label={`Disposition for ${row.label}`}
                value={value.value}
                onChange={(e) => put({ value: e.target.value })}
              >
                <option value="">Choose…</option>
                {question.options.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
              <input
                className="row-note"
                aria-label={`Note for ${row.label}`}
                placeholder="Note (optional)"
                value={value.note}
                onChange={(e) => put({ note: e.target.value })}
              />
            </fieldset>
          );
        })}
      <label className="fl" htmlFor={id}>
        {!question ? 'Your note' : draft.mode === 'answer' ? 'Note (optional)' : 'Reason'}
      </label>
      <textarea
        id={id}
        rows={2}
        autoFocus={autoFocus}
        readOnly={readOnly}
        value={draft.note}
        placeholder={question ? 'Anything the agent should know' : 'What should change here?'}
        onChange={(e) => change({ note: e.target.value })}
      />
      <Attachments
        controller={controller}
        snap={snap}
        draft={draft}
        files={draft.files ?? []}
        readOnly={readOnly}
      />
      {question && !readOnly && (
        <div className="modes" role="group" aria-label="Kind of reply">
          {(['answer', 'clarify', 'defer'] as const).map((mode) => (
            <button
              type="button"
              key={mode}
              aria-pressed={draft.mode === mode}
              onClick={() => change({ mode })}
            >
              {mode === 'answer' ? 'Answer' : mode === 'clarify' ? 'Ask to clarify' : 'Defer'}
            </button>
          ))}
        </div>
      )}
      {error && (
        <p className="warn-line" role="alert">
          {error}
        </p>
      )}
      {confirm ?? (
        <div className="ft">
          <p role="status" className={status === 'edited' || status === 'stale' ? 'warn' : undefined}>
            {saving ? 'Saving on this device…' : words}
          </p>
          {status === 'edited' && !readOnly && (
            <button
              type="button"
              disabled={saving || reading}
              className="btn q2"
              onClick={() => controller.actions.revert(draft)}
            >
              Revert
            </button>
          )}
          {draft.key.startsWith('n:') && status !== 'edited' && !readOnly && (
            <button
              type="button"
              disabled={saving || sending || Boolean(snap.conflicts[draft.key])}
              className="btn q2"
              onClick={() => {
                controller.actions.discard(draft);
                onQueued?.();
              }}
            >
              Discard
            </button>
          )}
          <button
            type="button"
            className={action ? 'btn alt' : 'btn'}
            data-action="queue"
            disabled={!canQueue}
            onClick={doQueue}
          >
            {label}
          </button>
          {action}
        </div>
      )}
    </div>
  );
}

/** The approval card's editor, with Approve beside Queue comment. */
function Approval({
  controller,
  snap,
  draft,
  question,
  onQueued,
}: {
  controller: Controller;
  snap: Snapshot;
  draft: Draft;
  question: Extract<Question, { kind: 'approval' }>;
  onQueued: () => void;
}) {
  const state = snap.state!;
  // A confirmation covers only the version it was opened on.
  const [confirming, setConfirming] = useState<number | null>(null);
  const editor = { controller, snap, draft, question, onQueued };
  const accepted = state.approvals.find((a) => a.scope === question.scope && a.revision === state.revision);
  if (accepted || state.closed !== 'open' || state.revision !== state.head)
    return (
      <>
        <p className="stat">{accepted ? `Approved for revision ${accepted.revision}.` : 'Not approved.'}</p>
        <Editor {...editor} />
      </>
    );
  const documents = state.packet.documents.filter((d) => question.covers.includes(d.id));
  const view = { ...snap, state };
  const { missing, held, scopeDirty } = blockers(question, view);
  const dirty = Boolean(snap.pending) || snap.preparing || scopeDirty;
  const waiting = withAgent(view);
  const blocked = missing.length > 0 || held.length > 0 || dirty || waiting || !snap.online;
  const { mode, binding, targetLabel, delivery } = state.recontact;
  const chat = mode !== 'copy' && binding ? targetLabel?.trim() : undefined;
  return (
    <>
      <p className="stat">
        Covers {documents.map((d) => d.title).join(', ')} at revision {state.revision}{' '}
        <code>{state.digest.slice(0, 12)}</code>.
      </p>
      {missing.length > 0 && <p className="warn-line">Still needs: {missing.join(', ')}</p>}
      {held.length > 0 && <p className="warn-line">Request still open: {held.join(', ')}</p>}
      {dirty && <p className="warn-line">Send or remove your unsent answers and comments first.</p>}
      {waiting && !dirty && <p className="warn-line">The agent is still working through what you sent.</p>}
      <Editor
        {...editor}
        action={
          <button
            type="button"
            className="btn"
            disabled={blocked}
            onClick={() => setConfirming(state.version)}
          >
            Approve…
          </button>
        }
        confirm={
          confirming === state.version && !blocked ? (
            <div className="approve-confirm" role="group" aria-label="Confirm approval">
              <p>
                Approve revision {state.revision}?{' '}
                {chat ? (
                  <>
                    This also tells “<bdi>{chat}</bdi>”
                    {delivery === 'nextTurn'
                      ? ' on its next turn.'
                      : ' if the agent isn’t listening, which may use model credit.'}
                  </>
                ) : (
                  'A listening agent picks this up. Otherwise, ask it to resume this review.'
                )}
              </p>
              <div className="ft">
                <p />
                <button type="button" className="btn q2" onClick={() => setConfirming(null)}>
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    setConfirming(null);
                    void controller.actions.decide(
                      {
                        kind: 'accept',
                        version: state.version,
                        scope: question.scope,
                        question: question.id,
                      },
                      chat ? binding : undefined,
                    );
                  }}
                >
                  Confirm approval
                </button>
              </div>
            </div>
          ) : undefined
        }
      />
    </>
  );
}

export function QuestionsPane({
  controller,
  snap,
  active,
  setActive,
  showContext,
}: {
  controller: Controller;
  snap: Snapshot;
  active: string | null;
  setActive: (id: string | null) => void;
  showContext: (block: string) => void;
}) {
  const state = snap.state!;
  const view = { ...snap, state };
  const next = waitingText(view);
  const shown = state.packet.questions.filter((q) => !isWaiting(q, view));
  const [laterOpen, setLaterOpen] = useState(false);
  const remaining = (q: Question) => {
    const draft = snap.drafts[questionKey(q.id)]?.data;
    return !draft || draft.queued?.item.kind !== 'answer' || draft.queued.version !== draft.version;
  };
  const nextAfterQueue = (queuedId: string) => {
    const unqueued = (q: Question) => {
      const draft = snap.drafts[questionKey(q.id)]?.data;
      return !draft?.queued || draft.queued.version !== draft.version;
    };
    const byGroup = (target: 'now' | 'later') =>
      shown.filter(
        (q) =>
          groupOf(
            q,
            state.questions.find((s) => s.id === q.id),
          ) === target,
      );
    const pickFrom = (list: Question[]): string | null => {
      const idx = list.findIndex((q) => q.id === queuedId);
      const ordered = idx >= 0 ? [...list.slice(idx + 1), ...list.slice(0, idx)] : list;
      const next = ordered.find((q) => q.id !== queuedId && unqueued(q));
      return next?.id ?? null;
    };
    const nextNow = pickFrom(byGroup('now'));
    if (nextNow) {
      setActive(nextNow);
      return;
    }
    const nextLater = pickFrom(byGroup('later'));
    if (nextLater) {
      setLaterOpen(true);
      setActive(nextLater);
      return;
    }
    setActive(null);
  };
  const later = shown.filter(
    (q) =>
      groupOf(
        q,
        state.questions.find((s) => s.id === q.id),
      ) === 'later' && remaining(q),
  ).length;
  const [settledOpen, setSettledOpen] = useState(false);
  const groups = [
    ['now', 'Needs your answer'],
    ['later', 'Can wait'],
    ['settled', 'Settled'],
  ] as const;
  if (!state.packet.questions.length)
    return (
      <div className="msg">
        <p>Nothing here needs an answer.</p>
      </div>
    );
  return (
    <>
      {state.revision !== state.head && (
        <div className="msg">
          <p>These are revision {state.revision}’s questions as they stood.</p>
        </div>
      )}
      {groups.map(([group, label]) => {
        const list = shown.filter(
          (q) =>
            groupOf(
              q,
              state.questions.find((s) => s.id === q.id),
            ) === group,
        );
        if (!list.length) return null;
        const open =
          group === 'now' ||
          (group === 'settled' ? settledOpen : laterOpen) ||
          list.some((q) => q.id === active);
        return (
          <section className="grp" key={group}>
            {group === 'now' ? (
              <div className="g-h" data-g="now">
                <h2>{label}</h2>
                <span className="cnt">{list.filter(remaining).length} blocking</span>
                {later > 0 && (
                  <button
                    className="link"
                    type="button"
                    data-action="show-later"
                    onClick={() => {
                      setLaterOpen(true);
                      requestAnimationFrame(() =>
                        document.querySelector<HTMLElement>('[data-g=later]')?.focus(),
                      );
                    }}
                  >
                    {later} later
                  </button>
                )}
              </div>
            ) : (
              <button
                type="button"
                className="g-h"
                data-g={group}
                aria-expanded={open}
                onClick={() => {
                  if (open && list.some((q) => q.id === active)) setActive(null);
                  if (group === 'settled') setSettledOpen(!open);
                  else setLaterOpen(!open);
                }}
              >
                <span>{open ? '−' : '+'}</span>
                {label}
                <span className="cnt">{list.length}</span>
              </button>
            )}
            {open && (
              <ul>
                {list.map((q) => {
                  const s = state.questions.find((x) => x.id === q.id);
                  const on = active === q.id;
                  const draft = controller.actions.draft(questionKey(q.id), {
                    questionId: q.id,
                    where: q.prompt,
                  });
                  const status = statusOf(draft, s?.version);
                  const sub =
                    status === 'open'
                      ? s?.state === 'answered'
                        ? `Sent: ${answerText(s.answer.value, q)}`
                        : ''
                      : status === 'draft'
                        ? 'Draft'
                        : status === 'queued'
                          ? 'Queued'
                          : 'Queued, then changed';
                  const editor = {
                    controller,
                    snap,
                    draft,
                    onQueued: group !== 'settled' ? () => nextAfterQueue(q.id) : () => setActive(null),
                  };
                  return (
                    <li className={`q${on ? ' on' : ''}`} data-question={q.id} key={q.id}>
                      <button
                        type="button"
                        className="q-h"
                        aria-expanded={on}
                        onClick={() => setActive(on ? null : q.id)}
                      >
                        <span
                          className="tag id"
                          title={q.id}
                          data-u={group === 'settled' ? 'done' : group === 'now' ? 'now' : ''}
                        >
                          {q.id}
                        </span>
                        <span className="t">
                          <span className={on ? undefined : 'clip'}>{q.prompt}</span>
                          <span className="s">{sub}</span>
                        </span>
                        <svg className="i" viewBox="0 0 16 16" aria-hidden="true">
                          <path d="M4 6l4 4 4-4" />
                        </svg>
                      </button>
                      {on && (
                        <div className="q-b">
                          <button
                            type="button"
                            className="where"
                            data-action="show-context"
                            onClick={() => showContext(q.context)}
                          >
                            <span>Show in the review</span>
                          </button>
                          <p className="why">{q.why}</p>
                          {s?.state === 'answered' && (
                            <>
                              <p className="stat">
                                <b>Recorded:</b> {answerText(s.answer.value, q)}
                                {s.answer.note ? ` · ${s.answer.note}` : ''} ({s.answer.status}, revision{' '}
                                {s.answer.revision})
                              </p>
                              {state.closed === 'open' && state.revision === state.head && (
                                <button
                                  type="button"
                                  className="link"
                                  onClick={() =>
                                    void controller.actions.decide({
                                      kind: 'reopenQuestion',
                                      version: state.version,
                                      question: q.id,
                                      questionVersion: s.version,
                                    })
                                  }
                                >
                                  Reopen question
                                </button>
                              )}
                            </>
                          )}
                          {q.kind === 'approval' ? (
                            <Approval key={draft.key} {...editor} question={q} />
                          ) : (
                            <Editor key={draft.key} {...editor} question={q} />
                          )}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        );
      })}
      {next && (
        <p className="stat approval-next" role="status">
          {next}
        </p>
      )}
    </>
  );
}

export function NotesPane({
  controller,
  snap,
  active,
  setActive,
  showContext,
  annotate,
}: {
  controller: Controller;
  snap: Snapshot;
  active: string | null;
  setActive: (id: string | null) => void;
  showContext: (block: string) => void;
  annotate: () => void;
}) {
  const notes = Object.values(snap.drafts)
    .map((r) => r.data)
    .filter((d) => d.key.startsWith('n:'));
  if (!notes.length) {
    return (
      <div className="msg">
        <p>No notes yet. Select any text, or turn on Annotate and click a passage, table cell or figure.</p>
        <button type="button" className="btn alt" onClick={annotate}>
          Turn on Annotate
        </button>
      </div>
    );
  }
  return (
    <ul>
      {notes.map((d, i) => {
        const on = active === d.key;
        return (
          <li className={`q${on ? ' on' : ''}`} data-note-row={d.key} key={d.key}>
            <button
              type="button"
              className="q-h"
              aria-expanded={on}
              onClick={() => setActive(on ? null : d.key)}
            >
              <span className="pin" data-s={statusOf(d)}>
                {i + 1}
              </span>
              <span className="t">
                {on ? (
                  d.where
                ) : (
                  <span className="clip">{d.note || imageCount(d.files?.length) || 'Empty note'}</span>
                )}
                <span className="s">{on ? '' : d.queued ? 'Queued' : 'Draft'}</span>
              </span>
              <svg className="i" viewBox="0 0 16 16" aria-hidden="true">
                <path d="M4 6l4 4 4-4" />
              </svg>
            </button>
            {on && (
              <div className="q-b">
                {d.anchor && (
                  <button
                    type="button"
                    className="where"
                    data-action="show-context"
                    onClick={() => showContext(d.anchor!.block)}
                  >
                    <span>Show in the review</span>
                  </button>
                )}
                {d.quote && <p className="quote">{d.quote}</p>}
                <Editor
                  controller={controller}
                  snap={snap}
                  draft={d}
                  question={snap.state!.packet.questions.find((q) => q.id === d.questionId)}
                />
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
