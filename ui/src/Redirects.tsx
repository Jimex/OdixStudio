// The redirects: keys that lead to an entry under another headword.
import {type FormEvent, useCallback, useEffect, useRef, useState} from 'react';
import {api, failure} from './api';
import {t} from './i18n';
import type {Changed, RedirectRow, RedirectTarget, RedirectView} from './types';
import {VirtualList} from './VirtualList';
import {redirects} from './words';

const id = (r: RedirectRow) => r.uid;
const draw = (r: RedirectRow) => (
  <>
    <span className="head">{r.key}</span>
    <span className="to">→</span>
    <span className="head">{r.target || t('a deleted entry')}</span>
    {r.anchor !== null && <span className="mark" title={t('The place in the entry it leads to')}>#{r.anchor}</span>}
    {r.entry && <span className="mark">{t('one entry')}</span>}
    {!r.leads && <span className="mark bad">{t('leads nowhere')}</span>}
  </>
);
const NEW = {uid: null as string | null, key: '', target: '', anchor: '', entry: null as string | null};
const formOf = (r: RedirectRow) => ({uid: r.uid, key: r.key, target: r.target, anchor: r.anchor ?? '', entry: r.entry});

export function Redirects({project, active, writable, revision, query, onQuery, current, change, onFollow}: {
  project: string;
  active: boolean;
  writable: boolean;
  /** Changes with the redirects. */
  revision: number;
  query: string;
  onQuery: (q: string) => void;
  /** The entry open in the editor. */
  current: {uid: string; headword: string} | null;
  change: (f: () => Promise<Changed>) => Promise<boolean>;
  /** `anchor`: empty where the redirect has none. */
  onFollow: (word: string, uid: string | null, anchor: string) => void;
}) {
  const [view, setView] = useState<RedirectView>({gen: 0, total: 0, first: [], position: null});
  const [shown, setShown] = useState('');
  const [form, setForm] = useState(NEW);
  const [position, setPosition] = useState<number | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const keyField = useRef<HTMLInputElement>(null);
  const calls = useRef(0);
  const seen = useRef(revision);
  const fetch = useCallback((gen: number, start: number, count: number) => api.redirectRows(project, gen, start, count), [project]);

  useEffect(() => {
    if (!active) return;
    const call = ++calls.current;
    const uid = form.uid;
    api.redirects(project, query, uid).then(
      async v => {
        // Undo and redo may have changed the redirect in the form, or taken it away.
        const row = uid && seen.current !== revision ? v.position === null ? null : (await fetch(v.gen, v.position, 1))?.[0] : undefined;
        if (call !== calls.current) return;
        seen.current = revision;
        if (row !== undefined) setForm(row ? formOf(row) : NEW);
        setView(v);
        setShown(query);
        setPosition(v.position);
        setProblem(null);
      },
      e => call === calls.current && setProblem(failure(e).message),
    );
  }, [project, active, query, revision, form.uid === null]);

  const target: RedirectTarget = form.entry ? {kind: 'entry', to: form.entry} : {kind: 'headword', to: form.target};
  const ready = writable && !!form.key.trim() && (!!form.entry || !!form.target.trim());
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    void change(async () => {
      if (form.uid) return api.setRedirect(project, form.uid, form.key, target, form.anchor);
      const [, r] = await api.addRedirect(project, form.key.trim(), target, form.anchor);
      // Ready for the next one that leads to the same place.
      setForm(f => ({...f, key: ''}));
      keyField.current?.focus();
      return r;
    });
  };
  const start = () => {
    setForm({...NEW, target: current?.headword ?? ''});
    setPosition(null);
    keyField.current?.focus();
  };
  const remove = () => {
    const uid = form.uid;
    if (!uid) return;
    void change(() => api.deleteRedirect(project, uid)).then(ok => ok && start());
  };
  return (
    <>
      <form className="bar" onSubmit={submit}>
        <label>{t('Key')}<input ref={keyField} value={form.key} onChange={e => setForm({...form, key: e.target.value})} readOnly={!writable} aria-label={t('Redirect key')} spellCheck={false} /></label>
        <label>{t('Leads to')}<input value={form.target} onChange={e => setForm({...form, target: e.target.value})} readOnly={!writable || !!form.entry} aria-label={t('Redirect target')} spellCheck={false} /></label>
        <label title={t('The id of an element in the entry. Empty: the entry’s start.')}>{t('Anchor')}<input value={form.anchor} onChange={e => setForm({...form, anchor: e.target.value})} readOnly={!writable} placeholder={t('Start of the entry')} aria-label={t('Redirect anchor')} spellCheck={false} /></label>
        <button className="primary" disabled={!ready}>{form.uid ? t('Save redirect') : t('Add redirect')}</button>
        {form.uid && <button type="button" onClick={start} disabled={!writable}>{t('New redirect')}</button>}
        {form.uid && <button type="button" onClick={remove} disabled={!writable}>{t('Delete redirect')}</button>}
        {form.uid && <button type="button" onClick={() => onFollow(form.target, form.entry, form.anchor.trim().replace(/^#/, ''))}>{t('Show entry')}</button>}
        {(form.entry || current) && (
          <label className="check">
            <input type="checkbox" checked={!!form.entry} disabled={!writable} onChange={e => setForm(e.target.checked && current ? {...form, entry: current.uid, target: current.headword} : {...form, entry: null})} />
            {form.entry && form.entry !== current?.uid ? t('Only one entry of this headword') : t('Only the entry “{headword}” that is open in the editor', {headword: current?.headword ?? ''})}
          </label>
        )}
      </form>
      {problem && <div className="notice error" role="alert">{problem}</div>}
      <div className="filter"><input type="search" value={query} onChange={e => onQuery(e.target.value)} placeholder={t('Filter by key or target')} aria-label={t('Filter redirects')} spellCheck={false} /></div>
      <VirtualList label={t('Redirects')} view={view} fetch={fetch} id={id} draw={draw} filter={shown} selected={form.uid} position={position} onOpen={r => onFollow(r.target, r.entry, r.anchor ?? '')}
        onSelect={(r, i) => {
          setForm(formOf(r));
          setPosition(i);
        }} />
      <footer>{redirects(view.total)}</footer>
    </>
  );
}
