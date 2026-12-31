// T4 confirmed pickup: one verified source per review epoch and a durable,
// at-most-once contact ledger. Lives in the single writer worker and never
// writes transcript events or review versions.
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { basename, dirname, isAbsolute, relative } from 'node:path';
import {
  validateReconnect,
  type Recontact,
  type ReconnectRequest,
  type ReconnectResult,
} from '../../contracts/src/index.ts';
import { type Database, type Head, fail, hash, iso } from './store/database.ts';
import { active, claim } from './store/access.ts';
import {
  bounded,
  inspectRequest,
  isToken,
  observed,
  routeOf,
  sameIdentity,
  sameSource,
  sendRequest,
  transportOf,
  type Adapters,
  type Kind,
  type RouteKey,
  type Source,
} from './pickup/providers.ts';
export type { Adapters, Transport, InspectRequest, SendRequest, Kind } from './pickup/providers.ts';

// Identity the local CLI's harness reports about itself. Never built from browser input.
export type Caller = {
  orca?: { conversationId: string };
  paseo?: { conversationId: string };
  terminal?: { conversationId: string; capability?: string };
  custom?: { id: string; conversationId: string }[];
  /** Physical cwd of the local CLI invocation (never from browser). */
  workspace?: string;
  /** Physical verified session scratch directory (never from browser). */
  scratchDir?: string;
  /** Physical Antigravity `brain` directory claimed for this Orca chat. bind() checks who owns it. */
  agentDir?: string;
};
// Opaque, single-use and only valid on the instance that verified it.
export type SourceProof = Readonly<{ review: string }>;
export type PickupResult = { ticket: { operationId: string; review: string } | null; lease?: string };

type Proven = {
  epoch: number;
  source: Source;
  capabilityHash: string | null;
  callerWorkspace?: string;
  callerDirs: { scratch?: string; owned?: string };
};
type Binding = Source & {
  binding: string;
  serviceId: string;
  capabilityHash: string | null;
  enabled: number;
};
type State = ReconnectResult['state'];
type Attempt = { operationId: string; requestHash: string; status: State; requestedAt: number };

const WINDOW = 60_000;
const tables = [
  `CREATE TABLE IF NOT EXISTS pickupBindings (
    review TEXT NOT NULL REFERENCES reviews, epoch INTEGER NOT NULL, binding TEXT NOT NULL,
    serviceId TEXT NOT NULL, hostId TEXT NOT NULL, workspaceId TEXT NOT NULL, kind TEXT NOT NULL,
    delivery TEXT NOT NULL, providerInstance TEXT NOT NULL, conversationId TEXT NOT NULL,
    generation TEXT NOT NULL, mailbox TEXT, capabilityHash TEXT, label TEXT NOT NULL,
    enabled INTEGER NOT NULL, boundAt INTEGER NOT NULL, PRIMARY KEY(review,epoch)
  ) STRICT`,
  `CREATE TABLE IF NOT EXISTS pickupAttempts (
    review TEXT NOT NULL, operationId TEXT NOT NULL, epoch INTEGER NOT NULL, binding TEXT NOT NULL,
    batchId TEXT NOT NULL, requestHash TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('pending','requested','unavailable','unknown')),
    dispatched INTEGER NOT NULL DEFAULT 0, instance TEXT NOT NULL, requestedAt INTEGER NOT NULL,
    providerRequestId TEXT, ticketState TEXT CHECK(ticketState IN ('available','consumed','cancelled')),
    PRIMARY KEY(review,operationId), UNIQUE(review,epoch,batchId),
    FOREIGN KEY(review,batchId) REFERENCES batches
  ) STRICT`,
];

function unverified(): never {
  fail(409, 'source', 'No single verified source. Copy the resume message instead.');
}

export class Pickup {
  readonly #db: Database;
  readonly #adapters: Adapters;
  readonly #proofs = new WeakMap<SourceProof, Proven>();

  constructor(db: Database, adapters: Adapters = {}) {
    this.#db = db;
    this.#adapters = { ...adapters };
    db.transaction(true, () => {
      for (const table of tables) db.run(table);
      // Recover without calling an adapter: only a crossed dispatch boundary is uncertain.
      db.run(
        `UPDATE pickupAttempts SET status=CASE dispatched WHEN 1 THEN 'unknown' ELSE 'unavailable' END
        WHERE status='pending' AND instance<>?`,
        db.instance,
      );
    });
  }

