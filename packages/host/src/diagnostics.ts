// F5 layout diagnostics: the host-side record of what the review shell detected.
// Issue changes never advance the review (approval) version.
import { validateReport, type Changed, type Report, type State } from '../../contracts/src/index.ts';
import { type Database, type Head, fail, hash } from './store/database.ts';
import { requireSession } from './store/access.ts';

type Issue = State['issues'][number];
type Status = Issue['status'];
type Finding = Report['findings'][number];
type Row = {
  id: string;
  rule: string;
  target: string;
  viewport: Issue['viewport'];
  severity: Issue['severity'];
  reason: string;
  state: Status;
  version: number;
  lastRev: number;
  queuedRev: number | null;
  dismissedRev: number | null;
  history: string;
};

const TRACKED = 200;
const PER_REQUEST = 50;
const HISTORY = 20;

const table = `CREATE TABLE IF NOT EXISTS issues (
  review TEXT NOT NULL REFERENCES reviews, id TEXT NOT NULL, rule TEXT NOT NULL, target TEXT NOT NULL,
  viewport TEXT NOT NULL CHECK(viewport IN ('mobile','compact','desktop')),
  severity TEXT NOT NULL CHECK(severity IN ('warning','error')), reason TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('open','dismissed','queued','recurring','resolved')),
  version INTEGER NOT NULL, firstRev INTEGER NOT NULL, lastRev INTEGER NOT NULL,
  queuedRev INTEGER, dismissedRev INTEGER, lastRun INTEGER NOT NULL, history TEXT NOT NULL,
  PRIMARY KEY(review,id)
) STRICT`;

// The state of a known issue that was detected again at `revision`.
function detected(row: Row, revision: number): Status {
  const survived = row.queuedRev !== null && revision > row.queuedRev;
  switch (row.state) {
    case 'dismissed':
      return row.dismissedRev === revision ? 'dismissed' : survived ? 'recurring' : 'open';
    case 'queued':
      return survived ? 'recurring' : 'queued';
    case 'recurring':
      return 'recurring';
    default:
      return 'open';
  }
}

