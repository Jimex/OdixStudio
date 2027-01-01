//! The preview on a phone: a small web server that shows a phone's browser what Studio's preview
//! shows. It runs only while the author wants it to.
//!
//! Two parties are kept out. Others in the network don't know the keys in the addresses. And the
//! dictionary's page, which is other people's code, sits in a sandboxed frame and knows only the key
//! of its own files: a browser lets a page send data out through WebRTC, so it must not be able to
//! ask for more of the dictionary than it is shown.

use std::io::{self, Read, Write};
use std::net::{IpAddr, Ipv4Addr, SocketAddr, TcpListener, TcpStream, UdpSocket};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex, Weak};
use std::thread::JoinHandle;
use std::time::Duration;

use odix_core::{Extension, HostPage};
use odix_project::{Error, Result, Uuid};
use qrcodegen::{QrCode as Code, QrCodeEcc};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::preview::{host_page, Preview, PREVIEW_CSP};
use crate::project::OpenProject;
use crate::{locked, Draft, Studio, TemplateText};

/// How many connections are served at once. A browser opens six at most.
const CONNECTIONS: usize = 48;
/// The longest head of a request. A link in it can be long.
const HEAD: usize = 16 << 10;
/// How long a connection may say nothing, and how often a phone that waits hears that Studio is there.
const PATIENCE: Duration = Duration::from_secs(15);
/// The pages that are kept. The one before the newest may still be loading.
const PAGES: usize = 4;

/// The rules of DictTango's own page (`html_begin.html` in the app) that change how a dictionary
/// looks. The dictionary's own styles come later and win.
pub(crate) const BASIC_STYLE: &str = "<style>body{font-family:sans-serif}table{border-collapse:collapse}table,th,td{padding:5px}mark{background:#45e9fb;color:black}img{max-width:95%}</style>";

/// DictTango's dark mode as it is set at first (`getDarkModeCss` in the app). The page turns
/// transparent, and what is behind it has the app's dark colour.
const DARK_STYLE: &str = "<style>html,body{background-color:rgba(0,0,0,0)!important}body{filter:invert(90%) hue-rotate(180deg)}img{filter:invert(90%) hue-rotate(180deg)!important;opacity:.75}</style>";

