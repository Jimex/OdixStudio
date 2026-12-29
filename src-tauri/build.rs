// The commands are listed so that each needs a permission. `capabilities/main.json` gives them to
// the editor's own webview only; without this list every page in the app could call them.
fn main() {
    let commands = include_str!("commands.txt").lines().filter(|l| !l.is_empty()).collect::<Vec<_>>();
    println!("cargo:rerun-if-changed=commands.txt");
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(commands.leak()))).expect("preparing the app");
}
