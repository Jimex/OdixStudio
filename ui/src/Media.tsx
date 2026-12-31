// Where the project's pictures, sounds, styles and scripts come from.
import {ask, open} from '@tauri-apps/plugin-dialog';
import {useEffect, useRef, useState} from 'react';
import {api, failure} from './api';
import {join, said, t} from './i18n';
import type {Run} from './jobs';
import {ChooseFiles} from './Library';
import type {LibraryUse, MediaFiles, MediaSource} from './types';
import {files as countFiles} from './words';

const nameOf = (s: MediaSource | undefined) => s?.library?.name ?? s?.path;

/** Asks for files and copies them into a folder. False when nothing was copied. */
export async function copyInto(folder: string, copy: (files: string[], replace: boolean) => Promise<string[]>): Promise<boolean> {
  const chosen = await open({title: t('Copy files into {folder}', {folder}), multiple: true});
  if (!chosen?.length) return false;
  const there = await copy(chosen, false);
  if (there.length === 0) return true;
  const names = join(there.slice(0, 5)) + (there.length > 5 ? '…' : '');
  if (!(await ask(t(there.length === 1 ? 'This file is in {folder} already: {names}\n\nReplace?' : '{n} files are in {folder} already: {names}\n\nReplace?', {n: there.length, folder, names}), {title: 'ODIX Studio', kind: 'warning', okLabel: t('Replace'), cancelLabel: t('Cancel')}))) return false;
  await copy(chosen, true);
  return true;
}

export function FileList({files, sources, query, onQuery}: {files: MediaFiles; sources: MediaSource[]; query: string; onQuery: (q: string) => void}) {
  return (
    <>
      <div className="filter">
        <input type="search" value={query} placeholder={t('Filter files')} aria-label={t('Filter media files')} spellCheck={false} onChange={e => onQuery(e.target.value)} />
      </div>
      <div className="table files" aria-label={t('Media files')}>
        {files.files.map(f => (
          <div key={`${f.source} ${f.path}`} className="line">
            <span className="grow">{f.path}</span>
            {f.hidden && <span className="mark needs-review">{t('not used')}</span>}
            <span className="quiet">{nameOf(sources[f.source])}</span>
          </div>
        ))}
      </div>
      {files.total > files.files.length && <p className="hint">{t('The first {n} of {all} files. Filter to see others.', {n: files.files.length, all: files.total})}</p>}
    </>
  );
}