/// The page around the dictionary's. It alone hears of new pages and asks for the entries behind
/// links. The next page loads behind the one that is shown, so that typing doesn't make it flicker,
/// and pages in between are skipped.
///
/// What the dictionary's page says is not trusted. A link counts only while the browser still knows
/// of a real tap, which is a few seconds, and for three pages at most: otherwise scripts could walk
/// through the whole dictionary after one tap.
const SHELL: &str = r#"<!doctype html>
<html>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>ODIX Studio preview</title>
<style nonce="{nonce}">
html,body{margin:0;height:100%;overflow:hidden;background:#fff;font:16px sans-serif}
html.dark,.dark body{background:#303030}
iframe{position:fixed;inset:0;width:100%;height:100%;border:0}
.next{visibility:hidden}
p{position:fixed;z-index:1;inset:auto 0 0;margin:0;padding:10px;background:#333;color:#fff}
p:empty{display:none}
</style>
<p role="status"></p>
<script nonce="{nonce}">
const texts={texts},bar=document.querySelector('p'),places=new Map();
document.documentElement.lang=texts.language;bar.textContent=texts.waiting;
let shown,next,wanted,editor,turn=0,links=0,asking=false,late;
const say=t=>{clearTimeout(late);bar.textContent=t};
const mention=t=>{say(t);late=setTimeout(say,3000,'')};
const tapped=()=>!!(navigator.userActivation&&navigator.userActivation.isActive);
setInterval(()=>{if(!tapped())links=0},200);
function show(page){
  wanted=page;
  if(next||shown&&shown.path===page.path)return;
  const f=document.createElement('iframe');
  next=page;page.frame=f;f.className='next';f.setAttribute('sandbox','allow-scripts');f.src=page.path;
  f.onload=()=>{
    const y=places.get(page.entry);
    if(page.anchor)f.contentWindow.postMessage({odix:'anchor',id:page.anchor},'*');
    else if(y)f.contentWindow.postMessage({odix:'scroll',y},'*');
    f.className='';document.documentElement.className=page.dark?'dark':'';
    if(shown)shown.frame.remove();
    shown=page;next=undefined;asking=false;show(wanted);
  };
  document.body.append(f);
}
/* `of`: what the link names, an entry or a contents node. */
async function follow(link,again,of='entry'){
  asking=true;
  const mine=++turn,hex=[...new TextEncoder().encode(link)].map(b=>b.toString(16).padStart(2,'0')).join('');
  const page=await fetch(of+'/'+hex).then(r=>r.ok?r.json():null,()=>null);
  if(mine!==turn)return;
  if(!page){asking=false;return mention(texts.no_entry)}
  if(!again)history.pushState({link,of},'');
  // Going back leads to where the page was left.
  else if(places.has(page.entry))page.anchor=null;
  show(page);
}
addEventListener('message',e=>{
  const m=e.data;
  if(!shown||e.source!==shown.frame.contentWindow||!m)return;
  if(m.odix==='scroll'&&typeof m.y==='number')places.set(shown.entry,m.y);
  if((m.odix==='entry'||m.odix==='contents')&&typeof m.link==='string'&&m.link.length<2000&&tapped()&&!asking&&links<3){links++;follow(m.link,false,m.odix)}
});
addEventListener('popstate',e=>{
  if(e.state&&e.state.link)follow(e.state.link,true,e.state.of);
  else if(editor&&editor.path){turn++;show(editor)}
});
const events=new EventSource('events');
events.onmessage=e=>{
  const page=JSON.parse(e.data),same=editor&&editor.n===page.n;
  if(!page.path){editor=page;return say(texts.nothing_open)}
  say('');
  // After a lost connection it is told again what it knows, and may show another entry by now.
  if(same)return;
  editor=page;turn++;show(page);
};
const over=()=>{events.close();say(texts.stopped)};
events.addEventListener('stop',over);
// Refused, not out of reach: a later preview has other keys.
events.onerror=()=>events.readyState===2?over():say(texts.lost);
</script>
"#;

/// An address of this computer, and the connection it belongs to as Windows names it.
#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct PhoneAddress {
    #[ts(type = "string")]
    pub ip: IpAddr,
    pub name: String,
}

/// What the page on the phone says itself, in the language of Studio's interface.
#[derive(Serialize, Deserialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct PhoneTexts {
    /// Its tag, such as `zh-Hans`.
    pub language: String,
    pub waiting: String,
    pub no_entry: String,
    pub nothing_open: String,
    pub stopped: String,
    pub lost: String,
}

impl PhoneTexts {
    /// To stand in a script, which only its own end tag could end.
    fn script(&self) -> String {
        serde_json::to_string(self).expect("texts are always JSON").replace('<', "\\u003c")
    }
}

/// The preview on a phone while it is on.
#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct PhoneView {
    /// This computer's address, or `null` for a phone on a cable.
    #[ts(type = "string | null")]
    pub ip: Option<IpAddr>,
    pub port: u16,
    pub url: String,
    pub qr: QrCode,
    pub dark: bool,
    /// How many are connected.
    pub phones: usize,
}

#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct QrCode {
    /// Its width in squares, without the margin.
    pub size: i32,
    /// The dark squares as the path of an SVG image.
    pub path: String,
}

impl Studio {
    /// Turns the preview on a phone on, for the network in which this computer has the address `ip`,
    /// or without one for a phone on a cable. If it was on, it starts anew with other keys.
    pub fn start_phone(&self, ip: Option<IpAddr>, dark: bool, in_view: Option<Uuid>, texts: &PhoneTexts) -> Result<PhoneView> {
        self.stop_phone();
        let phone = Phone::start(ip, dark, texts)?;
        phone.follow(in_view.and_then(|id| self.opened(id)).as_ref());
        let view = phone.view();
        *locked(&self.phone) = Some(phone);
        Ok(view)
    }

