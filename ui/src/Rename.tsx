// Renaming a headword together with the links and redirects that lead to it.
import {useEffect, useState} from 'react';
import {api, failure} from './api';
import {Dialog} from './dialogs';
import {join, t} from './i18n';
import type {EntryDetail, LinksView} from './types';
import {entries, leading} from './words';

export function RenameDialog({project, entry, typed, onRename, onClose}: {
  project: string;
  entry: EntryDetail;
  /** What the editor's headword field had. */
  typed: string;
  onRename: (headword: string, all: boolean, follow: boolean) => void;
  onClose: () => void;
}) {
  const [headword, setHeadword] = useState(typed);
  const [all, setAll] = useState(true);
  const [links, setLinks] = useState<LinksView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // Null until the author decides.
  const [chosen, setFollow] = useState<boolean | null>(null);
  useEffect(() => {
    const job = api.linksTo(project, entry.headword, () => {});
    let over = false;
    job.result.then(l => !over && setLinks(l), e => !over && setProblem(failure(e).message)).finally(() => (over = true));
    return () => {
      if (!over) void api.cancel(job.id);
      over = true;
    };
  }, [project, entry.headword]);
  const same = entry.siblings.length;
  const renamed = all ? same : 1;
  // Then nobody can tell which of them a link means.
  const others = !!links && (links.entries > renamed || links.is_redirect);
  const lead = links && leading(links, links.first.slice(0, 5));
  const follow = !!lead && (chosen ?? !others);
  const to = headword.trim();
  return (
    <Dialog title={t('Rename “{headword}”', {headword: entry.headword})} action={t('Rename')} ready={!!to && to !== entry.headword && (!!links || !!problem)} onSubmit={() => onRename(to, all, follow)} onClose={onClose}>
      <label>
        {t('New headword')}
        <input value={headword} onChange={e => setHeadword(e.target.value)} onFocus={e => e.target.select()} spellCheck={false} autoFocus />
      </label>
      {same > 1 && (
        <label className="check">
          <input type="checkbox" checked={all} onChange={e => setAll(e.target.checked)} />
          {t('All {entries} with this headword', {entries: entries(same)})}
        </label>
      )}
      <label className="check">
        <input type="checkbox" checked={follow} disabled={!lead} onChange={e => setFollow(e.target.checked)} />
        {t('Change the links and redirects that lead to it')}
      </label>
      <p className="hint" role="status">
        {problem ? t('They couldn’t be counted: {problem}', {problem}) : !links ? t('Counting them…') : !lead ? t('Nothing leads to it.') : t('{text}.', {text: lead})}
      </p>
      {others && lead && <p className="hint">{links.is_redirect ? t('A redirect has this headword as its key too, so the links still lead somewhere if they stay.') : t('Other entries have this headword too, perhaps in another spelling, so the links still lead somewhere if they stay.')}</p>}
      {links && links.templates.length > 0 && <p className="hint">{t('Templates with links to it aren’t changed: {names}.', {names: join(links.templates)})}</p>}
    </Dialog>
  );
}
