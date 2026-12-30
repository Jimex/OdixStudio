// Dialogs.
import {open} from '@tauri-apps/plugin-dialog';
import type {ImportChoices, SolutionView} from './types';
import {type FormEvent, type ReactNode, useEffect, useRef, useState} from 'react';

export function Dialog({title, action, ready, onSubmit, onClose, children}: {
  title: string;
  /** Without one the dialog can only be closed. */
  action?: string;
  ready?: boolean;
  onSubmit?: () => void;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => ref.current!.showModal(), []);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (ready) onSubmit?.();
  };
  return (
    <dialog ref={ref} aria-label={title} onClose={onClose}>
      <form onSubmit={submit}>
        <div className="body">
          <h2>{title}</h2>
          {children}
        </div>
        <div className="buttons">
          {action && <button className="primary" disabled={!ready}>{action}</button>}
          <button type="button" onClick={onClose}>{action ? 'Cancel' : 'Close'}</button>
        </div>
      </form>
    </dialog>
  );
}

const stem = (path: string) => path.replace(/^.*[\\/]/, '').replace(/\.[^.]*$/, '');
export const parent = (path: string) => path.replace(/[\\/][^\\/]*$/, '');
/** `name` as Windows can store it. */
export const fileName = (name: string) => name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').replace(/^ | ?[. ]*$/g, '');

function FolderField({value, name, of = 'project', onChange}: {value: string; name: string; of?: 'project' | 'library'; onChange: (path: string) => void}) {
  const browse = async () => {
    const dir = await open({directory: true, title: `Where should the ${of} folder go?`});
    if (dir) onChange(`${dir.replace(/[\\/]$/, '')}\\${name || (of === 'project' ? 'dictionary' : 'shared')}`);
  };
  return (
    <label>
      {of === 'project' ? 'Project folder' : 'Library folder'}
      <span className="field">
        <input value={value} onChange={e => onChange(e.target.value)} placeholder="A new or empty folder" spellCheck={false} />
        <button type="button" onClick={() => void browse()}>Browse…</button>
      </span>
    </label>
  );
}

/** The open Solution, which a new project can go into. */
type Into = {name: string; folder: string} | null;
const IntoField = ({into, add, onChange}: {into: Into; add: boolean; onChange: (add: boolean) => void}) =>
  into && (
    <label className="check">
      <input type="checkbox" checked={add} onChange={e => onChange(e.target.checked)} />
      Add it to the Solution “{into.name}”
    </label>
  );

export function NewProject({into, onCreate, onClose}: {into: Into; onCreate: (folder: string, title: string, add: boolean) => void; onClose: () => void}) {
  const [title, setTitle] = useState('');
  const [chosen, setFolder] = useState<string | null>(null);
  const [add, setAdd] = useState(!!into);
  // Beside the Solution, unless another folder is named.
  const folder = chosen ?? (into && fileName(title) ? `${into.folder}\\${fileName(title)}` : '');
  return (
    <Dialog title="New project" action="Create" ready={!!title.trim() && !!folder.trim()} onSubmit={() => onCreate(folder.trim(), title, add)} onClose={onClose}>
      <label>
        Dictionary title
        <input value={title} onChange={e => setTitle(e.target.value)} autoFocus />
      </label>
      <FolderField value={folder} name={fileName(title)} onChange={setFolder} />
      <IntoField into={into} add={add} onChange={setAdd} />
    </Dialog>
  );
}

export function NewLibrary({beside, onCreate, onClose}: {beside: string; onCreate: (folder: string, name: string) => void; onClose: () => void}) {
  const [name, setName] = useState('');
  const [chosen, setFolder] = useState<string | null>(null);
  const folder = chosen ?? (fileName(name) ? `${beside}\\${fileName(name)}` : '');
  return (
    <Dialog title="New shared library" action="Create" ready={!!name.trim() && !!folder.trim()} onSubmit={() => onCreate(folder.trim(), name)} onClose={onClose}>
      <p className="hint">Holds stylesheets, scripts, fonts, pictures or sounds that several dictionaries use.</p>
      <label>
        Name
        <input value={name} onChange={e => setName(e.target.value)} autoFocus />
      </label>
      <FolderField of="library" value={folder} name={fileName(name)} onChange={setFolder} />
    </Dialog>
  );
}