    pub fn stop_phone(&self) {
        let phone = locked(&self.phone).take();
        // Not with the lock: it waits for the server's thread.
        drop(phone);
    }

    pub fn phone(&self) -> Option<PhoneView> {
        locked(&self.phone).as_ref().map(Phone::view)
    }

    /// Another project came into view, or none.
    pub fn follow_phone(&self, in_view: Option<Uuid>) {
        let project = in_view.and_then(|id| self.opened(id));
        if let Some(p) = &*locked(&self.phone) {
            p.follow(project.as_ref());
        }
    }

    pub fn set_phone_dark(&self, dark: bool) {
        if let Some(p) = &*locked(&self.phone) {
            p.set_dark(dark);
        }
    }

    /// [`OpenProject::preview`], which a phone hears of too.
    pub fn preview(&self, project: Uuid, d: &Draft, template: Option<&TemplateText>) -> Result<String> {
        let path = self.project(project)?.preview(d, template)?;
        if let Some(p) = &*locked(&self.phone) {
            p.changed(project);
        }
        Ok(path)
    }
}

/// The running server. Dropping it stops it.
pub(crate) struct Phone {
    shared: Arc<Shared>,
    address: SocketAddr,
    ip: Option<IpAddr>,
    listening: Option<JoinHandle<()>>,
}

struct Shared {
    /// In the address the phone opens, and in that of the dictionary's page.
    shell_key: String,
    page_key: String,
    /// The outer page, but for what is new each time.
    shell: String,
    now: Mutex<Now>,
    changed: Condvar,
    stopped: AtomicBool,
    connections: AtomicUsize,
    phones: AtomicUsize,
}

#[derive(Default)]
struct Now {
    /// The number of the newest page of the entry in the editor.
    n: u64,
    /// The project in view. It is not kept open for the phone's sake.
    project: Weak<OpenProject>,
    dark: bool,
    /// Made when a phone asks for them. Pages behind links are counted apart, with an `l`.
    pages: Vec<(String, String)>,
    linked: u64,
}

impl Now {
    fn keep(&mut self, name: String, html: String) {
        self.pages.push((name, html));
        let extra = self.pages.len().saturating_sub(PAGES);
        self.pages.drain(..extra);
    }
}

impl Phone {
    pub fn start(ip: Option<IpAddr>, dark: bool, texts: &PhoneTexts) -> Result<Phone> {
        let at = ip.unwrap_or(IpAddr::V4(Ipv4Addr::LOCALHOST));
        let failed = |e| Error::Io(format!("the address {at}").into(), e);
        let listener = TcpListener::bind((at, 0)).map_err(failed)?;
        let address = listener.local_addr().map_err(failed)?;
        let shared = Arc::new(Shared {
            shell_key: key()?,
            page_key: key()?,
            shell: SHELL.replace("{texts}", &texts.script()),
            now: Mutex::new(Now { dark, ..Now::default() }),
            changed: Condvar::new(),
            stopped: AtomicBool::new(false),
            connections: AtomicUsize::new(0),
            phones: AtomicUsize::new(0),
        });
        let s = shared.clone();
        let listening = std::thread::spawn(move || s.listen(&listener));
        Ok(Phone { shared, address, ip, listening: Some(listening) })
    }

    pub fn view(&self) -> PhoneView {
        // Through `adb reverse` it is the phone's own address.
        let url = format!("http://{}/{}/", self.address, self.shared.shell_key);
        let now = locked(&self.shared.now);
        PhoneView { ip: self.ip, port: self.address.port(), qr: qr(&url), url, dark: now.dark, phones: self.shared.phones.load(Ordering::SeqCst) }
    }

    /// Shows what the editor of this project shows, from now on.
    pub fn follow(&self, project: Option<&Arc<OpenProject>>) {
        let project = project.map_or_else(Weak::new, Arc::downgrade);
        self.change(|now| {
            let other = !now.project.ptr_eq(&project);
            now.project = project;
            if other {
                now.pages.clear();
            }
            other
        });
    }

