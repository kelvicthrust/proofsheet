import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Receipt } from '../packages/contracts/src/index.ts';
import { canonical, validateBatch } from '../packages/contracts/src/index.ts';
import {
  digestOf,
  limitProblem,
  prepare,
  uniqueFiles,
  type FileRef,
} from '../packages/shell/src/attachments.ts';
import { deliver, verifyReceipt, type Transport } from '../packages/shell/src/delivery.ts';
import { edit, freeze, isEmpty, newDraft, queue, revert, settle } from '../packages/shell/src/drafts.ts';
import { parsePick } from '../packages/shell/src/preview.ts';
import { pickupOffer, sameOffer } from '../packages/shell/src/pickup.ts';

const MiB = 1024 * 1024;
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const small = async () => ({ width: 10, height: 10 });
const ref = (c: string, size = 10): FileRef => ({
  digest: c.repeat(64),
  size,
  mediaType: 'image/png',
  name: `${c}.png`,
});
const target = { review: 'r1', epoch: 1, revision: 1, digest: 'a'.repeat(64) };
const receipt = { batchId: 'b1' } as Receipt;
const fail = (status: number) => Object.assign(new Error(`status ${status}`), { status });

test('receipt identity includes the frozen bytes, review, epoch and ordered item IDs', async () => {
  const note = edit(newDraft('n:1', 1, { anchor: { block: 'b1', kind: 'block' } }), { files: [ref('a')] });
  const { batch } = freeze({
    target,
    drafts: [queue(note, undefined, 0, 'first').draft!],
    message: 'two',
    versions: {},
    batchId: 'b1',
    messageId: 'second',
  })!;
  const requestHash = await digestOf(new TextEncoder().encode(canonical(batch)).buffer);
  const saved: Receipt = {
    review: 'r1',
    epoch: 1,
    revision: 1,
    batchId: 'b1',
    items: ['first', 'second'],
    requestHash,
    sequence: 2,
    storedAt: new Date(0).toISOString(),
    ended: false,
  };
  const body = JSON.stringify(batch);
  assert.equal(await verifyReceipt(body, saved), saved);
  for (const change of [
    { review: 'r2' },
    { epoch: 2 },
    { requestHash: '0'.repeat(64) },
    { items: ['second', 'first'] },
    { ended: true },
  ]) {
    await assert.rejects(verifyReceipt(body, { ...saved, ...change }), /does not match/);
  }
});

test('pickup confirmation pins the source, method, batch, epoch and verified label', () => {
  const state: Parameters<typeof pickupOffer>[0] = {
    epoch: 1,
    closed: 'open',
    presence: { listener: 'absent', heartbeat: null, browsers: 1 },
    openItems: [{ id: 'i1', batchId: 'b1', revision: 1, version: 1, kind: 'message', status: 'received' }],
    recontact: {
      mode: 'orca',
      state: 'idle',
      delivery: 'queue',
      binding: 'binding',
      targetLabel: 'Original',
      eligibleBatchId: 'b1',
    },
  };
  const offer = pickupOffer(state);
  assert.equal(offer?.source, 'Orca Chat');
  const changed = (patch: Partial<typeof state.recontact>) =>
    pickupOffer({ ...state, recontact: { ...state.recontact, ...patch } });
  assert.equal(changed({ mode: 'paseo' })?.source, 'Paseo chat');
  assert.match(changed({ mode: 'terminal', delivery: 'mailbox' })!.method, /mailbox/);
  assert.match(changed({ mode: 'terminal', delivery: 'nextTurn' })!.method, /next turn/);
  assert.equal(sameOffer(offer, changed({ targetLabel: 'Changed' })), false);
  assert.equal(sameOffer(offer, changed({ binding: 'new' })), false);
  assert.equal(sameOffer(offer, pickupOffer({ ...state, epoch: 2 })), false);
  for (const status of ['unknown', 'unavailable', 'pending', 'requested'] as const)
    assert.equal(changed({ state: status }), null);
  assert.equal(changed({ mode: 'copy' }), null);
  assert.equal(changed({ mode: 'terminal' }), null);
  assert.equal(changed({ eligibleBatchId: 'foreign' }), null);
  assert.equal(changed({ retryAfter: new Date().toISOString() }), null);
  assert.equal(pickupOffer({ ...state, closed: 'owner' }), null);
  assert.equal(pickupOffer({ ...state, presence: { ...state.presence, listener: 'busy' } }), null);
});

