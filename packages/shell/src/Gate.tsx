import { useEffect, useRef, useState } from 'react';
import { resumeMessage } from './outbox.tsx';

export function ProofsheetMark({ size = 24 }: { size?: number }) {
  return (
    <svg viewBox="0 0 64 64" width={size} height={size} role="img" aria-label="Proofsheet">
      <rect x="4" y="4" width="56" height="56" rx="14" fill="#171e3a" />
      <rect x="12" y="13" width="31" height="39" rx="4" fill="#fdfdfe" />
      <rect x="17" y="20" width="17" height="3.2" rx="1.6" fill="#c3cbd7" />
      <rect x="16" y="27.5" width="23" height="6.5" rx="2" fill="#d9e0fd" />
      <rect x="18" y="29.4" width="18" height="2.8" rx="1.4" fill="#2b40cf" />
      <rect x="17" y="38.5" width="19" height="3.2" rx="1.6" fill="#c3cbd7" />
      <rect x="17" y="44.5" width="12" height="3.2" rx="1.6" fill="#d8dee8" />
      <path
        d="M34 15h17a4 4 0 0 1 4 4v11a4 4 0 0 1-4 4h-7.5L38 39.5V34h-4a4 4 0 0 1-4-4V19a4 4 0 0 1 4-4z"
        fill="#2b40cf"
        stroke="#171e3a"
        strokeWidth="2.6"
        strokeLinejoin="round"
      />
      <rect x="36" y="21.5" width="13" height="2.6" rx="1.3" fill="#fdfdfe" />
      <rect x="36" y="26.5" width="8" height="2.6" rx="1.3" fill="#b7c6ff" />
      <circle cx="48.5" cy="27.8" r="2.2" fill="#f27a4b" />
    </svg>
  );
}

export function Gate({
  review,
  phase,
  problem,
  retry,
}: {
  review: string;
  phase: 'loading' | 'pair' | 'error';
  problem: string;
  retry: () => void;
}) {
  const [copied, setCopied] = useState<'prompt' | 'cmd' | null>(null);
  const [manualCopy, setManualCopy] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const copy = async (kind: 'prompt' | 'cmd', text: string) => {
    clearTimeout(timer.current);
    setCopied(null);
    setManualCopy('');
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      setManualCopy(text);
      return;
    }
    setCopied(kind);
    timer.current = setTimeout(() => setCopied(null), 1600);
  };

  const isPair = phase === 'pair';
  const isError = phase === 'error';
  const notSignedIn = isPair && /not signed in/i.test(problem);
  const stamp =
    phase === 'loading'
      ? 'Opening'
      : isError
        ? 'Host Offline'
        : notSignedIn
          ? 'Sign-In Needed'
          : 'Link Expired';
  const headline =
    phase === 'loading'
      ? 'Opening your review…'
      : isError
        ? 'Can’t reach the Proofsheet host right now.'
        : notSignedIn
          ? 'Sign in to open this review.'
          : 'This sign-in link timed out — your sheet is still waiting.';
  const detail = isPair
    ? 'Sign-in links work once and expire after 30 minutes. Ask your agent for a fresh link to pick up right where you left off.'
    : 'The local service may have stopped or your private connection paused. Retry here, or ask your agent to bring the host back up.';
  const command = isPair ? `proofsheet link --review ${review}` : `proofsheet resume --review ${review}`;
  const prompt = isPair
    ? `Issue a fresh Proofsheet sign-in link for review ${review}.`
    : resumeMessage(review);

  return (
    <main className="gate">
      <article className="gate-sheet">
        <svg className="gate-crop tl" viewBox="0 0 14 14" aria-hidden="true">
          <path d="M1 13V1h12" fill="none" stroke="currentColor" strokeWidth="1.2" />
        </svg>
        <svg className="gate-crop tr" viewBox="0 0 14 14" aria-hidden="true">
          <path d="M1 13V1h12" fill="none" stroke="currentColor" strokeWidth="1.2" />
        </svg>
        <svg className="gate-crop bl" viewBox="0 0 14 14" aria-hidden="true">
          <path d="M1 13V1h12" fill="none" stroke="currentColor" strokeWidth="1.2" />
        </svg>
        <svg className="gate-crop br" viewBox="0 0 14 14" aria-hidden="true">
          <path d="M1 13V1h12" fill="none" stroke="currentColor" strokeWidth="1.2" />
        </svg>

        <div className="gate-top">
          <span className="gate-brand">
            <ProofsheetMark size={24} />
            Proofsheet
          </span>
          <span className="gate-stamp" data-kind={phase}>
            {stamp}
          </span>
        </div>

        <h1>{headline}</h1>

        {phase === 'loading' ? (
          <p className="gate-lead" role="status">
            Verifying your session with the host…
          </p>
        ) : (
          <>
            <p className="gate-lead">
              {problem && (
                <>
                  <span role="alert">{problem}</span>{' '}
                </>
              )}
              {detail}
            </p>

            <div className="gate-actions">
              {isError && (
                <button type="button" className="btn gate-btn-primary" onClick={retry}>
                  <svg className="i" viewBox="0 0 16 16" aria-hidden="true">
                    <path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.5v2.8h-2.8" />
                  </svg>
                  Try again
                </button>
              )}
              <button
                type="button"
                className={isError ? 'btn alt gate-btn-secondary' : 'btn gate-btn-primary'}
                data-copied={copied === 'prompt' ? '1' : undefined}
                onClick={() => void copy('prompt', prompt)}
              >
                <svg className="i" viewBox="0 0 16 16" aria-hidden="true">
                  <path d="M2.5 3.5h11v8H6l-3.5 2.5v-10.5z" />
                </svg>
                {copied === 'prompt'
                  ? 'Copied to clipboard'
                  : isPair
                    ? 'Copy message for agent'
                    : 'Copy resume message'}
              </button>
            </div>

            <div className="gate-cmd-wrap">
              <span className="gate-cmd-label">Or run on the agent’s computer</span>
              <div className="gate-cmd">
                <code>{command}</code>
                <button
                  type="button"
                  className="gate-copy"
                  data-copied={copied === 'cmd' ? '1' : undefined}
                  onClick={() => void copy('cmd', command)}
                >
                  <svg className="i" viewBox="0 0 16 16" aria-hidden="true">
                    <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
                    <path d="M3.5 10.5H3a1.5 1.5 0 0 1-1.5-1.5V3A1.5 1.5 0 0 1 3 1.5h6A1.5 1.5 0 0 1 10.5 3v.5" />
                  </svg>
                  {copied === 'cmd' ? 'Copied' : 'Copy'}
                </button>
              </div>
            </div>

            {manualCopy && <p role="status">Copy manually: {manualCopy}</p>}
            <footer className="gate-foot">
              <span className="gate-safe">
                <svg className="i" viewBox="0 0 16 16" aria-hidden="true">
                  <path d="M3 8.5l3.2 3.2L13 4.8" />
                </svg>
                {isPair
                  ? 'Saved feedback and unsent drafts on this device are untouched.'
                  : 'Unsent drafts stay safely on this device until you reconnect.'}
              </span>
              <span className="gate-id">ID {review.slice(0, 8)}</span>
            </footer>
          </>
        )}
      </article>
    </main>
  );
}
