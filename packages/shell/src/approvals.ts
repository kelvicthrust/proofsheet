// When an approval can be given. The host repeats every check when the owner confirms.
import type { Question, Receipt, State } from '../../contracts/src/index.ts';
import type { Draft } from './drafts.ts';
import { hasDecisionEdit, statusOf } from './drafts.ts';

type Approval = Extract<Question, { kind: 'approval' }>;
export type View = {
  state: Pick<
    State,
    'packet' | 'questions' | 'openItems' | 'approvals' | 'revision' | 'head' | 'closed' | 'cursor'
  >;
  drafts: Record<string, { data: Draft }>;
  conflicts: Record<string, unknown>;
  pending?: { revision: number };
  sent: { receipt: Pick<Receipt, 'revision' | 'sequence'> }[];
};

export const questionKey = (id: string) => `q:${id}`;

/** Prerequisite questions that still block this approval, by what the owner can do about them. */
export function blockers(q: Approval, { state, drafts, conflicts }: View) {
  const blocks = new Set(
    state.packet.documents.filter((d) => q.covers.includes(d.id)).flatMap((d) => d.blocks.map((b) => b.id)),
  );
  const key = questionKey(q.id);
  let scopeDirty = Boolean(conflicts[key]) || statusOf(drafts[key]?.data) !== 'open';
  const missing: string[] = [];
  const held: string[] = [];
  const unsent: string[] = [];
  for (const { id, kind, context, required } of state.packet.questions) {
    if (kind === 'approval') continue;
    const explicit = q.requires.includes(id);
    if (!explicit && !blocks.has(context)) continue;
    // Approval freezes optional covered answers too, even though they aren't prerequisites.
    const draft = drafts[questionKey(id)]?.data;
    const dirty = conflicts[questionKey(id)] || (draft && hasDecisionEdit(draft));
    if (dirty) scopeDirty = true;
    if (!explicit && !required) continue;
    if (dirty) unsent.push(id);
    const recorded = state.questions.find((s) => s.id === id);
    if (recorded?.state !== 'answered') missing.push(id);
    if (
      (recorded?.state === 'answered' && ['clarify', 'deferred'].includes(recorded.answer.status)) ||
      state.openItems.some(
        (i) =>
          'question' in i &&
          i.question === id &&
          i.revision === state.revision &&
          ['clarify', 'defer', 'reopen'].includes(i.kind),
      )
    )
      held.push(id);
  }
  return { missing, held, unsent, scopeDirty };
}

/**
 * Feedback on this revision that the agent has not finished with, so a newer revision may follow.
 * An approval of another scope asks for no change here.
 */
export function withAgent({ state, pending, sent }: View): boolean {
  return (
    pending?.revision === state.revision ||
    sent.some(({ receipt: r }) => r.revision === state.revision && r.sequence > state.cursor) ||
    state.openItems.some(
      (i) =>
        i.revision === state.revision &&
        i.kind !== 'approval' &&
        (i.status === 'received' || i.status === 'acknowledged'),
    )
  );
}

/** An approval the owner cannot give yet stays out of the list, unless it holds their own writing. */
export function isWaiting(q: Question, view: View): boolean {
  const { state } = view;
  if (q.kind !== 'approval' || state.closed !== 'open' || state.revision !== state.head) return false;
  if (state.approvals.some((a) => a.scope === q.scope && a.revision === state.revision)) return false;
  const own = view.drafts[questionKey(q.id)]?.data;
  if (view.conflicts[questionKey(q.id)] || statusOf(own) !== 'open') return false;
  const { missing, held, unsent } = blockers(q, view);
  return missing.length + held.length + unsent.length > 0 || withAgent(view);
}

/** One line naming what comes before the waiting approvals, or nothing when none wait. */
export function waitingText(view: View): string {
  const all = view.state.packet.questions.flatMap((q) =>
    q.kind === 'approval' && isWaiting(q, view) ? [blockers(q, view)] : [],
  );
  if (!all.length) return '';
  const list = (ids: string[]) => {
    const unique = [...new Set(ids)];
    return unique.length > 3 ? `${unique.length} questions` : new Intl.ListFormat('en').format(unique);
  };
  const queued = (id: string) => {
    const draft = view.drafts[questionKey(id)]?.data;
    return draft?.queued?.item.kind === 'answer' && draft.queued.version === draft.version;
  };
  const what = all.length > 1 ? 'Approvals open' : 'Approval opens';
  const answers = all.flatMap((b) => [...b.missing, ...b.unsent]);
  const held = all.flatMap((b) => b.held);
  if (!answers.length)
    return held.length
      ? `${what} once your request on ${list(held)} is resolved.`
      : `${what} once the agent has worked through what you sent.`;
  return `${what} after you ${answers.every(queued) ? 'send' : 'answer and send'} ${list(answers)}.`;
}
