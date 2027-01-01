// A list of any number of rows, of which only those in view exist.
import {type KeyboardEvent, memo, type ReactNode, type Ref, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useReducer, useRef} from 'react';
import {flushSync} from 'react-dom';

const ROW = 28;
const OVERSCAN = 12;
const PAGE = 200;
/** Pages kept in memory. */
const PAGES = 60;
/** Browsers cap the height of an element, at a lower value on scaled screens. Rows below the cap
 * couldn't be reached, so a longer list scrolls in proportion in an element of this height. */
const MAX_HEIGHT = 8_000_000;
/** Moves up to this many pixels are followed exactly, larger ones (dragging the scroll bar) in proportion. */
const NEAR = 5000;

/** What is listed: rows are asked for by the view's number, and refused for an older one. */
export interface View<R> {
  gen: number;
  total: number;
  /** The first page. */
  first: R[];
}
export type Fetch<R> = (gen: number, start: number, count: number) => Promise<R[] | null>;

/** The rows of a view, loaded by page: at most two requests at a time, only for pages in view. */
function useRows<R>(fetch: Fetch<R>, view: View<R>) {
  const [, redraw] = useReducer((x: number) => x + 1, 0);
  const store = useRef<{gen: number; pages: Map<number, R[]>; busy: Set<number>; want: number[]}>(null!);
  if (!store.current || store.current.gen !== view.gen) {
    store.current = {gen: view.gen, pages: new Map([[0, view.first]]), busy: new Set(), want: []};
  }
  const s = store.current;
  const load = () => {
    while (s.busy.size < 2) {
      const page = s.want.find(p => !s.pages.has(p) && !s.busy.has(p));
      if (page === undefined) return;
      s.busy.add(page);
      fetch(s.gen, page * PAGE, PAGE).then(
        rows => {
          s.busy.delete(page);
          if (store.current !== s || !rows) return;
          s.pages.set(page, rows);
          if (s.pages.size > PAGES) s.pages.delete(s.pages.keys().next().value!);
          redraw();
          load();
        },
        () => s.busy.delete(page),
      );
    }
  };
  return {
    get: (i: number): R | undefined => s.pages.get(Math.floor(i / PAGE))?.[i % PAGE],
    need: (first: number, last: number) => {
      const [a, b] = [Math.floor(first / PAGE), Math.floor(last / PAGE)];
      const want = [];
      for (let p = a; p <= b; p++) want.push(p);
      want.push(b + 1, a - 1);
      s.want = want.filter(p => p >= 0 && p * PAGE < view.total);
      load();
    },
  };
}

/** Which rows to draw and where, for a list that may be higher than an element can be. `filter`
 * says what is listed: another one starts from the top. */
function useVirtualRows(count: number, filter: string) {
  const ref = useRef<HTMLDivElement>(null);
  const [, redraw] = useReducer((x: number) => x + 1, 0);
  // The list's position is `scrollTop + offset`.
  const at = useRef({offset: 0, last: 0}).current;
  const total = count * ROW;
  const height = Math.min(total, MAX_HEIGHT);
  const scaled = total > MAX_HEIGHT;
  const seen = ref.current?.clientHeight ?? 800;
  const clamp = (y: number) => Math.max(0, Math.min(y, total - seen));
  const place = (y: number) => Math.round((y / Math.max(1, total - seen)) * (height - seen));
  const now = () => clamp((ref.current?.scrollTop ?? 0) + at.offset);
  const set = (y: number) => {
    y = Math.round(clamp(y));
    const top = scaled ? place(y) : y;
    at.offset = y - top;
    at.last = top;
    ref.current!.scrollTop = top;
  };

  // After an edit the list stays where it was, as far as there are rows.
  const before = useRef({y: 0, filter});
  useLayoutEffect(() => {
    set(before.current.filter === filter ? before.current.y : 0);
    redraw();
  }, [count, filter]);
  useEffect(() => {
    const el = ref.current!;
    const scroll = () => {
      const top = el.scrollTop;
      const moved = top - at.last;
      at.last = top;
      if (scaled) {
        if (Math.abs(moved) > NEAR) at.offset = Math.round((top / (height - seen)) * (total - seen)) - top;
        else {
          const y = top + at.offset;
          if (y <= 0 || y >= total - seen || top <= 0 || top >= height - seen) set(y);
        }
      }
      flushSync(redraw);
    };
    // After small moves the scroll bar may stand elsewhere than the rows do.
    const end = () => {
      if (scaled && Math.abs(place(now()) - el.scrollTop) > 20000) {
        set(now());
        flushSync(redraw);
      }
    };
    const size = new ResizeObserver(() => redraw());
    size.observe(el);
    el.addEventListener('scroll', scroll, {passive: true});
    el.addEventListener('scrollend', end);
    return () => {
      size.disconnect();
      el.removeEventListener('scroll', scroll);
      el.removeEventListener('scrollend', end);
    };
  }, [count, seen]);

  const top = now();
  useLayoutEffect(() => {
    before.current = {y: now(), filter};
  });
  const first = Math.max(0, Math.floor(top / ROW) - OVERSCAN);
  const last = Math.min(count - 1, Math.floor((top + seen) / ROW) + OVERSCAN);
  const rows: [number, number][] = [];
  for (let i = first; i <= last; i++) rows.push([i, i * ROW - at.offset]);
  const show = (i: number) => {
    const y = i * ROW;
    const from = now();
    const far = Math.abs(y - from) > 2 * seen;
    const to = far ? y - (seen - ROW) / 2 : y < from ? y : y + ROW > from + seen ? y + ROW - seen : from;
    if (to === from) return;
    if (Math.abs(to - from) < NEAR) ref.current!.scrollTop += to - from;
    else set(to);
    redraw();
  };
  return {ref, height, rows, first, last, show, perPage: Math.max(1, Math.floor(seen / ROW) - 1)};
}