export function Media({project, active, shared, writable, busy, run, onChange}: {
  project: string;
  active: boolean;
  /** Goes up when files of a library were changed. */
  shared: number;
  writable: boolean;
  busy: boolean;
  run: Run;
  onChange: () => void;
}) {
  const [sources, setSources] = useState<MediaSource[] | null>(null);
  const [query, setQuery] = useState('');
  const [files, setFiles] = useState<MediaFiles>({total: 0, files: []});
  const [problem, setProblem] = useState<string | null>(null);
  const [choosing, setChoosing] = useState<LibraryUse | null>(null);
  const calls = useRef(0);

  const find = async (q: string) => {
    const call = ++calls.current;
    const f = await api.mediaFiles(project, q);
    if (call === calls.current) setFiles(f);
  };
  /** Does something and shows what is there afterwards. */
  const act = async (f: () => Promise<unknown>) => {
    setProblem(null);
    try {
      await f();
    } catch (e) {
      const x = failure(e);
      if (x.code !== 'cancelled') setProblem(x.message);
    }
    setSources(await api.media(project));
    await find(query);
  };
  useEffect(() => {
    if (active) void act(async () => {});
  }, [active, project, shared]);

  const add = (path: string) =>
    act(async () => {
      await run(t('Adding media'), progress => api.addMediaSource(project, path, progress));
      onChange();
    });
  const addFolder = async () => {
    const path = await open({title: t('Add a folder of media'), directory: true});
    if (path) await add(path);
  };
  const addPackage = async () => {
    const path = await open({title: t('Add a package of media'), filters: [{name: t('ZIP or MDD'), extensions: ['zip', 'mdd']}]});
    if (path) await add(path);
  };
  const addFiles = (source: string) =>
    act(async () => {
      if (await copyInto(source, (chosen, replace) => api.addMediaFiles(project, source, chosen, replace))) onChange();
    });
  const change = (f: () => Promise<unknown>) =>
    act(async () => {
      await f();
      onChange();
    });
  const arrange = (paths: string[]) => change(() => api.setMedia(project, paths));
  const chooseLibrary = (title: string) => open({title, filters: [{name: t('ODIX library'), extensions: ['odixlib']}]});
  const addLibrary = async () => {
    const path = await chooseLibrary(t('Use a shared library'));
    if (path) await change(() => api.addLibrary(project, path));
  };
  const locate = async (l: LibraryUse) => {
    const path = await chooseLibrary(t('Where is the library now?'));
    if (path) await change(() => api.locateLibrary(project, l.id, path));
  };
  const ownCopy = (l: LibraryUse) => change(() => run(t('Copying the library’s files'), progress => api.ownCopy(project, l.id, progress)));
  const move = (i: number, by: -1 | 1) => {
    const paths = sources!.map(s => s.path);
    [paths[i], paths[i + by]] = [paths[i + by], paths[i]];
    void arrange(paths);
  };
  const off = !writable || busy;
  return (
    <div className="scroll">
      <div className="bar">
        <button onClick={() => void addFolder()} disabled={off}>{t('Add folder…')}</button>
        <button onClick={() => void addPackage()} disabled={off}>{t('Add ZIP or MDD…')}</button>
        <button onClick={() => void addLibrary()} disabled={off}>{t('Add library…')}</button>
        <button onClick={() => void act(async () => onChange())}>{t('Look again')}</button>
      </div>
      {problem && <div className="notice error" role="alert">{problem}</div>}
      <p className="hint">{t('When several sources have a file of the same path, the first one is used. A folder outside the project, and any MDD file, is packed into a new ZIP in the project. A shared library stays where it is, and a build takes its files as they are then.')}</p>
      <div className="table" aria-label={t('Media sources')}>
        {sources?.map((s, i) => (
          <div key={s.path} className="line">
            <span className="grow" title={s.library ? s.path : undefined}>
              <b>{nameOf(s)}</b>{' '}
              <span className="quiet">{t(s.library?.only ? '{kind}, {n} of {files}' : '{kind}, {files}', {kind: s.library ? t('shared') : s.is_zip ? 'ZIP' : t('folder'), n: s.files, files: countFiles(s.library?.files ?? s.files)})}</span>
              {s.problem && <span className="bad"> {said(s.problem)}</span>}
              {!!s.library?.nothing.length && <span className="bad"> {t('Not in the library: {names}', {names: join(s.library.nothing)})}</span>}
            </span>
            {s.library && (s.library.name === null ? (
              <button onClick={() => void locate(s.library!)} disabled={off}>{t('Locate…')}</button>
            ) : (
              <>
                <button onClick={() => setChoosing(s.library)} disabled={off}>{t('Choose files…')}</button>
                <button onClick={() => void ownCopy(s.library!)} disabled={off || !!s.problem || !s.files} title={t('Copies the files this project takes into a ZIP of its own. Later changes of the library no longer reach it.')}>{t('Make own copy')}</button>
                <button onClick={() => void act(() => api.openMediaFolder(project, s.path))}>{t('Open folder')}</button>
              </>
            ))}
            {!s.is_zip && !s.library && <button onClick={() => void addFiles(s.path)} disabled={off}>{t('Add files…')}</button>}
            {!s.is_zip && !s.library && <button onClick={() => void act(() => api.openMediaFolder(project, s.path))}>{t('Open folder')}</button>}
            <button onClick={() => move(i, -1)} disabled={off || i === 0} aria-label={t('Move {name} up', {name: nameOf(s) ?? ''})} title={t('Search this one earlier')}>↑</button>
            <button onClick={() => move(i, 1)} disabled={off || i === sources.length - 1} aria-label={t('Move {name} down', {name: nameOf(s) ?? ''})} title={t('Search this one later')}>↓</button>
            <button onClick={() => void arrange(sources.filter(x => x !== s).map(x => x.path))} disabled={off} title={t('Take it out of the project. The files stay on the disk.')}>{t('Remove from project')}</button>
          </div>
        ))}
        {sources?.length === 0 && <p className="empty">{t('This project has no media.')}</p>}
      </div>
      <FileList files={files} sources={sources ?? []} query={query} onQuery={q => {
        setQuery(q);
        void find(q);
      }} />
      {choosing && <ChooseFiles project={project} library={choosing} name={choosing.name ?? ''} onClose={() => setChoosing(null)} onChoose={only => {
        setChoosing(null);
        void change(() => api.setLibraryFiles(project, choosing.id, only));
      }} />}
    </div>
  );
}