    /// The preview of this project shows another page now.
    pub fn changed(&self, project: Uuid) {
        self.change(|now| now.project.upgrade().is_some_and(|p| p.id() == project));
    }

    pub fn set_dark(&self, dark: bool) {
        self.change(|now| std::mem::replace(&mut now.dark, dark) != dark);
    }

    /// `f` says whether there is something new to show.
    fn change(&self, f: impl FnOnce(&mut Now) -> bool) {
        let mut now = locked(&self.shared.now);
        if f(&mut now) {
            now.n += 1;
            self.shared.changed.notify_all();
        }
    }
}

impl Drop for Phone {
    fn drop(&mut self) {
        {
            // With the lock, so that nobody misses it between looking and waiting.
            let _now = locked(&self.shared.now);
            self.shared.stopped.store(true, Ordering::SeqCst);
            self.shared.changed.notify_all();
        }
        // Wakes the thread that waits for connections.
        let _ = TcpStream::connect_timeout(&self.address, Duration::from_secs(1));
        if let Some(t) = self.listening.take() {
            let _ = t.join();
        }
    }
}

/// The addresses a phone in the same network might reach this computer at, the likeliest first.
pub fn phone_addresses() -> Vec<PhoneAddress> {
    let mut all: Vec<PhoneAddress> = if_addrs::get_if_addrs()
        .unwrap_or_default()
        .into_iter()
        .filter(|i| i.is_oper_up() && matches!(i.ip(), IpAddr::V4(v) if !v.is_loopback() && !v.is_link_local()))
        .map(|i| PhoneAddress { ip: i.ip(), name: i.name })
        .collect();
    let likely = likely_address();
    all.sort_by_key(|a| (Some(a.ip) != likely, a.name.clone(), a.ip));
    all
}

/// This computer's address in the network that leads to others, which is where a phone is likely to
/// be too. Nothing is sent: the system only says which way it would go.
fn likely_address() -> Option<IpAddr> {
    let s = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).ok()?;
    s.connect((Ipv4Addr::new(192, 0, 2, 1), 9)).ok()?;
    s.local_addr().ok().map(|a| a.ip())
}

fn qr(url: &str) -> QrCode {
    let code = Code::encode_text(url, QrCodeEcc::Medium).expect("an address is short enough");
    let mut path = String::new();
    for y in 0..code.size() {
        let mut x = 0;
        while x < code.size() {
            let from = x;
            // `get_module` is false outside the code.
            while code.get_module(x, y) {
                x += 1;
            }
            if x > from {
                path.push_str(&format!("M{from} {y}h{}v1H{from}z", x - from));
            }
            x += 1;
        }
    }
    QrCode { size: code.size(), path }
}

/// 128 random bits.
fn key() -> Result<String> {
    let mut b = [0; 16];
    getrandom::fill(&mut b).map_err(|e| Error::Io("random numbers".into(), io::Error::other(e.to_string())))?;
    Ok(b.iter().map(|b| format!("{b:02x}")).collect())
}

/// Counts something for as long as it lives.
struct Counted<'a>(&'a AtomicUsize);

impl<'a> Counted<'a> {
    fn new(n: &'a AtomicUsize) -> (Counted<'a>, usize) {
        let before = n.fetch_add(1, Ordering::SeqCst);
        (Counted(n), before)
    }
}

impl Drop for Counted<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

/// What the server needs to know of a request.
struct Request {
    path: String,
    host: String,
    range: Option<String>,
    is_get: bool,
    close: bool,
}

struct Answer {
    status: &'static str,
    content_type: &'static str,
    policy: String,
    body: Vec<u8>,
    range: Option<String>,
}

impl Answer {
    /// The same for everything that isn't there or isn't allowed, so that nothing can be learned.
    fn nothing() -> Answer {
        Answer { status: "404 Not Found", content_type: "text/plain", policy: "default-src 'none'".into(), body: b"not found".to_vec(), range: None }
    }
}

