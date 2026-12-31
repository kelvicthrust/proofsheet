// Keeps the phone panel inside the space a phone keyboard leaves. Safari shrinks only the visual viewport.
import { useEffect, useState } from 'react';

/** Below this height the panel needs the whole screen, with the message and Send always in view. */
const TIGHT = 520;

export function useKeyboard(): boolean {
  const [tight, setTight] = useState(false);
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const fit = () => {
      const phone = matchMedia('(max-width:760px)').matches;
      // Pinch zoom also shrinks the visual viewport. It is not a keyboard.
      const next = phone && viewport.scale < 1.05 && viewport.height < TIGHT;
      setTight(next);
      document.body.classList.toggle('tight', next);
      document.body.style.setProperty('--seen', `${viewport.height}px`);
      document.body.style.setProperty('--seen-top', `${viewport.offsetTop}px`);
    };
    fit();
    viewport.addEventListener('resize', fit);
    viewport.addEventListener('scroll', fit);
    return () => {
      viewport.removeEventListener('resize', fit);
      viewport.removeEventListener('scroll', fit);
      document.body.classList.remove('tight');
    };
  }, []);
  return tight;
}
