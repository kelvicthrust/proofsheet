// Owns one review tab: verified server snapshot, local queue, delivery and the active/parked lifecycle.
import type {
  Report,
  Scene,
  SaveBoard,
  Entry,
  Question,
  Receipt,
  ReconnectRequest,
  ReconnectResult,
  Session,
  State,
  Transcript,
} from '../../contracts/src/index.ts';
import { approvalNotice, pickupOffer, sameOffer, type ApprovalNotice, type Offer } from './pickup.ts';
import * as api from './api.ts';
import { shareSession } from './tab-session.ts';
import { digestOf, limitProblem, MAX_FILES, prepare, uniqueFiles, type FileRef } from './attachments.ts';
import * as db from './db.ts';
import { keyOf, type FileBytes, type Message, type Pending, type Put, type Sent, type Stored } from './db.ts';
import { deliver, verifyReceipt } from './delivery.ts';
import { edit, freeze, isEmpty, newDraft, queue, revert, type Draft } from './drafts.ts';

const IDLE = 10 * 60_000;
const APPROVAL_CHECK = 5000;

export type Snapshot = {
  phase: 'loading' | 'pair' | 'ready' | 'error';
  problem: string;
  notice: string;
  /** Read out by screen readers. Sighted owners see the same thing in the panel. */
  said: string;
  /** Why the unconfirmed send did not go through. */
  failure: string;
  state?: State;
  online: boolean;
  parked: boolean;
  confirmedAt?: number;
  drafts: Record<string, Stored<Draft>>;
  older: Draft[];
  conflicts: Record<string, Draft>;
  message: Message;
  messageSaved: boolean;
  queueing: string[];
  pending?: Pending;
  missingImage?: string;
  delivery: 'idle' | 'sending' | 'unsure' | 'reconcile';
  sent: Sent[];
  storageError: string;
  entries: Entry[];
  reconnect?: { offer: Offer; state: ReconnectResult['state']; busy: boolean };
  adding: Adding[];
  preparing: boolean;
  ending: 'idle' | 'sending' | 'unsure' | 'received';
};
/** An image being read into this device, or one that failed and can be retried or removed. */
export type Adding = { id: string; target: string; name: string; file: File; error?: string };

