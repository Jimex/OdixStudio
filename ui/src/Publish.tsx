// Publishing: where to, and what was found.
import {open} from '@tauri-apps/plugin-dialog';
import {useState} from 'react';
import {Dialog, Option} from './dialogs';
import {join, say, t} from './i18n';
import type {PublishCheck, PublishChoices} from './types';

// By project, on this computer only: a path means nothing on another.
const FOLDERS = 'publish-folders';
const CHOICES = 'publish-choices';
function kept<T>(name: string): Record<string, T> {
  try {
    return JSON.parse(localStorage.getItem(name) ?? '{}') as Record<string, T>;
  } catch {
    return {};
  }
}
const keep = <T,>(name: string, project: string, value: T) => localStorage.setItem(name, JSON.stringify({...kept<T>(name), [project]: value}));

/** Today where the author is, as 2026-12-29. */
export function today(): string {
  const d = new Date();
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

export function PublishDialog({project, profiles, chosen, onPublish, onClose}: {project: string; profiles: string[]; chosen: string; onPublish: (to: string, profile: string, choices: PublishChoices) => void; onClose: () => void}) {
  const [to, setTo] = useState(kept<string>(FOLDERS)[project] ?? '');
  const [choices, setChoices] = useState<PublishChoices>(kept<PublishChoices>(CHOICES)[project] ?? {minify: false, media: true});
  const [profile, setProfile] = useState(profiles.includes('release') ? 'release' : chosen);
  const browse = async () => {
    const dir = await open({directory: true, title: t('Where should the finished files go?'), defaultPath: to || undefined});
    if (dir) setTo(dir);
  };
  const publish = () => {
    keep(FOLDERS, project, to.trim());
    keep(CHOICES, project, choices);
    onPublish(to.trim(), profile, choices);
  };
  return (
    <Dialog title={t('Publish')} action={t('Publish')} ready={!!to.trim() && !!profile} onSubmit={publish} onClose={onClose}>
      <label>
        {t('Folder')}
        <span className="field">
          <input value={to} onChange={e => setTo(e.target.value)} placeholder={t('A folder outside the project')} spellCheck={false} />
          <button type="button" onClick={() => void browse()}>{t('Browse…')}</button>
        </span>
      </label>
      <label>
        {t('Build profile')}
        <select value={profile} onChange={e => setProfile(e.target.value)}>
          {profiles.map(p => <option key={p}>{p}</option>)}
        </select>
      </label>
      <Option checked={choices.media} onChange={media => setChoices({...choices, media})} text={t('Pack the media')} about={t('Media that haven’t changed since the last build aren’t packed again. Without this, only the .odix file is published, and readers go on using the .res.zip they have.')} />
      <Option checked={choices.minify} onChange={minify => setChoices({...choices, minify})} text={t('Minify the HTML')} about={t('Leaves out white space and comments that don’t show. Edits that readers made in DictTango are tied to the exact text, so changing this setting later separates them from their entries.')} />
      <p className="hint">{t('Studio checks and builds the dictionary, then puts it in a new folder with today’s date in this one. What is there already stays. If there are problems, it asks first.')}</p>
    </Dialog>
  );
}

const UNSET: Record<string, string> = {author: t('author'), licence: t('licence'), languages: t('language')};

/** What an author may want to know, though it stops nothing. */
export function remarks(c: PublishCheck): string {
  const list = (l: string[]) => (l.length > 1 ? t('{list} or {last}', {list: join(l.slice(0, -1)), last: l[l.length - 1]}) : l[0]);
  const parts = [];
  if (c.unset.length) parts.push(t('The settings name no {what}.', {what: list(c.unset.map(u => UNSET[u] ?? u))}));
  if (c.draft) parts.push(t('{n} {n|entry is a draft|entries are drafts}.', {n: c.draft}));
  if (c.needs_review) parts.push(t('{n} {n|entry needs|entries need} review.', {n: c.needs_review}));
  if (c.check.dead_links_count) parts.push(t('{n} linked {n|word has|words have} no entry.', {n: c.check.dead_links_count}));
  if (c.no_media) parts.push(t('The media were left out, so readers need the .res.zip they already have.'));
  if (c.media_reused) parts.push(t('The media haven’t changed, so they weren’t packed again.'));
  if (c.not_minified) parts.push(t('The entries aren’t plain HTML, so they weren’t minified.'));
  if (c.keeps_space.length) parts.push(t('White space shows as it is written with the style {n|sheet|sheets} {names}, so minifying may show; look at some entries.', {n: c.keeps_space.length, names: join(c.keeps_space)}));
  if (c.no_full_text) parts.push(t('The profile “{profile}” makes no full-text index.', {profile: c.build.profile}));
  return say(parts);
}

/** What was built waits for the author, because the check found problems. */
export function NotYet({check, busy, onShow, onPublish, onLeave}: {check: PublishCheck; busy: boolean; onShow: () => void; onPublish: () => void; onLeave: () => void}) {
  const c = check.check;
  const found = [
    c.nowhere_count && t('{n} {n|redirect leads|redirects lead} nowhere', {n: c.nowhere_count}),
    c.circles_count && t('{n} {n|redirect leads|redirects lead} in a circle', {n: c.circles_count}),
    c.missing_media_count && t('{n} media {n|file is|files are} missing', {n: c.missing_media_count}),
    c.missing_sources.length && t('{n} media {n|source is|sources are} missing', {n: c.missing_sources.length}),
    c.library_problems.length && t('{n} {n|problem with a shared library|problems with shared libraries}', {n: c.library_problems.length}),
    c.control_characters_count && t('{n} {n|word has a control character|words have control characters}', {n: c.control_characters_count}),
    c.entries_without_key + c.redirects_without_key && t('{n} {n|word|words} can’t be looked up', {n: c.entries_without_key + c.redirects_without_key}),
  ].filter(f => typeof f === 'string');
  return (
    <div className="notice recovered" role="alert">
      <span>
        <b>{t('Not published yet.')}</b> {say([t('The check found: {problems}.', {problems: join(found)}), remarks(check)])}
        <div>
          <button onClick={onShow}>{t('Show the problems')}</button>
          <button onClick={onPublish} disabled={busy}>{t('Publish anyway')}</button>
          <button onClick={onLeave} disabled={busy}>{t('Don’t publish')}</button>
        </div>
      </span>
    </div>
  );
}