  // Verify at handoff. `auto` fails closed when more than one provider claims the caller.
  async prove(review: string, caller: Caller, only: 'auto' | Kind | string = 'auto'): Promise<SourceProof> {
    const { epoch } = this.#db.read(review, (h) => h);
    type Claim =
      | { kind: Kind; conversationId: string; capability?: string }
      | { kind: 'custom'; id: string; conversationId: string };
    const claims: Claim[] = [];
    for (const k of ['orca', 'paseo', 'terminal'] as const) {
      if (caller[k] && (only === 'auto' || only === k)) {
        claims.push({
          kind: k,
          conversationId: caller[k]!.conversationId,
          ...(k === 'terminal' ? { capability: caller.terminal!.capability } : {}),
        });
      }
    }
    for (const entry of caller.custom ?? []) {
      if (
        only === 'auto' ||
        only === `custom:${entry.id}` ||
        (only === entry.id && !['orca', 'paseo', 'terminal'].includes(only))
      ) {
        claims.push({ kind: 'custom', id: entry.id, conversationId: entry.conversationId });
      }
    }
    const [selected] = claims;
    if (claims.length !== 1 || !selected) unverified();
    const { conversationId } = selected;
    if (!isToken(conversationId)) unverified();
    const capability = selected.kind === 'terminal' ? selected.capability : undefined;
    if (capability !== undefined && !/^[A-Za-z0-9_-]{43}$/.test(capability))
      fail(422, 'capability', 'Supply 32 random bytes as base64url.');
    const routes: RouteKey[] =
      selected.kind === 'custom'
        ? [`custom:${selected.id}`]
        : selected.kind === 'terminal'
          ? [
              ...(conversationId.startsWith('term_') && this.#adapters.orcaTerminal
                ? (['orcaTerminal'] as const)
                : []),
              'mailbox',
              ...(capability ? (['nextTurn'] as const) : []),
            ]
          : [selected.kind];
    for (const route of routes) {
      const source = await this.#inspect(route, conversationId);
      if (!source) continue;
      const proof: SourceProof = Object.freeze({ review });
      this.#proofs.set(proof, {
        epoch,
        source,
        capabilityHash: route === 'nextTurn' ? hash(capability) : null,
        callerWorkspace: caller.workspace,
        callerDirs: chatDirs(source, caller),
      });
      return proof;
    }
    return unverified();
  }

  // An existing binding is retained. Only the same conversation can re-register after unbind.
  /** `move` hands a linked review to the chat that now publishes it. Otherwise a working link stays. */
  bind(review: string, proof: SourceProof, move = false): Recontact {
    const proven = this.#proofs.get(proof);
    if (!proven || proof.review !== review) fail(403, 'proof', 'Verify the source on this host again.');
    this.#proofs.delete(proof);
    const { epoch, source, capabilityHash, callerWorkspace, callerDirs } = proven;
    this.#db.write(review, (h) => {
      if (h.closed !== 'open' || h.epoch !== epoch)
        fail(410, 'epoch', 'The review epoch changed. Verify the source again.');
      const { workspace } = this.#db.one<{ workspace: string }>(
        'SELECT workspace FROM reviews WHERE review=?',
        review,
      )!;
      if (!workspaceMatches(source.workspaceId, workspace, callerWorkspace, callerDirs))
        fail(
          403,
          'workspace',
          'The review files or the current folder are outside this chat’s project and its own folders.',
        );
      const prior = this.#binding(h);
      if (prior?.enabled) {
        if (!move || (sameSource(prior, source) && prior.capabilityHash === capabilityHash)) return;
        this.#cancelTickets(review);
      } else if (prior && (move || !sameIdentity(prior, source))) return;
      this.#db.run(
        `INSERT OR REPLACE INTO pickupBindings VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?)`,
        review,
        epoch,
        randomUUID(),
        this.#db.serviceId,
        source.hostId,
        source.workspaceId,
        source.kind,
        source.delivery,
        source.providerInstance,
        source.conversationId,
        source.generation,
        source.mailbox,
        capabilityHash,
        source.label,
        this.#db.at,
      );
    });
    return this.view(review);
  }

  unbind(review: string): void {
    this.#db.write(review, () => {
      this.#db.run('UPDATE pickupBindings SET enabled=0 WHERE review=?', review);
      this.#cancelTickets(review);
    });
  }

  // Call outside any open transaction and overlay the result on State.recontact.
  view(review: string): Recontact {
    return this.#db.read(review, (h): Recontact => {
      const row = this.#binding(h);
      if (!row) return { mode: 'copy', state: 'idle' };
      if (h.closed !== 'open' || !row.enabled || !this.#usable(row))
        return { mode: 'copy', state: 'unavailable' };
      const { kind: mode, delivery, binding, label: targetLabel } = row;
      const base = { mode, delivery, binding, targetLabel };
      const batchId = this.#eligible(h);
      if (!batchId) return { ...base, state: 'idle' };
      const attempt = this.#attemptFor(h, batchId);
      if (attempt) return { ...base, state: attempt.status };
      if (active(this.#db, h)) return { ...base, state: 'idle' };
      const retry = this.#retryAt(review);
      if (retry > this.#db.at) return { ...base, state: 'idle', retryAfter: iso(retry) };
      return { ...base, state: 'idle', eligibleBatchId: batchId };
    });
  }

  // The caller authenticates the owner in the same synchronous turn. `recheck`
  // repeats that check (throwing on denial) immediately before dispatch.
  async request(review: string, input: ReconnectRequest, recheck?: () => void): Promise<ReconnectResult> {
    const command = validateReconnect(input);
    const { operationId } = command;
    const reserved = this.#db.write(review, (h) => this.#reserve(h, command));
    if ('result' in reserved) return reserved.result;
    const source = reserved.row;
    const route = routeOf(source.kind, source.delivery, source.mailbox);
    const seen = await this.#inspect(route, source.conversationId);
    if (!seen || !sameSource(seen, source)) return this.#settle(review, operationId, 'unavailable');
    try {
      recheck?.();
    } catch (error) {
      this.#settle(review, operationId, 'unavailable');
      throw error;
    }
    const dispatch = this.#db.write(review, (h) => {
      const row = this.#binding(h);
      if (
        h.closed !== 'open' ||
        h.epoch !== command.epoch ||
        !row?.enabled ||
        row.binding !== command.binding ||
        active(this.#db, h) ||
        !this.#outstanding(h, command.batchId)
      )
        return false;
      this.#db.run(
        'UPDATE pickupAttempts SET dispatched=1 WHERE review=? AND operationId=?',
        review,
        operationId,
      );
      return true;
    });
    if (!dispatch) return this.#settle(review, operationId, 'unavailable');

    const transport = transportOf(this.#adapters, route) as import('./pickup/providers.ts').Transport;
    let outcome: ReturnType<typeof admission> = { state: 'unknown' };
    try {
      const sent = await bounded(this.#deadline(), (signal) =>
        transport.send(sendRequest(source, review), signal),
      );
      if (sent.late) {
        // Reconcile a late answer. The store may already be closed; the attempt then stays unknown.
        void sent.late
          .then((value) => {
            const late = admission(value);
            this.#settle(review, operationId, late.state, late.requestId);
          })
          .catch(() => {});
      } else outcome = admission(sent.value);
    } catch {
      // A rejected send cannot prove that nothing was admitted.
    }
    return this.#settle(review, operationId, outcome.state, outcome.requestId);
  }

  // Local IPC only. With `claim`, the listener lease and ticket consumption commit together.
  pickup(review: string, args: Record<string, unknown>): PickupResult {
    const allowed = ['epoch', 'binding', 'capability', 'conversationId', 'generation', 'claim'];
    const { epoch, binding, capability, conversationId, generation, claim: owner } = args;
    if (
      Object.keys(args).some((key) => !allowed.includes(key)) ||
      (owner !== undefined && typeof owner !== 'string')
    )
      fail(400, 'arguments', 'Supply only the documented pickup arguments.');
    return this.#db.write(review, (h): PickupResult => {
      const row = this.#binding(h);
      if (
        !row?.enabled ||
        !this.#usable(row) ||
        row.delivery !== 'nextTurn' ||
        epoch !== h.epoch ||
        binding !== row.binding ||
        conversationId !== row.conversationId ||
        generation !== row.generation ||
        typeof capability !== 'string' ||
        !timingSafeEqual(Buffer.from(hash(capability)), Buffer.from(row.capabilityHash!))
      )
        fail(403, 'pickup', 'This conversation cannot read the pickup ticket.');
      if (h.closed !== 'open') {
        this.#cancelTickets(review);
        return { ticket: null };
      }
      const found = this.#db.one<{ operationId: string }>(
        `SELECT operationId FROM pickupAttempts
        WHERE review=? AND epoch=? AND binding=? AND ticketState='available' ORDER BY requestedAt DESC`,
        review,
        h.epoch,
        row.binding,
      );
      if (!found) return { ticket: null };
      const ticket = { operationId: found.operationId, review };
      if (owner === undefined) return { ticket };
      const lease = claim(this.#db, h, owner as string, false);
      this.#db.run(
        `UPDATE pickupAttempts SET ticketState='consumed'
        WHERE review=? AND binding=? AND ticketState='available'`,
        review,
        row.binding,
      );
      return { ticket, lease };
    });
  }

  #reserve(h: Head, command: ReconnectRequest): { result: ReconnectResult } | { row: Binding } {
    const { review } = h,
      { operationId, epoch, binding, batchId } = command;
    const requestHash = hash(command);
    const replay = this.#db.one<Attempt>(
      'SELECT * FROM pickupAttempts WHERE review=? AND operationId=?',
      review,
      operationId,
    );
    if (replay) {
      if (replay.requestHash !== requestHash)
        fail(409, 'operation', 'Use a new operation ID for changed content.');
      return { result: { operationId, state: replay.status } };
    }
    if (h.closed !== 'open' || epoch !== h.epoch) fail(410, 'closed', 'Review epoch has ended.');
    const row = this.#binding(h);
    if (!row?.enabled || row.binding !== binding)
      fail(409, 'binding', 'The destination changed. Refresh and confirm again.');
    if (!this.#usable(row))
      fail(403, 'disabled', 'Direct pickup is disabled. Copy the resume message instead.');
    const prior = this.#attemptFor(h, batchId);
    if (prior) return { result: { operationId: prior.operationId, state: prior.status } };
    if (active(this.#db, h)) fail(409, 'listener', 'A listener is already active.');
    if (this.#eligible(h) !== batchId)
      fail(409, 'batch', 'Only the latest batch with outstanding work can be requested.');
    const retryAfterMs = this.#retryAt(review) - this.#db.at;
    if (retryAfterMs > 0)
      throw Object.assign(new Error('Wait before requesting pickup again.'), {
        status: 429,
        code: 'rate',
        retryable: true,
        retryAfterMs,
      });
    // A next-turn ticket is the whole delivery, so it commits with the reservation.
    const ticket = row.delivery === 'nextTurn';
    this.#db.run(
      `INSERT INTO pickupAttempts(review,operationId,epoch,binding,batchId,requestHash,status,instance,
      requestedAt,ticketState) VALUES(?,?,?,?,?,?,?,?,?,?)`,
      review,
      operationId,
      epoch,
      binding,
      batchId,
      requestHash,
      ticket ? 'requested' : 'pending',
      this.#db.instance,
      this.#db.at,
      ticket ? 'available' : null,
    );
    return ticket ? { result: { operationId, state: 'requested' } } : { row };
  }

  #settle(
    review: string,
    operationId: string,
    state: State,
    requestId: string | null = null,
  ): ReconnectResult {
    return this.#db.write(review, () => {
      this.#db.run(
        `UPDATE pickupAttempts SET status=?,providerRequestId=?
        WHERE review=? AND operationId=? AND status IN ('pending','unknown')`,
        state,
        requestId,
        review,
        operationId,
      );
      const { status } = this.#db.one<{ status: State }>(
        'SELECT status FROM pickupAttempts WHERE review=? AND operationId=?',
        review,
        operationId,
      )!;
      return { operationId, state: status };
    });
  }

  async #inspect(route: RouteKey, conversationId: string): Promise<Source | null> {
    const { hostId } = this.#adapters,
      transport = transportOf(this.#adapters, route);
    if (!hostId || !transport) return null;
    try {
      const seen = await bounded(this.#deadline(), (signal) =>
        transport.inspect(inspectRequest(route, hostId, conversationId), signal),
      );
      if (!seen.late) return observed(route, hostId, conversationId, seen.value);
      void seen.late.catch(() => {});
      return null;
    } catch {
      return null;
    }
  }

  #deadline() {
    return this.#adapters.deadlineMs ?? 10_000;
  }
  #usable(row: Binding) {
    return (
      row.serviceId === this.#db.serviceId &&
      row.hostId === this.#adapters.hostId &&
      transportOf(this.#adapters, routeOf(row.kind, row.delivery, row.mailbox)) !== undefined
    );
  }
  #binding(h: Head) {
    return this.#db.one<Binding>(
      'SELECT * FROM pickupBindings WHERE review=? AND epoch=?',
      h.review,
      h.epoch,
    );
  }
  // The latest batch in this epoch that still has outstanding work.
  #eligible(h: Head) {
    return this.#db.one<{ batchId: string }>(
      `SELECT i.batchId FROM items i
      JOIN batches b ON b.review=i.review AND b.batchId=i.batchId
      WHERE i.review=? AND b.epoch=? AND i.status NOT IN ('answered','applied')
      ORDER BY i.delivery DESC LIMIT 1`,
      h.review,
      h.epoch,
    )?.batchId;
  }
  #outstanding(h: Head, batchId: string) {
    return (
      this.#db.one(
        `SELECT 1 FROM items WHERE review=? AND batchId=?
      AND status NOT IN ('answered','applied')`,
        h.review,
        batchId,
      ) !== undefined
    );
  }
  #attemptFor(h: Head, batchId: string) {
    return this.#db.one<Attempt>(
      'SELECT * FROM pickupAttempts WHERE review=? AND epoch=? AND batchId=?',
      h.review,
      h.epoch,
      batchId,
    );
  }
  #retryAt(review: string) {
    const { last } = this.#db.one<{ last: number | null }>(
      'SELECT MAX(requestedAt) AS last FROM pickupAttempts WHERE review=?',
      review,
    )!;
    return last === null ? 0 : last + WINDOW;
  }
  #cancelTickets(review: string) {
    this.#db.run(
      `UPDATE pickupAttempts SET ticketState='cancelled' WHERE review=? AND ticketState='available'`,
      review,
    );
  }
}