export function createController(review: string, grant: string | null) {
  let snap: Snapshot = {
    phase: 'loading',
    problem: '',
    notice: '',
    said: '',
    failure: '',
    online: true,
    parked: false,
    drafts: {},
    older: [],
    conflicts: {},
    message: { text: '', from: 0, to: 0 },
    delivery: 'idle',
    sent: [],
    storageError: '',
    entries: [],
    adding: [],
    preparing: false,
    ending: 'idle',
    messageSaved: true,
    queueing: [],
  };
  const listeners = new Set<() => void>();
  const set = (patch: Partial<Snapshot>) => {
    snap = { ...snap, ...patch };
    listeners.forEach((fn) => fn());
  };

  let session: Session | null = null;
  let viewing: number | undefined;
  let etag: string | null = null;
  let generation = 0;
  let messageStamp: string | undefined;
  let chain: Promise<unknown> = Promise.resolve();
  const writing = new Map<string, number>();
  const conflictStamps = new Map<string, string | undefined>();
  const queueing = new Map<string, NonNullable<Draft['queued']>>();
  let stream: AbortController | null = null;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let retries = 0;
  let uploads: { batchId: string; staged: Map<string, number> } | undefined;
  const attempting = new Set<string>();
  const isPending = (id: string) => snap.pending?.batchId === id;
  let lastInput = Date.now();
  const channel =
    typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(`proofsheet:${review}`);

  const scope = () => [session!.serviceId, review, session!.epoch] as const;
  const draftKey = (key: string, revision = snap.state!.revision) =>
    keyOf('draft', ...scope(), revision, key);
  const messageKey = (revision = snap.state!.revision) => keyOf('message', ...scope(), revision);
  const pendingKey = (epoch: number) => keyOf('pending', session!.serviceId, review, epoch);
  const writable = () =>
    Boolean(
      session &&
      snap.state &&
      viewing === snap.state.revision &&
      snap.state.closed === 'open' &&
      snap.state.revision === snap.state.head,
    );
  const fileKey = (digest: string, serviceId = session!.serviceId) =>
    keyOf('file', serviceId, review, digest);
  // Images added in this tab, so resolving a conflict can write their bytes again.
  const held = new Map<string, FileBytes>();
  const putsFor = (files: FileRef[] | undefined): Put[] =>
    (files ?? []).flatMap((f) =>
      held.has(f.digest) ? [[fileKey(f.digest), held.get(f.digest)!] as Put] : [],
    );
  const sweep = () =>
    void enqueue(async () => {
      if (session) await db.sweep(session.serviceId, review);
    });

  const storageFailed = (error: unknown) =>
    set({
      storageError: `This browser could not save locally (${error instanceof Error ? error.message : 'unknown error'}). Copy your text before closing. Sending is off.`,
    });

  function pair(problem = 'Sign-in has expired or was revoked.') {
    park();
    api.dropSession(review);
    session = null;
    generation++;
    held.clear();
    set({
      phase: 'pair',
      problem,
      state: undefined,
      drafts: {},
      conflicts: {},
      message: { text: '', from: 0, to: 0 },
      older: [],
      sent: [],
      entries: [],
      pending: undefined,
      adding: [],
      ending: 'idle',
    });
  }

  /** Serialises local writes so each compares against the one before it. */
  function enqueue(task: () => Promise<void>) {
    chain = chain.then(task).catch(storageFailed);
    return chain;
  }

  async function loadLocal() {
    if (!session || !snap.state) return;
    const current = session;
    const revision = snap.state.revision;
    await enqueue(async () => {
      if (current !== session || revision !== viewing) return;
      const prefix = keyOf('draft', ...scope(), '');
      const [all, message, pendings, sent] = await Promise.all([
        db.list<Draft>(prefix),
        db.list<Message>(messageKey(revision)),
        db.list<Pending>(keyOf('pending', session!.serviceId, review, '')),
        db.list<Sent>(keyOf('receipt', session!.serviceId, review, '')),
      ]);
      if (current !== session || revision !== viewing || snap.storageError) return;
      const drafts: Snapshot['drafts'] = {};
      const older: Draft[] = [];
      for (const [, record] of all) {
        if (record.data.revision === revision) drafts[record.data.key] = record;
        else if (!isEmpty(record.data)) older.push(record.data);
      }
      // Keep what is still being written or is in conflict: the screen is newer than storage.
      for (const [key, record] of Object.entries(snap.drafts)) {
        if (record.data.revision === revision && (writing.get(key) || snap.conflicts[key]))
          drafts[key] = record;
      }
      const stored = message.find(([k]) => k === messageKey(revision))?.[1];
      const keep = writing.get('message') || snap.conflicts.message;
      if (!keep) messageStamp = stored?.stamp;
      const pending = (pendings.find(([, p]) => p.data.epoch === session!.epoch) ?? pendings[0])?.[1].data;
      set({
        drafts,
        older,
        pending,
        message: keep ? snap.message : (stored?.data ?? { text: '', from: 0, to: 0 }),
        messageSaved: keep ? snap.messageSaved : true,
        delivery: pending
          ? isPending(pending.batchId) && snap.delivery !== 'idle'
            ? snap.delivery
            : 'unsure'
          : 'idle',
        missingImage: pending && isPending(pending.batchId) ? snap.missingImage : undefined,
        sent: sent.map(([, s]) => s.data).sort((a, b) => b.receipt.sequence - a.receipt.sequence),
      });
    });
  }

  let refreshing: Promise<void> | null = null;
  let again = false;
  function refresh(): Promise<void> {
    if (refreshing) {
      again = true;
      return refreshing;
    }
    refreshing = (async () => {
      do {
        again = false;
        await snapshot();
      } while (again);
    })().finally(() => {
      refreshing = null;
      notifyApproved();
    });
    return refreshing;
  }

  // The owner confirmed this destination with the approval. Hold the notice only while the agent's own
  // listener may still pick the approval up, or while the host limits requests.
  let approved: ApprovalNotice | null = null;
  let approvedTimer: ReturnType<typeof setTimeout> | undefined;
  function notifyApproved() {
    clearTimeout(approvedTimer);
    // Offline, this view may predate the approval. The next successful refresh decides.
    if (!approved || !session || !snap.state || snap.parked || !snap.online) return;
    const next = approvalNotice(snap.state, approved);
    if (next === 'done') approved = null;
    else if (next === 'wait' || snap.reconnect?.busy)
      approvedTimer = setTimeout(() => void refresh(), APPROVAL_CHECK);
    else {
      approved = null;
      void actions.reconnect(next);
    }
  }

  async function snapshot() {
    if (!session) return;
    const mine = ++generation;
    const requested = viewing;
    try {
      const response = await api.call(session, requested ? `state?revision=${requested}` : 'state');
      const state = (await response.json()) as State;
      if (mine !== generation || !session) return;
      if (requested !== viewing) {
        again = true;
        return;
      }
      if (
        state.serviceId !== session.serviceId ||
        state.review !== session.review ||
        state.epoch !== session.epoch
      ) {
        return pair(
          'The host store or review changed. Earlier drafts stay on this device and were not sent.',
        );
      }
      etag = response.headers.get('ETag');
      viewing = state.revision;
      const switched = snap.state && snap.state.revision !== state.revision;
      if (switched) messageStamp = undefined;
      set({
        state,
        phase: 'ready',
        online: true,
        confirmedAt: Date.now(),
        ...(switched
          ? { drafts: {}, conflicts: {}, message: { text: '', from: 0, to: 0 }, messageSaved: true }
          : {}),
        ...(state.closed !== 'open' ? { ending: 'idle' as const } : {}),
      });
      await loadLocal();
    } catch (error) {
      if (error instanceof api.ApiError && error.status === 401) return pair();
      if (snap.state) {
        if (requested === viewing) viewing = snap.state.revision;
        set({ online: false });
      } else
        set({ phase: 'error', problem: error instanceof Error ? error.message : 'The host is unavailable.' });
    }
  }

  async function check() {
    if (!session || !etag) return refresh();
    try {
      const response = await api.call(session, `state?revision=${viewing}`, {
        headers: { 'If-None-Match': etag },
      });
      if (response.status === 304) set({ online: true, confirmedAt: Date.now() });
      else await refresh();
    } catch (error) {
      if (error instanceof api.ApiError && error.status === 401) pair();
      else set({ online: false });
    }
  }

  async function listen(controller: AbortController) {
    let wait = 5000;
    while (!controller.signal.aborted && session) {
      try {
        const response = await api.call(session, `events?after=${snap.state?.cursor ?? 0}`, {
          signal: controller.signal,
        });
        await api.readEvents(response, () => {
          wait = 5000;
          void refresh();
        });
      } catch (error) {
        if (controller.signal.aborted) return;
        if (error instanceof api.ApiError && error.status === 401) return pair();
        if (error instanceof api.ApiError && error.status === 410) {
          await refresh();
          continue;
        }
        set({ online: false });
      }
      await new Promise((resolve) => setTimeout(resolve, wait));
      wait = Math.min(wait * 2, 60_000);
      if (!controller.signal.aborted) await refresh();
    }
  }

  function park() {
    stream?.abort();
    stream = null;
    clearInterval(heartbeat);
    clearTimeout(retry);
    clearTimeout(approvedTimer);
    if (!snap.parked) set({ parked: true });
  }

  async function resume() {
    if (!session || stream || document.visibilityState !== 'visible') return;
    const controller = new AbortController();
    stream = controller;
    set({ parked: false });
    await refresh();
    if (controller.signal.aborted || !session) return;
    heartbeat = setInterval(() => (Date.now() - lastInput > IDLE ? park() : void check()), 60_000);
    void listen(controller);
    if (snap.pending) void attempt();
  }

  async function attempt(fromSend = false) {
    const pending = snap.pending;
    if (!pending || !session || !snap.state || attempting.has(pending.batchId) || snap.storageError) return;
    attempting.add(pending.batchId);
    clearTimeout(retry);
    set({ delivery: 'sending', notice: '', said: '' });
    const current = session;
    const key = pendingKey(pending.epoch);
    const replay = pending.epoch === current.epoch && snap.state.closed === 'open';
    let missingImage: string | undefined;
    try {
      const frozen = await db.beginAttempt(key, pending.batchId);
      if (!frozen || session !== current || !isPending(pending.batchId)) return await loadLocal();
      if (uploads?.batchId !== frozen.batchId) uploads = { batchId: frozen.batchId, staged: new Map() };
      const outcome = await deliver(
        frozen,
        {
          lookup: async (id) => {
            try {
              return await verifyReceipt(
                frozen.body,
                (await (await api.call(current, `receipts/${encodeURIComponent(id)}`)).json()) as Receipt,
              );
            } catch (error) {
              if (error instanceof api.ApiError && error.status === 404) return null;
              throw error;
            }
          },
          submit: async (body) => {
            if (session !== current || !isPending(pending.batchId))
              throw new Error('The pending batch changed.');
            return verifyReceipt(
              body,
              (await (await api.call(current, 'batches', { body })).json()) as Receipt,
            );
          },
          upload: async ({ digest, mediaType }) => {
            const file = await db.getFile(fileKey(digest, current.serviceId));
            if (!file || (await digestOf(file.bytes)) !== digest) {
              missingImage = digest;
              throw new Error('Attach the original image again to continue.');
            }
            if (session !== current || !isPending(pending.batchId))
              throw new Error('The pending batch changed.');
            const staged = await api.putBlob(current, digest, file.bytes, mediaType);
            if (
              staged.digest !== digest ||
              staged.size !== file.bytes.byteLength ||
              staged.mediaType !== mediaType
            )
              throw new Error('The host stored a different image.');
          },
        },
        replay,
        uploads.staged,
      );
      // Let queued edits land before the receipt rewrites their records.
      await chain;
      if (session !== current || !isPending(pending.batchId)) return;
      if (outcome.kind === 'stored') {
        const applied = await db.commitReceipt({
          pendingKey: key,
          batchId: pending.batchId,
          receiptKey: keyOf('receipt', current.serviceId, review, pending.epoch, pending.batchId),
          sent: { receipt: outcome.receipt },
          draftKey: (k) => keyOf('draft', current.serviceId, review, pending.epoch, pending.revision, k),
        });
        retries = 0;
        if (applied)
          set({
            failure: '',
            said: outcome.receipt.ended
              ? 'Sent. The review has ended.'
              : 'Sent. You can follow it in Messages.',
          });
        sweep();
        await loadLocal();
        channel?.postMessage('changed');
        await refresh();
        // Recovery can reconcile receipts, but only the original Send can initiate pickup.
        if (
          fromSend &&
          applied &&
          pending.notifyBinding &&
          !outcome.receipt.ended &&
          session === current &&
          snap.state
        ) {
          const offer = pickupOffer(snap.state);
          if (
            offer &&
            offer.batchId === pending.batchId &&
            offer.binding === pending.notifyBinding &&
            offer.epoch === pending.epoch
          )
            void actions.reconnect(offer);
        }
      } else if (outcome.kind === 'rejected') {
        const applied = await db.release(
          key,
          pending.batchId,
          keyOf('message', current.serviceId, review, pending.epoch, pending.revision),
        );
        if (applied)
          set({
            notice: `Not sent. ${outcome.reason} Your drafts are kept. Correct them and send again.`,
          });
        await loadLocal();
        channel?.postMessage('changed');
        await refresh();
      } else if (outcome.kind === 'pair') {
        set({ delivery: 'unsure' });
        pair();
      } else if (outcome.kind === 'reconcile') {
        set({ delivery: 'reconcile' });
      } else {
        await loadLocal();
        if (!isPending(pending.batchId)) return;
        set({ delivery: 'unsure', missingImage, failure: outcome.reason });
        if (missingImage) return;
        const delay = Math.min(1000 * 2 ** retries++, 30_000) * (1 + Math.random() / 4);
        if (!snap.parked)
          retry = setTimeout(() => {
            if (isPending(pending.batchId)) void attempt();
          }, delay);
      }
    } catch (error) {
      set({ delivery: 'unsure' });
      storageFailed(error);
    } finally {
      attempting.delete(pending.batchId);
    }
  }

  function conflict(key: string, stamp: string | undefined, other: Draft) {
    conflictStamps.set(key, stamp);
    set({ conflicts: { ...snap.conflicts, [key]: other } });
  }

  function write(draft: Draft, puts: Put[] = [], queued?: Draft['queued']) {
    const key = draft.key;
    if (!writable() || draft.revision !== viewing) return Promise.resolve(false);
    const before = snap.drafts[key]?.stamp;
    const stamp = crypto.randomUUID();
    // Successive keystrokes inherit the snapshot in storage, but the UI only
    // sees it after the queue transaction completes.
    if (queued) queueing.set(key, queued);
    const pendingQueue = queueing.get(key);
    const data = pendingQueue ? { ...draft, queued: pendingQueue, pick: true } : draft;
    const required = uniqueFiles([...(data.files ?? []), ...(data.queued?.fields.files ?? [])]).map((f) =>
      fileKey(f.digest),
    );
    let committed = false;
    writing.set(key, (writing.get(key) ?? 0) + 1);
    set({ drafts: { ...snap.drafts, [key]: { stamp, data: draft } }, queueing: [...queueing.keys()] });
    const at = draftKey(key, draft.revision);
    return enqueue(async () => {
      try {
        const result = await db.swap(at, before, { stamp, data }, puts, required);
        if (!result.ok)
          conflict(key, result.current?.stamp, result.current?.data ?? newDraft(key, draft.revision));
        else {
          committed = true;
          channel?.postMessage('changed');
        }
      } finally {
        writing.set(key, writing.get(key)! - 1);
        if (queued) {
          queueing.delete(key);
          const latest = snap.drafts[key];
          const drafts =
            committed && latest && latest.data.revision === draft.revision
              ? { ...snap.drafts, [key]: { ...latest, data: { ...latest.data, queued, pick: true } } }
              : snap.drafts;
          set({ drafts, queueing: [...queueing.keys()] });
        }
      }
    }).then(() => committed && snap.drafts[key]?.stamp === stamp);
  }

  function writeMessage(message: Message, puts: Put[] = []) {
    const pending = snap.pending;
    const follows =
      snap.message.follows ??
      (pending?.epoch === session?.epoch && pending?.revision === viewing ? pending?.messageId : undefined);
    if (follows && (message.text || message.files?.length)) message = { ...message, follows };
    else if (message.follows) message = { ...message, follows: undefined };
    const before = messageStamp;
    const record = { stamp: crypto.randomUUID(), data: message };
    messageStamp = record.stamp;
    writing.set('message', (writing.get('message') ?? 0) + 1);
    set({ message, messageSaved: false });
    const at = messageKey();
    const required = message.files?.map((f) => fileKey(f.digest));
    void enqueue(async () => {
      try {
        const result = await db.swap(at, before, record, puts, required);
        if (!result.ok) {
          const theirs = result.current?.data;
          conflict(
            'message',
            result.current?.stamp,
            newDraft('message', 0, { note: theirs?.text ?? '', files: theirs?.files ?? [] }),
          );
        } else {
          if (messageStamp === record.stamp) set({ messageSaved: true });
          channel?.postMessage('changed');
        }
      } finally {
        writing.set('message', writing.get('message')! - 1);
      }
    });
  }

  const questionVersions = () => Object.fromEntries(snap.state!.questions.map((q) => [q.id, q.version]));

  const filesOf = (target: string, draft?: Draft) =>
    (target === 'message' ? snap.message.files : (snap.drafts[target]?.data ?? draft)?.files) ?? [];
  const without = (id: string) => snap.adding.filter((a) => a.id !== id);

  /** Save bytes and reference together, using the latest text after the asynchronous decode. */
  async function addImage(entry: Adding, draft?: Draft) {
    if (!snap.state || !snap.adding.some((a) => a.id === entry.id)) return;
    const revision = snap.state.revision;
    try {
      const { ref, bytes } = await prepare(entry.file);
      // The reviewer may have removed it, signed out or moved to another revision meanwhile.
      if (!session || !snap.adding.some((a) => a.id === entry.id)) return;
      if (!writable() || snap.state!.revision !== revision)
        throw new Error('The review changed before this image was added.');
      const latest = snap.drafts[entry.target]?.data;
      if (draft && !latest) throw new Error('The draft was removed before the image was added.');
      const current = filesOf(entry.target, latest);
      if (current.some((f) => f.digest === ref.digest)) return set({ adding: without(entry.id) });
      const next = uniqueFiles([...current, ref]);
      const problem = limitProblem(next);
      if (problem) throw new Error(problem);
      const page = uniqueFiles([
        ...Object.values(snap.drafts).flatMap(({ data }) => [
          ...(data.files ?? []),
          ...(data.queued?.fields.files ?? []),
        ]),
        ...(snap.message.files ?? []),
        ...(snap.pending?.files ?? []),
        ref,
      ]);
      if (page.reduce((total, f) => total + f.size, 0) > 256 * 1024 * 1024)
        throw new Error('Images on this page must total 256 MiB or less.');
      held.set(ref.digest, { bytes, mediaType: ref.mediaType });
      set({ adding: without(entry.id) });
      if (entry.target === 'message') writeMessage({ ...snap.message, files: next }, putsFor([ref]));
      else void write(edit(latest!, { files: next }), putsFor([ref]));
      await chain;
      if (!snap.storageError && !snap.conflicts[entry.target]) held.delete(ref.digest);
    } catch (error) {
      set({
        adding: snap.adding.map((a) =>
          a.id === entry.id
            ? { ...a, error: error instanceof Error ? error.message : 'The image was not added.' }
            : a,
        ),
      });
    }
  }

  // One image at a time, so the per-item limits see every earlier addition.
  let intake: Promise<unknown> = Promise.resolve();
  const enter = (entry: Adding, draft?: Draft) => void (intake = intake.then(() => addImage(entry, draft)));

  /** `draft` is absent for the Outbox message. */
  function attach(files: File[], draft?: Draft) {
    if (!writable() || !files.length || (draft ? draft.revision !== viewing : snap.preparing)) return;
    const target = draft?.key ?? 'message';
    if (files.length > MAX_FILES) return set({ notice: `Attach up to ${MAX_FILES} images to one item.` });
    if (draft && !snap.drafts[target]) void write(draft);
    const entries = files.map((file): Adding => ({
      id: crypto.randomUUID(),
      target,
      name: file.name || 'Pasted image',
      file,
    }));
    set({ adding: [...snap.adding, ...entries] });
    entries.forEach((entry) => enter(entry, draft));
  }

  async function send(end = false, notifyBinding?: string) {
    if (
      !session ||
      !writable() ||
      snap.preparing ||
      snap.pending ||
      snap.ending !== 'idle' ||
      snap.storageError ||
      snap.queueing.length
    )
      return;
    // Answer on this render, and stop a second activation from freezing another batch.
    set({ preparing: true, notice: '' });
    try {
      const state = snap.state!;
      if (snap.storageError || Object.keys(snap.conflicts).length)
        return set({ notice: 'Resolve the conflicting edit before sending.' });
      const problem = limitProblem(snap.message.files ?? []);
      if (problem) return set({ notice: `Message: ${problem}` });
      // One view of drafts, message and stamps: anything changed after this fails the reservation.
      const drafts = snap.drafts;
      const message = snap.message;
      const messageId = crypto.randomUUID();
      const stamp = messageStamp;
      const frozen = freeze({
        target: { review, epoch: state.epoch, revision: state.revision, digest: state.digest },
        drafts: Object.values(drafts).map((r) => r.data),
        message: message.text,
        messageFiles: message.files,
        versions: questionVersions(),
        batchId: crypto.randomUUID(),
        messageId,
        messageFollows:
          message.follows && snap.sent.some((s) => s.receipt.items.includes(message.follows!))
            ? message.follows
            : undefined,
        end,
      });
      if (!frozen) return set({ notice: 'Check the selected items before sending.' });
      if (
        snap.adding.some((a) => a.target === 'message' || frozen.reserved.some((r) => r.key === a.target))
      ) {
        return set({ notice: 'Finish adding images or remove failed ones before sending.' });
      }
      const pending: Pending = {
        batchId: frozen.batch.batchId,
        epoch: state.epoch,
        revision: state.revision,
        body: JSON.stringify(frozen.batch),
        reserved: frozen.reserved,
        message: message.text.trim(),
        attempts: 0,
        ...(message.text.trim() || message.files?.length ? { messageId, originalMessage: message } : {}),
        files: frozen.files,
        messageFiles: message.files ?? [],
        end,
        ...(notifyBinding && !end ? { notifyBinding } : {}),
      };
      const nextMessageStamp = crypto.randomUUID();
      // Freeze the selection at activation. A refresh while local writes finish
      // must not substitute another tab's selection into this command.
      await chain;
      if (!session || !writable() || snap.pending || snap.storageError || Object.keys(snap.conflicts).length)
        return;
      const ok = await db.reserve({
        pendingKey: pendingKey(state.epoch),
        pending: { stamp: crypto.randomUUID(), data: pending },
        guards: frozen.reserved.map((r) => ({
          key: draftKey(r.key, state.revision),
          stamp: drafts[r.key]!.stamp,
        })),
        messageKey: messageKey(state.revision),
        messageStamp: stamp,
        nextMessageStamp,
        fileKeys: frozen.files.map((file) => fileKey(file.digest)),
      });
      if (!session) return;
      if (ok) {
        messageStamp = nextMessageStamp;
        set({
          pending,
          delivery: 'sending',
          message: { text: '', from: 0, to: 0 },
          messageSaved: true,
          preparing: false,
        });
      }
      await loadLocal();
      channel?.postMessage('changed');
      if (ok && isPending(pending.batchId)) void attempt(true);
      else if (!ok)
        set({
          notice:
            'Another tab changed the queue or an image is missing. Check the items and attach missing images again.',
        });
    } catch (error) {
      storageFailed(error);
    } finally {
      set({ preparing: false });
    }
  }

  // The exact command is kept, so a retry after a lost response cannot end twice.
  let endCommand: string | undefined;
  async function endReview() {
    const state = snap.state;
    if (
      !session ||
      !state ||
      snap.pending ||
      snap.preparing ||
      snap.ending === 'sending' ||
      state.closed !== 'open'
    )
      return;
    if (snap.ending === 'idle') {
      endCommand = JSON.stringify({
        operationId: crypto.randomUUID(),
        epoch: state.epoch,
        revision: state.revision,
        digest: state.digest,
        version: state.version,
        kind: 'end',
      });
    }
    set({ ending: 'sending', notice: '' });
    try {
      await api.call(session, 'decisions', { body: endCommand });
      set({ ending: 'received' });
    } catch (error) {
      if (error instanceof api.ApiError && error.status === 401) return pair();
      if (error instanceof api.ApiError && error.status < 500 && error.status !== 429) {
        set({ ending: 'idle', notice: `The review was not ended. ${error.message}` });
      } else set({ ending: 'unsure' });
    }
    await refresh();
  }

  const actions = {
    async report(report: Report) {
      if (!session || !writable() || snap.parked) throw new Error('Review is not active.');
      await api.call(session, 'diagnostics', { body: JSON.stringify(report) });
      await refresh();
    },
    async diagnostics(issues: string[], note: string) {
      if (!session || !writable() || !viewing) return;
      const queued = Object.values(snap.drafts).flatMap(({ data }) =>
        data.queued?.item.kind === 'issues' ? data.queued.item.issues : [],
      );
      if (issues.some((id) => queued.includes(id)))
        return set({ notice: 'One of those findings is already queued.' });
      const d = newDraft('n:' + crypto.randomUUID(), viewing, { issues, where: 'Layout check', note });
      const frozen = queue(d, undefined, 0, crypto.randomUUID());
      if (!frozen.draft) return set({ notice: frozen.error });
      if (!(await write(d, [], frozen.draft.queued))) set({ notice: 'Check your drafts before sending.' });
    },
    async loadBoard(block: string, revision: number): Promise<Scene | null> {
      if (!session) throw new Error('Sign in again.');
      try {
        return (await (await api.call(session, 'boards/' + block + '?revision=' + revision)).json()) as Scene;
      } catch (e) {
        if (e instanceof api.ApiError && e.status === 404) return null;
        throw e;
      }
    },
    async loadLibraries() {
      if (!session) return [];
      try {
        const data = (await (await api.call(session, 'libraries')).json()) as {
          items?: { ref: string; library: string; name: string; elements: Record<string, unknown>[] }[];
        };
        return (data.items ?? []) as {
          ref: string;
          library: string;
          name: string;
          elements: (Record<string, unknown> & { id: string; type: string })[];
        }[];
      } catch {
        return [];
      }
    },
    async saveBoard(block: string, input: SaveBoard): Promise<Scene> {
      if (!session || !writable()) throw new Error('This revision is read-only.');
      return (await (
        await api.call(session, 'boards/' + block, { method: 'PUT', body: JSON.stringify(input) })
      ).json()) as Scene;
    },
    async queueBoard(block: string, revision: number, scene: Scene, image: Blob, summary: string) {
      const { ref, bytes } = await prepare(new File([image], 'board.png', { type: 'image/png' }));
      if (!session || !writable() || viewing !== revision) throw new Error('The review changed.');
      const d = newDraft('n:' + crypto.randomUUID(), revision, {
        board: { block, scene: scene.sceneDigest, image: ref.digest, summary },
        where: 'Diagram',
        note: summary,
        files: [ref],
      });
      const frozen = queue(d, undefined, 0, crypto.randomUUID());
      if (
        !frozen.draft ||
        !(await write(d, [[fileKey(ref.digest), { bytes, mediaType: ref.mediaType }]], frozen.draft.queued))
      )
        throw new Error('Could not queue the diagram.');
    },
    attach,
    async restoreImage(file: File) {
      const { pending, missingImage } = snap;
      const current = session;
      if (!current || !pending || !missingImage || pending.epoch !== current.epoch) return;
      try {
        const { bytes, ref } = await prepare(file);
        if (ref.digest !== missingImage)
          return set({ notice: 'This image does not match the original. Choose the original file.' });
        if (current !== session || !isPending(pending.batchId)) return;
        const key = pendingKey(pending.epoch);
        const record = (await db.list<Pending>(key)).find(([at]) => at === key)?.[1];
        if (!record || record.data.batchId !== pending.batchId) return await loadLocal();
        const result = await db.swap(key, record.stamp, { ...record, stamp: crypto.randomUUID() }, [
          [fileKey(ref.digest, current.serviceId), { bytes, mediaType: ref.mediaType }],
        ]);
        if (!result.ok) return await loadLocal();
        if (current === session && isPending(pending.batchId))
          set({ missingImage: undefined, notice: 'Image restored. Try again to send.' });
      } catch (error) {
        set({ notice: error instanceof Error ? error.message : 'The image could not be restored.' });
      }
    },
    retryImage(id: string, draft?: Draft) {
      const entry = snap.adding.find((a) => a.id === id);
      if (
        !entry?.error ||
        !writable() ||
        entry.target !== (draft?.key ?? 'message') ||
        (!draft && snap.preparing)
      )
        return;
      const { error: _error, ...rest } = entry;
      set({ adding: snap.adding.map((a) => (a.id === id ? rest : a)) });
      enter(rest, draft);
    },
    dismissImage: (id: string) => set({ adding: without(id) }),
    detach(digest: string, draft?: Draft) {
      if (!writable() || (draft ? draft.revision !== viewing : snap.preparing)) return;
      const files = filesOf(draft?.key ?? 'message', draft).filter((f) => f.digest !== digest);
      if (draft) write(edit(snap.drafts[draft.key]?.data ?? draft, { files }));
      else writeMessage({ ...snap.message, files });
      sweep();
    },
    /** Bytes of an attached image kept on this device, else the host's copy. */
    async image(digest: string): Promise<ArrayBuffer> {
      if (!session) throw new Error('Not signed in.');
      const local = held.get(digest) ?? (await db.getFile(fileKey(digest)));
      return local?.bytes ?? api.blob(session, digest);
    },
    end: endReview,
    draft: (key: string, extra: Partial<Draft> = {}) =>
      snap.drafts[key]?.data ?? newDraft(key, snap.state!.revision, extra),
    edit(draft: Draft, patch: Partial<Draft>) {
      if (writable()) write(edit(draft, patch));
    },
    async queue(draft: Draft, question?: Question): Promise<string> {
      if (!writable() || draft.revision !== viewing) return 'This revision is read-only.';
      if (snap.storageError) return snap.storageError;
      if (snap.conflicts[draft.key]) return 'Resolve the conflicting edit before queueing.';
      if (queueing.has(draft.key) || snap.adding.some((a) => a.target === draft.key))
        return 'Finish adding images before queueing.';
      const current = snap.drafts[draft.key]?.data;
      if (!current || current !== draft) return 'The draft changed. Check it before queueing.';
      const q = snap.state!.questions.find((s) => s.id === question?.id);
      const result = queue(draft, question, q?.version ?? 0, crypto.randomUUID());
      if (!result.draft) return result.error;
      const queued = result.draft.queued!;
      if (queued.item.kind === 'answer' && q?.state === 'answered') queued.item.follows = q.answer.itemId;
      if (await write(draft, [], queued)) return '';
      return (
        snap.storageError ||
        (snap.conflicts[draft.key]
          ? 'Resolve the conflicting edit before queueing.'
          : 'The draft changed. Check it before sending.')
      );
    },
    /** Saves a draft written elsewhere in the panel, ready to send. */
    async add(draft: Draft, question?: Question): Promise<string> {
      if (!writable() || draft.revision !== viewing) return 'This revision is read-only.';
      const version = snap.state!.questions.find((q) => q.id === question?.id)?.version ?? 0;
      const result = queue(draft, question, version, crypto.randomUUID());
      if (!result.draft) return result.error;
      if (await write(draft, [], result.draft.queued)) return '';
      return snap.storageError || 'It was not saved. Try again.';
    },
    revert(draft: Draft) {
      if (queueing.has(draft.key) || !draft.queued) return;
      const restored = revert(draft);
      void write({ ...restored, queued: draft.queued }, [], restored.queued);
    },
    unqueue(draft: Draft) {
      if (queueing.has(draft.key)) return;
      const { queued: _removed, ...rest } = draft;
      write(rest);
    },
    pick: (draft: Draft, pick: boolean) => write({ ...draft, pick }),
    discard(draft: Draft) {
      if (!writable() || queueing.has(draft.key) || draft.revision !== viewing) return;
      const record = snap.drafts[draft.key];
      const drafts = { ...snap.drafts };
      delete drafts[draft.key];
      set({ drafts });
      if (record) {
        const at = draftKey(draft.key, draft.revision);
        void enqueue(async () => {
          const result = await db.swap<Draft>(at, record.stamp, null);
          if (!result.ok) {
            set({ notice: 'The note changed in another tab and was kept.' });
            void loadLocal();
            return;
          }
          channel?.postMessage('changed');
        });
        sweep();
      }
      set({ adding: snap.adding.filter((a) => a.target !== draft.key) });
    },
    resolve(key: string, mine: boolean) {
      const theirs = snap.conflicts[key];
      if (!theirs || !writable() || writing.get(key)) return;
      const expected = conflictStamps.get(key);
      const current = snap.drafts[key]?.data;
      const message = snap.message;
      const at = key === 'message' ? messageKey() : draftKey(key);
      void enqueue(async () => {
        if (!session || snap.conflicts[key] !== theirs) return;
        if (mine) {
          const data = key === 'message' ? message : current;
          if (!data) return;
          const files = uniqueFiles([
            ...(data.files ?? []),
            ...(key === 'message' ? [] : (current?.queued?.fields.files ?? [])),
          ]);
          const result = await db.swap(
            at,
            expected,
            { stamp: crypto.randomUUID(), data },
            putsFor(files),
            files.map((f) => fileKey(f.digest)),
          );
          if (!result.ok) {
            const other = result.current?.data;
            conflict(
              key,
              result.current?.stamp,
              other && 'key' in other
                ? other
                : newDraft(key, current?.revision ?? 0, { note: other?.text ?? '', files: other?.files }),
            );
            return;
          }
          channel?.postMessage('changed');
        }
        if (writing.get(key)) return;
        const conflicts = { ...snap.conflicts };
        delete conflicts[key];
        conflictStamps.delete(key);
        set({ conflicts });
      }).then(loadLocal);
    },
    /** Carries a question answer forward explicitly; the old draft stays where it was. */
    copyForward(old: Draft) {
      if (snap.drafts[old.key])
        return set({ notice: 'This revision already has a draft for that question.' });
      const { queued: _queued, ...rest } = old;
      write({ ...rest, revision: snap.state!.revision, version: old.version + 1 });
    },
    message: (message: Pick<Message, 'text' | 'from' | 'to'>) => {
      if (writable() && !snap.preparing) writeMessage({ ...message, files: snap.message.files });
    },
    send,
    retry: () => {
      retries = 0;
      void attempt();
    },
    async abandon() {
      const pending = snap.pending;
      if (!pending || snap.delivery !== 'reconcile') return;
      await enqueue(async () => {
        if (!session || !isPending(pending.batchId)) return;
        const released = await db.release(
          pendingKey(pending.epoch),
          pending.batchId,
          keyOf('message', session.serviceId, review, pending.epoch, pending.revision),
        );
        if (released) channel?.postMessage('changed');
      });
      await loadLocal();
    },
    view(revision: number) {
      if (snap.storageError || Object.keys(snap.conflicts).length || snap.adding.length || snap.preparing) {
        set({
          notice: 'Finish saving, resolve conflicts or remove unfinished images before changing revisions.',
        });
        return;
      }
      viewing = revision;
      return chain.then(refresh);
    },
    async decide(command: Record<string, unknown>, notifyBinding?: string) {
      const state = snap.state;
      if (!session || !state) return;
      try {
        await api.call(session, 'decisions', {
          body: JSON.stringify({
            operationId: crypto.randomUUID(),
            epoch: state.epoch,
            revision: state.revision,
            digest: state.digest,
            ...command,
          }),
        });
      } catch (error) {
        set({ notice: error instanceof Error ? error.message : 'The decision was not saved.' });
        // A refused decision must not replace an earlier approval still waiting for pickup.
        if (error instanceof api.ApiError && error.status >= 400 && error.status < 500) return refresh();
      }
      if (command.kind === 'accept' && notifyBinding)
        approved = {
          question: String(command.question),
          revision: state.revision,
          epoch: state.epoch,
          binding: notifyBinding,
        };
      await refresh();
    },
    async history() {
      if (!session || !snap.state) return;
      const current = session;
      const through = snap.state.cursor;
      const entries: Entry[] = [];
      let after = 0;
      try {
        for (;;) {
          const page = (await (
            await api.call(current, `transcript?after=${after}&through=${through}&limit=100`)
          ).json()) as Transcript;
          if (session !== current || snap.state?.cursor !== through) return;
          entries.push(...page.entries);
          after = page.next;
          if (!page.more) break;
        }
        set({ entries });
      } catch (error) {
        set({ notice: error instanceof Error ? error.message : 'History is unavailable.' });
      }
    },
    async reconnect(confirmed: Offer) {
      const state = snap.state;
      if (!session || !state || !snap.online || snap.parked || snap.reconnect?.busy || snap.ending !== 'idle')
        return;
      const offer = pickupOffer(state);
      if (!offer || !sameOffer(offer, confirmed) || snap.reconnect?.offer.batchId === offer.batchId) return;
      const request: ReconnectRequest = {
        operationId: crypto.randomUUID(),
        epoch: offer.epoch,
        binding: offer.binding,
        batchId: offer.batchId,
        confirm: true,
      };
      const current = session;
      set({ reconnect: { offer, state: 'pending', busy: true } });
      let result: ReconnectResult['state'] = 'unknown';
      let refused = false;
      try {
        const response = await api.call(current, 'reconnect', { body: JSON.stringify(request) });
        const answer = (await response.json()) as ReconnectResult;
        if (
          answer.operationId === request.operationId &&
          ['pending', 'requested', 'unknown', 'unavailable'].includes(answer.state)
        )
          result = answer.state;
      } catch (error) {
        if (error instanceof api.ApiError && error.status === 401) return pair();
        refused = error instanceof api.ApiError && [400, 403, 409, 410, 422, 429].includes(error.status);
        if (refused && error instanceof Error) set({ notice: error.message });
      }
      await refresh();
      if (session === current)
        set({ reconnect: refused ? undefined : { offer, state: result, busy: false } });
    },
    blob: (digest: string) =>
      session ? api.blob(session, digest) : Promise.reject(new Error('Not signed in.')),
    check: () => void refresh(),
    notify: (notice: string) => set({ notice }),
  };

  function start() {
    const touch = () => {
      lastInput = Date.now();
      if (!stream) void resume();
    };
    const visibility = () => (document.visibilityState === 'visible' ? touch() : park());
    const inputs = ['pointerdown', 'keydown', 'wheel', 'touchstart'];
    inputs.forEach((type) => addEventListener(type, touch, { passive: true }));
    document.addEventListener('visibilitychange', visibility);
    addEventListener('pagehide', park);
    if (channel) channel.onmessage = () => void loadLocal();
    const stopSharing = shareSession(review, () => (snap.phase === 'ready' ? session : null));
    void (async () => {
      try {
        session = await api.signIn(review, grant);
      } catch (error) {
        set({ phase: 'pair', problem: error instanceof Error ? error.message : 'Sign-in failed.' });
        return;
      }
      await resume();
    })();
    return () => {
      inputs.forEach((type) => removeEventListener(type, touch));
      document.removeEventListener('visibilitychange', visibility);
      removeEventListener('pagehide', park);
      if (channel) channel.onmessage = null;
      stopSharing();
      park();
    };
  }

  return {
    start,
    actions,
    subscribe(fn: () => void) {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    get: () => snap,
  };
}
export type Controller = ReturnType<typeof createController>;
