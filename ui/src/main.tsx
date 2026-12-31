import {createRoot} from 'react-dom/client';
import {language} from './i18n';
import './styles.css';

// Reloading the page would lose what isn't saved yet.
addEventListener('keydown', e => {
  if (e.key === 'F5' || (e.ctrlKey && e.key.toLowerCase() === 'r')) e.preventDefault();
});
// WebView2's menu has a command for it too. Text fields keep theirs, for copy and paste.
addEventListener('contextmenu', e => {
  if (!(e.target instanceof HTMLInputElement)) e.preventDefault();
});

document.documentElement.lang = language;
// Monaco takes its texts when it is loaded, and `App` loads it.
if (language === 'zh-Hans') await import('monaco-editor/nls/lang/zh-cn.js');
if (language === 'zh-Hant') await import('monaco-editor/nls/lang/zh-tw.js');
const {App} = await import('./App');
createRoot(document.getElementById('root')!).render(<App />);

// An open drop-down list doesn't notice a click into the preview, only the window's loss of the
// focus. It closes when its look changes; no call does that.
addEventListener('blur', () => {
  const open = document.querySelector<HTMLSelectElement>('select:open');
  if (!open) return;
  open.style.appearance = 'none';
  void open.offsetWidth;
  open.style.appearance = '';
});
