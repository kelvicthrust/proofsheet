// Turns the saved transcript into what the Messages tab shows. No DOM or storage here.
import type { Entry, Item, State } from '../../contracts/src/index.ts';
import { newDraft, type Draft } from './drafts.ts';

type BatchEntry = Extract<Entry, { kind: 'batch' }>;
type ReplyEntry = Extract<Entry, { kind: 'reply' }>;
export type SentItem = BatchEntry['body']['items'][number];
export type Result = ReplyEntry['body']['items'][number] & { sequence: number };

export type SentLine = {
  item: SentItem;
  /** The work this is about: the item itself, or what a reopened item reopens. */
  about: SentItem;
  originalRevision?: number;
  result?: Result;
  /** What a follow-up adds to. */
  follows?: { about: SentItem; originalRevision: number };
  /** Sent back to the agent since, as a new item. */
  reopened: boolean;
  /** The owner has added to it since. */
  followed: boolean;
};
/** What one reply said about one sent item. Only the newest word on an item can be acted on. */
export type Outcome = { line: SentLine; result: Result; current: boolean };
export type Sent = {
  kind: 'sent';
  sequence: number;
  at: string;
  revision: number;
  batchId: string;
  lines: SentLine[];
  /** When the agent had picked up everything here. */
  pickedUp?: string;
  /** Anything the agent has not dealt with yet. */
  active: boolean;
};
export type Turn =
  | Sent
  | { kind: 'reply'; sequence: number; at: string; text: string; outcomes: Outcome[]; unread: boolean }
  | { kind: 'closure'; sequence: number; at: string; actor: 'agent' | 'owner' };

export type Thread = { earlier: Turn[]; turns: Turn[]; unread: number[] };

const done = (line: Pick<SentLine, 'result'>) =>
  line.result?.outcome === 'applied' || line.result?.outcome === 'answered';

/** What a follow-up adds to. A reopen is the same item again, so it does not count. */
const followsOf = (item: SentItem) =>
  item.kind !== 'reopen' && 'follows' in item ? item.follows : undefined;

export function thread(entries: Entry[], state: Pick<State, 'openItems' | 'readSeq'>): Thread {
  const origins = new Map<string, { about: SentItem; originalRevision: number }>();
  const results = new Map<string, Result>();
  const picked = new Map<string, string>();
  const reopened = new Set<string>();
  const followed = new Set<string>();
  for (const entry of entries) {
    if (entry.kind === 'batch')
      for (const item of entry.body.items) {
        const origin = item.kind === 'reopen' ? origins.get(item.follows) : undefined;
        origins.set(item.id, origin ?? { about: item, originalRevision: entry.revision });
        if (item.kind === 'reopen') reopened.add(item.follows);
        else if (followsOf(item)) followed.add(followsOf(item)!);
      }
    else if (entry.kind === 'ack') for (const { id } of entry.body.items) picked.set(id, entry.at);
    else if (entry.kind === 'reply')
      for (const outcome of entry.body.items) {
        // A new request needs its own answer, even if the owner answered an earlier one.
        if (outcome.outcome === 'clarify') followed.delete(outcome.id);
        results.set(outcome.id, { ...outcome, sequence: entry.sequence });
      }
  }
  const waiting = new Set(
    state.openItems.filter((i) => i.status === 'received' || i.status === 'acknowledged').map((i) => i.id),
  );
  const turns: Turn[] = [];
  const unread: number[] = [];
  const sent = new Map<string, SentLine>();
  for (const entry of entries) {
    const { sequence, at } = entry;
    if (entry.kind === 'closure') turns.push({ kind: 'closure', sequence, at, actor: entry.body.actor });
    else if (entry.kind === 'batch') {
      const lines = entry.body.items.map((item): SentLine => ({
        item,
        ...origins.get(item.id)!,
        follows: origins.get(followsOf(item) ?? ''),
        // Work that went back to the agent has no result again until the next reply.
        result: waiting.has(item.id) ? undefined : results.get(item.id),
        reopened: reopened.has(item.id),
        followed: followed.has(item.id),
      }));
      for (const line of lines) sent.set(line.item.id, line);
      const ids = entry.body.items.map((i) => i.id);
      turns.push({
        kind: 'sent',
        sequence,
        at,
        revision: entry.revision,
        batchId: entry.body.receipt.batchId,
        lines,
        active: ids.some((id) => waiting.has(id)),
        ...(ids.every((id) => picked.has(id)) ? { pickedUp: latest(ids.map((id) => picked.get(id)!)) } : {}),
      });
    } else if (entry.kind === 'reply') {
      const fresh = sequence > state.readSeq;
      if (fresh) unread.push(sequence);
      const outcomes = entry.body.items.flatMap((outcome): Outcome[] => {
        const line = sent.get(outcome.id);
        const result = { ...outcome, sequence };
        return line ? [{ line, result, current: line.result?.sequence === sequence }] : [];
      });
      turns.push({ kind: 'reply', sequence, at, text: entry.body.text, outcomes, unread: fresh });
    }
  }
  // Fold everything before the latest finished exchange, up to the first thing that still needs someone.
  const settled = (turn: Turn) =>
    turn.kind === 'reply' ? !turn.unread : turn.kind === 'closure' || turn.lines.every(done);
  const lastDone = turns.findLastIndex((turn) => turn.kind === 'sent' && settled(turn));
  const firstOpen = turns.findIndex((turn) => !settled(turn));
  const cut = Math.max(0, Math.min(lastDone, firstOpen < 0 ? lastDone : firstOpen));
  const earlier = turns.slice(0, cut).some((turn) => turn.kind === 'sent') ? turns.slice(0, cut) : [];
  return { earlier, turns: turns.slice(earlier.length), unread };
}