export class Diagnostics {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
    db.transaction(true, () => db.run(table));
  }

  report(review: string, input: Report, grantId: string): Changed {
    const report = validateReport(input);
    const db = this.#db;
    return db.write(review, (h) => {
      requireSession(db, h, grantId);
      return db.operation(h, 'owner', report.operationId, 'diagnostics', report, () => {
        if (report.epoch !== h.epoch || h.closed !== 'open')
          fail(410, 'closed', 'Review epoch has ended. Refresh before reporting.');
        if (report.revision !== h.head)
          fail(409, 'revision', 'Refresh the current revision before reporting.', { revision: h.head });
        for (const id of this.#apply(h, report)) {
          // A record resolved in this run may already have made room for a new one.
          const row = this.#row(h.review, id);
          if (row) db.event(h, id, { kind: 'issue', body: { id, version: row.version } });
        }
        return { sequence: h.cursor, version: h.version };
      });
    });
  }

  // A single query, so it is safe both inside the State read transaction and on its own.
  view(review: string): State['issues'] {
    return this.#db
      .all<Row>(
        `SELECT id,rule,target,viewport,severity,reason,state,lastRev FROM issues
      WHERE review=? ORDER BY severity,firstRev,rule,target,viewport`,
        review,
      )
      .map(({ id, rule, target, viewport, severity, reason, state, lastRev }) => ({
        id,
        rule,
        target,
        viewport,
        severity,
        reason,
        status: state,
        lastRevision: lastRev,
      }));
  }

  // dismiss and verify run inside the caller's decision or submission transaction.
  // They record no event: the caller's own event moves the cursor.
  dismiss(h: Head, id: string): void {
    const row = this.#row(h.review, id) ?? fail(404, 'issue', 'Issue not found.');
    if (row.state === 'resolved') fail(409, 'issue', 'This issue is already resolved.');
    if (row.state === 'dismissed' && row.dismissedRev === h.head) return;
    row.dismissedRev = h.head;
    this.#transition(row, 'dismissed', h.head);
    this.#save(h.review, row);
  }

  verify(h: Head, issues: string[]): void {
    if (!issues.length || issues.length > PER_REQUEST || new Set(issues).size !== issues.length)
      fail(422, 'issues', `Queue between 1 and ${PER_REQUEST} distinct issues.`);
    for (const id of issues) {
      const row = this.#row(h.review, id) ?? fail(422, 'issue', 'Reference an issue in this review.');
      if (row.lastRev !== h.head || (row.state !== 'open' && row.state !== 'recurring'))
        fail(409, 'issue', 'Queue only unresolved, not already queued issues detected on this revision.');
      row.queuedRev = h.head;
      this.#transition(row, 'queued', h.head);
      this.#save(h.review, row);
    }
  }

  #apply(h: Head, report: Report): string[] {
    const db = this.#db;
    const found = new Map<string, Finding>();
    for (const finding of report.findings) {
      const id = hash({ rule: finding.rule, target: finding.target, viewport: report.viewport });
      if (found.get(id)?.severity !== 'error') found.set(id, finding);
    }
    const rows = new Map(
      db.all<Row>('SELECT * FROM issues WHERE review=?', h.review).map((row) => [row.id, row]),
    );
    const changed: string[] = [];

    // Only a complete newer pass at the same viewport class proves a repair.
    if (report.complete)
      for (const row of rows.values()) {
        if (
          found.has(row.id) ||
          row.viewport !== report.viewport ||
          row.state === 'resolved' ||
          report.revision <= row.lastRev
        )
          continue;
        row.queuedRev = null;
        row.dismissedRev = null;
        this.#transition(row, 'resolved', report.revision);
        this.#save(h.review, row);
        changed.push(row.id);
      }

    const fresh: [string, Finding][] = [];
    for (const [id, finding] of found) {
      const row = rows.get(id);
      if (!row) {
        fresh.push([id, finding]);
        continue;
      }
      const next = detected(row, report.revision);
      if (
        next === row.state &&
        row.lastRev === report.revision &&
        row.severity === finding.severity &&
        row.reason === finding.reason
      ) {
        db.run('UPDATE issues SET lastRun=? WHERE review=? AND id=?', db.at, h.review, id);
        continue;
      }
      this.#transition(row, next, report.revision);
      Object.assign(row, { severity: finding.severity, reason: finding.reason, lastRev: report.revision });
      this.#save(h.review, row);
      changed.push(id);
    }

    // Resolved records make room first. Anything still over the limit is not tracked.
    let excess = rows.size + fresh.length - TRACKED;
    if (excess > 0)
      for (const row of db.all<{ id: string }>(
        `SELECT id FROM issues WHERE review=? AND state='resolved' ORDER BY lastRun LIMIT ?`,
        h.review,
        excess,
      )) {
        db.run('DELETE FROM issues WHERE review=? AND id=?', h.review, row.id);
        rows.delete(row.id);
        excess--;
      }
    fresh.sort(([, a], [, b]) => a.severity.localeCompare(b.severity));
    for (const [id, { rule, target, severity, reason }] of fresh.slice(0, Math.max(0, TRACKED - rows.size))) {
      db.run(
        `INSERT INTO issues VALUES(?,?,?,?,?,?,?,'open',1,?,?,NULL,NULL,?,?)`,
        h.review,
        id,
        rule,
        target,
        report.viewport,
        severity,
        reason,
        report.revision,
        report.revision,
        db.at,
        JSON.stringify([{ revision: report.revision, at: db.at, state: 'open' }]),
      );
      changed.push(id);
    }
    return changed;
  }

  #row(review: string, id: string) {
    return this.#db.one<Row>('SELECT * FROM issues WHERE review=? AND id=?', review, id);
  }

  #transition(row: Row, state: Status, revision: number) {
    if (state === row.state) return;
    const history = JSON.parse(row.history) as unknown[];
    history.push({ revision, at: this.#db.at, state });
    row.history = JSON.stringify(history.slice(-HISTORY));
    row.state = state;
  }

  // Every save is a new issue version.
  #save(review: string, row: Row) {
    this.#db.run(
      `UPDATE issues SET severity=?,reason=?,state=?,version=?,lastRev=?,queuedRev=?,dismissedRev=?,
      lastRun=?,history=? WHERE review=? AND id=?`,
      row.severity,
      row.reason,
      row.state,
      ++row.version,
      row.lastRev,
      row.queuedRev,
      row.dismissedRev,
      this.#db.at,
      row.history,
      review,
      row.id,
    );
  }
}