impl Shared {
    fn stopped(&self) -> bool {
        self.stopped.load(Ordering::SeqCst)
    }

    fn listen(self: Arc<Shared>, listener: &TcpListener) {
        while !self.stopped() {
            let Ok((stream, _)) = listener.accept() else {
                std::thread::sleep(Duration::from_millis(50));
                continue;
            };
            let s = self.clone();
            // An error only means that the phone went away.
            std::thread::spawn(move || {
                let (_counted, before) = Counted::new(&s.connections);
                if before < CONNECTIONS && !s.stopped() {
                    let _ = s.talk(stream);
                }
            });
        }
    }

    /// Answers one request after another.
    fn talk(&self, mut stream: TcpStream) -> io::Result<()> {
        stream.set_read_timeout(Some(PATIENCE))?;
        stream.set_write_timeout(Some(PATIENCE))?;
        stream.set_nodelay(true)?;
        let mut left = Vec::new();
        while let Some(r) = read_request(&mut stream, &mut left)? {
            if self.stopped() {
                break;
            }
            let known = r.is_get && is_direct(&r.host);
            let path = if known { r.path.as_str() } else { "" };
            if self.after_key(path, &self.shell_key) == Some("events") {
                return self.tell(stream);
            }
            let answer = self.answer(path, &r);
            send(&mut stream, &answer, r.close)?;
            if r.close {
                break;
            }
        }
        Ok(())
    }

