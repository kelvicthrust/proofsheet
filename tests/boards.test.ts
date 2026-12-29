import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { canonical, type Packet, type SaveBoard, type Scene } from '../packages/contracts/src/index.ts';
import { Store } from '../packages/host/src/store.ts';
import { Boards } from '../packages/host/src/boards.ts';
import { sanitizeScene } from '../packages/host/src/boards/scene.ts';
import { catalog, searchLibraries } from '../packages/host/src/boards/libraries.ts';
import { createBoard, sourceDigest, summarize, type SceneData } from '../packages/shell/src/board/model.ts';
import { fitTextBoxes } from '../packages/shell/src/board/convert.ts';

const hash = (value: unknown) => createHash('sha256').update(canonical(value)).digest('hex');
const origin = 'http://127.0.0.1:4173';
const image = 'a'.repeat(64);

const shape = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  type: 'rectangle',
  x: 0,
  y: 0,
  width: 10,
  height: 10,
  version: 1,
  versionNonce: 1,
  ...extra,
});
const drawing = (...elements: ReturnType<typeof shape>[]): SceneData => ({
  type: 'excalidraw',
  version: 2,
  elements,
  appState: { viewBackgroundColor: '#ffffff' },
  files: {},
});

const packet = (source: string): Packet => ({
  schemaVersion: 1,
  key: 'boards',
  project: 'Proofsheet',
  title: 'Boards',
  summary: 'A diagram.',
  outcome: 'Review it.',
  changes: [],
  documents: [
    { id: 'doc', title: 'Doc', sources: [], blocks: [{ id: 'flow', kind: 'diagram', source, alt: 'Flow' }] },
  ],
  questions: [],
  assets: [],
  sources: [],
});

function setup() {
  const store = new Store(':memory:');
  const publish = (source: string, base?: number) =>
    store.open({
      workspace: '/w',
      path: 'p.json',
      packet: packet(source),
      blobs: {},
      digest: hash({ packet: packet(source), blobs: {} }),
      ...(base === undefined ? {} : { base }),
    });
  const { review } = publish('flowchart LR\n A-->B');
  const session = store.exchange(review, origin, store.issue(review, origin));
  const grant = store.authorize(review, origin, session.bearer);
  const boards = new Boards(store.database);
  let operation = 0;
  const request = async (
    source: string,
    version: number,
    scene: SceneData,
    revision = 1,
  ): Promise<SaveBoard> => ({
    operationId: 'op-' + ++operation,
    epoch: 1,
    revision,
    base: { source: await sourceDigest(source), version, scene: scene as unknown as Record<string, unknown> },
  });
  const verify = (digest: string) =>
    store.database.write(review, (h) => boards.verify(h, 'flow', digest, image));
  return { store, boards, review, grant, publish, request, verify };
}

test('scenes are versioned, replayable, conflict checked and pinned for feedback', async () => {
  const { store, boards, review, grant, request, verify } = setup();
  const source = 'flowchart LR\n A-->B';
  assert.throws(() => boards.get(review, 'flow'), { status: 404 });

  const first = await request(
    source,
    0,
    drawing(shape('a', { link: 'javascript:alert(1)', customData: { run: 'x' } })),
  );
  const one = boards.save(review, 'flow', first, grant);
  assert.equal(one.version, 1);
  assert.equal(one.edited, false);
  assert.equal(one.source, await sourceDigest(source));
  assert.equal(one.sceneDigest, hash(one.scene));
  const stored = (one.scene.elements as Record<string, unknown>[])[0]!;
  assert.equal(stored.link, null);
  assert.equal('customData' in stored, false);
  assert.deepEqual(boards.save(review, 'flow', first, grant), one);

  const two = boards.save(
    review,
    'flow',
    await request(source, 1, drawing(shape('a', { x: 40, version: 2 }))),
    grant,
  );
  assert.equal(two.edited, true);
  assert.deepEqual(boards.get(review, 'flow'), two);

  const stale = await request(source, 1, drawing(shape('b')));
  assert.throws(() => boards.save(review, 'flow', stale, grant), { status: 409, code: 'version' });
  assert.equal(boards.get(review, 'flow').sceneDigest, two.sceneDigest);

  verify(one.sceneDigest);
  assert.throws(() => verify('f'.repeat(64)), { status: 422 });
  assert.throws(
    () => store.database.write(review, (h) => boards.verify(h, 'other', one.sceneDigest, image)),
    { status: 404 },
  );
  store.close();
});

