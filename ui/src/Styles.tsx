// MDict's numbered styles: what the markers in compact HTML stand for.
import {t, tx} from './i18n';
import type {NumberedStyle} from './types';
import {entries} from './words';

export function Styles({styles, saved, used, onChange}: {
  styles: NumberedStyle[];
  saved: NumberedStyle[];
  /** By number, in how many entries it is used; null while that is being counted. */
  used: Map<number, number> | null;
  onChange: (styles: NumberedStyle[]) => void;
}) {
  const put = (i: number, part: Partial<NumberedStyle>) => onChange(styles.map((s, n) => (n === i ? {...s, ...part} : s)));
  const has = (list: NumberedStyle[], number: number) => list.filter(s => s.number === number).length;
  const add = (number: number) => onChange([...styles, {number, open: '', close: ''}]);
  const free = () => {
    let n = 1;
    while (has(styles, n) || used?.has(n)) n++;
    return n;
  };
  const without = [...(used ?? [])].filter(([n]) => !has(styles, n));
  return (
    <>
      <p className="hint">{tx('An entry uses style 1 by the marker {marker}: the text after it, up to the next marker, comes between the two pieces of HTML.', {marker: <code>`1`</code>})}</p>
      <div className="table styles" role="group" aria-label={t('Numbered styles')}>
        {styles.map((s, i) => {
          const uses = used?.get(s.number) ?? 0;
          const kept = uses > 0 && has(saved, s.number) > 0 && has(styles, s.number) === 1;
          return (
            <div key={i} className="line">
              <input type="number" min={1} max={255} value={s.number || ''} onChange={e => put(i, {number: Math.max(0, Math.trunc(e.target.valueAsNumber || 0))})} aria-label={t('Number of the style')} />
              <input value={s.open} placeholder={t('before')} onChange={e => put(i, {open: e.target.value})} spellCheck={false} aria-label={t('HTML before a text in style {n}', {n: s.number})} />
              <input value={s.close} placeholder={t('after')} onChange={e => put(i, {close: e.target.value})} spellCheck={false} aria-label={t('HTML after a text in style {n}', {n: s.number})} />
              <span className="count">{used ? (uses ? entries(uses) : t('not used')) : '…'}</span>
              <button type="button" onClick={() => onChange(styles.filter((_, n) => n !== i))} disabled={!used || kept} title={kept ? t('Entries use it') : undefined} aria-label={t('Remove style {n}', {n: s.number})}>{t('Remove')}</button>
            </div>
          );
        })}
        {without.map(([n, uses]) => (
          <div key={`without ${n}`} className="line">
            <span className="grow bad">{t('Style {n} is missing, and {entries} {uses|uses|use} it', {n, entries: entries(uses), uses})}</span>
            {n >= 1 && n <= 255 && <button type="button" onClick={() => add(n)} aria-label={t('Add style {n}', {n})}>{t('Add')}</button>}
          </div>
        ))}
        <div className="line"><button type="button" onClick={() => add(free())} disabled={!used}>{t('Add style')}</button></div>
      </div>
    </>
  );
}