const latest = (times: string[]) => times.reduce((a, b) => (a > b ? a : b));

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const join = (parts: string[]) => new Intl.ListFormat('en-GB').format(parts);

/** "1 answer and 2 notes". A message to the agent is counted apart, because it is written in the Outbox. */
export function countWords(items: { kind: string }[]): string {
  const answers = items.filter((i) => i.kind === 'answer').length;
  const reopened = items.filter((i) => i.kind === 'reopen').length;
  const notes = items.length - answers - reopened;
  return join([
    ...(answers ? [plural(answers, 'answer')] : []),
    ...(notes ? [plural(notes, 'note')] : []),
    ...(reopened ? [plural(reopened, 'reopened note')] : []),
  ]);
}

export function readyWords(items: { kind: string }[], message: boolean): string {
  if (!items.length) return message ? 'Your message is ready' : '';
  return `${countWords(items)}${message ? ' and a message' : ''} ready`;
}

export function sendWords(items: number, message: boolean): string {
  if (!items) return message ? 'Send message' : 'Send';
  return `Send ${plural(items, 'item')}${message ? ' and message' : ''}`;
}

export function sentWords(lines: SentLine[]): string {
  const items = lines.map((l) => l.item);
  const approval = items.find((i) => i.kind === 'approval');
  if (approval) return `You approved revision ${approval.revision}`;
  const rest = items.filter((i) => i.kind !== 'message');
  const said = rest.length < items.length;
  if (!rest.length) return 'You sent a message';
  const words = countWords(rest);
  const what = said || words.includes(' and ') ? plural(rest.length, 'item') : words;
  return `You sent ${what}${said ? ' and a message' : ''}`;
}

export const outcomeWords = {
  applied: 'Done',
  answered: 'Answered',
  clarify: 'Needs more from you',
  deferred: 'Deferred',
} as const;

/** One short phrase for a folded list of results. */
export function resultWords(lines: Pick<SentLine, 'result'>[]): string {
  const open = lines.filter((l) => !done(l));
  if (open.length) {
    const kinds = (outcome: string) => open.filter((l) => l.result?.outcome === outcome).length;
    return join([
      ...(kinds('clarify')
        ? [`${kinds('clarify')} ${kinds('clarify') === 1 ? 'needs' : 'need'} more from you`]
        : []),
      ...(kinds('deferred') ? [`${kinds('deferred')} deferred`] : []),
      ...(open.some((l) => !l.result) ? ['Waiting for the agent'] : []),
    ]);
  }
  if (lines.length === 1) return outcomeWords[lines[0]!.result!.outcome];
  return lines.length === 2 ? 'Both done' : `All ${lines.length} done`;
}

export function timeWords(at: string, now = new Date()): string {
  const date = new Date(at);
  const time = date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (date.toDateString() === now.toDateString()) return time;
  return `${date.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${time}`;
}

/** A follow-up or a reopen, ready to queue. It keeps the place the original was about while that still exists. */
export function againDraft(
  kind: 'follow' | 'reopen',
  line: SentLine,
  sentRevision: number,
  state: Pick<State, 'revision' | 'packet'>,
  about: string,
  note: string,
): Draft {
  const base = { follows: line.item.id, quote: about, note };
  const key = `n:${crypto.randomUUID()}`;
  if (kind === 'reopen')
    return newDraft(key, state.revision, { ...base, reopen: true, where: 'Reopened note' });
  const from = line.about as Item;
  const question = 'question' in from ? from.question : undefined;
  const anchor = 'anchor' in from ? from.anchor : undefined;
  const block =
    anchor && state.packet.documents.some((d) => d.blocks.some((b) => b.id === anchor.block))
      ? anchor.block
      : undefined;
  return newDraft(key, state.revision, {
    ...base,
    where: 'Follow-up',
    ...(question && state.packet.questions.some((q) => q.id === question) ? { questionId: question } : {}),
    // A precise spot may have moved in a newer revision. Its section has not.
    ...(anchor && block
      ? {
          anchor:
            (line.originalRevision ?? sentRevision) === state.revision
              ? anchor
              : { block, kind: 'block' as const },
        }
      : {}),
  });
}