test('a changed source keeps edited scenes until the reviewer chooses', async () => {
  const { store, boards, review, grant, publish, request, verify } = setup();
  const source = 'flowchart LR\n A-->B',
    next = 'flowchart LR\n A-->C';
  boards.save(review, 'flow', await request(source, 0, drawing(shape('a'))), grant);
  const edit = boards.save(
    review,
    'flow',
    await request(source, 1, drawing(shape('a', { x: 5, version: 2 }))),
    grant,
  );
  publish(next, 1);

  const carried = boards.get(review, 'flow');
  assert.equal(carried.source, await sourceDigest(source));
  assert.equal(carried.edited, true);
  assert.throws(() => verify(edit.sceneDigest), { status: 422 });
  const old = await request(source, 2, drawing(shape('a')), 2);
  assert.throws(() => boards.save(review, 'flow', old, grant), { status: 409, code: 'source' });

  const kept = boards.save(
    review,
    'flow',
    await request(next, 2, carried.scene as unknown as SceneData, 2),
    grant,
  );
  assert.equal(kept.version, 3);
  assert.equal(kept.edited, true);
  verify(kept.sceneDigest);
  assert.equal(boards.get(review, 'flow', 1).version, 2);
  store.close();
});

test('sanitizing rejects executable, external and malformed content', () => {
  assert.throws(() => sanitizeScene(drawing(shape('a', { type: 'embeddable' }))), { status: 422 });
  assert.throws(() => sanitizeScene(drawing(shape('a', { type: 'iframe' }))), { status: 422 });
  assert.throws(() => sanitizeScene(drawing(shape('a'), shape('a'))), { status: 422 });
  assert.throws(() => sanitizeScene(drawing(shape('a', { x: Infinity }))), { status: 422 });
  assert.throws(() => sanitizeScene(drawing(shape('a', { strokeColor: 'url(https://example.com/x)' }))), {
    status: 422,
  });
  const picture = shape('p', { type: 'image', fileId: 'f' });
  for (const dataURL of [
    'https://example.com/x.png',
    'data:image/svg+xml;base64,PHN2Zz4=',
    'data:image/png;base64,PHN2Zz4=',
  ])
    assert.throws(
      () => sanitizeScene({ ...drawing(picture), files: { f: { mimeType: 'image/png', dataURL } } }),
      { status: 422 },
    );
  const png = 'data:image/png;base64,iVBORw0KGgo=';
  const clean = sanitizeScene({
    ...drawing(picture),
    files: { f: { mimeType: 'image/png', dataURL: png }, unused: {} },
  });
  assert.deepEqual(Object.keys(clean.files), ['f']);
  assert.deepEqual(sanitizeScene(clean), clean);
});

function fakeHost(initial: Scene | null = null) {
  const writes: SaveBoard[] = [];
  const host = {
    saved: initial,
    writes,
    fail: undefined as { status?: number } | undefined,
    load: async () => host.saved,
    save: async (input: SaveBoard) => {
      writes.push(structuredClone(input));
      if (host.fail) {
        const error = Object.assign(new Error('refused'), host.fail);
        host.fail = undefined;
        throw error;
      }
      if (input.base.version !== (host.saved?.version ?? 0))
        throw Object.assign(new Error('conflict'), { status: 409 });
      host.saved = {
        source: input.base.source,
        version: input.base.version + 1,
        scene: input.base.scene,
        sceneDigest: hash(input.base.scene),
        edited: input.base.version > 0,
      };
      return host.saved;
    },
  };
  return host;
}
const session = (host: ReturnType<typeof fakeHost>, source = 'graph') =>
  createBoard({
    source,
    epoch: 1,
    revision: 1,
    readOnly: () => false,
    load: host.load,
    save: host.save,
    convert: async () => drawing(shape('generated')),
    delay: 60_000,
  });

test('viewing writes nothing; editing saves a baseline and then only real changes', async () => {
  const host = fakeHost();
  const board = session(host);
  await board.start();
  assert.equal(board.get().phase, 'ready');
  board.change(drawing());
  board.change(drawing(shape('generated')));
  assert.equal(host.writes.length, 0);

  await board.unlock();
  assert.equal(host.saved!.version, 1);
  board.change(drawing(shape('generated')));
  assert.equal(board.dirty(), false);
  board.change(drawing(shape('generated', { version: 2, x: 9 })));
  assert.equal(board.get().save, 'dirty');
  assert.equal((await board.reviewed()).version, 2);
  assert.equal(board.get().save, 'clean');
});

test('an unknown save result replays the same operation and keeps later edits', async () => {
  const host = fakeHost();
  const board = session(host);
  await board.start();
  await board.unlock();
  host.fail = { status: 503 };
  board.change(drawing(shape('generated', { version: 2 })));
  await assert.rejects(board.flush());
  assert.equal(board.get().save, 'failed');
  board.change(drawing(shape('generated', { version: 3 })));
  await board.flush();
  const [, lost, replay, later] = host.writes;
  assert.deepEqual(replay, lost);
  assert.notEqual(later!.operationId, lost!.operationId);
  assert.equal(host.saved!.version, 3);
});

