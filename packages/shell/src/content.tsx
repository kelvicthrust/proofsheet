import { lazy, Suspense } from 'react';
// Typed blocks. Author text is only ever rendered as React text nodes.
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import type { Block, State } from '../../contracts/src/index.ts';
import type { Controller } from './controller.ts';
import type { Anchor } from './drafts.ts';
import { assemble, parsePick, standaloneTabDocument } from './preview.ts';

const Board = lazy(() => import('./Board.tsx'));
export type Target = { anchor: Anchor; where: string; quote: string };
export type Annotate = (target: Target) => void;

function inline(text: string): ReactNode[] {
  return text
    .split(
      /(`[^`\n]+`|\*\*[^*\n]+\*\*|(?<!\*)\*[^*\n]+\*(?!\*)|(?<!\w)_[^_\n]+_(?!\w)|\[[^\]\n]+\]\(https?:\/\/[^\s)]+\))/g,
    )
    .map((part, i) => {
      if (i % 2 === 0) return part;
      if (part.startsWith('`')) return <code key={i}>{part.slice(1, -1)}</code>;
      if (part.startsWith('**')) return <b key={i}>{part.slice(2, -2)}</b>;
      if ((part.startsWith('*') && part.endsWith('*')) || (part.startsWith('_') && part.endsWith('_')))
        return <em key={i}>{part.slice(1, -1)}</em>;
      const split = part.indexOf('](');
      return (
        <a key={i} href={part.slice(split + 2, -1)} target="_blank" rel="noreferrer noopener">
          {part.slice(1, split)}
        </a>
      );
    });
}

function linesWithBreaks(lines: string[]): ReactNode[] {
  return lines.flatMap((line, i) => (i === 0 ? inline(line) : [<br key={`br-${i}`} />, ...inline(line)]));
}

