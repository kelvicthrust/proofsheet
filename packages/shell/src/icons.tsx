const icon = (d: string, extra = '') =>
  function Icon() {
    return (
      <svg className={`i${extra}`} viewBox="0 0 16 16" aria-hidden="true">
        <path d={d} />
      </svg>
    );
  };
export const Up = icon('M4 10l4-4 4 4');
export const Down = icon('M4 6l4 4 4-4');
export const Chevron = icon('M6 4l4 4-4 4', ' chev');
export const Fold = icon('M4 4l4 4-4 4M8.5 4l4 4-4 4');
export const Close = icon('M4.5 4.5l7 7M11.5 4.5l-7 7');
