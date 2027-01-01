use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

use odix_core::Odix;
use odix_project::manifest::{Resource, ResourceKind};
use odix_project::{Edit, EntryStatus, Manifest, Project, Target, Uuid};
use odix_tools::job::NoJob;
use odix_workspace::Workspace;

use crate::{BuildStep, Cancel, Changed, Choice, ComparedList, ComparisonView, ContentsLink, ContentsRow, ContentsText, ContentsView, Draft, Error, Group, ImportChoices, Leads, LinkedTo, Match, OpenProject, PublishChoices, RedirectTarget, RemarkKind, Reporter, Rows, Search, Shift, SourceRelation, Spot, Status, StepState, Studio, TemplateText, Unsaved};

/// A folder under the system temp folder, deleted on drop.
struct Dir(PathBuf);

impl Dir {
    fn new() -> Dir {
        static N: AtomicUsize = AtomicUsize::new(0);
        let p = std::env::temp_dir().join(format!("odix-studio-{}-{}", std::process::id(), N.fetch_add(1, Ordering::Relaxed)));
        let _ = std::fs::remove_dir_all(&p);
        std::fs::create_dir_all(&p).unwrap();
        Dir(p)
    }
    fn write(&self, name: &str, data: impl AsRef<[u8]>) -> PathBuf {
        let p = self.0.join(name);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(&p, data).unwrap();
        p
    }
}

impl std::ops::Deref for Dir {
    type Target = Path;
    fn deref(&self) -> &Path {
        &self.0
    }
}

impl Drop for Dir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn add(headword: &str, text: &str) -> (Uuid, Edit) {
    let uid = Uuid::now_v7();
    (uid, Edit::AddEntry { uid, headword: headword.into(), text: text.into(), status: EntryStatus::None })
}

/// An open project with these entries, and their ids.
fn project<const N: usize>(dir: &Dir, entries: [(&str, &str); N]) -> (OpenProject, [Uuid; N]) {
    let mut p = Project::create(&dir.join("p"), Manifest::new("example", "Example")).unwrap();
    let made = entries.map(|(h, t)| add(h, t));
    p.db_mut().apply("add", &made.each_ref().map(|x| x.1.clone())).unwrap();
    (OpenProject::new(p).unwrap(), made.map(|x| x.0))
}

fn draft(p: &OpenProject, uid: Uuid) -> Draft {
    let e = p.entry(uid).unwrap().unwrap();
    Draft { uid, headword: e.headword, status: e.status, text: e.text }
}

fn heads(c: &[crate::Row]) -> Vec<&str> {
    c.iter().map(|r| r.1.as_str()).collect()
}

fn page(p: &OpenProject, d: &Draft) -> String {
    let path = p.preview(d, None).unwrap();
    let r = p.serve(path.strip_prefix(&format!("/{}/", p.id())).unwrap());
    assert!(r.status == 200 && r.is_page);
    String::from_utf8(r.body).unwrap()
}

#[test]
fn every_change_keeps_the_list_right() {
    let dir = Dir::new();
    let (p, [a, b, c, d]) = project(&dir, [("Cat", "1"), ("ant", "2"), ("bee", "3"), ("cat", "4")]);
    assert_eq!(heads(&p.list().first), ["ant", "bee", "Cat", "cat"]);
    let check = |c: &Changed, list: &[&str], shown: Option<(Uuid, Option<usize>)>| {
        assert!(p.index_is_right());
        assert_eq!((heads(&c.list.first), c.list.total, c.state.entries), (list.to_vec(), list.len(), list.len() as u64));
        assert_eq!(c.entry.as_ref().map(|e| (e.uid, c.position)), shown);
    };

    // Text, headword and status together are one step.
    let edited = Draft { headword: "zebu".into(), status: Status::Done, text: "changed".into(), ..draft(&p, a) };
    let r = p.save(&edited).unwrap();
    check(&r, &["ant", "bee", "cat", "zebu"], Some((a, Some(3))));
    assert_eq!((draft(&p, a), r.state.undo.as_deref()), (edited.clone(), Some("Edit \u{201c}zebu\u{201d}")));
    let r = p.undo(false, &NoJob).unwrap();
    check(&r, &["ant", "bee", "Cat", "cat"], Some((a, Some(2))));
    assert_eq!((draft(&p, a).text.as_str(), r.state.redo.is_some()), ("1", true));
    check(&p.redo(false, &NoJob).unwrap(), &["ant", "bee", "cat", "zebu"], Some((a, Some(3))));
    assert_eq!(draft(&p, a), edited);

    // Saving what didn't change makes no step.
    let before = p.state().unwrap();
    assert_eq!(p.save(&draft(&p, b)).unwrap().state, before);

    let r = p.add("bee").unwrap();
    let new = r.entry.as_ref().unwrap().clone();
    check(&r, &["ant", "bee", "bee", "cat", "zebu"], Some((new.uid, Some(2))));
    assert_eq!((new.siblings.clone(), new.status), (vec![c, new.uid], Status::Draft));
    check(&p.reorder("bee", &[new.uid, c], new.uid).unwrap(), &["ant", "bee", "bee", "cat", "zebu"], Some((new.uid, Some(1))));

    // After a deletion the next entry is shown, after the last one the one before it.
    check(&p.delete(new.uid).unwrap(), &["ant", "bee", "cat", "zebu"], Some((c, Some(1))));
    check(&p.delete(a).unwrap(), &["ant", "bee", "cat"], Some((d, Some(2))));
    check(&p.undo(false, &NoJob).unwrap(), &["ant", "bee", "cat", "zebu"], Some((a, Some(3))));
    while p.state().unwrap().undo.is_some() {
        p.undo(false, &NoJob).unwrap();
        assert!(p.index_is_right());
    }
    assert_eq!(p.list().total, 0);

    // A refused change leaves everything as it was.
    while p.state().unwrap().redo.is_some() {
        p.redo(false, &NoJob).unwrap();
        assert!(p.index_is_right());
    }
    let before = (p.state().unwrap(), p.list());
    assert_eq!(p.save(&Draft { headword: " ".into(), ..draft(&p, b) }).unwrap_err().code(), "invalid");
    assert_eq!(p.add("a\nb").unwrap_err().code(), "invalid");
    assert_eq!(p.delete(Uuid::now_v7()).unwrap_err().code(), "not-found");
    assert_eq!((p.state().unwrap(), p.list()), before);
}

#[test]
fn filters_find_what_a_slow_search_finds() {
    let dir = Dir::new();
    let mut p = Project::create(&dir.join("p"), Manifest::new("example", "Example")).unwrap();
    // More entries than one search task has, so that the borders between tasks are crossed.
    let words = ["ka", "Mi", "sto", "\u{4e2d}", "\u{e9}t", "a", "u "];
    let edits: Vec<Edit> = (0..70_000usize).map(|i| add(&format!("{}{}{}{}", words[i % 7], words[i / 7 % 7], words[i / 49 % 7], i % 1000), "").1).collect();
    p.db_mut().apply("add", &edits).unwrap();
    let rules = p.manifest().dictionary.key_rules();
    let p = OpenProject::new(p).unwrap();
    let all: Vec<_> = (0..70).flat_map(|i| p.rows(p.list().gen, i * 1000, 1000).unwrap()).collect();
    assert_eq!(all.len(), 70_000);
    type Fits = fn(&str, &str) -> bool;
    let ways: [(Match, Fits); 4] = [(Match::Starts, |k, q| k.starts_with(q)), (Match::Contains, |k, q| k.contains(q)), (Match::Ends, |k, q| k.ends_with(q)), (Match::Exact, |k, q| q.is_empty() || k == q)];
    for (query, (how, fits)) in ["", "a", "KAMI", "\u{4e2d}a", "\u{c9}T", "999", "u sto", all[35_000].1.as_str(), "nothing"].into_iter().flat_map(|q| ways.map(|w| (q, w))) {
        let want: Vec<_> = all.iter().filter(|r| fits(&rules.normalize(&r.1), &rules.normalize(query))).cloned().collect();
        let v = p.filter(query, how, None).unwrap().unwrap();
        let got: Vec<_> = (0..v.total.div_ceil(1000)).flat_map(|i| p.rows(v.gen, i * 1000, 1000).unwrap()).collect();
        assert!(got == want && v.first == want[..want.len().min(200)], "{query:?} {how:?}: {} instead of {}", got.len(), want.len());
        for i in [0, want.len() / 2, want.len().saturating_sub(1)] {
            if let Some(r) = want.get(i) {
                assert_eq!(p.position(r.0).unwrap(), Some(i), "{query:?} {how:?}");
            }
        }
    }
    assert!(p.filter(&all[35_000].1, Match::Exact, None).unwrap().unwrap().total > 0);
    // A regular expression sees the headword as it is written, but for upper and lower case.
    for (query, plain) in [("^mi.*99$", Some("mi")), ("[0-4]{3}|\u{c9}t", None), ("(?-i)Mi", None), ("u  ?s", None)] {
        let r = regex::RegexBuilder::new(query).case_insensitive(true).build().unwrap();
        let want: Vec<_> = all.iter().filter(|x| r.is_match(&x.1)).cloned().collect();
        let v = p.filter(query, Match::Regex, None).unwrap().unwrap();
        let got: Vec<_> = (0..v.total.div_ceil(1000)).flat_map(|i| p.rows(v.gen, i * 1000, 1000).unwrap()).collect();
        assert!(got == want && !want.is_empty(), "{query:?}: {} instead of {}", got.len(), want.len());
        assert!(plain.is_none_or(|s| want.iter().all(|x| x.1.to_lowercase().starts_with(s))));
    }
    let before = p.list();
    for (bad, why) in [("(a", "unclosed group"), ("a(?=b)", "look-around"), ("a{9999}{9999}", "size limit")] {
        let e = p.filter(bad, Match::Regex, None).unwrap_err();
        assert!(e.code() == "invalid" && e.to_string().contains(why) && !e.to_string().contains('\n'), "{e}");
    }
    assert_eq!(p.list(), before);
    // Rows of an older view are refused, so that they are never shown in a newer one.
    let old = p.filter("a", Match::Contains, None).unwrap().unwrap().gen;
    let v = p.filter("", Match::Contains, Some(Status::Draft)).unwrap().unwrap();
    assert_eq!((v.total, p.rows(old, 0, 10)), (0, None));
    // A change keeps the filter, and says when the entry isn't in it.
    p.filter("kami", Match::Contains, Some(Status::None)).unwrap().unwrap();
    let r = p.add("kamikami").unwrap();
    assert!(r.entry.is_some() && r.position.is_none());
    let r = p.save(&Draft { status: Status::None, ..draft(&p, r.entry.unwrap().uid) }).unwrap();
    assert_eq!(p.rows(r.list.gen, r.position.unwrap(), 1).unwrap()[0].1, "kamikami");
}

#[test]
fn links_find_entries_as_a_reader_does() {
    let dir = Dir::new();
    let mut p = Project::create(&dir.join("p"), Manifest::new("example", "Example")).unwrap();
    let [(a, e1), (b, e2), (c, e3), (d, e4)] = [add("Polish", ""), add("polish", ""), add("two words", ""), add("c#", "")];
    let redirect = |key: &str, target| Edit::AddRedirect { uid: Uuid::now_v7(), key: key.into(), target };
    let to = |h: &str| Target::Headword(h.into());
    p.db_mut().apply("add", &[e1, e2, e3, e4, redirect("pol", to("POLISH")), redirect("p", to("pol")), redirect("one", Target::Entry(c)), redirect("x", to("y")), redirect("y", to("x"))]).unwrap();
    let p = OpenProject::new(p).unwrap();
    for (link, want) in [("polish", Some(b)), ("Polish", Some(a)), ("POLISH", Some(a)), ("two%20words", Some(c)), ("two words#sense2", Some(c)), ("c%23", Some(d)), ("pol", Some(a)), ("p", Some(a)), ("ONE", Some(c)), ("polish/", Some(b)), ("x", None), ("gone", None), ("", None), ("%ff", None)] {
        assert_eq!(p.find_link(link).unwrap().map(|to| to.uid), want, "{link}");
    }
    // The place: the link's own, or else that of the first redirect that has one.
    p.add_redirect("wing", RedirectTarget::Headword("pol".into()), "one").unwrap();
    p.add_redirect("w", RedirectTarget::Headword("wing".into()), "").unwrap();
    p.add_redirect("w2", RedirectTarget::Headword("wing".into()), "two").unwrap();
    p.add_redirect("w3", RedirectTarget::Entry(c), "three").unwrap();
    for (link, uid, anchor) in [("w", a, Some("one")), ("w2", a, Some("two")), ("w3", c, Some("three")), ("w#own", a, Some("own")), ("w#", a, Some("one")), ("w/#a%20b", a, Some("a%20b")), ("polish%23x", b, Some("x")), ("c%23", d, None), ("c%23#x", d, Some("x")), ("polish/", b, None)] {
        assert_eq!(p.find_link(link).unwrap(), Some(crate::LinkedTo { uid, anchor: anchor.map(str::to_owned) }), "{link}");
    }
}

#[test]
fn the_preview_is_the_page_of_the_built_file() {
    let dir = Dir::new();
    let mut m = Manifest::new("example", "Ex <1>");
    m.resources = vec![Resource::new(ResourceKind::Folder, "media")];
    let mut p = Project::create(&dir.join("p"), m).unwrap();
    dir.write("p/templates/page_head.html", "<link rel=\"stylesheet\" href=\"a.css\">\n");
    dir.write("p/templates/entry_header.html", "<h1 id=\"e{{entry_id}}\">{{headword}} in {{dict_title}}</h1>");
    dir.write("p/media/a.css", "b{}");
    let made = [add("ant", "0"), add("Bee", "<img src=\"/b.png\"> <a href=\"entry://ant\">x</a>"), add("bee", "other spelling"), add("Bee", "<a href=\"sound://b.mp3\">2</a>")];
    p.db_mut().apply("add", &made.each_ref().map(|x| x.1.clone())).unwrap();
    let p = OpenProject::new(p).unwrap();
    let base = format!("/{}/", p.id());

    let got = page(&p, &draft(&p, made[1].0));
    let built = p.build(None, &NoJob).unwrap();
    let odix = Odix::open(Path::new(&built.odix)).unwrap();
    let ids: Vec<u32> = odix.lookup("Bee").unwrap().iter().map(|h| h.entry_id).filter(|&i| odix.headword(i).unwrap() == "Bee").collect();
    assert_eq!(ids.len(), 2);
    assert_eq!(got, odix.page_content(&ids).unwrap().assemble(&crate::preview::host_page(&crate::preview::base_path(p.id()))));
    for part in [&format!("href=\"{base}res/a.css\""), &format!("src=\"{base}res/b.png\""), &format!("href=\"{base}entry/ant\""), &format!("href=\"{base}sound/b.mp3\""), "Bee in Ex &lt;1&gt;"] {
        assert!(got.contains(part), "{part} is not in {got}");
    }

    // Unsaved text and an unsaved headword are shown, and nothing is stored.
    let before = p.state().unwrap();
    let unsaved = page(&p, &Draft { text: "<i>new</i>".into(), ..draft(&p, made[1].0) });
    assert!(unsaved.contains("<i>new</i>") && unsaved.contains("sound/b.mp3") && !unsaved.contains("b.png"));
    let renamed = page(&p, &Draft { headword: "wasp".into(), ..draft(&p, made[1].0) });
    assert!(renamed.contains("wasp in") && renamed.contains("b.png") && !renamed.contains("b.mp3"));
    assert_eq!(p.state().unwrap(), before);
}

#[test]
fn only_media_of_the_project_are_served() {
    let dir = Dir::new();
    dir.write("secret.txt", "secret");
    dir.write("p2/secret.txt", "secret");
    let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    for (name, data) in [("img\\a.png", "zip a"), ("b.css", "zip b"), ("../secret.txt", "zip secret")] {
        zip.start_file(name, zip::write::SimpleFileOptions::default()).unwrap();
        zip.write_all(data.as_bytes()).unwrap();
    }
    let mut m = Manifest::new("example", "Example");
    let source = Resource::new;
    m.resources = vec![source(ResourceKind::Folder, "media"), source(ResourceKind::Zip, "media.zip"), source(ResourceKind::Zip, "missing.zip"), source(ResourceKind::Folder, "missing")];
    let p = Project::create(&dir.join("p"), m).unwrap();
    dir.write("p/media/b.css", "folder b");
    dir.write("p/media/bad.spx", "not Speex");
    dir.write("p/media/sub/\u{e9} 1.mp3", "sound");
    dir.write("p/media.zip", zip.finish().unwrap().into_inner());
    let (studio, id) = (Studio::default(), p.manifest().project_id);
    drop(p);
    studio.open_project(&dir.join("p/example.odixproj"), &NoJob).unwrap();
    let get = |path: &str| {
        let r = studio.serve(path);
        (r.status == 200).then(|| (r.content_type, String::from_utf8(r.body).unwrap()))
    };
    let ok = |t, b: &str| Some((t, b.to_owned()));
    assert_eq!(get(&format!("/{id}/res/b.css")), ok("text/css; charset=utf-8", "folder b"));
    assert_eq!(get(&format!("/{id}/res/img/a.png")), ok("image/png", "zip a"));
    assert_eq!(get(&format!("/{id}/sound/sub/e%CC%81%201.mp3")), ok("audio/mpeg", "sound"));
    assert_eq!(get(&format!("/{id}/sound/bad.spx")), ok("application/octet-stream", "not Speex"));
    let outside = dir.join("secret.txt").display().to_string();
    let absolute = format!("res/{outside}");
    for path in ["res/B.css", "res/../secret.txt", "res/..%2fsecret.txt", "res/..%5csecret.txt", "res/%2e%2e/%2e%2e/secret.txt", "res/sub/../../../secret.txt", "res/..%2f..%2fp2%2fsecret.txt", "res/b.css:x", "res/b.css.", "res/b.css%20", "res/sub", "res/", "res", "", "page/1", "page/x", absolute.as_str(), "p/example.odixproj"] {
        assert_eq!(get(&format!("/{id}/{path}")), None, "{path}");
    }
    assert_eq!((get("/"), get(&format!("/{}/res/b.css", Uuid::now_v7())), get(&format!("//{id}/res/b.css"))), (None, None, None));
}

