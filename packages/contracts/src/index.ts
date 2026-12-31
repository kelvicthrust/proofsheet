import validators from './generated/validate.cjs';
import type {
  Packet,
  Batch,
  Decision,
  LibraryCatalog,
  ReconnectRequest,
  Report,
  SaveBoard,
} from './generated/types.ts';
import { createRequire } from 'node:module';
const serialize = createRequire(import.meta.url)('canonicalize') as (value: unknown) => string | undefined;
export type * from './generated/types.ts';

export function fail(status: number, code: string, message: string, at?: string): never {
  throw Object.assign(new Error(message), { status, code, at, retryable: status === 503 });
}

export function canonical(value: unknown): string {
  return serialize(value) ?? fail(422, 'invalid_json', 'A JSON value is required.');
}

// JSON.parse decides grammar. A second, bounded pass examines raw object keys
// before any parsed value can be used (including equivalent escape spellings).
export function parseStrict(raw: string): unknown {
  let result: unknown;
  try {
    result = JSON.parse(raw);
  } catch {
    fail(400, 'invalid_json', 'Expected one complete UTF-8 JSON value.');
  }
  const stack: Set<string>[] = [];
  for (const match of raw.matchAll(/"(?:[^"\\]|\\.)*"|[{}\[\]]|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g)) {
    const token = match[0];
    if (token === '{' || token === '[') {
      if (stack.length >= 96) fail(400, 'too_deep', 'JSON nesting exceeds 96 levels.');
      stack.push(new Set());
    } else if (token === '}' || token === ']') stack.pop();
    else if (token[0] === '"') {
      const value = JSON.parse(token) as string;
      if (!value.isWellFormed()) fail(400, 'unicode', 'Invalid Unicode in JSON string.');
      let end = match.index + token.length;
      while (/\s/.test(raw[end] ?? '')) end++;
      if (raw[end] === ':') {
        const keys = stack.at(-1)!;
        if (keys.has(value)) fail(400, 'duplicate_key', 'Object keys must be unique.');
        keys.add(value);
      }
    } else if (!Number.isFinite(Number(token))) fail(400, 'number', 'Use finite numbers.');
  }
  return result;
}

function check<T>(key: string, value: unknown): T {
  const validator = validators[key];
  if (!validator(value)) {
    const errors = validator.errors ?? [];
    const deepest = Math.max(0, ...errors.map((e) => e.instancePath.length));
    const cause = errors.find((e) => e.instancePath.length === deepest && e.keyword !== 'const') ?? errors[0];
    fail(
      422,
      'invalid_' + key.toLowerCase(),
      key + ' ' + (cause?.instancePath || '/') + ' ' + (cause?.message ?? 'does not match the contract'),
      cause?.instancePath,
    );
  }
  return value as T;
}
function unique(values: string[], at: string) {
  const set = new Set(values);
  if (values.length !== set.size) fail(422, 'duplicate', 'Values must be unique at ' + at, at);
  return set;
}
function ref(set: Set<string>, key: string, at: string) {
  if (!set.has(key)) fail(422, 'unknown_reference', 'Unknown reference ' + key + ' at ' + at, at);
}