test('a concurrent save becomes an explicit choice', async () => {
  const host = fakeHost();
  const board = session(host);
  await board.start();
  await board.unlock();
  host.saved = {
    ...host.saved!,
    version: 5,
    scene: drawing(shape('theirs')) as unknown as Record<string, unknown>,
  };
  board.change(drawing(shape('mine')));
  await assert.rejects(board.flush());
  assert.equal(board.get().save, 'conflict');
  await assert.rejects(board.reviewed());
  await board.keepMine();
  assert.equal(host.saved!.version, 6);
  assert.equal((host.saved!.scene as unknown as SceneData).elements[0]!.id, 'mine');
});

test('changed input regenerates untouched boards and asks about edited ones', async () => {
  const old = {
    source: await sourceDigest('old'),
    version: 2,
    scene: drawing(shape('old')) as unknown as Record<string, unknown>,
    sceneDigest: image,
  };
  const untouched = session(fakeHost({ ...old, edited: false }));
  await untouched.start();
  assert.equal(untouched.get().phase, 'ready');
  assert.equal(untouched.get().scene!.elements[0]!.id, 'generated');

  const host = fakeHost({ ...old, edited: true });
  const edited = session(host);
  await edited.start();
  assert.equal(edited.get().phase, 'choose');
  assert.equal(host.writes.length, 0);
  await edited.keep();
  assert.equal(host.saved!.version, 3);
  assert.equal((host.saved!.scene as unknown as SceneData).elements[0]!.id, 'old');
});

test('the feedback summary is bounded', () => {
  const many = Array.from({ length: 80 }, (_, i) => shape('n' + i, { text: 'x'.repeat(400) }));
  const lines = summarize('Flow', 3, drawing(), drawing(...many)).split('\n');
  assert.equal(lines.length, 50);
  assert.ok(lines.every((line) => [...line].length <= 300));
  assert.match(lines.at(-1)!, /32 more changes/);
});

test('local libraries report skips and match every search term', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'proofsheet-libraries-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const items = Array.from({ length: 51 }, (_, i) => ({
    name: `Server box ${i}`,
    elements: [shape('s' + i)],
  }));
  writeFileSync(
    join(directory, 'infra.excalidrawlib'),
    JSON.stringify({ type: 'excalidrawlib', version: 2, libraryItems: items }),
  );
  writeFileSync(join(directory, 'broken.excalidrawlib'), '{');
  const found = catalog(directory);
  assert.deepEqual(found.libraries, [{ id: 'infra', count: 51 }]);
  assert.deepEqual(
    found.skipped.map((s) => s.file),
    ['broken.excalidrawlib'],
  );
  const page = searchLibraries(found.items, { search: 'BOX server', library: 'infra' });
  assert.equal(page.refs.length, 50);
  assert.equal(page.more, 1);
  assert.deepEqual(catalog(join(directory, 'missing')).items, []);
});

test('fitting a labeled connector preserves its endpoints and route', () => {
  const arrow = {
    id: 'edge',
    type: 'arrow',
    x: 130,
    y: 60,
    width: 0,
    height: 90,
    points: [
      [0, 0],
      [0, 90],
    ],
  };
  const label = { id: 'label', type: 'text', containerId: arrow.id, text: 'Approved' };
  const original = structuredClone(arrow);
  assert.deepEqual(fitTextBoxes([arrow, label])[0], original);
});

test('fitTextBoxes expands cramped Mermaid node boxes and subgraph titles for Excalidraw font metrics', () => {
  const fitted = fitTextBoxes([
    shape('box1', { x: 100, y: 100, width: 120, height: 40 }),
    {
      id: 'txt1',
      type: 'text',
      containerId: 'box1',
      text: 'packages/agent-connections (Slice A)',
      fontSize: 16,
      x: 110,
      y: 110,
      width: 100,
      height: 20,
    },
    shape('sub1', { x: 50, y: 20, width: 140, height: 220 }),
    {
      id: 'subTitle',
      type: 'text',
      text: 'apps/workbench/src (Current)',
      fontSize: 16,
      x: 60,
      y: 28,
      width: 120,
      height: 20,
    },
  ]);
  const box = fitted.find((e) => e.id === 'box1')!;
  const txt = fitted.find((e) => e.id === 'txt1')!;
  const sub = fitted.find((e) => e.id === 'sub1')!;
  assert.ok(Number(box.width) >= Number(txt.width) + 32);
  assert.ok(Number(box.width) > 350);
  assert.ok(Number(sub.width) > 300);
});
