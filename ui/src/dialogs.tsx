// Dialogs.
import {open} from '@tauri-apps/plugin-dialog';
import {type Language, language, LANGUAGES, t} from './i18n';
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
          <button type="button" onClick={onClose}>{action ? t('Cancel') : t('Close')}</button>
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
    const dir = await open({directory: true, title: of === 'project' ? t('Where should the project folder go?') : t('Where should the library folder go?')});
    if (dir) onChange(`${dir.replace(/[\\/]$/, '')}\\${name || (of === 'project' ? 'dictionary' : 'shared')}`);
  };
  return (
    <label>
      {of === 'project' ? t('Project folder') : t('Library folder')}
      <span className="field">
        <input value={value} onChange={e => onChange(e.target.value)} placeholder={t('A new or empty folder')} spellCheck={false} />
        <button type="button" onClick={() => void browse()}>{t('Browse…')}</button>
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
      {t('Add it to the Solution “{name}”', {name: into.name})}
    </label>
  );

export function NewProject({into, onCreate, onClose}: {into: Into; onCreate: (folder: string, title: string, add: boolean) => void; onClose: () => void}) {
  const [title, setTitle] = useState('');
  const [chosen, setFolder] = useState<string | null>(null);
  const [add, setAdd] = useState(!!into);
  // Beside the Solution, unless another folder is named.
  const folder = chosen ?? (into && fileName(title) ? `${into.folder}\\${fileName(title)}` : '');
  return (
    <Dialog title={t('New project')} action={t('Create')} ready={!!title.trim() && !!folder.trim()} onSubmit={() => onCreate(folder.trim(), title, add)} onClose={onClose}>
      <label>
        {t('Dictionary title')}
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
    <Dialog title={t('New shared library')} action={t('Create')} ready={!!name.trim() && !!folder.trim()} onSubmit={() => onCreate(folder.trim(), name)} onClose={onClose}>
      <p className="hint">{t('Holds stylesheets, scripts, fonts, pictures or sounds that several dictionaries use.')}</p>
      <label>
        {t('Name')}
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
  const [folder, setFolder] = useState(`${into?.folder ?? parent(sources[0])}\\${t('{name} project', {name})}`);
  const [add, setAdd] = useState(!!into);
  const [choices, setChoices] = useState<ImportChoices>({expand_compact: false, find_shared: true, format: false, link_anchors: true});
  const box = (name: keyof ImportChoices, text: string, about: string) => (
    <Option checked={choices[name]} onChange={on => setChoices({...choices, [name]: on})} text={text} about={about} />
  );
  return (
    <Dialog title={t('Import into a new project')} action={t('Import')} ready={!!folder.trim()} onSubmit={() => onImport(folder.trim(), choices, add)} onClose={onClose}>
      <p className="files">{sources.map(s => <span key={s}>{s}</span>)}</p>
      <FolderField value={folder} name={name} onChange={setFolder} />
      {box('find_shared', t('Detect shared content'), t('Moves styles, scripts and HTML that all entries begin or end with into the templates.'))}
      {box('link_anchors', t('Keep anchors in redirects'), t('A redirect like @@@LINK=word#part leads to that part of the entry. Without this, it leads to the start. Newer versions you import later are treated the same.'))}
      {box('format', t('Format the HTML'), t('Puts blocks on lines of their own, so that entries are easier to read and edit. The pages look the same, unless a style sheet makes blocks flow like text. Newer versions you import later are formatted too.'))}
      {box('expand_compact', t('Write out MDict’s numbered styles in every entry'), t('Only for dictionaries in MDict’s compact HTML, which can’t be formatted without this.'))}
      <IntoField into={into} add={add} onChange={setAdd} />
    </Dialog>
  );
}

export function NameDialog({title, hint, action, name, onName, onClose}: {title: string; hint?: string; action: string; name: string; onName: (name: string) => void; onClose: () => void}) {
  const [value, setValue] = useState(name);
  return (
    <Dialog title={title} action={action} ready={!!value.trim() && value.trim() !== name} onSubmit={() => onName(value.trim())} onClose={onClose}>
      <label>
        {t('Name')}
        <input value={value} onChange={e => setValue(e.target.value)} onFocus={e => e.target.select()} autoFocus spellCheck={false} />
      </label>
      {hint && <p className="hint">{hint}</p>}
    </Dialog>
  );
}

export function LanguageDialog({onChoose, onClose}: {onChoose: (l: Language) => void; onClose: () => void}) {
  const [chosen, setChosen] = useState(language);
  return (
    <Dialog title={t('Language')} action={t('Use')} ready={chosen !== language} onSubmit={() => onChoose(chosen)} onClose={onClose}>
      {(Object.keys(LANGUAGES) as Language[]).map(l => (
        <label key={l} className="check" lang={l}><input type="radio" name="language" checked={chosen === l} onChange={() => setChosen(l)} />{LANGUAGES[l]}</label>
      ))}
      <p className="hint">{t('Studio saves what you are editing and loads its window again.')}</p>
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
    <Dialog title={t('Move “{title}”', {title: p.title})} action={t('Move')} ready={group !== (p.group ?? '')} onSubmit={() => onChoose(group || null)} onClose={onClose}>
      <label>
        {t('Group')}
        <select value={group} onChange={e => setGroup(e.target.value)} autoFocus>
          <option value="">{t('No group')}</option>
          {solution.groups.map(g => <option key={g.id} value={g.id}>{path(g.id)}</option>)}
        </select>
      </label>
    </Dialog>
  );
}

export function NewEntry({onAdd, onClose}: {onAdd: (headword: string) => void; onClose: () => void}) {
  const [headword, setHeadword] = useState('');
  return (
    <Dialog title={t('New entry')} action={t('Add')} ready={!!headword.trim()} onSubmit={() => onAdd(headword.trim())} onClose={onClose}>
      <label>
        {t('Headword')}
        <input value={headword} onChange={e => setHeadword(e.target.value)} autoFocus />
      </label>
    </Dialog>
  );
}

/** The name of a view: a file beside the others, which they include by it. */
export function NewView({names, onAdd, onClose}: {names: string[]; onAdd: (name: string) => void; onClose: () => void}) {
  const [typed, setTyped] = useState('');
  const name = typed.trim() && typed.trim().replace(/(\.html)?$/i, '.html');
  const fits = /^[\w-][\w.-]*\.html$/.test(name);
  const there = names.some(n => n.toLowerCase() === name.toLowerCase());
  return (
    <Dialog title={t('New view')} action={t('Add')} ready={fits && !there} onSubmit={() => onAdd(name)} onClose={onClose}>
      <label>
        {t('Name')}
        <input value={typed} onChange={e => setTyped(e.target.value)} placeholder="sense.html" spellCheck={false} autoFocus />
      </label>
      <p className={name && (!fits || there) ? 'hint bad' : 'hint'}>{there ? t('There is a view with this name already.') : t('Letters without accents, digits, - and _. Other views put it in by this name.')}</p>
    </Dialog>
  );
}