test('repeated bytes keep their first name and invalid decoded dimensions fail closed', async () => {
  assert.deepEqual(uniqueFiles([ref('a'), { ...ref('a'), name: 'copy' }]), [ref('a')]);
  await assert.rejects(
    prepare(new File([png], 'bad'), async () => ({ width: 0, height: 3 })),
    /read/,
  );
});

test('a late receipt cannot erase a new queued item with the same edit counter', () => {
  const fresh = queue(edit(newDraft('n:1', 1), { files: [ref('a')] }), undefined, 0, 'new').draft!;
  const successor = settle(fresh, { key: fresh.key, version: fresh.version, itemId: 'sent' });
  assert.equal(successor?.queued?.item.id, 'new');
  assert.equal(successor?.queued?.item.follows, 'sent');
  assert.equal(successor?.files?.[0]?.digest, ref('a').digest);
});

test('message follow-ups must be sent separately, including image-only messages', () => {
  const reply = (id: string) =>
    queue(edit(newDraft(id, 1, { follows: 'original' }), { note: 'reply' }), undefined, 0, id).draft!;
  const input = { target, drafts: [reply('x')], message: '', versions: {}, batchId: 'b1', messageId: 'm1' };
  assert.equal(freeze({ ...input, messageFiles: [ref('a')] }), null);
  assert.equal(freeze({ ...input, drafts: [reply('x'), reply('y')] }), null);
  const successor = freeze({ ...input, drafts: [], message: 'new typing', messageFollows: 'sent' })!;
  assert.equal(validateBatch(successor.batch).items[0]!.follows, 'sent');
  assert.equal(
    validateBatch(freeze({ ...input, drafts: [reply('x'), { ...reply('y'), pick: false }] })!.batch).items[0]!
      .follows,
    'original',
  );
});

test('pick data rejects cycles, extra array properties, holes and oversized UTF-8 before use', () => {
  const pick = { type: 'pick', generation: 2, locator: 'button', viewport: [640, 480], bounds: [0, 0, 1, 1] };
  const cycle: unknown[] = [];
  cycle.push(cycle, cycle);
  assert.equal(parsePick({ ...pick, viewport: cycle }, 2), null);
  assert.equal(parsePick({ ...pick, quote: cycle }, 2), null);
  assert.equal(parsePick({ ...pick, viewport: Object.assign([1, 2], { extra: cycle }) }, 2), null);
  assert.equal(parsePick({ ...pick, viewport: Array(2) }, 2), null);
  assert.equal(parsePick({ ...pick, bounds: [0, 0, 0, 1] }, 2), null);
  assert.equal(parsePick({ ...pick, quote: '界'.repeat(5500) }, 2), null);
  assert.ok(parsePick({ ...pick, quote: '界'.repeat(5000) }, 2));
});

test('an image is typed by its bytes and named by their digest', async () => {
  const made = await prepare(new File([png], 'shot.jpg', { type: 'image/jpeg' }), small);
  assert.equal(made.ref.mediaType, 'image/png');
  assert.equal(made.ref.digest, await digestOf(png.buffer));
  await assert.rejects(
    prepare(new File(['<svg/>'], 'a.png', { type: 'image/png' }), small),
    /PNG, JPEG or WebP/,
  );
  await assert.rejects(
    prepare(new File([png], 'a.png'), async () => ({ width: 8000, height: 6000 })),
    /40 megapixels/,
  );
});

test('an oversized file is refused before its bytes are read', async () => {
  const file = {
    name: 'big.png',
    size: 10 * MiB + 1,
    arrayBuffer: () => assert.fail('read'),
  } as unknown as File;
  await assert.rejects(prepare(file, small), /10 MiB/);
});

