import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { Packet, Report } from '../packages/contracts/src/index.ts';
import { Diagnostics } from '../packages/host/src/diagnostics.ts';
import { Store } from '../packages/host/src/store.ts';
import { hash } from '../packages/host/src/store/database.ts';

const origin = 'http://127.0.0.1:4000';
const packet = (summary: string): Packet => ({
  schemaVersion: 1,
  key: 'diag',
  project: 'Proofsheet',
  title: 'Layout',
  summary,
  outcome: 'Checked',
  changes: [],
  documents: [{ id: 'd', title: 'Doc', blocks: [{ id: 'b', kind: 'prose', markdown: 'Text' }], sources: [] }],
  questions: [],
  assets: [],
  sources: [],
});
const finding = (target = 'block:b/p:1', severity: 'warning' | 'error' = 'warning') => ({
  rule: 'clipped-text',
  target,
  severity,
  reason: 'Some of this text is cut off.',
});

function setup(filename = ':memory:') {
  const store = new Store(filename);
  const diagnostics = new Diagnostics(store.database);
  let revision = 0,
    operation = 0;
  const publish = () => {
    const next = packet('Revision ' + (revision + 1));
    const result = store.open({
      workspace: '/w',
      path: 'review.json',
      packet: next,
      blobs: {},
      digest: hash({ packet: next, blobs: {} }),
      ...(revision ? { base: revision } : {}),
    });
    revision = result.revision;
    return result;
  };
  const { review } = publish();
  const session = store.exchange(review, origin, store.issue(review, origin));
  const grant = store.authorize(review, origin, session.bearer, session.requestToken);
  const make = (findings: Report['findings'], extra: Partial<Report> = {}): Report => ({
    operationId: 'op-' + ++operation,
    epoch: 1,
    revision,
    viewport: 'mobile',
    complete: true,
    findings,
    ...extra,
  });
  return {
    store,
    diagnostics,
    review,
    grant,
    publish,
    make,
    report: (findings: Report['findings'], extra: Partial<Report> = {}) =>
      diagnostics.report(review, make(findings, extra), grant),
    view: () => diagnostics.view(review),
    status: () => diagnostics.view(review).map((issue) => issue.status),
    queue: (ids: string[]) => store.database.write(review, (h) => diagnostics.verify(h, ids)),
    dismiss: (id: string) => store.database.write(review, (h) => diagnostics.dismiss(h, id)),
  };
}

test('records one issue per viewport class without advancing the review version', (t) => {
  const s = setup();
  t.after(() => s.store.close());
  const version = s.store.status(s.review).version;
  const first = s.make([finding(), finding()]);
  const changed = s.diagnostics.report(s.review, first, s.grant);
  assert.equal(changed.version, version);
  assert.deepEqual(s.diagnostics.report(s.review, first, s.grant), changed);
  assert.equal(s.report([finding()]).sequence, changed.sequence, 'an unchanged sighting adds no event');
  s.report([finding()], { viewport: 'compact' });
  s.report([finding()], { viewport: 'desktop' });
  assert.equal(s.view().length, 3);
  assert.equal(new Set(s.view().map((issue) => issue.id)).size, 3);
  assert.match(s.view()[0]!.id, /^[a-f0-9]{64}$/);
  assert.equal(s.store.status(s.review).version, version);
  const entries = s.store.transcript(s.review).entries.filter((entry) => entry.kind === 'issue');
  assert.equal(entries.length, 3);
});

test('queued defects recur and only a complete newer pass at the same class resolves them', (t) => {
  const s = setup();
  t.after(() => s.store.close());
  s.report([finding()]);
  s.queue([s.view()[0]!.id]);
  s.report([finding()]);
  assert.deepEqual(s.status(), ['queued']);
  s.report([]);
  assert.deepEqual(s.status(), ['queued'], 'absence on the same revision proves nothing');
  s.publish();
  s.report([], { complete: false });
  s.report([], { viewport: 'desktop' });
  assert.deepEqual(s.status(), ['queued']);
  assert.equal(s.view()[0]!.lastRevision, 1);
  s.report([finding()]);
  assert.deepEqual(s.status(), ['recurring']);
  assert.equal(s.view()[0]!.lastRevision, 2);
  s.queue([s.view()[0]!.id]);
  s.publish();
  s.report([]);
  assert.deepEqual(s.status(), ['resolved']);
  s.publish();
  s.report([finding()]);
  assert.deepEqual(s.status(), ['open']);
});