/** A checkbox that says what it does. */
export function Option({checked, onChange, text, about}: {checked: boolean; onChange: (on: boolean) => void; text: string; about: string}) {
  return (
    <label className="check option">
      <input type="checkbox" checked={checked} onChange={e => onChange(e.target.checked)} />
      <span>{text}<small>{about}</small></span>
    </label>
  );
}

export function ImportProject({sources, into, onImport, onClose}: {sources: string[]; into: Into; onImport: (folder: string, choices: ImportChoices, add: boolean) => void; onClose: () => void}) {
  const name = stem(sources[0]);
  const [folder, setFolder] = useState(`${into?.folder ?? parent(sources[0])}\\${name} project`);
  const [add, setAdd] = useState(!!into);
  const [choices, setChoices] = useState<ImportChoices>({expand_compact: false, find_shared: true, format: false, link_anchors: true});
  const box = (name: keyof ImportChoices, text: string, about: string) => (
    <Option checked={choices[name]} onChange={on => setChoices({...choices, [name]: on})} text={text} about={about} />
  );
  return (
    <Dialog title="Import into a new project" action="Import" ready={!!folder.trim()} onSubmit={() => onImport(folder.trim(), choices, add)} onClose={onClose}>
      <p className="files">{sources.map(s => <span key={s}>{s}</span>)}</p>
      <FolderField value={folder} name={name} onChange={setFolder} />
      {box('find_shared', 'Detect shared content', 'Moves styles, scripts and HTML that all entries begin or end with into the templates.')}
      {box('link_anchors', 'Keep anchors in redirects', 'A redirect like @@@LINK=word#part leads to that part of the entry. Without this, it leads to the start. Newer versions you import later are treated the same.')}
      {box('format', 'Format the HTML', 'Puts blocks on lines of their own, so that entries are easier to read and edit. The pages look the same, unless a style sheet makes blocks flow like text. Newer versions you import later are formatted too.')}
      {box('expand_compact', 'Write out MDict’s numbered styles in every entry', 'Only for dictionaries in MDict’s compact HTML, which can’t be formatted without this.')}
      <IntoField into={into} add={add} onChange={setAdd} />
    </Dialog>
  );
}

export function NameDialog({title, hint, action, name, onName, onClose}: {title: string; hint?: string; action: string; name: string; onName: (name: string) => void; onClose: () => void}) {
  const [value, setValue] = useState(name);
  return (
    <Dialog title={title} action={action} ready={!!value.trim() && value.trim() !== name} onSubmit={() => onName(value.trim())} onClose={onClose}>
      <label>
        Name
        <input value={value} onChange={e => setValue(e.target.value)} onFocus={e => e.target.select()} autoFocus spellCheck={false} />
      </label>
      {hint && <p className="hint">{hint}</p>}
    </Dialog>
  );
}

export function ChooseGroup({solution, project, onChoose, onClose}: {solution: SolutionView; project: string; onChoose: (group: string | null) => void; onClose: () => void}) {
  const p = solution.projects.find(x => x.id === project)!;
  const [group, setGroup] = useState(p.group ?? '');
  // Groups in groups, by their whole path.
  const path = (id: string): string => {
    const g = solution.groups.find(x => x.id === id)!;
    return g.parent ? `${path(g.parent)} / ${g.name}` : g.name;
  };
  return (
    <Dialog title={`Move “${p.title}”`} action="Move" ready={group !== (p.group ?? '')} onSubmit={() => onChoose(group || null)} onClose={onClose}>
      <label>
        Group
        <select value={group} onChange={e => setGroup(e.target.value)} autoFocus>
          <option value="">No group</option>
          {solution.groups.map(g => <option key={g.id} value={g.id}>{path(g.id)}</option>)}
        </select>
      </label>
    </Dialog>
  );
}

export function NewEntry({onAdd, onClose}: {onAdd: (headword: string) => void; onClose: () => void}) {
  const [headword, setHeadword] = useState('');
  return (
    <Dialog title="New entry" action="Add" ready={!!headword.trim()} onSubmit={() => onAdd(headword.trim())} onClose={onClose}>
      <label>
        Headword
        <input value={headword} onChange={e => setHeadword(e.target.value)} autoFocus />
      </label>
    </Dialog>
  );
}
