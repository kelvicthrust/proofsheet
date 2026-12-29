// Board session state: what to show, when to persist and how to reconcile. No DOM or libraries.
import type { SaveBoard, Scene } from '../../../contracts/src/index.ts';

export type BoardElement = Record<string, unknown> & { id: string; type: string };
export type SceneData = {
  type: 'excalidraw';
  version: 2;
  elements: readonly BoardElement[];
  appState: { viewBackgroundColor: string };
  files: Record<string, unknown>;
};

export type BoardSnapshot = {
  phase: 'idle' | 'loading' | 'choose' | 'ready' | 'failed';
  save: 'clean' | 'dirty' | 'saving' | 'failed' | 'conflict';
  editing: boolean;
  scene: SceneData | null;
  /** Changes only when the editor must be remounted with a replacement scene. */
  generation: number;
  saved: Scene | null;
  problem: string;
};

export type BoardOptions = {
  source: string;
  epoch: number;
  revision: number;
  readOnly: () => boolean;
  load: () => Promise<Scene | null>;
  save: (input: SaveBoard) => Promise<Scene>;
  convert: (source: string) => Promise<SceneData>;
  delay?: number;
};

/** Matches the host: SHA-256 of the source as a canonical JSON string. */
export async function sourceDigest(source: string): Promise<string> {
  const hash = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(source))),
  );
  return Array.from(hash, (b) => b.toString(16).padStart(2, '0')).join('');
}

const live = (scene: SceneData) => scene.elements.filter((e) => e.isDeleted !== true);
// Selection, scroll and zoom also raise editor changes; only element revisions count.
const print = (scene: SceneData) =>
  JSON.stringify([
    scene.appState.viewBackgroundColor,
    live(scene).map((e) => [e.id, e.version, e.versionNonce]),
  ]);
const message = (error: unknown) => (error instanceof Error ? error.message : 'The board operation failed.');
const statusOf = (error: unknown) => (error as { status?: number } | null)?.status;