export function validatePacket(value: unknown): Packet {
  const p = check<Packet>('Packet', value);
  const docs = unique(
    p.documents.map((d) => d.id),
    '/documents',
  );
  const sources = unique(
    p.sources.map((s) => s.id),
    '/sources',
  );
  const assets = unique(
    p.assets.map((a) => a.id),
    '/assets',
  );
  const blocks = p.documents.flatMap((d) => d.blocks);
  const ids = unique(
    blocks.map((b) => b.id),
    '/documents/*/blocks',
  );
  const questions = unique(
    p.questions.map((q) => q.id),
    '/questions',
  );
  unique(
    p.questions.filter((q) => q.kind === 'approval').map((q) => q.scope),
    '/questions/*/scope',
  );
  unique(
    p.assets.map((a) => a.path),
    '/assets/*/path',
  );
  for (const [i, a] of p.assets.entries()) {
    if (
      /[\x00-\x1f\\:]/.test(a.path) ||
      a.path.split('/').some((s) => !s || s === '.' || s === '..' || s.startsWith('.'))
    )
      fail(422, 'path', 'Use a relative, non-hidden path inside the workspace.', '/assets/' + i + '/path');
  }
  for (const s of p.sources)
    if (!URL.canParse(s.uri) || !['http:', 'https:'].includes(new URL(s.uri).protocol))
      fail(422, 'source', 'Use an HTTP(S) source link.');
  for (const d of p.documents)
    for (const key of d.sources) ref(sources, key, '/documents/' + d.id + '/sources');
  for (const b of blocks) {
    const at = '/blocks/' + b.id;
    if ('asset' in b) ref(assets, b.asset, at);
    if ('rows' in b) {
      unique(
        b.rows.map((r) => r.id),
        at,
      );
      if (b.rows.some((r) => r.cells.length !== b.columns.length))
        fail(422, 'table', 'Each row needs one cell per column.', at);
    }
    if (b.kind === 'preview') for (const key of unique(b.resources, at)) ref(assets, key, at);
    if (b.kind === 'slides') {
      unique(
        b.pages.map((page) => page.id),
        at,
      );
      for (const page of b.pages) ref(assets, page.asset, at);
    }
    if (b.kind === 'diagram' && b.fallback) ref(assets, b.fallback, at);
  }
  for (const change of p.changes) ref(ids, change.block, '/changes');
  for (const [i, q] of p.questions.entries()) {
    const at = '/questions/' + i;
    ref(ids, q.context, at + '/context');
    if (!q.prompt.trim() || !q.why.trim()) fail(422, 'question', 'Provide a prompt and a reason.', at);
    if ('options' in q) {
      const opts = unique(
        q.options.map((o) => o.value),
        at + '/options',
      );
      if (q.kind === 'multiple' && (q.min > q.max || q.max > opts.size))
        fail(422, 'bounds', 'Set minimum and maximum within the available options.', at);
      if ('recommend' in q && q.recommend) {
        const selected = typeof q.recommend === 'string' ? [q.recommend] : q.recommend;
        for (const key of unique(selected, at)) ref(opts, key, at + '/recommend');
        if (q.kind === 'multiple' && (selected.length < q.min || selected.length > q.max))
          fail(422, 'bounds', 'Recommendation violates choice bounds.', at);
      }
    }
    if (q.kind === 'dispositions')
      unique(
        q.rows.map((r) => r.id),
        at + '/rows',
      );
    if (q.kind === 'approval') {
      for (const key of unique(q.covers, at)) ref(docs, key, at + '/covers');
      for (const key of unique(q.requires, at)) {
        ref(questions, key, at + '/requires');
        if (p.questions.find((v) => v.id === key)?.kind === 'approval')
          fail(422, 'dependency', 'An approval cannot require another approval.', at);
      }
    }
  }
  return p;
}
export function validateBatch(value: unknown) {
  const b = check<Batch>('Batch', value);
  unique(
    b.items.map((i) => i.id),
    '/items',
  );
  unique(
    b.items.filter((i) => i.kind === 'answer').map((i) => i.question),
    '/items/questions',
  );
  unique(
    b.items.filter((i) => i.kind === 'reopen').map((i) => i.follows),
    '/items/follows',
  );
  if (b.items.filter((i) => i.kind === 'message').length > 1)
    fail(422, 'message', 'Only one message per batch.');
  for (const item of b.items) {
    if (
      ['annotation', 'message', 'comment', 'clarify', 'defer'].includes(item.kind) &&
      !item.note?.trim() &&
      (!item.files?.length || item.kind === 'clarify' || item.kind === 'defer')
    )
      fail(422, 'empty', 'Include feedback text or an attachment.');
    if (item.kind === 'comment' && !item.anchor && !item.question)
      fail(422, 'context', 'Comments need a question or anchor.');
    if (item.files) unique(item.files, '/items/files');
  }
  return b;
}
export const validateDecision = (value: unknown) => check<Decision>('Decision', value);
export const validateReconnect = (value: unknown) => check<ReconnectRequest>('ReconnectRequest', value);
export const validateReport = (value: unknown) => check<Report>('Report', value);
export const validateBoard = (value: unknown) => check<SaveBoard>('SaveBoard', value);
export const validateLibraryCatalog = (value: unknown) => check<LibraryCatalog>('LibraryCatalog', value);
