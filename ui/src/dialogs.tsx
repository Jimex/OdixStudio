// Dialogs.
import {open} from '@tauri-apps/plugin-dialog';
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
        <h2>{title}</h2>
        {children}
        <div className="buttons">
          <button type="button" onClick={onClose}>{action ? 'Cancel' : 'Close'}</button>
          {action && <button className="primary" disabled={!ready}>{action}</button>}
        </div>
      </form>
    </dialog>
  );
}

const stem = (path: string) => path.replace(/^.*[\\/]/, '').replace(/\.[^.]*$/, '');
const parent = (path: string) => path.replace(/[\\/][^\\/]*$/, '');
/** `name` as Windows can store it. */
const fileName = (name: string) => name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').replace(/^ | ?[. ]*$/g, '');

function FolderField({value, name, onChange}: {value: string; name: string; onChange: (path: string) => void}) {
  const browse = async () => {
    const dir = await open({directory: true, title: 'Where should the project folder go?'});
    if (dir) onChange(`${dir.replace(/[\\/]$/, '')}\\${name || 'dictionary'}`);
  };
  return (
    <label>
      Project folder
      <span className="field">
        <input value={value} onChange={e => onChange(e.target.value)} placeholder="A new or empty folder" spellCheck={false} />
        <button type="button" onClick={() => void browse()}>Browse…</button>
      </span>
    </label>
  );
}

export function NewProject({onCreate, onClose}: {onCreate: (folder: string, title: string) => void; onClose: () => void}) {
  const [title, setTitle] = useState('');
  const [folder, setFolder] = useState('');
  return (
    <Dialog title="New project" action="Create" ready={!!title.trim() && !!folder.trim()} onSubmit={() => onCreate(folder.trim(), title)} onClose={onClose}>
      <label>
        Dictionary title
        <input value={title} onChange={e => setTitle(e.target.value)} autoFocus />
      </label>
      <FolderField value={folder} name={fileName(title)} onChange={setFolder} />
    </Dialog>
  );
}

export function ImportProject({sources, onImport, onClose}: {sources: string[]; onImport: (folder: string, expandCompact: boolean) => void; onClose: () => void}) {
  const name = stem(sources[0]);
  const [folder, setFolder] = useState(`${parent(sources[0])}\\${name} project`);
  const [expand, setExpand] = useState(false);
  return (
    <Dialog title="Import into a new project" action="Import" ready={!!folder.trim()} onSubmit={() => onImport(folder.trim(), expand)} onClose={onClose}>
      <p className="files">{sources.map(s => <span key={s}>{s}</span>)}</p>
      <FolderField value={folder} name={name} onChange={setFolder} />
      <label className="check">
        <input type="checkbox" checked={expand} onChange={e => setExpand(e.target.checked)} />
        Write out MDict’s numbered styles in every entry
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
