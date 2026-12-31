// Pure draft rules: edit, queue, revert, freeze and settle. No DOM or storage here.
import type { Answer, Batch, Item, Question } from '../../contracts/src/index.ts';
import { limitProblem, uniqueFiles, type FileRef } from './attachments.ts';

export type Anchor = Extract<Item, { kind: 'annotation' }>['anchor'];
export type Fields = {
  mode: 'answer' | 'clarify' | 'defer';
  values: string[];
  custom: boolean;
  text: string;
  rows: Record<string, { value: string; note: string }>;
  note: string;
  files?: FileRef[];
};
export type Draft = Fields & {
  key: string;
  revision: number;
  questionId?: string;
  issues?: string[];
  board?: { block: string; scene: string; image: string; summary: string };
  anchor?: Anchor;
  follows?: string;
  /** Sends the finished item it follows back to the agent. */
  reopen?: boolean;
  where: string;
  quote: string;
  version: number;
  pick: boolean;
  queued?: { version: number; item: Item; fields: Fields };
};
export type Reserved = { key: string; version: number; itemId: string };

export function newDraft(key: string, revision: number, extra: Partial<Draft> = {}): Draft {
  return {
    key,
    revision,
    where: '',
    quote: '',
    version: 0,
    pick: true,
    mode: 'answer',
    values: [],
    custom: false,
    text: '',
    rows: {},
    note: '',
    ...extra,
  };
}
export const edit = (draft: Draft, patch: Partial<Draft>): Draft => ({
  ...draft,
  ...patch,
  version: draft.version + 1,
});

const fieldsOf = (d: Draft): Fields =>
  structuredClone({
    mode: d.mode,
    values: d.values,
    custom: d.custom,
    text: d.text,
    rows: d.rows,
    note: d.note,
    files: d.files ?? [],
  });
const filled = (s: string) => s.trim().length > 0;

export function hasDecisionEdit(d: Draft): boolean {
  return Boolean(
    d.values.length ||
    d.custom ||
    d.text.trim() ||
    Object.keys(d.rows).length ||
    d.mode !== 'answer' ||
    (d.queued && d.queued.item.kind !== 'comment'),
  );
}

export function isEmpty(d: Draft): boolean {
  return (
    !d.reopen &&
    !filled(d.note) &&
    !d.files?.length &&
    !filled(d.text) &&
    !d.values.length &&
    !d.custom &&
    !Object.keys(d.rows).length &&
    d.mode === 'answer'
  );
}

export type Built = { item: Item; error?: undefined } | { item?: undefined; error: string };

/** Turns the current draft into one submission item, or says why it cannot be queued. Never picks a default. */
export function buildItem(
  d: Draft,
  question: Question | undefined,
  questionVersion: number,
  id: string,
): Built {
  const note = filled(d.note) ? { note: d.note } : {};
  const follows = d.follows ? { follows: d.follows } : {};
  const attached = uniqueFiles(d.files ?? []);
  const tooMany = limitProblem(attached);
  if (tooMany) return { error: tooMany };
  const files = attached.length ? { files: attached.map((f) => f.digest) } : {};
  const content = filled(d.note) || attached.length > 0;
  const made = (item: unknown): Built => ({ item: item as Item });
  if (d.reopen) return made({ id, kind: 'reopen', ...note, ...files, ...follows });
  if (d.issues) return made({ id, kind: 'issues', issues: d.issues, ...note, ...files, ...follows });
  if (d.board) {
    if (!attached.some((f) => f.digest === d.board!.image))
      return { error: 'Review and reattach the diagram preview.' };
    return made({ id, kind: 'board', ...d.board, ...note, ...files, ...follows });
  }
  if (!d.questionId) {
    if (!content) return { error: 'Write a note or attach an image first.' };
    if (d.anchor) return made({ id, kind: 'annotation', anchor: d.anchor, ...note, ...files, ...follows });
    return made({ id, kind: 'message', ...note, ...files, ...follows });
  }
  if (!question) return { error: 'This question is not in the current revision.' };
  const base = { id, question: question.id, ...note, ...files, ...follows };
  if (d.mode !== 'answer') {
    return filled(d.note) ? made({ ...base, kind: d.mode }) : { error: 'Give a reason in the note.' };
  }
  const answer = (value: Answer): Built =>
    made({ ...base, kind: 'answer', version: questionVersion, answer: value });
  const comment = (missing: string): Built =>
    content ? made({ ...base, kind: 'comment' }) : { error: missing };
  switch (question.kind) {
    case 'single':
      if (d.custom)
        return question.custom && filled(d.text)
          ? answer({ kind: 'custom', text: d.text } as Answer)
          : { error: 'Write your own answer, or choose an option.' };
      if (!d.values.length) return comment('Choose an option or write a note.');
      return question.options.some((o) => o.value === d.values[0])
        ? answer({ kind: 'choice', values: [d.values[0]] } as Answer)
        : { error: 'That option is no longer offered.' };
    case 'multiple': {
      if (!d.values.length) return comment('Choose options or write a note.');
      const known = d.values.every((v) => question.options.some((o) => o.value === v));
      if (!known) return { error: 'A chosen option is no longer offered.' };
      if (d.values.length < question.min || d.values.length > question.max)
        return { error: `Choose between ${question.min} and ${question.max}.` };
      return answer({ kind: 'choice', values: [...d.values] } as Answer);
    }
    case 'text':
      return filled(d.text)
        ? answer({ kind: 'text', text: d.text } as Answer)
        : comment('Write an answer or a note.');
    case 'dispositions': {
      if (!Object.keys(d.rows).length) return comment('Choose a disposition for each row, or write a note.');
      if (!question.rows.every((r) => d.rows[r.id]?.value))
        return { error: 'Choose a disposition for every row.' };
      const rows = question.rows.map((r) => {
        const row = d.rows[r.id]!;
        return { id: r.id, value: row.value, ...(filled(row.note) ? { note: row.note } : {}) };
      });
      return answer({ kind: 'dispositions', rows } as Answer);
    }
    default:
      return comment('Approval is a separate action. A note can be queued as a comment.');
  }
}

