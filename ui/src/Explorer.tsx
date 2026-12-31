// The Solution: its projects in their groups.
import {Fragment, type KeyboardEvent, type PointerEvent, type ReactNode, useEffect, useRef, useState} from 'react';
import {said, t} from './i18n';
import {Icon} from './Icon';
import {Menu, type MenuAt, type MenuItem} from './Menu';
import type {ProjectItem, SolutionView} from './types';

export interface Status {
  /** Something in it isn't saved. */
  dirty: boolean;
  /** A build or another long job is running in it. */
  busy: boolean;
}

export interface ExplorerActions {
  open: (id: string) => void;
  close: (id: string) => void;
  remove: (id: string) => void;
  locate: (id: string) => void;
  moveProject: (id: string, group: string | null, before: string | null) => void;
  moveGroup: (id: string, parent: string | null, before: string | null) => void;
  removeGroup: (id: string) => void;
  /** Projects and libraries that exist already. */
  addProjects: (group: string | null) => void;
  newLibrary: () => void;
  /** These ask for a name or a group first. */
  newGroup: (parent: string | null) => void;
  renameGroup: (id: string) => void;
  chooseGroup: (project: string) => void;
  renameSolution: () => void;
  closeSolution: () => void;
  buildAll: () => void;
  buildAllSettings: () => void;
}

type Kind = 'project' | 'group';
interface Node {
  kind: Kind;
  id: string;
}
/** Where something would go: a place among its like, or into a group. */
interface Drop {
  parent: string | null;
  before: string | null;
  /** The row that shows it, and how. */
  at: string | null;
  mark: 'before' | 'after' | 'into';
}

/** What stands beside a project or group, in order. */
function siblings(s: SolutionView, n: Node): {parent: string | null; ids: string[]} {
  const parent = n.kind === 'project' ? s.projects.find(p => p.id === n.id)!.group : s.groups.find(g => g.id === n.id)!.parent;
  const ids = n.kind === 'project' ? s.projects.filter(p => p.group === parent).map(p => p.id) : s.groups.filter(g => g.parent === parent).map(g => g.id);
  return {parent, ids};
}

/** Where `what` goes when it is dropped on the row `on`, `part` of the way down it. */
function dropAt(s: SolutionView, what: Node, on: Node | null, part: number): Drop | null {
  if (!on) return {parent: null, before: null, at: null, mark: 'into'};
  if (on.id === what.id) return null;
  if (on.kind === what.kind && (on.kind === 'project' || part < 0.25 || part > 0.75)) {
    const {parent, ids} = siblings(s, on);
    if (part < 0.5) return {parent, before: on.id, at: on.id, mark: 'before'};
    const rest = ids.filter(id => id !== what.id);
    return {parent, before: rest[rest.indexOf(on.id) + 1] ?? null, at: on.id, mark: 'after'};
  }
  const parent = on.kind === 'group' ? on.id : siblings(s, on).parent;
  return {parent, before: null, at: parent, mark: 'into'};
}

/** Whether the group `inner` is `outer` or somewhere in it. */
function isIn(s: SolutionView, inner: string | null, outer: string): boolean {
  for (let g = inner; g; g = s.groups.find(x => x.id === g)?.parent ?? null) if (g === outer) return true;
  return false;
}