export function createBoard(options: BoardOptions) {
  let snapshot: BoardSnapshot = {
    phase: 'idle',
    save: 'clean',
    editing: false,
    scene: null,
    generation: 0,
    saved: null,
    problem: '',
  };
  const listeners = new Set<() => void>();
  let digest = '';
  let shown = '';
  let settled = false;
  let opened: SceneData | null = null;
  let pending: SceneData | null = null;
  // An unconfirmed write is replayed with the same ID and bytes.
  let attempt: SaveBoard | null = null;
  let remote: Scene | null = null;
  let chain: Promise<unknown> = Promise.resolve();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const set = (patch: Partial<BoardSnapshot>) => {
    snapshot = { ...snapshot, ...patch };
    for (const listener of listeners) listener();
  };
  const show = (scene: SceneData) => {
    shown = print(scene);
    settled = false;
    set({ scene, generation: snapshot.generation + 1, editing: false });
  };
  const stale = () => !snapshot.saved || snapshot.saved.source !== digest;

  async function drain() {
    if (remote) throw new Error('Resolve the save conflict first.');
    while (attempt || pending) {
      if (options.readOnly()) {
        const problem = 'This review is read-only. The change was not saved.';
        set({ save: 'failed', problem });
        throw new Error(problem);
      }
      if (!attempt) {
        attempt = {
          operationId: crypto.randomUUID(),
          epoch: options.epoch,
          revision: options.revision,
          base: {
            source: digest,
            version: snapshot.saved?.version ?? 0,
            scene: pending as unknown as Record<string, unknown>,
          },
        };
        pending = null;
      }
      const sent: SaveBoard = attempt;
      set({ save: 'saving', problem: '' });
      try {
        const saved = await options.save(sent);
        attempt = null;
        set({ saved });
      } catch (error) {
        const status = statusOf(error);
        // A definite rejection releases the operation; an unknown result keeps it.
        if (status === 409 || status === 413 || status === 422) {
          attempt = null;
          pending ??= sent.base.scene as unknown as SceneData;
        }
        if (status === 409) {
          const latest = await options.load().catch(() => null);
          if (latest && latest.version !== sent.base.version) {
            remote = latest;
            set({ save: 'conflict', problem: 'This board was saved elsewhere.' });
            throw error;
          }
        }
        set({ save: 'failed', problem: message(error) });
        throw error;
      }
    }
    set({ save: 'clean' });
  }

  function flush(): Promise<void> {
    clearTimeout(timer);
    const next = chain.then(drain);
    chain = next.catch(() => {});
    return next;
  }
  /** Saves the shown scene when the host has none for this source. */
  function persist() {
    if (stale() && !attempt && !pending) pending = snapshot.scene;
    return flush();
  }

  async function start() {
    if (snapshot.phase === 'loading') return;
    set({ phase: 'loading', problem: '' });
    try {
      digest = await sourceDigest(options.source);
      const saved = await options.load();
      set({ saved });
      const changed = saved !== null && saved.source !== digest;
      const scene =
        saved && (!changed || saved.edited)
          ? (saved.scene as unknown as SceneData)
          : await options.convert(options.source);
      opened = scene;
      show(scene);
      set({ phase: changed && saved.edited ? 'choose' : 'ready' });
    } catch (error) {
      set({ phase: 'failed', problem: message(error) });
    }
  }

  return {
    get: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    start,
    opened: () => opened,
    dirty: () => Boolean(attempt || pending),
    flush,

    /** The input changed under an edited board: carry the edits to the new source. */
    async keep() {
      if (snapshot.phase !== 'choose' || options.readOnly()) return;
      pending = snapshot.scene;
      set({ phase: 'ready' });
      await flush();
    },
    async reconvert() {
      if (snapshot.phase !== 'choose' || options.readOnly()) return;
      try {
        const scene = await options.convert(options.source);
        opened = scene;
        show(scene);
        pending = scene;
        set({ phase: 'ready' });
      } catch (error) {
        set({ problem: message(error) });
        throw error;
      }
      await flush();
    },

    async unlock() {
      if (snapshot.phase !== 'ready' || options.readOnly()) return;
      // Persist the generated baseline first, so the host can tell later edits apart.
      await persist();
      set({ editing: true });
    },
    async lock() {
      set({ editing: false });
      await flush();
    },
    change(scene: SceneData) {
      // A mounting editor reports an empty canvas before its initial data arrives.
      if (!settled && !live(scene).length && snapshot.scene && live(snapshot.scene).length) return;
      settled = true;
      const next = print(scene);
      if (!snapshot.editing || options.readOnly()) {
        shown = next;
        return;
      }
      if (next === shown) return;
      shown = next;
      pending = {
        type: 'excalidraw',
        version: 2,
        elements: live(scene),
        appState: { viewBackgroundColor: scene.appState.viewBackgroundColor },
        files: scene.files,
      };
      set({ scene: pending, save: remote ? 'conflict' : 'dirty' });
      if (remote) return;
      clearTimeout(timer);
      timer = setTimeout(() => void flush().catch(() => {}), options.delay ?? 800);
    },

    async keepMine() {
      if (!remote) return;
      pending ??= snapshot.scene;
      set({ saved: remote, save: 'dirty', problem: '' });
      remote = null;
      await flush();
    },
    takeSaved() {
      if (!remote) return;
      const theirs = remote;
      remote = null;
      pending = null;
      set({ saved: theirs, save: 'clean', problem: '' });
      show(theirs.scene as unknown as SceneData);
    },

    /** The persisted version that feedback must reference. */
    async reviewed(): Promise<Scene> {
      if (snapshot.phase !== 'ready' || options.readOnly())
        throw new Error('This board cannot be sent right now.');
      await persist();
      return snapshot.saved!;
    },
  };
}

const lineLimit = 50;
const lineLength = 300;
const clip = (text: string) => [...text.replace(/\s+/g, ' ')].slice(0, lineLength).join('');

/** Bounded plain-text account of a reviewed scene against the one first opened. */
export function summarize(
  title: string,
  version: number,
  before: SceneData | null,
  after: SceneData,
): string {
  const was = new Map((before ? live(before) : []).map((e) => [e.id, e]));
  const now = live(after);
  const name = (element: BoardElement) => {
    const text =
      typeof element.text === 'string' ? element.text : now.find((e) => e.containerId === element.id)?.text;
    return typeof text === 'string' && text ? `${element.type} “${text}”` : `${element.type} ${element.id}`;
  };
  const changes: string[] = [];
  for (const element of now) {
    const old = was.get(element.id);
    was.delete(element.id);
    if (!old) changes.push(`Added ${name(element)}`);
    else if (old.text !== element.text)
      changes.push(`Relabelled “${String(old.text)}” to “${String(element.text)}”`);
    else if (old.x !== element.x || old.y !== element.y) changes.push(`Moved ${name(element)}`);
    else if (old.version !== element.version) changes.push(`Changed ${name(element)}`);
  }
  for (const element of was.values()) changes.push(`Removed ${name(element)}`);
  const lines = [
    `Board “${title}”, saved version ${version}.`,
    ...(changes.length ? changes : ['No element changes since it was opened.']),
  ];
  if (lines.length > lineLimit)
    lines.splice(lineLimit - 1, Infinity, `${lines.length - lineLimit + 1} more changes are not listed.`);
  return lines.map(clip).join('\n');
}
