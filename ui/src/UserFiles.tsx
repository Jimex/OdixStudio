// The author's own files, which a build puts into the dictionary as they are.
import {ask, open} from '@tauri-apps/plugin-dialog';
import {type FormEvent, useEffect, useState} from 'react';
import {api, failure} from './api';
import {t} from './i18n';
import {copyInto} from './Media';
import {size} from './Snapshots';
import type {UserFiles as Files} from './types';
import {files} from './words';

export function UserFiles({project, active, writable}: {project: string; active: boolean; writable: boolean}) {
  const [list, setList] = useState<Files | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{name: string; to: string} | null>(null);
  /** Does something and shows what is there afterwards. */
  const act = async (f: () => Promise<unknown>) => {
    setProblem(null);
    try {
      await f();
    } catch (e) {
      setProblem(failure(e).message);
    }
    await api.userFiles(project).then(setList, e => setProblem(failure(e).message));
  };
  useEffect(() => {
    if (active) void act(async () => {});
  }, [active, project]);

  const replace = async (name: string) => {
    const from = await open({title: t('Which file should take the place of {name}?', {name})});
    if (!from) return;
    if (!(await ask(t('Replace {name}?\n\nWhat is in it now can’t be brought back by Undo.', {name}), {title: 'ODIX Studio', kind: 'warning', okLabel: t('Replace'), cancelLabel: t('Cancel')}))) return;
    await api.replaceUserFile(project, name, from);
  };
  const remove = async (name: string) => {
    if (await ask(t('Delete {name}?\n\nUndo can’t bring it back.', {name}), {title: 'ODIX Studio', kind: 'warning', okLabel: t('Delete'), cancelLabel: t('Cancel')})) await api.removeUserFile(project, name);
  };
  const rename = (e: FormEvent) => {
    e.preventDefault();
    if (!renaming) return;
    void act(async () => {
      if (renaming.to !== renaming.name) await api.renameUserFile(project, renaming.name, renaming.to);
      setRenaming(null);
    });
  };
  return (
    <section className="own-files" aria-label={t('Your own files')}>
      <h2>{t('Your own files')}</h2>
      <p className="hint">{t('A build puts these files into the dictionary, where your own app can read them. Other readers ignore them. Changes here are made at once; undo and snapshots don’t cover them.')}</p>
      {problem && <div className="notice error" role="alert">{problem}</div>}
      <div className="table">
        <div className="line">
          <button onClick={() => void act(() => copyInto(t('your own files'), (chosen, over) => api.addUserFiles(project, chosen, over)))} disabled={!writable}>{t('Add files…')}</button>
          <button onClick={() => void act(() => api.openUserFolder(project))}>{t('Open folder')}</button>
          <span className="grow" />
          {!!list?.total && <span className="count">{list.total > list.files.length ? t('The first {n} of {all} files, {size}', {n: list.files.length, all: list.total, size: size(list.size)}) : t('{files}, {size}', {files: files(list.total), size: size(list.size)})}</span>}
        </div>
        {list?.files.map(f => (
          <div key={f.name} className="line">
            {renaming?.name === f.name ? (
              <form className="grow renaming" onSubmit={rename}>
                <input autoFocus value={renaming.to} onChange={e => setRenaming({...renaming, to: e.target.value})} onKeyDown={e => e.key === 'Escape' && setRenaming(null)} spellCheck={false} aria-label={t('New name of {name}', {name: f.name})} title={t('With / for folders')} />
                <button className="primary" disabled={!renaming.to.trim()}>{t('Rename')}</button>
                <button type="button" onClick={() => setRenaming(null)}>{t('Cancel')}</button>
              </form>
            ) : (
              <>
                <span className="grow">{f.name}</span>
                <span className="count">{size(f.size)}</span>
                <button onClick={() => setRenaming({name: f.name, to: f.name})} disabled={!writable} aria-label={t('Rename {name}', {name: f.name})}>{t('Rename…')}</button>
                <button onClick={() => void act(() => replace(f.name))} disabled={!writable} aria-label={t('Replace {name}', {name: f.name})}>{t('Replace…')}</button>
                <button onClick={() => void act(() => remove(f.name))} disabled={!writable} aria-label={t('Delete {name}', {name: f.name})}>{t('Delete…')}</button>
              </>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}