/** Queueing replaces the draft's one entry with a fresh item ID. */
export function queue(
  d: Draft,
  question: Question | undefined,
  questionVersion: number,
  id: string,
): { draft: Draft; error?: undefined } | { draft?: undefined; error: string } {
  const built = buildItem(d, question, questionVersion, id);
  if (!built.item) return { error: built.error };
  return {
    draft: { ...d, pick: true, queued: { version: d.version, item: built.item, fields: fieldsOf(d) } },
  };
}
export function revert(d: Draft): Draft {
  if (!d.queued) return d;
  const version = d.version + 1;
  return { ...d, ...structuredClone(d.queued.fields), version, queued: { ...d.queued, version } };
}

export type Status = 'open' | 'draft' | 'queued' | 'edited' | 'stale';
export function statusOf(d: Draft | undefined, questionVersion?: number): Status {
  if (!d) return 'open';
  if (!d.queued) return isEmpty(d) ? 'open' : 'draft';
  if (d.queued.version !== d.version) return 'edited';
  const item = d.queued.item;
  if (item.kind === 'answer' && questionVersion !== undefined && item.version !== questionVersion)
    return 'stale';
  return 'queued';
}

export type Target = { review: string; epoch: number; revision: number; digest: string };

export function selectionProblem(chosen: Draft[], hasMessage: boolean): string {
  const messages = chosen.filter((d) => d.queued?.item.kind === 'message').length + Number(hasMessage);
  if (messages > 1)
    return 'Send one message at a time. Choose Not now on a follow-up, or clear your message.';
  const answers = chosen.flatMap((d) => (d.queued?.item.kind === 'answer' ? [d.queued.item.question] : []));
  if (new Set(answers).size !== answers.length) return 'Select only one answer per question.';
  if (chosen.length + Number(hasMessage) > 256)
    return 'Send at most 256 items at once, including the message.';
  return '';
}

/** Selected, current, queued drafts plus the Outbox message become one immutable batch. */
export function freeze(input: {
  target: Target;
  drafts: Draft[];
  message: string;
  versions: Record<string, number>;
  batchId: string;
  messageId: string;
  messageFollows?: string;
  messageFiles?: FileRef[];
  end?: boolean;
}): { batch: Batch; reserved: Reserved[]; files: FileRef[] } | null {
  const { target, drafts, versions, batchId } = input;
  const chosen = drafts.filter(
    (d) =>
      d.pick &&
      d.revision === target.revision &&
      statusOf(d, d.questionId ? versions[d.questionId] : undefined) === 'queued',
  );
  const items: Item[] = chosen.map((d) => structuredClone(d.queued!.item));
  const message = input.message.trim();
  const attached = uniqueFiles(input.messageFiles ?? []);
  if (selectionProblem(chosen, Boolean(message || attached.length)) || limitProblem(attached)) return null;
  if (message || attached.length) {
    items.push({
      id: input.messageId,
      kind: 'message',
      ...(input.messageFollows ? { follows: input.messageFollows } : {}),
      ...(message ? { note: message } : {}),
      ...(attached.length ? { files: attached.map((f) => f.digest) } : {}),
    });
  }
  if (!items.length) return null;
  const batch = { schemaVersion: 1, ...target, batchId, end: input.end ?? false, items } as Batch;
  return {
    batch,
    reserved: chosen.map((d) => ({ key: d.key, version: d.version, itemId: d.queued!.item.id })),
    files: uniqueFiles([...chosen.flatMap((d) => d.queued!.fields.files ?? []), ...attached]),
  };
}

/** Removes only the exact version that was stored. A newer edit survives and follows the sent item. */
export function settle(d: Draft, reserved: Reserved): Draft | null {
  if (d.key !== reserved.key) return d;
  if (d.version === reserved.version && d.queued?.item.id === reserved.itemId) return null;
  // The reopen itself was sent. Words typed since then follow it as an ordinary note.
  if (d.reopen) {
    const { reopen: _reopen, queued: _queued, ...rest } = d;
    return isEmpty(rest) ? null : { ...rest, follows: reserved.itemId };
  }
  const next: Draft = { ...d, follows: reserved.itemId };
  if (d.queued) {
    if (d.queued.item.id === reserved.itemId) delete next.queued;
    else next.queued = { ...d.queued, item: { ...d.queued.item, follows: reserved.itemId } as Item };
  }
  return next;
}
