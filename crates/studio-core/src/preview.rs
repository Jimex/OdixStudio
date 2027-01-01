//! The preview: the page a reader of the built file would show, made from text that may not be
//! saved yet. A dictionary's HTML and scripts are other people's code, so its page gets a policy
//! that shuts it off from the editor, the project's files and the network.

use std::borrow::Cow;

use odix_core::view::{self, json, plain_view, Views};
use odix_core::{render, ContentType, Extension, HostPage, LinkMap, PageContent, PageEntry, Templates};
use odix_project::manifest::Dictionary;
use odix_project::text::BodyRules;
use odix_project::{Manifest, Uuid};
use odix_tools::{links, templates};
use serde::Serialize;
use ts_rs::TS;

/// What a dictionary's page may do. `{base}` stands for the address its project is served under,
/// which ends with a slash.
pub const PREVIEW_CSP: &str = "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' {base}; style-src 'unsafe-inline' {base}; img-src {base} data:; font-src {base} data:; media-src {base} data:; connect-src {base}; form-action 'none'; base-uri 'none'; frame-src 'none'; object-src 'none'; webrtc 'block'";

/// Runs in every frame of the window before the page's own scripts. It reports a link that was
/// really clicked, a text for one to a word and an object for one to a contents node (`toc://`),
/// through a channel the page can't get at: the page's scripts can send messages and
/// make clicks of their own, but those aren't `isTrusted`. One click is one link. The editor keeps the
/// first channel of a frame, so the empty document that may come before the page must not open one.
pub const CLICKS: &str = r"(function(){
if(parent===window||parent!==top||location.protocol==='about:')return;
var c=new MessageChannel(),send=c.port1.postMessage.bind(c.port1);
parent.postMessage({odix:'port'},'*',[c.port2]);
addEventListener('click',function(e){
  if(!e.isTrusted)return;
  var a=e.target.closest&&e.target.closest('a[href]'),h=a?a.getAttribute('href'):'',m=/^\/[0-9a-f-]{36}\/entry\/([^]*)$/.exec(h),n=/^\s*toc:\/\/([^]*?)\s*$/i.exec(h);
  if(m)send(m[1]);
  else if(n)send({contents:n[1]});
});
})();";

/// Plays sounds, keeps links from leading the page away, and tells the editor which entry was
/// clicked and how far the page is scrolled. Anything on the page could have sent these messages, so
/// the editor hears of clicks from [`CLICKS`] instead, and a phone looks for a tap.
const SCRIPT: &str = r#"<script>(function(){
var base='{path}',tell=function(m){parent.postMessage(m,'*')},late;
document.addEventListener('click',function(e){
  var a=e.target.closest&&e.target.closest('a[href]');if(!a)return;
  var h=a.getAttribute('href');if(h.charAt(0)==='#'||/^javascript:/i.test(h))return;
  e.preventDefault();
  if(h.indexOf(base+'sound/')===0)new Audio(h).play().catch(function(){});
  else if(h.indexOf(base+'entry/')===0)tell({odix:'entry',link:h.slice(base.length+6)});
  else if(/^\s*toc:\/\//i.test(h))tell({odix:'contents',link:h.trim().slice(6)});
});
addEventListener('scroll',function(){clearTimeout(late);late=setTimeout(function(){tell({odix:'scroll',y:scrollY})},80)},{passive:true});
var element=function(id){return document.getElementById(id)||document.getElementsByName(id)[0]};
var go=function(id){
  var a=element(id);if(!a)try{a=element(decodeURIComponent(id))}catch(e){}
  if(a)a.scrollIntoView({behavior:'instant'});
};
addEventListener('message',function(e){
  if(e.source!==parent||!e.data)return;
  var to=e.data.odix==='scroll'?function(){scrollTo(0,e.data.y)}:e.data.odix==='anchor'?function(){go(e.data.id)}:null;
  // Once more when the page is drawn: until then a page that was hidden may have no size.
  if(to){to();requestAnimationFrame(to)}
});
})()</script>"#;

/// What a request to the preview's address gets.
pub struct Preview {
    pub status: u16,
    pub content_type: &'static str,
    pub body: Vec<u8>,
    /// The page of the dictionary, which must be sent with [`PREVIEW_CSP`].
    pub is_page: bool,
}

impl Preview {
    pub(crate) fn missing() -> Preview {
        Preview { status: 404, content_type: "text/plain", body: Vec::new(), is_page: false }
    }
}

/// Before the name of a view where the other parts that entries share have theirs.
pub(crate) const VIEWS: &str = "views/";