#[test]
fn a_project_opened_alone_gets_a_solution() {
    let dir = Dir::new();
    let studio = Studio::default();
    assert_eq!(studio.solution(), None);
    let v = studio.create_project(&dir.join("first"), " First ", false).unwrap().solution;
    assert_eq!((v.name.as_str(), v.path.as_ref(), v.projects.len(), v.projects[0].title.as_str()), ("First", None, 1, "First"));
    let first = v.projects[0].id;
    let manifest = PathBuf::from(&v.projects[0].path);
    assert!(manifest.is_file() && studio.project(first).unwrap().state().unwrap().writable);

    // The same project again keeps it open; a failed attempt keeps what was open.
    let held: Arc<OpenProject> = studio.project(first).unwrap();
    assert_eq!(studio.open_project(&manifest, &NoJob).unwrap(), v);
    assert!(Arc::ptr_eq(&held, &studio.project(first).unwrap()));
    assert!(studio.open_project(&dir.join("nothing.odixproj"), &NoJob).is_err());
    assert_eq!(studio.create_project(&dir.join("first"), "Again", false).unwrap_err().code(), "exists");
    assert_eq!(studio.create_project(&dir.join("none"), " ", false).unwrap_err().code(), "invalid");
    assert_eq!(studio.solution(), Some(v));

    // Someone else has it open: this window may only read.
    let other = Studio::default();
    other.open_project(&manifest, &NoJob).unwrap();
    let p = other.project(first).unwrap();
    assert!(!p.state().unwrap().writable);
    assert_eq!(p.add("x").unwrap_err().code(), "read-only");
    drop((held, p));

    // Importing opens the new project and closes the old one, which is then free again.
    let src = dir.write("words.txt", "ant\n1\n</>\nbee\n@@@LINK=ant\n</>\n");
    let r = studio.import(&[src], &dir.join("second"), AS_BEFORE, false, &NoJob).unwrap();
    assert_eq!((r.entries, r.redirects, r.solution.projects.len()), (1, 1, 1));
    assert!(studio.project(first).is_err());
    let again = Studio::default();
    again.open_project(&manifest, &NoJob).unwrap();
    assert!(again.project(first).unwrap().state().unwrap().writable);
}

/// The projects' titles in order, each with its group's name and a star when it is open.
fn listed(v: &crate::SolutionView) -> Vec<String> {
    let group = |id: &Option<String>| v.groups.iter().find(|g| Some(&g.id) == id.as_ref()).map_or("", |g| &g.name).to_owned();
    v.projects.iter().map(|p| format!("{}/{}{}", group(&p.group), p.title, if p.open { "*" } else { "" })).collect()
}

/// Build All builds what is marked and saved, open or not, and says what became of each.
#[test]
fn build_all_goes_on_beside_the_editor() {
    let dir = Dir::new();
    let studio = Studio::default();
    assert_eq!(studio.build_all(&NoJob, &|_| ()).unwrap_err().code(), "invalid");
    studio.new_solution(&dir.join("s.odixsln")).unwrap();
    let [a, b, c, d] = ["a", "b", "c", "d"].map(|n| {
        let id = studio.create_project(&dir.join(n), &n.to_uppercase(), true).unwrap().project;
        studio.project(id).unwrap().add(n).unwrap();
        id
    });
    studio.close_project(b).unwrap();
    let v = studio.set_build_all("draft", false, &[(c, false)]).unwrap();
    assert_eq!((v.build_all.profile.as_str(), v.build_all.stop_on_error), ("draft", false));
    assert_eq!(v.projects.iter().map(|p| p.build_all).collect::<Vec<_>>(), [true, true, false, true]);
    assert_eq!(v.projects[0].profiles, ["draft", "release"]);
    assert_eq!(studio.set_build_all(" ", false, &[]).unwrap_err().code(), "invalid");

    let short = |s: &BuildStep| {
        let state = match s.state { StepState::Building => '>', StepState::Built => 'b', StepState::Failed => 'f', StepState::Skipped => 's' };
        assert_eq!((s.built.is_some(), s.problem.is_some()), (state == 'b', state == 'f'));
        format!("{}{state}", s.title)
    };
    let run = |job: &dyn odix_tools::job::Job, at: &dyn Fn(&BuildStep)| {
        let heard = std::cell::RefCell::new(Vec::new());
        let end = studio.build_all(job, &|s| {
            at(&s);
            heard.borrow_mut().push(short(&s));
        });
        (heard.into_inner().join(" "), end.unwrap())
    };
    // While A is built, D is edited and the Solution changed: D's build has the new entry.
    let (heard, end) = run(&NoJob, &|s| {
        if s.project == a && s.state == StepState::Building {
            studio.project(d).unwrap().add("late").unwrap();
            studio.add_group("g", None).unwrap();
        }
    });
    assert_eq!(heard, "A> Ab B> Bb D> Db");
    assert_eq!(end.iter().map(|s| s.built.as_ref().unwrap().entries).collect::<Vec<_>>(), [1, 1, 2]);
    let built = end[2].built.as_ref().unwrap();
    assert_eq!((built.profile.as_str(), built.number), ("draft", Some(1)));
    assert!(Odix::open(&built.odix).is_ok() && !dir.join("c/build").exists());

    // One that is gone, and one without the profile.
    std::fs::rename(dir.join("b"), dir.join("away")).unwrap();
    let m = std::fs::read_to_string(dir.join("d/d.odixproj")).unwrap();
    std::fs::write(dir.join("d/d.odixproj"), m.replace("\"draft\"", "\"quick\"")).unwrap();
    let (heard, end) = run(&NoJob, &|_| ());
    assert_eq!(heard, "A> Ab b> bf D> Df");
    assert_eq!(end[1].problem.as_deref(), Some("The project file is missing."));
    assert!(end[2].problem.as_ref().unwrap().contains("quick, release"), "{:?}", end[2].problem);
    studio.set_build_all("draft", true, &[]).unwrap();
    assert_eq!(run(&NoJob, &|_| ()).0, "A> Ab b> bf Ds");

    // Cancelled in the middle of the first: it leaves the older build, and nothing else is tried.
    let cancel = Cancel::default();
    let stop = cancel.clone();
    let (heard, _) = run(&Reporter::new(cancel, move |_| stop.cancel()), &|_| ());
    assert_eq!(heard, "A> As bs Ds");
    assert!(dir.join("a/build/draft/3/a.odix").is_file() && !dir.join("a/build/draft/4").exists());
    studio.set_build_all("draft", true, &[(a, false), (b, false), (d, false)]).unwrap();
    assert_eq!(studio.build_all(&NoJob, &|_| ()).unwrap_err().code(), "invalid");
}

#[test]
fn a_solution_holds_several_open_projects() {
    let dir = Dir::new();
    let studio = Studio::default();
    let a = studio.create_project(&dir.join("a"), "A", false).unwrap().project;
    // Without a file nothing can be put into it, and nothing is made in vain.
    assert_eq!(studio.create_project(&dir.join("b"), "B", true).unwrap_err().code(), "invalid");
    assert_eq!(studio.add_group("g", None).unwrap_err().code(), "invalid");
    assert!(!dir.join("b").exists());

    let held = studio.project(a).unwrap();
    let v = studio.save_solution(&dir.join("all")).unwrap();
    assert_eq!((v.name.as_str(), v.path.clone(), listed(&v)), ("all", Some(dir.join("all.odixsln").display().to_string()), vec!["/A*".to_owned()]));
    assert!(Arc::ptr_eq(&held, &studio.project(a).unwrap()));
    assert_eq!(studio.new_solution(&dir.join("all.odixsln")).unwrap_err().code(), "exists");
    let b = studio.create_project(&dir.join("b"), "B", true).unwrap().project;
    let src = dir.write("c.txt", "ant\n1\n</>\n");
    let c = studio.import(&[src], &dir.join("c"), AS_BEFORE, true, &NoJob).unwrap().project;
    // Each is edited on its own.
    studio.project(b).unwrap().add("bee").unwrap();
    assert_eq!([a, b, c].map(|id| studio.project(id).unwrap().list().total), [0, 1, 1]);

    let v = studio.add_group("G", None).unwrap();
    let g = v.groups[0].id.clone();
    assert_eq!(listed(&studio.move_project(c, Some(&g), None).unwrap()), ["G/c*", "/A*", "/B*"]);
    assert_eq!(listed(&studio.move_project(b, None, Some(a)).unwrap()), ["G/c*", "/B*", "/A*"]);
    assert_eq!(studio.rename_group(&g, " ").unwrap_err().code(), "invalid");
    assert_eq!(studio.rename_group(&g, "H").unwrap().groups[0].name, "H");
    assert_eq!(studio.rename_solution("All").unwrap().name, "All");
    assert_eq!(listed(&studio.close_project(c).unwrap()), ["H/c", "/B*", "/A*"]);
    assert!(studio.project(c).is_err());
    drop(held);

    // Another window: opening the Solution opens no project.
    let other = Studio::default();
    assert_eq!(listed(&other.open_solution(&dir.join("all.odixsln")).unwrap()), ["H/c", "/B", "/A"]);
    assert_eq!(listed(&other.open_member(c, &NoJob).unwrap()), ["H/c*", "/B", "/A"]);
    assert!(other.project(c).unwrap().state().unwrap().writable, "it was closed above");
    other.open_member(b, &NoJob).unwrap();
    assert!(!other.project(b).unwrap().state().unwrap().writable, "it is open above");
    // What it changes is seen here, and changes of both are kept.
    other.add_group("Theirs", None).unwrap();
    let v = studio.add_group("Mine", None).unwrap();
    assert_eq!(v.groups.iter().map(|g| g.name.as_str()).collect::<Vec<_>>(), ["H", "Theirs", "Mine"]);
    assert_eq!(other.solution().unwrap().groups, v.groups);
    // A list that was changed to something that makes no sense is left alone.
    let good = std::fs::read(dir.join("all.odixsln")).unwrap();
    std::fs::write(dir.join("all.odixsln"), "<<<").unwrap();
    assert_eq!(studio.remove_group(&g).unwrap_err().code(), "not-a-project");
    assert_eq!((studio.solution().unwrap().groups, std::fs::read(dir.join("all.odixsln")).unwrap()), (v.groups, b"<<<".to_vec()));
    std::fs::write(dir.join("all.odixsln"), good).unwrap();

    // Removing one closes it and leaves its files.
    assert_eq!(listed(&studio.remove_project(b).unwrap()), ["H/c", "/A*"]);
    assert!(studio.project(b).is_err() && dir.join("b/b.odixproj").is_file());
    assert_eq!(listed(&studio.add_project(&dir.join("b/b.odixproj"), Some(&g)).unwrap()), ["H/c", "H/B", "/A*"]);
    assert_eq!(studio.add_project(&dir.join("b/b.odixproj"), None).unwrap_err().code(), "invalid");

    // Another Solution with one of the projects: that one stays open.
    let held = studio.project(a).unwrap();
    let mut two = Workspace::new("two");
    two.save_as(&dir.join("two.odixsln")).unwrap();
    two.add(&dir.join("a/a.odixproj"), None).unwrap();
    two.save().unwrap();
    studio.open_member(b, &NoJob).unwrap();
    assert_eq!(listed(&studio.open_solution(&dir.join("two.odixsln")).unwrap()), ["/A*"]);
    assert!(Arc::ptr_eq(&held, &studio.project(a).unwrap()) && studio.project(b).is_err());
    assert_eq!(studio.open_member(b, &NoJob).unwrap_err().code(), "invalid");
    studio.close();
    assert_eq!(studio.solution(), None);
}

#[test]
fn projects_that_cant_be_used_stay_in_the_list() {
    let dir = Dir::new();
    let studio = Studio::default();
    studio.new_solution(&dir.join("s.odixsln")).unwrap();
    let [a, b] = ["a", "b"].map(|n| studio.create_project(&dir.join(n), n, true).unwrap().project);
    studio.close();
    std::fs::rename(dir.join("a"), dir.join("moved")).unwrap();
    let v = studio.open_solution(&dir.join("s.odixsln")).unwrap();
    assert_eq!(v.projects.iter().map(|p| (p.missing, p.problem.is_some())).collect::<Vec<_>>(), [(true, true), (false, false)]);
    assert_eq!(listed(&v), ["/a", "/b"]);
    assert_eq!(studio.open_member(a, &NoJob).unwrap_err().code(), "io");
    assert_eq!(studio.locate_project(a, &dir.join("b/b.odixproj")).unwrap_err().code(), "invalid");
    let v = studio.locate_project(a, &dir.join("moved/a.odixproj")).unwrap();
    assert!(!v.projects[0].missing);
    studio.open_member(a, &NoJob).unwrap();
    // Asked for twice at once, it is opened once.
    std::thread::scope(|s| {
        for _ in 0..4 {
            s.spawn(|| studio.open_member(b, &NoJob).unwrap());
        }
    });
    assert!(studio.project(b).unwrap().state().unwrap().writable);
}

#[test]
fn a_build_runs_beside_the_editor_and_can_be_cancelled() {
    let dir = Dir::new();
    let (p, [a]) = project(&dir, [("ant", "1")]);
    let seen = std::sync::Mutex::new(Vec::new());
    // The editor saves while the build is running: the build keeps what it started with.
    let once = std::sync::Once::new();
    let job = Reporter::new(Cancel::default(), |x: crate::JobProgress| {
        seen.lock().unwrap().push(x.phase);
        if x.phase == "keys" {
            once.call_once(|| _ = p.save(&Draft { text: "2".into(), ..draft(&p, a) }).unwrap());
        }
    });
    let g = p.build(Some("draft".into()), &job).unwrap();
    assert!(once.is_completed(), "{seen:?}");
    let odix = Odix::open(Path::new(&g.odix)).unwrap();
    assert_eq!((g.number, g.entries, String::from_utf8(odix.entry_raw(0).unwrap()).unwrap().as_str(), draft(&p, a).text.as_str()), (Some(1), 1, "1", "2"));

    let cancel = Cancel::default();
    let stop = cancel.clone();
    let e = p.build(None, &Reporter::new(cancel, move |_| stop.cancel())).unwrap_err();
    assert!(matches!(e, Error::Cancelled(_)));
    assert_eq!(p.build(Some("nothing".into()), &NoJob).unwrap_err().code(), "invalid");
}

#[test]
fn unsaved_texts_survive_and_are_offered_once() {
    let dir = Dir::new();
    let (p, [a, b, c]) = project(&dir, [("ant", "1"), ("bee", "2"), ("cat", "3")]);
    let manifest = dir.join("p/example.odixproj");
    let entry = |p: &OpenProject, uid, text: &str| Unsaved::Entry { draft: Draft { text: text.into(), ..draft(p, uid) } };
    let head = Unsaved::Template { part: "page_head".into(), text: "<b>\n".into() };

    // Nothing is left behind after a day on which everything was saved.
    p.keep_draft(&entry(&p, a, "x")).unwrap();
    p.keep_draft(&head).unwrap();
    p.forget_draft(&entry(&p, a, "anything")).unwrap();
    p.forget_draft(&head).unwrap();
    assert_eq!(p.recovered().unwrap(), []);
    drop(p);
    assert!(!std::fs::read_dir(dir.join("p/.work")).unwrap().any(|e| e.unwrap().file_name().to_string_lossy().starts_with("session-")));

    // What is still kept when the program ends is offered next time: the newest version of each.
    let p = OpenProject::open(&manifest, &NoJob).unwrap();
    let (saved, gone) = (entry(&p, b, "saved after all"), entry(&p, c, "its entry is deleted"));
    for item in [&entry(&p, a, "old"), &entry(&p, a, "new \u{1f41c}\r\n"), &head, &saved, &gone] {
        p.keep_draft(item).unwrap();
    }
    assert_eq!(p.recovered().unwrap(), []);
    p.save(&Draft { text: "saved after all".into(), ..draft(&p, b) }).unwrap();
    p.delete(c).unwrap();
    // As a crash while writing leaves it.
    let session = std::fs::read_dir(dir.join("p/.work")).unwrap().map(|e| e.unwrap().path()).find(|p| p.is_dir()).unwrap();
    std::fs::write(session.join("template-body_header.json"), "{\"at\":1,\"it").unwrap();
    drop(p);

    let p = OpenProject::open(&manifest, &NoJob).unwrap();
    let mut r = p.recovered().unwrap();
    r.sort_by_key(|r| !matches!(r.item, Unsaved::Entry { .. }));
    let got: Vec<_> = r.iter().map(|r| (r.item.clone(), r.exists)).collect();
    assert_eq!(got.len(), 3);
    for want in [(entry(&p, a, "new \u{1f41c}\r\n"), true), (head.clone(), true), (gone, false)] {
        assert!(got.contains(&want), "{want:?} is not in {got:?}");
    }
    for bad in ["", "x", "session-x/entry-1.json", &format!("{}/../../data/project.db", r[0].id.split_once('/').unwrap().0)] {
        p.forget_recovered(bad).unwrap();
    }
    assert!(dir.join("p/data/project.db").is_file());
    p.forget_recovered(&r[0].id).unwrap();
    assert_eq!(p.recovered().unwrap().len(), 2);
    for x in &r {
        p.forget_recovered(&x.id).unwrap();
    }
    assert_eq!(p.recovered().unwrap(), []);
    let bad = Unsaved::Template { part: "../../x".into(), text: String::new() };
    assert_eq!(p.keep_draft(&bad).unwrap_err().code(), "invalid");

    // Somebody who only reads neither keeps texts nor takes those of the writer.
    p.keep_draft(&head).unwrap();
    let reader = OpenProject::open(&manifest, &NoJob).unwrap();
    assert_eq!((reader.recovered().unwrap(), reader.keep_draft(&head).unwrap_err().code(), reader.take_snapshot(false, None).unwrap_err().code()), (vec![], "read-only", "read-only"));
}

#[test]
fn going_back_to_a_snapshot_shows_it_at_once() {
    let dir = Dir::new();
    let (p, [a]) = project(&dir, [("ant", "1")]);
    let first = p.take_snapshot(false, None).unwrap().unwrap();
    assert_eq!((p.take_snapshot(false, None).unwrap(), p.snapshots().unwrap()), (None, vec![first.clone()]));
    p.add("bee").unwrap();
    p.save_template(&crate::TemplateText { part: "body_header".into(), text: "<hr>".into() }, "").unwrap();
    // The newest one isn't an hour old yet.
    assert_eq!(p.take_snapshot(false, Some(60)).unwrap(), None);
    assert!(page(&p, &draft(&p, a)).contains("<hr>"));
    p.restore_snapshot(&first.name, &NoJob).unwrap();
    assert!(p.index_is_right() && !page(&p, &draft(&p, a)).contains("<hr>"));
    assert_eq!((heads(&p.list().first), p.state().unwrap().entries, p.snapshots().unwrap().len()), (vec!["ant"], 1, 2));
    let manifest = dir.join("p/example.odixproj");
    drop(p);

    // A damaged project isn't opened, but its snapshots can be seen and used.
    let studio = Studio::default();
    std::fs::write(dir.join("p/data/project.db"), "not a database").unwrap();
    let code = studio.open_project(&manifest, &NoJob).unwrap_err().code();
    assert!(["not-a-project", "database", "corrupt"].contains(&code), "{code}");
    let all = studio.snapshots_at(&manifest).unwrap();
    assert!(Path::new(&studio.recover(&manifest, &all[0].name).unwrap()).join("project.db").is_file());
    let id = studio.open_project(&manifest, &NoJob).unwrap().projects[0].id;
    assert_eq!(heads(&studio.project(id).unwrap().list().first), ["ant", "bee"]);
}