    /// What follows `/<key>/`.
    fn after_key<'a>(&self, path: &'a str, key: &str) -> Option<&'a str> {
        let (k, rest) = path.strip_prefix('/')?.split_once('/')?;
        // Takes as long for a wrong first letter as for a wrong last one.
        let same = k.len() == key.len() && k.bytes().zip(key.bytes()).fold(0, |d, (a, b)| d | (a ^ b)) == 0;
        same.then_some(rest)
    }

    fn answer(&self, path: &str, r: &Request) -> Answer {
        if self.after_key(path, &self.shell_key) == Some("") {
            let Ok(nonce) = key() else { return Answer::nothing() };
            let own = format!("http://{}", r.host);
            let policy = format!("default-src 'none'; script-src 'nonce-{nonce}'; style-src 'nonce-{nonce}'; connect-src {own}/{}/; frame-src {own}/{}/; frame-ancestors 'none'; form-action 'none'; base-uri 'none'", self.shell_key, self.page_key);
            return Answer { status: "200 OK", content_type: "text/html; charset=utf-8", policy, body: self.shell.replace("{nonce}", &nonce).into_bytes(), range: None };
        }
        let after = self.after_key(path, &self.shell_key);
        let link_in = |place: &str| after.and_then(|p| p.strip_prefix(place)).and_then(unhex);
        if let Some((link, of_contents)) = link_in("entry/").map(|l| (l, false)).or_else(|| link_in("contents/").map(|l| (l, true))) {
            let page = self.linked(&link, of_contents).unwrap_or(serde_json::Value::Null);
            return Answer { status: "200 OK", content_type: "application/json", policy: "default-src 'none'".into(), body: page.to_string().into_bytes(), range: None };
        }
        let Some((id, rest)) = self.after_key(path, &self.page_key).and_then(|p| p.split_once('/')) else { return Answer::nothing() };
        // Only the project in view, whatever else is open.
        let Some(project) = locked(&self.now).project.upgrade().filter(|p| p.id().to_string() == id) else { return Answer::nothing() };
        let base = self.base(&project);
        let found = match rest.strip_prefix("page/") {
            Some(name) => self.page(name, &project, &base),
            None => Some(project.serve_media(rest)).filter(|p| p.status == 200),
        };
        let Some(Preview { content_type, body, .. }) = found else { return Answer::nothing() };
        let policy = PREVIEW_CSP.replace("{base}", &format!("http://{}{base}", r.host));
        let mut a = Answer { status: "200 OK", content_type, policy, body, range: None };
        if let Some(wanted) = &r.range {
            cut(&mut a, wanted);
        }
        a
    }

    /// The path under which the dictionary's page finds everything of a project.
    fn base(&self, project: &OpenProject) -> String {
        format!("/{}/{}/", self.page_key, project.id())
    }

    /// One of the pages of the last moments. For a page of the editor that nobody asked for in time
    /// it is the newest one.
    fn page(&self, name: &str, project: &OpenProject, base: &str) -> Option<Preview> {
        let made = |html: String| Preview { status: 200, content_type: "text/html; charset=utf-8", body: html.into_bytes(), is_page: true };
        let (newest, dark) = {
            let now = locked(&self.now);
            if let Some(p) = now.pages.iter().find(|p| p.0 == name) {
                return Some(made(p.1.clone()));
            }
            name.parse::<u64>().ok().filter(|n| (1..=now.n).contains(n))?;
            (now.n, now.dark)
        };
        let html = project.shown_page(&phone_page(base, dark))?;
        let mut now = locked(&self.now);
        // While it was made there may have been a newer one, which then has to be made anew.
        if now.n == newest && now.pages.iter().all(|p| p.0 != newest.to_string()) {
            now.keep(newest.to_string(), html.clone());
        }
        Some(made(html))
    }

    /// Makes the page of the entry a link leads to. `of_contents`: by way of a contents node.
    fn linked(&self, link: &str, of_contents: bool) -> Option<serde_json::Value> {
        let (project, dark) = {
            let now = locked(&self.now);
            (now.project.upgrade()?, now.dark)
        };
        let base = self.base(&project);
        let (to, html) = project.linked_page(link, of_contents, &phone_page(&base, dark)).ok()??;
        let mut now = locked(&self.now);
        now.linked += 1;
        let name = format!("l{}", now.linked);
        let page = serde_json::json!({"path": format!("{base}page/{name}"), "entry": to.uid, "anchor": to.anchor, "dark": dark});
        now.keep(name, html);
        Some(page)
    }

    /// Tells a phone of each new page, until it goes away or the preview is stopped.
    fn tell(&self, mut stream: TcpStream) -> io::Result<()> {
        stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\nretry: 1000\n\n")?;
        let _counted = Counted::new(&self.phones);
        let mut told = None;
        loop {
            let now = locked(&self.now);
            let (now, _) = self.changed.wait_timeout_while(now, PATIENCE, |now| told == Some(now.n) && !self.stopped()).unwrap_or_else(|e| e.into_inner());
            if self.stopped() {
                drop(now);
                return stream.write_all(b"event: stop\ndata: stop\n\n");
            }
            let line = if told == Some(now.n) {
                // Finds out whether the phone is still there.
                ":\n\n".into()
            } else {
                told = Some(now.n);
                let project = now.project.upgrade();
                let entry = project.as_ref().and_then(|p| p.shown());
                let path = project.filter(|_| entry.is_some()).map(|p| format!("{}page/{}", self.base(&p), now.n));
                format!("data: {}\n\n", serde_json::json!({"n": now.n, "path": path, "entry": entry, "dark": now.dark}))
            };
            drop(now);
            stream.write_all(line.as_bytes())?;
        }
    }
}

/// The dictionary's page as it is made for a phone.
fn phone_page(base: &str, dark: bool) -> HostPage {
    let mut h = host_page(base);
    h.extensions.insert(0, Extension { name: "phone".into(), head_base: BASIC_STYLE.into(), head_user: if dark { DARK_STYLE.into() } else { String::new() }, ..Default::default() });
    h
}

/// A link as the outer page sends it: the bytes of the text in hexadecimal.
fn unhex(s: &str) -> Option<String> {
    let digit = |b: u8| (b as char).to_digit(16);
    let bytes = s.as_bytes().chunks(2).map(|c| Some((digit(c[0])? * 16 + digit(*c.get(1)?)?) as u8)).collect::<Option<Vec<u8>>>()?;
    String::from_utf8(bytes).ok()
}

