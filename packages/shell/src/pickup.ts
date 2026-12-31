import type { State } from '../../contracts/src/index.ts';

export type Offer = {
  epoch: number;
  binding: string;
  batchId: string;
  source: string;
  target: string;
  method: string;
  usage: string;
};

/** The host picks the destination. No form field or fallback can change it. */
export function pickupOffer(
  state: Pick<State, 'epoch' | 'closed' | 'presence' | 'openItems' | 'recontact'>,
): Offer | null {
  const {
    mode,
    state: status,
    delivery,
    binding,
    targetLabel,
    eligibleBatchId,
    retryAfter,
  } = state.recontact;
  if (
    state.closed !== 'open' ||
    state.presence.listener !== 'absent' ||
    status !== 'idle' ||
    !binding ||
    !targetLabel?.trim() ||
    !eligibleBatchId ||
    retryAfter ||
    !state.openItems.some((item) => item.batchId === eligibleBatchId)
  )
    return null;
  const common = { epoch: state.epoch, binding, batchId: eligibleBatchId, target: targetLabel };
  if ((mode === 'orca' || mode === 'paseo') && delivery === 'queue') {
    return {
      ...common,
      source: mode === 'orca' ? 'Orca Chat' : 'Paseo chat',
      method: 'queueing a message',
      usage: 'This may start a model turn and use model credit. It won’t interrupt a running turn.',
    };
  }
  if (mode !== 'terminal' || (delivery !== 'mailbox' && delivery !== 'nextTurn')) return null;
  return {
    ...common,
    source: 'terminal chat',
    method: delivery === 'mailbox' ? 'its verified mailbox' : 'reserving pickup for its next turn',
    usage:
      delivery === 'mailbox'
        ? 'This may start a model turn and use model credit. Nothing is typed into the terminal.'
        : 'This won’t start a model turn or type into the terminal.',
  };
}

export function sameOffer(a: Offer | null, b: Offer | null): boolean {
  return Boolean(
    a &&
    b &&
    a.epoch === b.epoch &&
    a.binding === b.binding &&
    a.batchId === b.batchId &&
    a.source === b.source &&
    a.target === b.target &&
    a.method === b.method,
  );
}

export type ApprovalNotice = { question: string; revision: number; epoch: number; binding: string };

/**
 * What to do about telling the original chat that an approval is waiting. The owner confirmed this
 * destination with the approval. A listener that is still live, or the host's rate limit, only delays it.
 */
export function approvalNotice(
  state: Parameters<typeof pickupOffer>[0],
  want: ApprovalNotice,
): Offer | 'wait' | 'done' {
  // The host orders outstanding items by delivery, even when it hides eligibility during a wait.
  const item = state.openItems.at(-1);
  const { binding, state: status, eligibleBatchId } = state.recontact;
  if (
    item?.kind !== 'approval' ||
    item.question !== want.question ||
    item.revision !== want.revision ||
    item.status !== 'received' ||
    state.closed !== 'open' ||
    state.epoch !== want.epoch ||
    binding !== want.binding ||
    status !== 'idle' ||
    (eligibleBatchId && eligibleBatchId !== item.batchId)
  )
    return 'done';
  if (state.presence.listener !== 'absent' || state.recontact.retryAfter) return 'wait';
  return pickupOffer(state) ?? 'done';
}