// Only an explicit provider answer proves admission or refusal.
function admission(value: unknown): { state: State; requestId?: string } {
  const x = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  if (x.outcome === 'refused') return { state: 'unavailable' };
  if (x.outcome !== 'admitted') return { state: 'unknown' };
  return { state: 'requested', ...(isToken(x.requestId) ? { requestId: x.requestId } : {}) };
}

function sameOrInside(child: string, parent: string): boolean {
  if (!isAbsolute(child) || !isAbsolute(parent)) return false;
  const rel = relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

// Orca names a chat's folders after its session ID, so the ID it just verified proves
// ownership. Only `brain` counts: the session root also holds sign-in files.
function ownsAgentDir(source: Source, dir: string): boolean {
  if (source.kind !== 'orca' || basename(dir) !== 'brain') return false;
  const session = dirname(dir);
  const id = source.conversationId.replace(/^orca_session_id:/, '');
  const name = createHash('sha256').update(id).digest('hex').slice(0, 32);
  return basename(dirname(session)) === 'agy-sessions' && basename(session) === name;
}

function chatDirs(source: Source, { scratchDir, agentDir }: Caller): Proven['callerDirs'] {
  const owned = agentDir && ownsAgentDir(source, agentDir) ? agentDir : undefined;
  return { scratch: scratchDir, owned };
}

function workspaceMatches(
  sourceWorkspace: string,
  reviewWorkspace: string,
  callerWorkspace: string | undefined,
  { scratch, owned }: Proven['callerDirs'],
): boolean {
  if (sourceWorkspace === reviewWorkspace) return true;
  const within = (child: string, dirs: (string | undefined)[]) =>
    dirs.some((dir) => dir !== undefined && sameOrInside(child, dir));
  if (!callerWorkspace || !within(callerWorkspace, [sourceWorkspace, owned])) return false;
  return within(reviewWorkspace, [sourceWorkspace, scratch, owned]);
}
