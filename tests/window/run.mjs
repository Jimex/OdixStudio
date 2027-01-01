// Drives the real window with real mouse and keyboard input, through WebView2's debugging port.
//   node tests/window/run.mjs [path of the program] [folder for pictures]
// SCHEME=dark or light shows it so, whatever the system does.
// PART=words, recovery, tabs, large, solution, library, contents, compare, bulk, shared, styles, json, publish, phone or languages runs one part.
// PART=manual takes the pictures of the manual: with LANGUAGE=en or zh-Hans, and in FOLDER, which must not exist yet and is
// seen in them, so it shouldn't name anyone. It is deleted afterwards.
// Everything else is made in a temporary folder with a browser profile of its own.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import dgram from 'node:dgram';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const program = path.resolve(process.argv[2] ?? path.join(here, '../../target/debug/odix-studio.exe'));
const pictures = process.argv[3];
/** An expression for what can be seen: every open project has a pane, and only one is in view. */
const seen = selector => `[...document.querySelectorAll(${JSON.stringify(selector)})].filter(e=>e.getClientRects().length)`;
const wait = ms => new Promise(r => setTimeout(r, ms));
const ok = name => console.log(`ok   ${name}`);

/** Not one the system chooses: it gives those to other connections too, maybe before the window has it. */
const freePort = () => new Promise(r => {
  const port = 20000 + Math.floor(Math.random() * 28000);
  const s = net.createServer().once('error', () => r(freePort())).listen(port, '127.0.0.1', () => s.close(() => r(port)));
});

const running = new Set();

