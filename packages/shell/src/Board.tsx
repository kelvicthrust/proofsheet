import '@excalidraw/excalidraw/index.css';
import './board.css';
// Editable whiteboard for one diagram block. Mount keyed by review, epoch, revision and block.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { Block, SaveBoard, Scene, State } from '../../contracts/src/index.ts';
import {
  convertMermaid,
  loadExcalidraw,
  previewMermaid,
  type ExcalidrawModule,
  type LocalLibraryItem,
} from './board/convert.ts';
import { createBoard, sourceDigest, summarize, type BoardElement, type SceneData } from './board/model.ts';

export type BoardProps = {
  state: State;
  block: Extract<Block, { kind: 'diagram' }>;
  load: () => Promise<Scene | null>;
  loadLibraries?: () => Promise<LocalLibraryItem[]>;
  save: (input: SaveBoard) => Promise<Scene>;
  queue: (scene: Scene, image: Blob, summary: string) => Promise<void>;
};

const text = (error: unknown) => (error instanceof Error ? error.message : 'The board operation failed.');
const ignore = () => {};

export default function Board({ state, block, load, loadLibraries, save, queue }: BoardProps) {
  const readOnly = state.closed !== 'open' || state.revision !== state.head;
  const latest = useRef({ load, loadLibraries, save, readOnly });
  latest.current = { load, loadLibraries, save, readOnly };
  const [libraryItems, setLibraryItems] = useState<LocalLibraryItem[]>([]);
  const [board] = useState(() =>
    createBoard({
      source: block.source,
      epoch: state.epoch,
      revision: state.revision,
      convert: async (src) => {
        const libs = (await latest.current.loadLibraries?.().catch(() => [])) ?? [];
        setLibraryItems(libs);
        return convertMermaid(src, libs);
      },
      readOnly: () => latest.current.readOnly,
      load: () => latest.current.load(),
      save: (input) => latest.current.save(input),
    }),
  );
  const snap = useSyncExternalStore(board.subscribe, board.get);
  const [mode, setMode] = useState<'svg' | 'board'>('svg');
  const [svgState, setSvgState] = useState<'idle' | 'loading' | 'ready' | 'failed'>('idle');
  const [svgError, setSvgError] = useState('');
  const [editor, setEditor] = useState<ExcalidrawModule>();
  const [preview, setPreview] = useState('');
  const [current, setCurrent] = useState('');
  const [full, setFull] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const root = useRef<HTMLDivElement>(null);

  // Render crisp Mermaid SVG first; only spin up Excalidraw immediately if an edited board already exists.
  useEffect(() => {
    let active = true;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        observer.disconnect();
        setSvgState('loading');
        void (async () => {
          const [savedResult, svgResult] = await Promise.allSettled([
            latest.current.load(),
            previewMermaid(block.source),
          ]);
          if (!active) return;
          if (svgResult.status === 'fulfilled') {
            setPreview(svgResult.value);
            setSvgState('ready');
          } else {
            setSvgError(text(svgResult.reason));
            setSvgState('failed');
          }
          if (savedResult.status === 'fulfilled' && savedResult.value?.edited) {
            setMode('board');
            void board.start();
          }
        })();
      },
      { rootMargin: '200px' },
    );
    observer.observe(root.current!);
    return () => {
      active = false;
      observer.disconnect();
    };
  }, [board, block.source]);

  useEffect(() => {
    const flush = () => void board.flush().catch(ignore);
    const leave = (e: BeforeUnloadEvent) => {
      if (board.dirty()) e.preventDefault();
    };
    addEventListener('pagehide', flush);
    addEventListener('beforeunload', leave);
    return () => {
      removeEventListener('pagehide', flush);
      removeEventListener('beforeunload', leave);
      flush();
    };
  }, [board]);

  useEffect(() => {
    void sourceDigest(block.source).then(setCurrent);
  }, [block.source]);

  const hasScene = snap.scene !== null;
  useEffect(() => {
    if (mode === 'board' && hasScene) loadExcalidraw().then(setEditor, (e) => setNotice(text(e)));
  }, [mode, hasScene]);

  const run = (task: () => Promise<unknown>) => async () => {
    setBusy(true);
    setNotice('');
    try {
      await task();
    } catch (e) {
      setNotice(text(e));
    } finally {
      setBusy(false);
    }
  };

  const openBoard = run(async () => {
    setMode('board');
    if (board.get().phase === 'idle' || board.get().phase === 'failed') {
      await board.start();
    }
    const mod = editor ?? (await loadExcalidraw());
    setEditor(mod);
    if (board.get().phase === 'ready' && !latest.current.readOnly) {
      await board.unlock();
    }
  });

  const send = run(async () => {
    const saved = await board.reviewed();
    const scene = saved.scene as unknown as SceneData;
    const mod = editor ?? (await loadExcalidraw());
    const image = await mod.exportToBlob({
      elements: scene.elements,
      files: scene.files,
      mimeType: 'image/png',
      appState: { exportBackground: true, viewBackgroundColor: scene.appState.viewBackgroundColor },
    });
    await queue(saved, image, summarize(block.alt.slice(0, 120), saved.version, board.opened(), scene));
    setNotice(`Queued version ${saved.version}. Later edits are not part of it.`);
  });

  const conflict = snap.save === 'conflict';
  const status =
    mode === 'svg'
      ? 'Diagram from source'
      : snap.save === 'saving'
        ? 'Saving…'
        : snap.save === 'dirty'
          ? 'Unsaved changes'
          : snap.save === 'failed' || conflict
            ? `Not saved. ${snap.problem}`
            : snap.saved && snap.saved.source === current
              ? `Saved on host, version ${snap.saved.version}`
              : snap.phase === 'ready'
                ? 'Whiteboard from diagram source'
                : '';

  return (
    <div
      ref={root}
      className={`board${full ? ' full' : ''}`}
      role="group"
      aria-label={`Diagram: ${block.alt}`}
    >
      {mode === 'svg' && (
        <>
          {(svgState === 'idle' || svgState === 'loading') && <p role="status">Rendering diagram…</p>}
          {svgState === 'failed' && <p role="alert">Could not render diagram. {svgError}</p>}
          {svgState === 'ready' && preview && (
            <>
              <div className="board-bar">
                <span role="status">{status}</span>
                <button type="button" className="btn alt" onClick={() => setFull(!full)}>
                  {full ? 'Exit full screen' : 'Full screen'}
                </button>
                {!readOnly && (
                  <button type="button" className="btn alt" disabled={busy} onClick={openBoard}>
                    Edit board
                  </button>
                )}
              </div>
              <div className="board-svg-wrap">
                <img className="board-svg" src={preview} alt={block.alt} />
              </div>
            </>
          )}
        </>
      )}

      {mode === 'board' && (
        <>
          {(snap.phase === 'idle' || snap.phase === 'loading') && (
            <p role="status">Loading the whiteboard…</p>
          )}
          {snap.phase === 'failed' && (
            <>
              <p role="alert">
                No editable board. {snap.problem}{' '}
                <button type="button" className="link" onClick={() => void board.start()}>
                  Retry
                </button>
              </p>
              {preview && (
                <div className="board-svg-wrap">
                  <img className="board-svg" src={preview} alt={block.alt} />
                </div>
              )}
            </>
          )}
          {snap.phase === 'choose' && (
            <div className="board-bar" role="alert">
              <span>
                The diagram source changed after this board was edited. The source stays authoritative.
              </span>
              {!readOnly && (
                <>
                  <button type="button" className="btn alt" disabled={busy} onClick={run(board.reconvert)}>
                    Reconvert from source
                  </button>
                  <button type="button" className="btn" disabled={busy} onClick={run(board.keep)}>
                    Keep my edits
                  </button>
                </>
              )}
            </div>
          )}
          {conflict && (
            <div className="board-bar" role="alert">
              <span>This board was saved elsewhere. Choose which version to keep.</span>
              <button type="button" className="btn alt" onClick={board.takeSaved}>
                Use the saved version
              </button>
              <button type="button" className="btn" disabled={busy} onClick={run(board.keepMine)}>
                Keep my version
              </button>
            </div>
          )}
          {snap.scene && (
            <>
              <div className="board-bar">
                <span role="status">{status}</span>
                {snap.save === 'failed' && (
                  <button type="button" className="link" onClick={run(board.flush)}>
                    Retry save
                  </button>
                )}
                {preview && !snap.editing && !snap.saved?.edited && (
                  <button type="button" className="btn alt" onClick={() => setMode('svg')}>
                    View diagram
                  </button>
                )}
                <button type="button" className="btn alt" onClick={() => setFull(!full)}>
                  {full ? 'Exit full screen' : 'Full screen'}
                </button>
                {!readOnly && snap.phase === 'ready' && (
                  <>
                    <button
                      type="button"
                      className="btn alt"
                      disabled={busy || !editor}
                      onClick={run(snap.editing ? board.lock : board.unlock)}
                    >
                      {snap.editing ? 'Done editing' : 'Edit board'}
                    </button>
                    <button
                      type="button"
                      className="btn"
                      disabled={busy || !editor || conflict}
                      onClick={send}
                    >
                      Queue feedback
                    </button>
                  </>
                )}
              </div>
              <div className="board-canvas">
                {editor ? (
                  <editor.Excalidraw
                    key={snap.generation}
                    initialData={{
                      elements: snap.scene.elements,
                      files: snap.scene.files,
                      appState: snap.scene.appState,
                      libraryItems: libraryItems.map((item) => ({
                        id: item.ref,
                        status: 'published',
                        name: item.name,
                        elements: item.elements,
                        created: 0,
                      })),
                      scrollToContent: true,
                    }}
                    viewModeEnabled={!snap.editing || readOnly}
                    onChange={(
                      elements: readonly BoardElement[],
                      appState: { viewBackgroundColor: string },
                      files: Record<string, unknown>,
                    ) =>
                      board.change({
                        type: 'excalidraw',
                        version: 2,
                        elements,
                        appState: { viewBackgroundColor: appState.viewBackgroundColor },
                        files,
                      })
                    }
                    onLinkOpen={(element: { link?: string | null }, event: Event) => {
                      event.preventDefault();
                      if (element.link && /^https?:\/\//i.test(element.link))
                        window.open(element.link, '_blank', 'noopener,noreferrer');
                    }}
                    UIOptions={{
                      canvasActions: {
                        loadScene: false,
                        saveToActiveFile: false,
                        export: false,
                        toggleTheme: false,
                      },
                      tools: { image: false },
                    }}
                    validateEmbeddable={false}
                    aiEnabled={false}
                    theme="light"
                  />
                ) : (
                  <p role="status">Loading the editor…</p>
                )}
              </div>
            </>
          )}
        </>
      )}
      {notice && <p role="status">{notice}</p>}
    </div>
  );
}
