// Top-navbar Prototype tab and accessible multi-prototype dropdown menu.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

export type PrototypeItem = {
  id: string;
  title: string;
};

export function PrototypeMenu({
  previews,
  selectedId,
  active,
  onSelect,
  onActivate,
}: {
  previews: PrototypeItem[];
  selectedId: string | undefined;
  active: boolean;
  onSelect: (id: string) => void;
  onActivate: () => void;
}) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!active) setOpen(false);
  }, [active]);

  useLayoutEffect(() => {
    const root = wrap.current;
    const menu = root?.querySelector<HTMLElement>('#protoMenu');
    if (!open || !root || !menu) return;
    const placeMenu = () => {
      const rect = root.getBoundingClientRect();
      menu.style.left = `${Math.min(0, innerWidth - 12 - rect.left - menu.offsetWidth)}px`;
      menu.style.maxHeight = `${Math.max(0, innerHeight - rect.bottom - 16)}px`;
    };
    placeMenu();
    menu.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
    window.addEventListener('resize', placeMenu);
    return () => window.removeEventListener('resize', placeMenu);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: globalThis.MouseEvent) => {
      if (wrap.current && !wrap.current.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setOpen(false);
        wrap.current?.querySelector('button')?.focus();
      } else if (event.key === 'Tab') {
        setOpen(false);
        wrap.current?.querySelector('button')?.focus();
      }
    };
    const onBlur = () => setOpen(false);
    document.addEventListener('mousedown', onPointer);
    document.addEventListener('keydown', onKey);
    window.addEventListener('blur', onBlur);
    return () => {
      document.removeEventListener('mousedown', onPointer);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('blur', onBlur);
    };
  }, [open]);

  if (previews.length <= 1) {
    return (
      <button
        type="button"
        data-surface="prototype"
        aria-current={active ? 'page' : undefined}
        onClick={onActivate}
      >
        Prototype
      </button>
    );
  }

  return (
    <div className="tab-proto" ref={wrap}>
      <button
        type="button"
        data-surface="prototype"
        aria-current={active ? 'page' : undefined}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls="protoMenu"
        onClick={() => {
          if (!active) {
            onActivate();
            setOpen(true);
          } else {
            setOpen((wasOpen) => !wasOpen);
          }
        }}
      >
        Prototype
        <span className="tab-n">{previews.length}</span>
        <svg
          className={`tab-caret${open ? ' open' : ''}`}
          viewBox="0 0 12 12"
          width="11"
          height="11"
          aria-hidden="true"
        >
          <path
            d="M2.5 4.25L6 7.75l3.5-3.5"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>
      {open && (
        <div
          className="proto-menu"
          id="protoMenu"
          role="menu"
          aria-label="Choose prototype"
          onKeyDown={(event) => {
            if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
            event.preventDefault();
            const options = Array.from(event.currentTarget.querySelectorAll('button'));
            const index = options.indexOf(event.target as HTMLButtonElement);
            const next =
              event.key === 'Home'
                ? 0
                : event.key === 'End'
                  ? options.length - 1
                  : (index + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length;
            options[next]?.focus();
          }}
        >
          {previews.map((p, index) => {
            const checked = selectedId === p.id;
            return (
              <button
                key={p.id}
                type="button"
                role="menuitemradio"
                tabIndex={-1}
                aria-checked={checked}
                data-proto-option={p.id}
                onClick={() => {
                  onSelect(p.id);
                  setOpen(false);
                  wrap.current?.querySelector('button')?.focus();
                }}
              >
                <span className="proto-idx">{index + 1}</span>
                <span className="proto-name">{p.title}</span>
                {checked && (
                  <svg className="proto-check" viewBox="0 0 14 14" width="13" height="13" aria-hidden="true">
                    <path
                      d="M2.5 7.4l3 3L11.5 4"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.8"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
