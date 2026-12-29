// A menu at the pointer, or at what it belongs to.
import {type KeyboardEvent, useEffect, useLayoutEffect, useRef, useState} from 'react';

export interface MenuItem {
  text: string;
  /** Without one it can't be chosen now. */
  does?: () => void;
}
export interface MenuAt {
  x: number;
  y: number;
  items: MenuItem[];
}

export function Menu({at, onClose}: {at: MenuAt; onClose: () => void}) {
  const ref = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState({left: at.x, top: at.y});
  useLayoutEffect(() => {
    const el = ref.current!;
    setPlace({left: Math.max(0, Math.min(at.x, innerWidth - el.offsetWidth - 4)), top: Math.max(0, Math.min(at.y, innerHeight - el.offsetHeight - 4))});
    const before = document.activeElement;
    el.querySelector<HTMLElement>('button:enabled')?.focus();
    return () => {
      // Back to where the keyboard was, unless what was chosen took it.
      if (before instanceof HTMLElement && (document.activeElement === document.body || el.contains(document.activeElement))) before.focus();
    };
  }, []);
  useEffect(() => {
    const outside = (e: Event) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    // Clicking into the preview only shows as a loss of the focus.
    addEventListener('pointerdown', outside, true);
    addEventListener('blur', onClose);
    return () => {
      removeEventListener('pointerdown', outside, true);
      removeEventListener('blur', onClose);
    };
  }, []);
  const key = (e: KeyboardEvent) => {
    const all = [...ref.current!.querySelectorAll<HTMLElement>('button:enabled')];
    const i = all.indexOf(document.activeElement as HTMLElement);
    const to = {ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: all.length - 1}[e.key];
    if (to !== undefined) all[(to + all.length) % all.length]?.focus();
    else if (e.key === 'Escape' || e.key === 'Tab') onClose();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  return (
    <div className="menu" role="menu" ref={ref} style={place} onKeyDown={key}>
      {at.items.map(m => (
        <button key={m.text} role="menuitem" disabled={!m.does} onClick={() => {
          onClose();
          m.does!();
        }}>{m.text}</button>
      ))}
    </div>
  );
}
