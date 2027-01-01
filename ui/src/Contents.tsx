// The contents trees: what readers can browse besides looking words up.
import {open as chooseFile, save as saveFile} from '@tauri-apps/plugin-dialog';
import {type FormEvent, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode, useCallback, useEffect, useRef, useState} from 'react';
import {api, failure} from './api';
import {t} from './i18n';
import {Icon} from './Icon';
import type {Changed, ContentsRow, ContentsText, ContentsView, Shift, Spot} from './types';
import {type ListHandle, VirtualList} from './VirtualList';
import {nodes, trees} from './words';

const id = (r: ContentsRow) => r.uid;
const nameOf = (r: ContentsRow) => r.title ?? r.word ?? t('(no title)');
/** The step a node is moved further in for each level. */
const STEP = 18;
const draw = (r: ContentsRow) => (
  <>
    <span className="in" style={{width: r.path === null ? r.depth * STEP : 0}} />
    {r.path === null && <span className={r.below ? 'twist' : 'twist none'}>{r.below > 0 && <Icon name={r.open ? 'down' : 'right'} size={14} />}</span>}
    <span className={r.depth ? 'name' : 'name root'}>{nameOf(r)}</span>
    {r.title !== null && r.word !== null && r.title !== r.word && <span className="word">→ {r.word}</span>}
    {r.anchor !== null && <span className="word">#{r.anchor}</span>}
    {r.path && <span className="word">{r.path}</span>}
    <span className="grow" />
    {r.slug !== null && <span className="mark">toc://{r.slug}</span>}
    {r.leads === 'deleted' && <span className="mark bad">{t('a deleted entry')}</span>}
    {r.leads === 'nowhere' && <span className="mark bad">{t('leads nowhere')}</span>}
  </>
);
/** What a filter finds is a plain list. */
const levelOf = (r: ContentsRow) => (r.path === null ? {level: r.depth + 1, open: r.below ? r.open : null} : {level: 1, open: null});

interface Form extends ContentsText {
  /** The node, or none for a new one. */
  uid: string | null;
  tree: boolean;
  /** What is saved, to see whether something was typed. */
  saved: string;
}
const textOf = (f: ContentsText): ContentsText => ({title: f.title, word: f.word, entry: f.entry, anchor: f.anchor, slug: f.slug, expanded: f.expanded});
/** What was typed stays when something else in the project changes. */
const changedIn = (f: Form) => JSON.stringify(textOf(f)) !== f.saved;
const EMPTY: ContentsText = {title: '', word: '', entry: null, anchor: '', slug: '', expanded: false};
const formOf = (r: ContentsRow): Form => {
  const text = {title: r.title ?? '', word: r.word ?? '', entry: r.entry, anchor: r.anchor ?? '', slug: r.slug ?? '', expanded: r.expanded};
  return {...text, uid: r.uid, tree: r.depth === 0, saved: JSON.stringify(text)};
};
const newForm = (tree: boolean): Form => ({...EMPTY, uid: null, tree, saved: JSON.stringify(EMPTY)});
const NOTHING = newForm(false);

/** Where a dragged node would go, and how that is shown. */
interface Drop {
  at: string;
  spot: Spot;
  top: number;
  left: number;
  into: boolean;
}

export function Contents({project, active, writable, busy, revision, query, onQuery, want, current, title, change, onFollow, onImport, onExport, onRemove}: {
  project: string;
  active: boolean;
  writable: boolean;
  busy: boolean;
  /** Changes with the trees. */
  revision: number;
  query: string;
  onQuery: (q: string) => void;
  /** The node to show, once for each object; none when it is gone. */
  want: {uid: string | null} | null;
  /** The entry open in the editor. */
  current: {uid: string; headword: string} | null;
  /** The dictionary's. */
  title: string;
  change: (f: () => Promise<Changed | null>) => Promise<boolean>;
  /** `anchor`: empty where the node has none. */
  onFollow: (word: string, uid: string | null, anchor: string) => void;
  onImport: (file: string) => void;
  onExport: (file: string) => void;
  onRemove: () => void;
}) {
  const [view, setView] = useState<ContentsView>({gen: 0, total: 0, first: [], node: null, position: null, trees: 0, nodes: 0});
  const [shown, setShown] = useState('');
  const [selected, setSelected] = useState<ContentsRow | null>(null);
  const [position, setPosition] = useState<number | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  /** Where a new node goes, seen from another one; none for a tree. */
  const [place, setPlace] = useState<{uid: string; name: string; spot: Spot; node: boolean} | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [siblings, setSiblings] = useState<string[]>([]);
  const [drag, setDrag] = useState<{uid: string; drop: Drop | null} | null>(null);
  const list = useRef<ListHandle<ContentsRow>>(null);
  const box = useRef<HTMLDivElement>(null);
  const titleField = useRef<HTMLInputElement>(null);
  const calls = useRef(0);
  const seen = useRef({revision, want});
  /** After adding one, the form is for the next. */
  const again = useRef(false);
  const fetch = useCallback((gen: number, start: number, count: number) => api.contentsRows(project, gen, start, count), [project]);

  const take = (v: ContentsView, query: string) => {
    setView(v);
    setShown(query);
    setPosition(v.position);
    setSelected(v.node);
    setProblem(null);
  };
  useEffect(() => {
    if (!active) return;
    const call = ++calls.current;
    const wanted = seen.current.want !== want ? want : null;
    const uid = wanted ? wanted.uid : (selected?.uid ?? null);
    api.contents(project, query, uid).then(
      v => {
        if (call !== calls.current) return;
        const old = seen.current.revision !== revision || !!wanted;
        seen.current = {revision, want};
        take(v, query);
        if (again.current && v.node) {
          const node = v.node;
          setPlace(p => p && {...p, ...(p.spot === 'last' ? {} : {uid: node.uid, name: nameOf(node), node: true})});
        } else if (old) setForm(f => (f && !wanted && (!f.uid || (f.uid === v.node?.uid && changedIn(f))) ? f : v.node && formOf(v.node)));
        again.current = false;
      },
      e => call === calls.current && setProblem(failure(e).message),
    );
  }, [project, active, query, revision, want]);

  // Which of several entries with one headword it is.
  useEffect(() => {
    setSiblings([]);
    if (!active || !form?.entry) return;
    let wanted = true;
    api.entry(project, form.entry).then(e => wanted && setSiblings(e?.siblings ?? []), () => {});
    return () => void (wanted = false);
  }, [project, active, revision, form?.entry]);

  const select = (r: ContentsRow, i: number) => {
    setSelected(r);
    setPosition(i);
    setForm(formOf(r));
    setProblem(null);
  };
  const toggle = (r: ContentsRow, open: boolean, all = false) => {
    const call = ++calls.current;
    const at = position;
    // What is selected stays in view: of a node that closes, that is the node itself.
    const inside = !open && at !== null && selected && selected.depth > r.depth && closes(r, at);
    const show = inside ? r.uid : (selected?.uid ?? null);
    api.openContents(project, r.uid, open, all, show).then(
      v => {
        if (call !== calls.current) return;
        take(v, '');
        if (inside) setForm(v.node && formOf(v.node));
      },
      e => setProblem(failure(e).message),
    );
  };
  /** Whether the row at `i`, further in than `r`, is below it. */
  const closes = (r: ContentsRow, i: number) => {
    for (let j = i; j >= 0; j--) {
      const x = list.current?.row(j);
      if (!x) return true;
      if (x.uid === r.uid) return true;
      if (x.depth <= r.depth) return false;
    }
    return false;
  };
  const toggleAll = (open: boolean) => {
    const call = ++calls.current;
    api.openContents(project, null, open, true, open ? (selected?.uid ?? null) : null).then(v => call === calls.current && (setView(v), setShown(''), setPosition(v.position), open || (setSelected(null), setForm(f => (f?.uid ? null : f)))), e => setProblem(failure(e).message));
  };

  const filtered = shown !== '';
  const moves = writable && !filtered;
  /** What a new node is put next to. */
  const beside = selected ?? view.first[0] ?? null;
  const placeAt = (r: ContentsRow) => ({uid: r.uid, name: nameOf(r), node: r.depth > 0, spot: (r.depth === 0 || (r.open && r.below > 0) ? 'last' : 'after') as Spot});
  const start = (tree: boolean) => {
    setForm(newForm(tree));
    setPlace(tree || !beside ? null : placeAt(beside));
    setTimeout(() => titleField.current?.focus());
  };
  const ready = !!form && writable && (form.tree ? !!form.title.trim() || !!form.uid : !!form.title.trim() || !!form.word.trim());
  const typed = !!form && changedIn(form);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!form || !ready) return;
    const text = textOf(form);
    void change(async () => {
      if (form.uid) return api.setContents(project, form.uid, text);
      const r = await api.addContents(project, place && [place.uid, place.spot], text);
      if (!form.tree) {
        again.current = true;
        setForm(newForm(false));
        titleField.current?.focus();
      }
      return r;
    });
  };
  const addCurrent = () => {
    if (!current || !beside) return;
    const p = placeAt(beside);
    void change(() => api.addContents(project, [p.uid, p.spot], {...EMPTY, entry: current.uid}));
  };
  /** One that is in view: a filter may hide the chosen one. */
  const one = !!selected && position !== null;
  const shift = (s: Shift) => selected && moves && void change(() => api.shiftContents(project, selected.uid, s));
  const remove = () => one && writable && void change(() => api.deleteContents(project, selected!.uid));

  const key = (e: KeyboardEvent) => {
    if (!selected || position === null) return false;
    const step = ({ArrowUp: 'up', ArrowDown: 'down', ArrowRight: 'in', ArrowLeft: 'out'} as Record<string, Shift>)[e.key];
    if (e.altKey && !e.ctrlKey && step) {
      shift(step);
      return true;
    }
    if (e.altKey || e.ctrlKey || e.shiftKey) return false;
    if (e.key === 'Delete') {
      remove();
      return true;
    }
    if (filtered || (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft')) return false;
    const right = e.key === 'ArrowRight';
    if (selected.below && selected.open !== right) toggle(selected, right);
    else if (right) {
      const first = selected.below ? list.current?.row(position + 1) : undefined;
      if (first) select(first, position + 1);
    } else {
      for (let i = position - 1; i >= 0; i--) {
        const r = list.current?.row(i);
        if (!r) break;
        if (r.depth >= selected.depth) continue;
        select(r, i);
        break;
      }
    }
    return true;
  };

  // Dragging. What counts is the row under the pointer, and how far down it the pointer is.
  const press = useRef<{row: ContentsRow; at: number; x: number; y: number; moved: boolean} | null>(null);
  const pointer = useRef({x: 0, y: 0});
  const under = (x: number, y: number) => {
    const el = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-row]');
    if (!el || !box.current!.contains(el)) return null;
    const i = Number(el.dataset.row);
    const row = list.current?.row(i);
    return row ? {row, i, r: el.getBoundingClientRect()} : null;
  };
  const dropFor = (what: ContentsRow, from: number): Drop | null => {
    const u = under(pointer.current.x, pointer.current.y);
    if (!u || u.row.uid === what.uid) return null;
    // Not into itself.
    for (let j = u.i; j > from; j--) {
      const r = list.current?.row(j);
      if (!r || r.depth <= what.depth) break;
      if (j === from + 1) return null;
    }
    const part = (pointer.current.y - u.r.top) / u.r.height;
    const outer = box.current!.getBoundingClientRect();
    const at = (spot: Spot, depth: number, edge: number, into = false): Drop => ({at: u.row.uid, spot, top: edge - outer.top, left: u.r.left - outer.left + 10 + depth * STEP, into});
    if (!what.depth) return u.row.depth ? null : part < 0.5 ? at('before', 0, u.r.top) : at('after', 0, u.r.bottom);
    if (u.row.depth && part < 0.3) return at('before', u.row.depth, u.r.top);
    if (part > 0.7 && u.row.open) return at('first', u.row.depth + 1, u.r.bottom);
    if (part > 0.7 && u.row.depth) return at('after', u.row.depth, u.r.bottom);
    return at('last', u.row.depth, u.r.top, true);
  };
  const down = (e: PointerEvent) => {
    const u = e.button === 0 && moves ? under(e.clientX, e.clientY) : null;
    press.current = u && {row: u.row, at: u.i, x: e.clientX, y: e.clientY, moved: false};
  };
  const moved = (e: PointerEvent) => {
    const p = press.current;
    if (!p || !e.buttons) return;
    pointer.current = {x: e.clientX, y: e.clientY};
    if (!p.moved && Math.hypot(e.clientX - p.x, e.clientY - p.y) > 5) {
      p.moved = true;
      box.current!.setPointerCapture(e.pointerId);
    }
    if (p.moved) setDrag({uid: p.row.uid, drop: dropFor(p.row, p.at)});
  };
  const cancelDrag = () => {
    press.current = null;
    setDrag(null);
  };
  const up = (e: PointerEvent) => {
    const p = press.current;
    pointer.current = {x: e.clientX, y: e.clientY};
    const drop = drag && p && dropFor(p.row, p.at);
    cancelDrag();
    if (drop) void change(() => api.moveContents(project, p!.row.uid, drop.at, drop.spot));
  };
  useEffect(() => {
    if (!drag) return;
    const escape = (e: globalThis.KeyboardEvent) => e.key === 'Escape' && cancelDrag();
    // At the edge the list goes on, also while the pointer rests.
    const timer = setInterval(() => {
      const [r, y] = [box.current!.getBoundingClientRect(), pointer.current.y];
      const by = y < r.top + 24 ? -14 : y > r.bottom - 24 ? 14 : 0;
      if (!by) return;
      list.current?.scroll(by);
      const p = press.current;
      if (p) setDrag({uid: p.row.uid, drop: dropFor(p.row, p.at)});
    }, 30);
    addEventListener('keydown', escape);
    return () => {
      clearInterval(timer);
      removeEventListener('keydown', escape);
    };
  }, [!drag]);
  /** The sign in front of a row opens and closes it, and selects nothing. */
  const twist = (e: MouseEvent) => {
    const sign = e.button === 0 && (e.target as Element).closest('.twist:not(.none)');
    const u = sign && under(e.clientX, e.clientY);
    if (!u) return;
    e.stopPropagation();
    e.preventDefault();
    press.current = null;
    toggle(u.row, !u.row.open, e.shiftKey);
  };

  const FILES = [{name: t('Contents trees'), extensions: ['json', 'ncx']}];
  const importFile = () => void chooseFile({title: t('Choose a file of contents trees'), filters: FILES}).then(f => typeof f === 'string' && onImport(f));
  const exportFile = () => void saveFile({title: t('Where should the contents trees go?'), defaultPath: `${title.replace(/[\\/:*?"<>|]/g, '_')}.toc.json`, filters: [{name: t('Contents trees'), extensions: ['json']}]}).then(f => f && onExport(f));
  const button = (name: Parameters<typeof Icon>[0]['name'], text: string, hint: string, does: () => void, on: boolean): ReactNode => <button type="button" onClick={does} disabled={!on} title={hint} aria-label={text}><Icon name={name} /></button>;
  const f = form ?? NOTHING;
  const field = (part: Partial<Form>) => setForm(f => f && {...f, ...part});
  return (
    <>
      <div className="bar tools">
        <button onClick={() => start(true)} disabled={!writable}><Icon name="plus" />{t('New tree')}</button>
        <button onClick={() => start(false)} disabled={!writable || !beside}><Icon name="plus" />{t('New node')}</button>
        <button onClick={addCurrent} disabled={!writable || !beside || !current} title={t('Adds a node that leads to the entry open in the editor')} className="long">{current ? t('Add “{headword}”', {headword: current.headword}) : t('Add entry')}</button>
        <span className="gap" />
        {button('up', t('Move up'), t('Move up (Alt+↑)'), () => shift('up'), one && moves)}
        {button('down', t('Move down'), t('Move down (Alt+↓)'), () => shift('down'), one && moves)}
        {button('right', t('Move in'), t('Move in, below the node before it (Alt+→)'), () => shift('in'), one && moves && !!selected?.depth)}
        {button('left', t('Move out'), t('Move out, behind the node above it (Alt+←)'), () => shift('out'), one && moves && (selected?.depth ?? 0) > 1)}
        {button('trash', t('Delete node'), t('Delete the node with everything below it (Delete)'), remove, one && writable)}
        <span className="gap" />
        <button onClick={() => toggleAll(true)} disabled={filtered || !view.nodes}>{t('Open all')}</button>
        <button onClick={() => toggleAll(false)} disabled={filtered || !view.nodes}>{t('Close all')}</button>
        <span className="gap" />
        <button onClick={importFile} disabled={!writable || busy} title={t('Takes the trees of a .toc.json or .ncx file in place of those that are here')}>{t('Import trees…')}</button>
        <button onClick={exportFile} disabled={!view.nodes}>{t('Export trees…')}</button>
        <button onClick={onRemove} disabled={!writable || busy || !view.trees} title={t('Delete all contents trees')}>{t('Delete all')}</button>
      </div>
      {(form || view.trees > 0) && (
        // Always two lines, whatever is chosen: the rows mustn't move under the pointer.
        <form className="node-form" onSubmit={submit}>
          <fieldset disabled={!form}>
            <div className="bar fields">
              <label>{f.tree ? t('Title of the tree') : t('Title')}<input ref={titleField} value={f.title} onChange={e => field({title: e.target.value})} readOnly={!writable} placeholder={f.tree || !form ? undefined : f.word || t('The headword')} spellCheck={false} aria-label={f.tree ? t('Title of the tree') : t('Title')} /></label>
              {!f.tree && <label title={t('A headword or the key of a redirect. Empty: a heading, which opens nothing.')}>{t('Leads to')}<input value={f.word} onChange={e => field({word: e.target.value, entry: null})} readOnly={!writable} placeholder={form ? t('Nothing: a heading') : undefined} spellCheck={false} aria-label={t('Word the node leads to')} /></label>}
              {!f.tree && f.entry && siblings.length > 1 && (
                <label className="narrow">{t('Which entry')}
                  <select value={f.entry} onChange={e => field({entry: e.target.value})} disabled={!writable} aria-label={t('Which entry')}>
                    {siblings.map((s, i) => <option key={s} value={s}>{t('{n} of {all}', {n: i + 1, all: siblings.length})}</option>)}
                  </select>
                </label>
              )}
              {!f.tree && <label title={t('The id of an element in the entry. Empty: the entry’s start.')}>{t('Anchor')}<input value={f.word.trim() ? f.anchor : ''} onChange={e => field({anchor: e.target.value})} readOnly={!writable} disabled={!f.word.trim()} placeholder={f.word.trim() ? t('Start of the entry') : undefined} spellCheck={false} aria-label={t('Anchor of the node')} /></label>}
              <label title={t('Links to toc:// with this name lead here. Letters from a to z, digits, - and _.')}>{t('Name for links')}<input value={f.slug} onChange={e => field({slug: e.target.value})} readOnly={!writable} placeholder={form ? t('None') : undefined} spellCheck={false} aria-label={t('Name for links')} /></label>
            </div>
            <div className="bar does">
              <button className="primary" disabled={!ready || (!!f.uid && !typed)}>{f.uid || !form ? t('Save node') : f.tree ? t('Add tree') : t('Add node')}</button>
              {form && !f.uid && <button type="button" onClick={() => setForm(selected && formOf(selected))}>{t('Cancel')}</button>}
              {f.uid && f.word.trim() && <button type="button" disabled={!!f.entry && f.entry === selected?.entry && selected.leads === 'deleted'} onClick={() => onFollow(f.word.trim(), f.entry, f.anchor.trim().replace(/^#/, ''))}>{t('Show entry')}</button>}
              {!f.uid && place && (
                <select value={place.spot} onChange={e => setPlace({...place, spot: e.target.value as Spot})} aria-label={t('Place')}>
                  <option value="last">{t('Below “{name}”', {name: place.name})}</option>
                  {place.node && <option value="after">{t('After “{name}”', {name: place.name})}</option>}
                </select>
              )}
              {!f.tree && <label className="check"><input type="checkbox" checked={f.expanded} disabled={!writable} onChange={e => field({expanded: e.target.checked})} />{t('Readers show it open at first')}</label>}
            </div>
          </fieldset>
        </form>
      )}
      {problem && <div className="notice error" role="alert">{problem}</div>}
      <div className="filter"><input type="search" value={query} onChange={e => onQuery(e.target.value)} placeholder={t('Filter by title, word or name for links')} aria-label={t('Filter the contents trees')} spellCheck={false} /></div>
      {!view.trees && !filtered && view.gen > 0 && <p className="hint">{t('This dictionary has no contents trees. A tree lets readers browse: chapters, topics or an appendix, each with nodes that lead to entries. Make one with “New tree”, or import a file.')}</p>}
      <div className={drag ? 'contents dragging' : 'contents'} ref={box} onMouseDownCapture={twist} onPointerDown={down} onPointerMove={moved} onPointerUp={up} onPointerCancel={cancelDrag}>
        <VirtualList ref={list} label={t('Contents trees')} view={view} fetch={fetch} id={id} draw={draw} filter={shown} selected={selected?.uid ?? null} position={position} level={levelOf} onKey={key} onSelect={select}
          onOpen={r => (r.word === null || r.leads === 'deleted' ? r.below > 0 && !filtered && toggle(r, !r.open) : onFollow(r.word, r.entry, r.anchor ?? ''))} />
        {drag?.drop && <div className={drag.drop.into ? 'drop into' : 'drop'} style={{top: drag.drop.top, left: drag.drop.into ? 6 : drag.drop.left}} />}
      </div>
      <footer>{filtered ? t('{n} of {all} nodes', {n: view.total, all: view.nodes}) : t('{trees}, {nodes}', {trees: trees(view.trees), nodes: nodes(view.nodes)})}</footer>
    </>
  );
}
