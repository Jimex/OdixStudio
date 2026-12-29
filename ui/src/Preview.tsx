// The page a reader would show. It is other people's HTML and scripts: the frame's sandbox and the
// policy sent with the page keep it away from the editor, and nothing it says is trusted.
import {useEffect, useRef, useState} from 'react';
import {failure, PREVIEW} from './api';

const DELAY = 250;

export function Preview({id, make, onLink}: {
  /** What is shown: as long as it is the same, the page keeps its place when it changes. */
  id: string;
  /** Makes the page and gives its path. Another function is another page. */
  make: () => Promise<string>;
  onLink: (link: string) => void;
}) {
  // The next page loads behind the one that is shown, so that typing doesn't make it flicker.
  const [pages, setPages] = useState<{uid: string; path: string; shown: boolean}[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const frames = useRef(new Map<string, HTMLIFrameElement>());
  const scroll = useRef({uid: '', y: 0});
  const last = useRef('');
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
    const message = (e: MessageEvent) => {
      if (!shown || e.source !== frames.current.get(shown.path)?.contentWindow) return;
      const m = e.data as {odix?: unknown; link?: unknown; y?: unknown} | null;
      if (m?.odix === 'entry' && typeof m.link === 'string' && m.link.length < 2000) link.current(m.link);
      if (m?.odix === 'scroll' && typeof m.y === 'number') scroll.current = {uid: shown.uid, y: m.y};
    };
    addEventListener('message', message);
    return () => removeEventListener('message', message);
  }, [pages]);

  const loaded = (page: {uid: string; path: string; shown: boolean}) => {
    if (page.shown) return;
    if (scroll.current.uid === page.uid) frames.current.get(page.path)?.contentWindow?.postMessage({odix: 'scroll', y: scroll.current.y}, '*');
    else scroll.current = {uid: page.uid, y: 0};
    setPages(p => (p.some(x => x.path === page.path) ? [{...page, shown: true}] : p));
  };
  return (
    <div className="preview">
      {pages.map(p => (
        <iframe key={p.path} title={p.shown ? 'Preview' : 'Next preview'} sandbox="allow-scripts" src={PREVIEW + p.path} className={p.shown ? '' : 'waiting'} onLoad={() => loaded(p)}
          ref={el => {
            if (el) frames.current.set(p.path, el);
            else frames.current.delete(p.path);
          }} />
      ))}
      {problem && <div className="notice error">{problem}</div>}
    </div>
  );
}