test('dismissal lasts one revision and never proves a repair', (t) => {
  const s = setup();
  t.after(() => s.store.close());
  s.report([finding()]);
  const { id } = s.view()[0]!;
  const version = s.store.status(s.review).version;
  s.dismiss(id);
  s.dismiss(id);
  s.report([finding()]);
  assert.deepEqual(s.status(), ['dismissed']);
  assert.equal(s.store.status(s.review).version, version);
  assert.throws(() => s.queue([id]), { status: 409 });
  s.publish();
  assert.deepEqual(s.status(), ['dismissed']);
  s.report([finding()]);
  assert.deepEqual(s.status(), ['open']);
  s.dismiss(id);
  s.publish();
  s.report([]);
  assert.deepEqual(s.status(), ['resolved']);
  assert.throws(() => s.dismiss(id), { status: 409 });
  assert.throws(() => s.dismiss('0'.repeat(64)), { status: 404 });
});

test('refuses stale or unauthorized reports and invalid queue requests atomically', (t) => {
  const s = setup();
  t.after(() => s.store.close());
  assert.throws(() => s.diagnostics.report(s.review, s.make([finding()]), 'no-such-grant'), { status: 401 });
  assert.throws(() => s.report([finding()], { epoch: 2 }), { status: 410 });
  assert.throws(() => s.report([finding()], { revision: 2 }), { status: 409 });
  assert.throws(() => s.report([{ ...finding(), rule: 'not a rule' }]), { status: 422 });
  assert.deepEqual(s.view(), []);
  s.report([finding()]);
  const { id } = s.view()[0]!;
  assert.throws(() => s.queue([]), { status: 422 });
  assert.throws(() => s.queue([id, id]), { status: 422 });
  assert.throws(() => s.queue([id, '0'.repeat(64)]), { status: 422 });
  assert.deepEqual(s.status(), ['open'], 'a rejected request queues nothing');
  s.queue([id]);
  assert.throws(() => s.queue([id]), { status: 409 });
  s.publish();
  assert.throws(() => s.report([finding()], { revision: 1 }), { status: 409 });
});

test('limits a queue request to 50 and tracking to 200, reusing resolved records', (t) => {
  const s = setup();
  t.after(() => s.store.close());
  const many = Array.from({ length: 200 }, (_, i) => finding('block:b/p:' + (i + 1)));
  s.report(many);
  const ids = s.view().map((issue) => issue.id);
  assert.equal(ids.length, 200);
  assert.throws(() => s.queue(ids.slice(0, 51)), { status: 422 });
  s.queue(ids.slice(0, 50));
  assert.equal(s.status().filter((status) => status === 'queued').length, 50);
  s.report([finding('block:b/p:extra')], { viewport: 'desktop' });
  assert.equal(s.view().length, 200);
  assert.ok(!s.view().some((issue) => issue.viewport === 'desktop'));
  s.publish();
  s.report([...many.slice(1), finding('block:b/p:new', 'error')]);
  const after = s.view();
  assert.equal(after.length, 200);
  assert.ok(after.some((issue) => issue.target === 'block:b/p:new'));
  assert.ok(!after.some((issue) => issue.target === 'block:b/p:1'));
});

test('keeps records across a restart', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'proofsheet-diagnostics-'));
  const file = join(root, 'db.sqlite');
  const s = setup(file);
  s.report([finding()]);
  const before = s.view();
  s.store.close();
  const store = new Store(file);
  t.after(() => {
    store.close();
    rmSync(root, { recursive: true, force: true });
  });
  assert.deepEqual(new Diagnostics(store.database).view(s.review), before);
});

test('a scoped issue report is feedback without an extra note or file', (t) => {
  const s = setup();
  t.after(() => s.store.close());
  s.report([finding()]);
  const { review } = s;
  const { epoch, revision, digest } = s.store.state(review);
  const id = s.view()[0]!.id;
  const receipt = s.store.submit(review, {
    schemaVersion: 1,
    review,
    epoch,
    revision,
    digest,
    batchId: 'report',
    end: false,
    items: [{ id: 'issue', kind: 'issues', issues: [id] }],
  });
  assert.deepEqual(receipt.items, ['issue']);
  assert.deepEqual(s.status(), ['queued']);
});
