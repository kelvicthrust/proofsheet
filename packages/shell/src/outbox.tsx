// The Outbox drawer: batch message, partial send, receipts, replies and pickup.
import { useEffect, useRef, useState } from 'react';
import type { Item } from '../../contracts/src/index.ts';
import { ACCEPT, limitProblem } from './attachments.ts';
import type { Controller, Snapshot } from './controller.ts';
import { newDraft, selectionProblem, statusOf, type Draft } from './drafts.ts';
import { Attachments, imageTarget, Thumb } from './files.tsx';
import { Conflict, imageCount, itemSummary } from './rail.tsx';
import { pickupOffer, sameOffer, type Offer } from './pickup.ts';
import { Markdown } from './content.tsx';

export const resumeMessage = (review: string) =>
  `Resume Proofsheet review ${review} on this host and check outstanding feedback.`;

async function copy(text: string, notify: (s: string) => void) {
  try {
    await navigator.clipboard.writeText(text);
    notify('Copied.');
  } catch {
    notify(`Copy this text: ${text}`);
  }
}

function Pickup({ controller, snap }: { controller: Controller; snap: Snapshot }) {
  const [confirmation, setConfirmation] = useState<Offer | null>(null);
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
    pending: 'Requesting pickup…',
    requested: contact.delivery === 'nextTurn' ? 'Waiting for next terminal turn' : 'Pickup requested',
    unknown: 'Could not confirm request',
    unavailable: 'The original conversation is unavailable',
  };
  const eligible = status === 'idle' && offer && local?.offer.batchId !== offer.batchId;
  return (
    <div className="batch">
      <p>
        <b>Saved on host · waiting for agent</b>
      </p>
      {state.closed !== 'open' && <p>The review ended. Copy the message to recover final work.</p>}
      {contact.retryAfter && <p>Check again after {new Date(contact.retryAfter).toLocaleTimeString()}.</p>}
      <p role="status">
        {words[status]}{' '}
        {(words[status] || contact.retryAfter || !live) && (
          <button type="button" className="link" disabled={local?.busy} onClick={controller.actions.check}>
            Check status
          </button>
        )}
      </p>
      <button
        type="button"
        className="link"
        onClick={() => void copy(resumeMessage(state.review), controller.actions.notify)}
      >
        Copy resume message
      </button>
      {eligible && !confirming && (
        <p>
          <button type="button" className="btn alt" disabled={!live} onClick={() => setConfirmation(offer)}>
            Reconnect to original source
          </button>
        </p>
      )}
      {eligible && confirming && confirmation && (
        <div role="group" aria-label="Confirm pickup request">
          <p>
            Ask the original {confirmation.source} “<bdi>{confirmation.target}</bdi>” to pick up batch{' '}
            {confirmation.batchId} by {confirmation.method}. {confirmation.usage}
          </p>
          <div className="ft">
            <p />
            <button type="button" className="btn q2" onClick={() => setConfirmation(null)}>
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
              Send request
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function History({
  controller,
  snap,
  followUp,
  showContext,
}: {
  controller: Controller;
  snap: Snapshot;
  followUp: (draft: Draft) => void;
  showContext: (block: string) => void;
}) {
  const state = snap.state!;
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (open) void controller.actions.history();
  }, [open, state.cursor]);
  const items = new Map<string, Item>(
    snap.entries.flatMap((e) =>
      e.kind === 'batch' ? e.body.items.map((i) => [i.id, i] as [string, Item]) : [],
    ),
  );
  const latest = state.revision === state.head && state.closed === 'open';
  return (
    <>
      <h3>
        <button type="button" className="link" aria-expanded={open} onClick={() => setOpen(!open)}>
          Conversation{state.unreadCount ? ` (${state.unreadCount} unread)` : ''}
        </button>
      </h3>
      {open &&
        snap.entries.map((entry) =>
          entry.kind === 'closure' ? (
            <p className="batch" key={entry.sequence}>
              Review ended by the {entry.body.actor} · {new Date(entry.at).toLocaleString()}
            </p>
          ) : entry.kind === 'batch' ? (
            <div className="batch" key={entry.sequence}>
              <p>
                <b>You sent</b> · R{entry.revision} · {new Date(entry.at).toLocaleString()}
              </p>
              {entry.body.items.map((item) => {
                const anchor = 'anchor' in item ? item.anchor : undefined;
                return (
                  <div key={item.id}>
                    <p className="said">
                      {'question' in item && item.question ? `${item.question} · ` : ''}
                      {itemSummary(item)}
                    </p>
                    {('files' in item ? item.files : undefined)?.map((digest, i) => (
                      <Thumb
                        key={digest}
                        controller={controller}
                        digest={digest}
                        name={`Sent image ${i + 1}`}
                      />
                    ))}
                    {anchor && entry.revision === state.revision && (
                      <button
                        type="button"
                        className="link"
                        onClick={() => {
                          document.getElementById('outbox')?.hidePopover();
                          showContext(anchor.block);
                        }}
                      >
                        Show in the review
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          ) : entry.kind !== 'reply' ? null : (
            <div
              className="batch"
              key={entry.sequence}
              data-unread={entry.sequence > state.readSeq || undefined}
            >
              <div className="said">
                <Markdown source={entry.body.text} />
              </div>
              {entry.body.items.map((outcome) => {
                const item = items.get(outcome.id);
                return (
                  <p key={outcome.id}>
                    <b>{outcome.outcome}</b> · {item ? itemSummary(item) : outcome.id}
                    {outcome.reason ? ` · ${outcome.reason}` : ''}{' '}
                    {latest && item && (
                      <button
                        type="button"
                        className="link"
                        onClick={() =>
                          followUp(
                            newDraft(`n:${crypto.randomUUID()}`, state.revision, {
                              follows: outcome.id,
                              where: 'Follow-up',
                              quote: itemSummary(item),
                              ...('question' in item && item.question ? { questionId: item.question } : {}),
                              ...('anchor' in item && item.anchor ? { anchor: item.anchor } : {}),
                            }),
                          )
                        }
                      >
                        Follow up
                      </button>
                    )}{' '}
                    {latest && (outcome.outcome === 'applied' || outcome.outcome === 'answered') && (
                      <button
                        type="button"
                        className="link"
                        onClick={() =>
                          void controller.actions.decide({
                            kind: 'reopenItem',
                            version: state.version,
                            item: outcome.id,
                            itemVersion: outcome.version,
                          })
                        }
                      >
                        Reopen
                      </button>
                    )}
                  </p>
                );
              })}
            </div>
          ),
        )}
      {open && state.unreadCount > 0 && snap.entries.at(-1)?.sequence === state.cursor && (
        <button
          type="button"
          className="btn alt"
          onClick={() => void controller.actions.decide({ kind: 'read', through: state.cursor })}
        >
          Mark as read
        </button>
      )}
    </>
  );
}

/** End review is a separate, confirmed secondary action. */
function Ending({ controller, snap, unsent }: { controller: Controller; snap: Snapshot; unsent: boolean }) {
  const [confirming, setConfirming] = useState(false);
  const busy = Boolean(snap.pending) || snap.preparing;
  if (snap.ending !== 'idle') {
    return (
      <p className="stat" role="status">
        {snap.ending === 'sending'
          ? 'Ending the review…'
          : snap.ending === 'received'
            ? 'Request received · updating…'
            : 'Could not confirm that the review ended. '}{' '}
        {snap.ending === 'received' && (
          <button type="button" className="link" onClick={controller.actions.check}>
            Check status
          </button>
        )}
        {snap.ending === 'unsure' && (
          <button type="button" className="link" onClick={() => void controller.actions.end()}>
            Retry ending
          </button>
        )}
      </p>
    );
  }
  if (confirming) {
    return (
      <div role="group" aria-label="Confirm ending the review">
        <p className="stat">
          End this review without sending?
          {unsent ? ' Your unsent work stays on this device and the agent will not receive it.' : ''}
        </p>
        <div className="ft">
          <p />
          <button type="button" className="btn q2" onClick={() => setConfirming(false)}>
            {unsent ? 'Cancel and keep drafts' : 'Cancel'}
          </button>
          <button
            type="button"
            className="btn"
            disabled={busy || !snap.online}
            onClick={() => {
              setConfirming(false);
              void controller.actions.end();
            }}
          >
            End without sending
          </button>
        </div>
      </div>
    );
  }
  return (
    <div className="ft">
      <p />
      <button
        type="button"
        className="link"
        disabled={busy || !snap.online}
        onClick={() => setConfirming(true)}
      >
        End review…
      </button>
    </div>
  );
}

export function Outbox({
  controller,
  snap,
  edit,
  followUp,
  showContext,
}: {
  controller: Controller;
  snap: Snapshot;
  edit: (draft: Draft) => void;
  followUp: (draft: Draft) => void;
  showContext: (block: string) => void;
}) {
  const state = snap.state!;
  const box = useRef<HTMLDivElement>(null);
  const readOnly = state.closed !== 'open' || state.revision !== state.head;
  const boundTarget =
    state.recontact.mode !== 'copy' && state.recontact.binding && state.recontact.targetLabel?.trim()
      ? {
          source:
            state.recontact.mode === 'orca'
              ? 'Orca Chat'
              : state.recontact.mode === 'paseo'
                ? 'Paseo chat'
                : 'original chat',
          label: state.recontact.targetLabel.trim(),
        }
      : null;
  const [autoNotify, setAutoNotify] = useState(true);
  const version = (d: Draft) =>
    d.questionId ? state.questions.find((q) => q.id === d.questionId)?.version : undefined;
  const all = Object.values(snap.drafts).map((r) => r.data);
  const reserved = new Set(snap.pending?.reserved.map((r) => `${r.key}:${r.version}`));
  const queued = all.filter((d) => d.queued);
  const ready = queued.filter((d) => d.pick && statusOf(d, version(d)) === 'queued');
  const drafts = all.filter((d) => !d.queued && statusOf(d) === 'draft');
  const attached = snap.message.files ?? [];
  const message = !readOnly && (snap.message.text.trim() || attached.length) ? 1 : 0;
  const count = ready.length + message;
  const total = queued.length + message;
  const adding = snap.adding.some((a) => a.target === 'message' || ready.some((d) => d.key === a.target));
  const problem =
    selectionProblem(ready, Boolean(message)) ||
    limitProblem(attached) ||
    (adding ? 'Finish adding images or remove failed ones before sending.' : '');
  const saving = snap.queueing.length > 0;
  const blocked =
    Boolean(snap.storageError || problem || saving || Object.keys(snap.conflicts).length) ||
    snap.preparing ||
    snap.ending !== 'idle';
  const names = ready.map((d) => d.questionId || d.where || 'note');
  if (message) names.push('your message');
  const what = names.length <= 3 ? names.join(' and ') : count + ' items';
  const summary = snap.pending
    ? 'One batch at a time. Anything here waits.'
    : Object.keys(snap.conflicts).length
      ? 'Resolve the conflicting edit before sending.'
      : saving
        ? 'Saving on this device…'
        : problem ||
          (!total
            ? ''
            : !count
              ? 'Nothing is ready to send.'
              : `Sends ${what}.${total > count ? ` ${total - count} stay here.` : ''}`);

  // The drawer rises from its button and stays inside the rail.
  useEffect(() => {
    const element = box.current!;
    const place = (e: Event) => {
      if ((e as ToggleEvent).newState !== 'open') return;
      const button = document.getElementById('outboxBtn')!.getBoundingClientRect();
      const side = document.getElementById('side')!.getBoundingClientRect();
      const phone = matchMedia('(max-width:760px)').matches;
      Object.assign(element.style, {
        left: `${side.left + 8}px`,
        width: `${side.width - 16}px`,
        bottom: `${innerHeight - button.top + 10}px`,
        maxHeight: `${button.top - (phone ? 0 : side.top + 52) - 18}px`,
      });
    };
    element.addEventListener('beforetoggle', place);
    return () => element.removeEventListener('beforetoggle', place);
  }, []);

  return (
    <div id="outbox" popover="auto" role="dialog" aria-label="Outbox" ref={box}>
      <div className="o-h">
        <h2>Outbox</h2>
        {snap.online && !snap.parked && state.presence.listener !== 'absent' && (
          <span className="ob-presence" data-k={state.presence.listener}>
            <span
              className="ob-dot"
              data-k={state.presence.listener === 'busy' ? 'working' : 'replied'}
              aria-hidden="true"
            />
            {state.presence.listener === 'busy' ? 'Agent working' : 'Agent listening'}
          </span>
        )}
        <button
          type="button"
          className="x"
          id="obClose"
          aria-label="Close"
          popoverTarget="outbox"
          popoverTargetAction="hide"
        >
          ×
        </button>
      </div>
      <div className="o-b" id="obBody">
        {snap.notice && (
          <p className="batch" role="status">
            {snap.notice}
          </p>
        )}
        {snap.storageError && (
          <p className="batch stuck" role="alert">
            {snap.storageError}
          </p>
        )}
        {snap.pending && (
          <div
            className={`batch${snap.delivery === 'sending' ? '' : ' stuck'}`}
            data-pending={snap.pending.batchId}
          >
            {snap.delivery === 'sending' ? (
              <p>
                <b>Sending batch {snap.pending.batchId.slice(0, 8)}…</b>
              </p>
            ) : snap.delivery === 'reconcile' ? (
              <>
                <p>
                  <b>Pending on this device. Needs your review</b>
                </p>
                <p>
                  The host has no receipt and this batch belongs to an ended or closed review. It will not be
                  resent.
                </p>
                <button type="button" className="btn alt" onClick={() => void controller.actions.abandon()}>
                  Return to drafts
                </button>
              </>
            ) : (
              <>
                <div className="b-h">
                  <b>Pending on this device</b>
                  <button
                    type="button"
                    className="btn"
                    data-action="retry"
                    onClick={controller.actions.retry}
                  >
                    Retry
                  </button>
                </div>
                {snap.missingImage ? (
                  <label>
                    Attach the original image again ·{' '}
                    {snap.pending.files?.find((f) => f.digest === snap.missingImage)?.name}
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
                  <p>The host didn’t answer. Retrying uses the same ID, so nothing is stored twice.</p>
                )}
              </>
            )}
            {snap.pending.message && <p className="said">{snap.pending.message}</p>}
            {Boolean(snap.pending.files?.length) && (
              <p>
                {imageCount(snap.pending.files?.length)}{' '}
                {snap.delivery === 'sending' ? 'uploading with this batch' : 'kept on this device'}.
              </p>
            )}
            {snap.pending.end && <p>This batch also ends the review.</p>}
          </div>
        )}
        {!queued.length && !snap.pending && (
          <p>
            {readOnly
              ? 'This revision is read-only.'
              : 'Queued answers and notes wait here until you send them.'}
          </p>
        )}
        {queued.map((d) => {
          const status = statusOf(d, version(d));
          const sending = reserved.has(`${d.key}:${d.version}`);
          const name = d.questionId ?? 'Note';
          return (
            <div className="row" data-row={d.key} key={d.key}>
              <input
                type="checkbox"
                aria-label={`Send ${name}`}
                disabled={status !== 'queued' || sending || readOnly}
                checked={d.pick && status === 'queued'}
                onChange={(e) => controller.actions.pick(d, e.target.checked)}
              />
              {d.questionId ? <span className="tag">{d.questionId}</span> : <span className="pin">✎</span>}
              <div>
                <p className="v">
                  {itemSummary(
                    d.queued!.item,
                    state.packet.questions.find((q) => q.id === d.questionId),
                  )}
                </p>
                {d.queued!.item.kind === 'answer' && d.queued!.fields.note && (
                  <p className="m">{d.queued!.fields.note}</p>
                )}
                <p className="m">
                  {[d.where, imageCount(d.queued!.fields.files?.length)].filter(Boolean).join(' · ')}
                </p>
                {status === 'edited' && <p className="w">You changed this. Update it before sending.</p>}
                {status === 'stale' && <p className="w">The question changed. Update it before sending.</p>}
              </div>
              <div className="a">
                <button type="button" onClick={() => edit(d)}>
                  Edit
                </button>
                <button
                  type="button"
                  aria-label={`Take ${name} out and keep the draft`}
                  disabled={sending || readOnly || snap.queueing.includes(d.key)}
                  onClick={() => controller.actions.unqueue(d)}
                >
                  ×
                </button>
              </div>
            </div>
          );
        })}
        {drafts.length > 0 && (
          <p className="not-queued">Not queued: {drafts.map((d) => d.questionId ?? 'note').join(', ')}.</p>
        )}
        {snap.older.length > 0 && (
          <details className="ob-fold">
            <summary>
              Unsent from earlier revisions <span className="ob-cnt">{snap.older.length}</span>
            </summary>
            <div className="ob-fold-body">
              {snap.older.map((d) => (
                <div className="batch" key={`${d.revision}:${d.key}`}>
                  <p>
                    <b>R{d.revision}</b> · {d.where}
                  </p>
                  <p className="said">
                    {[d.values.join(', '), d.text, d.note, imageCount(d.files?.length)]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                  {!readOnly &&
                    d.questionId &&
                    state.packet.questions.some((q) => q.id === d.questionId) &&
                    !snap.drafts[d.key] && (
                      <button
                        type="button"
                        className="link"
                        onClick={() => controller.actions.copyForward(d)}
                      >
                        Copy to R{state.revision}
                      </button>
                    )}
                </div>
              ))}
            </div>
          </details>
        )}
        <Pickup controller={controller} snap={snap} />
        {snap.sent.length > 0 &&
          (() => {
            const activeSent = snap.sent.filter(
              ({ receipt }) =>
                receipt.sequence > state.cursor || state.openItems.some((i) => i.batchId === receipt.batchId),
            );
            const settledSent = snap.sent.filter(
              ({ receipt }) =>
                receipt.sequence <= state.cursor &&
                !state.openItems.some((i) => i.batchId === receipt.batchId),
            );
            const renderBatch = ({ receipt, message: said }: (typeof snap.sent)[number]) => {
              const open = state.openItems.filter((i) => i.batchId === receipt.batchId);
              return (
                <div className="batch" data-batch={receipt.batchId} key={receipt.batchId}>
                  <b>Batch {receipt.batchId.slice(0, 8)}</b>
                  <span className="ids">
                    {' '}
                    · {receipt.items.length} {receipt.items.length === 1 ? 'item' : 'items'}
                  </span>
                  {said && <p className="said">{said}</p>}
                  <ul className="steps">
                    <li className="did" data-receipt="host">
                      Saved on host {new Date(receipt.storedAt).toLocaleTimeString()}
                    </li>
                    <li
                      data-receipt="agent"
                      className={
                        receipt.sequence > state.cursor || open.some((i) => i.status === 'received')
                          ? undefined
                          : 'did'
                      }
                    >
                      {receipt.sequence > state.cursor
                        ? 'Updating delivery status…'
                        : open.some((i) => i.status === 'received')
                          ? 'Waiting for the agent'
                          : open.length
                            ? `${open.length} still open: ${[...new Set(open.map((i) => i.status))].join(', ')}`
                            : 'No items outstanding'}
                    </li>
                  </ul>
                </div>
              );
            };
            return (
              <>
                {activeSent.length > 0 && (
                  <>
                    <h3>In flight</h3>
                    {activeSent.map(renderBatch)}
                  </>
                )}
                {settledSent.length > 0 && (
                  <details className="ob-fold" data-section="sent-history">
                    <summary>
                      Previous sent{' '}
                      <span className="ob-cnt">
                        {settledSent.length} {settledSent.length === 1 ? 'batch' : 'batches'}
                      </span>
                    </summary>
                    <div className="ob-fold-body">{settledSent.map(renderBatch)}</div>
                  </details>
                )}
              </>
            );
          })()}
        <History controller={controller} snap={snap} followUp={followUp} showContext={showContext} />
      </div>
      {!readOnly && (
        <div className="o-c" id="obCompose" {...imageTarget(controller, undefined, snap.preparing)}>
          <Conflict controller={controller} snap={snap} id="message" />
          <label className="fl" htmlFor="obMsg">
            Message to the agent (optional)
          </label>
          <textarea
            id="obMsg"
            rows={2}
            readOnly={snap.preparing}
            placeholder="Anything beyond your answers and notes"
            value={snap.message.text}
            onChange={(e) =>
              controller.actions.message({
                text: e.target.value,
                from: e.target.selectionStart,
                to: e.target.selectionEnd,
              })
            }
          />
          <Attachments controller={controller} snap={snap} files={attached} readOnly={snap.preparing} />
          {boundTarget && (
            <label className="ob-notify">
              <input
                type="checkbox"
                checked={autoNotify}
                disabled={snap.preparing}
                onChange={(e) => setAutoNotify(e.target.checked)}
              />
              <span>
                Notify “<bdi>{boundTarget.label}</bdi>” in {boundTarget.source} if agent isn’t listening.
                {state.recontact.delivery === 'nextTurn'
                  ? ' Reserve pickup for the next turn.'
                  : ` Send by ${state.recontact.delivery === 'queue' ? 'queue' : 'mailbox'}. This may use model credit.`}
              </span>
            </label>
          )}
          {!boundTarget && !readOnly && (
            <p className="ob-unlinked">
              No chat is linked to this review. If the agent isn’t listening, ask it to resume after you send.
            </p>
          )}
          <div className="o-s">
            <p id="obSum">{summary}</p>
            <button
              type="button"
              className="btn"
              id="obSend"
              data-action="send"
              aria-describedby="obSum"
              disabled={!count || Boolean(snap.pending) || blocked}
              onClick={() =>
                void controller.actions.send(
                  false,
                  boundTarget && autoNotify ? state.recontact.binding : undefined,
                )
              }
            >
              {snap.preparing
                ? 'Sending…'
                : !count
                  ? 'Send'
                  : !ready.length
                    ? 'Send message'
                    : count === total
                      ? `Send ${count}`
                      : `Send ${count} of ${total}`}
            </button>
          </div>
          <Ending
            controller={controller}
            snap={snap}
            unsent={total + drafts.length + snap.adding.length > 0}
          />
        </div>
      )}
    </div>
  );
}
