// Versioned whiteboard scenes. Versions count per review and block and carry across
// revisions until replaced; every accepted version stays immutable for feedback.
import {
  canonical,
  validateBoard,
  type Block,
  type SaveBoard,
  type Scene,
} from '../../contracts/src/index.ts';
import { type Database, type Head, fail, hash } from './store/database.ts';
import { requireSession } from './store/access.ts';
import { sanitizeScene } from './boards/scene.ts';

const sceneLimit = 20 * 1024 * 1024;
type Row = {
  revision: number;
  version: number;
  source: string;
  sceneDigest: string;
  scene: string;
  edited: number;
};

export class Boards {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
    db.transaction(true, () =>
      db.run(`CREATE TABLE IF NOT EXISTS boards(
      review TEXT NOT NULL REFERENCES reviews, block TEXT NOT NULL, version INTEGER NOT NULL,
      revision INTEGER NOT NULL, source TEXT NOT NULL, sceneDigest TEXT NOT NULL, scene TEXT NOT NULL,
      edited INTEGER NOT NULL, at INTEGER NOT NULL,
      PRIMARY KEY(review,block,version), FOREIGN KEY(review,revision) REFERENCES revisions) STRICT`),
    );
  }

  // Latest scene at or before the revision. A source digest that differs from the
  // revision's diagram tells the client the input changed.
  get(review: string, block: string, revision?: number): Scene {
    return this.#db.read(review, (h) => {
      const at = revision ?? h.head;
      this.#source(review, at, block);
      const row = this.#latest(review, block, at);
      if (!row) fail(404, 'board', 'No saved board for this diagram.');
      return scene(row);
    });
  }

  save(review: string, block: string, input: SaveBoard, grantId: string): Scene {
    const request = validateBoard(input);
    return this.#db.write(review, (h) => {
      requireSession(this.#db, h, grantId);
      // The ledger records only the version so a large scene is not stored twice.
      const { version } = this.#db.operation(
        h,
        'owner',
        request.operationId,
        'board',
        { block, request },
        () => this.#insert(h, block, request),
      );
      return scene(
        this.#db.one<Row>(
          'SELECT * FROM boards WHERE review=? AND block=? AND version=?',
          review,
          block,
          version,
        )!,
      );
    });
  }

  // Call inside the submit transaction. The caller owns the image upload guard.
  verify(h: Head, block: string, sceneDigest: string, image: string): void {
    if (!/^[0-9a-f]{64}$/.test(image)) fail(422, 'board', 'Attach the reviewed board image.');
    const source = this.#source(h.review, h.head, block);
    if (
      !this.#db.one(
        'SELECT 1 FROM boards WHERE review=? AND block=? AND sceneDigest=? AND source=? AND revision<=?',
        h.review,
        block,
        sceneDigest,
        source,
        h.head,
      )
    )
      fail(422, 'board', 'Save this board on the current diagram before sending it.');
  }

  #insert(h: Head, block: string, request: SaveBoard) {
    if (h.closed !== 'open' || request.epoch !== h.epoch)
      fail(410, 'closed', 'Review epoch has ended. Refresh before saving.');
    if (request.revision !== h.head)
      fail(409, 'revision', 'Refresh the current revision before saving.', { revision: h.head });
    const source = this.#source(h.review, h.head, block);
    if (request.base.source !== source) fail(409, 'source', 'The diagram source changed. Reload the board.');
    const current = this.#latest(h.review, block, h.head);
    if (request.base.version !== (current?.version ?? 0))
      fail(409, 'version', 'Another save changed this board. Choose which version to keep.', {
        version: current?.version ?? 0,
        sceneDigest: current?.sceneDigest,
      });
    const data = sanitizeScene(request.base.scene);
    const json = canonical(data);
    if (Buffer.byteLength(json) > sceneLimit) fail(413, 'scene', 'Board scenes are limited to 20 MiB.');
    const digest = hash(data);
    // First save and a save for changed source are generated. Keeping identical
    // bytes keeps their flag. Any other change on the same source is an edit.
    const edited = !current
      ? 0
      : digest === current.sceneDigest
        ? current.edited
        : current.source !== source
          ? 0
          : 1;
    const version = (current?.version ?? 0) + 1;
    this.#db.run(
      'INSERT INTO boards VALUES(?,?,?,?,?,?,?,?,?)',
      h.review,
      block,
      version,
      h.head,
      source,
      digest,
      json,
      edited,
      this.#db.at,
    );
    this.#db.event(h, block, { kind: 'board', body: { block, version, sceneDigest: digest } });
    return { version };
  }

  #latest(review: string, block: string, revision: number) {
    return this.#db.one<Row>(
      'SELECT * FROM boards WHERE review=? AND block=? AND revision<=? ORDER BY version DESC LIMIT 1',
      review,
      block,
      revision,
    );
  }

  #source(review: string, revision: number, block: string): string {
    const found: Block | undefined = this.#db
      .snapshot(review, revision)
      .packet.documents.flatMap((d) => d.blocks)
      .find((b) => b.id === block);
    if (found?.kind !== 'diagram') fail(404, 'block', 'No diagram with this ID on the revision.');
    return hash(found.source);
  }
}

function scene(row: Row): Scene {
  return {
    source: row.source,
    version: row.version,
    scene: JSON.parse(row.scene) as Scene['scene'],
    sceneDigest: row.sceneDigest,
    edited: row.edited === 1,
  };
}
