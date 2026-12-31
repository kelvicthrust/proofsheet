// Shows which part of the review a link was about.
const SHOWN = 2400;
let clear: (() => void) | undefined;

/** Highlights one element for about two seconds. Calling it again starts over. */
export function flash(element: HTMLElement) {
  clear?.();
  void element.offsetWidth;
  // A wide figure or table reaches past the text column, so the highlight does too.
  const wide = element.querySelector('.wide')?.getBoundingClientRect();
  const past = wide ? Math.max(0, element.getBoundingClientRect().left - wide.left) : 0;
  element.style.setProperty('--flash-past', `${past}px`);
  element.dataset.flash = '';
  const timer = setTimeout(() => clear?.(), SHOWN);
  clear = () => {
    clearTimeout(timer);
    delete element.dataset.flash;
    clear = undefined;
  };
}

/** Centres a section, or shows its start when it is taller than the reading area. */
export function bringIntoView(element: HTMLElement, view: HTMLElement) {
  if (element.offsetHeight <= view.clientHeight - 32) return element.scrollIntoView({ block: 'center' });
  element.scrollIntoView({ block: 'start' });
  view.scrollTop -= Math.max(
    0,
    16 - (element.getBoundingClientRect().top - view.getBoundingClientRect().top),
  );
}
