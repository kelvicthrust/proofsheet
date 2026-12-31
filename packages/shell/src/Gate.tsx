import { useEffect, useRef, useState } from 'react';
import { resumeMessage } from './messages.tsx';

export function ProofsheetMark({ size = 24 }: { size?: number }) {
  return (
    <svg viewBox="0 0 64 64" width={size} height={size} role="img" aria-label="Proofsheet" fill="none">
      <rect x="6" y="7" width="38" height="49" rx="6" fill="#fdfdfe" stroke="#596580" strokeWidth="2.4" />
      <rect x="13" y="16" width="18" height="3.6" rx="1.8" fill="#b8c2d1" />
      <rect x="12" y="25" width="26" height="8" rx="2.4" fill="#d9e0fd" />
      <rect x="14.5" y="27.3" width="21" height="3.4" rx="1.7" fill="#2b40cf" />
      <rect x="13" y="38.5" width="22" height="3.6" rx="1.8" fill="#b8c2d1" />
      <rect x="13" y="45.5" width="14" height="3.6" rx="1.8" fill="#cfd6e2" />
      <path
        d="M34 10h20a5 5 0 0 1 5 5v13a5 5 0 0 1-5 5h-8.5L39 39.5V33h-5a5 5 0 0 1-5-5V15a5 5 0 0 1 5-5z"
        fill="#2b40cf"
        stroke="#fdfdfe"
        strokeWidth="2.4"
        strokeLinejoin="round"
      />
      <rect x="36" y="17.5" width="16" height="3" rx="1.5" fill="#fdfdfe" />
      <rect x="36" y="23.5" width="9.5" height="3" rx="1.5" fill="#b7c6ff" />
      <circle cx="51" cy="25" r="2.7" fill="#f27a4b" />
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
  const used = isPair && /already used/i.test(problem);
  const stamp =
    phase === 'loading'
      ? 'Opening'
      : isError
        ? 'Host Offline'
        : notSignedIn
          ? 'Sign-In Needed'
          : used
            ? 'Link Already Used'
            : 'Link Expired';
  const headline =
    phase === 'loading'
      ? 'Opening your review…'
      : isError
        ? 'Can’t reach the Proofsheet host right now.'
        : notSignedIn
          ? 'Sign in to open this review.'
          : used
            ? 'This link was already opened — your sheet is still waiting.'
            : 'This sign-in link timed out — your sheet is still waiting.';
  const detail = used
    ? 'Links work once. If the review is still open in another browser or tab, continue there. Otherwise, ask your agent for a fresh link.'
    : isPair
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