#[test]
fn redirects_are_listed_changed_and_undone() {
    let dir = Dir::new();
    let (p, [a, b]) = project(&dir, [("Ant", "1"), ("bee", "2")]);
    let to = |h: &str| RedirectTarget::Headword(h.into());
    let list = |q: &str| p.redirects(q, None).unwrap().first.into_iter().map(|r| (r.key, r.target, r.leads)).collect::<Vec<_>>();
    let row = |k: &str, t: &str, leads| (k.to_owned(), t.to_owned(), leads);
    let (one, r) = p.add_redirect("emmet", to("ANT"), "").unwrap();
    assert_eq!((r.entries_changed, r.entry, r.state.redirects, r.state.undo.as_deref()), (false, None, 1, Some("Add redirect \u{201c}emmet\u{201d}")));
    let (two, _) = p.add_redirect("drone", RedirectTarget::Entry(b), "").unwrap();
    p.add_redirect("pismire", to("emmet"), "").unwrap();
    p.add_redirect("self", to("Self"), "").unwrap();
    p.add_redirect("gone", to("nothing"), "").unwrap();
    assert_eq!(list(""), [row("drone", "bee", true), row("emmet", "ANT", true), row("gone", "nothing", false), row("pismire", "emmet", true), row("self", "Self", false)]);
    // By key and by target.
    assert_eq!(list("EMM"), [row("emmet", "ANT", true), row("pismire", "emmet", true)]);
    let v = p.redirects("e", Some(two)).unwrap();
    assert_eq!((v.position, p.redirect_rows(v.gen, 1, 1).unwrap()[0].uid, p.redirect_rows(v.gen - 1, 0, 9)), (Some(0), one, None));

    // An entry's redirect follows its new headword and shows when it is gone.
    p.save(&Draft { headword: "wasp".into(), ..draft(&p, b) }).unwrap();
    assert_eq!(list("drone"), [row("drone", "wasp", true)]);
    p.delete(b).unwrap();
    assert_eq!(list("drone"), [row("drone", "", false)]);
    p.undo(false, &NoJob).unwrap();

    let r = p.set_redirect(one, "pismire2", to("wasp"), "").unwrap();
    assert_eq!((list("pismire2"), list("ant")), (vec![row("pismire2", "wasp", true)], vec![]));
    assert_eq!(p.set_redirect(one, "pismire2", to("wasp"), "").unwrap().state, r.state);
    let r = p.undo(false, &NoJob).unwrap();
    assert!(!r.entries_changed && r.entry.is_none() && list("ant") == [row("emmet", "ANT", true)]);
    p.delete_redirect(two).unwrap();
    assert_eq!((list("drone"), p.state().unwrap().redirects), (vec![], 4));
    assert_eq!(p.delete_redirect(two).unwrap_err().code(), "not-found");
    assert_eq!(p.add_redirect(" ", to("Ant"), "").unwrap_err().code(), "invalid");
    assert_eq!(p.find("pismire").unwrap(), Some(a));
}

#[test]
fn the_anchor_of_a_redirect_is_typed_and_undone() {
    let dir = Dir::new();
    let (p, [_, b]) = project(&dir, [("ant", "1"), ("bee", "2")]);
    let to = |h: &str| RedirectTarget::Headword(h.into());
    let shown = || p.redirects("", None).unwrap().first.into_iter().map(|r| (r.key, r.target, r.anchor.unwrap_or_default())).collect::<Vec<_>>();
    let row = |k: &str, t: &str, a: &str| vec![(k.to_owned(), t.to_owned(), a.to_owned())];
    let (uid, r) = p.add_redirect("emmet", to("ant"), " #part 1 ").unwrap();
    assert_eq!((shown(), r.state.undo.as_deref()), (row("emmet", "ant", "part 1"), Some("Add redirect \u{201c}emmet\u{201d}")));
    // Adding is one step, and so is changing all of it.
    p.undo(false, &NoJob).unwrap();
    assert_eq!(shown(), []);
    p.redo(false, &NoJob).unwrap();
    p.set_redirect(uid, "drone", RedirectTarget::Entry(b), "two").unwrap();
    assert_eq!(shown(), row("drone", "bee", "two"));
    p.undo(false, &NoJob).unwrap();
    assert_eq!(shown(), row("emmet", "ant", "part 1"));
    // The anchor alone; the same again is no change.
    let r = p.set_redirect(uid, "emmet", to("ant"), "two").unwrap();
    assert_eq!((shown(), p.set_redirect(uid, "emmet", to("ant"), "#two").unwrap().state), (row("emmet", "ant", "two"), r.state));
    p.set_redirect(uid, "emmet", to("ant"), "#").unwrap();
    assert_eq!(shown(), row("emmet", "ant", ""));
    assert_eq!(p.set_redirect(uid, "emmet", to("ant"), "a\nb").unwrap_err().code(), "invalid");
    assert_eq!(p.add_redirect("x", to("ant"), "a\tb").unwrap_err().code(), "invalid");
    assert_eq!(shown(), row("emmet", "ant", ""));
}

/// A node of this title and word.
fn node(title: &str, word: &str) -> ContentsText {
    ContentsText { title: title.into(), word: word.into(), ..Default::default() }
}

/// The trees as they are listed: what each line shows, further in for each level, and a mark.
fn lines(v: &ContentsView) -> Vec<String> {
    let mark = |r: &ContentsRow| match r.leads {
        Leads::Heading => "",
        Leads::Entry => " +",
        Leads::Deleted => " x",
        Leads::Nowhere => " ?",
    };
    v.first.iter().map(|r| format!("{}{}{}{}", " ".repeat(r.depth as usize), r.title.as_ref().or(r.word.as_ref()).unwrap(), mark(r), if r.below > 0 && !r.open { " ..." } else { "" })).collect()
}

#[test]
fn contents_trees_are_listed_changed_and_undone() {
    let dir = Dir::new();
    let (p, [a, b]) = project(&dir, [("ant", "<p id=\"x\">1</p>"), ("bee", "2")]);
    let all = |show| lines(&p.contents("", show).unwrap());
    let add = |at, n: ContentsText| {
        let c = p.add_contents(at, &n).unwrap();
        assert!(c.contents_changed && !c.entries_changed && c.entry.is_none());
        (c.node.unwrap(), c.state)
    };
    let (t, s) = add(None, node("Animals", ""));
    assert_eq!((s.trees, s.nodes, s.undo.as_deref()), (1, 0, Some("Add \u{201c}Animals\u{201d} to the contents")));
    let (g, _) = add(Some((t, Spot::Last)), ContentsText { slug: " insects ".into(), expanded: true, ..node(" Insects ", "") });
    // A word is looked up as a reader does it; one that nothing has stays as it is.
    p.add_redirect("emmet", RedirectTarget::Entry(a), "x").unwrap();
    let (n1, _) = add(Some((g, Spot::Last)), node("", "EMMET"));
    let (n2, _) = add(Some((g, Spot::First)), node("The bee", "bee#sting"));
    let (n3, _) = add(Some((n1, Spot::After)), node("", "wasp"));
    let (n4, s) = add(Some((g, Spot::Before)), ContentsText { entry: Some(b), ..node("", "whatever") });
    assert_eq!((s.trees, s.nodes), (1, 5));
    assert_eq!(all(None), ["Animals", " bee +", " Insects", "  The bee +", "  ant +", "  wasp ?"]);
    let v = p.contents("", Some(n1)).unwrap();
    let row = v.node.unwrap();
    assert_eq!((v.position, row.entry, row.anchor.as_deref(), row.title), (Some(4), Some(a), Some("x"), None));
    let row = p.contents("", Some(n2)).unwrap().node.unwrap();
    assert_eq!((row.entry, row.anchor.as_deref()), (Some(b), Some("sting")));
    assert_eq!(p.contents_rows(v.gen, 0, 9).unwrap(), None, "an older list");

    // Closed nodes hide what is below them, until one of those is to be shown.
    assert_eq!(lines(&p.open_contents(Some(g), false, false, None).unwrap()), ["Animals", " bee +", " Insects ..."]);
    assert_eq!(all(None).len(), 3);
    assert_eq!(all(Some(n3)).len(), 6);
    assert_eq!(lines(&p.open_contents(None, false, true, None).unwrap()), ["Animals", " bee +", " Insects ..."]);
    assert_eq!(lines(&p.open_contents(Some(t), false, true, None).unwrap()), ["Animals ..."]);
    assert_eq!(lines(&p.open_contents(None, true, true, None).unwrap()).len(), 6);
    // A filter shows nodes by what they say, with what is above them.
    let v = p.contents("INSECTS", Some(n1)).unwrap();
    assert_eq!((v.total, v.first[0].uid, v.first[0].path.as_deref(), v.position, v.node.unwrap().uid, v.nodes), (1, g, Some("Animals"), None, n1, 5));
    assert_eq!(p.contents("ant", None).unwrap().first[0].path.as_deref(), Some("Animals › Insects"));

    // One step at a time, and to a place.
    let shift = |n, s| p.shift_contents(n, s).unwrap().map(|c| (c.node, lines(&p.contents("", c.node).unwrap())));
    assert_eq!(shift(n1, Shift::Up).unwrap(), (Some(n1), ["Animals", " bee +", " Insects", "  ant +", "  The bee +", "  wasp ?"].map(String::from).to_vec()));
    assert_eq!(shift(n1, Shift::Up), None);
    assert_eq!(shift(n1, Shift::In), None);
    assert_eq!(shift(n1, Shift::Down).unwrap().1[3..], ["  The bee +", "  ant +", "  wasp ?"]);
    assert_eq!(shift(n1, Shift::In).unwrap().1[3..], ["  The bee +", "   ant +", "  wasp ?"]);
    assert_eq!(shift(n1, Shift::Out).unwrap().1[3..], ["  The bee +", "  ant +", "  wasp ?"]);
    assert_eq!(shift(n1, Shift::Out).unwrap().1[2..], [" Insects", "  The bee +", "  wasp ?", " ant +"]);
    assert_eq!(shift(n1, Shift::Out), None, "a node stays in its tree");
    assert_eq!((shift(t, Shift::In), shift(t, Shift::Down), shift(t, Shift::Out)), (None, None, None));
    let before = p.state().unwrap();
    assert_eq!(p.move_contents(n1, g, Spot::After).unwrap().state, before, "it is there already");
    assert_eq!(p.move_contents(n1, n1, Spot::After).unwrap().state, before);
    assert_eq!(p.move_contents(g, n3, Spot::Last).unwrap_err().code(), "invalid");
    let c = p.move_contents(g, n4, Spot::Before).unwrap();
    assert_eq!((c.state.undo.as_deref(), all(c.node)), (Some("Move \u{201c}Insects\u{201d} in the contents"), ["Animals", " Insects", "  The bee +", "  wasp ?", " bee +", " ant +"].map(String::from).to_vec()));

    // A word is found once something has it, and saving the node then leads it there.
    p.add("wasp").unwrap();
    assert_eq!(all(None)[3], "  wasp +");
    let c = p.set_contents(n3, &node("", "wasp")).unwrap();
    assert_eq!(c.state.undo.as_deref(), Some("Edit \u{201c}wasp\u{201d} in the contents"));
    assert!(p.contents("", Some(n3)).unwrap().node.unwrap().entry.is_some());
    assert_eq!(p.set_contents(n3, &node("", "wasp")).unwrap().state, c.state, "nothing changed");
    assert_eq!(p.set_contents(n3, &ContentsText { slug: "insects".into(), ..node("", "wasp") }).unwrap_err().code(), "invalid");
    // Nodes follow their entries.
    p.save(&Draft { headword: "hornet".into(), ..draft(&p, b) }).unwrap();
    assert_eq!(all(None)[4], " hornet +");
    p.delete(b).unwrap();
    assert_eq!(all(None)[2..5], ["  The bee x", "  wasp +", " hornet x"]);

    // Links to nodes.
    let to = |slug: &str| p.find_contents_link(slug).unwrap();
    assert_eq!(to("insects/"), Some(ContentsLink { node: g, to: None }));
    assert_eq!((to("Insects"), to("")), (None, None));
    p.set_contents(n1, &ContentsText { entry: Some(a), anchor: "#x".into(), slug: "a".into(), ..Default::default() }).unwrap();
    assert_eq!(to("a"), Some(ContentsLink { node: n1, to: Some(LinkedTo { uid: a, anchor: Some("x".into()) }) }));
    p.set_contents(n2, &ContentsText { slug: "gone".into(), ..node("x", "gone") }).unwrap();
    assert_eq!(to("gone"), Some(ContentsLink { node: n2, to: None }));

    // Undo says which node to look at, and that no entry changed.
    let seen = all(None);
    let c = p.delete_contents(g).unwrap();
    assert_eq!((c.state.undo.as_deref(), c.node, c.state.nodes), (Some("Delete \u{201c}Insects\u{201d} and 2 below it from the contents"), Some(n4), 2));
    let c = p.undo(false, &NoJob).unwrap();
    assert!(c.contents_changed && !c.entries_changed && c.node.is_some());
    assert_eq!(all(None), seen);
    let c = p.redo(false, &NoJob).unwrap();
    assert_eq!((c.contents_changed, c.node), (true, None));
    assert_eq!(p.delete_contents(n1).unwrap().node, Some(n4), "the one before it");
    assert_eq!(p.delete_contents(n4).unwrap().node, Some(t), "the one above it");
    assert_eq!(p.delete_contents(n4).unwrap_err().code(), "not-found");
    // A step that changes entries only says nothing about the trees.
    p.add("x").unwrap();
    assert!(!p.undo(false, &NoJob).unwrap().contents_changed);
}