/** The app with a browser profile in `dir`. */
class App {
  static async start(dir, {scale = 1, profile = 'profile', language = 'en'} = {}) {
    const app = new App();
    const port = await freePort();
    app.dir = dir;
    app.errors = [];
    app.dialogs = [];
    app.process = spawn(program, [], {
      stdio: ['ignore', 'ignore', 'inherit'],
      env: {...process.env, ODIX_STUDIO_PROFILE: path.join(dir, profile), WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --force-device-scale-factor=${scale}`},
    });
    running.add(app);
    app.ended = new Promise(r => app.process.once('exit', r)).then(() => running.delete(app));
    const until = Date.now() + 20000;
    let target;
    while (!target) {
      assert(Date.now() < until && app.process.exitCode === null, 'the window did not open');
      const pages = await fetch(`http://127.0.0.1:${port}/json`).then(r => r.json(), () => []);
      target = pages.find(p => p.type === 'page' && p.url.startsWith('http://tauri.localhost'));
      if (!target) await wait(50);
    }
    await app.connect(target);
    // The system's dialogs can't be driven, so their answers are given here.
    await app.cdp('Fetch.enable', {patterns: [{urlPattern: 'http://ipc.localhost/plugin%3Adialog*'}]});
    await app.until(() => app.js('!!document.querySelector("button")'), 'the interface');
    // It follows the system at first.
    if ((await app.language()) !== language) {
      await app.js(`localStorage.setItem('language',${JSON.stringify(language)});location.reload();0`);
      await app.speaks(language);
    }
    return app;
  }
  language = () => this.js('document.documentElement.lang');
  /** Waits for the interface in this language. */
  speaks = language => this.until(() => this.js(`document.documentElement.lang===${JSON.stringify(language)}&&!!document.querySelector('button')`).catch(() => false), `the interface in ${language}`);
  async connect(target) {
    this.socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((r, e) => ((this.socket.onopen = r), (this.socket.onerror = e)));
    this.next = 0;
    this.calls = new Map();
    this.frames = new Set();
    this.socket.onmessage = m => this.message(JSON.parse(m.data));
    for (const d of ['Runtime', 'Page', 'Log']) await this.cdp(`${d}.enable`);
    // Two windows can't both have the focus, but each has to believe it does.
    await this.cdp('Emulation.setFocusEmulationEnabled', {enabled: true});
    if (process.env.SCHEME) await this.cdp('Emulation.setEmulatedMedia', {features: [{name: 'prefers-color-scheme', value: process.env.SCHEME}]});
    await this.cdp('Target.setAutoAttach', {autoAttach: true, waitForDebuggerOnStart: false, flatten: true});
  }
  message(m) {
    if (m.id) {
      // An answer may still come from a page that is gone.
      if (!this.calls.has(m.id)) return;
      const {resolve, reject, method} = this.calls.get(m.id);
      this.calls.delete(m.id);
      return m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result);
    }
    const p = m.params;
    if (m.method === 'Target.attachedToTarget' && p.targetInfo.type === 'iframe') this.frames.add(p.sessionId);
    if (m.method === 'Target.detachedFromTarget') {
      this.frames.delete(p.sessionId);
      // A page that is gone answers no more.
      for (const [id, c] of this.calls) {
        if (c.sessionId !== p.sessionId) continue;
        this.calls.delete(id);
        c.reject(new Error(`${c.method}: the page is gone`));
      }
    }
    if (m.method === 'Fetch.requestPaused') {
      const answer = p.request.method === 'OPTIONS' ? null : this.dialogs.shift();
      const headers = Object.entries({'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Expose-Headers': '*', 'Tauri-Response': 'ok', 'Content-Type': 'application/json'}).map(([name, value]) => ({name, value}));
      void this.cdp('Fetch.fulfillRequest', {requestId: p.requestId, responseCode: 200, responseHeaders: headers, body: Buffer.from(JSON.stringify(answer ?? null)).toString('base64')});
    }
    // Only the editor's own errors: the hostile page is meant to run into walls.
    if (m.method === 'Runtime.exceptionThrown' && !m.sessionId) {
      const text = p.exceptionDetails.exception?.description ?? p.exceptionDetails.text;
      // Monaco says so when two texts are closed while it still compares them. Nothing is left that could be wrong.
      if (!/^Error: (InstantiationService has been disposed|no diff result available)\n/.test(text)) this.errors.push(text);
    }
    if (m.method === 'Log.entryAdded' && !m.sessionId && p.entry.level === 'error') this.errors.push(`${p.entry.text} ${p.entry.url ?? ''}`);
  }
  cdp(method, params = {}, sessionId) {
    const id = ++this.next;
    this.socket.send(JSON.stringify({id, method, params, sessionId}));
    return new Promise((resolve, reject) => this.calls.set(id, {resolve, reject, method, sessionId}));
  }
  async js(expression, session) {
    let timer;
    const late = new Promise((_, e) => (timer = setTimeout(() => e(new Error(`no answer in 15 s: ${expression.slice(0, 200)}`)), 15000)));
    const r = await Promise.race([this.cdp('Runtime.evaluate', {expression, returnByValue: true, awaitPromise: true}, session), late]).finally(() => clearTimeout(timer));
    assert(!r.exceptionDetails, `${expression}: ${r.exceptionDetails?.exception?.description}`);
    return r.result.value;
  }
  async until(f, what, ms = 10000) {
    const end = Date.now() + ms;
    for (;;) {
      const v = await f();
      if (v) return v;
      if (Date.now() > end) {
        await this.picture('failed');
        assert.fail(`waited in vain for ${what}; the window says: ${await this.js('document.body.innerText.slice(0,600)')}`);
      }
      await wait(30);
    }
  }
  /** The middle of the element that `find`, an expression, gives. */
  async spot(find) {
    const s = await this.js(`(()=>{const e=${find};if(!e)return null;const r=e.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2,r.width]})()`);
    assert(s?.[2] > 0, `not in the window: ${find}`);
    return s;
  }
  async clickAt(x, y) {
    // The move isn't always confirmed when the pointer was over a preview that is gone since.
    await Promise.race([this.cdp('Input.dispatchMouseEvent', {type: 'mouseMoved', x, y}), wait(300)]);
    for (const type of ['mousePressed', 'mouseReleased']) await this.cdp('Input.dispatchMouseEvent', {type, x, y, button: 'left', clickCount: 1});
  }
  async click(find) {
    // For an instant after a dialog opened, the browser still gives clicks to the preview under it.
    await this.js(`document.querySelector('dialog')&&new Promise(r=>setTimeout(r,100))`);
    const [x, y] = await this.spot(find);
    await this.clickAt(x, y);
  }
  /** The options of the open dialog that are ticked. */
  ticked = () => this.js(`[...document.querySelectorAll('dialog .option')].filter(l=>l.querySelector('input').checked).map(l=>l.querySelector('span').firstChild.textContent)`);
  tick = text => this.click(`[...document.querySelectorAll('dialog .option')].find(l=>l.querySelector('span').firstChild.textContent===${JSON.stringify(text)}).querySelector('input')`);
  /** By its text, or by its name where it shows only a sign. */
  button = text => this.click(`${seen('button')}.find(b=>(b.getAttribute('aria-label')??b.textContent)===${JSON.stringify(text)}&&!b.disabled&&(!document.querySelector('dialog')||b.closest('dialog')))`);
  /** Chooses in the menu that the button `name` opens. */
  async from(name, text) {
    await this.button(name);
    await this.until(() => this.js(`!!document.querySelector('.menu')`), `the menu of ${name}`);
    await this.button(text);
  }
  /** From the File menu, or on the first page. */
  begin = async text => ((await this.js(`!!document.querySelector('.welcome')`)) ? this.button(text) : this.from('File', text));
  /** What the bar at the bottom says. */
  status = () => this.js(`${seen('.status .says')}.map(n=>n.innerText).join('\\n')`);
  tab = name => this.click(`${seen('[role=tab]')}.find(b=>b.textContent.startsWith(${JSON.stringify(name)}))`);
  panel = () => this.js(`${seen('.panel')}[0]?.innerText??''`);
  field = label => `${seen(`[aria-label="${label}"]`)}[0]`;
  type = text => this.cdp('Input.insertText', {text});
  async key(key, code, {ctrl = false, shift = false, alt = false} = {}) {
    const p = {key, code: key.length === 1 ? `Key${key.toUpperCase()}` : key, windowsVirtualKeyCode: code, modifiers: (alt ? 1 : 0) + (ctrl ? 2 : 0) + (shift ? 8 : 0)};
    await this.cdp('Input.dispatchKeyEvent', {type: 'rawKeyDown', ...p});
    await this.cdp('Input.dispatchKeyEvent', {type: 'keyUp', ...p});
  }
  async replace(find, text) {
    await this.click(find);
    await this.key('a', 65, {ctrl: true});
    if (text) await this.type(text);
    else await this.key('Delete', 46);
  }
  /** Chooses in a drop-down list, whose own menu isn't part of the page. */
  choose = (find, value) => this.js(`(()=>{const s=${find};Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(s,${JSON.stringify(value)});s.dispatchEvent(new Event('change',{bubbles:true}))})()`);
  /** Opens the menu of the text editor in view; returns what is in it and its background. */
  async editorMenu() {
    const [x, y] = await this.js(`(()=>{const r=(${this.editor}).getBoundingClientRect();return [r.x+30,r.y+12]})()`);
    for (const type of ['mousePressed', 'mouseReleased']) await this.cdp('Input.dispatchMouseEvent', {type, x, y, button: 'right', clickCount: 1});
    const menu = `[...document.querySelectorAll('.shadow-root-host')].map(h=>h.shadowRoot.querySelector('.monaco-menu-container')).find(m=>m)`;
    await this.until(() => this.js(`!!${menu}`), 'the menu of the editor');
    // Monaco takes no clicks in a menu that has only just opened.
    await wait(500);
    const seen = await this.js(`(()=>{const m=${menu};return {items:[...m.querySelectorAll('.action-label')].map(a=>a.textContent).filter(t=>t),back:getComputedStyle(m.querySelector('.monaco-scrollable-element')).backgroundColor}})()`);
    return {...seen, item: text => `[...${menu}.querySelectorAll('.action-label')].find(a=>a.textContent===${JSON.stringify(text)})`};
  }
  /** The text editor that is in view. */
  editor = `[...document.querySelectorAll('.monaco .view-lines')].find(e=>e.offsetParent)`;
  /** Puts the cursor at the end of the text and types. */
  async write(text) {
    await this.until(() => this.js(`(${this.editor})?.getBoundingClientRect().width>0`), 'the text');
    await this.click(this.editor);
    await this.key('End', 35, {ctrl: true});
    await this.type(text);
  }
  rows = (list = 'aside') => this.js(`${seen(`${list} .row`)}.sort((a,b)=>a.dataset.row-b.dataset.row).map(r=>(r.querySelector('.head')?.textContent??''))`);
  row = (text, list = 'aside') => `${seen(`${list} .row`)}.find(r=>(r.querySelector('.head')?.textContent??'')===${JSON.stringify(text)})`;
  picked = () => this.js(`${seen('aside .row.selected .head')}[0]?.textContent`);
  /** Its field is found by its name, which depends on the language. */
  headwordField = 'Headword';
  headword = () => this.js(`${this.field(this.headwordField)}?.value`);
  text = () => this.js(`[...(${this.editor})?.querySelectorAll('.view-line')??[]].sort((a,b)=>parseInt(a.style.top)-parseInt(b.style.top)).map(l=>l.textContent.replaceAll('\\u00a0',' ')).join('\\n')`);
  unsaved = () => this.js(`${seen('.unsaved')}.length>0`);
  notice = () => this.js(`${seen('.notice')}.map(n=>n.innerText).join('\\n')`);
  async open(headword) {
    await this.click(this.row(headword));
    await this.until(async () => (await this.headword()) === headword, `the entry ${headword}`);
  }
  /** The debugging session of the page the preview shows. */
  async previewSession() {
    const src = await this.js(`${seen('.preview iframe:not(.waiting)')}[0]?.src`);
    for (const id of src ? this.frames.keys() : []) {
      if ((await this.js('location.href', id).catch(() => '')) === src) return id;
    }
    return undefined;
  }
  async preview() {
    const s = await this.previewSession();
    return s && this.js('document.body?.innerText', s).catch(() => undefined);
  }
  async previewSays(part) {
    // With all windows open at once, a frame may take many seconds to load.
    return this.until(async () => (await this.preview())?.includes(part), `${part} in the preview`, 25000);
  }
  async picture(name) {
    if (!pictures) return;
    fs.mkdirSync(pictures, {recursive: true});
    fs.writeFileSync(path.join(pictures, `${name}.png`), Buffer.from((await this.cdp('Page.captureScreenshot')).data, 'base64'));
  }
  /** Asks the window to close, as its close button does. */
  async close() {
    spawn('taskkill', ['/PID', String(this.process.pid)], {stdio: 'ignore'});
    const done = await Promise.race([this.ended.then(() => true), wait(8000)]);
    assert(done, 'the window did not close');
  }
}

/** An entry with the hostile page, whose script and media `hostile` puts into a folder. */
const PET = 'pet\r\n<link rel="stylesheet" href="pet.css"><script src="facts.js"></script><script src="probe.js"></script><p class="pet">A pet. <img src="img/pet.svg"> <a class="snd" href="sound://beep.wav">play</a></p>';

/** What must not be reached: a file, a web server and two ports for WebRTC packets. */
async function traps(dir) {
  const left = [];
  const server = http.createServer((q, a) => {
    left.push(q.url);
    a.setHeader('Access-Control-Allow-Origin', '*').end('ok');
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const udp = await Promise.all([0, 1].map(() => new Promise(r => {
    const s = dgram.createSocket('udp4');
    s.on('message', () => left.push('webrtc'));
    s.bind(0, '127.0.0.1', () => r(s.address().port));
  })));
  fs.writeFileSync(path.join(dir, 'canary.txt'), 'canary');
  return {left, server, udp};
}
function hostile(dir, media, server, udp) {
  fs.cpSync(path.join(here, 'hostile'), media, {recursive: true});
  const url = p => 'file:///' + p.replaceAll('\\', '/');
  fs.writeFileSync(path.join(media, 'facts.js'), `window.FACTS=${JSON.stringify({port: server.address().port, udp, canary: path.join(dir, 'canary.txt').replaceAll('\\', '/'), image: url(path.join(media, 'img', 'pet.svg'))})}`);
}

/** Everything an author does with a small dictionary, and a hostile one. */
async function words(dir) {
  const inDir = (...p) => path.join(dir, ...p);
  const {left, server, udp} = await traps(dir);
  fs.writeFileSync(inDir('words.txt'), ['ant\r\n<b>ant</b>  \r\nsecond line', 'bee\r\n<p>first bee <a href="entry://cat%20nap">see</a></p>', 'bee\r\n<p>second bee</p>', 'cat nap\r\n<p>a nap</p>',
    'loop\r\n<p id="l">loop</p><script>setTimeout(function(){for(var t=Date.now();Date.now()-t<6000;);},1500)</script>', 'nap\r\n@@@LINK=cat nap', 'gone\r\n@@@LINK=nowhere',
    PET].join('\r\n</>\r\n') + '\r\n</>\r\n');

  let app = await App.start(dir);
  app.dialogs.push([inDir('words.txt')]);
  await app.js(`window.channels=[];addEventListener('message',e=>e.data?.odix==='port'&&channels.push([...document.querySelectorAll('.preview iframe')].find(f=>f.contentWindow===e.source)?.src));0`);
  await app.begin('Import…');
  await app.until(() => app.js(`!!document.querySelector('dialog')`), 'the dialog');
  assert.equal(await app.js(`document.querySelector('dialog .field input').value`), inDir('words project'));
  await app.button('Import');
  await app.until(async () => (await app.rows()).length === 6, 'the imported entries');
  assert.deepEqual(await app.rows(), ['ant', 'bee', 'bee', 'cat nap', 'loop', 'pet']);
  assert.match(await app.notice(), /Imported 6 entries and 2 redirects/);
  // Opened alone, a project needs no Solution.
  assert.equal(await app.js(`!!document.querySelector('.explorer')`), false);
  ok('import');

  await app.open('ant');
  await app.previewSays('second line');
  assert.equal(await app.text(), '<b>ant</b>  \nsecond line');
  assert.equal(await app.unsaved(), false);
  await app.write(' typed');
  await app.until(() => app.unsaved(), 'the mark of an unsaved entry');
  await app.previewSays('second line typed');
  await app.key('s', 83, {ctrl: true});
  await app.until(async () => !(await app.unsaved()), 'saving');
  await app.picture('entry');
  ok('typing shows in the preview and is saved');

  // Going to another entry saves the one before.
  await app.write(' more');
  await app.open('cat nap');
  await app.open('ant');
  await app.until(async () => /typed more$/.test(await app.text()), 'the saved text');
  await app.button('Undo');
  await app.until(async () => /typed$/.test(await app.text()), 'the undone text');
  await app.button('Undo');
  await app.until(async () => (await app.text()) === '<b>ant</b>  \nsecond line', 'the text as imported');
  await app.button('Redo');
  await app.until(async () => /typed$/.test(await app.text()), 'the text made again');
  ok('leaving an entry saves it; undo and redo');

  const typed = await app.text();
  await app.write('<div><p>one</p><p>two</p></div>');
  const menu = await app.editorMenu();
  assert(menu.items.includes('Format HTML'), `in the menu: ${menu.items}`);
  assert.match(menu.back, /^rgb\(/, 'the menu must not be transparent');
  await app.picture('editor-menu');
  await app.click(menu.item('Format HTML'));
  const laidOut = `${typed}<div>\n  <p>one</p>\n  <p>two</p>\n</div>`;
  await app.until(async () => (await app.text()) === laidOut, 'the formatted text');
  await app.key('z', 90, {ctrl: true});
  await app.until(async () => (await app.text()) === `${typed}<div><p>one</p><p>two</p></div>`, 'the text before formatting');
  await app.key('End', 35, {ctrl: true});
  await app.key('f', 70, {shift: true, alt: true});
  await app.until(async () => (await app.text()) === laidOut, 'the text formatted with the keys');
  // The cursor is still at the end.
  await app.type('!');
  await app.until(async () => (await app.text()) === `${laidOut}!`, 'typing after formatting');
  await app.button('Revert');
  await app.until(async () => (await app.text()) === typed, 'the saved text again');
  ok('formatting from the menu of the editor');

  await app.replace(app.field('Headword'), 'zebra');
  await app.previewSays('typed');
  await app.key('s', 83, {ctrl: true});
  await app.until(async () => (await app.rows()).at(-1) === 'zebra' && (await app.picked()) === 'zebra', 'the renamed entry at its place');
  // A headword that can't be saved keeps the entry open, with a reason.
  await app.replace(app.field('Headword'), '');
  await app.click(app.row('pet'));
  await app.until(async () => (await app.notice())?.includes('The headword is empty'), 'the reason');
  await app.until(async () => (await app.picked()) === 'zebra' && (await app.unsaved()), 'the entry that stays open');
  await app.button('Revert');
  assert.equal(await app.headword(), 'zebra');
  ok('renaming, and a headword that is refused');

  await app.key('n', 78, {ctrl: true});
  await app.until(() => app.js(`!!document.querySelector('dialog')`), 'the dialog');
  await app.type('bee');
  await app.key('Enter', 13);
  await app.cdp('Input.dispatchKeyEvent', {type: 'char', text: '\r', key: 'Enter', windowsVirtualKeyCode: 13});
  await app.until(async () => (await app.js(`document.querySelector('.order')?.textContent`))?.startsWith('3 of 3'), 'the new entry');
  await app.write('<p>third bee</p>');
  await app.previewSays('third bee');
  assert.match(await app.preview(), /first bee[^]*second bee[^]*third bee/);
  await app.click(app.field('Move up'));
  await app.until(async () => /first bee[^]*third bee[^]*second bee/.test((await app.preview()) ?? ''), 'the new order in the preview');
  await app.button('Delete entry');
  await app.until(async () => (await app.rows()).filter(r => r === 'bee').length === 2, 'the deletion');
  await app.button('Undo');
  await app.until(async () => (await app.rows()).filter(r => r === 'bee').length === 3 && (await app.text()).includes('third bee'), 'the deleted entry');
  ok('adding, ordering, deleting and bringing back');

  // A link in the preview, clicked with the mouse once no newer page is on its way.
  await app.previewSays('third bee');
  await wait(500);
  const session = await app.until(() => app.previewSession(), 'the preview');
  const [lx, ly] = await app.js(`(()=>{const r=document.querySelector('a').getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()`, session);
  const [fx, fy] = await app.js(`(()=>{const r=document.querySelector('.preview').getBoundingClientRect();return [r.x,r.y]})()`);
  // The editor listens to the first channel of a page for clicks, so there must be no other.
  assert.deepEqual(await app.js(`Object.entries(Object.groupBy(window.channels,c=>c)).filter(([,c])=>c.length!==1)`), [], 'one channel for each page');
  assert(await app.js('window.channels.length>5'));
  await app.clickAt(fx + lx, fy + ly);
  await app.until(async () => (await app.headword()) === 'cat nap' && (await app.picked()) === 'cat nap', 'the linked entry');
  ok('links in the preview');

  // A list that is open closes when the preview is clicked.
  await app.click(app.field('Filter by status'));
  await app.until(() => app.js(`!!document.querySelector('select:open')`), 'the open list');
  await app.click(`document.querySelector('.preview')`);
  await app.until(() => app.js(`!document.querySelector('select:open')`), 'the closed list');

  await app.click(app.field('Filter headwords'));
  await app.type('CAT');
  const how = value => app.choose(app.field('How headwords match'), value);
  const listed = (rows, what) => app.until(async () => (await app.rows()).join() === rows, what);
  await listed('cat nap', 'what starts with it');
  await how('exact');
  await listed('', 'no entry of just this word');
  await app.replace(app.field('Filter headwords'), 'Bee');
  await listed('bee,bee,bee', 'the exact word');
  await how('starts');
  await app.replace(app.field('Filter headwords'), 'NAP');
  await listed('', 'nothing that starts with it');
  await how('contains');
  await listed('cat nap', 'what contains it');
  await app.picture('filter');
  await how('regex');
  await app.replace(app.field('Filter headwords'), '^(bee|P.t)$');
  await listed('bee,bee,bee,pet', 'what fits the regular expression');
  await app.type('(');
  await app.until(async () => (await app.js(`document.querySelector('.filter .bad')?.textContent`)) === 'Unclosed group', 'what is wrong with it');
  await app.picture('regex');
  await listed('bee,bee,bee,pet', 'the list as it was');
  await app.replace(app.field('Filter headwords'), 'NAP');
  await app.until(() => app.js(`!document.querySelector('.filter .bad')`), 'no problem any more');
  await how('ends');
  await listed('cat nap', 'what ends with it');
  assert.match(await app.js(`document.querySelector('footer').textContent`), /^1 of 7 entries/);
  await app.replace(app.field('Filter headwords'), '');
  await app.until(async () => (await app.rows()).length === 7, 'the whole list');
  await app.open('zebra');
  for (const [k, c] of [['End', 35], ['Home', 36], ['ArrowDown', 40], ['ArrowDown', 40]]) await app.key(k, c);
  await app.until(async () => (await app.picked()) === 'bee' && (await app.headword()) === 'bee' && (await app.js(`document.querySelector('.order').textContent`)).startsWith('3 of 3'), 'the entry reached by keys');
  ok('filter and keys');

  await app.key('B', 66, {ctrl: true, shift: true});
  await app.until(async () => (await app.notice())?.includes('Built 7 entries'), 'the build', 30000);
  const file = await app.js(`document.querySelector('.notice code').textContent`);
  assert(fs.statSync(file).size > 0);
  assert.match(await app.notice(), /left out: gone/);
  ok('build');

  // Closing saves; the project and its text are there again next time.
  await app.open('zebra');
  await app.write(' at the end');
  assert.deepEqual(app.errors, []);
  await app.close();
  hostile(dir, inDir('words project', 'media'), server, udp);
  const manifest = inDir('words project', 'words.odixproj');
  const m = JSON.parse(fs.readFileSync(manifest, 'utf8'));
  m.resources = [{kind: 'folder', path: 'media'}];
  fs.writeFileSync(manifest, JSON.stringify(m, null, 2));

  app = await App.start(dir);
  await app.click(`document.querySelector('.recent')`);
  await app.until(async () => (await app.rows()).length === 7, 'the project');
  await app.open('zebra');
  await app.until(async () => /typed at the end$/.test(await app.text()), 'the saved text');
  ok('closing saves, and the project opens again');

  // The hostile page: whatever it tries fails, and what a dictionary needs works.
  await app.js(`addEventListener('message',e=>{if(e.data&&e.data.probe)window.probe=e.data.probe});window.titleBefore=document.title;0`);
  await app.open('pet');
  const probe = await app.until(() => app.js('window.probe'), 'the hostile page', 40000);
  await wait(600);
  // Tauri puts its object, with the key its messages carry, into every frame. That is no way in:
  // each command is refused there, as the attacks that call one show.
  const harmless = ['tauri: object present in the page', 'tauri: steal the invoke key'];
  const through = Object.entries(probe.attacks).filter(([name, r]) => r.startsWith('THROUGH') && !harmless.includes(name));
  assert(Object.keys(probe.attacks).length >= 25);
  assert.deepEqual([through, left], [[], []]);
  assert.deepEqual(probe.works, {css: true, image: true, event: 1, sound: true, font: true});
  assert.deepEqual([await app.js('document.title===window.titleBefore'), await app.js('location.href'), await app.headword()], [true, 'http://tauri.localhost/', 'pet']);
  assert(!(await app.rows()).includes('HACKED'));
  assert.match(await app.js(`document.querySelector('footer').textContent`), /^7 entries/);
  ok(`a hostile dictionary: ${Object.keys(probe.attacks).length} attacks held off`);

  // A script that never pauses must not stop the editor.
  await app.open('loop');
  await app.previewSays('loop');
  await wait(1700);
  // The page answers only once its script has ended, which shows that it was busy.
  const busyFrom = Date.now();
  const busy = app.previewSession().then(() => Date.now() - busyFrom);
  let slowest = 0;
  for (const end = Date.now() + 1800; Date.now() < end; ) {
    const t = Date.now();
    await app.js('new Promise(r=>requestAnimationFrame(()=>r(1)))');
    slowest = Math.max(slowest, Date.now() - t);
  }
  assert((await busy) > 1800, 'the script was not busy');
  // Held up by the script, it would stand still for as long as this loop. A busy computer alone can cost half a second.
  assert(slowest < 1000, `the editor stood still for ${slowest} ms`);
  ok(`a busy script: the editor's slowest frame took ${slowest} ms`);
  // The attack on the window's address is refused by the editor's own policy, which is reported here.
  assert.deepEqual(app.errors.filter(e => !/frame-src http:\/\/odixpage\.localhost/.test(e)), []);
  await app.close();
  server.close();
}

const texts = (file, entries) => fs.writeFileSync(file, entries.map(e => `${e}\r\n</>\r\n`).join(''));
async function importTexts(app, file, count, ...options) {
  app.dialogs.push([file]);
  await app.begin('Import…');
  await app.until(() => app.js(`!!document.querySelector('dialog')`), 'the dialog');
  assert.deepEqual(await app.ticked(), ['Detect shared content', 'Keep anchors in redirects']);
  for (const o of options) await app.tick(o);
  if (options.length) await app.picture('import');
  await app.button('Import');
  await app.until(async () => (await app.js(`${seen('footer')}[0]?.textContent??''`)).startsWith(count === 1 ? '1 entry' : `${count} entries`), 'the imported entries');
  await app.until(async () => (await app.rows()).length > 0, 'the list');
}

/** What is left after the program or a file breaks. */
async function recovery(dir) {
  const project = path.join(dir, 'words project');
  const manifest = path.join(project, 'words.odixproj');
  const sessions = () => fs.readdirSync(path.join(project, '.work')).filter(f => f.startsWith('session-'));
  const read = () => sessions().flatMap(s => fs.readdirSync(path.join(project, '.work', s)).filter(f => f.endsWith('.json')).map(f => fs.readFileSync(path.join(project, '.work', s, f), 'utf8')));
  const kept = () => {
    for (let i = 0; ; i++) {
      try {
        return read();
      } catch (e) {
        // Studio replaced or deleted one of them since they were listed.
        if (e.code !== 'ENOENT' || i === 20) throw e;
      }
    }
  };
  texts(path.join(dir, 'words.txt'), ['ant\r\none', 'bee\r\ntwo', 'cat\r\nthree']);
  let app = await App.start(dir);
  await importTexts(app, path.join(dir, 'words.txt'), 3);
  // The first snapshot is there soon after opening.
  await app.until(() => fs.existsSync(path.join(project, 'backups')) && fs.readdirSync(path.join(project, 'backups')).some(f => /^\d{8}T\d{6}Z$/.test(f)), 'the first snapshot');
  await app.open('ant');
  await app.write(' saved');
  await app.until(() => kept().some(k => k.includes('one saved')), 'the kept text');
  await app.key('s', 83, {ctrl: true});
  await app.until(() => kept().length === 0, 'the text that needs no keeping any more');
  await app.open('bee');
  await app.write(' not saved');
  await app.tab('Templates');
  await app.write('<i>shared</i>');
  // Going to the templates saved nothing: both are unsaved now.
  await app.until(() => kept().some(k => k.includes('two not saved')) && kept().some(k => k.includes('<i>shared</i>')), 'both kept texts');
  await app.write('!');
  await app.until(() => kept().some(k => k.includes('</i>!')), 'the newest text');
  assert.deepEqual(app.errors, []);
  app.process.kill();
  await app.ended;

  app = await App.start(dir, {profile: 'second'});
  app.dialogs.push(manifest);
  await app.begin('Open…');
  await app.until(async () => (await app.notice()).includes('Studio ended before'), 'the offer');
  assert.match(await app.notice(), /bee[^]*Template entry_header/);
  await app.picture('recovered');
  const bring = `document.querySelector('.recovered button')`;
  await app.click(bring);
  await app.until(async () => (await app.headword()) === 'bee' && (await app.text()) === 'two not saved' && (await app.unsaved()), 'the text brought back');
  await app.key('s', 83, {ctrl: true});
  await app.until(async () => !(await app.unsaved()) && /Template/.test(await app.notice()) && !/bee/.test(await app.notice()), 'saving it');
  await app.click(bring);
  await app.until(async () => (await app.text()) === '<i>shared</i>!' && !(await app.notice()).includes('Studio ended'), 'the template brought back');
  await app.key('s', 83, {ctrl: true});
  await app.until(() => fs.existsSync(path.join(project, 'templates', 'entry_header.html')), 'saving the template');
  await app.until(() => kept().length === 0 && sessions().length === 1, 'nothing left to recover');
  await app.previewSays('shared!');
  ok('a crash: unsaved texts of an entry and a template are brought back');

  // A snapshot, a change of each kind, and back again.
  await app.button('Snapshots…');
  await app.until(() => app.js(`!!document.querySelector('.snapshots .line')`), 'the first snapshot in the list');
  await app.button('Make a snapshot now');
  await app.until(async () => (await app.js(`document.querySelector('.snapshots').innerText`)).includes('kept'), 'the new snapshot');
  await app.picture('snapshots');
  await app.button('Close');
  await app.tab('Entry');
  await app.open('cat');
  await app.button('Delete entry');
  await app.until(async () => (await app.rows()).length === 2, 'the deletion');
  await app.write(' changed later');
  await app.button('Snapshots…');
  await app.until(() => app.js(`!!document.querySelector('.snapshots .line')`), 'the snapshots');
  app.dialogs.push('Go back');
  await app.button('Go back');
  await app.until(async () => (await app.rows()).length === 3 && !(await app.js(`!!document.querySelector('dialog,.job')`)), 'the state of the snapshot');
  await app.open('bee');
  assert.equal(await app.text(), 'two not saved');
  assert(fs.readdirSync(path.join(project, 'backups')).length >= 3);
  ok('a snapshot is made and gone back to');
  assert.deepEqual(app.errors, []);
  await app.close();
  assert.deepEqual(sessions(), []);

  // The database is overwritten: a snapshot takes its place.
  fs.writeFileSync(path.join(project, 'data', 'project.db'), 'damaged');
  app = await App.start(dir, {profile: 'second'});
  await app.click(`document.querySelector('.recent')`);
  await app.until(() => app.js(`!!document.querySelector('dialog input[type=radio]')`), 'the offer of snapshots');
  await app.picture('damaged');
  await app.button('Use this snapshot');
  await app.until(async () => (await app.rows()).length > 0, 'the project');
  assert.match(await app.notice(), /put back from a snapshot/);
  assert.equal(fs.readFileSync(path.join(project, 'backups', fs.readdirSync(path.join(project, 'backups')).find(f => f.startsWith('damaged')), 'project.db'), 'utf8'), 'damaged');
  ok('a damaged project is recovered from a snapshot');
  assert.deepEqual(app.errors, []);
  await app.close();
}

/** Everything that isn't an entry. */
async function tabs(dir) {
  const project = path.join(dir, 'words project');
  texts(path.join(dir, 'words.txt'), ['ant\r\n<p>an ant <a href="sound://ant.spx">play</a> <img src="ant.svg"></p>', 'bee\r\n<p>a bee</p>', 'wax-bee\r\nx', 'nap\r\n@@@LINK=ant', 'gone\r\n@@@LINK=nowhere']);
  const app = await App.start(dir);
  await importTexts(app, path.join(dir, 'words.txt'), 3);
  const list = () => app.rows('.panel:not([hidden])');
  const line = async word => app.js(`(${app.row(word, '.panel')})?.innerText.replace(/\\s+/g,' ')`);

  await app.open('bee');
  await app.tab('Redirects');
  await app.until(async () => (await list()).length === 2, 'the redirects');
  assert.match(await line('gone'), /gone → nowhere leads nowhere/);
  await app.replace(app.field('Redirect key'), 'buzz');
  await app.replace(app.field('Redirect target'), 'BEE');
  await app.button('Add redirect');
  await app.until(async () => (await line('buzz')) === 'buzz → BEE', 'the new redirect');
  await app.click(app.row('buzz', '.panel'));
  await app.until(async () => (await app.js(`${app.field('Redirect key')}.value`)) === 'buzz', 'the new redirect in the form');
  await app.replace(app.field('Redirect anchor'), '#wing');
  await app.button('Save redirect');
  await app.until(async () => (await line('buzz')) === 'buzz → BEE #wing' && (await app.js(`${app.field('Redirect anchor')}.value`)) === 'wing', 'the anchor, also in the form');
  await app.click(app.row('gone', '.panel'));
  await app.until(async () => (await app.js(`${app.field('Redirect target')}.value`)) === 'nowhere', 'the redirect in the form');
  await app.replace(app.field('Redirect target'), 'buzz');
  await app.button('Save redirect');
  await app.until(async () => (await line('gone')) === 'gone → buzz', 'the changed redirect');
  await app.button('Undo');
  await app.until(async () => /leads nowhere/.test(await line('gone')) && (await app.js(`${app.field('Redirect target')}.value`)) === 'nowhere', 'the undone change, also in the form');
  await app.picture('redirects');
  await app.button('Redo');
  await app.until(async () => (await line('gone')) === 'gone → buzz', 'the change made again');
  await app.button('Show entry');
  await app.until(async () => (await app.headword()) === 'bee' && (await app.js(`document.querySelector('[role=tab][aria-selected=true]').textContent`)) === 'Entry', 'the entry it leads to');
  ok('redirects: adding, changing, undoing and following');

  await app.tab('Templates');
  await app.write('<h1>{{headword}}!</h1>');
  await app.previewSays('bee!');
  // Another entry shows the same unsaved template.
  await app.click(app.row('ant'));
  await app.previewSays('ant!');
  await app.picture('templates');
  await app.key('s', 83, {ctrl: true});
  await app.until(() => fs.existsSync(path.join(project, 'templates', 'entry_header.html')), 'the template');
  assert.equal(fs.readFileSync(path.join(project, 'templates', 'entry_header.html'), 'utf8'), '<h1>{{headword}}!</h1>\n');
  await app.tab('Entry');
  await app.previewSays('ant!');
  ok('templates: seen while typing, and saved');

  await app.tab('Media');
  await app.until(async () => (await app.panel()).includes('resources'), 'the media source');
  fs.writeFileSync(path.join(dir, 'ant.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="30" height="20"><rect width="30" height="20" fill="green"/></svg>');
  app.dialogs.push([path.join(dir, 'ant.svg')]);
  await app.button('Add files…');
  await app.until(async () => (await app.panel()).includes('ant.svg'), 'the new file');
  fs.cpSync(path.join(here, 'speech'), path.join(dir, 'speech'), {recursive: true});
  app.dialogs.push(path.join(dir, 'speech'));
  await app.button('Add folder…');
  await app.until(async () => /speech\.zip ZIP, 1 file[^]*ant\.spx/.test(await app.panel()), 'the packed folder');
  await app.picture('media');
  await app.tab('Entry');
  await wait(500);
  const page = await app.until(() => app.previewSession(), 'the preview');
  await app.until(() => app.js('document.images[0]?.naturalWidth===30', page), 'the picture in the page');
  ok('media: files and a packed folder reach the preview');

  // Speex, which the browser itself can't play.
  const sound = await app.js(`new Promise(r=>{const a=new Audio(document.querySelector('a').getAttribute('href'));a.onended=()=>r({length:a.duration,played:a.currentTime});a.onerror=()=>r({error:a.error.message});a.play().catch(e=>r({error:String(e)}))})`, page);
  assert(!sound.error && sound.length > 0.9 && sound.length < 1.1 && sound.played > 0.9, `Speex: ${JSON.stringify(sound)}`);
  ok('a Speex sound plays in the preview');

  await app.tab('Settings');
  const setting = label => `[...document.querySelectorAll('.setting')].find(s=>s.firstChild.textContent===${JSON.stringify(label)}).querySelector('input,select,textarea')`;
  await app.until(() => app.js(`!!document.querySelector('.setting')`), 'the settings');
  await app.replace(setting('Title'), 'Many words');
  await app.replace(setting('Characters to leave out'), '-');
  await app.picture('settings');
  await app.button('Save settings');
  await app.until(async () => (await app.js(`JSON.parse(localStorage.getItem('recent-projects'))[0].title`)) === 'Many words' && !(await app.js(`!!document.querySelector('.job')`)), 'the new title');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(project, 'words.odixproj'), 'utf8')).dictionary.strip_chars, ['-']);
  await app.click(app.field('Filter headwords'));
  await app.type('waxbee');
  await app.until(async () => (await app.rows()).join() === 'wax-bee', 'the entry found by the new rule');
  await app.replace(app.field('Filter headwords'), '');
  ok('settings: a new title, and new rules for the list');

  await app.tab('Check');
  await app.button('Check the project');
  await app.until(async () => (await app.panel()).includes('No problems'), 'the first check');
  await app.tab('Entry');
  await app.open('bee');
  await app.write('<img src="none.png">');
  await app.tab('Check');
  await app.button('Check the project');
  await app.until(async () => /1 problem in 3 entries and 3 redirects[^]*none\.png/.test(await app.panel()), 'the missing picture');
  await app.picture('check');
  await app.tab('Entry');
  await app.open('ant');
  await app.tab('Check');
  await app.click(`document.querySelector('.panel:not([hidden]) button.line')`);
  await app.until(async () => (await app.headword()) === 'bee', 'the entry with the missing picture');
  await app.tab('Check');
  assert.doesNotMatch(await app.panel(), /lead to places/);
  assert(!(await app.js(`${seen('.panel .option input')}[0].checked`)), 'anchors are looked for unasked');
  await app.click(`${seen('.panel .option input')}[0]`);
  await app.button('Check the project');
  await app.until(async () => /2 redirects lead to places that aren’t in their entries/.test(await app.panel()), 'the missing places');
  await app.picture('check-anchors');
  await app.click(`${seen('.panel button.line')}.find(b=>b.textContent==='buzz → BEE#wing')`);
  await app.until(() => app.js(`!!${app.row('buzz', '.panel')}`), 'the redirect with the missing place');
  await app.click(app.row('buzz', '.panel'));
  await app.until(async () => (await app.js(`${app.field('Redirect anchor')}.value`)) === 'wing', 'its anchor in the form');
  // With the place in the entry, the preview goes there: on the page that is open, on a new one, and
  // on the way over another redirect.
  await app.tab('Entry');
  await app.write('<div style="height:3000px">tall</div><p id="wing">a wing</p><div style="height:3000px">end</div>');
  await app.previewSays('a wing');
  const top = async () => {
    const s = await app.previewSession();
    return s && app.js(`document.getElementById('wing')?.getBoundingClientRect().top`, s).catch(() => undefined);
  };
  const atWing = async () => Math.abs((await top()) ?? 9999) < 2;
  assert(!(await atWing()), 'nothing led to the wing yet');
  await app.tab('Redirects');
  await app.button('Show entry');
  await app.until(atWing, 'the wing on the open page');
  await app.write(' typed');
  await app.previewSays('typed');
  await app.until(atWing, 'the same place after typing');
  await app.click(app.row('ant'));
  await app.until(async () => (await app.headword()) === 'ant', 'another entry');
  await app.tab('Redirects');
  await app.replace(app.field('Filter redirects'), 'gone');
  await app.until(async () => (await list()).join() === 'gone', 'the other redirect');
  await app.click(app.row('gone', '.panel'));
  await app.until(async () => (await app.js(`${app.field('Redirect target')}.value`)) === 'buzz', 'the other redirect in the form');
  await app.button('Show entry');
  await app.until(atWing, 'the wing on a new page');
  // Opened from the list, it shows its start.
  await app.click(app.row('ant'));
  await app.previewSays('ant!');
  await app.click(app.row('bee'));
  await app.previewSays('a wing');
  await wait(500);
  assert(!(await atWing()), 'the place is for one time');
  ok('the check, and going to what it found');
  assert.deepEqual(app.errors, []);
  await app.close();
}

/** A list higher than an element can be, on a scaled screen, and jobs that take a while. */
/** The contents trees: made, moved about, undone, followed, checked, and read from files. */
async function contents(dir) {
  const inDir = (...p) => path.join(dir, ...p);
  texts(inDir('words.txt'), ['ant\r\n<p id="top">an ant <a href="toc://bees">all bees</a> <a href="toc://second">the second</a> <a href="TOC://nobody/">nobody</a></p><div style="height:3000px"></div><p id="end">its end</p>', 'bee\r\n<p>first bee</p>', 'bee\r\n<p>second bee</p>', 'cat nap\r\n<p>a nap</p>', 'emmet\r\n@@@LINK=ant#end']);
  fs.writeFileSync(inDir('words.toc.json'), JSON.stringify({trees: [{title: 'Animals', children: [{title: 'Bees', slug: 'bees', children: [{entry: 'bee'}, {title: 'Another', entry: 'bee', index: 1, slug: 'second'}]}, {entry: 'wasp'}]}, {title: 'Rest', children: [{entry: 'cat nap', colour: 'red'}]}]}));
  const app = await App.start(dir);
  await importTexts(app, inDir('words.txt'), 4);
  assert.match(await app.notice(), /The dictionary has 2 contents trees with 5 nodes\. 1 node leads to a word that nothing has: Animals › wasp → "wasp"\. 1 field isn’t known and was left out: /);
  ok('contents: an import says what came with the source');

  /** What the tree shows, each level further in. */
  const lines = () => app.js(`${seen('.contents .row')}.sort((a,b)=>a.dataset.row-b.dataset.row).map(r=>' '.repeat(r.ariaLevel-1)+[...r.querySelectorAll('.name,.word,.mark')].map(x=>x.textContent).join(' '))`);
  const shows = async (want, what) => app.until(async () => JSON.stringify(await lines()) === JSON.stringify(want), `${what}: ${JSON.stringify(want)}, not ${JSON.stringify(await lines())}`).catch(async e => assert.fail(`${what}: ${JSON.stringify(await lines())}; ${e.message.slice(0, 300)}`));
  const node = name => `${seen('.contents .row')}.find(r=>r.querySelector('.name').textContent===${JSON.stringify(name)})`;
  const chosen = () => app.js(`${seen('.contents .row.selected .name')}[0]?.textContent`);
  const value = label => app.js(`${app.field(label)}?.value`);
  const choose = async name => {
    await app.click(node(name));
    await app.until(async () => (await chosen()) === name, `the node ${name}`);
  };
  await app.open('cat nap');
  await app.tab('Contents');
  await shows(['Animals', ' Bees toc://bees', ' wasp leads nowhere', 'Rest', ' cat nap'], 'the imported trees');
  await app.click(`${node('Bees')}.querySelector('.twist')`);
  const first = ['Animals', ' Bees toc://bees', '  bee', '  Another → bee toc://second', ' wasp leads nowhere', 'Rest', ' cat nap'];
  await shows(first, 'an opened node');
  assert.equal(await chosen(), undefined, 'opening a node selects nothing');
  assert.equal(await app.js(`${node('Bees')}.ariaExpanded+${node('bee')}.ariaExpanded`), 'truenull');

  // A new tree, and nodes one after the other.
  await app.button('New tree');
  await app.until(() => app.js(`document.activeElement===${app.field('Title of the tree')}`), 'the field for the title');
  await app.type('Topics');
  await app.cdp('Input.dispatchKeyEvent', {type: 'char', text: '\r', key: 'Enter', windowsVirtualKeyCode: 13});
  await app.until(async () => (await lines()).at(-1) === 'Topics' && (await chosen()) === 'Topics', 'the new tree');
  await app.button('New node');
  await app.click(app.field('Word the node leads to'));
  await app.type('EMMET');
  await app.button('Add node');
  await app.until(async () => (await lines()).at(-1) === ' ant #end', 'a node found by a redirect');
  await app.until(async () => (await value('Word the node leads to')) === '', 'the empty form for the next node');
  await app.click(app.field('Title'));
  await app.type('Sleep');
  await app.button('Add node');
  await app.until(async () => (await lines()).at(-1) === ' Sleep', 'a heading');
  await app.button('Cancel');
  await app.button('Add “cat nap”');
  await app.until(async () => (await lines()).at(-1) === ' cat nap', 'the entry of the editor');
  await shows([...first, 'Topics', ' ant #end', ' Sleep', ' cat nap'], 'the new nodes');
  ok('contents: a tree, nodes, and the entry open in the editor');

  // By the keyboard.
  await app.click(`${node('Sleep')}`);
  await app.key('ArrowDown', 40);
  await app.key('ArrowRight', 39, {alt: true});
  await app.until(async () => (await lines()).at(-1) === '  cat nap', 'a node moved in');
  await app.key('ArrowLeft', 37);
  await app.until(async () => (await chosen()) === 'Sleep', 'the node above');
  await app.key('ArrowLeft', 37);
  await app.until(async () => (await lines()).at(-1) === ' Sleep', 'the closed node');
  await app.key('ArrowUp', 38, {alt: true});
  await app.until(async () => (await lines()).slice(-2).join() === ' Sleep, ant #end', 'a node moved up');
  await app.key('ArrowRight', 39);
  await app.until(async () => (await lines()).at(-2) === '  cat nap', 'the opened node');
  await app.key('ArrowRight', 39);
  await app.until(async () => (await chosen()) === 'cat nap', 'the node below');
  await app.key('ArrowLeft', 37, {alt: true});
  await app.until(async () => (await lines()).slice(-3).join() === ' Sleep, cat nap, ant #end', 'a node moved out');
  await app.key('Delete', 46);
  await app.until(async () => (await lines()).slice(-2).join() === ' Sleep, ant #end' && (await chosen()) === 'ant', 'the node is gone, and the next one chosen');
  await app.button('Undo');
  await app.until(async () => (await lines()).slice(-3).join() === ' Sleep, cat nap, ant #end' && (await chosen()) === 'cat nap', 'the node is back');
  for (let i = 0; i < 3; i++) await app.button('Undo');
  await app.until(async () => (await lines()).slice(-3).join() === ' ant #end, Sleep, cat nap', 'the steps before it');
  assert.equal(await app.js(`document.querySelector('[role=tab][aria-selected=true]').textContent`), 'Contents');
  assert.match(await app.js(`${app.field('Redo')}.title`), /^Redo: Move “cat nap” in the contents$/);
  ok('contents: keys, and undoing');

  // By the pointer: into a node, in front of one, and behind an open one as its first.
  const drag = async (from, to, part, look) => {
    const [x, y] = await app.spot(`${node(from)}.querySelector('.name')`);
    const at = await app.js(`(()=>{const r=${node(to)}.getBoundingClientRect();return r.y+r.height*${part}})()`);
    await app.cdp('Input.dispatchMouseEvent', {type: 'mousePressed', x, y, button: 'left', clickCount: 1});
    for (const [dx, dy] of [[4, y + 3], [12, (y + at) / 2], [14, at]]) await app.cdp('Input.dispatchMouseEvent', {type: 'mouseMoved', x: x + dx, y: dy, button: 'left', buttons: 1});
    await wait(150);
    const mark = await app.js(`document.querySelector('.contents .drop')?.className`);
    if (look) await look();
    await app.cdp('Input.dispatchMouseEvent', {type: 'mouseReleased', x: x + 14, y: at, button: 'left', clickCount: 1});
    return mark;
  };
  const base = [...first, 'Topics', ' ant #end', ' Sleep', ' cat nap'];
  assert.equal(await drag('wasp', 'Sleep', 0.5), 'drop into');
  await shows([...base.filter(l => l !== ' wasp leads nowhere').slice(0, 8), ' Sleep', '  wasp leads nowhere', ' cat nap'], 'a node dropped into another');
  assert.equal(await drag('wasp', 'Bees', 0.9, () => app.picture('contents-drag')), 'drop');
  await shows(['Animals', ' Bees toc://bees', '  wasp leads nowhere', '  bee', '  Another → bee toc://second', 'Rest', ' cat nap', 'Topics', ' ant #end', ' Sleep', ' cat nap'], 'a node dropped behind an open one');
  assert.equal(await drag('Topics', 'Animals', 0.1), 'drop');
  await app.until(async () => (await lines())[0] === 'Topics', 'a tree dropped in front of another');
  // Not into itself, and not after Escape.
  const now = await lines();
  assert.equal(await drag('Bees', 'bee', 0.5), undefined);
  await drag('Bees', 'Sleep', 0.5, () => app.key('Escape', 27));
  await wait(300);
  assert.deepEqual(await lines(), now);
  for (let i = 0; i < 3; i++) await app.button('Undo');
  await shows(base, 'undone');
  ok('contents: dragging');

  // The form: an entry among those of a headword, a name for links, and what is refused.
  await choose('Another');
  await app.until(async () => (await app.js(`${app.field('Which entry')}?.selectedOptions[0].textContent`)) === '2 of 2', 'which entry it is');
  await app.replace(app.field('Title'), '');
  await app.replace(app.field('Name for links'), 'bees');
  await app.button('Save node');
  await app.until(async () => /Another contents node has the slug "bees"/.test(await app.notice()), 'the refusal');
  await app.replace(app.field('Name for links'), '2nd');
  await app.button('Save node');
  await app.until(async () => (await lines())[3] === '  bee toc://2nd', 'the changed node');
  await app.button('Undo');
  await app.until(async () => (await value('Title')) === 'Another' && (await value('Name for links')) === 'second', 'the form follows');
  await choose('wasp');
  await app.picture('contents');
  await app.button('Show entry');
  await app.until(async () => /No entry for “wasp”/.test(await app.notice()), 'a word nothing has');
  // It is found once there is such an entry.
  await app.button('New entry');
  await app.until(() => app.js(`!!document.querySelector('dialog')`), 'the dialog');
  await app.type('wasp');
  await app.button('Add');
  await app.until(async () => (await app.headword()) === 'wasp', 'the new entry');
  await app.tab('Contents');
  await app.until(async () => (await lines())[4] === ' wasp', 'the word is found');
  await app.js(`${node('ant')}.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));0`);
  await app.until(async () => (await app.headword()) === 'ant', 'the entry of a node');
  await app.previewSays('an ant');
  await app.until(async () => (await app.js('scrollY', await app.previewSession())) > 1000, 'the place in the entry');
  ok('contents: the form, and following a node');

  // Links to nodes, from the page.
  const link = async text => {
    const session = await app.until(() => app.previewSession(), 'the page');
    await app.js('scrollTo(0,0)', session);
    const [fx, fy] = await app.js(`(()=>{const r=${seen('.preview iframe:not(.waiting)')}[0].getBoundingClientRect();return [r.x,r.y]})()`);
    const [x, y] = await app.js(`(()=>{const r=[...document.links].find(a=>a.textContent===${JSON.stringify(text)}).getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()`, session);
    await app.clickAt(fx + x, fy + y);
  };
  await link('nobody');
  await app.until(async () => /No contents node has the name “nobody”/.test(await app.notice()), 'a name no node has');
  await link('the second');
  await app.previewSays('second bee');
  await app.until(async () => (await app.js(`${seen('.order')}[0]?.innerText`))?.startsWith('2 of 2'), 'the second entry');
  await app.open('ant');
  await app.previewSays('an ant');
  await link('all bees');
  await app.until(async () => (await chosen()) === 'Bees', 'the heading in its tree');
  ok('contents: links from an entry');

  // The filter, and the check.
  await app.replace(app.field('Filter the contents trees'), 'nap');
  await app.until(async () => (await lines()).join() === 'cat nap Rest,cat nap Topics', 'the filter');
  await app.click(`${seen('.contents .row')}[1]`);
  await app.replace(app.field('Filter the contents trees'), '');
  await app.until(async () => (await lines()).length === base.length && (await chosen()) === 'cat nap', 'all trees, with the chosen node');
  // What was typed for a node outlives a change of an entry.
  await app.replace(app.field('Title'), 'Short sleep');
  await app.open('bee');
  await app.write('<i>x</i>');
  await app.key('s', 83, {ctrl: true});
  await app.until(async () => !(await app.unsaved()), 'saving');
  await app.tab('Contents');
  await wait(300);
  assert.equal(await value('Title'), 'Short sleep');
  await app.button('Save node');
  await app.until(async () => (await lines()).at(-1) === ' Short sleep → cat nap', 'the new title');
  await app.button('Undo');
  await app.until(async () => (await lines()).at(-1) === ' cat nap', 'the old title');
  await app.open('cat nap');
  await app.button('Delete entry');
  await app.until(async () => !(await app.rows()).includes('cat nap'), 'the deleted entry');
  await app.tab('Check');
  await app.click(`${seen('.panel .option input,.panel .check input')}[0]`);
  await app.button('Check the project');
  await app.until(async () => /2 contents nodes lead nowhere[^]*1 name in links to contents nodes is missing[^]*toc:\/\/nobody/.test(await app.panel()), 'what the check found');
  await app.picture('contents-check');
  await app.click(`${seen('.panel .line')}.find(l=>l.textContent.startsWith('Topics › cat nap'))`);
  await app.until(async () => (await lines()).at(-1) === ' cat nap a deleted entry' && (await app.js(`${seen('.contents .row.selected')}[0]?.dataset.row`)) === String(base.length - 1), 'the node the check names');
  ok('contents: the filter and the check');

  // Out of the project, away, and back.
  app.dialogs.push(inDir('out.toc.json'));
  await app.button('Export trees…');
  await app.until(async () => /its entry "cat nap" was deleted/.test(await app.notice()), 'what the file can’t have');
  assert.equal(JSON.parse(fs.readFileSync(inDir('out.toc.json'), 'utf8')).trees.length, 3);
  await app.button('Delete all');
  await app.until(async () => /has no contents trees/.test(await app.panel()), 'no trees');
  app.dialogs.push(inDir('out.toc.json'));
  await app.button('Import trees…');
  await app.until(async () => (await lines()).filter(l => !l.startsWith(' ')).join() === 'Animals,Rest,Topics', 'the trees from the file');
  assert.match(await app.notice(), /Imported 3 contents trees with 8 nodes/);
  fs.writeFileSync(inDir('bad.toc.json'), '{"children": 1}');
  app.dialogs.push(inDir('bad.toc.json'));
  await app.button('Import trees…');
  await app.until(async () => /bad\.toc\.json is not a file of contents trees/.test(await app.notice()), 'a file that isn’t one');
  ok('contents: files');

  // A large tree: 80,000 nodes in 400 chapters.
  fs.writeFileSync(inDir('many.toc.json'), JSON.stringify({title: 'Large', children: Array.from({length: 400}, (_, i) => ({title: `Chapter ${i}`, children: Array.from({length: 199}, (_, j) => ({title: `Node ${i}-${j}`, entry: 'bee'}))}))}));
  app.dialogs.push(inDir('many.toc.json'));
  const took = async (what, f, done, most) => {
    const t = performance.now();
    await f();
    await app.until(done, what, 30000);
    const ms = Math.round(performance.now() - t);
    console.log(`     ${what}: ${ms} ms`);
    assert(ms < most, `${what} took ${ms} ms`);
  };
  await took('importing 80,000 nodes', () => app.button('Import trees…'), async () => (await lines())[1] === ' Chapter 0', 25000);
  await took('opening all', () => app.button('Open all'), async () => (await lines())[2] === '  Node 0-0 → bee', 4000);
  await app.click(node('Node 0-0'));
  await took('going to the end', () => app.key('End', 35), async () => (await chosen()) === 'Node 399-198', 4000);
  await took('moving the last node', () => app.key('ArrowUp', 38, {alt: true}), async () => (await lines()).at(-1) === '  Node 399-197 → bee', 4000);
  await took('undoing it', () => app.button('Undo'), async () => (await lines()).at(-1) === '  Node 399-198 → bee', 4000);
  await took('a filter', () => app.replace(app.field('Filter the contents trees'), 'node 7-19'), async () => (await lines())[0]?.startsWith('Node 7-19 '), 4000);
  assert.match(await app.panel(), /10 of 80,000 nodes/);
  ok('contents: 80,000 nodes');
  assert.deepEqual(app.errors, []);
  await app.close();
}

async function large(dir) {
  const inDir = (...p) => path.join(dir, ...p);
  const many = 330000;
  fs.writeFileSync(inDir('many.txt'), Array.from({length: many}, (_, i) => `word ${String(i).padStart(6, '0')}\nt${i}\n</>\n`).join(''));
  const app = await App.start(dir, {scale: 1.25});
  app.dialogs.push([inDir('many.txt')]);
  await app.begin('Import…');
  await app.until(() => app.js(`!!document.querySelector('dialog')`), 'the dialog');
  await app.button('Import');
  await app.until(() => app.js(`!!document.querySelector('.job progress[value]')`), 'progress', 20000);
  await app.until(async () => (await app.rows())[0] === 'word 000000', 'the large project', 90000);
  await app.open('word 000003');
  await app.key('Home', 36);
  await app.key('End', 35);
  const visible = `(()=>{const l=${seen('.list')}[0]?.getBoundingClientRect();return ${seen('aside .row')}.filter(r=>{const b=r.getBoundingClientRect();return b.top>=l.top-1&&b.bottom<=l.bottom+1}).map(r=>(r.querySelector('.head')?.textContent??'')).sort()})()`;
  await app.until(async () => (await app.js(visible)).at(-1) === `word ${many - 1}`, 'the last row');
  assert(await app.js(`${seen('.list')}[0].scrollHeight<8100000`));
  // Another project comes into view, and then this one again.
  app.dialogs.push(inDir('All.odixsln'));
  await app.begin('New Solution…');
  await app.until(() => app.js(`!!document.querySelector('.node')`), 'the Solution');
  await app.begin('New project…');
  await app.until(() => app.js(`!!document.querySelector('dialog')`), 'the dialog');
  await app.type('Second');
  await app.button('Create');
  await app.until(async () => (await app.js(`document.querySelectorAll('.node').length`)) === 2 && (await app.rows()).length === 0, 'the second project');
  await app.click(`document.querySelector('.node')`);
  await app.until(async () => (await app.js(visible)).at(-1) === `word ${many - 1}`, 'the last row again');
  // Also beside a Solution on a scaled screen the buttons fit in one line.
  assert(await app.js(`${seen('.toolbar')}[0].getBoundingClientRect().height<50`), 'the toolbar is broken into lines');
  await app.picture('scaled');
  // From the end of the list to a filter without the selected entry: its first rows are shown.
  await app.click(app.field('Filter headwords'));
  await app.type('word 1');
  await app.until(async () => (await app.js(visible))[0] === 'word 100000', 'the first row of a filter');
  await app.replace(app.field('Filter headwords'), '9999');
  await app.choose(app.field('How headwords match'), 'contains');
  // The selected entry has 9999 in it and stays in view.
  await app.until(async () => (await app.js(visible)).at(-1) === `word ${many - 1}`, 'the selected entry in a filter');
  await app.until(async () => /^\d+ of 330,000/.test(await app.js(`${seen('footer')}[0].textContent`)), 'the filter');
  assert.equal(await app.js(`${seen('footer')}[0].textContent`), `${Array.from({length: many}, (_, i) => String(i).padStart(6, '0')).filter(s => s.includes('9999')).length} of 330,000 entries`);
  ok('330,000 entries: the last row and a filter');

  await app.button('Build');
  await app.until(() => app.js(`!!document.querySelector('.job progress[value]')`), 'the running build', 20000);
  // The editor works on while it runs.
  await app.click(`${seen('.list')}[0]`);
  await app.key('Home', 36);
  await app.until(async () => (await app.headword()) === 'word 009999', 'the first entry of the filter');
  await app.write('x');
  await app.key('s', 83, {ctrl: true});
  await app.until(async () => !(await app.unsaved()), 'saving during the build');
  assert(await app.js(`!!document.querySelector('.job')`), 'the build ended too soon to test this');
  await app.picture('building');
  await app.button('Cancel');
  await app.until(() => app.js(`!document.querySelector('.job')`), 'the cancelled build', 20000);
  assert(!(await app.js(`!!document.querySelector('.notice.error,.notice.good')`)), 'cancelling is not worth a notice');
  assert(!fs.existsSync(inDir('many project', 'build', 'draft', '1')), 'the cancelled build left files, or was over before it was cancelled');
  ok('editing during a build, and cancelling it');

  // The same with Build All, which also keeps the Solution open.
  await app.button('Build All');
  await app.until(() => app.js(`/^Building “many” \\(1 of 2\\): /.test(document.querySelector('.build-all .job')?.innerText??'')`), 'the progress of Build All', 30000);
  // The button stays where it is while the texts beside it change, or a click would miss it.
  await app.js(`window.places={};(function look(){const j=document.querySelector('.build-all .job');if(j){places[j.innerText]=j.querySelector('button').getBoundingClientRect().left;requestAnimationFrame(look)}})();0`);
  await app.write('y');
  await app.key('s', 83, {ctrl: true});
  await app.until(async () => !(await app.unsaved()), 'saving during Build All');
  await app.click(app.field('Menu of the Solution'));
  await app.button('Close Solution');
  await app.until(async () => (await app.notice()).includes('Build All is still running'), 'the refusal');
  await app.button('Cancel');
  await app.until(() => app.js(`[...document.querySelectorAll('.build-all .state')].map(s=>s.textContent).join()==='Not built,Not built'`), 'the cancelled Build All', 20000).catch(async e => assert.fail(`${await app.js(`document.querySelector('.build-all')?.innerText`)}; ${e.message}`));
  assert(!fs.existsSync(inDir('many project', 'build', 'release', '1')), 'the cancelled Build All left files, or was over before it was cancelled');
  const places = await app.js('places');
  assert.equal(new Set(Object.values(places)).size, 1, `Cancel moved: ${JSON.stringify(places)}`);
  ok('editing during Build All, and cancelling it');
  assert.deepEqual(app.errors, []);
  await app.close();
}

/** Several projects in a Solution. */
async function solution(dir) {
  const inDir = (...p) => path.join(dir, ...p);
  const file = inDir('All.odixsln');
  const saved = () => JSON.parse(fs.readFileSync(file, 'utf8'));
  texts(inDir('words.txt'), Array.from({length: 200}, (_, i) => `word ${String(i).padStart(3, '0')}\r\ntext ${i}`));
  let app = await App.start(dir);
  /** The tree as it is shown: groups, projects and what is marked. */
  const tree = () => app.js(`[...document.querySelectorAll('.node')].map(n=>'  '.repeat(n.ariaLevel-1)+(n.ariaExpanded?(n.ariaExpanded==='true'?'▾ ':'▸ '):'')+[...n.children].filter(c=>!['BUTTON','svg'].includes(c.tagName)).map(c=>c.className==='dot'?'•':c.textContent).join(' ')+(n.classList.contains('current')?' <':''))`);
  const shows = (lines, what) => app.until(async () => JSON.stringify(await tree()) === JSON.stringify(lines), what).catch(async e => assert.fail(`${e.message}; the tree: ${JSON.stringify(await tree())}`));
  const node = name => `[...document.querySelectorAll('.node')].find(n=>n.ariaLabel===${JSON.stringify(name)})`;
  const menu = async (name, item) => {
    const [x, y] = await app.spot(node(name));
    for (const type of ['mousePressed', 'mouseReleased']) await app.cdp('Input.dispatchMouseEvent', {type, x, y, button: 'right', clickCount: 1});
    await app.until(() => app.js(`!!document.querySelector('.menu')`), 'the menu');
    await app.click(`[...document.querySelectorAll('.menu button')].find(b=>b.textContent===${JSON.stringify(item)}&&!b.disabled)`);
  };
  /** Drags a row to a place `part` of the way down another. */
  const drag = async (name, to, part, picture) => {
    const [x, y] = await app.spot(node(name));
    const [tx, ty, h] = await app.js(`(()=>{const r=${to ? node(to) : `document.querySelector('.tree')`}.getBoundingClientRect();return [r.x+r.width/2,r.y,r.height]})()`);
    await app.cdp('Input.dispatchMouseEvent', {type: 'mouseMoved', x, y});
    await app.cdp('Input.dispatchMouseEvent', {type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1});
    for (const f of [0.3, 0.7, 1]) await app.cdp('Input.dispatchMouseEvent', {type: 'mouseMoved', x: x + (tx - x) * f, y: y + (ty + h * part - y) * f + (f < 1 ? 8 : 0), button: 'left', buttons: 1});
    if (picture) await app.picture(picture);
    await app.cdp('Input.dispatchMouseEvent', {type: 'mouseReleased', x: tx, y: ty + h * part, button: 'left', clickCount: 1});
  };
  const name = async (text, action) => {
    await app.until(() => app.js(`!!document.querySelector('dialog input')`), 'the dialog');
    await app.key('a', 65, {ctrl: true});
    await app.type(text);
    await app.button(action);
    await app.until(() => app.js(`!document.querySelector('dialog')`), 'the closed dialog');
  };

  // The project that is open alone goes into the new Solution as it is, with what is being typed.
  await importTexts(app, inDir('words.txt'), 200);
  await app.open('word 002');
  await app.write(' typed');
  app.dialogs.push(file);
  await app.begin('New Solution…');
  await shows(['words • <'], 'the Solution');
  assert.equal(saved().projects[0].path, 'words project/words.odixproj');
  assert(await app.unsaved());
  await app.begin('New project…');
  await app.until(() => app.js(`!!document.querySelector('dialog')`), 'the dialog');
  await app.type('Second');
  assert.equal(await app.js(`document.querySelector('dialog .field input').value`), inDir('Second'));
  await app.button('Create');
  await shows(['words •', 'Second <'], 'the second project');
  await app.key('n', 78, {ctrl: true});
  await name('zoo', 'Add');
  await app.until(async () => (await app.headword()) === 'zoo', 'the new entry');
  await app.write('second text');
  await shows(['words •', 'Second • <'], 'both marks');
  ok('a Solution around the open project, and a new project in it');

  // Each project keeps its place, its text and its keys.
  await app.click(node('words'));
  await app.until(async () => (await app.headword()) === 'word 002' && /typed$/.test(await app.text()), 'the first project as it was');
  await app.key('s', 83, {ctrl: true});
  await shows(['words <', 'Second •'], 'only one saved');
  await app.js(`${seen('.list')}[0].scrollTop=2600`);
  await app.until(async () => (await app.rows()).includes('word 100'), 'the scrolled list');
  await app.click(node('Second'));
  await app.until(async () => (await app.text()) === 'second text' && (await app.unsaved()), 'the second as it was');
  await app.previewSays('second text');
  await app.click(node('words'));
  await app.until(async () => (await app.rows()).includes('word 100') && !(await app.rows()).includes('word 002'), 'the list where it was');
  assert.equal(await app.js(`${seen('.list')}[0].scrollTop`), 2600);
  // Both build, one of them out of view.
  await app.button('Build');
  await app.click(node('Second'));
  await app.button('Build');
  await app.until(async () => (await app.status()).includes('Built 1 entry'), 'the second build', 30000);
  await app.click(node('words'));
  await app.until(async () => (await app.status()).includes('Built 200 entries'), 'the first build', 30000);
  ok('two projects are edited and built side by side');

  // Order and groups: with the mouse, the menu and the keyboard. All of it is saved at once.
  await app.button('New group…');
  await name('Old', 'Add');
  await shows(['▾ Old', 'words <', 'Second'], 'the group');
  await drag('Second', 'Old', 0.5, 'dragging');
  await shows(['▾ Old', '  Second', 'words <'], 'the project in the group');
  await drag('words', 'Second', 0.2);
  await shows(['▾ Old', '  words <', '  Second'], 'the project before the other');
  await app.js(`${node('words')}.focus()`);
  await app.cdp('Input.dispatchKeyEvent', {type: 'rawKeyDown', key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40, modifiers: 1});
  await shows(['▾ Old', '  Second', '  words <'], 'the project moved down with the keyboard');
  await menu('Old', 'New group in it…');
  await name('Inner', 'Add');
  await shows(['▾ Old', '  ▾ Inner', '  Second', '  words <'], 'the inner group');
  await drag('words', 'Inner', 0.5);
  await shows(['▾ Old', '  ▾ Inner', '    words <', '  Second'], 'a group in a group');
  assert.deepEqual(saved().projects.map(p => p.path.split('/')[0]), ['words project', 'Second']);
  // A group can't go into itself; dropped below everything, it leaves the one it is in.
  await drag('Old', 'Inner', 0.5);
  await drag('Inner', null, 0.9);
  await shows(['▾ Old', '  Second', '▾ Inner', '  words <'], 'the group on its own');
  await menu('Second', 'Move to group…');
  await app.until(() => app.js(`!!document.querySelector('dialog select')`), 'the groups');
  await app.picture('move');
  await app.choose(`document.querySelector('dialog select')`, '');
  await app.button('Move');
  await shows(['▾ Old', '▾ Inner', '  words <', 'Second'], 'the project in no group');
  await app.click(node('Inner'));
  await shows(['▾ Old', '▸ Inner', 'Second'], 'the closed group');
  await app.click(node('Inner'));
  await menu('Old', 'Remove group, keep its projects');
  await shows(['▾ Inner', '  words <', 'Second'], 'one group less');
  await menu('Inner', 'Rename…');
  await name('Main', 'Rename');
  await shows(['▾ Main', '  words <', 'Second'], 'the renamed group');
  await app.picture('solution');
  ok('groups and order: dragging, menu and keyboard');

  // The page of one project gets nothing from another.
  fs.mkdirSync(inDir('Second', 'resources'), {recursive: true});
  fs.writeFileSync(inDir('Second', 'resources', 'own.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="30" height="20"/>');
  const second = saved().projects.find(p => p.path.startsWith('Second')).id;
  const loads = async () => {
    const page = await app.until(() => app.previewSession(), 'the preview');
    return app.js(`new Promise(r=>{const i=new Image();i.onload=()=>r(true);i.onerror=()=>r(false);i.src='http://odixpage.localhost/${second}/res/own.svg'})`, page);
  };
  assert.equal(await loads(), false);
  await app.click(node('Second'));
  await wait(500);
  assert.equal(await loads(), true);
  ok('a page reaches the media of its own project only');

  // Closing one frees it; removing one leaves its files.
  await app.write(' and more');
  await menu('Second', 'Close');
  await shows(['▾ Main', '  words <', 'Second'], 'the closed project');
  // Even at once, while it is still closing.
  await app.click(node('Second'));
  await app.until(async () => (await app.rows()).join() === 'zoo', 'the project opened again');
  await app.open('zoo');
  await app.until(async () => (await app.text()) === 'second text and more', 'the saved text');
  await menu('Second', 'Remove from Solution');
  await shows(['▾ Main', '  words <'], 'the shorter list');
  assert(fs.existsSync(inDir('Second', 'Second.odixproj')) && fs.existsSync(inDir('Second', 'data', 'project.db')));
  app.dialogs.push([inDir('Second', 'Second.odixproj')]);
  await menu('Main', 'Add project or library…');
  await shows(['▾ Main', '  words <', '  Second'], 'the project added again');
  ok('closing, removing and adding a project');

  // Another program renames the Solution and takes a project off it.
  await app.click(node('Second'));
  await app.until(async () => (await app.rows()).join() === 'zoo', 'the second project');
  const theirs = saved();
  theirs.name = 'Theirs';
  theirs.projects = theirs.projects.filter(p => p.id !== second);
  fs.writeFileSync(file, JSON.stringify(theirs));
  await app.js(`dispatchEvent(new Event('focus'))`);
  await shows(['▾ Main', '  words <'], 'the list of the other program');
  assert.equal(await app.js(`document.querySelector('.solution .name').textContent`), 'Theirs');
  app.dialogs.push([inDir('Second', 'Second.odixproj')]);
  await app.from('Add to the Solution', 'Add project or library…');
  await shows(['▾ Main', '  words <', 'Second'], 'both again');
  ok('changes of another program are taken over');

  // Build All takes what is typed, also in a project out of view, and tells what became of each.
  const steps = () => app.js(`[...document.querySelectorAll('.build-all .line')].map(l=>l.querySelector('button').textContent+': '+l.querySelector('.state').textContent)`);
  const ends = (lines, what) => app.until(async () => (await app.js(`!!document.querySelector('.build-all > .notice')`)) && JSON.stringify(await steps()) === JSON.stringify(lines), what, 30000).catch(async e => assert.fail(`${e.message}; the steps: ${JSON.stringify(await steps())}`));
  const settings = async f => {
    await app.click(app.field('Settings of Build All'));
    await app.until(() => app.js(`!!document.querySelector('dialog .marks')`), 'the settings');
    await f();
    await app.button('Save');
    await app.until(() => app.js(`!document.querySelector('dialog')`), 'the closed dialog');
  };
  const mark = title => app.click(`[...document.querySelectorAll('dialog .marks label')].find(l=>l.textContent===${JSON.stringify(title)}).querySelector('input')`);
  await app.click(node('Second'));
  await app.until(async () => (await app.rows()).join() === 'zoo', 'the second project');
  await app.open('zoo');
  await app.write(' and all');
  await app.click(node('words'));
  await shows(['▾ Main', '  words <', 'Second •'], 'the unsaved project out of view');
  await app.button('Build All');
  await ends(['words: Built', 'Second: Built'], 'both builds');
  await shows(['▾ Main', '  words <', 'Second'], 'the saved project');
  assert.match(await app.js(`document.querySelector('.build-all').innerText`), /profile “release”: 2 built\.[^]*200 entries: [^]*words\.odix[^]*1 entry: /);
  assert(fs.existsSync(inDir('words project', 'build', 'release', '1', 'words.odix')) && fs.existsSync(inDir('Second', 'build', 'release', '1', 'Second.odix')));
  await app.picture('build-all');
  // Only one of them, with another profile.
  await settings(async () => {
    await app.choose(app.field('Profile of Build All'), 'draft');
    await mark('words');
    await app.picture('build-all-settings');
  });
  await app.until(() => saved().build_all.profile === 'draft', 'the saved settings');
  assert.deepEqual(saved().projects.map(p => p.build_all), [false, true]);
  await app.button('Build All');
  await ends(['Second: Built'], 'the only one');
  assert.match(await app.js(`document.querySelector('.build-all').innerText`), /profile “draft”/);
  // One that is gone stops it, as was chosen.
  const more = saved();
  more.projects.splice(1, 0, {...more.projects[1], id: '0197b000-0000-7000-8000-00000000000a', path: 'gone/Gone.odixproj'});
  fs.writeFileSync(file, JSON.stringify(more));
  await settings(async () => {
    await app.click(`document.querySelector('dialog .check input')`);
  });
  await shows(['▾ Main', '  words <', 'Gone unavailable', 'Second'], 'the one that is gone');
  assert.equal(saved().build_all.on_error, 'stop');
  await app.button('Build All');
  await ends(['Gone: Failed', 'Second: Not built'], 'the end after the first');
  assert.match(await app.js(`document.querySelector('.build-all').innerText`), /1 failed, 1 not built[^]*The project file is missing\./);
  await app.picture('build-all-failed');
  await menu('Gone', 'Remove from Solution');
  await shows(['▾ Main', '  words <', 'Second'], 'the list without it');
  await app.click(`document.querySelector('.build-all .notice button')`);
  await app.until(() => app.js(`!document.querySelector('.build-all')`), 'the closed list');
  ok('Build All: what is typed, settings and failures');

  // Closing the window saves every project, also those out of view.
  await app.click(node('Second'));
  await app.until(async () => (await app.rows()).join() === 'zoo', 'the second project');
  await app.open('zoo');
  await app.write(' last');
  await app.click(node('words'));
  await app.until(async () => (await app.rows()).includes('word 105'), 'the list where it was');
  await app.open('word 105');
  await app.write(' last');
  await shows(['▾ Main', '  words • <', 'Second •'], 'both marks');
  assert.deepEqual(app.errors.filter(e => !e.includes(second)), []);
  await app.close();
  fs.renameSync(inDir('words project'), inDir('moved'));
  app = await App.start(dir);
  assert.match(await app.js(`document.querySelector('.recent').innerText`), /Theirs · Solution/);
  await app.click(`document.querySelector('.recent')`);
  await app.until(async () => (await tree()).length === 3, 'the Solution');
  // Opening it opened no project, and says which one can't be found.
  assert.equal(await app.js(`document.querySelectorAll('.node.closed').length`), 2);
  assert.match((await tree())[1], /unavailable$/);
  await app.picture('unavailable');
  const lost = await app.js(`document.querySelector('.node.project').ariaLabel`);
  await app.click(node(lost));
  await app.until(async () => (await app.notice()).includes('Locate…'), 'the advice');
  app.dialogs.push(inDir('moved', 'words.odixproj'));
  await menu(lost, 'Locate…');
  await shows(['▾ Main', '  words', 'Second'], 'the project that was found');
  await app.click(node('words'));
  await app.until(async () => (await app.rows())[0] === 'word 000', 'the moved project');
  await app.click(node('Second'));
  await app.until(async () => (await app.rows()).join() === 'zoo', 'the second project');
  await app.open('zoo');
  await app.until(async () => (await app.text()) === 'second text and more and all last', 'the saved text');
  ok('closing saves all projects, and a moved one is found again');

  await menu('Second', 'Close');
  await app.until(() => app.js(`${node('Second')}.classList.contains('closed')`), 'the closed project');
  fs.writeFileSync(inDir('Second', 'data', 'project.db'), 'damaged');
  await app.click(node('Second'));
  await app.until(() => app.js(`!!document.querySelector('dialog input[type=radio]')`), 'the offer of snapshots');
  await app.button('Use this snapshot');
  await shows(['▾ Main', '  words', 'Second <'], 'the recovered project');
  assert.match(await app.notice(), /put back from a snapshot/);
  ok('a damaged project of a Solution is recovered');
  await app.click(app.field('Menu of the Solution'));
  await app.button('Close Solution');
  await app.until(() => app.js(`!!document.querySelector('.welcome')&&!document.querySelector('.explorer')`), 'the first page');
  assert.deepEqual(app.errors, []);
  await app.close();
}

async function library(dir) {
  const inDir = (...p) => path.join(dir, ...p);
  const put = (name, text) => {
    fs.mkdirSync(path.dirname(inDir(name)), {recursive: true});
    fs.writeFileSync(inDir(name), text);
  };
  const manifest = () => JSON.parse(fs.readFileSync(inDir('a project', 'a.odixproj'), 'utf8'));
  const libraryFile = inDir('Shared files', 'Shared files.odixlib');
  put('a.txt', 'ant\r\n<link rel="stylesheet" href="style.css"><b>ant</b>\r\n</>\r\n');
  put('new/style.css', 'b{color:rgb(1,2,3)}');
  put('new/other.js', '1');
  const app = await App.start(dir);
  const node = name => `[...document.querySelectorAll('.node')].find(n=>n.ariaLabel===${JSON.stringify(name)})`;
  const menu = async (name, item) => {
    const [x, y] = await app.spot(node(name));
    for (const type of ['mousePressed', 'mouseReleased']) await app.cdp('Input.dispatchMouseEvent', {type, x, y, button: 'right', clickCount: 1});
    await app.until(() => app.js(`!!document.querySelector('.menu')`), 'the menu');
    await app.click(`[...document.querySelectorAll('.menu button')].find(b=>b.textContent===${JSON.stringify(item)}&&!b.disabled)`);
  };
  const page = () => app.js(`document.querySelector('.library-page')?.innerText??''`);
  const colour = async () => {
    const s = await app.previewSession();
    return s && app.js(`document.querySelector('b')&&getComputedStyle(document.querySelector('b')).color`, s).catch(() => undefined);
  };
  const sources = () => app.js(`${seen('[aria-label="Media sources"] .line')}.map(l=>l.querySelector('.grow').innerText)`);
  const has = (...lines) => app.until(async () => {
    const s = await sources();
    return s.length === lines.length && lines.every((l, i) => s[i].includes(l));
  }, `the sources ${lines.join(', ')}`).catch(async e => assert.fail(`${e.message}; the sources: ${JSON.stringify(await sources())}`));

  // A new library goes into the Solution and gets its files on its own page.
  await importTexts(app, inDir('a.txt'), 1);
  app.dialogs.push(inDir('All.odixsln'));
  await app.begin('New Solution…');
  await app.until(() => app.js(`!!document.querySelector('.explorer')`), 'the Solution');
  await app.from('Add to the Solution', 'New library…');
  await app.until(() => app.js(`!!document.querySelector('dialog input')`), 'the dialog');
  await app.type('Shared files');
  await app.picture('library-new');
  await app.button('Create');
  await app.until(async () => (await page()).includes('No project of this Solution uses it yet'), 'the page of the library');
  assert(fs.existsSync(libraryFile));
  app.dialogs.push([inDir('new', 'style.css'), inDir('new', 'other.js')]);
  await app.button('Add files…');
  await app.until(async () => /folder, 2 files/.test(await page()) && (await page()).includes('style.css'), 'the files');
  ok('a new library and its files');

  // A project uses it, and its page shows the shared stylesheet.
  await app.click(node('a'));
  await app.open('ant');
  await app.previewSays('ant');
  await app.until(async () => (await colour()) === 'rgb(0, 0, 0)', 'the page without a stylesheet');
  await app.tab('Media');
  app.dialogs.push(libraryFile);
  await app.button('Add library…');
  await has('resources folder', 'Shared files shared, 2 files');
  await app.picture('library-media');
  assert.deepEqual([manifest().requires, manifest().resources.at(-1).path], [['library'], '../Shared files/Shared files.odixlib']);
  await app.tab('Entry');
  await app.until(async () => (await colour()) === 'rgb(1, 2, 3)', 'the shared stylesheet');
  await app.click(node('Shared files'));
  await app.until(async () => /Used by\s+a\s/.test(await page()), 'who uses it');
  await app.picture('library-page');
  // A change on the library's page reaches the project's.
  put('new/style.css', 'b{color:rgb(4,5,6)}');
  app.dialogs.push([inDir('new', 'style.css')], 'Replace');
  await app.button('Add files…');
  await app.until(() => fs.readFileSync(inDir('Shared files', 'resources', 'style.css'), 'utf8').includes('4,5,6'), 'the replaced file');
  await app.click(`[...document.querySelectorAll('.library-page button')].find(b=>b.textContent==='a')`);
  await app.until(async () => (await colour()) === 'rgb(4, 5, 6)', 'the new stylesheet in the project');
  ok('a project uses a library, and sees its changes');

  // Only a part of it: a folder, and a file in another.
  put('Shared files/resources/img/a.png', 'a');
  put('Shared files/resources/img/b.png', 'b');
  put('Shared files/resources/fonts/c.woff', 'c');
  await app.tab('Media');
  await app.button('Look again');
  await has('resources folder', 'shared, 5 files');
  await app.button('Choose files…');
  await app.until(() => app.js(`!!document.querySelector('dialog .choice')`), 'the files to choose');
  const radio = i => app.click(`document.querySelectorAll('dialog input[type=radio]')[${i}]`);
  const box = name => app.click(app.field(name));
  await radio(1);
  assert.equal(await app.js(`[...document.querySelectorAll('dialog button')].find(b=>b.textContent==='Save').disabled`), true, 'nothing chosen');
  await box('fonts/');
  await app.click(app.field('Show fonts/'));
  await app.until(() => app.js(`${app.field('fonts/c.woff')}?.checked&&${app.field('fonts/c.woff')}.disabled`), 'the file in the chosen folder');
  await app.click(app.field('Show img/'));
  await app.until(() => app.js(`!!${app.field('img/a.png')}`), 'the open folder');
  await box('img/a.png');
  await app.picture('library-choose');
  await app.button('Save');
  await has('resources folder', 'shared, 2 of 5 files');
  assert.deepEqual(manifest().resources.at(-1).only, ['fonts/', 'img/a.png']);
  await app.tab('Entry');
  await app.until(async () => (await colour()) === 'rgb(0, 0, 0)', 'the page without the file that was left out');
  await app.tab('Media');
  fs.rmSync(inDir('Shared files', 'resources', 'img', 'a.png'));
  await app.button('Look again');
  await has('resources folder', 'Not in the library: img/a.png');
  await app.button('Choose files…');
  await app.until(() => app.js(`!!document.querySelector('dialog .choice .bad')`), 'the missing file in the list');
  await radio(0);
  await app.button('Save');
  await has('resources folder', 'shared, 4 files');
  assert(!('only' in manifest().resources.at(-1)));
  ok('choosing files of a library');

  // Moved, it is reported in every place and found again.
  fs.renameSync(inDir('Shared files'), inDir('Moved'));
  await app.js(`dispatchEvent(new Event('focus'))`);
  await app.until(async () => (await app.js(`${node('Shared files')}?.innerText??''`)).includes('unavailable'), 'the mark in the Solution');
  await app.button('Look again');
  await app.until(async () => (await sources())[1]?.includes('there is no such file'), 'the problem');
  await app.picture('library-missing');
  await app.button('Build');
  await app.until(async () => (await app.notice()).includes('can\'t be used: there is no such file'), 'the failed build', 30000);
  await app.tab('Check');
  await app.button('Check the project');
  await app.until(async () => (await app.panel()).includes('1 problem with a shared library'), 'the check', 30000);
  const moved = inDir('Moved', 'Shared files.odixlib');
  await app.tab('Media');
  app.dialogs.push(moved);
  await app.button('Locate…');
  await has('resources folder', 'shared, 4 files');
  app.dialogs.push(moved);
  await menu('Shared files', 'Locate…');
  await app.until(async () => !(await app.js(`${node('Shared files')}.innerText`)).includes('unavailable'), 'the library in the Solution');
  ok('a library that was moved is found again');

  // Its own copy takes the library's place. The library stays, and Build All leaves it alone.
  await app.click(`[...document.querySelectorAll('.table button')].find(b=>b.ariaLabel==='Move Shared files up')`);
  await has('shared, 4 files', 'resources folder');
  await app.button('Make own copy');
  await has('packages/Shared files.zip ZIP, 4 files', 'resources folder');
  assert(fs.existsSync(moved) && !('id' in manifest().resources[0]) && !manifest().requires.length);
  await app.click(app.field('Settings of Build All'));
  await app.until(() => app.js(`!!document.querySelector('dialog .marks')`), 'the settings');
  assert.deepEqual(await app.js(`[...document.querySelectorAll('dialog .marks label')].map(l=>l.textContent)`), ['a']);
  await app.button('Cancel');
  await app.button('Build All');
  await app.until(async () => (await app.notice()).includes('1 built'), 'Build All', 30000);
  await app.click(node('Shared files'));
  await app.until(async () => (await page()).includes('No project of this Solution uses it yet'), 'the library nobody uses');
  await menu('Shared files', 'Remove from Solution');
  await app.until(() => app.js(`document.querySelectorAll('.node').length===1&&!document.querySelector('.library-page')`), 'the Solution without it');
  assert(fs.existsSync(path.join(dir, 'Moved', 'resources', 'style.css')));
  assert.deepEqual(app.errors.filter(e => !e.includes('/res/style.css')), []);
  await app.close();
  ok('an own copy, and a library is never built');
}

/** Imports a newer version, a part of another dictionary and a patch into a project. */
async function compare(dir) {
  const same = (list, want) => app.until(async () => JSON.stringify(await list()) === JSON.stringify(want), want.join());
  const inDir = (...p) => path.join(dir, ...p);
  const css = '<link rel="stylesheet" href="s.css">';
  const source = (file, entries) => {
    fs.mkdirSync(path.dirname(inDir(file)), {recursive: true});
    fs.writeFileSync(inDir(file), entries.map(([k, t]) => `${k}\n${t.startsWith('@@@') ? t : css + t}\n</>\n`).join(''));
  };
  source('one/animals.txt', [['ant', 'one ant'], ['bee', 'one bee'], ['cat', 'one cat'], ['dog', 'one dog'], ['emu', 'one emu'], ['ants', '@@@LINK=ant']]);
  fs.writeFileSync(inDir('one', 's.css'), 'body{color:navy}');
  source('two/animals.txt', [['ant', 'two ant'], ['bee', 'two bee'], ['dog', 'two dog'], ['emu', 'one emu'], ['fox', 'a <b>red</b> fox'], ['gnu', 'a gnu'], ['ants', '@@@LINK=bee']]);
  fs.writeFileSync(inDir('two', 's.css'), 'body{color:red}');
  source('three/plants.txt', [...Array(300)].map((_, i) => [`plant ${String(i).padStart(3, '0')}`, `<i>${i}</i>`]).concat([['ant', 'ant plant']]));

  const app = await App.start(dir);
  await importTexts(app, inDir('one', 'animals.txt'), 5);
  const has = (text, what = text) => app.until(async () => (await app.panel()).includes(text), what);
  const groups = () => app.js(`${seen('.compared nav button')}.map(b=>b.innerText.replace(/\\s+/g,' ').trim())`);
  const group = name => app.click(`${seen('.compared nav button')}.find(b=>b.textContent.startsWith(${JSON.stringify(name)}))`);
  const listed = (rows, what) => app.until(async () => (await app.rows()).join() === rows, what);
  const marks = () => app.js(`${seen('.compared .row')}.sort((a,b)=>a.dataset.row-b.dataset.row).map(r=>r.querySelector('.mark')?.textContent??'')`);
  const main = () => app.js(`${seen('.bar.top .primary')}[0]?.textContent`);
  const says = (text, what = text) => app.until(async () => (await main()) === text, what);
  const pick = async (word, modifiers) => {
    const [x, y] = await app.spot(app.row(word));
    for (const type of ['mousePressed', 'mouseReleased']) await app.cdp('Input.dispatchMouseEvent', {type, x, y, button: 'left', clickCount: 1, modifiers});
  };
  const sides = () => app.js(`[...document.querySelectorAll('.monaco-diff-editor .view-lines')].filter(e=>e.offsetParent).map(e=>e.innerText.replaceAll('\\u00a0',' ').trim())`);
  const start = async files => {
    app.dialogs.push(files.map(f => inDir(f)));
    await app.button('Import into project…');
  };

  for (const w of ['bee', 'dog']) {
    await app.open(w);
    await app.write(' (mine)');
  }
  // What was typed is saved before anything is compared.
  await start(['two/animals.txt']);
  await app.until(() => app.js(`!!document.querySelector('dialog')`), 'the question');
  assert.deepEqual(await app.js(`[...document.querySelectorAll('dialog [type=radio]')].map(r=>r.checked)`), [true, false], 'its name says that it is a newer version');
  await app.picture('source');
  await app.button('Compare');
  await has('Compared as a newer version of animals.txt');
  await same(groups, ['Overview', 'Conflicts 2', 'Changed in the source 1', 'New 2', 'Gone from the source 1', 'The same 1', 'Conflicts 1']);
  assert.equal(await main(), 'Import: 1 changed, 2 new, 0 deleted, 1 media file');
  assert.match(await app.panel(), /Take the place of the project’s: 1/);
  assert.doesNotMatch(await app.panel(), /Only in this project/);
  await app.picture('compare-overview');
  ok('a newer version is recognized and compared');

  await group('Conflicts');
  await listed('bee,dog', 'the conflicts');
  await app.until(async () => (await sides()).join('|') === 'one bee (mine)|two bee', 'both texts');
  await app.until(() => app.js(`document.querySelectorAll('.monaco-diff-editor .char-delete, .monaco-diff-editor .char-insert').length>0`), 'the marked differences');
  await has('You changed this entry, and so did the source.');
  await app.picture('compare');
  await app.button('Keep both');
  await says('Import: 1 changed, 3 new, 0 deleted, 1 media file');
  await same(marks, ['Both', '']);
  await app.key('ArrowDown', 40);
  await app.click(app.row('dog'));
  await app.until(async () => (await sides()).join('|') === 'one dog (mine)|two dog', 'the texts of the next one');
  await app.button('Take the source’s');
  await says('Import: 2 changed, 3 new, 0 deleted, 1 media file');
  await group('New');
  await listed('fox,gnu', 'the new ones');
  await app.until(() => app.js(`${seen('button')}.some(b=>b.textContent==='Preview the source’s')`), 'the button');
  await app.button('Preview the source’s');
  await app.previewSays('a red fox');
  assert.equal(await app.js(`getComputedStyle(document.body).color`, await app.previewSession()), 'rgb(0, 0, 128)', 'with the project’s styles');
  await app.picture('compare-preview');
  await app.button('Show the texts');
  await pick('gnu', 2);
  await has('2 selected');
  await app.button('Leave out');
  await app.until(async () => (await marks()).join() === 'Left out,Left out', 'both left out');
  await app.click(app.row('fox'));
  await app.button('Add');
  await says('Import: 2 changed, 2 new, 0 deleted, 1 media file');
  await group('Gone');
  await app.until(async () => (await sides())[0] === 'one cat', 'the text only the project has');
  await has('The source: no entry');
  await app.button('Delete');
  await says('Import: 2 changed, 2 new, 1 deleted, 1 media file');
  await app.click(`${seen('.compared nav button')}.at(-1)`);
  await listed('ants → bee', 'the redirect');
  await has('ants → ant');
  await app.button('Take the source’s');
  await says('Import: 2 changed, 2 new, 1 deleted, 1 redirect, 1 media file');
  await app.picture('compare-redirect');
  ok('choices for one and for several, texts and preview');

  // Meanwhile the project is edited, in an entry that would be changed.
  await app.tab('Entry');
  await app.open('ant');
  await app.write(' (mine too)');
  await app.tab('Comparison');
  await app.click(`${seen('.bar.top .primary')}[0]`);
  await app.until(async () => (await app.notice()).includes('Nothing was imported yet'), 'the comparison made again');
  await same(groups, ['Overview', 'Conflicts 1 of 3', 'New 1 of 2', 'Gone from the source 1', 'The same 1', 'Conflicts 1'].map(g => g.replace('1 of 3', '2 of 3')));
  await says('Import: 1 changed, 2 new, 1 deleted, 1 redirect, 1 media file');
  await app.click(`${seen('.bar.top .primary')}[0]`);
  await app.until(async () => (await app.notice()).includes('Imported: 1 changed, 2 new, 1 deleted, 1 redirect, 1 media file.'), 'the import');
  await listed('ant,bee,bee,dog,emu,fox', 'the new list');
  assert.equal(await app.js(`${seen('[role=tab]')}.some(t=>t.textContent==='Comparison')`), false);
  await app.open('dog');
  await app.until(async () => (await app.text()) === 'two dog', 'the text from the source');
  await app.previewSays('two dog');
  assert.equal(await app.js(`getComputedStyle(document.body).color`, await app.previewSession()), 'rgb(255, 0, 0)', 'the new styles');
  await app.picture('imported');
  await app.button('Undo');
  await app.until(async () => (await app.notice()).includes('its media are still in packages/animals.zip'), 'what undoing leaves');
  await listed('ant,bee,cat,dog,emu', 'the list as it was');
  await app.button('Redo');
  await listed('ant,bee,bee,dog,emu,fox', 'the import made again');
  ok('edits meanwhile, importing, undo and redo');

  // Another dictionary: a part of it, by a filter.
  await start(['three/plants.txt']);
  await app.until(() => app.js(`!!document.querySelector('dialog')`), 'the question');
  assert.equal(await app.js(`document.querySelector('dialog .primary').disabled`), true, 'no guess');
  await app.click(`document.querySelectorAll('dialog [type=radio]')[1]`);
  await app.button('Compare');
  await has('Compared as another dictionary.');
  await same(groups, ['Overview', 'New 300', 'New, headword exists 1']);
  await group('New');
  await app.until(async () => (await app.rows())[0] === 'plant 000', 'the plants');
  await app.click(`${seen('.compared .list')}[0]`);
  await app.key('a', 65, {ctrl: true});
  await has('300 selected');
  // However long a choice takes, the filter after it must not overtake it.
  await app.js(`(()=>{const o=window.fetch;window.fetch=function(u,...a){const go=()=>o.call(this,u,...a);if(!String(u).endsWith('/choose'))return go();window.fetch=o;return new Promise(r=>setTimeout(r,300)).then(go)}})();0`);
  await app.button('Leave out');
  await app.click(app.field('Filter differences'));
  await app.type('plant 12');
  await app.until(async () => (await app.rows()).length === 10, 'the filter');
  await app.button('Select all 10');
  await app.button('Add');
  await app.until(async () => (await groups())[1] === 'New 10 of 300', 'the part');
  await group('New, headword');
  await app.replace(app.field('Filter differences'), '');
  await listed('ant', 'the one with a headword of the project');
  await app.button('Leave out');
  await says('Import: 0 changed, 10 new, 0 deleted');
  await app.picture('compare-part');
  // From the first of the list to the last with the keyboard, past what was loaded.
  await group('New');
  await app.until(async () => (await app.rows())[0] === 'plant 000', 'the plants');
  await app.click(app.row('plant 000'));
  await app.key('End', 35, {shift: true});
  await has('300 selected');
  await app.click(`${seen('.bar.top .primary')}[0]`);
  await app.until(async () => (await app.notice()).includes('Imported: 0 changed, 10 new, 0 deleted.'), 'the import');
  await app.until(async () => (await app.rows()).length === 16, 'the longer list');
  ok('a part of another dictionary');

  // Changes made elsewhere need no question, and a comparison can be given up.
  fs.writeFileSync(inDir('edits.jsonl'), '{"op":"add","headword":"hen","html":"a hen"}\n');
  await start(['edits.jsonl']);
  await has('Changes to this dictionary itself.');
  await same(groups, ['Overview', 'New 1']);
  await app.button('Give up');
  await app.until(() => app.js(`!${seen('[role=tab]')}.some(t=>t.textContent==='Comparison')`), 'no comparison');
  const project = await app.js(`document.querySelector('.recent')?.textContent`);
  assert.equal(project, undefined);
  // The tab goes first, the file a moment later.
  await app.until(() => !fs.readdirSync(inDir('one', 'animals project', '.work')).some(f => f.startsWith('compare')), 'the temporary file gone');
  fs.writeFileSync(inDir('broken.mdx'), 'no dictionary');
  await start(['broken.mdx']);
  await app.until(() => app.js(`!!${seen('.notice.error')}.length`), 'what is wrong with the file');
  assert.deepEqual(app.errors, []);
  await app.close();
  ok('changes made elsewhere, giving up and a broken file');
}

/** Several entries at once, finding and replacing, and renaming with the links. */
async function bulk(dir) {
  const file = path.join(dir, 'words.txt');
  fs.writeFileSync(file, [['ant', '<p>red ant, see <a href="entry://bee">it</a></p>'], ['bee', 'red bee, red'], ['cat', 'Red <a href="entry://BEE#x">it</a>'], ['dog', 'blue'], ['emu', 'red'], ['wasp', '@@@LINK=bee']].map(([k, t]) => `${k}\n${t}\n</>\n`).join(''));
  const app = await App.start(dir);
  await importTexts(app, file, 5);
  const dialog = () => app.js(`document.querySelector('dialog')?.innerText??''`);
  const listed = (rows, what) => app.until(async () => (await app.rows()).join() === rows, what);
  const marks = () => app.js(`${seen('aside .row')}.sort((a,b)=>a.dataset.row-b.dataset.row).map(r=>r.querySelector('.mark')?.textContent??'').join()`);
  const selected = () => app.js(`${seen('aside .row.selected .head')}.map(e=>e.textContent).sort().join()`);
  const pick = async (word, modifiers, list) => {
    const [x, y] = await app.spot(app.row(word, list));
    for (const type of ['mousePressed', 'mouseReleased']) await app.cdp('Input.dispatchMouseEvent', {type, x, y, button: 'left', clickCount: 1, modifiers});
  };
  const says = text => app.until(async () => (await app.notice()).includes(text), text);
  const has = text => app.until(async () => (await app.panel()).includes(text), text);
  const foundRows = () => app.js(`${seen('.found .row')}.sort((a,b)=>a.dataset.row-b.dataset.row).map(r=>r.innerText.replace(/\\s+/g,' ').trim()).join('|')`);
  const sides = () => app.js(`[...document.querySelectorAll('.monaco-diff-editor .view-lines')].filter(e=>e.offsetParent).map(e=>e.innerText.replaceAll('\\u00a0',' ').trim()).join('|')`);
  const count = () => app.js(`${seen('.marked span')}[0]?.textContent`);

  await app.open('bee');
  await app.write(' typed');
  await pick('dog', 8);
  await app.until(async () => (await selected()) === 'bee,cat,dog', 'three rows');
  await pick('cat', 2);
  await app.until(async () => (await selected()) === 'bee,dog', 'two rows');
  assert.equal(await count(), '2 selected');
  assert.equal(await app.headword(), 'bee', 'the editor keeps its entry');
  await app.picture('selected');
  // What was typed is saved first, and the rows are still the same.
  await app.choose(app.field('Status of the selected entries'), 'done');
  await app.until(async () => (await marks()) === ',Done,,Done,', 'their status');
  assert.equal(await selected(), 'bee,dog');
  assert.equal(await app.unsaved(), false);
  await app.button('Delete 2 entries');
  await listed('ant,cat,emu', 'what is left');
  await app.button('Undo');
  await listed('ant,bee,cat,dog,emu', 'all of them');
  await app.button('Undo');
  await app.until(async () => (await marks()) === ',,,,', 'no status');
  await app.open('bee');
  await app.until(async () => (await app.text()) === 'red bee, red typed', 'the text that was typed');
  await app.button('Undo');
  await app.until(async () => (await app.text()) === 'red bee, red', 'the text as imported');
  await app.click(app.row('ant'));
  await app.key('ArrowDown', 40, {shift: true});
  await app.key('ArrowDown', 40, {shift: true});
  await app.until(async () => (await selected()) === 'ant,bee,cat', 'rows selected with the keyboard');
  ok('several rows: status, deleting and undo');

  await app.button('Replace…');
  await app.until(() => app.js(`!!${app.field('Find and replace')}`), 'the form');
  const inputs = `${seen('.panel form input')}`;
  assert.equal(await app.js(`${app.field('Entries to search')}.value`), 'selected');
  await app.replace(`${inputs}[0]`, 'red');
  await app.replace(`${inputs}[1]`, 'green');
  await app.button('Find');
  await has('Found in 2 entries.');
  assert.equal(await foundRows(), 'ant|bee 2');
  await app.choose(app.field('Entries to search'), 'all');
  await app.click(`${inputs}[2]`);
  assert.equal(await app.js(`${seen('.found')}.length&&${seen('.panel .bar.choose .primary')}[0].disabled`), true, 'these are the answer to another question');
  await app.button('Find');
  await has('Found in 4 entries.');
  await app.click(app.row('bee', '.found'));
  await app.until(async () => (await sides()) === 'red bee, red|green bee, green', 'the text before and after');
  await app.picture('replace');
  await pick('emu', 0, '.found');
  await app.button('Leave out');
  await app.until(async () => (await foundRows()) === 'ant|bee 2|cat|emu Left out', 'the one left out');
  // Meanwhile one is edited.
  await app.tab('Entry');
  await app.open('cat');
  await app.write(' red');
  await app.key('H', 72, {ctrl: true, shift: true});
  await app.button('Replace 4 in 3 entries');
  await says('Nothing was changed yet');
  assert.equal(await foundRows(), 'ant|bee 2|cat 2|emu Left out');
  await app.button('Replace 5 in 3 entries');
  await says('Replaced 5 in 3 entries.');
  await app.tab('Entry');
  await app.until(async () => (await app.text()) === 'green <a href="entry://BEE#x">it</a> green', 'the entry in the editor');
  await app.open('emu');
  await app.until(async () => (await app.text()) === 'red', 'the text that was left out');
  await app.tab('Replace');
  await app.click(`${inputs}[3]`);
  await app.replace(`${inputs}[0]`, '(');
  await app.button('Find');
  await says('Unclosed group');
  ok('finding and replacing, with edits meanwhile');

  // Renaming, first in the dialog.
  await app.tab('Entry');
  await app.open('bee');
  await app.previewSays('green bee');
  await app.replace(app.field('Headword'), 'honey bee');
  await app.button('Rename…');
  await app.until(async () => (await dialog()).includes('2 links in 2 entries (ant, cat) and 1 redirect.'), 'what leads to it');
  assert.deepEqual(await app.js(`[...document.querySelectorAll('dialog input')].map(i=>i.type==='checkbox'?i.checked:i.value)`), ['honey bee', true]);
  await app.picture('rename');
  await app.button('Rename');
  await says('Renamed 1 entry to “honey bee”. Changed to follow: 2 links in 2 entries and 1 redirect.');
  await listed('ant,cat,dog,emu,honey bee', 'its new place');
  await app.open('cat');
  await app.until(async () => (await app.text()) === 'green <a href="entry://honey bee#x">it</a> green', 'the link that followed');
  // Then by typing, which leaves the links until the author says so.
  await app.open('honey bee');
  await app.replace(app.field('Headword'), 'bumblebee');
  await app.key('s', 83, {ctrl: true});
  await says('Nothing has the headword “honey bee” any more, but 2 links in 2 entries and 1 redirect still lead to it.');
  await app.picture('links-left');
  await app.button('Change to “bumblebee”');
  await says('Changed to follow: 2 links in 2 entries and 1 redirect.');
  assert.doesNotMatch(await app.notice(), /Nothing has the headword/);
  await app.open('cat');
  await app.until(async () => (await app.text()) === 'green <a href="entry://bumblebee#x">it</a> green', 'the link that followed');
  await app.button('Undo');
  await app.until(async () => (await app.text()).includes('entry://honey bee'), 'the links undone');
  await app.button('Redo');
  await app.until(async () => (await app.text()).includes('entry://bumblebee'), 'the links changed again');
  ok('renaming with the links');

  // Many headwords.
  await app.tab('Replace');
  await app.choose(app.field('Search in'), 'headwords');
  await app.replace(`${inputs}[0]`, '^(.)(.*)$');
  await app.replace(`${inputs}[1]`, '$2$1');
  await app.button('Find');
  await has('Found in 5 headwords.');
  assert.equal(await foundRows(), 'ant → nta|bumblebee → umblebeeb|cat → atc|dog → ogd|emu → mue');
  await app.picture('replace-headwords');
  await app.button('Rename 5 entries');
  await says('Renamed 5 entries. Changed to follow: 2 links in 2 entries and 1 redirect.');
  await listed('atc,mue,nta,ogd,umblebeeb', 'the new list');
  await app.button('Undo');
  await listed('ant,bumblebee,cat,dog,emu', 'the list as it was');
  assert.deepEqual(app.errors, []);
  await app.close();
  ok('renaming many');
}

/** Markup that entries share is moved into the templates, and brought back. */
async function shared(dir) {
  const file = path.join(dir, 'words.txt');
  const text = (word, more = '') => `<div class="card"><p class="def">${word}</p></div>${more}`;
  const script = '<script>document.title="x"</script>';
  fs.writeFileSync(file, [['ant', text('ant', script)], ['bee', text('bee', script)], ['cat', `<p class="def">cat</p>${script}`], ['dog', text('dog', script)], ['emu', text('emu')]].map(([k, t]) => `${k}\n${t}\n</>\n`).join(''));
  const app = await App.start(dir);
  await importTexts(app, file, 5);
  const says = text => app.until(async () => (await app.notice()).includes(text), text);
  /** The rows: what was found, whether it is chosen and can be, and what else it says. */
  const parts = () => app.js(`${seen('.parts li')}.map(l=>({code:l.querySelector('code').textContent,on:l.querySelector('input').checked,free:!l.querySelector('input').disabled,says:l.innerText.replace(/\\s+/g,' ')}))`);
  const part = (code, inside) => `${seen('.parts li')}.find(l=>l.querySelector('code').textContent.includes(${JSON.stringify(code)}))?.querySelector(${JSON.stringify(inside)})`;
  const isOn = code => app.js(`${part(code, 'input')}.checked`);
  const sides = () => app.js(`[...document.querySelectorAll('.monaco-diff-editor .view-lines')].filter(e=>e.offsetParent).map(e=>e.innerText.replaceAll('\\u00a0',' ').replaceAll('\\n','').trim()).join('|')`);
  const boxed = async () => {
    const s = await app.previewSession();
    return s && app.js(`document.querySelectorAll('.card > .def').length`, s).catch(() => undefined);
  };
  const template = async name => {
    await app.tab('Templates');
    await app.until(() => app.js(`!!${app.field('Template')}`), 'the templates');
    await app.choose(app.field('Template'), name);
  };

  /** Undoing or redoing is over when the other one can be done. */
  const can = name => app.until(() => app.js(`${seen('.commands button')}.some(b=>b.getAttribute('aria-label')===${JSON.stringify(name)}&&!b.disabled)`), `${name} to be possible`);

  await template('page_head');
  await app.button('Find shared parts…');
  await app.until(async () => (await parts()).length === 3, 'what the entries share');
  let p = await parts();
  assert.deepEqual(p.map(x => [x.code, x.on, x.free]), [[script, false, false], ['<div class="card"> … </div>', false, false], ['<p class="def"> … </p>', false, false]]);
  assert.match(p[1].says, /Wrapper in 4 of 5 entries Before and after each entry Also for the 1 entry without it/);
  assert.match(p[2].says, /all 5 entries.*What is around it can’t be moved/);
  await app.until(async () => (await app.picked()) === 'ant', 'an entry to see it with');
  await app.picture('shared');

  // One entry lacks the wrapper, and is corrected.
  await app.click(part('card', '.where button'));
  await app.until(async () => (await app.panel()).includes('Correct them and search again'), 'the entries without it');
  await app.picture('shared-lacking');
  await app.click(`${seen('.found .table .line')}[0]`);
  await app.until(async () => (await app.headword()) === 'cat', 'the entry without it');
  await app.click(app.editor);
  await app.key('a', 65, {ctrl: true});
  await app.type(text('cat', script));
  // The editor closes a bracket by itself.
  await app.key('Delete', 46);
  await app.until(async () => (await app.text()).replaceAll('\n', '') === text('cat', script), 'the corrected text');
  // The last entry gets the script with the others. A script around all entries runs only once.
  await app.tab('Shared parts');
  await app.click(part('<script', '.where label input'));
  await app.until(() => app.js(`!${part('<script', 'input')}.disabled`), 'the script to be free');
  await app.click(part('<script', 'input'));
  await app.until(() => isOn('<script'), 'the script to be chosen');
  await app.choose(part('<script', 'select'), 'body_footer');
  await app.until(async () => /DictTango doesn’t show this template yet/.test((await parts())[0].says), 'the warning');
  await app.choose(part('<script', 'select'), 'entry');
  // What was typed is saved, so the search is made again, with the choices kept.
  await app.button('Move 1 part into the templates');
  await says('Nothing was moved yet');
  p = await parts();
  assert.deepEqual(p.map(x => [x.on, x.free]), [[true, true], [true, true], [true, true]]);
  await app.click(part('card', 'input'));
  await app.until(async () => !(await isOn('class="def"')), 'what is inside to be left out with it');
  await app.click(part('class="def"', 'input'));
  await app.until(() => isOn('card'), 'what is around it to be chosen again');
  await app.click(app.row('bee'));
  await app.until(async () => (await sides()) === `${text('bee', script)}|bee`, 'the text now and then');
  await app.picture('shared-text');
  await app.button('Preview');
  await app.until(async () => (await app.preview())?.includes('bee') && (await boxed()) === 1, 'the page with the new templates');
  await app.picture('shared-preview');
  await app.button('New templates');
  await app.until(async () => (await sides()).endsWith('|<div class="card"><p class="def">'), 'the new template');
  await app.picture('shared-templates');
  await app.button('Move 3 parts into the templates');
  await says('Moved out of 5 entries into: Before each entry, After each entry.');
  ok('shared parts: found, corrected, chosen and moved');

  await template('entry_header');
  await app.until(async () => (await app.text()) === '<div class="card"><p class="def">', 'the template');
  await app.tab('Entry');
  await app.until(async () => (await app.text()) === 'bee' && (await boxed()) === 1, 'the bare text, on the same page');
  await app.tab('Shared parts');
  await app.button('Undo');
  await can('Redo');
  await template('entry_header');
  await app.until(async () => (await app.text()) === '', 'the template as it was');
  await app.tab('Shared parts');
  await app.button('Redo');
  await app.until(() => app.js(`${app.field('Redo')}.disabled`), 'the step made again');
  await template('entry_header');
  await app.until(async () => (await app.text()) === '<div class="card"><p class="def">', 'the template made again');
  // Undo doesn't take the author's own words away without asking.
  await app.write('<hr>');
  await app.key('s', 83, {ctrl: true});
  await app.until(async () => !(await app.unsaved()), 'saving');
  await app.tab('Shared parts');
  app.dialogs.push('Cancel');
  await app.button('Undo');
  await app.until(() => app.dialogs.length === 0, 'the question');
  await template('entry_header');
  await app.until(async () => (await app.text()) === '<div class="card"><p class="def"><hr>', 'the template that was edited');
  await app.tab('Shared parts');
  app.dialogs.push('Go on');
  await app.button('Undo');
  await can('Redo');
  assert.equal(app.dialogs.length, 0);
  await template('entry_header');
  await app.until(async () => (await app.text()) === '', 'the template without that');
  await app.tab('Shared parts');
  // The notice above has a button of this name too.
  await app.click(`${seen('.panel button')}.find(b=>b.textContent==='Close')`);
  await app.until(async () => !(await app.js(`${seen('[role=tab]')}.some(t=>t.textContent==='Shared parts')`)), 'the tab to close');
  assert.deepEqual(app.errors, []);
  await app.close();
  ok('shared parts: undo asks before it drops an edited template');
}

/** Entries in JSON: typing with the schema's help, what is wrong with them, their views and settings. */
async function json(dir) {
  const inDir = (...p) => path.join(dir, ...p);
  const views = {
    'entry.html': '<h1>{{ headword }}</h1>{% for s in entry.senses %}{% include "sense.html" %}{% endfor %}',
    'sense.html': '<p>{{ s.text }} {% for w in s.see|default([]) %}<a href="{{ w|entry_link }}">{{ w }}</a>{% endfor %}</p>',
    'schema.json': JSON.stringify({type: 'object', properties: {senses: {type: 'array'}, level: {type: 'number', description: 'How hard the word is'}}}),
  };
  fs.writeFileSync(inDir('words.txt'), 'ant\n{"senses":[{"text":"small","see":["bee"]}],"level":1.10}\n</>\nbee\n{"senses":[{"text":"flies"}]}\n</>\ncat\n{"senses":[{"text":"purrs","see":["gone"]}],"level":"x"}\n</>\n');
  fs.writeFileSync(inDir('words.meta.json'), JSON.stringify({title: 'Words', content: 'json', casefold: 'full', json: {words: ['/senses/*/see/*']}}));
  fs.mkdirSync(inDir('words.views'));
  for (const [name, text] of Object.entries(views)) fs.writeFileSync(inDir('words.views', name), text);
  const app = await App.start(dir);
  await importTexts(app, inDir('words.txt'), 3);
  const project = inDir('words project');
  const wrong = () => app.js(`${seen('.wrong')}.map(n=>n.innerText).join()`);
  const marks = () => app.js(`${seen('.monaco .squiggly-error,.monaco .squiggly-warning')}.length`);
  const laidOut = '{\n  "senses": [\n    {\n      "text": "small",\n      "see": [\n        "bee"\n      ]\n    }\n  ],\n  "level": 1.10\n}';

  await app.open('ant');
  await app.previewSays('small bee');
  await app.until(async () => (await app.text()) === laidOut, 'the entry in lines');
  assert(await app.js(`new Set(${seen('.monaco .view-line span span')}.map(s=>getComputedStyle(s).color)).size>2`), 'the colours of JSON');
  assert.equal(await app.unsaved(), false);
  await app.picture('json');
  // The schema marks what doesn't fit, which a build takes all the same.
  await app.open('cat');
  await app.until(marks, 'the mark of the schema');
  assert.equal(await wrong(), '');
  ok('entries in JSON: laid out, coloured, shown by their views, marked by the schema');

  await app.open('ant');
  await app.until(async () => (await app.text()) === laidOut, 'the entry');
  await app.write('x');
  await app.until(async () => /^Line 11: there is more after the end of the entry/.test(await wrong()), 'what is wrong and where');
  await app.previewSays('{');
  await app.picture('json-wrong');
  await app.button('Go there');
  await app.until(() => app.js(`document.querySelector('.line-numbers.active-line-number')?.textContent==='11'`), 'the line');
  await app.button('Revert');
  await app.until(async () => (await app.text()) === laidOut && !(await wrong()), 'the saved text');
  const menu = await app.editorMenu();
  assert(menu.items.includes('Format JSON') && !menu.items.some(i => /^Format (HTML|Document|Selection)/.test(i)), `in the menu: ${menu.items}`);
  await app.key('Escape', 27);
  // One line, and laid out again with the keys.
  await app.replace(app.editor, '{"senses":[{"text":"tiny"}],"level":1.10}');
  // The editor closes brackets by itself, and a text that arrives in one piece doesn't type over them.
  await app.key('Delete', 46);
  await app.key('Delete', 46);
  await app.previewSays('tiny');
  await app.key('f', 70, {shift: true, alt: true});
  await app.until(async () => (await app.text()).includes('\n  "level": 1.10\n'), 'the formatted text');
  await app.key('s', 83, {ctrl: true});
  await app.until(async () => !(await app.unsaved()), 'saving');
  ok('entries in JSON: what is wrong is said with its line, and formatting');

  // A view is seen before it is saved, and named when it is wrong.
  await app.tab('Templates');
  const part = app.field('Template');
  await app.until(async () => (await app.js(`${part}.value`)) === 'views/entry.html', 'the view of every entry');
  assert.deepEqual(await app.js(`[...${part}.options].map(o=>o.value).slice(0,4)`), ['views/entry.html', 'views/schema.json', 'views/sense.html', 'page_head']);
  await app.write('<hr title="{{ entry.level|default("-") }}">{{ entry.level }}{# a note #}');
  await app.previewSays('1.10');
  // HTML and the template syntax have their own colours, also in the value of an attribute.
  const colour = text => app.js(`(()=>{const s=[...document.querySelectorAll('.monaco .view-line span span')].find(s=>s.offsetParent&&s.textContent.replaceAll('\\u00a0',' ').includes(${JSON.stringify(text)}));return s&&getComputedStyle(s).color})()`);
  await app.until(async () => (await colour('for')) && (await colour('for')) !== (await colour('h1')), 'the colours of the view');
  const colours = await Promise.all(['h1', 'for', 'senses', 'default', '"-"', 'a note'].map(colour));
  assert(colours.every(Boolean) && new Set(colours).size === 6, `six colours: ${colours}`);
  await app.picture('json-views');
  await app.write('{% end %}');
  await app.until(async () => /entry\.html/.test(await wrong()), 'what is wrong with the view');
  await app.button('Revert');
  await app.until(async () => !(await wrong()) && !(await app.unsaved()), 'the saved view');
  await app.button('New view…');
  await app.until(() => app.js(`!!document.querySelector('dialog')`), 'the dialog');
  await app.type('sense');
  await app.until(async () => /There is a view with this name/.test(await app.js(`document.querySelector('dialog').innerText`)), 'the name that is taken');
  await app.type('s');
  await app.button('Add');
  await app.until(async () => (await app.js(`${part}.value`)) === 'views/senses.html', 'the new view');
  await app.write('<b>new</b>');
  await app.key('s', 83, {ctrl: true});
  await app.until(() => fs.existsSync(path.join(project, 'views/senses.html')), 'its file');
  app.dialogs.push('Delete');
  await app.button('Delete view');
  await app.until(() => !fs.existsSync(path.join(project, 'views/senses.html')), 'the deletion');
  await app.until(async () => (await app.js(`${part}.value`)) === 'views/entry.html', 'the view that is left');
  ok('views: seen before they are saved, added and deleted');

  // The check, and the settings that say what fields mean.
  await app.tab('Settings');
  await app.until(async () => /Fields of the entries/.test(await app.panel()), 'the fields');
  await app.js(`${seen('textarea.code')}[1].scrollIntoView({block:'center'})`);
  await app.replace(`${seen('textarea.code')}[1]`, '/senses/*/note');
  await app.picture('json-settings');
  await app.button('Save settings');
  await app.until(async () => JSON.parse(fs.readFileSync(path.join(project, 'words.odixproj'), 'utf8')).dictionary.json.markup?.[0] === '/senses/*/note', 'the saved fields');
  await app.tab('Check');
  await app.button('Check the project');
  await app.until(async () => /1 problem in 3 entries/.test(await app.panel()), 'the check');
  const says = await app.panel();
  assert(/1 entry doesn’t fit the schema/.test(says) && /1 linked word has no entry/.test(says) && /1 pointer in the settings fits nothing/.test(says), says);
  await app.picture('json-check');
  await app.button('Build');
  await app.until(async () => /Built 3 entries/.test(await app.status()), 'the build', 20000);

  // Replacing leaves out what would no longer be JSON.
  await app.tab('Replace');
  await app.replace(`${seen('form[aria-label="Find and replace"] input')}[0]`, '"flies"');
  await app.replace(`${seen('form[aria-label="Find and replace"] input')}[1]`, 'flies');
  await app.button('Find');
  await app.until(async () => /no longer be JSON: 1 entry/.test(await app.panel()), 'the entry that is left out');
  ok('entries in JSON: settings, check, build and replacing');
  await app.close();
  assert.deepEqual(app.errors, []);
}

/** The last check, and the finished files in a folder. */
async function styles(dir) {
  const inDir = (...p) => path.join(dir, ...p);
  fs.writeFileSync(inDir('words.txt'), 'ant\n`1`one\n</>\nbee\n`1`two`2`x\n</>\ncat\n`7`three\n</>\n');
  fs.writeFileSync(inDir('words.meta.json'), JSON.stringify({title: 'Words', content: 'html-compact', casefold: 'full', compact_styles: {1: ['<b>', '</b>'], 2: ['<i>', '</i>'], 3: ['<u>', '</u>']}}));
  const app = await App.start(dir);
  await importTexts(app, inDir('words.txt'), 3);
  const project = inDir('words project');
  const manifest = () => JSON.parse(fs.readFileSync(path.join(project, 'words.odixproj'), 'utf8')).dictionary;
  await app.open('ant');
  await app.previewSays('one');
  const html = async () => app.js('document.body.innerHTML', await app.previewSession()).catch(() => '');
  assert.match(await html(), /<b>one<\/b>/);

  await app.tab('Settings');
  const dirty = () => app.js(`!!${seen('[role=tab] .dot')}.length`);
  const problem = () => app.js(`${seen('.notice.error')}.map(n=>n.innerText).join()`);
  const counts = () => app.js(`${seen('.styles .count')}.map(e=>e.textContent)`);
  await app.until(async () => (await counts()).join() === '2 entries,1 entry,not used', 'the counts');
  assert.deepEqual(await app.js(`[1,2,3].map(n=>document.querySelector('[aria-label="Remove style '+n+'"]').disabled)`), [true, true, false]);
  assert.match(await app.panel(), /Style 7 is missing, and 1 entry uses it/);
  await app.button('Remove style 3');
  await app.button('Add style 7');
  await app.replace(app.field('HTML before a text in style 7'), '<s>');
  await app.replace(app.field('HTML after a text in style 7'), '</s>');
  await app.replace(app.field('HTML before a text in style 1'), '<em>');
  await app.replace(app.field('HTML after a text in style 1'), '</em>');
  await app.picture('styles');
  app.dialogs.push('Cancel');
  await app.button('Save settings');
  await app.until(async () => !app.dialogs.length && (await dirty()), 'the question');
  await wait(200);
  assert.deepEqual([manifest().compact_styles[1], await problem()], [['<b>', '</b>'], '']);
  app.dialogs.push('Save');
  await app.button('Save settings');
  await app.until(async () => !(await dirty()) && (await counts()).join() === '2 entries,1 entry,1 entry', 'the new styles');
  assert.deepEqual(manifest().compact_styles, {1: ['<em>', '</em>'], 2: ['<i>', '</i>'], 7: ['<s>', '</s>']});
  await app.tab('Entry');
  await app.until(async () => (await html()).includes('<em>one</em>'), 'the new style in the preview');
  await app.tab('Settings');
  ok('numbered styles: counts, a question before saving, and the preview');

  const custom = `document.querySelector('.panel:not([hidden]) textarea.code')`;
  await app.js(`${custom}.scrollIntoView({block:'center'})`);
  await app.replace(custom, '{"edition": }');
  await app.button('Save settings');
  await app.until(async () => (await problem()).includes('JSON object'), 'the refusal');
  await app.replace(custom, '{"edition": 2}');
  await app.button('Save settings');
  await app.until(async () => !(await dirty()) && !(await problem()), 'the properties saved');
  assert.deepEqual(manifest().custom, {edition: 2});

  fs.writeFileSync(inDir('map.json'), 'one');
  app.dialogs.push([inDir('map.json')]);
  const user = `document.querySelector('[aria-label="Your own files"]')`;
  await app.js(`${user}.scrollIntoView({block:'end'})`);
  await app.button('Add files…');
  await app.until(() => app.js(`${user}.innerText.includes('map.json')`), 'the file');
  fs.writeFileSync(inDir('map.json'), 'other');
  app.dialogs.push([inDir('map.json')], 'Replace');
  await app.button('Add files…');
  await app.until(() => fs.readFileSync(path.join(project, 'user', 'map.json'), 'utf8') === 'other', 'the file replaced');
  await app.js(`${user}.scrollIntoView({block:'end'})`);
  await app.button('Rename map.json');
  await app.replace(app.field('New name of map.json'), 'data/map 2.json');
  await app.button('Rename');
  await app.until(() => app.js(`${user}.innerText.includes('data/map 2.json')`), 'the new name');
  assert(fs.existsSync(path.join(project, 'user', 'data', 'map 2.json')) && !fs.existsSync(path.join(project, 'user', 'map.json')));
  await app.picture('own-files');
  app.dialogs.push('Cancel');
  await app.button('Delete data/map 2.json');
  await app.until(() => !app.dialogs.length, 'the question');
  await wait(200);
  assert(fs.existsSync(path.join(project, 'user', 'data', 'map 2.json')));
  app.dialogs.push('Delete');
  await app.button('Delete data/map 2.json');
  await app.until(() => app.js(`!${user}.innerText.includes('map 2')`), 'the file gone');
  assert.deepEqual([fs.readdirSync(path.join(project, 'user')), app.errors], [[], []]);
  await app.close();
  ok('the author\u2019s own properties and files');
}

async function publish(dir) {
  const inDir = (...p) => path.join(dir, ...p);
  const file = inDir('words.txt');
  texts(file, ['ant\r\n<p>an ant</p>', 'bee\r\n<div><p>a <img src="bee.png"> bee, see <a href="entry://wasp">wasp</a></p><p>more</p></div>']);
  fs.mkdirSync(inDir('out'));
  fs.writeFileSync(inDir('out', 'mine.txt'), 'mine');
  const out = () => fs.readdirSync(inDir('out')).sort();
  const app = await App.start(dir);
  await importTexts(app, file, 2, 'Format the HTML', 'Detect shared content');
  const project = inDir('words project');
  await app.open('bee');
  // The editor wraps the long line.
  await app.until(async () => /^<div>\n  <p>a <img [^]*<\/p>\n  <p>more<\/p>\n<\/div>$/.test(await app.text()), 'the formatted text');
  ok('import with formatted HTML, without looking for shared content');
  const says = part => app.until(async () => (await app.notice()).includes(part), part, 30000);
  const quiet = () => app.until(() => app.js(`!document.querySelector('.job')`), 'the end of the job', 30000);
  const ask = async () => {
    await app.button('Publish…');
    await app.until(() => app.js(`!!document.querySelector('dialog')`), 'the dialog');
  };
  const given = () => app.js(`[document.querySelector('dialog input').value,document.querySelector('dialog select').value].join('|')`);

  // A problem: nothing is published before the author decides.
  await ask();
  assert.equal(await given(), '|release');
  app.dialogs.push(inDir('out'));
  await app.button('Browse…');
  await app.until(async () => (await given()) === `${inDir('out')}|release`, 'the folder');
  await app.picture('publish');
  await app.button('Publish');
  await says('Not published yet. The check found: 1 media file is missing. The settings name no author, licence or language. 1 linked word has no entry.');
  await quiet();
  assert.deepEqual(out(), ['mine.txt']);
  await app.button('Show the problems');
  await app.until(async () => /1 media file is missing[^]*bee\.png[^]*1 linked word has no entry[^]*wasp/.test(await app.panel()), 'the problems');
  await app.picture('publish-problems');

  // What is typed meanwhile belongs to the next one.
  await app.tab('Entry');
  await app.open('ant');
  await app.write(' LATER');
  await app.key('s', 83, {ctrl: true});
  await app.until(async () => !(await app.unsaved()), 'saving meanwhile');
  await app.button('Publish anyway');
  await says('Published in');
  const [first] = out().filter(n => n !== 'mine.txt');
  const now = new Date();
  assert.equal(first, `words ${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`);
  assert.equal(await app.js(`${seen('.notice code')}[0].textContent`), inDir('out', first));
  assert(!(await app.notice()).includes('Not published yet'));
  const size = n => fs.statSync(inDir('out', n, 'words.odix')).size;
  assert.deepEqual([fs.readdirSync(inDir('out', first)), size(first)], [['words.odix'], fs.statSync(path.join(project, 'build', 'release', '1', 'words.odix')).size]);
  await app.picture('published');
  ok('publishing in spite of a problem');

  // Repaired: published at once, in the same folder, which is remembered.
  fs.mkdirSync(path.join(project, 'resources'), {recursive: true});
  fs.writeFileSync(path.join(project, 'resources', 'bee.png'), 'x');
  // A file that was only just written could change once more, so its package isn't used again.
  const old = new Date(Date.now() - 60000);
  fs.utimesSync(path.join(project, 'resources', 'bee.png'), old, old);
  await ask();
  assert.equal(await given(), `${inDir('out')}|release`);
  await app.button('Publish');
  await says(`${first} (2)`);
  assert.deepEqual([out(), fs.readdirSync(inDir('out', `${first} (2)`))], [['mine.txt', first, `${first} (2)`], ['words.odix', 'words.res.zip']]);

  // The same media again, and entries without what doesn't show.
  await quiet();
  assert(!(await app.notice()).includes('packed again'));
  await ask();
  assert.deepEqual(await app.ticked(), ['Pack the media']);
  await app.tick('Minify the HTML');
  await app.picture('publish-options');
  await app.button('Publish');
  await says('The media haven’t changed, so they weren’t packed again.');
  await says(`${first} (3)`);
  const zip = n => fs.readFileSync(inDir('out', `${first} (${n})`, 'words.res.zip'));
  assert(zip(2).equals(zip(3)));
  // Then none. Both choices are remembered.
  await quiet();
  await ask();
  assert.deepEqual(await app.ticked(), ['Pack the media', 'Minify the HTML']);
  await app.tick('Pack the media');
  await app.button('Publish');
  await says('The media were left out, so readers need the .res.zip they already have.');
  await says(`${first} (4)`);
  assert.deepEqual(fs.readdirSync(inDir('out', `${first} (4)`)), ['words.odix']);
  ok('publishing minified, with the media of the last time and without any');

  // Refused, and overtaken by another build.
  await quiet();
  await ask();
  await app.replace(`document.querySelector('dialog input')`, project);
  await app.button('Publish');
  await says('own folder');
  await quiet();
  fs.unlinkSync(path.join(project, 'resources', 'bee.png'));
  await ask();
  await app.replace(`document.querySelector('dialog input')`, inDir('out'));
  await app.choose(`document.querySelector('dialog select')`, 'draft');
  await app.button('Publish');
  await says('The profile “draft” makes no full-text index.');
  await quiet();
  await app.button('Build');
  await app.until(async () => (await app.status()).includes('Built 2 entries'), 'the build', 30000);
  await quiet();
  await app.button('Publish anyway');
  await says('Nothing was published: the project was built again meanwhile');
  assert.equal(out().length, 5);
  assert(!(await app.notice()).includes('Not published yet'));
  assert.equal(fs.readFileSync(inDir('out', 'mine.txt'), 'utf8'), 'mine');
  assert.deepEqual(app.errors, []);
  await app.close();
  ok('publishing without problems, a refusal, and a build in between');
}

/** Edge without a window, in the size of a phone. An ordinary browser: nothing of Studio is in it. */
class PhoneBrowser extends App {
  static async open(dir, url) {
    const b = new PhoneBrowser();
    const port = await freePort();
    b.dir = dir;
    b.errors = [];
    const edge = ['ProgramFiles(x86)', 'ProgramFiles'].map(v => path.join(process.env[v] ?? '', 'Microsoft/Edge/Application/msedge.exe')).find(p => fs.existsSync(p));
    b.process = spawn(edge, ['--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-extensions', `--remote-debugging-port=${port}`, `--user-data-dir=${path.join(dir, 'phone')}`, 'about:blank'], {stdio: 'ignore'});
    running.add(b);
    b.ended = new Promise(r => b.process.once('exit', r)).then(() => running.delete(b));
    const until = Date.now() + 20000;
    let target;
    while (!target) {
      assert(Date.now() < until, 'Edge did not start');
      target = (await fetch(`http://127.0.0.1:${port}/json`).then(r => r.json(), () => [])).find(p => p.type === 'page');
      if (!target) await wait(50);
    }
    await b.connect(target);
    await b.cdp('Emulation.setDeviceMetricsOverride', {width: 412, height: 800, deviceScaleFactor: 1, mobile: true});
    await b.cdp('Page.navigate', {url});
    return b;
  }
  /** The debugging session of the dictionary's page that is shown. */
  async session() {
    const src = await this.js(`document.querySelector('iframe:not(.next)')?.src`);
    for (const id of src ? this.frames.keys() : []) if ((await this.js('location.href', id).catch(() => '')) === src) return id;
    return undefined;
  }
  async inPage(expression) {
    const s = await this.session();
    return s && this.js(expression, s).catch(() => undefined);
  }
  shows = part => this.until(async () => (await this.inPage('document.body?.innerText'))?.includes(part), `${part} on the phone`);
  says = () => this.js(`document.querySelector('p').textContent`);
  /** A real click on something in the dictionary's page, whose frame fills the window. */
  async tap(selector) {
    const at = await this.until(() => this.inPage(`(()=>{const r=document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect();return r&&[r.x+r.width/2,r.y+r.height/2]})()`), selector);
    // For an instant after a page came to the front, clicks still go to the one before.
    await wait(100);
    await this.clickAt(...at);
  }
  async end() {
    // Edge may be gone before it answers, or not close at all.
    await Promise.race([this.cdp('Browser.close').catch(() => {}), this.ended, wait(3000)]);
    this.process.kill();
    await this.ended;
  }
}

/** The dialog moves when the computer's addresses arrive, and then a click can miss. Over Wi-Fi, Windows would ask. */
const overCable = app => app.until(async () => {
  const cable = `document.querySelectorAll('dialog input[type=radio]')[1]`;
  if (await app.js(`${cable}.checked`)) return true;
  await app.click(cable);
  return false;
}, 'the choice of the cable');

/** The preview on a phone, through the address for a cable: another one would make Windows ask. */
async function phone(dir) {
  const inDir = (...p) => path.join(dir, ...p);
  const {left, server, udp} = await traps(dir);
  const filler = Array.from({length: 80}, (_, i) => `<p id="l${i}">line ${i}</p>`).join('');
  // Each step tries to go on to the next by itself, but only on the phone.
  const walk = Array.from({length: 8}, (_, i) => `walk ${i}\r\n<p>step ${i}</p><script>if(location.port)setInterval(()=>parent.postMessage({odix:'entry',link:'walk ${i + 1}'},'*'),50)</script>`);
  texts(inDir('words.txt'), [`bee\r\n<p id="a"><a class="nap" href="entry://cat%20nap">see</a> <a class="none" href="entry://wasp">wasp</a> <a class="walk" href="entry://walk 0">walk</a></p><table><tr><td>cell</td></tr></table>${filler}`, 'cat nap\r\n<p>a nap <a class="far" href="entry://bee#l40">far</a></p>', ...walk]);
  // On its own: an import gives the scripts an entry names to every page.
  texts(inDir('pets.txt'), [PET]);
  const app = await App.start(dir);
  app.dialogs.push(inDir('All.odixsln'));
  await app.begin('New Solution…');
  await app.until(() => app.js(`!!document.querySelector('.explorer')`), 'the Solution');
  await importTexts(app, inDir('words.txt'), 10);
  await app.open('bee');
  await app.previewSays('line 79');

  // Off until the author asks; the choice is explained first.
  await app.button('Phone…');
  await app.until(() => app.js(`!!document.querySelector('dialog')`), 'the dialog');
  assert.match(await app.js(`document.querySelector('dialog').innerText`), /isn’t encrypted/);
  await app.picture('phone-start');
  await overCable(app);
  await app.button('Start');
  await app.until(() => app.js(`!!document.querySelector('dialog .qr path')`), 'the QR code');
  const [command, url] = await app.js(`[...document.querySelectorAll('dialog code')].map(c=>c.textContent)`);
  const port = new URL(url).port;
  assert.deepEqual([command, new URL(url).hostname], [`adb reverse tcp:${port} tcp:${port}`, '127.0.0.1']);
  assert.match(await app.js(`document.querySelector('dialog [role=status]').textContent`), /No phone has connected yet/);

  const phone = await PhoneBrowser.open(dir, url);
  await phone.shows('line 79');
  await app.until(() => app.js(`document.querySelector('dialog [role=status]').textContent==='1 phone is connected.'`), 'the phone in the dialog');
  await app.picture('phone');
  await phone.picture('phone-page');
  assert.deepEqual(await phone.inPage(`[innerWidth,getComputedStyle(document.querySelector('td')).padding,getComputedStyle(document.body).filter]`), [412, '5px', 'none']);

  // Dark mode, on the page and behind it.
  await app.click(`document.querySelector('dialog input[type=checkbox]')`);
  await phone.until(async () => (await phone.inPage(`document.body&&getComputedStyle(document.body).filter`))?.includes('invert(0.9)'), 'dark mode');
  await phone.until(() => phone.js(`getComputedStyle(document.body).backgroundColor==='rgb(48, 48, 48)'`), 'the dark background');
  await phone.picture('phone-dark');
  await app.click(`document.querySelector('dialog input[type=checkbox]')`);
  await phone.until(async () => (await phone.inPage(`document.body&&getComputedStyle(document.body).filter`)) === 'none', 'the bright page');
  await app.button('Close');
  await app.until(() => app.js(`!document.querySelector('dialog')&&document.querySelector('.phone-state')?.textContent==='Phone: 1 connected'`), 'the mark in the bar at the bottom');
  ok('a phone: address, QR code and dark mode');

  // Typing reaches the phone, which keeps its place.
  await phone.inPage('scrollTo(0,700)');
  await wait(300);
  await app.write(' typed');
  await phone.shows('typed');
  await phone.until(async () => (await phone.inPage('scrollY')) === 700, 'the place on the page');
  await phone.inPage('scrollTo(0,0)');
  await wait(300);

  // A link is followed on the phone alone; going back works, and the next change brings it back.
  await phone.tap('.nap');
  await phone.shows('a nap');
  assert.equal(await app.headword(), 'bee');
  await phone.js('history.back()');
  await phone.shows('typed');
  await phone.js('history.forward()');
  await phone.shows('a nap');
  // To a place in an entry, and back to where the pages were left.
  await phone.tap('.far');
  await phone.shows('line 79');
  await phone.until(() => phone.inPage(`Math.abs(document.getElementById('l40').getBoundingClientRect().top)<2`), 'the place the link leads to');
  await phone.until(() => phone.js('places.get(shown.entry)>100'), 'the place noted');
  await phone.js('history.back()');
  await phone.shows('a nap');
  await app.write(' again');
  await phone.shows('typed again');
  await phone.until(() => phone.inPage('scrollY>100'), 'the place where the entry was left');
  await phone.inPage('scrollTo(0,0)');
  await wait(300);
  await phone.tap('.none');
  await phone.until(async () => (await phone.says()) === 'This word has no entry.', 'the word about a dead link');
  await phone.shows('typed again');
  ok('a phone: typing and links');

  // Without a tap a page leads nowhere, and with one not through the whole dictionary.
  await phone.until(() => phone.js('!navigator.userActivation.isActive'), 'the end of the last tap', 15000);
  await app.open('walk 5');
  await phone.shows('step 5');
  await wait(1000);
  assert.match(await phone.inPage('document.body.innerText'), /step 5/);
  await app.open('bee');
  await phone.shows('typed again');
  await phone.tap('.walk');
  await phone.shows('step');
  // On a busy computer the tap may have worn off before the third.
  await phone.until(() => phone.js('!navigator.userActivation.isActive'), 'the end of the tap', 15000);
  await wait(300);
  assert.match(await phone.inPage('document.body.innerText'), /step [0-2]/);
  ok('a phone: no link without a tap, and three at most with one');

  // The hostile page has the same walls as in Studio, but for WebRTC, which no page can forbid.
  await phone.js(`addEventListener('message',e=>{if(e.data&&e.data.probe)window.probe=e.data.probe});0`);
  await importTexts(app, inDir('pets.txt'), 1);
  await phone.until(async () => (await phone.says()) === 'Open an entry in ODIX Studio.', 'a project without an open entry');
  hostile(dir, inDir('pets project', 'resources'), server, udp);
  left.length = 0;
  await app.open('pet');
  const probe = await phone.until(() => phone.js('window.probe'), 'the hostile page', 40000);
  await wait(600);
  const through = Object.entries(probe.attacks).filter(([, r]) => r.startsWith('THROUGH'));
  assert(Object.keys(probe.attacks).length >= 31);
  assert.deepEqual([through, left.filter(l => l !== 'webrtc')], [[], []]);
  assert.deepEqual([probe.origin, probe.works], ['null', {css: true, image: true, event: 1, sound: true, font: true}]);
  assert.equal(await phone.js('location.href'), url);
  ok(`a phone: ${Object.keys(probe.attacks).length} attacks held off, except that WebRTC packets ${left.length ? 'left' : 'could leave'}`);

  // An empty project comes into view, and then the first one again.
  await app.begin('New project…');
  await app.until(() => app.js(`!!document.querySelector('dialog')`), 'the dialog');
  await app.type('Empty');
  await app.button('Create');
  await phone.until(async () => (await phone.says()) === 'Open an entry in ODIX Studio.', 'the empty project');
  await app.click(`document.querySelector('.node')`);
  await phone.shows('typed again');
  assert.equal(await phone.says(), '');

  await app.click(`document.querySelector('.phone')`);
  await app.button('Stop the preview on the phone');
  await phone.until(async () => (await phone.says()) === 'The preview was stopped in ODIX Studio.', 'the end on the phone');
  await app.until(() => app.js(`!document.querySelector('.phone-state')`), 'the mark gone');
  await assert.rejects(fetch(url));
  // The attack on the window's address is refused by Studio's own policy, which is reported here.
  assert.deepEqual(app.errors.filter(e => !/frame-src http:\/\/odixpage\.localhost/.test(e)), []);
  await phone.end();
  await app.close();
  server.close();
  ok('a phone: another project, and the end');
}

/** What of the interface can be read: texts, names, tooltips and placeholders, but not the author's own. */
const READ = `(()=>{const out=[];const own='.monaco,.list,code,iframe,input,textarea,.recents,.files,svg,.explorer .name,.library-page h1';
  const see=e=>e.getClientRects().length>0;
  const walk=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);
  for(let n;(n=walk.nextNode());)if(n.data.trim()&&!n.parentElement.closest(own+',style,script')&&see(n.parentElement))out.push(n.data.trim());
  for(const e of document.querySelectorAll('[aria-label],[title],[placeholder]'))if(!e.closest('.monaco')&&see(e))for(const a of ['aria-label','title','placeholder'])if(e.getAttribute(a))out.push(e.getAttribute(a));
  return out})()`;
/** Names and technical words that are the same in every language. */
const SAME = /ODIX|Studio|HTML|MDict|MDX|MDD|ZIP|DictTango|JSON|Markdown|English|Language|Ctrl|Shift|Alt|\(Delete\)|toc:\/\/|\.toc\.json|\.ncx|LINK=word#part|\bword\b|\bpart\b|Wi-Fi|USB|Android|adb|Windows|zh-Han[st]|cafe|café|draft|release|edition|project_id|\.odixs?[a-z]*|\.res\.zip|resources|[A-Z]:\\\S.*/g;

/** The interface in the other languages, and changing it. */
async function languages(dir) {
  const inDir = (...p) => path.join(dir, ...p);
  texts(inDir('words.txt'), ['ant\r\n<p>ant <a href="entry://nothing">dead</a></p>', 'bee\r\n<p>bee</p>', 'emmet\r\n@@@LINK=ant', 'lost\r\n@@@LINK=nowhere']);
  fs.writeFileSync(inDir('words.toc.json'), JSON.stringify({title: '动物', children: [{entry: 'bee', slug: 'bee'}, {entry: 'nothing'}]}));
  const app = await App.start(dir, {language: 'zh-Hans'});
  const none = async where => {
    const rest = (await app.js(READ)).filter(t => /[A-Za-z]{3,}/.test(t.replace(SAME, '').replace(/ant|bee|emmet|lost|nowhere|nothing|words/g, '')));
    assert.deepEqual(rest, [], `English in ${await app.language()}, ${where}`);
  };
  await none('the first page');
  await app.picture('zh-Hans-welcome');
  app.dialogs.push([inDir('words.txt')]);
  await app.button('导入…');
  await app.until(() => app.js(`!!document.querySelector('dialog')`), 'the dialog');
  await none('the import');
  await app.picture('zh-Hans-import');
  await app.replace(`document.querySelector('dialog .field input')`, inDir('words project'));
  await app.button('导入');
  await app.until(async () => (await app.notice()).includes('已导入 2 个词条和 2 个重定向。'), 'the word about the import');
  assert.match(await app.notice(), /词典含有 1 棵目录树，共 2 个节点。1 个节点指向的词不存在/);
  await app.until(async () => (await app.rows()).length === 2, 'the list');
  await app.click(app.row('ant'));
  await app.previewSays('dead');
  await app.write('<b>typed</b>');
  await app.key('s', 83, {ctrl: true});
  // A step's name comes from the backend, in English.
  await app.until(() => app.js(`!!${seen('[aria-label="撤销"]')}.find(b=>b.title==='撤销：编辑“ant”')`), 'the name of the step');
  assert((await app.editorMenu()).items.some(i => /[\u4e00-\u9fff]/.test(i) && i !== '整理 HTML'), 'Monaco speaks Chinese too');
  await app.key('Escape', 27);
  // So do errors.
  await app.replace(app.field('筛选词头'), 'x(');
  await app.choose(app.field('词头的匹配方式'), 'regex');
  await app.until(async () => (await app.js(`document.querySelector('.filter .bad')?.textContent`)) === '分组没有结束，缺少 )', 'the problem of the filter');
  await app.replace(app.field('筛选词头'), '');
  ok('Simplified Chinese: import, undo, editor and errors');

  /** Looks at every tab, with a check on the last, and at some dialogs. */
  const walk = async (tabs, check, dialogs) => {
    for (const t of tabs) {
      await app.tab(t);
      await wait(150);
      await none(t);
      if (t === tabs.at(-1)) {
        await app.button(check);
        await app.until(() => app.js(`document.querySelectorAll('.group').length===3`), 'what the check found');
        await none('the result of the check');
      }
      await app.picture(`${await app.language()}-${tabs.indexOf(t)}`);
    }
    for (const [name, picture] of dialogs) {
      await app.button(name);
      await app.until(() => app.js(`!!document.querySelector('dialog')`), name);
      await wait(150);
      await none(name);
      await app.picture(`${await app.language()}-${picture}`);
      await app.key('Escape', 27);
      await app.until(() => app.js(`!document.querySelector('dialog')`), 'the closed dialog');
    }
  };
  await walk(['词条', '重定向', '目录', '替换', '模板', '媒体文件', '设置', '检查'], '检查项目', [['快照…', 'snapshots'], ['发布…', 'publish'], ['手机预览…', 'phone']]);
  ok('Simplified Chinese: every tab');

  // Another language: what was typed is saved, and everything is still open.
  await app.tab('词条');
  await app.write('<i>unsaved</i>');
  await app.until(() => app.unsaved(), 'the unsaved text');
  await app.from('文件', '语言（Language）…');
  await app.until(() => app.js(`!!document.querySelector('dialog')`), 'the dialog');
  await none('the language');
  await app.click(`[...document.querySelectorAll('dialog label')].find(l=>l.textContent==='繁體中文').querySelector('input')`);
  await app.button('使用');
  await app.speaks('zh-Hant');
  await app.until(async () => (await app.rows()).length === 2, 'the project after the change');
  await app.click(app.row('ant'));
  await app.until(async () => (await app.text()).includes('<b>typed</b><i>unsaved</i>'), 'the text that was typed');
  await walk(['詞條', '重新導向', '目錄', '取代', '範本', '媒體檔案', '設定', '檢查'], '檢查專案', [['快照…', 'snapshots'], ['發佈…', 'publish'], ['手機預覽…', 'phone']]);
  assert.equal(await app.js(`${seen('aside footer')}.at(-1).textContent`), '2 個詞條，2 個重新導向');
  app.dialogs.push(inDir('All.odixsln'));
  await app.from('檔案', '新增方案…');
  await app.until(() => app.js(`!!document.querySelector('.explorer')`), 'the Solution');
  await app.button('「全部建置」的設定');
  await app.until(() => app.js(`!!document.querySelector('dialog')`), 'the dialog');
  await none('the Solution');
  await app.picture('zh-Hant-solution');
  await app.button('取消');
  ok('Traditional Chinese, chosen in the File menu');

  assert.deepEqual(app.errors, []);
  await app.close();
  // On the first page it is a list. The choice stays.
  const again = await App.start(dir, {language: 'zh-Hant'});
  await again.choose(`document.querySelector('.welcome select')`, 'en');
  await again.speaks('en');
  assert.equal(await again.js(`document.querySelector('.begin h2').textContent`), 'Begin');
  await again.close();
  ok('English again, chosen on the first page');
}

/** The pictures of the manual, with a made-up dictionary. */
async function manual(dir) {
  const language = process.env.LANGUAGE ?? 'en';
  const root = path.resolve(process.env.FOLDER ?? '');
  assert(process.env.FOLDER && !fs.existsSync(root), 'FOLDER must name a folder that does not exist yet');
  const {TEXTS} = await import('../../ui/src/messages.ts');
  const own = (en, hans) => (language === 'en' ? en : hans);
  /** A text of the interface, as `t` in `i18n.ts` makes it. */
  const T = (text, values = {}) => {
    assert(text in TEXTS, `no such text: ${text}`);
    return (language === 'en' ? text : TEXTS[text][0]).replace(/\{(\w+)(?:\|([^|}]*)\|([^}]*))?\}/g, (all, name, one, many) => (one === undefined ? values[name] ?? all : values[name] === 1 ? one : many));
  };
  const inRoot = (...p) => path.join(root, ...p);
  const put = (name, text) => {
    fs.mkdirSync(path.dirname(inRoot(name)), {recursive: true});
    fs.writeFileSync(inRoot(name), text);
  };
  const entry = ([word, zh, text, example, see, more = '', last = '\n<p class="source">Little Animals</p>']) =>
    `${word}\n<link rel="stylesheet" href="animals.css">\n<h2>${word} <span class="zh">${zh}</span></h2>\n<p>${text}</p>\n<p class="example">${example}</p>${more}\n<p>See also <a href="entry://${see}">${see}</a></p>${last}`;
  const animals = [
    ['ant', '蚂蚁', 'A small insect that lives in large groups.', 'The ant carried a crumb home.', 'insect'],
    ['bee', '蜜蜂', 'A flying insect that makes honey.', 'A bee landed on the flower.', 'insect'],
    ['bird', '鸟', 'An animal with feathers and wings.', 'The bird sang at dawn.', 'nest'],
    ['cat', '猫', 'A small animal with soft fur, often kept as a pet.', 'The cat slept in the sun.', 'pet', '\n<p id="young">A young cat is a kitten.</p>'],
    ['caterpillar', '毛虫', 'A small creature that turns into a butterfly.', 'The caterpillar ate the leaf.', 'insect'],
    ['cow', '奶牛', 'A large farm animal that gives milk.', 'The cow stood by the gate.', 'farm'],
    ['dog', '狗', 'An animal that people keep as a friend or a guard.', 'The dog ran after the ball.', 'pet'],
    ['duck', '鸭子', 'A bird that swims on ponds.', 'The duck dived for food.', 'bird'],
    ['farm', '农场', 'A place where animals and plants are raised.', 'They live on a farm.', 'cow'],
    ['horse', '马', 'A large animal that people ride.', 'She rides a horse.', 'farm', '', ''],
    ['insect', '昆虫', 'A small animal with six legs.', 'An insect sat on the wall.', 'ant'],
    ['pet', '宠物', 'An animal that is kept at home.', 'Do you have a pet?', 'cat', '', ''],
  ];
  const redirects = ['ants\n@@@LINK=ant', 'bees\n@@@LINK=bee', 'cats\n@@@LINK=cat', 'kitten\n@@@LINK=cat#young', 'kitty\n@@@LINK=cat', 'dogs\n@@@LINK=dog', 'hound\n@@@LINK=dog#breeds', 'puppy\n@@@LINK=pup'];
  const source = entries => [...entries.map(entry), ...redirects].map(e => `${e}\n</>\n`).join('');
  const newer = animals.filter(([w]) => w !== 'farm').map(([w, zh, text, ...rest]) => [w, zh, w === 'cow' ? 'A large farm animal that is kept for its milk.' : w === 'dog' ? 'A loyal animal that people keep as a friend or a guard.' : text, ...rest]);
  const css = 'body{font:16px/1.6 "Segoe UI","Microsoft YaHei",sans-serif;margin:16px;color:#223}h2{margin:0 0 8px;color:#1b5e8c}.zh{font-size:.8em;color:#777;font-weight:400}.example{border-left:3px solid #8fc1e3;padding-left:10px;color:#456}.source{font-size:12px;color:#999}a{color:#1b5e8c}';
  put('animals.txt', source(animals));
  put('animals.css', css);
  put('animals.toc.json', JSON.stringify({title: own('Topics', '专题'), children: [
    {title: own('At home', '在家里'), slug: 'home', expanded: true, children: [{entry: 'pet'}, {entry: 'cat', children: [{title: own('Young cats', '小猫'), entry: 'cat', anchor: 'young'}]}, {entry: 'dog'}]},
    {title: own('On the farm', '在农场'), slug: 'farm', entry: 'farm', children: [{entry: 'cow'}, {entry: 'horse'}, {entry: 'duck'}]},
    {title: own('Small creatures', '小动物'), children: [{entry: 'ant'}, {entry: 'bee'}, {entry: 'caterpillar'}]}]}));
  put('new version/animals.txt', source([...newer, ['frog', '青蛙', 'A small green animal that jumps and swims.', 'The frog jumped into the pond.', 'duck']]));
  put('new version/animals.css', css);
  put('styles/animals.css', css);
  put('map.json', '{"cat": 1}');

  const app = await App.start(dir, {language});
  app.headwordField = T('Headword');
  const dialog = () => app.until(() => app.js(`!!document.querySelector('dialog')`), 'the dialog');
  const closed = () => app.until(() => app.js(`!document.querySelector('dialog')`), 'the closed dialog');
  const press = (text, values) => app.button(T(text, values));
  const tab = name => app.tab(T(name));
  const notices = () => app.js(`${seen('.notice > button:last-child')}.forEach(b=>b.getAttribute('aria-label')===${JSON.stringify(T('Close'))}&&b.click())`);
  /** With the pointer where it marks nothing, once nothing moves any more. */
  const shot = async name => {
    await app.cdp('Input.dispatchMouseEvent', {type: 'mouseMoved', x: 700, y: 850});
    await wait(700);
    await app.picture(name);
  };
  const pick = async (word, modifiers, list) => {
    const [x, y] = await app.spot(app.row(word, list));
    for (const type of ['mousePressed', 'mouseReleased']) await app.cdp('Input.dispatchMouseEvent', {type, x, y, button: 'left', clickCount: 1, modifiers});
  };
  const jobs = () => app.until(() => app.js(`!document.querySelector('.job')`), 'the end of the job', 30000);
  const node = name => `[...document.querySelectorAll('.node')].find(n=>n.ariaLabel===${JSON.stringify(name)})`;
  try {
    await shot('welcome');
    app.dialogs.push([inRoot('animals.txt')]);
    await press('Import…');
    await dialog();
    await shot('import');
    // So that there is something to move into the templates later.
    await app.tick(T('Detect shared content'));
    await press('Import');
    await app.until(async () => (await app.rows()).length === 12, 'the entries');
    await notices();
    await app.open('cat');
    await app.previewSays('kitten');
    await shot('entry');

    for (const w of ['dog', 'duck', 'farm', 'horse', 'cat']) await pick(w, 2);
    await shot('selected');
    await app.open('cat');
    await press('Rename…');
    await dialog();
    await app.replace(`document.querySelector('dialog input')`, 'house cat');
    await wait(1000);
    await shot('rename');
    await app.key('Escape', 27);
    await closed();

    await tab('Redirects');
    await app.until(async () => (await app.rows('.panel:not([hidden])')).length === 8, 'the redirects');
    await app.click(app.row('kitten', '.panel'));
    await shot('redirects');

    await tab('Contents');
    await app.until(() => app.js(`${seen('.contents .row')}.length>0`), 'the trees');
    await press('Open all');
    const young = `${seen('.contents .row')}.find(r=>r.textContent.includes('#young'))`;
    await app.until(() => app.js(`!!${young}`), 'the nodes');
    await app.click(young);
    await shot('contents');

    await tab('Replace');
    const inputs = seen('.panel form input');
    await app.replace(`${inputs}[0]`, 'small');
    await app.replace(`${inputs}[1]`, 'little');
    await press('Find');
    await app.until(() => app.js(`${seen('.found .row')}.length===4`), 'what was found');
    await app.click(app.row('cat', '.found'));
    await shot('replace');

    await tab('Templates');
    await press('Find shared parts…');
    await app.until(() => app.js(`${seen('.parts li')}.length>0`), 'the shared parts');
    await app.click(app.row('cat'));
    await shot('shared');
    await app.click(`${seen('.panel .primary')}[0]`);
    await jobs();
    await app.until(async () => (await app.notice()).length > 0, 'the word about the move');
    await notices();
    await tab('Templates');
    await app.until(() => app.js(`!!${app.field(T('Template'))}`), 'the templates');
    await app.choose(app.field(T('Template')), 'page_head');
    await shot('templates');
    await tab('Media');
    await app.until(async () => (await app.panel()).includes('animals.css'), 'the media');
    await shot('media');
    await tab('Settings');
    await shot('settings');
    const user = `document.querySelector('[aria-label=${JSON.stringify(T('Your own files'))}]')`;
    await app.js(`${user}.scrollIntoView({block:'end'})`);
    app.dialogs.push([inRoot('map.json')]);
    await press('Add files…');
    await app.until(() => app.js(`${user}.innerText.includes('map.json')`), 'the file');
    await app.js(`${user}.scrollIntoView({block:'end'})`);
    await shot('own-data');
    await tab('Check');
    await app.click(`${seen('.panel input[type=checkbox]')}[0]`);
    await press('Check the project');
    await app.until(() => app.js(`document.querySelectorAll('.group').length===3`), 'what the check found');
    await shot('check');

    await tab('Entry');
    await app.open('dog');
    await app.write('\n<p>Dogs can learn many tricks.</p>');
    await app.key('s', 83, {ctrl: true});
    await app.until(async () => !(await app.unsaved()), 'saving');
    app.dialogs.push([inRoot('new version', 'animals.txt')]);
    await press('Import into project…');
    await dialog();
    await shot('source');
    await press('Compare');
    await app.until(() => app.js(`${seen('.compared nav button')}.length>4`), 'the comparison');
    await shot('compare');
    await app.click(`${seen('.compared nav button')}[1]`);
    await app.until(() => app.js(`document.querySelectorAll('.monaco-diff-editor .char-delete, .monaco-diff-editor .char-insert').length>0`), 'the marked differences');
    await shot('conflict');
    await press('Give up');
    await app.until(() => app.js(`!document.querySelector('.compared')`), 'the end of the comparison');
    await tab('Entry');
    await app.previewSays('tricks');
    await press('Snapshots…');
    await dialog();
    await shot('snapshots');
    await press('Close');
    await closed();
    await press('Publish…');
    await dialog();
    await app.replace(`document.querySelector('dialog input')`, inRoot(own('Finished', '成品')));
    await shot('publish');
    await press('Publish');
    await app.until(async () => (await app.notice()).includes(T('Not published yet.')), 'the question', 30000);
    await jobs();
    await shot('publish-problems');
    await press('Don’t publish');

    const [group, plants, library] = [own('Languages', '语言'), own('Plants', '植物'), own('Shared styles', '共享样式')];
    app.dialogs.push(inRoot(own('My dictionaries.odixsln', '我的词典.odixsln')));
    await app.from(T('File'), T('New Solution…'));
    await app.until(() => app.js(`!!document.querySelector('.explorer')`), 'the Solution');
    await press('New group…');
    await dialog();
    await app.type(group);
    await press('Add');
    await closed();
    await app.until(() => app.js(`!!${node(group)}`), 'the group');
    const into = async name => {
      const [x, y] = await app.spot(node(name));
      for (const type of ['mousePressed', 'mouseReleased']) await app.cdp('Input.dispatchMouseEvent', {type, x, y, button: 'right', clickCount: 1});
      await app.until(() => app.js(`!!document.querySelector('.menu')`), 'the menu');
      await press('Move to group…');
      await dialog();
      await app.choose(`document.querySelector('dialog select')`, await app.js(`[...document.querySelectorAll('dialog option')].find(o=>o.textContent.trim()===${JSON.stringify(group)}).value`));
      await press('Move');
      await closed();
    };
    await into('animals');
    await app.from(T('File'), T('New project…'));
    await dialog();
    await app.type(plants);
    await press('Create');
    await app.until(() => app.js(`!!${node(plants)}`), 'the second project');
    await into(plants);
    await app.from(T('Add to the Solution'), T('New library…'));
    await dialog();
    await app.type(library);
    await press('Create');
    await app.until(() => app.js(`${seen('.library-page button')}.some(b=>b.textContent===${JSON.stringify(T('Add files…'))})`), 'the library');
    app.dialogs.push([inRoot('styles', 'animals.css')]);
    await press('Add files…');
    await app.until(() => app.js(`document.querySelector('.library-page').innerText.includes('animals.css')`), 'its file');
    await app.click(node(plants));
    await tab('Media');
    app.dialogs.push(inRoot(library, `${library}.odixlib`));
    await press('Add library…');
    await app.until(async () => (await app.panel()).includes('animals.css'), 'the library in the project');
    await app.click(node(library));
    await app.until(() => app.js(`${seen('.library-page button')}.some(b=>b.textContent===${JSON.stringify(plants)})`), 'who uses it');
    await shot('library');
    await app.click(node('animals'));
    await notices();
    await app.open('cat');
    await app.previewSays('kitten');
    await shot('solution');
    await press('Build All');
    await app.until(() => app.js(`!!document.querySelector('.build-all > .notice')`), 'both builds', 30000);
    await shot('build-all');
    await app.click(`document.querySelector('.build-all > .notice button')`);

    // Through a cable, so that no network is in the picture. The address is dead afterwards.
    await press('Phone…');
    await dialog();
    await overCable(app);
    await press('Start');
    await app.until(() => app.js(`!!document.querySelector('dialog .qr path')`), 'the QR code');
    await shot('phone');
    await press('Stop the preview on the phone');
    assert.deepEqual(app.errors, []);
    await app.close();
    ok(`the pictures of the manual in ${language}`);
  } finally {
    for (const a of [...running].filter(a => a.dir === dir)) {
      a.process.kill();
      await a.ended;
    }
    fs.rmSync(root, {recursive: true, force: true, maxRetries: 20, retryDelay: 250});
  }
}

const parts = process.env.PART === 'manual' ? [manual] : [large, phone, words, tabs, contents, solution, languages, recovery, compare, shared, bulk, styles, json, publish, library].filter(f => !process.env.PART || f.name === process.env.PART);
const giveUp = why => {
  console.error(why);
  for (const a of running) a.process.kill();
  process.exit(1);
};
const limit = setTimeout(giveUp, 100000, 'the test took too long');
process.on('uncaughtException', giveUp);
// Side by side, each with its own window, folder and profile. With more at once, a computer can get so
// slow that waiting for something fails. The longest come first, but `large` is alone before
// them: it has to cancel a build before that is over.
const results = [];
const one = async f => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'odix-studio-window-'));
  const from = Date.now();
  try {
    await f(dir);
    console.log(`     ${f.name}: ${((Date.now() - from) / 1000).toFixed(0)} s`);
    return true;
  } catch (e) {
    console.error(`FAILED ${f.name}:`, e);
    return false;
  } finally {
    for (const a of [...running].filter(a => a.dir === dir)) {
      if (a.errors.length) console.error('errors in the window:', a.errors);
      a.process.kill();
      await a.ended;
    }
    // The browser's processes end a little after the window.
    for (let left = 40; fs.existsSync(dir) && left; left--) {
      await wait(250);
      try {
        fs.rmSync(dir, {recursive: true, force: true});
      } catch (e) {
        if (left === 1) console.error(`left behind: ${dir} (${e.code})`);
      }
    }
  }
};
if (parts[0] === large) results.push(await one(parts.shift()));
await Promise.all(Array.from({length: 6}, async () => {
  for (let f; (f = parts.shift());) results.push(await one(f));
}));
clearTimeout(limit);
process.exit(results.every(Boolean) ? 0 : 1);