test('one item takes four images and 25 MiB', () => {
  assert.equal(limitProblem([ref('a', 10 * MiB), ref('b', 10 * MiB), ref('c', 5 * MiB)]), '');
  assert.match(limitProblem([ref('a', 10 * MiB), ref('b', 10 * MiB), ref('c', 5 * MiB + 1)]), /25 MiB/);
  assert.match(limitProblem(['a', 'b', 'c', 'd', 'e'].map((c) => ref(c))), /up to 4/);
});

test('image-only notes and messages freeze into a valid batch that can end the review', () => {
  const draft = edit(newDraft('n:1', 1, { anchor: { block: 'b1', kind: 'block' } }), { files: [ref('a')] });
  assert.equal(isEmpty(draft), false);
  const queued = queue(draft, undefined, 0, 'i1').draft!;
  const frozen = freeze({
    target,
    drafts: [queued],
    message: ' ',
    messageFiles: [ref('b')],
    versions: {},
    batchId: 'b1',
    messageId: 'm1',
    end: true,
  })!;
  assert.equal(validateBatch(frozen.batch).end, true);
  assert.deepEqual(
    frozen.batch.items.map((i) => i.files),
    [[ref('a').digest], [ref('b').digest]],
  );
  assert.equal('note' in frozen.batch.items[1]!, false);
  assert.deepEqual(
    frozen.files.map((f) => f.digest),
    [ref('a').digest, ref('b').digest],
  );
});

test('changing images after queueing holds the note back, and revert restores them', () => {
  const queued = queue(edit(newDraft('n:1', 1), { note: 'see this' }), undefined, 0, 'i1').draft!;
  const changed = edit(queued, { files: [ref('a')] });
  assert.equal(
    freeze({ target, drafts: [changed], message: '', versions: {}, batchId: 'b1', messageId: 'm1' }),
    null,
  );
  assert.deepEqual(revert(changed).files, []);
});

test('images are staged before the batch, and a retry reuses the same ones', async () => {
  const log: string[] = [];
  let lose = true;
  const transport: Transport = {
    lookup: async () => null,
    upload: async (file) => void log.push(`put ${file.digest[0]}`),
    submit: async (body) => {
      log.push(body);
      if (lose) throw new TypeError('connection lost');
      return receipt;
    },
  };
  const batch = { batchId: 'b1', body: 'frozen', attempts: 0, files: [ref('a'), ref('b')] };
  assert.equal((await deliver(batch, transport, true)).kind, 'unsure');
  lose = false;
  assert.equal((await deliver({ ...batch, attempts: 1 }, transport, true)).kind, 'stored');
  assert.deepEqual(log, ['put a', 'put b', 'frozen', 'put a', 'put b', 'frozen']);
});

test('a failed upload never submits; only a refusal releases the drafts', async () => {
  const attempt = (status: number) =>
    deliver(
      { batchId: 'b1', body: '{}', attempts: 0, files: [ref('a')] },
      {
        lookup: async () => null,
        upload: async () => {
          throw fail(status);
        },
        submit: async () => assert.fail('submitted'),
      },
      true,
    );
  assert.equal((await attempt(413)).kind, 'rejected');
  assert.equal((await attempt(415)).kind, 'rejected');
  assert.equal((await attempt(503)).kind, 'unsure');
  assert.equal((await attempt(403)).kind, 'pair');
});

test('a batch larger than the upload rate window makes progress on retry', async () => {
  const files = Array.from({ length: 31 }, (_, i) => ({
    ...ref('a'),
    digest: i.toString(16).padStart(64, '0'),
  }));
  let budget = 30;
  const staged = new Set<string>();
  const transport: Transport = {
    lookup: async () => null,
    upload: async ({ digest }) => {
      if (--budget < 0) throw fail(429);
      staged.add(digest);
    },
    submit: async () => {
      assert.equal(staged.size, 31);
      return receipt;
    },
  };
  const progress = new Map<string, number>();
  const batch = { batchId: 'b1', body: 'frozen', files, attempts: 0 };
  assert.equal((await deliver(batch, transport, true, progress)).kind, 'unsure');
  budget = 30;
  assert.equal((await deliver({ ...batch, attempts: 1 }, transport, true, progress)).kind, 'stored');
});
