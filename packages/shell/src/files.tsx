// Picker, drop, paste and thumbnails, shared by every editor and the Outbox message.
import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent } from 'react';
import { ACCEPT, type FileRef } from './attachments.ts';
import type { Controller, Snapshot } from './controller.ts';
import type { Draft } from './drafts.ts';

const size = (bytes: number) =>
  bytes < 1024 * 1024
    ? `${Math.max(1, Math.round(bytes / 1024))} KB`
    : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

/** Spread on the area that accepts images. Text paste and text drag behave as usual. */
export function imageTarget(controller: Controller, draft: Draft | undefined, disabled: boolean) {
  const take = (files: FileList, e: { preventDefault(): void; stopPropagation(): void }) => {
    if (!files.length) return;
    e.preventDefault();
    e.stopPropagation();
    if (!disabled) controller.actions.attach([...files], draft);
  };
  return {
    onPaste: (e: ClipboardEvent) => take(e.clipboardData.files, e),
    onDrop: (e: DragEvent) => take(e.dataTransfer.files, e),
    onDragOver: (e: DragEvent) => {
      if (e.dataTransfer.types.includes('Files')) e.preventDefault();
    },
  };
}

export function Thumb({
  controller,
  digest,
  mediaType,
  name,
}: {
  controller: Controller;
  digest: string;
  mediaType?: string;
  name: string;
}) {
  const [url, setUrl] = useState('');
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    let made = '';
    setFailed(false);
    setUrl('');
    controller.actions.image(digest).then(
      (bytes) => {
        if (live)
          setUrl((made = URL.createObjectURL(new Blob([bytes], mediaType ? { type: mediaType } : {}))));
      },
      () => live && setFailed(true),
    );
    return () => {
      live = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [controller, digest, mediaType, attempt]);
  if (failed)
    return (
      <button type="button" className="link" onClick={() => setAttempt((n) => n + 1)}>
        Preview unavailable. Retry
      </button>
    );
  return url ? (
    <img className="thumb" src={url} alt={name} onError={() => setFailed(true)} />
  ) : (
    <span className="thumb" />
  );
}

export function AttachButton({ controller, draft }: { controller: Controller; draft?: Draft }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <button type="button" className="link" onClick={() => input.current?.click()}>
        Attach image
      </button>
      <input
        ref={input}
        type="file"
        accept={ACCEPT}
        multiple
        hidden
        onChange={(e) => {
          controller.actions.attach([...(e.target.files ?? [])], draft);
          e.target.value = '';
        }}
      />
    </>
  );
}

export function Attachments({
  controller,
  snap,
  draft,
  files,
  readOnly,
  buttonElsewhere,
}: {
  controller: Controller;
  snap: Snapshot;
  draft?: Draft;
  files: FileRef[];
  readOnly: boolean;
  buttonElsewhere?: boolean;
}) {
  const adding = snap.adding.filter((a) => a.target === (draft?.key ?? 'message'));
  return (
    <div className="files">
      {(files.length > 0 || adding.length > 0) && (
        <ul>
          {files.map((f) => (
            <li key={f.digest}>
              <Thumb controller={controller} digest={f.digest} mediaType={f.mediaType} name={f.name} />
              <span>
                {f.name}
                <small>{size(f.size)}</small>
              </span>
              {!readOnly && (
                <button
                  type="button"
                  className="link"
                  aria-label={`Remove ${f.name}`}
                  onClick={() => controller.actions.detach(f.digest, draft)}
                >
                  Remove
                </button>
              )}
            </li>
          ))}
          {adding.map((a) => (
            <li key={a.id}>
              <span className="thumb" />
              <span>
                {a.name}
                {a.error ? (
                  <small className="bad" role="alert">
                    {a.error}
                  </small>
                ) : (
                  <small role="status">Adding…</small>
                )}
              </span>
              {a.error && !readOnly && (
                <button
                  type="button"
                  className="link"
                  onClick={() => controller.actions.retryImage(a.id, draft)}
                >
                  Retry
                </button>
              )}
              <button
                type="button"
                className="link"
                aria-label={`Remove ${a.name}`}
                onClick={() => controller.actions.dismissImage(a.id)}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      {!readOnly && !buttonElsewhere && <AttachButton controller={controller} draft={draft} />}
      {files.length > 0 && !readOnly && (
        <p>Stays on this device until you send. Check images for private information.</p>
      )}
    </div>
  );
}