/// Why a build would refuse an entry in JSON, or the views.
#[derive(Serialize, TS, Clone, Debug, PartialEq, Eq)]
pub struct TextProblem {
    /// Of the views, and not of the entry.
    pub of_views: bool,
    pub message: String,
    /// Where in the entry, from 1, if it isn't JSON.
    pub at: Option<(usize, usize)>,
}

/// How a project's texts become a page. Follows what a build does to texts, templates and styles.
pub(crate) struct Renderer {
    /// With its styles as they are built.
    dictionary: Dictionary,
    rules: BodyRules,
    templates: Templates,
    views: Views,
    entries: Entries,
}

/// What makes HTML of entries, or what is wrong with the views.
type Entries = Result<render::Renderer, String>;

impl Renderer {
    /// `written`: the templates as the author wrote them. `views` are only used for JSON.
    pub fn new(m: &Manifest, written: &Templates, views: Views) -> Renderer {
        let mut d = m.dictionary.clone();
        d.compact_styles.values_mut().flatten().for_each(|s| *s = links::rewrite(s).into_owned());
        Renderer {
            entries: d.renderer(&views).map_err(|e| e.to_string()),
            rules: BodyRules::new(d.content),
            templates: templates::map(written, |t| links::rewrite(t).into_owned()),
            dictionary: d,
            views,
        }
    }

    /// What makes HTML of entries when `template` is a view that isn't saved yet; `None` when it isn't one.
    fn with_view(&self, template: Option<(&str, &str)>) -> Option<Entries> {
        let (name, text) = template.filter(|_| self.dictionary.content == ContentType::Json)?;
        let (name, text) = (name.strip_prefix(VIEWS)?, text.trim_end_matches(['\r', '\n']));
        let mut views = self.views.clone();
        // An empty one is no file.
        views.0.remove(name);
        if !text.is_empty() {
            views.0.insert(name.into(), text.into());
        }
        Some(self.dictionary.renderer(&views).map_err(|e| e.to_string()))
    }

    /// Why a build would refuse this entry, or the views with `template` among them.
    pub fn problem(&self, headword: &str, text: &str, template: Option<(&str, &str)>) -> Option<TextProblem> {
        if self.dictionary.content != ContentType::Json {
            return None;
        }
        let made = self.with_view(template);
        let r = match made.as_ref().unwrap_or(&self.entries) {
            Ok(r) => r,
            Err(e) => return Some(TextProblem { of_views: true, message: e.clone(), at: None }),
        };
        if let Err(view::Error::Json { line, column, message }) = json::parse(text) {
            return Some(TextProblem { of_views: false, message, at: Some((line, column)) });
        }
        let mut used = vec![false; r.fields().map_or(0, |f| f.len())];
        let e = r.checked_html(headword, &self.rules.built_text(text), &mut used).err()?;
        Some(TextProblem { of_views: false, message: e.to_string(), at: None })
    }

    /// The page with these entries: number, headword and text as the author wrote it. `template`
    /// is a part or a view that isn't saved yet and its text. An entry that can't be shown has its
    /// fields listed instead, as in a reader.
    pub fn page(&self, entries: &[(u32, String, String)], template: Option<(&str, &str)>, host: &HostPage) -> String {
        let mut shared = Cow::Borrowed(&self.templates);
        if let Some((part, text)) = template.filter(|t| templates::PARTS.contains(&t.0)) {
            *templates::part_mut(shared.to_mut(), part) = links::rewrite(text.trim_end_matches(['\r', '\n'])).into_owned();
        }
        let made = self.with_view(template);
        let with = made.as_ref().unwrap_or(&self.entries);
        let entries = entries
            .iter()
            .map(|(id, headword, text)| {
                let built = self.rules.built_text(text).into_owned();
                let html = match with {
                    Ok(r) => r.html(headword, built.clone()).unwrap_or_else(|e| plain_view(&built, &e.to_string())),
                    Err(e) => plain_view(&built, e),
                };
                PageEntry { id: *id, headword: Cow::Borrowed(headword.as_str()), html: Cow::Owned(html) }
            })
            .collect();
        PageContent { title: Cow::Borrowed(self.dictionary.title.as_str()), templates: shared, entries }.assemble(host)
    }
}

/// The path a project's preview is served under.
pub(crate) fn base_path(project: Uuid) -> String {
    format!("/{project}/")
}

/// What Studio adds to a page that is served under `base`, a path that ends with a slash.
pub(crate) fn host_page(base: &str) -> HostPage {
    HostPage {
        links: LinkMap { resource: Some(format!("{base}res/")), sound: Some(format!("{base}sound/")), entry: Some(format!("{base}entry/")) },
        extensions: vec![Extension { name: "studio".into(), body_end: SCRIPT.replace("{path}", base), ..Default::default() }],
        ..Default::default()
    }
}
