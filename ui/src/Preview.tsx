// The page a reader would show. It is other people's HTML and scripts: the frame's sandbox and the
// policy sent with the page keep it away from the editor, and nothing it says is trusted.
import {useEffect, useRef, useState} from 'react';
import {failure, PREVIEW} from './api';
import {t} from './i18n';
import type {LinkedTo} from './types';

const DELAY = 250;

/** What a clicked link names: what follows `entry://`, or the name of a contents node. */
export type Link = string | {contents: string};
const isLink = (x: unknown): x is Link => {
  const text = typeof x === 'object' && x ? (x as {contents?: unknown}).contents : x;
  return typeof text === 'string' && text.length < 2000;
};

export function Preview({id, make, place, onLink}: {
  /** What is shown: as long as it is the same, the page keeps its place when it changes. */
  id: string;
  /** Makes the page and gives its path. Another function is another page. */
  make: () => Promise<string>;
  /** Where to scroll, once for each object: now, or when the page of that entry has loaded. */
  place?: LinkedTo | null;
  onLink: (link: Link) => void;
}) {
  // The next page loads behind the one that is shown, so that typing doesn't make it flicker.
  const [pages, setPages] = useState<{uid: string; path: string; shown: boolean}[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const frames = useRef(new Map<string, HTMLIFrameElement>());
  // Clicked links come from Studio's own script in the frame, whose first message brings the channel
  // for them. It runs before the page's scripts, so a later one is not from it.
  const clicks = useRef(new Map<string, MessagePort>());
  const scroll = useRef({uid: '', y: 0});
  const last = useRef('');
  const reached = useRef<LinkedTo | null>(null);
  const link = useRef(onLink);
  link.current = onLink;

  useEffect(() => {
    let current = true;
    const timer = setTimeout(
      () =>
        make().then(
          path => {
            if (!current || !path) return;
            setProblem(null);
            setPages(p => [...p.filter(x => x.shown), {uid: id, path, shown: false}]);
          },
          e => current && setProblem(failure(e).message),
        ),
      last.current === id ? DELAY : 0,
    );
    last.current = id;
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [id, make]);

  useEffect(() => {
    const shown = pages.find(p => p.shown);
    for (const [path, port] of clicks.current) {
      if (pages.some(p => p.path === path)) continue;
      port.close();
      clicks.current.delete(path);
    }
    const message = (e: MessageEvent) => {
      const from = [...frames.current].find(([, f]) => f.contentWindow === e.source)?.[0];
      if (from && !clicks.current.has(from) && (e.data as {odix?: unknown} | null)?.odix === 'port' && e.ports[0]) {
        clicks.current.set(from, e.ports[0]);
        e.ports[0].onmessage = c => isLink(c.data) && link.current(typeof c.data === 'string' ? c.data : {contents: c.data.contents});
      }
      if (!shown || e.source !== frames.current.get(shown.path)?.contentWindow) return;
      const m = e.data as {odix?: unknown; y?: unknown} | null;
      if (m?.odix === 'scroll' && typeof m.y === 'number') scroll.current = {uid: shown.uid, y: m.y};
    };
    addEventListener('message', message);
    return () => removeEventListener('message', message);
  }, [pages]);

  /** Leads the page in a frame to the place it is to show, if it hasn't been there yet. */
  const lead = (page: {uid: string; path: string}) => {
    if (!place?.anchor || place === reached.current || place.uid !== page.uid) return false;
    reached.current = place;
    frames.current.get(page.path)?.contentWindow?.postMessage({odix: 'anchor', id: place.anchor}, '*');
    return true;
  };
  useEffect(() => {
    const shown = pages.find(p => p.shown);
    if (shown) lead(shown);
  }, [place]);

  const loaded = (page: {uid: string; path: string; shown: boolean}) => {
    if (page.shown) return;
    if (lead(page)) scroll.current = {uid: page.uid, y: 0};
    else if (scroll.current.uid === page.uid) frames.current.get(page.path)?.contentWindow?.postMessage({odix: 'scroll', y: scroll.current.y}, '*');
    else scroll.current = {uid: page.uid, y: 0};
    setPages(p => (p.some(x => x.path === page.path) ? [{...page, shown: true}] : p));
  };
  return (
    <div className="preview">
      {pages.map(p => (
        <iframe key={p.path} title={p.shown ? t('Preview') : t('Next preview')} sandbox="allow-scripts" src={PREVIEW + p.path} className={p.shown ? '' : 'waiting'} onLoad={() => loaded(p)}
          ref={el => {
            if (el) frames.current.set(p.path, el);
            else frames.current.delete(p.path);
          }} />
      ))}
      {problem && <div className="notice error">{problem}</div>}
    </div>
  );
}