#[test]
fn contents_trees_come_from_a_file_and_go_into_one() {
    let dir = Dir::new();
    let (p, [a, _]) = project(&dir, [("ant", "<p id=\"x\">1</p><a href=\"toc://none\">"), ("bee", "2")]);
    let file = dir.write("t.toc.json", r#"{"trees":[{"title":"A","children":[{"title":"G","children":[{"entry":"ant","anchor":"x"},{"entry":"ant","anchor":"y"},{"entry":"wasp"},{"entry":"wasp","index":1}]}]},{"title":"B","note":1,"children":[{"entry":"bee","index":3}]},{"title":"Empty"}]}"#);
    let r = p.import_contents(&file, &NoJob).unwrap();
    assert!(r.changed.contents_changed && !r.changed.entries_changed);
    assert_eq!((r.report.trees, r.report.nodes, r.changed.state.nodes, r.changed.state.undo.as_deref()), (2, 6, 6, Some("Import contents trees")));
    assert_eq!(r.report.remarks.iter().map(|r| (r.kind, r.count)).collect::<Vec<_>>(), [(RemarkKind::NotFound, 2), (RemarkKind::WrongIndex, 1), (RemarkKind::Incomplete, 1), (RemarkKind::UnknownField, 1)]);
    assert_eq!(lines(&p.contents("", None).unwrap()), ["A", " G ...", "B", " bee +"]);

    // Each line of the check leads to its node.
    let c = p.check(true, &NoJob).unwrap();
    assert_eq!((c.contents_nowhere_count, c.contents_links_count, c.contents_anchors_count), (2, 1, 1));
    assert_eq!((c.problems, c.contents_links[0].word.as_str(), c.contents_links[0].first.as_str()), (3, "none", "ant"));
    let of = |line: &str, lost| p.contents_of_line(line, lost).unwrap().map(|n| p.contents("", Some(n)).unwrap().node.unwrap());
    assert_eq!(of(&c.contents_nowhere[0], true).unwrap().word.as_deref(), Some("wasp"));
    assert_eq!(of(&c.contents_anchors[0], false).unwrap().entry, Some(a));
    assert!(of("A › nothing", true).is_none());

    // The file that is written has the same trees.
    let out = dir.join("out.toc.json");
    assert!(p.export_contents(&out).unwrap().is_empty());
    let state = p.state().unwrap();
    assert!(p.remove_contents(&NoJob).unwrap().contents_changed);
    assert_eq!((p.state().unwrap().trees, p.contents("", None).unwrap().total), (0, 0));
    assert_eq!(p.export_contents(&out).unwrap_err().code(), "invalid");
    assert_eq!(p.import_contents(&out, &NoJob).unwrap().changed.state.nodes, state.nodes);
    p.undo(false, &NoJob).unwrap();
    p.undo(false, &NoJob).unwrap();
    assert_eq!(p.state().unwrap().nodes, state.nodes);
    // Nothing changes when the file isn't one.
    let wrong = dir.write("w.toc.json", r#"{"children":[{"title":"A","slug":"x y"}]}"#);
    assert!(p.import_contents(&wrong, &NoJob).is_err() && p.import_contents(&dir.write("e.json", "{}"), &NoJob).is_err());
    assert_eq!(p.state().unwrap().nodes, state.nodes);
}

#[test]
fn templates_are_seen_before_they_are_saved() {
    let dir = Dir::new();
    let (p, [a]) = project(&dir, [("ant", "1")]);
    let t = |part: &str, text: &str| crate::TemplateText { part: part.into(), text: text.into() };
    assert_eq!(p.templates().unwrap(), ["page_head", "body_header", "body_footer", "entry_header", "entry_footer"].map(|x| t(x, "")));
    let new = t("entry_header", "<h1>{{headword}}<img src=\"/x.png\"></h1>\n");
    let path = p.preview(&draft(&p, a), Some(&new)).unwrap();
    let shown = String::from_utf8(p.serve(path.strip_prefix(&format!("/{}/", p.id())).unwrap()).body).unwrap();
    assert!(shown.contains(&format!("<h1>ant<img src=\"/{}/res/x.png\"></h1>", p.id())) && !page(&p, &draft(&p, a)).contains("<h1>"));
    assert_eq!(p.save_template(&new, "").unwrap(), new.text.trim_end());
    assert_eq!(page(&p, &draft(&p, a)), shown);
    // Somebody else changed the file.
    let file = dir.write("p/templates/entry_header.html", "<h2>");
    assert_eq!(p.save_template(&t("entry_header", "mine"), new.text.trim_end()).unwrap_err().code(), "changed-on-disk");
    assert_eq!((std::fs::read_to_string(&file).unwrap().as_str(), p.templates().unwrap()[3].text.as_str()), ("<h2>", "<h2>"));
    assert!(page(&p, &draft(&p, a)).contains("<h2>"));
    p.save_template(&t("entry_header", ""), "<h2>").unwrap();
    assert!(!file.exists());
    assert_eq!(p.save_template(&t("../x", "1"), "").unwrap_err().code(), "invalid");
}

#[test]
fn media_sources_are_added_ordered_and_removed() {
    let dir = Dir::new();
    let (p, [a]) = project(&dir, [("ant", "1")]);
    let paths = |p: &OpenProject| p.media().iter().map(|s| (s.path.clone(), s.is_zip, s.files, s.problem.is_some())).collect::<Vec<_>>();
    let s = |path: &str, is_zip, files| (path.to_owned(), is_zip, files, false);
    let get = |name: &str| {
        let r = p.serve(&format!("res/{name}"));
        (r.status == 200).then(|| String::from_utf8(r.body).unwrap())
    };
    assert_eq!(paths(&p), [s("resources", false, 0)]);
    let new = [dir.write("new/a.css", "one"), dir.write("new/b.css", "two")];
    assert_eq!(p.add_media_files("resources", &new, false).unwrap(), Vec::<String>::new());
    let other = [dir.write("other/b.css", "three"), dir.write("other/c.css", "four")];
    assert_eq!((p.add_media_files("resources", &other, false).unwrap(), get("b.css"), get("c.css")), (vec!["b.css".to_owned()], Some("two".into()), None));
    p.add_media_files("resources", &other, true).unwrap();
    let own = dir.join("p/resources/a.css");
    p.add_media_files("resources", &[own], true).unwrap();
    assert_eq!((get("a.css"), get("b.css"), paths(&p)), (Some("one".into()), Some("three".into()), vec![s("resources", false, 3)]));

    // A folder elsewhere is packed into the project; one inside it is used as it is.
    p.add_media_source(&dir.join("new"), &NoJob).unwrap();
    p.add_media_source(&dir.join("new"), &NoJob).unwrap();
    dir.write("p/extra/sub/d.css", "five");
    p.add_media_source(&dir.join("p/extra"), &NoJob).unwrap();
    assert_eq!(paths(&p), [s("resources", false, 3), s("new.zip", true, 2), s("new 2.zip", true, 2), s("extra", false, 1)]);
    assert_eq!((get("b.css"), get("sub/d.css")), (Some("three".into()), Some("five".into())));
    let f = p.media_files("B.CSS");
    assert_eq!((f.total, f.files.iter().map(|f| (f.source, f.hidden)).collect::<Vec<_>>()), (3, vec![(0, false), (1, true), (2, true)]));
    p.set_media(&["new.zip".into(), "resources".into(), "extra".into()]).unwrap();
    assert_eq!((get("b.css"), paths(&p).len(), dir.join("p/new 2.zip").is_file()), (Some("two".into()), 3, true));
    p.add_media_source(&dir.join("p/new 2.zip"), &NoJob).unwrap();
    assert_eq!(paths(&p).pop().unwrap(), s("new 2.zip", true, 2));
    for bad in ["p", "p/data", "p/extra", "p/new.zip"] {
        assert_eq!(p.add_media_source(&dir.join(bad), &NoJob).unwrap_err().code(), "invalid", "{bad}");
    }
    assert!(p.add_media_source(&dir.join("new/a.css"), &NoJob).is_err() && p.add_media_source(&dir.join("none"), &NoJob).is_err());
    assert_eq!(p.set_media(&["../x".into()]).unwrap_err().code(), "invalid");
    assert_eq!(p.add_media_files("new.zip", &new, true).unwrap_err().code(), "invalid");

    // A damaged ZIP is no reason not to open the project.
    dir.write("p/new.zip", "damaged");
    drop(p);
    let p = OpenProject::open(&dir.join("p/example.odixproj"), &NoJob).unwrap();
    assert_eq!(p.media().iter().map(|s| s.problem.is_some()).collect::<Vec<_>>(), [true, false, false, false]);
    assert!(page(&p, &draft(&p, a)).contains('1'));
}

#[test]
fn settings_change_the_list_and_the_page() {
    let dir = Dir::new();
    let (p, [a, b]) = project(&dir, [("ab", "<b>1</b>"), ("a-b", "2")]);
    let old = p.settings();
    assert_eq!((old.title.as_str(), old.author.as_str(), old.profiles.len(), old.default_profile.as_str()), ("Example", "", 2, "draft"));
    let mut s = old.clone();
    s.title = " New title ".into();
    s.languages = vec!["en".into(), " ".into()];
    s.author = "A".into();
    s.strip_chars = "-''-".into();
    s.profiles[0].fts = true;
    p.save_settings(&s, &NoJob).unwrap();
    let now = p.settings();
    assert_eq!((now.title.as_str(), now.languages.len(), now.strip_chars.as_str(), now.profiles[0].fts), ("New title", 1, "-'", true));
    // Both now have the same key.
    assert!(p.index_is_right());
    assert_eq!((heads(&p.list().first), p.find("a'b").unwrap()), (vec!["a-b", "ab"], Some(b)));
    assert_eq!(p.filter("a-b", Match::Contains, None).unwrap().unwrap().total, 2);

    for bad in [crate::Settings { title: " ".into(), ..old.clone() }, crate::Settings { file_name: "a/b".into(), ..old.clone() }, crate::Settings { default_profile: "x".into(), ..old.clone() }, crate::Settings { content: odix_core::ContentType::HtmlCompact, ..old.clone() }] {
        assert_eq!(p.save_settings(&bad, &NoJob).unwrap_err().code(), "invalid");
    }
    assert_eq!(p.settings(), now);

    p.save_settings(&crate::Settings { content: odix_core::ContentType::Text, ..now.clone() }, &NoJob).unwrap();
    assert!(page(&p, &draft(&p, a)).contains("&lt;b&gt;1") && p.state().unwrap().content == "text");
    // Changed by another program: nothing is overwritten, and it can be read again.
    let file = dir.join("p/example.odixproj");
    let text = std::fs::read_to_string(&file).unwrap().replace("New title", "Other title");
    std::fs::write(&file, text).unwrap();
    assert_eq!(p.save_settings(&now, &NoJob).unwrap_err().code(), "changed-on-disk");
    p.reload_settings(&NoJob).unwrap();
    assert_eq!((p.settings().title.as_str(), p.state().unwrap().title.as_str()), ("Other title", "Other title"));
    p.save_settings(&now, &NoJob).unwrap();
}

#[test]
fn the_check_names_what_is_wrong() {
    let dir = Dir::new();
    let (p, _) = project(&dir, [("ant", "<img src=\"/no.png\"><img src=\"/yes.png\">"), ("bee", "")]);
    p.add_media_files("resources", &[dir.write("yes.png", "x")], false).unwrap();
    let c = p.check(false, &NoJob).unwrap();
    assert_eq!((c.problems, c.entries, c.missing_media.iter().map(|m| (m.path.as_str(), m.links, m.first.as_str())).collect::<Vec<_>>()), (1, 2, vec![("no.png", 1, "ant")]));
    p.add_redirect("x", RedirectTarget::Headword("nothing".into()), "").unwrap();
    p.add_redirect("y", RedirectTarget::Headword("z".into()), "").unwrap();
    p.add_redirect("z", RedirectTarget::Headword("y".into()), "").unwrap();
    let c = p.check(false, &NoJob).unwrap();
    assert_eq!((c.problems, c.nowhere, c.nowhere_count, c.circles), (4, vec!["x \u{2192} nothing".to_owned()], 1, vec!["y \u{2192} z".to_owned(), "z \u{2192} y".to_owned()]));
    // A place that isn't in the entry is named, but is no problem.
    let to = || RedirectTarget::Headword("ant".into());
    let entry = p.find("ant").unwrap().unwrap();
    p.save(&Draft { text: "<p id=\"one\">1</p>".into(), ..draft(&p, entry) }).unwrap();
    p.add_redirect("first", to(), "one").unwrap();
    let (uid, _) = p.add_redirect("second", to(), "two").unwrap();
    let c = p.check(true, &NoJob).unwrap();
    assert_eq!((c.problems, c.missing_anchors, c.missing_anchors_count), (3, vec!["second \u{2192} ant#two".to_owned()], 1));
    assert_eq!(p.check(false, &NoJob).unwrap().missing_anchors_count, 0, "not looked for");
    p.set_redirect(uid, "second", to(), "one").unwrap();
    assert_eq!(p.check(true, &NoJob).unwrap().missing_anchors_count, 0);
}

const AS_BEFORE: ImportChoices = ImportChoices { expand_compact: false, find_shared: true, format: false, link_anchors: true };
const WHOLE: PublishChoices = PublishChoices { minify: false, media: true };

#[test]
fn what_is_imported_and_published_can_be_chosen() {
    let dir = Dir::new();
    let texts = ["ant", "bee"].map(|w| format!("{w}\n<div><p>{w}</p><p>an {w}</p></div>\n</>\n")).concat();
    let src = [dir.write("words.txt", &texts)];
    let studio = Studio::default();
    let import = |to: &str, choices| {
        let r = studio.import(&src, &dir.join(to), choices, false, &NoJob).unwrap();
        studio.project(r.project).unwrap()
    };
    let first = |p: &OpenProject| {
        let uid = p.list().first[0].0;
        p.entry(uid).unwrap().unwrap().text
    };
    assert_eq!(first(&import("a", AS_BEFORE)), "ant</p><p>an ant");
    assert_eq!(first(&import("b", ImportChoices { find_shared: false, ..AS_BEFORE })), "<div><p>ant</p><p>an ant</p></div>");
    let p = import("c", ImportChoices { find_shared: false, format: true, ..AS_BEFORE });
    assert_eq!(first(&p), "<div>\n  <p>ant</p>\n  <p>an ant</p>\n</div>");

    dir.write("c/resources/a.css", "p { white-space: pre-line }");
    std::fs::create_dir(dir.join("out")).unwrap();
    let c = p.prepare_publish(None, PublishChoices { minify: true, media: false }, &NoJob).unwrap();
    assert_eq!((c.no_media, c.media_reused, c.not_minified, c.keeps_space.as_slice()), (true, false, false, &["a.css".to_owned()][..]));
    let folder = p.publish(&dir.join("out"), "2026-12-30", &NoJob).unwrap();
    assert_eq!(std::fs::read_dir(&folder).unwrap().count(), 1);
    let o = odix_core::Odix::open(Path::new(&folder).join("words.odix")).unwrap();
    assert_eq!(o.entry_raw(0).unwrap(), b"<div>\n<p>ant</p>\n<p>an ant</p>\n</div>");
    let c = p.prepare_publish(None, WHOLE, &NoJob).unwrap();
    assert!(!c.no_media && c.build.zip.is_some() && c.keeps_space.is_empty());
}

#[test]
fn what_was_checked_is_published() {
    let dir = Dir::new();
    let (p, _) = project(&dir, [("ant", "<img src=\"/no.png\"><a href=\"entry://wasp\">w</a>"), ("bee", "")]);
    std::fs::create_dir(dir.join("out")).unwrap();
    let names = || std::fs::read_dir(dir.join("out")).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect::<Vec<_>>();
    assert_eq!(p.publish(&dir.join("out"), "2026-12-29", &NoJob).unwrap_err().code(), "invalid", "nothing was prepared");
    let c = p.prepare_publish(Some("draft".into()), WHOLE, &NoJob).unwrap();
    assert_eq!((c.check.problems, c.check.dead_links_count, c.check.dead_links[0].word.as_str()), (1, 1, "wasp"));
    assert_eq!((c.unset, c.draft, c.needs_review, c.no_full_text), (vec!["author".to_owned(), "licence".into(), "languages".into()], 0, 0, true));
    assert!(names().is_empty() && p.published_folder().is_err());
    // What is edited now isn't in it.
    p.add("cat").unwrap();
    let folder = p.publish(&dir.join("out"), "2026-12-29", &NoJob).unwrap();
    assert_eq!((names(), p.published_folder().unwrap().display().to_string()), (vec!["example 2026-12-29".to_owned()], folder.clone()));
    assert_eq!(odix_core::Odix::open(Path::new(&folder).join("example.odix")).unwrap().header.entry_count, 2);
    assert!(p.publish(&dir.join("out"), "2026-12-29", &NoJob).is_err(), "once for each check");
    // Another build of the profile takes its place before it is published.
    p.prepare_publish(Some("draft".into()), WHOLE, &NoJob).unwrap();
    p.build(Some("draft".into()), &NoJob).unwrap();
    assert_eq!(p.publish(&dir.join("out"), "2026-12-29", &NoJob).unwrap_err().code(), "build-gone");
    std::fs::remove_dir_all(&folder).unwrap();
    assert!(p.published_folder().is_err() && names().is_empty());
}

#[test]
fn a_project_uses_part_of_a_library_and_makes_it_its_own() {
    let dir = Dir::new();
    let (p, _) = project(&dir, [("ant", "<img src=\"img/a.png\">")]);
    let lib = odix_project::library::create(&dir.join("shared"), "Shared").unwrap();
    let id = lib.get().library_id;
    for (name, text) in [("style.css", "shared"), ("secret.css", "secret"), ("img/a.png", "a"), ("img/sub/b.png", "b")] {
        dir.write(&format!("shared/resources/{name}"), text);
    }
    dir.write("shared/private.txt", "private");
    dir.write("p/resources/style.css", "own");
    let get = |name: &str| {
        let r = p.serve(&format!("res/{name}"));
        (r.status == 200).then(|| String::from_utf8(r.body).unwrap())
    };
    let some = |s: &str| Some(s.to_owned());
    p.add_library(&lib.path).unwrap();
    assert_eq!(p.add_library(&lib.path).unwrap_err().code(), "invalid", "twice");
    let link = "../shared/shared.odixlib";
    let row = |p: &OpenProject| p.media().into_iter().find(|s| s.path == link).unwrap();
    let use_of = |p: &OpenProject| row(p).library.unwrap();
    assert_eq!((row(&p).files, row(&p).problem, use_of(&p).name, use_of(&p).files, use_of(&p).only), (4, None, some("Shared"), 4, None));
    assert_eq!((get("style.css"), get("img/a.png"), get("secret.css")), (some("own"), some("a"), some("secret")));

    // Only a part of it, and never what is beside its media.
    let level = |folder: &str| p.library_folder(id, folder).unwrap().entries.into_iter().map(|e| (e.path, e.files)).collect::<Vec<_>>();
    assert_eq!(level(""), [("img/".to_owned(), 2), ("secret.css".into(), 1), ("style.css".into(), 1)]);
    assert_eq!(level("img/"), [("img/sub/".to_owned(), 1), ("img/a.png".into(), 1)]);
    p.set_library_files(id, Some(vec!["img/".into(), "style.css".into(), "gone/".into()])).unwrap();
    assert_eq!((row(&p).files, use_of(&p).nothing), (3, vec!["gone/".to_owned()]));
    for bad in ["secret.css", "img/../secret.css", "img/..%2fsecret.css", "../private.txt", "private.txt", "../shared.odixlib"] {
        assert_eq!(get(bad), None, "{bad}");
    }
    assert_eq!((get("img/sub/b.png"), p.media_files("css").files.iter().map(|f| (f.path.as_str(), f.source, f.hidden)).collect::<Vec<_>>()), (some("b"), vec![("style.css", 0, false), ("style.css", 1, true)]));
    assert_eq!(p.set_library_files(id, Some(vec![])).unwrap_err().code(), "invalid");
    assert_eq!(p.add_media_files(link, std::slice::from_ref(&lib.path), true).unwrap_err().code(), "invalid", "not from here");
    assert_eq!(p.media_folder(link).unwrap().canonicalize().unwrap(), dir.join("shared").canonicalize().unwrap());
    p.set_media(&[link.into(), "resources".into()]).unwrap();
    assert_eq!(get("style.css"), some("shared"));

    // Moved: the project opens and says so, and finds it again.
    std::fs::rename(dir.join("shared"), dir.join("moved")).unwrap();
    drop(p);
    let p = OpenProject::open(&dir.join("p/example.odixproj"), &NoJob).unwrap();
    assert!(row(&p).problem.unwrap().contains("there is no such file") && use_of(&p).name.is_none() && use_of(&p).nothing.is_empty());
    assert_eq!((p.check(false, &NoJob).unwrap().library_problems.len(), p.media_folder(link).unwrap_err().code()), (1, "library"));
    assert!(!dir.join("shared").exists());
    let other = odix_project::library::create(&dir.join("other"), "Other").unwrap();
    assert_eq!(p.locate_library(id, &other.path).unwrap_err().code(), "invalid");
    p.locate_library(id, &dir.join("moved/shared.odixlib")).unwrap();
    assert!(p.media()[0].problem.is_none());

    // Its own copy takes the library's place and makes the same files.
    let build = |p: &OpenProject| {
        let odix = PathBuf::from(p.build(Some("draft".into()), &NoJob).unwrap().odix);
        (std::fs::read(&odix).unwrap(), std::fs::read(odix.with_file_name("example.res.zip")).unwrap())
    };
    let before = build(&p);
    let cancel = Cancel::default();
    cancel.cancel();
    assert_eq!(p.own_copy(id, &Reporter::new(cancel, |_| {})).unwrap_err().code(), "cancelled");
    assert!(!dir.join("p/packages").exists());
    p.own_copy(id, &NoJob).unwrap();
    let m = p.media();
    assert_eq!((m[0].path.as_str(), m[0].files, m[0].library.is_none(), m[1].path.as_str()), ("packages/Shared.zip", 3, true, "resources"));
    std::fs::remove_dir_all(dir.join("moved")).unwrap();
    assert_eq!(build(&p), before);
    assert_eq!(p.own_copy(id, &NoJob).unwrap_err().code(), "invalid");
    assert!(!std::fs::read_to_string(dir.join("p/example.odixproj")).unwrap().contains("\"library\""));
}

#[test]
fn a_library_has_a_page_in_the_solution() {
    let dir = Dir::new();
    let studio = Studio::default();
    let first = studio.create_project(&dir.join("first"), "First", false).unwrap().project;
    assert_eq!(studio.create_library(&dir.join("shared"), "Shared").unwrap_err().code(), "invalid", "no Solution to put it in");
    assert!(!dir.join("shared").exists());
    studio.save_solution(&dir.join("all")).unwrap();
    let second = studio.create_project(&dir.join("second"), "Second", true).unwrap().project;
    let new = studio.create_library(&dir.join("shared"), " Shared ").unwrap();
    let id = new.project;
    let item = new.solution.projects.last().unwrap();
    assert_eq!((item.id, item.library, item.title.as_str(), item.build_all, item.open, item.problem.as_ref()), (id, true, "Shared", false, false, None));
    let path = PathBuf::from(&item.path);

    // Files go into it here, and reach every project that uses it.
    let css = [dir.write("new/style.css", "one")];
    assert!(studio.library(id).unwrap().used_by.is_empty());
    studio.project(second).unwrap().add_library(&path).unwrap();
    assert_eq!(studio.add_library_files(id, "resources", &css, false).unwrap(), Vec::<String>::new());
    let v = studio.library(id).unwrap();
    assert_eq!((v.name.as_str(), v.sources[0].path.as_str(), v.sources[0].files, v.used_by), ("Shared", "resources", 1, vec![second]));
    assert_eq!((studio.library_files(id, "").total, studio.library_files(id, "x").total), (1, 0));
    let get = || String::from_utf8(studio.serve(&format!("/{second}/res/style.css")).body).unwrap();
    assert_eq!(get(), "one");
    dir.write("new/style.css", "two");
    assert_eq!(studio.add_library_files(id, "resources", &css, false).unwrap(), ["style.css"]);
    studio.add_library_files(id, "resources", &css, true).unwrap();
    assert_eq!(get(), "two");

    // It is no project: not opened, not built, not mixed up with one.
    assert_eq!(studio.open_member(id, &NoJob).unwrap_err().code(), "invalid");
    assert_eq!(studio.library(first).unwrap_err().code(), "invalid");
    assert!(studio.library_source(id, "..").is_err() && studio.library_source(id, "none").is_err());
    let v = studio.set_build_all("draft", false, &[(id, true)]).unwrap();
    assert!(!v.projects.iter().find(|p| p.id == id).unwrap().build_all);
    for p in [first, second] {
        studio.project(p).unwrap().add("ant").unwrap();
    }
    let steps = studio.build_all(&NoJob, &|_| {}).unwrap();
    assert_eq!(steps.iter().map(|s| (s.project, s.state)).collect::<Vec<_>>(), [(first, StepState::Built), (second, StepState::Built)], "{steps:?}");
    studio.set_build_all("draft", false, &[(first, false), (second, false)]).unwrap();
    assert_eq!(studio.build_all(&NoJob, &|_| {}).unwrap_err().code(), "invalid", "a library alone is nothing to build");

    std::fs::rename(dir.join("shared"), dir.join("moved")).unwrap();
    let item = |v: crate::SolutionView| v.projects.into_iter().find(|p| p.id == id).unwrap();
    let i = item(studio.solution().unwrap());
    assert!(i.missing && i.library && i.problem.unwrap().contains("library"));
    assert_eq!(studio.library(id).unwrap_err().code(), "invalid");
    assert!(item(studio.locate_project(id, &dir.join("moved/shared.odixlib")).unwrap()).problem.is_none());
    // Taken off the list, it stays on the disk and in the project that uses it.
    studio.remove_project(id).unwrap();
    assert!(dir.join("moved/resources/style.css").is_file());
    assert!(studio.project(second).unwrap().media()[1].library.is_some());
}

/// MDict source text with a stylesheet that every entry loads.
fn source(entries: &[(&str, &str)]) -> String {
    entries.iter().map(|(k, t)| if t.starts_with("@@@") { format!("{k}\n{t}\n</>\n") } else { format!("{k}\n<link rel=\"stylesheet\" href=\"s.css\"><p>{t}</p>\n</>\n") }).collect()
}

/// A project made from `v1.txt`, open in a Solution of its own.
fn imported(dir: &Dir, entries: &[(&str, &str)]) -> (Studio, Arc<OpenProject>) {
    dir.write("v1.txt", source(entries));
    dir.write("s.css", "p{}");
    let studio = Studio::default();
    let r = studio.import(&[dir.join("v1.txt")], &dir.join("p"), AS_BEFORE, false, &NoJob).unwrap();
    let p = studio.project(r.project).unwrap();
    (studio, p)
}

fn words(l: &ComparedList) -> Vec<(&str, Choice)> {
    l.first.iter().map(|r| (r.word.as_str(), r.choice)).collect()
}

fn groups(v: &ComparisonView) -> Vec<(bool, Group, usize, usize)> {
    v.choices.groups.iter().map(|g| (g.redirects, g.group, g.total, g.chosen)).collect()
}

fn find(p: &OpenProject, word: &str) -> Uuid {
    p.find(word).unwrap().unwrap()
}

#[test]
fn anchors_of_redirects_are_kept_or_left_out() {
    let dir = Dir::new();
    let text = |part: &str| format!("ant\n<p id=\"a\">1</p><p id=\"b\">2</p>\n</>\nemmet\n@@@LINK=ant#{part}\n</>\n");
    let src = [dir.write("v1.txt", text("a"))];
    let newer = [dir.write("v2.txt", text("b"))];
    let studio = Studio::default();
    let import = |to: &str, link_anchors| {
        let r = studio.import(&src, &dir.join(to), ImportChoices { link_anchors, ..AS_BEFORE }, false, &NoJob).unwrap();
        studio.project(r.project).unwrap()
    };
    let row = |p: &OpenProject| p.redirects("", None).unwrap().first.remove(0);
    let shown = |p: &OpenProject| (row(p).target, row(p).anchor);
    let without = import("p", false);
    assert_eq!(shown(&without), ("ant".to_owned(), None));
    assert_eq!(groups(&without.compare(newer.to_vec(), SourceRelation::Newer { import: 1 }, &NoJob).unwrap()), [(false, Group::Same, 1, 0)]);
    drop(without);
    let p = import("q", true);
    assert_eq!(shown(&p), ("ant".to_owned(), Some("a".to_owned())));
    // Another key leaves the place alone, and a comparison names both places.
    p.set_redirect(row(&p).uid, "emmets", RedirectTarget::Headword("ant".into()), "a").unwrap();
    assert_eq!(row(&p).anchor.as_deref(), Some("a"));
    p.set_redirect(row(&p).uid, "emmet", RedirectTarget::Headword("ant".into()), "a").unwrap();
    let v = p.compare(newer.to_vec(), SourceRelation::Newer { import: 1 }, &NoJob).unwrap();
    assert_eq!(groups(&v), [(false, Group::Same, 1, 0), (true, Group::Conflict, 1, 0)]);
    let l = p.compared(true, Group::Conflict, "", Match::Contains).unwrap();
    assert_eq!((l.first[0].target.as_deref(), l.first[0].here.as_deref()), (Some("ant#b"), Some("ant#a")));
}

#[test]
fn a_newer_version_is_compared_chosen_and_imported() {
    use Choice::{Beside, Keep, Take};
    let dir = Dir::new();
    let (_studio, p) = imported(&dir, &[("ant", "one"), ("bee", "two"), ("cat", "three"), ("dog", "four"), ("emu", "five"), ("ants", "@@@LINK=ant")]);
    for w in ["bee", "dog"] {
        p.save(&Draft { text: format!("<p>my {w}</p>"), ..draft(&p, find(&p, w)) }).unwrap();
    }
    p.delete(find(&p, "emu")).unwrap();
    dir.write("new/v1.txt", source(&[("ant", "1"), ("bee", "2"), ("dog", "4"), ("emu", "5"), ("yak", "6"), ("Zebu", "7"), ("ants", "@@@LINK=bee"), ("yaks", "@@@LINK=yak")]));
    dir.write("new/s.css", "p{color:red}");
    dir.write("new/x.css", "x");
    let files = vec![dir.join("new/v1.txt")];

    let look = p.look_at_source(&files).unwrap();
    assert_eq!((look.own, look.imports.len(), look.newer), (false, 1, Some(1)));
    let v = p.compare(files, SourceRelation::Newer { import: 1 }, &NoJob).unwrap();
    assert_eq!(groups(&v), [(false, Group::Conflict, 2, 0), (false, Group::ChangedInSource, 1, 1), (false, Group::New, 2, 2), (false, Group::DeletedHere, 1, 0), (false, Group::Gone, 1, 0), (true, Group::Conflict, 1, 0), (true, Group::New, 1, 1)]);
    let m = v.media.as_ref().unwrap();
    assert_eq!((v.files[0].as_str(), v.follows.as_ref().unwrap().number, m.replaced.first.as_slice(), m.added.total), ("v1.txt", 1, &["s.css".to_owned()][..], 1), "{m:?}");
    assert_eq!((v.same_redirects, v.other_redirects), (0, 0), "the only one is a conflict");
    let o = v.choices.outcome;
    assert_eq!((o.added, o.changed, o.deleted, o.redirects_added, o.media, v.choices.writes), (2, 1, 0, 1, 2, true));

    // Lists, their filter and their rows.
    let list = |redirects, group, query: &str| p.compared(redirects, group, query, Match::Starts).unwrap();
    let new = list(false, Group::New, "");
    assert_eq!(words(&new), [("yak", Take), ("Zebu", Take)]);
    assert_eq!(words(&list(false, Group::New, "ZE")), [("Zebu", Take)]);
    assert_eq!(p.compared(false, Group::New, "(", Match::Regex).unwrap_err().code(), "invalid");
    assert_eq!(p.compared_rows(new.gen, 0, 9), None, "an older list");
    let r = list(true, Group::Conflict, "");
    assert_eq!((r.first[0].word.as_str(), r.first[0].target.as_deref(), r.first[0].here.as_deref()), ("ants", Some("bee"), Some("ant")));
    assert_eq!(p.compared_texts(r.gen, 0).unwrap(), None);

    // Both texts, and the page the source's would be.
    let c = list(false, Group::Conflict, "");
    assert_eq!((words(&c), c.first[0].reason.as_deref()), (vec![("bee", Keep), ("dog", Keep)], Some("both-changed")));
    let t = p.compared_texts(c.gen, 0).unwrap().unwrap();
    assert_eq!((t.headword.as_str(), t.entry, t.mine.as_deref(), t.theirs.as_deref()), ("bee", Some(find(&p, "bee")), Some("<p>my bee</p>"), Some("2")));
    let path = p.compared_preview(c.gen, 0).unwrap().unwrap();
    let page = String::from_utf8(p.serve(path.strip_prefix(&format!("/{}/", p.id())).unwrap()).body).unwrap();
    assert!(page.contains("<p>2</p>") && page.contains("s.css") && !page.contains("my bee"));

    // Choices: for one, for several, and only where they are allowed.
    let r = p.choose(c.gen, &[(1, 1)], Beside).unwrap().unwrap();
    assert_eq!((words(&r.list), r.choices.outcome.added), (vec![("bee", Keep), ("dog", Beside)], 3));
    assert_eq!(p.choose(c.gen, &[(0, 0)], Take).unwrap(), None, "the list has a new number");
    let r = p.choose(list(false, Group::New, "").gen, &[(0, 99)], Keep).unwrap().unwrap();
    assert_eq!(words(&r.list), [("yak", Keep), ("Zebu", Keep)]);
    let r = p.choose(r.list.gen, &[(1, 1)], Beside).unwrap().unwrap();
    assert_eq!(words(&r.list), [("yak", Keep), ("Zebu", Keep)], "nothing to put it beside");
    p.choose(r.list.gen, &[(1, 1), (0, 0)], Take).unwrap().unwrap();
    let r = p.choose(list(false, Group::Gone, "").gen, &[(0, 0)], Take).unwrap().unwrap();
    assert_eq!((words(&r.list), r.choices.outcome.deleted), (vec![("cat", Choice::Delete)], 1), "the source has nothing");
    let r = p.choose(list(true, Group::Conflict, "").gen, &[(0, 0)], Take).unwrap().unwrap();
    assert_eq!(r.choices.outcome.redirects_changed, 1);

    // The author goes on meanwhile. The import notices, compares again and keeps what still fits.
    p.save(&Draft { text: "<p>my ant</p>".into(), ..draft(&p, find(&p, "ant")) }).unwrap();
    let before = p.state().unwrap();
    let r = p.import_compared(true, false, &NoJob).unwrap();
    let again = r.again.unwrap();
    assert!(r.done.is_none() && p.state().unwrap() == before && again.revision == before.revision);
    assert_eq!(groups(&again), [(false, Group::Conflict, 3, 1), (false, Group::New, 2, 2), (false, Group::DeletedHere, 1, 0), (false, Group::Gone, 1, 1), (true, Group::Conflict, 1, 1), (true, Group::New, 1, 1)]);

    let cancel = Cancel::default();
    cancel.cancel();
    assert_eq!(p.import_compared(true, true, &Reporter::new(cancel, |_| {})).unwrap_err().code(), "cancelled");
    assert_eq!(p.state().unwrap(), before);
    let done = p.import_compared(true, true, &NoJob).unwrap().done.unwrap();
    assert_eq!((done, p.index_is_right()), (again.choices.outcome, true));
    assert_eq!(heads(&p.list().first), ["ant", "bee", "dog", "dog", "yak", "Zebu"]);
    assert_eq!((draft(&p, find(&p, "ant")).text.as_str(), draft(&p, find(&p, "yak")).status), ("<p>my ant</p>", Status::NeedsReview));
    assert_eq!(p.compared(false, Group::New, "", Match::Starts).unwrap_err().code(), "invalid", "it is over");
    let packages = || p.media().iter().map(|s| s.path.clone()).collect::<Vec<_>>();
    assert_eq!(packages(), ["resources", "packages/v1.zip", "packages/v1.res.zip"]);

    // Undoing says that the media stay.
    let u = p.undo(false, &NoJob).unwrap();
    assert_eq!((u.media_left.as_deref(), heads(&u.list.first)), (Some("packages/v1.zip"), vec!["ant", "bee", "cat", "dog"]));
    assert_eq!(p.redo(false, &NoJob).unwrap().media_left, None);
    p.set_media(&["resources".into(), "packages/v1.res.zip".into()]).unwrap();
    assert_eq!(p.undo(false, &NoJob).unwrap().media_left, None);
    assert!(p.index_is_right());
}

#[test]
fn a_part_of_another_dictionary_and_large_steps() {
    let dir = Dir::new();
    let (_studio, p) = imported(&dir, &[("ant", "one"), ("bee", "two")]);
    let other: Vec<(String, String)> = (0..1500).map(|n| (format!("w{n:04}"), format!("{n}"))).collect();
    dir.write("o.txt", source(&other.iter().map(|(k, t)| (k.as_str(), t.as_str())).collect::<Vec<_>>()));
    dir.write("o.css", "o");
    let files = vec![dir.join("o.txt")];
    assert_eq!(p.look_at_source(&files).unwrap().newer, None);
    let v = p.compare(files.clone(), SourceRelation::Other { cut_markup: true }, &NoJob).unwrap();
    assert_eq!((groups(&v), v.choices.outcome.added), (vec![(false, Group::New, 1500, 1500)], 1500));
    // All are left out, then what the filter shows is taken.
    let all = p.compared(false, Group::New, "", Match::Starts).unwrap();
    p.choose(all.gen, &[(0, all.total - 1)], Choice::Keep).unwrap().unwrap();
    let some = p.compared(false, Group::New, "7$|^w00", Match::Regex).unwrap();
    let r = p.choose(some.gen, &[(0, some.total - 1)], Choice::Take).unwrap().unwrap();
    assert_eq!((r.choices.outcome.added, r.list.total), (some.total, 240));
    let done = p.import_compared(false, false, &NoJob).unwrap().done.unwrap();
    assert_eq!((done.added, done.media, p.list().total), (240, 0, 242));

    // A step of more entries than are looked up one by one.
    p.compare(files, SourceRelation::Other { cut_markup: false }, &NoJob).unwrap();
    assert_eq!(p.import_compared(true, false, &NoJob).unwrap().done.unwrap().added, 1500);
    let cancel = Cancel::default();
    cancel.cancel();
    assert_eq!(p.undo(false, &Reporter::new(cancel, |_| {})).unwrap_err().code(), "cancelled");
    assert_eq!(p.list().total, 1742);
    p.filter("w00", Match::Starts, None).unwrap();
    let u = p.undo(false, &NoJob).unwrap();
    assert!(u.entries_changed && u.entry.is_none() && u.list.total == 100 && u.state.entries == 242 && p.index_is_right());
    let r = p.redo(false, &NoJob).unwrap();
    assert!(r.entry.is_some() && r.list.total == 200 && r.state.entries == 1742 && p.index_is_right());
}

#[test]
fn a_patch_and_a_comparison_given_up() {
    let dir = Dir::new();
    let (studio, p) = imported(&dir, &[("ant", "one"), ("bee", "two")]);
    let patch = dir.write("edits.jsonl", "{\"op\": \"delete\", \"headword\": \"ant\", \"index\": 0}\n{\"op\": \"add\", \"headword\": \"cat\", \"html\": \"new\"}\n{\"op\": \"unlink\", \"key\": \"none\"}\n");
    assert!(p.look_at_source(std::slice::from_ref(&patch)).unwrap().own);
    let v = p.compare(vec![patch.clone()], SourceRelation::Own, &NoJob).unwrap();
    assert_eq!((v.relation, v.media, v.not_found.total), (SourceRelation::Own, None, 1));
    let c = p.compared(false, Group::Conflict, "", Match::Starts).unwrap();
    assert_eq!(c.first[0].allowed, [Choice::Keep, Choice::Delete]);
    let t = p.compared_texts(c.gen, 0).unwrap().unwrap();
    assert_eq!((t.mine.is_some(), t.theirs, p.compared_preview(c.gen, 0).unwrap()), (true, None, None));
    p.choose(c.gen, &[(0, 0)], Choice::Take).unwrap().unwrap();
    let work = || std::fs::read_dir(dir.join("p/.work")).unwrap().filter(|f| f.as_ref().unwrap().file_name().to_string_lossy().starts_with("compare-")).count();
    assert_eq!(work(), 1);
    p.end_comparison();
    assert_eq!(work(), 0, "its texts are deleted");
    assert_eq!(p.compare_again(&NoJob).unwrap_err().code(), "invalid");
    p.compare(vec![patch], SourceRelation::Own, &NoJob).unwrap();
    // Closing the project gives it up as well.
    drop(p);
    studio.close();
    assert_eq!(work(), 0);
    // What doesn't fit is refused before anything is compared.
    let (dir2, broken) = (Dir::new(), dir.write("broken.mdx", "no dictionary"));
    let (_studio, p) = imported(&dir2, &[("ant", "one")]);
    assert!(p.look_at_source(&[broken]).is_err());
}

fn rows(gen: u64, ranges: &[(usize, usize)]) -> Rows {
    Rows { gen, ranges: ranges.to_vec() }
}

fn look(find: &str, with: &str) -> Search {
    Search { find: find.into(), with: with.into(), regex: false, match_case: false, headwords: false, only: None }
}

#[test]
fn several_rows_get_a_status_or_are_deleted() {
    let dir = Dir::new();
    let (p, [ant, _, _, dog, emu]) = project(&dir, [("ant", ""), ("bee", ""), ("cat", ""), ("dog", ""), ("emu", "")]);
    let gen = p.list().gen;
    let c = p.set_status_of(&rows(gen, &[(3, 3), (0, 1)]), Status::Done, Some(dog), &NoJob).unwrap().unwrap();
    assert_eq!((c.state.undo.as_deref(), c.entry.unwrap().status, c.position), (Some("Status of 3 entries"), Status::Done, Some(3)));
    assert_eq!(c.list.first.iter().map(|r| r.2).collect::<Vec<_>>(), [Status::Done, Status::Done, Status::None, Status::Done, Status::None]);
    assert!(p.index_is_right());
    // The rows of an older list may be others now.
    assert_eq!(p.delete_of(&rows(gen, &[(0, 0)]), None, &NoJob).unwrap(), None);
    // Of a filtered list, and what is behind its end doesn't count.
    let v = p.filter("", Match::Starts, Some(Status::Done)).unwrap().unwrap();
    let c = p.delete_of(&rows(v.gen, &[(1, 900)]), Some(dog), &NoJob).unwrap().unwrap();
    assert_eq!((heads(&c.list.first), c.entry.unwrap().uid, c.state.entries, c.state.undo.as_deref()), (vec!["ant"], ant, 3, Some("Delete 2 entries")));
    let v = p.filter("", Match::Starts, None).unwrap().unwrap();
    assert_eq!(heads(&v.first), ["ant", "cat", "emu"]);
    let c = p.delete_of(&rows(v.gen, &[(0, 0)]), None, &NoJob).unwrap().unwrap();
    assert_eq!(c.entry.unwrap().headword, "cat");
    let c = p.delete_of(&rows(c.list.gen, &[(0, 0)]), Some(emu), &NoJob).unwrap().unwrap();
    assert_eq!(c.entry.unwrap().uid, emu);
    p.undo(false, &NoJob).unwrap();
    assert_eq!(p.undo(false, &NoJob).unwrap().state.entries, 3);
    assert_eq!(p.undo(false, &NoJob).unwrap().state.entries, 5);
    assert!(p.index_is_right());
}

#[test]
fn what_is_found_is_chosen_from_and_replaced() {
    let dir = Dir::new();
    let (p, [ant, bee, cat, dog]) = project(&dir, [("ant", "red red"), ("bee", "Red"), ("cat", "blue"), ("dog", "red")]);
    let v = p.search(look("red", "green"), &NoJob).unwrap().unwrap();
    assert_eq!((v.total, v.chosen, v.times, v.unfit), (3, 3, 4, 0));
    assert_eq!(v.first.iter().map(|r| (r.entry, r.times, r.on)).collect::<Vec<_>>(), [(ant, 2, true), (bee, 1, true), (dog, 1, true)]);
    let t = p.found_texts(v.gen, 0).unwrap().unwrap();
    assert_eq!((t.before.as_str(), t.after.as_str()), ("red red", "green green"));
    let c = p.choose_found(v.gen, &[(1, 1)], false).unwrap().unwrap();
    assert_eq!((c.chosen, c.times, c.first[1].on), (2, 3, false));
    assert_eq!((p.choose_found(v.gen, &[(1, 1)], true).unwrap(), p.found_rows(v.gen, 0, 9), p.found_texts(v.gen, 0).unwrap()), (None, None, None), "an older list");

    // An entry was edited meanwhile: nothing is written, and it is searched again.
    p.save(&Draft { text: "red red red".into(), ..draft(&p, dog) }).unwrap();
    p.save(&Draft { text: "red".into(), ..draft(&p, cat) }).unwrap();
    let revision = p.state().unwrap().revision;
    let r = p.replace_found(false, None, &NoJob).unwrap();
    let again = r.again.unwrap();
    assert!(r.done.is_none() && p.state().unwrap().revision == revision && again.revision == revision);
    assert_eq!(again.first.iter().map(|r| (r.entry, r.times, r.on)).collect::<Vec<_>>(), [(ant, 2, true), (bee, 1, false), (cat, 1, true), (dog, 3, true)]);
    let cancel = Cancel::default();
    cancel.cancel();
    assert_eq!(p.replace_found(false, None, &Reporter::new(cancel, |_| {})).unwrap_err().code(), "cancelled");
    let done = p.replace_found(false, Some(dog), &NoJob).unwrap().done.unwrap();
    assert_eq!((done.entries, done.times, done.changed.entry.unwrap().text.as_str(), done.changed.state.undo.as_deref()), (3, 6, "green green green", Some("Replace in 3 entries")));
    assert_eq!((draft(&p, bee).text.as_str(), p.replace_found(false, None, &NoJob).unwrap_err().code()), ("Red", "invalid"), "it is over");
    p.undo(false, &NoJob).unwrap();
    assert_eq!(draft(&p, ant).text, "red red");

    // Only what the list shows, or what is selected in it.
    let l = p.filter("a", Match::Contains, None).unwrap().unwrap();
    let v = p.search(Search { only: Some(rows(l.gen, &[(0, l.total - 1)])), ..look("red", "") }, &NoJob).unwrap().unwrap();
    assert_eq!(v.first.iter().map(|r| r.entry).collect::<Vec<_>>(), [ant, cat]);
    assert_eq!(p.search(Search { only: Some(rows(l.gen - 1, &[(0, 0)])), ..look("red", "") }, &NoJob).unwrap(), None);
    assert_eq!(p.search(Search { regex: true, ..look("(", "") }, &NoJob).unwrap_err().code(), "invalid");
    assert_eq!(p.found_rows(v.gen, 1, 1).unwrap()[0].entry, cat);
}

#[test]
fn headwords_are_renamed_with_their_links() {
    let dir = Dir::new();
    let (p, [ant, _, bee, _]) = project(&dir, [("ant (x)", "<a href=\"entry://bee (x)\">b</a>"), ("(x)", ""), ("bee (x)", "<a href=\"entry://ant (x)\">a</a>"), ("bee", "")]);
    p.add_redirect("emmet", RedirectTarget::Headword("ant (x)".into()), "").unwrap();
    let search = Search { headwords: true, regex: true, ..look(r" ?\(x\)$", "") };
    let v = p.search(search.clone(), &NoJob).unwrap().unwrap();
    assert_eq!((v.total, v.unfit, v.first.iter().map(|r| r.new.clone().unwrap()).collect::<Vec<_>>()), (2, 1, vec!["ant".into(), "bee".into()]));
    // One was renamed since.
    p.save(&Draft { headword: "wasp (x)".into(), ..draft(&p, bee) }).unwrap();
    let again = p.replace_found(true, None, &NoJob).unwrap().again.unwrap();
    assert_eq!(again.first[1].new.as_deref(), Some("wasp"));
    let done = p.replace_found(true, Some(bee), &NoJob).unwrap().done.unwrap();
    assert_eq!((done.entries, done.links, done.redirects, done.changed.entry.unwrap().text.as_str()), (2, 1, 1, "<a href=\"entry://ant\">a</a>"));
    assert_eq!((heads(&p.list().first), p.index_is_right()), (vec!["(x)", "ant", "bee", "wasp"], true));

    // The link that nothing answered since the entry was renamed.
    let l = p.links_to("BEE (x)", &NoJob).unwrap();
    assert_eq!((l.links, l.first, l.entries, l.is_redirect), (1, vec!["ant".to_owned()], 0, false));
    let done = p.relink("bee (x)", "wasp", Some(ant), &NoJob).unwrap();
    assert_eq!((done.links, done.changed.entry.unwrap().text.as_str(), done.changed.state.undo.as_deref()), (1, "<a href=\"entry://wasp\">b</a>", Some("Links to \u{201c}wasp\u{201d}")));

    // One entry, or all that have the headword.
    let done = p.rename(ant, "wasp", false, false, &NoJob).unwrap();
    assert_eq!((done.entries, done.links, done.changed.entry.unwrap().siblings), (1, 0, vec![bee, ant]));
    let done = p.rename(ant, "fly", true, true, &NoJob).unwrap();
    assert_eq!((done.entries, done.links, done.changed.state.undo.as_deref()), (2, 1, Some("Rename \u{201c}wasp\u{201d}")));
    assert_eq!((heads(&p.list().first), draft(&p, ant).text.as_str(), p.index_is_right()), (vec!["(x)", "bee", "fly", "fly"], "<a href=\"entry://fly\">b</a>", true));
    for _ in 0..5 {
        p.undo(false, &NoJob).unwrap();
    }
    assert_eq!((heads(&p.list().first), p.index_is_right()), (vec!["(x)", "ant (x)", "bee", "bee (x)"], true));
}

#[test]
fn large_changes_read_the_list_again() {
    let dir = Dir::new();
    let mut p = Project::create(&dir.join("p"), Manifest::new("example", "Example")).unwrap();
    let edits: Vec<Edit> = (0..2500).map(|n| add(&format!("w{n:04}"), "<a href=\"entry://w0001\">x</a>").1).collect();
    p.db_mut().apply("add", &edits).unwrap();
    let p = OpenProject::new(p).unwrap();
    p.search(Search { headwords: true, ..look("w", "z") }, &NoJob).unwrap().unwrap();
    let done = p.replace_found(true, None, &NoJob).unwrap().done.unwrap();
    assert_eq!((done.entries, done.links, done.linking), (2500, 2500, 2500));
    assert!(p.list().first[0].1 == "z0000" && p.index_is_right());
    let l = p.list();
    let c = p.set_status_of(&rows(l.gen, &[(0, l.total - 1)]), Status::Draft, None, &NoJob).unwrap().unwrap();
    assert!(c.list.first.iter().all(|r| r.2 == Status::Draft) && p.index_is_right());
    p.undo(false, &NoJob).unwrap();
    p.undo(false, &NoJob).unwrap();
    assert!(p.list().first[0].1 == "w0000" && p.index_is_right());
}

#[test]
fn shared_markup_is_chosen_from_moved_and_brought_back() {
    use crate::Place::{BodyFooter, Entry, PageHead};
    let dir = Dir::new();
    let text = |w: &str| format!("<link rel=\"stylesheet\" href=\"a.css\"><div class=\"e\"><p class=\"d\">{w}</p></div><script src=\"b.js\"></script>");
    let odd = "<link rel=\"stylesheet\" href=\"a.css\"><p class=\"d\">cat</p><script src=\"b.js\"></script>";
    let (p, [ant, bee, cat, dog]) = project(&dir, [("ant", &text("ant")), ("bee", &text("bee")), ("cat", odd), ("dog", &text("dog"))]);
    let states = |v: &crate::SharedView| v.parts.iter().map(|p| (p.start.clone() + &p.end, p.lacking, p.place, p.on, p.free)).collect::<Vec<_>>();
    let at = |v: &crate::SharedView, what: &str| v.parts.iter().position(|p| (p.start.clone() + &p.end).contains(what)).unwrap();
    let served = |path: String| String::from_utf8(p.serve(path.strip_prefix(&format!("/{}/", p.id())).unwrap()).body).unwrap();

    // What all have is chosen. The wrapper isn't, and so nothing inside of it is.
    let v = p.find_shared(&NoJob).unwrap();
    let (css, div, inner, js) = (at(&v, "a.css"), at(&v, "\"e\""), at(&v, "\"d\""), at(&v, "b.js"));
    assert_eq!((v.total, v.more, v.parts.len()), (4, 0, 4), "{:?}", v.parts);
    let s = states(&v);
    assert_eq!((&s[css], &s[js]), (&(v.parts[css].start.clone(), 0, PageHead, true, true), &(v.parts[js].end.clone(), 0, Entry, true, true)));
    assert_eq!([div, inner].map(|i| (s[i].1, s[i].3, s[i].4)), [(1, false, false), (0, false, false)]);
    assert_eq!(v.templates.iter().map(|t| (t.part.as_str(), t.before.as_str(), t.after.as_str())).collect::<Vec<_>>(), [("page_head", "", "<link rel=\"stylesheet\" href=\"a.css\">"), ("entry_footer", "", "<script src=\"b.js\"></script>")]);
    let t = p.shared_texts(ant).unwrap().unwrap();
    assert_eq!((t.before, t.after), (text("ant"), "<div class=\"e\"><p class=\"d\">ant</p></div>".into()));
    let l = p.lacking_shared(v.search, div, &NoJob).unwrap().unwrap();
    assert_eq!((l.total, l.first), (1, vec![(cat, "cat".to_owned())]));

    // Choosing what is inside takes what is around it along, once every entry gets both.
    let choose = |i: usize, on, place, to_all| p.choose_shared(v.search, i, on, place, to_all).unwrap().unwrap();
    assert!(!choose(div, true, Entry, false).parts[div].on, "an entry lacks it");
    assert!(choose(div, false, Entry, true).parts[div].free);
    let c = choose(inner, true, Entry, true);
    assert!(c.parts[inner].on && c.parts[div].on && c.gen > v.gen);
    let c = choose(div, false, Entry, true);
    assert!(!c.parts[inner].on && !c.parts[div].on);
    choose(div, true, Entry, true);
    let c = choose(js, true, BodyFooter, false);
    assert_eq!(c.templates.iter().map(|t| t.part.as_str()).collect::<Vec<_>>(), ["page_head", "body_footer", "entry_header", "entry_footer"]);
    assert_eq!(p.choose_shared(v.search, css, true, Entry, false).unwrap_err().code(), "invalid");
    assert_eq!((p.choose_shared(v.search - 1, css, true, PageHead, false).unwrap(), p.lacking_shared(v.search - 1, div, &NoJob).unwrap()), (None, None), "an older search");
    let before = page(&p, &draft(&p, ant));
    let then = served(p.shared_preview(ant).unwrap().unwrap());
    assert!(then.contains("<div class=\"e\"><p class=\"d\">ant</p></div>") && then != before && page(&p, &draft(&p, ant)) == before);

    // An entry was edited meanwhile: nothing is moved, and what is chosen stays.
    let revision = p.save(&Draft { text: text("bees"), ..draft(&p, bee) }).unwrap().state.revision;
    let r = p.move_shared(None, &NoJob).unwrap();
    let again = r.again.unwrap();
    assert!(r.done.is_none() && p.state().unwrap().revision == revision && again.revision == revision && again.search != v.search);
    assert_eq!(states(&again), states(&c));
    // Searching again keeps them too.
    assert_eq!(states(&p.find_shared(&NoJob).unwrap()), states(&c));
    let done = p.move_shared(Some(dog), &NoJob).unwrap().done.unwrap();
    assert_eq!((done.entries, done.templates.len(), done.changed.entry.unwrap().text.as_str()), (4, 4, "<p class=\"d\">dog</p>"));
    assert!(done.changed.templates_changed && page(&p, &draft(&p, ant)) == then);
    assert_eq!(p.move_shared(None, &NoJob).unwrap_err().code(), "invalid", "it is over");

    // Undo brings the templates back, but not over a change of the author's without asking.
    let u = p.undo(false, &NoJob).unwrap();
    assert!(u.templates_changed && p.templates().unwrap().iter().all(|t| t.text.is_empty()) && page(&p, &draft(&p, ant)) == before);
    assert!(p.redo(false, &NoJob).unwrap().templates_changed && page(&p, &draft(&p, ant)) == then);
    p.save_template(&crate::TemplateText { part: "entry_header".into(), text: "<hr>".into() }, "<div class=\"e\">").unwrap();
    assert_eq!(p.undo(false, &NoJob).unwrap_err().code(), "changed-on-disk");
    assert_eq!((p.templates().unwrap()[3].text.as_str(), draft(&p, cat).text.as_str()), ("<hr>", "<p class=\"d\">cat</p>"));
    let snapshots = p.snapshots().unwrap().len();
    assert!(p.undo(true, &NoJob).unwrap().templates_changed && draft(&p, cat).text == odd && p.snapshots().unwrap().len() == snapshots + 1);
    assert!(!p.undo(false, &NoJob).unwrap().templates_changed);

    // With nothing chosen, all is as it is.
    let v = p.find_shared(&NoJob).unwrap();
    for i in 0..v.parts.len() {
        p.choose_shared(v.search, i, false, v.parts[i].place, false).unwrap().unwrap();
    }
    let t = p.shared_texts(ant).unwrap().unwrap();
    assert!(t.before == t.after && served(p.shared_preview(ant).unwrap().unwrap()) == page(&p, &draft(&p, ant)));
    p.end_shared();
    // What couldn't be moved is chosen once it can be; what was left out stays out.
    p.find_shared(&NoJob).unwrap();
    p.save(&Draft { text: text("cat"), ..draft(&p, cat) }).unwrap();
    let v = p.find_shared(&NoJob).unwrap();
    assert!(v.parts.iter().all(|x| x.on && x.free));
    p.choose_shared(v.search, inner, false, Entry, false).unwrap().unwrap();
    assert_eq!(p.find_shared(&NoJob).unwrap().parts.iter().map(|x| x.on).collect::<Vec<_>>(), (0..4).map(|i| i != inner).collect::<Vec<_>>());
    p.end_shared();
    assert_eq!(p.shared_texts(ant).unwrap_err().code(), "invalid");
}

/// What the phone preview's server answers to a request sent just as it is: the head and the body.
fn ask(port: u16, request: &str) -> (String, Vec<u8>) {
    use std::io::Read;
    let mut s = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
    s.set_read_timeout(Some(std::time::Duration::from_secs(20))).unwrap();
    s.write_all(request.as_bytes()).unwrap();
    let mut all = Vec::new();
    let _ = s.read_to_end(&mut all);
    let end = all.windows(4).position(|w| w == b"\r\n\r\n").map_or(all.len(), |i| i + 4);
    let body = all.split_off(end);
    (String::from_utf8(all).unwrap(), body)
}

fn phone_texts() -> crate::PhoneTexts {
    let [waiting, no_entry, nothing_open, stopped, lost] = ["</script>", "none", "open", "stopped", "lost"].map(str::to_owned);
    crate::PhoneTexts { language: "en".into(), waiting, no_entry, nothing_open, stopped, lost }
}

fn get(port: u16, path: &str, more: &str) -> (String, String) {
    let (head, body) = ask(port, &format!("GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n{more}\r\n"));
    (head, String::from_utf8(body).unwrap())
}

/// The open connection over which a phone hears of new pages.
struct Events(std::io::BufReader<std::net::TcpStream>);

impl Events {
    fn open(port: u16, shell: &str) -> Events {
        let mut s = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
        s.set_read_timeout(Some(std::time::Duration::from_secs(20))).unwrap();
        s.write_all(format!("GET {shell}events HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n").as_bytes()).unwrap();
        Events(std::io::BufReader::new(s))
    }
    /// The next page it is told of, or nothing when it is told that the preview was stopped.
    fn next(&mut self) -> Option<serde_json::Value> {
        use std::io::BufRead;
        loop {
            let mut line = String::new();
            assert!(self.0.read_line(&mut line).unwrap() > 0, "the connection ended without a word");
            if line == "event: stop\n" {
                return None;
            }
            if let Some(d) = line.strip_prefix("data: ") {
                return Some(serde_json::from_str(d).unwrap());
            }
        }
    }
}

#[test]
fn a_phone_is_shown_the_entry_in_the_editor_and_nothing_else() {
    let dir = Dir::new();
    let studio = Studio::default();
    studio.new_solution(&dir.join("all.odixsln")).unwrap();
    let id = studio.create_project(&dir.join("first"), "Example", true).unwrap().project;
    let other_id = studio.create_project(&dir.join("other"), "Other", true).unwrap().project;
    let (p, other) = (studio.project(id).unwrap(), studio.project(other_id).unwrap());
    let new = |p: &OpenProject, headword: &str, text: &str| {
        let d = Draft { text: text.into(), ..draft(p, p.add(headword).unwrap().entry.unwrap().uid) };
        p.save(&d).unwrap();
        d.uid
    };
    let ant = new(&p, "ant", "<img src=\"/a.png\"> <a href=\"entry://bee\">x</a>");
    let bee = new(&p, "bee", "a saved bee");
    new(&p, "bee", "another bee");
    p.add_redirect("Biene \u{e9}", RedirectTarget::Headword("bee".into()), "").unwrap();
    let cat = new(&other, "cat", "secret cat");
    dir.write("first/resources/a.css", "0123456789");
    p.media();
    let show = |text: &str| studio.preview(id, &Draft { text: text.into(), ..draft(&p, ant) }, None).unwrap();

    // Before it is on, a preview tells nobody.
    show("nobody looks");
    assert_eq!(studio.phone(), None);
    let view = studio.start_phone(None, false, None, &phone_texts()).unwrap();
    assert_eq!(studio.phone().as_ref(), Some(&view));
    assert_eq!((view.ip, view.dark, view.phones), (None, false, 0));
    let (port, url) = (view.port, view.url);
    let shell = url.strip_prefix(&format!("http://127.0.0.1:{port}")).unwrap().to_owned();
    assert_eq!(shell.len(), 34);

    // The outer page, before anything is shown.
    let (head, body) = get(port, &shell, "");
    assert!(head.starts_with("HTTP/1.1 200 OK\r\n") && head.contains("frame-ancestors 'none'") && head.contains("Referrer-Policy: no-referrer"), "{head}");
    let nonce = head.split("'nonce-").nth(1).unwrap().split('\'').next().unwrap();
    assert!(body.contains(&format!("<script nonce=\"{nonce}\">")) && !body.contains("{nonce}") && !body.contains("{texts}"));
    // A text can't end the script.
    assert!(body.contains(r#""waiting":"\u003c/script>""#));
    assert_ne!(get(port, &shell, "").0, head, "the nonce is new each time");
    let mut events = Events::open(port, &shell);
    assert_eq!(events.next().unwrap(), serde_json::json!({"n": 0, "path": null, "entry": null, "dark": false}));
    assert_eq!(studio.phone().unwrap().phones, 1);

    // A project that comes into view shows the entry in its editor. An unsaved text reaches the
    // phone, with links to the phone's own address.
    studio.follow_phone(Some(id));
    let told = events.next().unwrap();
    assert_eq!((told["n"].as_u64(), told["entry"].as_str()), (Some(1), Some(ant.to_string().as_str())));
    assert!(get(port, told["path"].as_str().unwrap(), "").1.contains("nobody looks"));
    let path = show("<b>new</b> <img src=\"/a.css\">");
    let studios = String::from_utf8(studio.serve(&path).body).unwrap();
    let told = events.next().unwrap();
    let path = told["path"].as_str().unwrap().to_owned();
    let base = path.strip_suffix("page/2").unwrap();
    let (head, body) = get(port, &path, "");
    assert!(head.contains(&format!("Content-Security-Policy: sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' http://127.0.0.1:{port}{base};")), "{head}");
    assert!(body.contains("<b>new</b>") && body.contains(&format!("src=\"{base}res/a.css\"")) && body.contains("border-collapse:collapse"), "{body}");
    // Apart from the address and the basic styles it is the page of Studio's preview.
    assert_eq!(body.replace(base, &format!("/{id}/")).replace(crate::phone::BASIC_STYLE, ""), studios);
    // The dictionary's page never learns the outer key.
    assert!(!body.contains(shell.trim_matches('/')) && !head.contains(shell.trim_matches('/')));

    // Media, whole and in parts.
    let media = format!("{base}res/a.css");
    let (head, body) = get(port, &media, "");
    assert!(head.contains("Content-Type: text/css") && head.contains("Access-Control-Allow-Origin: *") && body == "0123456789", "{head}");
    for (range, status, part, got) in [("0-3", "206", "bytes 0-3/10", "0123"), ("8-", "206", "bytes 8-9/10", "89"), ("-2", "206", "bytes 8-9/10", "89"), ("5-99", "206", "bytes 5-9/10", "56789"), ("10-", "416", "bytes */10", "")] {
        let (head, body) = get(port, &media, &format!("Range: bytes={range}\r\n"));
        assert!(head.starts_with(&format!("HTTP/1.1 {status} ")) && head.contains(&format!("Content-Range: {part}\r\n")) && body == got, "{range}: {head}{body}");
    }
    for range in ["bytes=0-1,3-4", "bytes=4-2", "bytes=x-", "lines=0-1", "bytes=-0"] {
        assert_eq!(get(port, &media, &format!("Range: {range}\r\n")).1, "0123456789", "{range}");
    }

    // Everything else gets one and the same answer.
    studio.preview(other_id, &draft(&other, cat), None).unwrap();
    let nothing = get(port, "/", "");
    assert!(nothing.0.starts_with("HTTP/1.1 404"));
    let wrong = "0".repeat(32);
    let inner = base.split('/').nth(1).unwrap();
    let outer = shell.trim_matches('/');
    let mut paths = vec![
        format!("/{outer}"), format!("/{wrong}/"), format!("/{outer}/x"), format!("/{outer}/../"), format!("/{outer}/{id}/page/1"), format!("/{inner}/"), format!("/{inner}/events"), format!("/{inner}/{id}/"),
        format!("{base}page/0"), format!("{base}page/3"), format!("{base}page/x"), format!("{base}page/l1"), format!("{base}res/../../example.odixproj"), format!("{base}res/..%2f..%2fexample.odixproj"), format!("{base}entry/bee"), format!("{base}entry/626565"), format!("/{inner}/entry/626565"), format!("/{outer}/entry/bee"), format!("/{outer}/entry/62656"),
        format!("{base}contents/626565"), format!("/{inner}/contents/626565"), format!("/{outer}/contents/bee"),
        // Another open project, and Studio's own address for this one.
        format!("/{inner}/{other_id}/page/1"), format!("/{id}/page/1"), format!("/{id}/res/a.css"),
    ];
    paths.extend((0..32).map(|i| format!("/{}/", outer.char_indices().map(|(n, c)| if n == i { if c == '0' { '1' } else { '0' } } else { c }).collect::<String>())));
    for path in paths {
        assert_eq!(get(port, &path, ""), nothing, "{path}");
    }
    // Neither do other methods, nor other names for this address.
    for method in ["POST", "HEAD", "PUT", "OPTIONS", "DELETE"] {
        assert!(ask(port, &format!("{method} {shell} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n")).0.starts_with("HTTP/1.1 404"), "{method}");
    }
    for (host, right) in [("localhost", true), ("192.168.0.9:80", true), ("[::1]:80", true), ("example.com", false), ("localhost.example.com", false), ("localhost:1;x", false), ("127.0.0.1.example.com:80", false), ("", false)] {
        assert_eq!(ask(port, &format!("GET {shell} HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n\r\n")).0.starts_with("HTTP/1.1 200"), right, "{host}");
    }
    // What isn't HTTP, or never ends, gets no answer at all, and the server goes on.
    for bad in ["\0\u{1}\u{2}\r\n\r\n".to_owned(), "GET\r\n\r\n".into(), format!("GET /{} HTTP/1.1\r\n", "a".repeat(20_000))] {
        assert_eq!(ask(port, &bad).0, "");
    }
    // A body isn't taken for a second request.
    let hidden = format!("GET {shell} HTTP/1.1\r\nHost: localhost\r\n\r\n");
    let (_, body) = ask(port, &format!("POST / HTTP/1.1\r\nHost: localhost\r\nContent-Length: {}\r\n\r\n{hidden}", hidden.len()));
    assert_eq!(body, b"not found");
    // Two requests over one connection.
    let (_, both) = ask(port, &format!("GET {media} HTTP/1.1\r\nHost: localhost\r\n\r\nGET {media} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n"));
    assert_eq!(String::from_utf8(both).unwrap().matches("0123456789").count(), 2);

    // Links: all entries of the headword as they are saved, also behind a redirect.
    let hex = |s: &str| s.bytes().map(|b| format!("{b:02x}")).collect::<String>();
    let follow = |link: &str| serde_json::from_str::<serde_json::Value>(&get(port, &format!("{shell}entry/{}", hex(link)), "").1).unwrap();
    for link in ["bee", "bee#part", "Biene%20%C3%A9", "Biene \u{e9}/"] {
        let to = follow(link);
        assert_eq!((to["entry"].as_str(), to["anchor"].as_str()), (Some(&*bee.to_string()), link.strip_prefix("bee#")), "{link}");
        let (head, body) = get(port, to["path"].as_str().unwrap(), "");
        assert!(head.contains("sandbox allow-scripts") && body.contains("a saved bee") && body.contains("another bee") && body.contains(base), "{link}: {body}");
    }
    for link in ["wasp", "", "cat"] {
        assert_eq!(follow(link), serde_json::Value::Null, "{link}");
    }
    // Links to contents nodes: the entry, and nothing for a heading or a name no node has.
    let tree = p.add_contents(None, &ContentsText { title: "Contents".into(), ..Default::default() }).unwrap().node.unwrap();
    for (word, anchor, slug) in [("Bee", "part", "the-bee"), ("", "", "heading")] {
        p.add_contents(Some((tree, Spot::Last)), &ContentsText { title: "x".into(), word: word.into(), anchor: anchor.into(), slug: slug.into(), ..Default::default() }).unwrap();
    }
    let node = |link: &str| serde_json::from_str::<serde_json::Value>(&get(port, &format!("{shell}contents/{}", hex(link)), "").1).unwrap();
    for link in ["the-bee", "the-bee/"] {
        let to = node(link);
        assert_eq!((to["entry"].as_str(), to["anchor"].as_str()), (Some(&*bee.to_string()), Some("part")), "{link}");
        assert!(get(port, to["path"].as_str().unwrap(), "").1.contains("a saved bee"), "{link}");
    }
    for link in ["heading", "bee", ""] {
        assert_eq!(node(link), serde_json::Value::Null, "{link}");
    }
    // The page of the editor is still there, and Studio's own preview knows nothing of it.
    assert!(get(port, &path, "").1.contains("<b>new</b>"));

    // A phone that was busy hears only of the newest page; one that comes later does too.
    for i in 0..5 {
        show(&format!("text {i}"));
    }
    assert_eq!(Events::open(port, &shell).next().unwrap()["n"], 7);
    while events.next().unwrap()["n"] != 7 {}
    for n in [7, 4] {
        assert!(get(port, &format!("{base}page/{n}"), "").1.contains("text 4"), "{n}: a page that came too late is the newest one");
    }

    // Dark mode makes the same page anew, with the colours turned.
    assert!(!get(port, &format!("{base}page/7"), "").1.contains("invert("));
    studio.set_phone_dark(true);
    studio.set_phone_dark(true);
    let told = events.next().unwrap();
    assert_eq!((told["n"].as_u64(), told["dark"].as_bool()), (Some(8), Some(true)));
    let dark = get(port, told["path"].as_str().unwrap(), "").1;
    assert!(dark.contains("text 4") && dark.find("invert(").unwrap() > dark.find("border-collapse").unwrap());
    let to = follow("bee");
    assert!(to["dark"] == true && get(port, to["path"].as_str().unwrap(), "").1.contains("invert("));

    // Another project comes into view: the first one's files are gone, its changes aren't told, and
    // its pages can't be had under the other's address.
    studio.follow_phone(Some(other_id));
    let told = events.next().unwrap();
    let others = told["path"].as_str().unwrap().strip_suffix("page/9").unwrap().to_owned();
    assert!(others.contains(&other_id.to_string()) && get(port, &format!("{others}page/9"), "").1.contains("secret cat"));
    assert_eq!((get(port, &media, ""), get(port, &format!("{others}page/l5"), "")), (nothing.clone(), nothing.clone()));
    assert_eq!(follow("bee"), serde_json::Value::Null);
    show("typed in the background");
    assert_eq!(Events::open(port, &shell).next().unwrap()["n"], 9);
    // A closed project isn't kept open for the phone.
    let weak = Arc::downgrade(&other);
    drop(other);
    studio.close_project(other_id).unwrap();
    assert!(weak.upgrade().is_none());
    assert_eq!(Events::open(port, &shell).next().unwrap()["path"], serde_json::Value::Null);
    studio.follow_phone(None);
    assert_eq!(events.next().unwrap()["path"], serde_json::Value::Null);

    // Stopping ends the connections, and nothing listens any more.
    let at = std::time::Instant::now();
    studio.stop_phone();
    assert!(events.next().is_none() && at.elapsed() < std::time::Duration::from_secs(3));
    assert!(std::net::TcpStream::connect_timeout(&([127, 0, 0, 1], port).into(), std::time::Duration::from_secs(3)).is_err());
    // The next time all keys are others.
    let again = studio.start_phone(None, true, Some(id), &phone_texts()).unwrap();
    assert!(again.dark && !again.url.contains(outer) && studio.phone().is_some());
}

/// Read back as a phone's camera would, though without its difficulties.
#[test]
fn the_qr_code_is_drawn_as_it_was_made() {
    let studio = Studio::default();
    let view = studio.start_phone(None, false, None, &phone_texts()).unwrap();
    let code = qrcodegen::QrCode::encode_text(&view.url, qrcodegen::QrCodeEcc::Medium).unwrap();
    let mut drawn = vec![vec![false; code.size() as usize]; code.size() as usize];
    for run in view.qr.path.split('M').skip(1) {
        let numbers: Vec<usize> = run.split(|c: char| !c.is_ascii_digit()).filter(|n| !n.is_empty()).map(|n| n.parse().unwrap()).collect();
        let [x, y, width, 1, back] = numbers[..] else { panic!("{run}") };
        assert_eq!(back, x);
        drawn[y][x..x + width].fill(true);
    }
    assert_eq!(view.qr.size, code.size());
    for (y, row) in drawn.iter().enumerate() {
        for (x, &dark) in row.iter().enumerate() {
            assert_eq!(dark, code.get_module(x as i32, y as i32), "{x} {y}");
        }
    }
}

#[test]
fn addresses_for_a_phone_are_in_a_network() {
    for a in crate::phone_addresses() {
        assert!(a.ip.is_ipv4() && !a.ip.is_loopback() && !a.name.is_empty());
    }
}

#[test]
fn custom_data_is_edited() {
    let dir = Dir::new();
    let (p, _) = project(&dir, [("ant", "1")]);
    let mut s = p.settings();
    assert_eq!((s.custom.as_str(), p.user_files().unwrap().total), ("", 0));
    s.custom = r#" {"edition": 2, "ids": ["a"]} "#.into();
    p.save_settings(&s, &NoJob).unwrap();
    assert_eq!(p.settings().custom, "{\n  \"edition\": 2,\n  \"ids\": [\n    \"a\"\n  ]\n}");
    for bad in ["[1]", "{\"a\": }", "x"] {
        let e = p.save_settings(&crate::Settings { custom: bad.into(), ..s.clone() }, &NoJob).unwrap_err();
        assert!(e.code() == "invalid" && e.to_string().contains("JSON object"), "{e}");
    }
    p.save_settings(&crate::Settings { custom: " ".into(), ..s.clone() }, &NoJob).unwrap();
    assert_eq!(p.settings().custom, "");
    p.save_settings(&s, &NoJob).unwrap();

    let names = || p.user_files().unwrap().files.into_iter().map(|f| (f.name, f.size)).collect::<Vec<_>>();
    let own = |name: &str, size| (name.to_owned(), size);
    let new = [dir.write("new/a.json", "one"), dir.write("new/b.txt", "four")];
    assert_eq!(p.add_user_files(&new, false).unwrap(), Vec::<String>::new());
    let other = [dir.write("other/b.txt", "other"), dir.write("other/c.txt", "x")];
    assert_eq!((p.add_user_files(&other, false).unwrap(), names()), (vec!["b.txt".to_owned()], vec![own("a.json", 3), own("b.txt", 4)]));
    p.add_user_files(&other[..1], true).unwrap();
    p.rename_user_file("a.json", " data/maps/A.json").unwrap();
    // Only another case, which Windows takes for the same file.
    p.rename_user_file("data/maps/A.json", "data/maps/a.json").unwrap();
    assert_eq!(names(), [own("b.txt", 5), own("data/maps/a.json", 3)]);
    p.replace_user_file("data/maps/a.json", &other[1]).unwrap();
    // Onto itself: it stays.
    p.replace_user_file("b.txt", &dir.join("p/user/b.txt")).unwrap();
    assert_eq!(names(), [own("b.txt", 5), own("data/maps/a.json", 1)]);
    for (name, to) in [("b.txt", "data/maps/a.json"), ("b.txt", "data"), ("b.txt", "../b.txt"), ("b.txt", "c:/x"), ("b.txt", ""), ("none", "x")] {
        assert_eq!(p.rename_user_file(name, to).unwrap_err().code(), "invalid", "{name} {to}");
    }
    assert!(p.remove_user_file("../example.odixproj").is_err() && p.remove_user_file("data").is_err() && p.add_user_files(&[dir.write("new/data", "x")], true).is_err());

    // Both are in the finished file, and nothing else is.
    let built = p.build(None, &NoJob).unwrap();
    let odix = Odix::open(built.odix).unwrap();
    assert_eq!((odix.user_items().unwrap().len(), odix.user_item("data/maps/a.json").unwrap().unwrap().to_vec()), (2, b"x".to_vec()));
    assert_eq!(odix.meta.custom["edition"], 2);

    p.remove_user_file("data/maps/a.json").unwrap();
    assert_eq!((names(), dir.join("p/user/data").exists()), (vec![own("b.txt", 5)], false));
    assert_eq!(std::fs::read_dir(dir.join("p/.work")).unwrap().filter(|e| e.as_ref().unwrap().file_name().to_string_lossy().starts_with("user-")).count(), 0);
}

#[test]
fn numbered_styles_are_edited() {
    let dir = Dir::new();
    let src = dir.write("words.txt", "ant\n`1`one`2`x\n</>\nbee\n`1`two\n</>\ncat\n`7`three\n</>\n");
    dir.write("words.meta.json", r#"{"title": "x", "content": "html-compact", "casefold": "full", "compact_styles": {"1": ["<b>", "</b>"], "2": ["<i>", "</i>"], "10": ["<u>", "</u>"]}}"#);
    let studio = Studio::default();
    let id = studio.import(&[src], &dir.join("w"), AS_BEFORE, false, &NoJob).unwrap().project;
    let p = studio.project(id).unwrap();
    let ant = p.list().first[0].0;
    let shown = |text: &str| page(&p, &draft(&p, ant)).contains(text);
    let old = p.settings();
    assert_eq!(old.styles.iter().map(|s| s.number).collect::<Vec<_>>(), [1, 2, 10]);
    let u = p.style_use(&old.styles, &NoJob).unwrap();
    assert_eq!((u.used, u.changed), (vec![(1, 2), (2, 1), (7, 1)], 0));
    assert!(shown("<b>one</b><i>x</i>"));

    let style = |number, open: &str, close: &str| crate::NumberedStyle { number, open: open.into(), close: close.into() };
    let with = |styles: Vec<crate::NumberedStyle>| crate::Settings { styles, ..old.clone() };
    // Without the one nobody uses, and with one for the number that had none.
    let new = with(vec![style(7, "<s>", "</s>"), style(1, "<b>", "</b>"), style(2, "<em>", "</em>")]);
    assert_eq!(p.style_use(&new.styles, &NoJob).unwrap().changed, 2);
    p.save_settings(&new, &NoJob).unwrap();
    assert_eq!(p.settings().styles.iter().map(|s| s.number).collect::<Vec<_>>(), [1, 2, 7]);
    assert!(shown("<b>one</b><em>x</em>"));

    for (bad, why) in [
        (vec![style(1, "<b>", "</b>")], "style 2 can't be removed, because an entry uses it"),
        (vec![style(2, "", ""), style(7, "", "")], "style 1 can't be removed, because 2 entries use it"),
        (vec![style(1, "", ""), style(1, "", ""), style(2, "", ""), style(7, "", "")], "two styles"),
        (vec![style(1, "<b>\n", ""), style(2, "", ""), style(7, "", "")], "one line"),
        (vec![style(0, "", ""), style(1, "", ""), style(2, "", ""), style(7, "", "")], "between 1 and 255"),
    ] {
        let e = p.save_settings(&with(bad), &NoJob).unwrap_err();
        assert!(e.code() == "invalid" && e.to_string().contains(why), "{e}");
    }
    assert_eq!(p.settings().styles.len(), 3);
}

const VIEW: &str = "<b>{{ entry.n }}</b>{% for w in entry.see %}<a href=\"{{ w|entry_link }}\">{{ w }}</a>{% endfor %}<img src=\"{{ 'i.png'|res }}\">";

/// An open project in JSON with one view.
fn json_project<const N: usize>(dir: &Dir, entries: [(&str, &str); N]) -> (OpenProject, [Uuid; N]) {
    let (p, ids) = project(dir, entries);
    let mut s = p.settings();
    (s.content, s.json.words) = (odix_core::ContentType::Json, vec![" /see/* ".into(), String::new()]);
    p.save_settings(&s, &NoJob).unwrap();
    assert_eq!(p.settings().json.words, ["/see/*"]);
    p.save_template(&view("entry.html", VIEW), "").unwrap();
    (p, ids)
}

fn view(name: &str, text: &str) -> TemplateText {
    TemplateText { part: format!("views/{name}"), text: text.into() }
}

#[test]
fn json_is_seen_and_checked_before_it_is_saved() {
    let dir = Dir::new();
    let (p, [a]) = json_project(&dir, [("ant", "{\"n\": 1.10, \"see\": [\"bee\"]}")]);
    assert_eq!(p.state().unwrap().content, "json");
    let d = draft(&p, a);
    let base = format!("/{}/", p.id());
    assert!(page(&p, &d).contains(&format!("<b>1.10</b><a href=\"{base}entry/bee\">bee</a><img src=\"{base}res/i.png\">")), "{}", page(&p, &d));
    assert_eq!(p.text_problem(&d, None), None);

    // A reader would list the fields of what can't be shown, and so does the page.
    let typed = Draft { text: "{\n  \"n\": 1,\n  \"n\": 2\n}".into(), ..d.clone() };
    let why = p.text_problem(&typed, None).unwrap();
    assert!(!why.of_views && why.at == Some((3, 3)) && why.message.contains("twice"), "{why:?}");
    assert!(page(&p, &typed).contains("odix-plain"));
    let typed = Draft { text: "{\"n\": [1], \"see\": 5}".into(), ..d.clone() };
    let why = p.text_problem(&typed, None).unwrap();
    assert!(!why.of_views && why.at.is_none() && why.message.contains("entry.html"), "{why:?}");

    // Views are parts like the templates, and are seen before they are saved.
    let names = |p: &OpenProject| p.templates().unwrap().into_iter().filter_map(|t| t.part.strip_prefix("views/").map(str::to_owned)).collect::<Vec<_>>();
    assert_eq!(names(&p), ["entry.html", "schema.json"]);
    let typed = view("entry.html", "<i>{% include \"part.html\" %}</i>\n");
    let why = p.text_problem(&d, Some(&typed)).unwrap();
    assert!(why.of_views && why.message.contains("part.html"), "{why:?}");
    p.save_template(&view("part.html", "{{ headword }}"), "").unwrap();
    assert_eq!(p.text_problem(&d, Some(&typed)), None);
    let path = p.preview(&d, Some(&typed)).unwrap();
    assert!(String::from_utf8(p.serve(path.strip_prefix(&base).unwrap()).body).unwrap().contains("<i>ant</i>"));
    assert!(page(&p, &d).contains("<b>1.10</b>"), "not saved");
    // Emptied, it is no view any more.
    assert!(p.text_problem(&d, Some(&view("entry.html", "\n"))).unwrap().of_views);
    p.save_template(&view("part.html", ""), "{{ headword }}").unwrap();
    assert_eq!(names(&p), ["entry.html", "schema.json"]);
    assert!(p.save_template(&view("../x.html", "x"), "").is_err());
    assert_eq!(p.save_template(&view("entry.html", "x"), "old").unwrap_err().code(), "changed-on-disk");

    // Another program's change is seen when the templates are read.
    std::fs::write(dir.join("p/views/entry.html"), "new").unwrap();
    p.templates().unwrap();
    assert!(page(&p, &d).contains("new"));

    // HTML has none of this.
    let mut s = p.settings();
    s.content = odix_core::ContentType::Html;
    p.save_settings(&s, &NoJob).unwrap();
    assert!(names(&p).is_empty() && p.text_problem(&Draft { text: "{".into(), ..d }, None).is_none());
    assert_eq!(p.settings().json.words, ["/see/*"], "kept for when it is JSON again");
}

#[test]
fn what_is_wrong_with_json_is_listed() {
    let dir = Dir::new();
    let (p, _) = json_project(&dir, [("ant", "{\"n\": 1}"), ("bee", "{\"n\": }"), ("cat", "{\"n\": \"1\", \"see\": [\"gone\"]}")]);
    p.save_template(&view("schema.json", "{\"properties\": {\"n\": {\"type\": \"number\"}}}"), "").unwrap();
    let mut s = p.settings();
    s.json.markup = vec!["/note".into()];
    p.save_settings(&s, &NoJob).unwrap();
    let c = p.check(false, &NoJob).unwrap();
    let list = |v: &[crate::WrongEntry]| v.iter().map(|w| w.headword.clone()).collect::<Vec<_>>();
    assert_eq!((list(&c.wrong_entries), list(&c.against_schema)), (vec!["bee".into()], vec!["cat".into()]));
    assert_eq!((c.wrong_entries_count, c.against_schema_count, c.dead_links_count), (1, 1, 1));
    assert_eq!((c.unused_fields, c.view_problems.len()), (vec!["markup: /note".into()], 0));
    // The list of fields has to be one.
    s.json.markup = vec!["note".into()];
    assert!(p.save_settings(&s, &NoJob).unwrap_err().to_string().starts_with("json: "));
}

/// The steps of `examples/weather`, as its README tells them.
#[test]
fn the_example_does_what_its_readme_says() {
    let dir = Dir::new();
    let src = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../examples/weather/source/weather.txt");
    let studio = Studio::default();
    let r = studio.import(&[src], &dir.join("p"), AS_BEFORE, false, &NoJob).unwrap();
    let p = studio.project(r.project).unwrap();
    let ids = p.list().first;
    assert_eq!(heads(&ids), ["drizzle", "lightning", "rain", "storm", "thunder"]);
    let [drizzle, lightning, rain, storm, thunder] = [0, 1, 2, 3, 4].map(|i| ids[i].0);
    assert!(page(&p, &draft(&p, lightning)).contains("lightning.svg"));
    let html = page(&p, &draft(&p, rain));
    assert!(html.contains("0.50 and more mm per hour") && html.contains("Rain &amp; wind"), "{html}");

    // One entry doesn't fit the schema, on purpose. It is the only problem, and no obstacle.
    let found = || {
        let c = p.check(false, &NoJob).unwrap();
        assert_eq!((c.wrong_entries_count, c.dead_links_count, c.missing_media.len(), c.view_problems.len(), c.unused_fields.len()), (0, 0, 0, 0, 0));
        c.against_schema.iter().map(|w| format!("{}: {}", w.headword, w.problem)).collect::<Vec<_>>()
    };
    assert!(found().len() == 1 && found()[0].starts_with("drizzle: /pos: "), "{:?}", found());
    p.build(None, &NoJob).unwrap();
    let d = draft(&p, drizzle);
    p.save(&Draft { text: d.text.replace("nuon", "noun"), ..d }).unwrap();
    assert!(found().is_empty());

    let l = p.links_to("thunder", &NoJob).unwrap();
    assert_eq!((l.links, l.linking, l.redirects), (3, 2, 1));
    p.rename(thunder, "thunderbolt", false, true, &NoJob).unwrap();
    let text = draft(&p, storm).text;
    assert!(text.contains(r#"<a href=\"entry://thunderbolt\">"#) && text.contains("\"thunderbolt\",") && found().is_empty(), "{text}");
    let odix = Odix::open(&p.build(Some("release".into()), &NoJob).unwrap().odix).unwrap();
    assert_eq!(odix.lookup("thunderclap").unwrap().len(), 1);
}

/// The steps of `examples/night-sky`, as its README tells them.
#[test]
fn the_example_with_a_contents_tree_does_what_its_readme_says() {
    let dir = Dir::new();
    let src = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../examples/night-sky/source/sky.txt");
    let studio = Studio::default();
    let r = studio.import(&[src], &dir.join("p"), AS_BEFORE, false, &NoJob).unwrap();
    let report = r.contents.unwrap();
    assert_eq!((report.trees, report.remarks.iter().map(|r| (r.kind, r.count)).collect::<Vec<_>>()), (1, vec![(RemarkKind::NotFound, 1)]));
    let p = studio.project(r.project).unwrap();
    let all = || lines(&p.open_contents(None, true, true, None).unwrap());
    assert_eq!(all(), ["Contents", " How to use this dictionary +", " The Sun and its planets", "  Sun +", "  Mercury +", "  Mars +", "  Moon +", "   Its phases +", " Further out", "  star +", " Shooting stars ?"]);
    let row = |name: &str| p.contents("", None).unwrap().first.into_iter().find(|r| r.title.as_deref().or(r.word.as_deref()) == Some(name)).unwrap();
    let text = |r: &ContentsRow| ContentsText { title: r.title.clone().unwrap_or_default(), word: r.word.clone().unwrap_or_default(), entry: r.entry, anchor: r.anchor.clone().unwrap_or_default(), slug: r.slug.clone().unwrap_or_default(), expanded: r.expanded };
    let entry = |word: &str, n: usize| p.list().first.iter().filter(|r| r.1 == word).nth(n).unwrap().0;
    let phases = row("Its phases");
    assert_eq!((phases.entry, phases.anchor.as_deref()), (Some(entry("Moon", 0)), Some("phases")));

    let stars = row("Shooting stars");
    p.set_contents(stars.uid, &ContentsText { word: "meteor".into(), ..text(&stars) }).unwrap();
    let star = row("star");
    assert_eq!(star.entry, Some(entry("star", 0)));
    p.set_contents(star.uid, &ContentsText { entry: Some(entry("star", 1)), ..text(&star) }).unwrap();
    p.add_contents(Some((star.uid, Spot::After)), &ContentsText { entry: Some(entry("telescope", 0)), ..Default::default() }).unwrap();
    assert_eq!(all()[8..], [" Further out", "  star +", "  telescope +", " Shooting stars +"]);
    p.move_contents(row("Moon").uid, row("Mercury").uid, Spot::Before).unwrap();
    assert_eq!(all()[3..8], ["  Sun +", "  Moon +", "   Its phases +", "  Mercury +", "  Mars +"]);
    p.undo(false, &NoJob).unwrap();

    let found = || {
        let c = p.check(true, &NoJob).unwrap();
        (c.problems, c.contents_links.iter().map(|l| format!("{} in {}", l.word, l.first)).collect::<Vec<_>>())
    };
    assert_eq!(found(), (2, vec!["first-steps in telescope".to_owned(), "planets in Mars".to_owned()]));
    let mars = draft(&p, entry("Mars", 0));
    p.save(&Draft { text: mars.text.replace("toc://planets", "toc://solar-system"), ..mars }).unwrap();
    assert_eq!(p.find_contents_link("solar-system").unwrap(), Some(ContentsLink { node: row("The Sun and its planets").uid, to: None }));
    let tonight = p.add_contents(None, &node("Tonight", "")).unwrap().node.unwrap();
    p.add_contents(Some((tonight, Spot::Last)), &ContentsText { slug: "first-steps".into(), ..node("Without a telescope", "") }).unwrap();
    assert_eq!(found(), (0, vec![]));

    p.rename(entry("telescope", 0), "spyglass", false, true, &NoJob).unwrap();
    assert_eq!(all()[10], "  spyglass +");
    let odix = Odix::open(&p.build(None, &NoJob).unwrap().odix).unwrap();
    let toc = odix.toc().unwrap().unwrap();
    assert_eq!((toc.tree_count(), toc.check(odix.entry_count()).is_ok()), (2, true));
}

#[test]
fn unsaved_views_survive() {
    let dir = Dir::new();
    let (p, [a]) = json_project(&dir, [("ant", "{}")]);
    let of = |t: TemplateText| Unsaved::Template { part: t.part, text: t.text };
    p.keep_draft(&of(view("entry.html", "typed"))).unwrap();
    p.keep_draft(&of(view("new.html", "typed"))).unwrap();
    p.keep_draft(&of(view("schema.json", "\n"))).unwrap();
    assert!(p.keep_draft(&of(view("../x.html", "x"))).is_err());
    let manifest = p.manifest().to_owned();
    drop(p);
    let p = OpenProject::open(&manifest, &NoJob).unwrap();
    let left: Vec<String> = p.recovered().unwrap().into_iter().map(|r| match r.item { Unsaved::Template { part, .. } => part, _ => panic!() }).collect();
    assert_eq!(left.iter().collect::<std::collections::BTreeSet<_>>().len(), 2, "{left:?}");
    assert!(left.iter().all(|l| ["views/entry.html", "views/new.html"].contains(&l.as_str())), "what is as it is saved is forgotten");
    assert_eq!(draft(&p, a).text, "{}");
}

#[test]
fn replacing_and_comparing_json() {
    let dir = Dir::new();
    let (p, [a, b]) = json_project(&dir, [("ant", "{\"n\":\"x\"}"), ("bee", "{\"n\":[\"x\",1]}")]);
    let f = p.search(Search { regex: true, ..look("x\",1", "\",") }, &NoJob).unwrap().unwrap();
    assert_eq!((f.total, f.unfit), (0, 1));
    // The author's own layout is no difference to look at.
    let source = |n: &str| {
        dir.write("s.txt", format!("eel\n{{\"n\" : {n}, \"see\":[]}}\n</>\n"));
        dir.write("s.meta.json", "{\"title\": \"T\", \"content\": \"json\", \"casefold\": \"full\", \"json\": {\"words\": [\"/see/*\"]}}");
        vec![dir.join("s.txt")]
    };
    p.compare(source("1"), SourceRelation::Other { cut_markup: false }, &NoJob).unwrap();
    assert!(p.import_compared(false, false, &NoJob).unwrap().done.is_some());
    let e = find(&p, "eel");
    p.save(&Draft { text: "{\"n\":2,\t\"see\":[]}".into(), ..draft(&p, e) }).unwrap();
    p.compare(source("3"), SourceRelation::Newer { import: 1 }, &NoJob).unwrap();
    let l = p.compared(false, Group::Conflict, "", Match::Starts).unwrap();
    let t = p.compared_texts(l.gen, 0).unwrap().unwrap();
    let laid_out = |n: u32| format!("{{\n  \"n\": {n},\n  \"see\": []\n}}");
    assert_eq!((t.entry, t.mine, t.theirs), (Some(e), Some(laid_out(2)), Some(laid_out(3))));
    assert_eq!((draft(&p, e).text.as_str(), draft(&p, a).text.as_str()), ("{\"n\":2,\t\"see\":[]}", "{\"n\":\"x\"}"));
    assert_eq!(draft(&p, b).text, "{\"n\":[\"x\",1]}");
    assert_eq!((crate::format_json("{\"a\":1.0}"), crate::format_json("{")), ("{\n  \"a\": 1.0\n}".into(), "{".into()));
}
