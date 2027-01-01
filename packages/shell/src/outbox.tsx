// The Outbox: one bar at the bottom of every tab, and the panel it opens to check and send.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Batch, Item } from '../../contracts/src/index.ts';
import { ACCEPT, limitProblem } from './attachments.ts';
import type { Controller, Snapshot } from './controller.ts';
import { selectionProblem, statusOf, type Draft } from './drafts.ts';
import { AttachButton, Attachments, imageTarget } from './files.tsx';
import { Chevron, Down, Up } from './icons.tsx';
import { Conflict, imageCount, itemSummary } from './rail.tsx';
import { countWords, readyWords, sendWords } from './thread.ts';

/** Everything the bar, the phone buttons and the panel need to agree on. */
export function outboxOf(snap: Snapshot) {
  const state = snap.state!;
  const readOnly = state.closed !== 'open' || state.revision !== state.head;
  const version = (d: Draft) =>
    d.questionId ? state.questions.find((q) => q.id === d.questionId)?.version : undefined;
  const status = (d: Draft) => statusOf(d, version(d));
  const reserved = new Set(snap.pending?.reserved.map((r) => `${r.key}:${r.version}`));
  const all = Object.values(snap.drafts)
    .map((r) => r.data)
    .filter((d) => !reserved.has(`${d.key}:${d.version}`));
  const queued = all.filter((d) => d.queued);
  const ready = queued.filter((d) => d.pick && status(d) === 'queued');
  const unfinished = all.filter((d) => !d.queued && status(d) === 'draft');
  const files = snap.message.files ?? [];
  const message = !readOnly && Boolean(snap.message.text.trim() || files.length);
  const failed = Boolean(snap.pending) && snap.delivery !== 'sending';
  const items = ready.map((d) => d.queued!.item);
  const held = queued.length - ready.length;
  const summary = failed
    ? 'Not sent. Open to try again'
    : snap.pending
      ? 'Sending…'
      : readyWords(items, message) ||
        (held
          ? `${held} ${held === 1 ? 'item needs' : 'items need'} another look`
          : state.closed !== 'open'
            ? 'This review has ended'
            : readOnly
              ? 'This revision is read-only'
              : 'Message the agent');
  return {
    readOnly,
    status,
    queued,
    ready,
    unfinished,
    files,
    message,
    failed,
    items,
    summary,
    count: ready.length + Number(message),
    kind: failed ? 'retry' : ready.length || message ? 'ready' : '',
  };
}
type Contents = ReturnType<typeof outboxOf>;

export function OutboxBar({ box, open }: { box: Contents; open: () => void }) {
  return (
    <div className="side-f" id="sideFoot">
      <button
        type="button"
        id="outboxBtn"
        data-action="outbox"
        data-s={box.kind}
        aria-expanded={false}
        onClick={open}
      >
        <Up />
        <span id="obLabel">Outbox</span> <span id="obSub">{box.summary}</span>
      </button>
    </div>
  );
}