export function Explorer({solution, current, status, busy, building, does}: {solution: SolutionView; current: string | null; status: Record<string, Status>; busy: boolean; building: boolean; does: ExplorerActions}) {
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const [focused, setFocused] = useState<string | null>(null);
  const [menu, setMenu] = useState<MenuAt | null>(null);
  const [drag, setDrag] = useState<{what: Node; drop: Drop | null} | null>(null);
  const tree = useRef<HTMLDivElement>(null);
  const press = useRef<{what: Node; x: number; y: number; moved: boolean} | null>(null);

  const toggle = (id: string, close = !closed.has(id)) => {
    const next = new Set(closed);
    if (close) next.add(id);
    else next.delete(id);
    setClosed(next);
  };
  const move = (what: Node, parent: string | null, before: string | null) => (what.kind === 'project' ? does.moveProject : does.moveGroup)(what.id, parent, before);
  /** The move by one place up or down, if there is one. */
  const step = (n: Node, by: -1 | 1): (() => void) | undefined => {
    const {parent, ids} = siblings(solution, n);
    const to = ids.indexOf(n.id) + by;
    if (busy || to < 0 || to >= ids.length) return undefined;
    return () => move(n, parent, by < 0 ? ids[to] : (ids[to + 1] ?? null));
  };
  const when = (ok: boolean, f: () => void) => (ok ? f : undefined);
  const itemsOf = (n: Node): MenuItem[] => {
    const order = [{text: t('Move up'), does: step(n, -1)}, {text: t('Move down'), does: step(n, 1)}];
    if (n.kind === 'group') {
      return [
        {text: t('Add project or library…'), does: when(!busy, () => does.addProjects(n.id))},
        {text: t('New group in it…'), does: when(!busy, () => does.newGroup(n.id))},
        {text: t('Rename…'), does: when(!busy, () => does.renameGroup(n.id))},
        ...order,
        {text: t('Remove group, keep its projects'), does: when(!busy, () => does.removeGroup(n.id))},
      ];
    }
    const p = solution.projects.find(x => x.id === n.id)!;
    const free = !busy && !status[p.id]?.busy;
    return [
      p.missing ? {text: t('Locate…'), does: when(!busy, () => does.locate(p.id))} : {text: t('Open'), does: when(!busy || p.open || p.library, () => does.open(p.id))},
      ...(p.library ? [] : [{text: t('Close'), does: when(free && p.open, () => does.close(p.id))}]),
      ...order,
      {text: t('Move to group…'), does: when(!busy && solution.groups.length > 0, () => does.chooseGroup(p.id))},
      {text: t('Remove from Solution'), does: when(free, () => does.remove(p.id))},
    ];
  };
  const showMenu = (row: Element, items: MenuItem[], x?: number, y?: number) => {
    const r = row.getBoundingClientRect();
    // The menu key gives no place of its own.
    setMenu({x: x || r.left + 20, y: y || r.bottom, items});
  };

  // Dragging is done by hand: the system's own would let other programs and the preview take part.
  const dropFor = (what: Node, e: PointerEvent): Drop | null => {
    const under = document.elementFromPoint(e.clientX, e.clientY);
    if (!under || !tree.current!.contains(under)) return null;
    const row = under.closest<HTMLElement>('[data-kind]');
    const r = row?.getBoundingClientRect();
    const d = dropAt(solution, what, row && {kind: row.dataset.kind as Kind, id: row.dataset.id!}, r ? (e.clientY - r.top) / r.height : 0);
    return d && what.kind === 'group' && isIn(solution, d.parent, what.id) ? null : d;
  };
  const down = (what: Node, e: PointerEvent) => {
    press.current = e.button === 0 && !busy ? {what, x: e.clientX, y: e.clientY, moved: false} : null;
  };
  const moved = (e: PointerEvent) => {
    const p = press.current;
    if (!p || !e.buttons) return;
    if (!p.moved && Math.hypot(e.clientX - p.x, e.clientY - p.y) > 5) {
      p.moved = true;
      tree.current!.setPointerCapture(e.pointerId);
    }
    if (p.moved) setDrag({what: p.what, drop: dropFor(p.what, e)});
  };
  const up = (e: PointerEvent) => {
    // Where it is let go counts, also when the last movement isn't drawn yet.
    const drop = drag && dropFor(drag.what, e);
    if (drop) move(drag.what, drop.parent, drop.before);
    if (drop?.mark === 'into' && drop.parent) toggle(drop.parent, false);
    setDrag(null);
  };
  const cancelDrag = () => {
    press.current = null;
    setDrag(null);
  };
  useEffect(() => {
    if (!drag) return;
    const escape = (e: globalThis.KeyboardEvent) => e.key === 'Escape' && cancelDrag();
    addEventListener('keydown', escape);
    return () => removeEventListener('keydown', escape);
  }, [!drag]);

  const key = (n: Node, e: KeyboardEvent) => {
    if (e.target !== e.currentTarget || e.ctrlKey) return;
    const rows = [...tree.current!.querySelectorAll<HTMLElement>('[data-kind]')];
    const i = rows.indexOf(e.currentTarget as HTMLElement);
    const up = e.key === 'ArrowUp';
    if (e.altKey && (up || e.key === 'ArrowDown')) step(n, up ? -1 : 1)?.();
    else if (up || e.key === 'ArrowDown') rows[i + (up ? -1 : 1)]?.focus();
    else if (e.key === 'Home') rows[0].focus();
    else if (e.key === 'End') rows.at(-1)!.focus();
    else if (n.kind === 'group' && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) toggle(n.id, e.key === 'ArrowLeft');
    else if (e.key === 'Enter' || e.key === ' ') choose(n);
    else return;
    e.preventDefault();
  };
  const choose = (n: Node) => (n.kind === 'group' ? toggle(n.id) : does.open(n.id));

  // One row can be reached with the Tab key, the others from there with the arrow keys.
  const known = (id: string | null) => !!id && (solution.projects.some(p => p.id === id) || solution.groups.some(g => g.id === id));
  const first = solution.groups.find(g => !g.parent)?.id ?? solution.projects[0]?.id;
  const stop = known(focused) ? focused : (current ?? first);
  const row = (n: Node, depth: number, name: string, title: string, className: string, content: ReactNode) => {
    const mark = drag?.drop?.at === n.id ? ` drop-${drag.drop.mark}` : '';
    return (
      <div key={n.id} className={`node ${className}${mark}${drag?.what.id === n.id ? ' dragged' : ''}`} style={{paddingLeft: 6 + depth * 14}} title={title}
        role="treeitem" aria-level={depth + 1} aria-label={name} aria-selected={n.id === current} aria-expanded={n.kind === 'group' ? !closed.has(n.id) : undefined}
        tabIndex={n.id === stop ? 0 : -1} data-kind={n.kind} data-id={n.id}
        onFocus={() => setFocused(n.id)} onKeyDown={e => key(n, e)} onPointerDown={e => down(n, e)}
        onClick={() => !press.current?.moved && choose(n)}
        onContextMenu={e => {
          e.preventDefault();
          showMenu(e.currentTarget, itemsOf(n), e.clientX, e.clientY);
        }}>
        {content}
        <button tabIndex={-1} aria-label={t('Menu of {name}', {name})} onPointerDown={e => e.stopPropagation()} onClick={e => {
          e.stopPropagation();
          showMenu(e.currentTarget, itemsOf(n));
        }}><Icon name="more" /></button>
      </div>
    );
  };
  const project = (p: ProjectItem, depth: number) => {
    const s = p.open ? status[p.id] : undefined;
    return row({kind: 'project', id: p.id}, depth, p.title, p.problem ? `${said(p.problem)}\n${p.path}` : p.path, `project${p.id === current ? ' current' : ''}${p.open || p.library ? '' : ' closed'}`, (
      <>
        <Icon name={p.library ? 'library' : 'book'} />
        <span className="name">{p.title}</span>
        {p.library && !p.problem && <span className="mark">{t('library')}</span>}
        {p.problem && <span className="mark bad">{t('unavailable')}</span>}
        {s?.busy && <span className="mark">{t('working')}</span>}
        {s?.dirty && <span className="dot" role="img" aria-label={t('Not saved')} title={t('Not saved')} />}
      </>
    ));
  };
  const marked = solution.projects.filter(p => p.build_all).length;
  const projects = solution.projects.filter(p => !p.library).length;
  const inside = (parent: string | null, depth: number): ReactNode => (
    <>
      {solution.groups.filter(g => g.parent === parent).map(g => (
        <Fragment key={g.id}>
          {row({kind: 'group', id: g.id}, depth, g.name, g.name, 'group', <><Icon name={closed.has(g.id) ? 'right' : 'down'} size={12} /><Icon name="folder" /><span className="name">{g.name}</span></>)}
          {!closed.has(g.id) && inside(g.id, depth + 1)}
        </Fragment>
      ))}
      {solution.projects.filter(p => p.group === parent).map(p => project(p, depth))}
    </>
  );
  return (
    <nav className="explorer" aria-label={t('Solution')}>
      <div className="solution" title={solution.path ?? undefined}>
        <span className="name">{solution.name}</span>
        <button aria-label={t('Add to the Solution')} title={t('Add a project or a library')} onClick={e => showMenu(e.currentTarget, [
          {text: t('Add project or library…'), does: when(!busy, () => does.addProjects(null))},
          {text: t('New library…'), does: when(!busy, does.newLibrary)},
        ])}><Icon name="plus" /></button>
        <button aria-label={t('New group…')} title={t('New group…')} onClick={() => does.newGroup(null)} disabled={busy}><Icon name="group" /></button>
        <button aria-label={t('Menu of the Solution')} title={t('Rename or close the Solution')} onClick={e => showMenu(e.currentTarget, [
          {text: t('Rename…'), does: when(!busy, does.renameSolution)},
          {text: t('Close Solution'), does: when(!busy, does.closeSolution)},
        ])}><Icon name="more" /></button>
      </div>
      <div className={`tree${drag ? ' dragging' : ''}${drag?.drop && !drag.drop.at ? ' drop-into' : ''}`} role="tree" aria-label={t('Projects')} ref={tree} onPointerMove={moved} onPointerUp={up} onPointerCancel={cancelDrag}>
        {inside(null, 0)}
        {!solution.projects.length && !solution.groups.length && <p className="hint">{t('No projects yet. Add one with the + above, or make one with “New project…” or “Import…” in the File menu.')}</p>}
      </div>
      <div className="all">
        <button onClick={does.buildAll} disabled={busy || building || !marked} title={t('Builds {n} of {all} projects with the profile “{profile}”', {n: marked, all: projects, profile: solution.build_all.profile})}><Icon name="build" />{t('Build All')}</button>
        <button onClick={does.buildAllSettings} disabled={busy || !projects} aria-label={t('Settings of Build All')} title={t('Settings of Build All')}><Icon name="sliders" /></button>
      </div>
      {menu && <Menu at={menu} onClose={() => setMenu(null)} />}
    </nav>
  );
}