/** Keys held down while a row was picked. */
export interface Keys {
  shift: boolean;
  ctrl: boolean;
}

const ListRow = memo(({i, y, selected, level, unfolded, pick, open, children}: {i: number; y: number; selected: boolean; level?: number; unfolded?: boolean; pick: (i: number, keys: Keys) => void; open: (i: number) => void; children: ReactNode}) => (
  <div className={selected ? 'row selected' : 'row'} style={{transform: `translateY(${y}px)`}} role={level ? 'treeitem' : 'option'} aria-selected={selected} aria-posinset={level ? undefined : i + 1} aria-level={level} aria-expanded={unfolded} data-row={i}
    onMouseDown={e => pick(i, {shift: e.shiftKey, ctrl: e.ctrlKey})} onDoubleClick={() => open(i)}>
    {children}
  </div>
));

export interface ListHandle<R = unknown> {
  focus: () => void;
  /** The row at a place, if it is loaded. */
  row: (position: number) => R | undefined;
  scroll: (by: number) => void;
}

export function VirtualList<R extends object>({label, view, fetch, id, draw, filter, selected, position, chosen, level, onKey, onSelect, onAll, onOpen, ref}: {
  label: string;
  view: View<R>;
  fetch: Fetch<R>;
  id: (row: R) => string;
  /** What a row shows. The result is kept as long as the row is the same. */
  draw: (row: R) => ReactNode;
  /** What `view` was filtered by. */
  filter: string;
  selected: string | null;
  /** The selected row's place, if it is in the list. */
  position: number | null;
  /** For lists in which several rows can be selected: whether this one is. */
  chosen?: (position: number) => boolean;
  /** For a tree: how far in a row is, from 1, and whether what is below it is shown; null without any. */
  level?: (row: R) => {level: number; open: boolean | null};
  /** Sees every key first. True: the list does nothing with it. */
  onKey?: (e: KeyboardEvent) => boolean;
  onSelect: (row: R, position: number, keys: Keys) => void;
  /** Ctrl+A. */
  onAll?: () => void;
  /** A double click or the Enter key. */
  onOpen?: (row: R) => void;
  ref?: Ref<ListHandle<R>>;
}) {
  const rows = useRows(fetch, view);
  const list = useVirtualRows(view.total, filter);
  const {first, last} = list;
  useImperativeHandle(ref, () => ({focus: () => list.ref.current?.focus(), row: rows.get, scroll: by => void (list.ref.current!.scrollTop += by)}));
  useEffect(() => rows.need(first, last), [first, last, view]);
  useLayoutEffect(() => {
    if (position !== null) list.show(position);
  }, [position, view.gen]);

  const latest = useRef({onSelect, onOpen, rows});
  latest.current = {onSelect, onOpen, rows};
  const pick = useCallback((i: number, keys: Keys) => {
    const row = latest.current.rows.get(i);
    if (row) latest.current.onSelect(row, i, keys);
  }, []);
  const open = useCallback((i: number) => {
    const row = latest.current.rows.get(i);
    if (row) latest.current.onOpen?.(row);
  }, []);
  const drawn = useRef(new WeakMap<object, ReactNode>()).current;
  const contents = (row: R | undefined) => {
    if (!row) return null;
    const known = drawn.get(row);
    if (known) return known;
    const made = draw(row);
    drawn.set(row, made);
    return made;
  };
  const go = async (i: number, keys: Keys) => {
    i = Math.max(0, Math.min(view.total - 1, i));
    const row = rows.get(i) ?? (await fetch(view.gen, i, 1))?.[0];
    if (row) latest.current.onSelect(row, i, keys);
  };
  const key = (e: KeyboardEvent) => {
    if (onKey?.(e)) return e.preventDefault();
    if (e.ctrlKey && e.key === 'a' && onAll) {
      e.preventDefault();
      return onAll();
    }
    if (e.ctrlKey || e.altKey || !view.total) return;
    if (e.key === 'Enter' && position !== null && onOpen) {
      e.preventDefault();
      return open(position);
    }
    const from = position ?? -1;
    const to = {ArrowDown: from + 1, ArrowUp: from - 1, PageDown: from + list.perPage, PageUp: from - list.perPage, Home: 0, End: view.total - 1}[e.key];
    if (to === undefined) return;
    e.preventDefault();
    void go(to, {shift: e.shiftKey, ctrl: false});
  };
  return (
    <div className="list" ref={list.ref} tabIndex={0} role={level ? 'tree' : 'listbox'} aria-multiselectable={!!onAll} aria-label={label} onKeyDown={key}>
      <div style={{height: list.height, position: 'relative'}}>
        {list.rows.map(([i, y]) => {
          const row = rows.get(i);
          const at = row && level?.(row);
          return <ListRow key={i} i={i} y={y} level={level && (at?.level ?? 1)} unfolded={at?.open ?? undefined} selected={chosen ? chosen(i) : !!row && id(row) === selected} pick={pick} open={open}>{contents(row)}</ListRow>;
        })}
      </div>
    </div>
  );
}