/** What was sent but not confirmed, exactly as it will be sent again. */
function Unconfirmed({ controller, snap }: { controller: Controller; snap: Snapshot }) {
  const pending = snap.pending!;
  const items = (JSON.parse(pending.body) as Batch).items.filter((i) => i.id !== pending.messageId);
  const [open, setOpen] = useState(false);
  const problem = snap.delivery !== 'sending';
  const original = pending.files?.find((f) => f.digest === snap.missingImage);
  const { binding, targetLabel } = snap.state!.recontact;
  const notifies = pending.notifyBinding && pending.notifyBinding === binding ? targetLabel : undefined;
  return (
    <div data-pending={pending.batchId}>
      {problem && (
        <div className="fail" role="alert">
          {snap.delivery === 'reconcile' ? (
            <p>
              Not sent, because this review has ended or closed since. Everything is saved on this device and
              won’t be sent again by itself.
            </p>
          ) : snap.missingImage ? (
            <label>
              Not sent. Choose the original image again{original ? `: ${original.name}` : ''}
              <input
                type="file"
                accept={ACCEPT}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void controller.actions.restoreImage(file);
                  e.target.value = '';
                }}
              />
            </label>
          ) : (
            <p>
              Not sent. {snap.failure} Everything is saved on this device, and trying again won’t send
              anything twice.
            </p>
          )}
        </div>
      )}
      {items.length > 0 && (
        <>
          <div className="obi">
            <span>{countWords(items)}</span>
            <button type="button" className="link" aria-expanded={open} onClick={() => setOpen(!open)}>
              {open ? 'Hide' : 'Show'}
            </button>
          </div>
          {open && (
            <ul className="obl">
              {items.map((item) => (
                <li className="row" key={item.id}>
                  <Mark item={item} />
                  <div>
                    <p className="v">{itemWords(item, snap)}</p>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {(pending.message || Boolean(pending.messageFiles?.length)) && (
        <div className="dock">
          <p className="lab">Your message</p>
          <p className="lockm">{pending.message || imageCount(pending.messageFiles?.length)}</p>
        </div>
      )}
      {Boolean(pending.files?.length) && (
        <p className="stat2">
          {imageCount(pending.files?.length)} {problem ? 'saved on this device' : 'being sent'}.
        </p>
      )}
      {problem && notifies && (
        <p className="stat2">
          “<bdi>{notifies}</bdi>” will be notified if the agent isn’t listening.
        </p>
      )}
      {pending.end && <p className="stat2">This also ends the review.</p>}
    </div>
  );
}

const itemWords = (item: Item, snap: Snapshot) =>
  itemSummary(
    item,
    snap.state!.packet.questions.find((q) => 'question' in item && q.id === item.question),
  );

function Mark({ item, number }: { item: { kind: string; question?: string }; number?: number }) {
  // Agents choose question IDs, so one can be long. Then it takes a line of its own.
  return (
    <span className={(item.question?.length ?? 0) > 4 ? 'mk long' : 'mk'}>
      {item.question ? (
        <span className="tag id">{item.question}</span>
      ) : (
        <span className="pin">{number ?? '✎'}</span>
      )}
    </span>
  );
}

function Ready({
  controller,
  snap,
  box,
  edit,
}: {
  controller: Controller;
  snap: Snapshot;
  box: Contents;
  edit: (draft: Draft) => void;
}) {
  const state = snap.state!;
  const notes = Object.values(snap.drafts)
    .map((r) => r.data)
    .filter((d) => d.key.startsWith('n:'));
  return (
    <ul className="obl" id="obList">
      {box.queued.map((d) => {
        const status = box.status(d);
        const item = d.queued!.item;
        const saving = snap.queueing.includes(d.key);
        const words = d.reopen
          ? `Reopen: ${d.quote}`
          : itemSummary(
              item,
              state.packet.questions.find((q) => q.id === d.questionId),
            );
        const own = item.kind === 'answer' || d.reopen ? d.queued!.fields.note : '';
        const name = d.questionId ?? (words || 'this note');
        const about = [d.reopen ? '' : d.where, imageCount(d.queued!.fields.files?.length)];
        return (
          <li className="row" data-row={d.key} key={d.key}>
            <Mark
              item={{ kind: item.kind, question: d.questionId }}
              number={notes.findIndex((n) => n.key === d.key) + 1}
            />
            <div>
              <p className="v">{words}</p>
              {own && <p className="m">{own}</p>}
              {about.some(Boolean) && <p className="m">{about.filter(Boolean).join(' · ')}</p>}
              {status === 'edited' && <p className="w">You changed this. Update it before sending.</p>}
              {status === 'stale' && <p className="w">The question changed. Update it before sending.</p>}
              {status === 'queued' && !d.pick && <p className="w">Left out of this send.</p>}
            </div>
            <div className="a">
              <button type="button" aria-label={`Edit ${name}`} onClick={() => edit(d)}>
                Edit
              </button>
              {!box.readOnly &&
                (d.pick ? (
                  <button
                    type="button"
                    aria-label={`Not now: keep ${name} as a draft`}
                    disabled={saving}
                    onClick={() => {
                      // This row is about to go.
                      document.getElementById('obClose')?.focus({ preventScroll: true });
                      controller.actions.unqueue(d);
                    }}
                  >
                    Not now
                  </button>
                ) : (
                  <button
                    type="button"
                    aria-label={`Include ${name}`}
                    disabled={saving}
                    onClick={() => controller.actions.pick(d, true)}
                  >
                    Include
                  </button>
                ))}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function Older({
  controller,
  snap,
  readOnly,
}: {
  controller: Controller;
  snap: Snapshot;
  readOnly: boolean;
}) {
  const state = snap.state!;
  if (!snap.older.length) return null;
  return (
    <details className="past" data-section="older">
      <summary>
        <Chevron />
        <span className="t">
          <b>Never sent, from earlier revisions</b>
          <span className="s">{snap.older.length}</span>
        </span>
      </summary>
      <ul className="obl">
        {snap.older.map((d) => (
          <li className="row" key={`${d.revision}:${d.key}`}>
            <Mark item={{ kind: '', question: d.questionId }} />
            <div>
              <p className="v">
                {[d.values.join(', '), d.text, d.note, imageCount(d.files?.length)]
                  .filter(Boolean)
                  .join(' · ') || d.quote}
              </p>
              <p className="m">
                Revision {d.revision}
                {d.where ? ` · ${d.where}` : ''}
              </p>
            </div>
            {!readOnly &&
              d.questionId &&
              state.packet.questions.some((q) => q.id === d.questionId) &&
              !snap.drafts[d.key] && (
                <div className="a">
                  <button type="button" onClick={() => controller.actions.copyForward(d)}>
                    Use in revision {state.revision}
                  </button>
                </div>
              )}
          </li>
        ))}
      </ul>
    </details>
  );
}

/** Ending is separate from sending: the far side of the row, and confirmed. */
function EndQuestion({
  unsent,
  busy,
  cancel,
  end,
}: {
  unsent: number;
  busy: boolean;
  cancel(): void;
  end(): void;
}) {
  return (
    <div className="dock endq" role="group" aria-label="Confirm ending the review">
      <p>
        <b>End this review without sending?</b>{' '}
        {unsent > 0 &&
          (unsent === 1
            ? 'Your unsent item stays on this device. The agent won’t get it.'
            : `Your ${unsent} unsent items stay on this device. The agent won’t get them.`)}
      </p>
      <div className="send">
        <button type="button" className="btn q2 flush" autoFocus onClick={cancel}>
          Cancel
        </button>
        <button type="button" className="btn alt" disabled={busy} onClick={end}>
          End without sending
        </button>
      </div>
    </div>
  );
}

export function Outbox({
  controller,
  snap,
  box,
  tight,
  notify,
  setNotify,
  close,
  edit,
  onSent,
}: {
  controller: Controller;
  snap: Snapshot;
  box: Contents;
  /** Little height, as with a phone keyboard open. */
  tight: boolean;
  notify: boolean;
  setNotify: (on: boolean) => void;
  close: () => void;
  edit: (draft: Draft) => void;
  onSent: () => void;
}) {
  const state = snap.state!;
  const { recontact: contact, presence } = state;
  const { readOnly, ready, queued, unfinished, files, message } = box;
  const header = useRef<HTMLButtonElement>(null);
  const [confirming, setConfirming] = useState(false);
  const endButton = useRef<HTMLButtonElement>(null);
  const asked = useRef(false);
  useLayoutEffect(() => {
    // Cancel is gone, so the keyboard goes back to the button that asked.
    if (asked.current && !confirming) endButton.current?.focus();
    asked.current = confirming;
  }, [confirming]);
  // The list folds as the owner types, so the reply above stays in view, unless they asked to see it.
  const [list, setList] = useState<'auto' | 'shown' | 'hidden'>('auto');
  const listed = list === 'shown' || (list === 'auto' && !tight && !snap.message.text);
  // Send appears where the bar was pressed. A second press of the same tap must not send.
  // It looks ready meanwhile, so opening the Outbox never flashes grey.
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    header.current?.focus({ preventScroll: true });
    const timer = setTimeout(() => setSettled(true), 500);
    return () => clearTimeout(timer);
  }, []);
  // Follow a send started here to its receipt, then show it in Messages.
  const mine = useRef<string>(undefined);
  const started = useRef(false);
  useEffect(() => {
    if (snap.pending && started.current) mine.current = snap.pending.batchId;
    else if (!snap.pending && mine.current) {
      const stored = snap.sent.some((s) => s.receipt.batchId === mine.current);
      mine.current = undefined;
      started.current = false;
      if (stored) onSent();
    }
  }, [snap.pending, snap.sent]);

  const target = contact.mode !== 'copy' && contact.binding ? contact.targetLabel?.trim() : undefined;
  const source =
    contact.mode === 'orca' ? 'Orca Chat' : contact.mode === 'paseo' ? 'Paseo chat' : 'the original chat';
  const adding = snap.adding.some((a) => a.target === 'message' || ready.some((d) => d.key === a.target));
  const problem = Object.keys(snap.conflicts).length
    ? 'Choose which version to keep before sending.'
    : selectionProblem(ready, message) ||
      limitProblem(files) ||
      (adding ? 'Finish adding images or remove failed ones before sending.' : '');
  const busy = Boolean(snap.pending) || snap.preparing || !snap.online || snap.ending === 'sending';
  const sending = snap.preparing || Boolean(snap.pending && !box.failed);
  const blocked = !box.count || sending || Boolean(problem || snap.storageError || snap.queueing.length);
  const early = settled ? undefined : '';
  const listening = snap.online && !snap.parked && presence.listener !== 'absent';

  return (
    <section
      className="ob"
      id="outbox"
      aria-label="Outbox"
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.nativeEvent.isComposing) return;
        e.stopPropagation();
        if (confirming) setConfirming(false);
        else close();
      }}
    >
      <button type="button" className="obh" id="obClose" aria-expanded={true} ref={header} onClick={close}>
        <Down />
        <span>Outbox</span>
        {listening && (
          <span className="sub ob-presence" data-k={presence.listener}>
            {presence.listener === 'busy' ? 'Agent working' : 'Agent listening'}
          </span>
        )}
      </button>
      <div className="ob-b" id="obBody">
        {snap.notice && (
          <p className="stat2" role="status">
            {snap.notice}
          </p>
        )}
        {snap.storageError && (
          <p className="fail" role="alert">
            {snap.storageError}
          </p>
        )}
        {snap.pending && <Unconfirmed controller={controller} snap={snap} />}
        {queued.length > 0 && (
          <>
            <div className="obi">
              <span id="obReady">{ready.length ? readyWords(box.items, false) : box.summary}</span>
              <button
                type="button"
                className="link"
                aria-expanded={listed}
                aria-controls="obList"
                onClick={() => setList(listed ? 'hidden' : 'shown')}
              >
                {listed ? 'Hide' : 'Show'}
              </button>
            </div>
            {listed && <Ready controller={controller} snap={snap} box={box} edit={edit} />}
          </>
        )}
        {snap.pending && (queued.length > 0 || message) && (
          <p className="stat2">Anything new waits for your next send.</p>
        )}
        {unfinished.length > 0 && (
          <p className="left">
            {unfinished.length === 1
              ? `1 unfinished ${unfinished[0]!.key.startsWith('n:') ? 'note' : 'answer'} isn’t included. `
              : `${unfinished.length} unfinished items aren’t included. `}
            <button type="button" className="link" onClick={() => edit(unfinished[0]!)}>
              {unfinished.length === 1 ? 'See it' : 'See the first'}
            </button>
          </p>
        )}
        <Older controller={controller} snap={snap} readOnly={readOnly} />
        {readOnly && !snap.pending && (
          <p className="stat2">
            {state.closed !== 'open'
              ? 'This review has ended, so nothing more can be sent.'
              : 'Only the latest revision can be answered.'}
          </p>
        )}
        {!readOnly && !snap.pending && !confirming && (
          <div className="dock" id="obCompose" {...imageTarget(controller, undefined, snap.preparing)}>
            <Conflict controller={controller} snap={snap} id="message" />
            <div className="lab">
              <label htmlFor="obMsg">Message to the agent</label>
              {!snap.preparing && <AttachButton controller={controller} />}
            </div>
            <textarea
              id="obMsg"
              rows={2}
              readOnly={snap.preparing}
              placeholder="Write to the agent"
              value={snap.message.text}
              onChange={(e) => {
                if (list === 'shown' && !snap.message.text) setList('auto');
                controller.actions.message({
                  text: e.target.value,
                  from: e.target.selectionStart,
                  to: e.target.selectionEnd,
                });
              }}
            />
            <Attachments
              controller={controller}
              snap={snap}
              files={files}
              readOnly={snap.preparing}
              buttonElsewhere
            />
            {target ? (
              <label className="ob-notify">
                <input
                  type="checkbox"
                  checked={notify}
                  disabled={snap.preparing}
                  onChange={(e) => setNotify(e.target.checked)}
                />
                <span>
                  Notify “<bdi>{target}</bdi>” in {source}{' '}
                  {contact.delivery === 'nextTurn'
                    ? 'on its next turn if the agent isn’t listening.'
                    : 'if the agent isn’t listening. This may use model credit.'}
                </span>
              </label>
            ) : (
              <p className="ob-unlinked">
                No chat is linked to this review. If the agent isn’t listening, ask it to resume after you
                send.
              </p>
            )}
          </div>
        )}
      </div>
      {confirming ? (
        <EndQuestion
          unsent={box.queued.length + unfinished.length + Number(message)}
          busy={busy}
          cancel={() => setConfirming(false)}
          end={() => {
            setConfirming(false);
            void controller.actions.end();
          }}
        />
      ) : (
        <div className="ob-s">
          {problem && !snap.pending && (
            <p className="warn-line" id="obSum">
              {problem}
            </p>
          )}
          {snap.ending !== 'idle' ? (
            <p className="stat2" role="status">
              {snap.ending === 'sending'
                ? 'Ending the review…'
                : snap.ending === 'received'
                  ? 'The review is ending. '
                  : 'Could not confirm that the review ended. '}
              {snap.ending === 'received' && (
                <button type="button" className="link" onClick={controller.actions.check}>
                  Check again
                </button>
              )}
              {snap.ending === 'unsure' && (
                <button type="button" className="link" onClick={() => void controller.actions.end()}>
                  Try ending again
                </button>
              )}
            </p>
          ) : (
            (!readOnly || snap.pending) && (
              <div className="send">
                {readOnly ? (
                  <span />
                ) : (
                  <button
                    type="button"
                    className="link endr"
                    ref={endButton}
                    disabled={busy}
                    onClick={() => setConfirming(true)}
                  >
                    End review…
                  </button>
                )}
                {box.failed && snap.delivery === 'reconcile' ? (
                  <button
                    type="button"
                    className="btn"
                    data-early={early}
                    disabled={!settled}
                    onClick={() => void controller.actions.abandon()}
                  >
                    Return to drafts
                  </button>
                ) : box.failed ? (
                  <button
                    type="button"
                    className="btn"
                    data-action="retry"
                    data-early={early}
                    disabled={!settled}
                    onClick={() => {
                      started.current = true;
                      mine.current = snap.pending!.batchId;
                      controller.actions.retry();
                    }}
                  >
                    Try again
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn"
                    id="obSend"
                    data-action="send"
                    aria-describedby={problem ? 'obSum' : undefined}
                    data-early={blocked ? undefined : early}
                    disabled={!settled || blocked}
                    onClick={() => {
                      started.current = true;
                      void controller.actions.send(false, target && notify ? contact.binding : undefined);
                    }}
                  >
                    {sending ? 'Sending…' : sendWords(ready.length, message)}
                  </button>
                )}
              </div>
            )
          )}
        </div>
      )}
    </section>
  );
}
