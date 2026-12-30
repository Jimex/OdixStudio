// MDict's numbered styles: what the markers in compact HTML stand for.
import type {NumberedStyle} from './types';

const entries = (n: number) => `${n.toLocaleString()} ${n === 1 ? 'entry' : 'entries'}`;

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
      <p className="hint">An entry uses style 1 by the marker <code>`1`</code>: the text after it, up to the next marker, comes between the two pieces of HTML.</p>
      <div className="table styles" role="group" aria-label="Numbered styles">
        {styles.map((s, i) => {
          const uses = used?.get(s.number) ?? 0;
          const kept = uses > 0 && has(saved, s.number) > 0 && has(styles, s.number) === 1;
          return (
            <div key={i} className="line">
              <input type="number" min={1} max={255} value={s.number || ''} onChange={e => put(i, {number: Math.max(0, Math.trunc(e.target.valueAsNumber || 0))})} aria-label="Number of the style" />
              <input value={s.open} placeholder="before" onChange={e => put(i, {open: e.target.value})} spellCheck={false} aria-label={`HTML before a text in style ${s.number}`} />
              <input value={s.close} placeholder="after" onChange={e => put(i, {close: e.target.value})} spellCheck={false} aria-label={`HTML after a text in style ${s.number}`} />
              <span className="count">{used ? (uses ? entries(uses) : 'not used') : '…'}</span>
              <button type="button" onClick={() => onChange(styles.filter((_, n) => n !== i))} disabled={!used || kept} title={kept ? 'Entries use it' : undefined} aria-label={`Remove style ${s.number}`}>Remove</button>
            </div>
          );
        })}
        {without.map(([n, uses]) => (
          <div key={`without ${n}`} className="line">
            <span className="grow bad">Style {n} is missing, and {entries(uses)} {uses === 1 ? 'uses' : 'use'} it</span>
            {n >= 1 && n <= 255 && <button type="button" onClick={() => add(n)} aria-label={`Add style ${n}`}>Add</button>}
          </div>
        ))}
        <div className="line"><button type="button" onClick={() => add(free())} disabled={!used}>Add style</button></div>
      </div>
    </>
  );
}