/// Whether the phone used an address and no name. A website could give its own name this address,
/// and be taken for this one.
fn is_direct(host: &str) -> bool {
    host.parse::<SocketAddr>().is_ok() || host.parse::<IpAddr>().is_ok() || host.split(':').next() == Some("localhost") && host.bytes().all(|b| b.is_ascii_alphanumeric() || b == b':')
}

/// The next request, or `None` when the connection has ended. What was read after it stays in `left`.
fn read_request(stream: &mut TcpStream, left: &mut Vec<u8>) -> io::Result<Option<Request>> {
    let bad = || io::Error::from(io::ErrorKind::InvalidData);
    let mut buf = [0; 2048];
    loop {
        let mut headers = [httparse::EMPTY_HEADER; 64];
        let mut r = httparse::Request::new(&mut headers);
        if let httparse::Status::Complete(end) = r.parse(left).map_err(|_| bad())? {
            let get = |name: &str| r.headers.iter().find(|h| h.name.eq_ignore_ascii_case(name)).and_then(|h| std::str::from_utf8(h.value).ok()).map(str::to_owned);
            // A body would be taken for the next request.
            let body = get("content-length").is_some_and(|l| l != "0") || get("transfer-encoding").is_some();
            let request = Request {
                path: r.path.unwrap_or_default().split(['?', '#']).next().unwrap_or_default().to_owned(),
                host: get("host").unwrap_or_default(),
                range: get("range"),
                is_get: r.method == Some("GET"),
                close: body || r.version != Some(1) || get("connection").is_some_and(|c| c.eq_ignore_ascii_case("close")),
            };
            left.drain(..end);
            return Ok(Some(request));
        }
        if left.len() > HEAD {
            return Err(bad());
        }
        match stream.read(&mut buf)? {
            0 => return Ok(None),
            n => left.extend_from_slice(&buf[..n]),
        }
    }
}

/// Leaves only the part of a file that was asked for: `bytes=<first>-<last>`, one part at most.
fn cut(a: &mut Answer, wanted: &str) {
    let len = a.body.len();
    let Some((first, last)) = wanted.strip_prefix("bytes=").filter(|w| !w.contains(',')).and_then(|w| w.trim().split_once('-')) else { return };
    let part = match (first.parse::<usize>(), last.parse::<usize>()) {
        (Ok(f), Ok(l)) if f <= l => Some((f, l.min(len.saturating_sub(1)))),
        (Ok(f), Err(_)) if last.is_empty() => Some((f, len.saturating_sub(1))),
        (Err(_), Ok(n)) if first.is_empty() && n > 0 => Some((len.saturating_sub(n), len.saturating_sub(1))),
        _ => return,
    };
    match part.filter(|p| p.0 < len) {
        Some((f, l)) => {
            a.status = "206 Partial Content";
            a.range = Some(format!("bytes {f}-{l}/{len}"));
            a.body = a.body[f..=l].to_vec();
        }
        None => {
            a.status = "416 Range Not Satisfiable";
            a.range = Some(format!("bytes */{len}"));
            a.body.clear();
        }
    }
}

fn send(stream: &mut TcpStream, a: &Answer, close: bool) -> io::Result<()> {
    // The dictionary's page has no origin of its own in its sandbox, so its fonts and scripts count as foreign.
    let mut head = format!("HTTP/1.1 {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nContent-Security-Policy: {}\r\nCache-Control: no-store\r\nAccess-Control-Allow-Origin: *\r\nAccept-Ranges: bytes\r\nReferrer-Policy: no-referrer\r\nX-Content-Type-Options: nosniff\r\n", a.status, a.content_type, a.body.len(), a.policy);
    if let Some(r) = &a.range {
        head.push_str(&format!("Content-Range: {r}\r\n"));
    }
    if close {
        head.push_str("Connection: close\r\n");
    }
    head.push_str("\r\n");
    stream.write_all(head.as_bytes())?;
    stream.write_all(&a.body)
}
