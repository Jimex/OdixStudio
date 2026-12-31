// Shared libraries: the page of one, and which of its files a project takes.
import {useEffect, useRef, useState} from 'react';
import {api, failure} from './api';
import {Dialog} from './dialogs';
import {said, t} from './i18n';
import {copyInto, FileList} from './Media';
import type {LibraryFolder, LibraryUse, LibraryView, MediaFiles} from './types';
import {files as countFiles} from './words';

/** A library of the Solution. What is changed here reaches every project that uses it. */
export function LibraryPage({library, titleOf, onOpen, onChange}: {library: string; titleOf: (project: string) => string; onOpen: (project: string) => void; onChange: () => void}) {
  const [view, setView] = useState<LibraryView | null>(null);
  const [query, setQuery] = useState('');
  const queryRef = useRef('');
  const [files, setFiles] = useState<MediaFiles>({total: 0, files: []});
  const [problem, setProblem] = useState<string | null>(null);
  const calls = useRef(0);

  const find = async (q: string) => {
    const call = ++calls.current;
    const f = await api.libraryFiles(library, q);
    if (call === calls.current) setFiles(f);
  };
  const act = async (f: () => Promise<unknown>) => {
    setProblem(null);
    try {
      await f();
    } catch (e) {
      setProblem(failure(e).message);
    }
    try {
      setView(await api.library(library));
      await find(queryRef.current);
    } catch (e) {
      setView(null);
      setProblem(failure(e).message);
    }
  };
  useEffect(() => {
    // Files may have been put into its folder meanwhile.
    const look = () => void act(async () => onChange());
    void act(async () => {});
    addEventListener('focus', look);
    return () => removeEventListener('focus', look);
  }, []);

  const addFiles = (source: string) =>
    act(async () => {
      if (await copyInto(source, (chosen, replace) => api.addLibraryFiles(library, source, chosen, replace))) onChange();
    });
  return (
    <section className="library-page scroll" aria-label={t('Library')}>
      {view && <h1>{view.name}</h1>}
      {problem && <div className="notice error" role="alert">{problem}</div>}
      {view && (
        <>
          <p className="hint">{t('A shared library. Projects use its files as they are when they are built, so a change here reaches all of them with their next build.')}<br /><code>{view.path}</code></p>
          <h2>{t('Used by')}</h2>
          <div className="table" aria-label={t('Projects that use the library')}>
            {view.used_by.map(id => <button key={id} className="line" onClick={() => onOpen(id)}>{titleOf(id)}</button>)}
            {view.used_by.length === 0 && <p className="empty">{t('No project of this Solution uses it yet. Add it on the Media tab of a project.')}</p>}
          </div>
          <h2>{t('Files')}</h2>
          <div className="table" aria-label={t('Media sources')}>
            {view.sources.map(s => (
              <div key={s.path} className="line">
                <span className="grow"><b>{s.path}</b> <span className="quiet">{t('{kind}, {files}', {kind: s.is_zip ? 'ZIP' : t('folder'), files: countFiles(s.files)})}</span>{s.problem && <span className="bad"> {said(s.problem)}</span>}</span>
                {!s.is_zip && <button onClick={() => void addFiles(s.path)}>{t('Add files…')}</button>}
                {!s.is_zip && <button onClick={() => void act(() => api.openLibraryFolder(library, s.path))}>{t('Open folder')}</button>}
              </div>
            ))}
          </div>
          <FileList files={files} sources={view.sources} query={query} onQuery={q => {
            queryRef.current = q;
            setQuery(q);
            void find(q);
          }} />
        </>
      )}
    </section>
  );
}

/** Chooses the files and folders a project takes. `only` is null for all of them. */
export function ChooseFiles({project, library, name, onChoose, onClose}: {project: string; library: LibraryUse; name: string; onChoose: (only: string[] | null) => void; onClose: () => void}) {
  const [all, setAll] = useState(!library.only);
  const [picked, setPicked] = useState(new Set(library.only ?? []));
  const [folders, setFolders] = useState<Record<string, LibraryFolder>>({});
  const [open, setOpen] = useState(new Set<string>());
  const [problem, setProblem] = useState<string | null>(null);

  const load = async (folder: string) => {
    try {
      const f = await api.libraryFolder(project, library.id, folder);
      setFolders(old => ({...old, [folder]: f}));
    } catch (e) {
      setProblem(failure(e).message);
    }
  };
  useEffect(() => void load(''), []);
  const flip = (set: Set<string>, item: string) => {
    const next = new Set(set);
    if (!next.delete(item)) next.add(item);
    return next;
  };
  const toggle = (folder: string) => {
    setOpen(flip(open, folder));
    if (!folders[folder]) void load(folder);
  };
  /** Whether a folder it is in was chosen. */
  const covered = (path: string) => [...picked].some(p => p !== path && p.endsWith('/') && path.startsWith(p));
  const box = (path: string, text: string) => (
    <label className="check">
      <input type="checkbox" checked={picked.has(path) || covered(path)} disabled={covered(path)} onChange={() => setPicked(flip(picked, path))} aria-label={path} />
      {text}
    </label>
  );
  const level = (folder: string) => (
    <div className="level">
      {folders[folder]?.entries.map(e => {
        const isFolder = e.path.endsWith('/');
        return (
          <div key={e.path}>
            <div className="choice">
              {isFolder ? <button type="button" onClick={() => toggle(e.path)} aria-label={t('Show {name}', {name: e.path})} aria-expanded={open.has(e.path)}>{open.has(e.path) ? '▾' : '▸'}</button> : <span />}
              {box(e.path, e.path.slice(folder.length))}
              {isFolder && <span className="quiet">{countFiles(e.files)}</span>}
            </div>
            {open.has(e.path) && level(e.path)}
          </div>
        );
      })}
      {!!folders[folder]?.more && <p className="hint">{t('and {n} more, which can only be taken with their folder', {n: folders[folder].more})}</p>}
    </div>
  );
  return (
    <Dialog title={t('Files from “{name}”', {name})} action={t('Save')} ready={all || picked.size > 0} onSubmit={() => onChoose(all ? null : [...picked].filter(p => !covered(p)).sort())} onClose={onClose}>
      <label className="check"><input type="radio" checked={all} onChange={() => setAll(true)} /> {t('Take all files, also those that are added later')}</label>
      <label className="check"><input type="radio" checked={!all} onChange={() => setAll(false)} /> {t('Take only these files and folders:')}</label>
      {problem && <p className="bad" role="alert">{problem}</p>}
      <fieldset className="marks choices" disabled={all} aria-label={t('Files to take')}>
        {library.nothing.map(p => <div key={p} className="choice"><span />{box(p, p)}<span className="bad">{t('not in the library')}</span></div>)}
        {level('')}
      </fieldset>
    </Dialog>
  );
}
