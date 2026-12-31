//! The preview: the page a reader of the built file would show, made from text that may not be
//! saved yet. A dictionary's HTML and scripts are other people's code, so its page gets a policy
//! that shuts it off from the editor, the project's files and the network.

use std::borrow::Cow;

use odix_core::{render, ContentType, Extension, HostPage, LinkMap, PageContent, PageEntry, Templates};
use odix_project::text::BodyRules;
use odix_project::{Manifest, Uuid};
use odix_tools::{links, templates};

/// What a dictionary's page may do. `{base}` stands for the address its project is served under,
/// which ends with a slash.
pub const PREVIEW_CSP: &str = "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' {base}; style-src 'unsafe-inline' {base}; img-src {base} data:; font-src {base} data:; media-src {base} data:; connect-src {base}; form-action 'none'; base-uri 'none'; frame-src 'none'; object-src 'none'; webrtc 'block'";

/// Runs in every frame of the window before the page's own scripts. It reports a link that was
/// really clicked, through a channel the page can't get at: the page's scripts can send messages and
/// make clicks of their own, but those aren't `isTrusted`. One click is one link. The editor keeps the
/// first channel of a frame, so the empty document that may come before the page must not open one.
pub const CLICKS: &str = r"(function(){
if(parent===window||parent!==top||location.protocol==='about:')return;
var c=new MessageChannel(),send=c.port1.postMessage.bind(c.port1);
parent.postMessage({odix:'port'},'*',[c.port2]);
addEventListener('click',function(e){
  if(!e.isTrusted)return;
  var a=e.target.closest&&e.target.closest('a[href]'),m=a&&/^\/[0-9a-f-]{36}\/entry\/([^]*)$/.exec(a.getAttribute('href'));
  if(m)send(m[1]);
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

/// How a project's texts become a page. Follows what a build does to texts, templates and styles.
pub(crate) struct Renderer {
    title: String,
    content: ContentType,
    rules: BodyRules,
    styles: render::Styles,
    templates: Templates,
}

impl Renderer {
    /// `written`: the templates as the author wrote them.
    pub fn new(m: &Manifest, written: &Templates) -> Renderer {
        let d = &m.dictionary;
        let styles = d.compact_styles.iter().map(|(k, v)| (k.clone(), v.clone().map(|s| links::rewrite(&s).into_owned()))).collect();
        Renderer {
            title: d.title.clone(),
            content: d.content,
            rules: BodyRules::new(d.content),
            styles: render::styles_from_meta(&styles),
            templates: templates::map(written, |t| links::rewrite(t).into_owned()),
        }
    }

    /// The page with these entries: number, headword and text as the author wrote it. `template`
    /// is a part that isn't saved yet and its text.
    pub fn page(&self, entries: &[(u32, String, String)], template: Option<(&str, &str)>, host: &HostPage) -> String {
        let mut shared = Cow::Borrowed(&self.templates);
        if let Some((part, text)) = template.filter(|t| templates::PARTS.contains(&t.0)) {
            *templates::part_mut(shared.to_mut(), part) = links::rewrite(text.trim_end_matches(['\r', '\n'])).into_owned();
        }
        let entries = entries
            .iter()
            .map(|(id, headword, text)| {
                let built = self.rules.built_text(text);
                PageEntry { id: *id, headword: Cow::Borrowed(headword.as_str()), html: Cow::Owned(render::body_to_html(self.content, &built, &self.styles).into_owned()) }
            })
            .collect();
        PageContent { title: Cow::Borrowed(self.title.as_str()), templates: shared, entries }.assemble(host)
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