export function Markdown({ source }: { source: string }) {
  return source.split(/(```[\s\S]*?```)/g).flatMap((chunk, i) => {
    if (i % 2)
      return [
        <pre key={i} tabIndex={0}>
          <code>{chunk.slice(3, -3).replace(/^[^\n]*\n/, '')}</code>
        </pre>,
      ];
    return chunk
      .split(/\n{2,}/)
      .filter((p) => p.trim())
      .map((para, j) => {
        const lines = para.split('\n');
        if (lines.length === 1 && /^#{1,3}\s+/.test(lines[0]!)) {
          return (
            <p key={`${i}-${j}`}>
              <b>{inline(lines[0]!.replace(/^#{1,3}\s+/, ''))}</b>
            </p>
          );
        }
        if (lines.every((l) => /^\s*[-*] /.test(l)))
          return (
            <ul className="md-list" key={`${i}-${j}`}>
              {lines.map((l, k) => (
                <li key={k}>{inline(l.replace(/^\s*[-*] /, ''))}</li>
              ))}
            </ul>
          );
        if (lines.every((l) => /^\s*\d+\.\s+/.test(l)))
          return (
            <ol className="md-list" key={`${i}-${j}`}>
              {lines.map((l, k) => (
                <li key={k}>{inline(l.replace(/^\s*\d+\.\s+/, ''))}</li>
              ))}
            </ol>
          );
        return <p key={`${i}-${j}`}>{linesWithBreaks(lines)}</p>;
      });
  });
}

function useBlob(controller: Controller, digest: string | undefined) {
  const [result, setResult] = useState<{ bytes?: ArrayBuffer; error?: string }>({});
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    setResult({});
    if (!digest) setResult({ error: 'The host did not provide this file.' });
    else
      controller.actions.blob(digest).then(
        (bytes) => live && setResult({ bytes }),
        (e: Error) => live && setResult({ error: e.message }),
      );
    return () => {
      live = false;
    };
  }, [controller, digest, attempt]);
  return { ...result, retry: () => setAttempt((n) => n + 1) };
}

const viewport = (): [number, number] => [
  Math.max(1, Math.round(innerWidth)),
  Math.max(1, Math.round(innerHeight)),
];
const clamp = (n: number) => Math.min(1, Math.max(0, n));

function Figure({
  controller,
  state,
  block,
  asset,
  alt,
  caption,
  annotating,
  annotate,
  wide: forceWide,
}: {
  controller: Controller;
  state: State;
  block: string;
  asset: string;
  alt: string;
  caption: string;
  annotating: boolean;
  annotate: Annotate;
  wide?: boolean;
}) {
  const { bytes, error, retry } = useBlob(controller, state.blobs[asset]);
  const [url, setUrl] = useState('');
  const [zoom, setZoom] = useState(1);
  const [autoWide, setAutoWide] = useState(false);
  const start = useRef<[number, number] | null>(null);
  const type = state.packet.assets.find((a) => a.id === asset)?.mediaType ?? 'application/octet-stream';
  useEffect(() => {
    if (!bytes) return;
    const next = URL.createObjectURL(new Blob([bytes], { type }));
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [bytes, type]);
  const at = (e: PointerEvent<HTMLDivElement>): [number, number] => {
    const r = e.currentTarget.getBoundingClientRect();
    return [clamp((e.clientX - r.left) / r.width), clamp((e.clientY - r.top) / r.height)];
  };
  const region = (bounds: [number, number, number, number]) =>
    annotate({
      anchor: { block, kind: 'region', bounds, viewport: viewport() } as Anchor,
      where: `${bounds[2] ? 'Area' : 'Point'} on ${caption}`,
      quote: '',
    });
  return (
    <figure className={`fig${forceWide || autoWide ? ' wide' : ''}`}>
      <div className={`canvas${zoom > 1 ? ' zoomed' : ''}`}>
        {url && type.startsWith('image/') ? (
          <div
            className="shot"
            style={{ width: `${zoom * 100}%` }}
            tabIndex={annotating ? 0 : undefined}
            aria-label={annotating ? `${alt}. Press Enter to note the centre.` : undefined}
            onPointerDown={(e) => {
              if (annotating) start.current = at(e);
            }}
            onPointerUp={(e) => {
              const a = start.current;
              start.current = null;
              if (!a || !annotating) return;
              const b = at(e);
              const w = Math.abs(a[0] - b[0]);
              const h = Math.abs(a[1] - b[1]);
              region(
                w > 0.012 && h > 0.012
                  ? [Math.min(a[0], b[0]), Math.min(a[1], b[1]), w, h]
                  : [b[0], b[1], 0, 0],
              );
            }}
            onKeyDown={(e: KeyboardEvent) => {
              if (annotating && e.key === 'Enter') {
                e.preventDefault();
                region([0.5, 0.5, 0, 0]);
              }
            }}
          >
            <img
              src={url}
              alt={alt}
              draggable={false}
              onLoad={(e) => {
                const img = e.currentTarget;
                if (img.naturalWidth >= 800) setAutoWide(true);
              }}
            />
          </div>
        ) : url && type.startsWith('video/') ? (
          <video className="media" src={url} controls aria-label={alt} />
        ) : url && type.startsWith('audio/') ? (
          <audio className="media" src={url} controls aria-label={alt} />
        ) : (
          <div className="shot missing">
            {error ? (
              <p>
                {alt}. {error}{' '}
                <button type="button" className="link" onClick={retry}>
                  Retry
                </button>
              </p>
            ) : url ? (
              alt
            ) : (
              'Loading…'
            )}
          </div>
        )}
      </div>
      <figcaption>
        <span>{caption}</span>
        {type.startsWith('image/') && (
          <span className="zoom">
            <button
              type="button"
              aria-label="Zoom out"
              disabled={zoom <= 1}
              onClick={() => setZoom(zoom - 1)}
            >
              −
            </button>
            <button type="button" className="pct" onClick={() => setZoom(1)}>
              {zoom === 1 ? 'Fit' : `${zoom * 100}%`}
            </button>
            <button type="button" aria-label="Zoom in" disabled={zoom >= 5} onClick={() => setZoom(zoom + 1)}>
              +
            </button>
          </span>
        )}
      </figcaption>
    </figure>
  );
}

let mounts = 0;
export function Preview({
  controller,
  state,
  block,
  annotating,
  annotate,
}: {
  controller: Controller;
  state: State;
  block: Extract<Block, { kind: 'preview' }>;
  annotating: boolean;
  annotate: Annotate;
}) {
  const { bytes, error, retry } = useBlob(controller, state.blobs[block.asset]);
  const [doc, setDoc] = useState<{ html: string; generation: number }>();
  const [lost, setLost] = useState(false);
  const [regionMode, setRegionMode] = useState(false);
  const regionStart = useRef<[number, number] | null>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const port = useRef<MessagePort | null>(null);
  const loads = useRef(0);
  const latest = useRef({ annotating, annotate });
  latest.current = { annotating, annotate };
  const useRegionOverlay = annotating && (lost || regionMode);
  useEffect(() => {
    if (!annotating) setRegionMode(false);
  }, [annotating]);
  const reload = () => {
    if (!bytes) return retry();
    port.current?.close();
    port.current = null;
    loads.current = 0;
    setLost(false);
    setDoc({ html: assemble(new TextDecoder().decode(bytes)), generation: ++mounts });
  };
  useEffect(() => {
    if (bytes) reload();
    return () => {
      port.current?.close();
      port.current = null;
    };
  }, [bytes]);
  useEffect(() => {
    if (doc)
      port.current?.postMessage({
        type: 'mode',
        generation: doc.generation,
        active: annotating && !regionMode,
      });
  }, [annotating, regionMode, doc]);
  const connect = () => {
    if (!doc) return;
    port.current?.close();
    port.current = null;
    if (++loads.current > 1) return setLost(true);
    const channel = new MessageChannel();
    let ready = false;
    channel.port1.onmessage = (e) => {
      if (port.current !== channel.port1 || !frame.current) return;
      if (
        !ready &&
        e.data?.type === 'ready' &&
        e.data.generation === doc.generation &&
        Object.keys(e.data).length === 2
      ) {
        ready = true;
        channel.port1.postMessage({
          type: 'mode',
          generation: doc.generation,
          active: latest.current.annotating,
        });
        return;
      }
      const pick = ready && latest.current.annotating ? parsePick(e.data, doc.generation) : null;
      if (pick)
        latest.current.annotate({
          anchor: { block: block.id, kind: 'element', frame: block.id, ...pick } as Anchor,
          where: `${pick.key ?? 'Element'} in ${block.title}`,
          quote: pick.quote ?? '',
        });
    };
    port.current = channel.port1;
    // The sandboxed origin is opaque, so "*" is the only addressable target. Only a port crosses.
    frame.current?.contentWindow?.postMessage({ type: 'init', generation: doc.generation }, '*', [
      channel.port2,
    ]);
  };
  const openNewTab = () => {
    if (!bytes) return;
    const html = standaloneTabDocument(block.title, new TextDecoder().decode(bytes));
    const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
    window.open(url, '_blank', 'noopener,noreferrer');
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };
  return (
    <div className="preview">
      <p className="preview-h">
        <b>{block.title}</b>
        {bytes && (
          <button type="button" className="link" data-action="open-preview-tab" onClick={openNewTab}>
            Open in new tab
          </button>
        )}
        <button type="button" className="link" onClick={reload}>
          Reload preview
        </button>
        {annotating && (
          <>
            <button
              type="button"
              className="link"
              aria-pressed={regionMode}
              onClick={() => setRegionMode((v) => !v)}
            >
              {regionMode ? 'Pick element instead' : 'Mark pixel region'}
            </button>
            <button
              type="button"
              className="link"
              onClick={() =>
                annotate({
                  anchor: { block: block.id, kind: 'block' } as Anchor,
                  where: block.title,
                  quote: '',
                })
              }
            >
              Note on whole preview
            </button>
          </>
        )}
      </p>
      {lost && (
        <p role="alert">
          The preview navigated away, so element picking is off. Reload it, or mark a pixel region.
        </p>
      )}
      {error && (
        <p role="alert">
          {error}{' '}
          <button type="button" className="link" onClick={retry}>
            Retry
          </button>
        </p>
      )}
      <div className="frame">
        {doc && (
          <iframe
            key={doc.generation}
            ref={frame}
            title={block.title}
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            srcDoc={doc.html}
            onLoad={connect}
          />
        )}
        {useRegionOverlay && (
          <div
            className="region-overlay"
            role="application"
            tabIndex={0}
            aria-label={`Mark a point or drag an area on ${block.title}`}
            onPointerDown={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              regionStart.current = [
                clamp((e.clientX - r.left) / r.width),
                clamp((e.clientY - r.top) / r.height),
              ];
            }}
            onPointerUp={(e) => {
              const a = regionStart.current;
              regionStart.current = null;
              if (!a) return;
              const r = e.currentTarget.getBoundingClientRect();
              const b: [number, number] = [
                clamp((e.clientX - r.left) / r.width),
                clamp((e.clientY - r.top) / r.height),
              ];
              const w = Math.abs(a[0] - b[0]);
              const h = Math.abs(a[1] - b[1]);
              const bounds: [number, number, number, number] =
                w > 0.012 && h > 0.012
                  ? [Math.min(a[0], b[0]), Math.min(a[1], b[1]), w, h]
                  : [b[0], b[1], 0, 0];
              annotate({
                anchor: {
                  block: block.id,
                  kind: 'region',
                  frame: block.id,
                  bounds,
                  viewport: viewport(),
                } as Anchor,
                where: `${bounds[2] ? 'Pixel area' : 'Pixel point'} on ${block.title}`,
                quote: '',
              });
            }}
          />
        )}
      </div>
    </div>
  );
}

function Slides({
  pages,
  ...rest
}: {
  pages: Extract<Block, { kind: 'slides' }>['pages'];
  controller: Controller;
  state: State;
  block: string;
  annotating: boolean;
  annotate: Annotate;
}) {
  const [index, setIndex] = useState(0);
  const page = pages[Math.min(index, pages.length - 1)]!;
  return (
    <section aria-label="Slides">
      <h3>{page.title}</h3>
      <Markdown source={page.body} />
      <Figure key={page.id} {...rest} asset={page.asset} alt={page.title} caption={page.title} />
      <p className="pager">
        <button type="button" className="btn alt" disabled={index === 0} onClick={() => setIndex(index - 1)}>
          Previous
        </button>
        <span>
          {index + 1} of {pages.length}
        </span>
        <button
          type="button"
          className="btn alt"
          disabled={index >= pages.length - 1}
          onClick={() => setIndex(index + 1)}
        >
          Next
        </button>
      </p>
    </section>
  );
}

export function BlockView({
  controller,
  state,
  block,
  annotating,
  annotate,
  tag,
  openPreview,
}: {
  controller: Controller;
  state: State;
  block: Block;
  annotating: boolean;
  annotate: Annotate;
  tag: ReactNode;
  openPreview: (id: string) => void;
}) {
  const change = state.packet.changes.find((c) => c.block === block.id);
  const mark = (
    <>
      {change && (
        <span className="new" title={change.summary}>
          Changed
        </span>
      )}
      {tag}
    </>
  );
  const shared = { controller, state, block: block.id, annotating, annotate };
  let body: ReactNode;
  switch (block.kind) {
    case 'heading': {
      const H = `h${block.level}` as 'h2';
      body = (
        <H>
          {block.title}
          {mark}
        </H>
      );
      break;
    }
    case 'prose':
      body = (
        <>
          <Markdown source={block.markdown} />
          {mark}
        </>
      );
      break;
    case 'list': {
      const L = block.ordered ? 'ol' : 'ul';
      body = (
        <>
          <L className="md-list">
            {block.items.map((t, i) => (
              <li key={i}>{inline(t)}</li>
            ))}
          </L>
          {mark}
        </>
      );
      break;
    }
    case 'steps':
      body = (
        <>
          <ol className="md-list">
            {block.items.map((t, i) => (
              <li key={i}>{inline(t)}</li>
            ))}
          </ol>
          {mark}
        </>
      );
      break;
    case 'decision':
      body = (
        <>
          <p>
            <b>{block.title}</b> · {block.status}
            {mark}
          </p>
          <Markdown source={block.body} />
        </>
      );
      break;
    case 'table':
    case 'comparison':
      body = (
        <table>
          <caption>
            {block.caption}
            {mark}
          </caption>
          <thead>
            <tr>
              {block.columns.map((c, i) => (
                <th key={i} scope="col">
                  {c}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {block.rows.map((row) => (
              <tr key={row.id}>
                {row.cells.map((cell, i) => (
                  <td
                    key={i}
                    data-l={block.columns[i]}
                    tabIndex={annotating ? 0 : undefined}
                    data-row={row.id}
                    data-column={i + 1}
                  >
                    {inline(cell)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      );
      break;
    case 'code':
    case 'diff':
      body = (
        <figure className="fig">
          <figcaption>
            <span>{block.language}</span>
            {mark}
          </figcaption>
          <pre tabIndex={0}>
            <code>
              {block.kind === 'diff'
                ? block.body.split('\n').map((l, i) => (
                    <span
                      key={i}
                      className={l.startsWith('+') ? 'add' : l.startsWith('-') ? 'del' : undefined}
                    >
                      {l + '\n'}
                    </span>
                  ))
                : block.body}
            </code>
          </pre>
        </figure>
      );
      break;
    case 'media':
      body = (
        <>
          <Figure {...shared} asset={block.asset} alt={block.alt} caption={block.caption} />
          {mark}
        </>
      );
      break;
    case 'diagram':
      body = (
        <figure className="fig wide">
          {block.fallback && (
            <Figure {...shared} asset={block.fallback} alt={block.alt} caption={block.alt} />
          )}
          <Suspense fallback={<p>Loading diagram…</p>}>
            <Board
              key={state.review + ':' + state.epoch + ':' + state.revision + ':' + block.id}
              state={state}
              block={block}
              load={() => controller.actions.loadBoard(block.id, state.revision)}
              loadLibraries={() => controller.actions.loadLibraries()}
              save={(input) => controller.actions.saveBoard(block.id, input)}
              queue={(scene, image, summary) =>
                controller.actions.queueBoard(block.id, state.revision, scene, image, summary)
              }
            />
          </Suspense>
          <details className="more">
            <summary>Diagram source: {block.alt}</summary>
            <div className="more-b">
              <pre tabIndex={0}>
                <code>{block.source}</code>
              </pre>
            </div>
          </details>
          {mark}
        </figure>
      );
      break;
    case 'slides':
      body = (
        <>
          <Slides {...shared} pages={block.pages} />
          {mark}
        </>
      );
      break;
    case 'preview':
      body = (
        <p>
          <button type="button" className="btn alt" onClick={() => openPreview(block.id)}>
            Open prototype: {block.title}
          </button>
          {mark}
        </p>
      );
      break;
  }
  return (
    <div id={`block-${block.id}`} data-block={block.id} className="block" tabIndex={annotating ? 0 : -1}>
      {body}
    </div>
  );
}

/** One-based Unicode scalar offsets within the block's rendered text, end exclusive. */
export function rangeTarget(range: Range): Target | null {
  const element = (node: Node) =>
    (node instanceof Element ? node : node.parentElement)?.closest<HTMLElement>('[data-block]');
  const block = element(range.startContainer);
  if (!block || block !== element(range.endContainer) || !range.toString().trim()) return null;
  const before = document.createRange();
  before.selectNodeContents(block);
  before.setEnd(range.startContainer, range.startOffset);
  // Question labels and revision badges can change without changing the passage.
  const chrome = 'button.tag, button.pin, span.new';
  const text = (part: Range) => {
    const fragment = part.cloneContents();
    fragment.querySelectorAll(chrome).forEach((node) => node.remove());
    return fragment.textContent ?? '';
  };
  if (
    [range.startContainer, range.endContainer].some((node) =>
      (node instanceof Element ? node : node.parentElement)?.closest(chrome),
    )
  )
    return null;
  const rest = document.createRange();
  rest.selectNodeContents(block);
  rest.setStart(range.endContainer, range.endOffset);
  const quote = text(range);
  if (!quote.trim()) return null;
  const prefix = text(before);
  const start = [...prefix].length + 1;
  const context = {
    before: [...prefix].slice(-60).join(''),
    after: [...text(rest)].slice(0, 60).join(''),
  };
  return {
    anchor: {
      block: block.dataset.block!,
      kind: 'range',
      start,
      end: start + [...quote].length,
      quote,
      ...(context.before ? { before: context.before } : {}),
      ...(context.after ? { after: context.after } : {}),
    } as Anchor,
    where: 'Selected text',
    quote,
  };
}
