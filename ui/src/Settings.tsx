// The dictionary's settings, from the project's manifest.
import {ask} from '@tauri-apps/plugin-dialog';
import {type ReactNode, type Ref, useEffect, useImperativeHandle, useState} from 'react';
import {api, failure} from './api';
import {t, tx} from './i18n';
import type {Run} from './jobs';
import {Styles} from './Styles';
import type {Settings as Values} from './types';
import {UserFiles} from './UserFiles';

export interface SettingsHandle {
  /** Saves what was changed. Fails with a text. */
  save: () => Promise<void>;
}

const Field = ({label, hint, children}: {label: string; hint?: string; children: ReactNode}) => (
  <label className="setting">
    <span>{label}</span>
    <span>{children}{hint && <small>{hint}</small>}</span>
  </label>
);

/** Why a text can't be the author's own properties. The backend looks again when it saves. */
function notAnObject(text: string): string | null {
  if (!text.trim()) return null;
  try {
    const v: unknown = JSON.parse(text);
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? null : t('It has to be an object: { … }');
  } catch (e) {
    return t('It isn’t valid JSON: {problem}', {problem: (e as Error).message});
  }
}

export function Settings({project, active, revision, writable, version, run, onDirty, onSaved, ref}: {
  project: string;
  active: boolean;
  /** Of the entries. */
  revision: number;
  writable: boolean;
  /** Changes when they were changed elsewhere. */
  version: number;
  run: Run;
  onDirty: (dirty: boolean) => void;
  onSaved: () => Promise<void>;
  ref?: Ref<SettingsHandle>;
}) {
  const [saved, setSaved] = useState<Values | null>(null);
  const [s, setS] = useState<Values | null>(null);
  const [languages, setLanguages] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [used, setUsed] = useState<Map<number, number> | null>(null);
  const show = (v: Values) => {
    setSaved(v);
    setS(v);
    setLanguages(v.languages.join(', '));
  };
  useEffect(() => void api.settings(project).then(show, e => setProblem(failure(e).message)), [project, version]);

  const bare = (v: string[]) => v.map(x => x.trim()).filter(Boolean);
  const now = s && {...s, json: {no_search: bare(s.json.no_search), markup: bare(s.json.markup), words: bare(s.json.words)}, languages: languages === saved?.languages.join(', ') ? s.languages : languages.split(',').map(l => l.trim()).filter(Boolean)};
  const dirty = JSON.stringify(now) !== JSON.stringify(saved);
  useEffect(() => onDirty(dirty), [dirty]);
  const compact = saved?.content === 'html-compact';
  useEffect(() => {
    if (!active || !compact) return;
    const count = api.styleUse(project, saved!.styles, () => {});
    let wanted = true;
    count.result.then(u => wanted && setUsed(new Map(u.used)), e => wanted && setProblem(failure(e).message));
    return () => {
      wanted = false;
      void api.cancel(count.id);
    };
  }, [active, compact, project, version, revision]);
  /** Entries whose HTML changes no longer fit the edits that readers made to them. */
  const maySave = async (v: Values) => {
    if (v.content !== 'html-compact' || JSON.stringify(v.styles) === JSON.stringify(saved!.styles)) return true;
    const {changed} = await run(t('Looking for the entries that use the styles'), progress => api.styleUse(project, v.styles, progress));
    if (!changed) return true;
    return ask(changed === 1 ? t('1 entry uses the styles you changed.\n\nOnce you publish, edits that readers made to this entry in DictTango no longer match the new text. Undo doesn’t cover this change.') : t('{n} entries use the styles you changed.\n\nOnce you publish, edits that readers made to these entries in DictTango no longer match the new text. Undo doesn’t cover this change.', {n: changed}), {title: 'ODIX Studio', kind: 'warning', okLabel: t('Save'), cancelLabel: t('Cancel')});
  };
  const save = async () => {
    if (!now || !dirty) return;
    setProblem(null);
    try {
      if (!(await maySave(now))) throw {code: 'cancelled', message: 'cancelled'};
      await run(t('Saving the settings'), progress => api.saveSettings(project, now, progress));
      await onSaved();
    } catch (e) {
      const x = failure(e);
      if (x.code !== 'cancelled') setProblem(x.code === 'changed-on-disk' ? t('Another program changed the settings meanwhile. “Revert” reads them again; what you changed here is then lost.') : x.message);
      throw e;
    }
  };
  useImperativeHandle(ref, () => ({save}));
  const revert = async () => {
    setProblem(null);
    try {
      await run(t('Reading the settings'), progress => api.reloadSettings(project, progress));
      show(await api.settings(project));
      await onSaved();
    } catch (e) {
      setProblem(failure(e).message);
    }
  };
  if (!s || !saved) return problem && <div className="notice error" role="alert">{problem}</div>;
  const set = (part: Partial<Values>) => setS({...s, ...part});
  const text = (name: 'title' | 'author' | 'licence' | 'strip_chars' | 'file_name') => <input value={s[name]} onChange={e => set({[name]: e.target.value})} spellCheck={false} />;
  const fields = (name: keyof Values['json'], label: string, hint: string) => (
    <Field label={label} hint={hint}><textarea className="code" rows={Math.min(10, Math.max(2, s.json[name].length + 1))} value={s.json[name].join('\n')} onChange={e => set({json: {...s.json, [name]: e.target.value.split('\n')}})} spellCheck={false} /></Field>
  );
  const notJson = notAnObject(s.custom);
  const keys = s.casefold !== saved.casefold || s.strip_marks !== saved.strip_marks || s.strip_chars !== saved.strip_chars;
  return (
    <div className="scroll">
    <form onSubmit={e => {
      e.preventDefault();
      void save().catch(() => {});
    }}>
      <div className="bar top">
        <button className="primary" disabled={!writable || !dirty}>{t('Save settings')}</button>
        <button type="button" onClick={() => void revert()} disabled={!writable || (!dirty && !problem)}>{t('Revert')}</button>
      </div>
      {problem && <div className="notice error" role="alert">{problem}</div>}
      <fieldset disabled={!writable}>
        <h2>{t('Dictionary')}</h2>
        <div className="card">
        <Field label={t('Title')}>{text('title')}</Field>
        <Field label={t('Description')} hint="HTML"><textarea rows={5} value={s.description} onChange={e => set({description: e.target.value})} spellCheck={false} /></Field>
        <Field label={t('Languages')} hint={t('Codes such as en, fr or zh-Hans, separated by commas')}><input value={languages} onChange={e => setLanguages(e.target.value)} spellCheck={false} /></Field>
        <Field label={t('Author')}>{text('author')}</Field>
        <Field label={t('Licence')}>{text('licence')}</Field>
        <Field label={t('Entries are written in')} hint={s.content !== saved.content ? t('The texts stay as they are. They will only be read in another way.') : undefined}>
          <select value={s.content} onChange={e => set({content: e.target.value as Values['content']})}>
            <option value="html">HTML</option>
            {saved.content === 'html-compact' && <option value="html-compact">{t('HTML with MDict’s numbered styles')}</option>}
            <option value="markdown">Markdown</option>
            <option value="json">JSON</option>
            <option value="text">{t('Plain text')}</option>
          </select>
        </Field>
        </div>
        {s.content === 'json' && (
          <>
            <h2>{t('Fields of the entries')}</h2>
            <p className="hint">{tx('One pointer in a line, such as {a}; {b} stands for every item or field. What a field looks like is said by the views, on the Templates tab.', {a: <code>/senses/*/example</code>, b: <code>*</code>})}</p>
            <div className="card">
            {fields('words', t('Headwords'), t('These texts are words of this dictionary. The check looks whether they have an entry, and renaming changes them.'))}
            {fields('markup', 'HTML', t('These texts are HTML. Every tag in them has to be closed.'))}
            {fields('no_search', t('Not searched'), t('Full-text search passes these over, such as names of files and numbers.'))}
            </div>
          </>
        )}
        {compact && s.content === 'html-compact' && (
          <>
            <h2>{t('Numbered styles')}</h2>
            <Styles styles={s.styles} saved={saved.styles} used={used} onChange={styles => set({styles})} />
          </>
        )}
        <h2>{t('Looking words up')}</h2>
        {keys && <div className="notice">{t('The new rules are applied to every headword and redirect when you save.')}</div>}
        <div className="card">
        <Field label={t('Upper and lower case')}>
          <select value={s.casefold} onChange={e => set({casefold: e.target.value as Values['casefold']})}>
            <option value="full">{t('No difference')}</option>
            <option value="turkic">{t('No difference, with the Turkish and Azeri i')}</option>
            <option value="none">{t('Different words')}</option>
          </select>
        </Field>
        <Field label={t('Accents')}><span className="check"><input type="checkbox" checked={s.strip_marks} onChange={e => set({strip_marks: e.target.checked})} />{t('Leave accents and other marks out, so that “cafe” finds “café”')}</span></Field>
        <Field label={t('Characters to leave out')} hint={t('One after the other, such as {example}', {example: "-'"})}>{text('strip_chars')}</Field>
        </div>
        <h2>{t('Builds')}</h2>
        <div className="card">
        <Field label={t('Name of the files')}>{text('file_name')}</Field>
        <Field label={t('Usual profile')}>
          <select value={s.default_profile} onChange={e => set({default_profile: e.target.value})}>{s.profiles.map(p => <option key={p.name}>{p.name}</option>)}</select>
        </Field>
        {s.profiles.map((p, i) => {
          const put = (part: Partial<typeof p>) => set({profiles: s.profiles.map((x, n) => (n === i ? {...x, ...part} : x))});
          return (
            <Field key={p.name} label={t('Profile “{name}”', {name: p.name})}>
              <span className="check">
                {t('Compression')} <input type="number" min={1} max={22} value={p.level} onChange={e => put({level: e.target.valueAsNumber || 1})} aria-label={t('Compression of {name}', {name: p.name})} />
                <label><input type="checkbox" checked={p.fts} onChange={e => put({fts: e.target.checked})} /> {t('Full-text search')}</label>
                <label><input type="checkbox" checked={p.verify} onChange={e => put({verify: e.target.checked})} /> {t('Check the finished file')}</label>
              </span>
            </Field>
          );
        })}
        </div>
        <h2>{t('Your own properties')}</h2>
        <div className="card">
        <Field label="JSON" hint={t('An object such as {example}, for your own app. Every reader loads it with the dictionary, so keep it to a few kilobytes and put larger data in files.', {example: '{"edition": 2}'})}>
          <textarea className="code" rows={Math.min(16, Math.max(4, s.custom.split('\n').length))} value={s.custom} onChange={e => set({custom: e.target.value})} spellCheck={false} />
          {notJson && <small className="bad">{notJson}</small>}
        </Field>
        </div>
      </fieldset>
    </form>
    <UserFiles project={project} active={active} writable={writable} />
    </div>
  );
}
