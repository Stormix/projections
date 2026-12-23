use serde_json::json;

use super::{Tree, WORKING_TREE};
use crate::{renderer_source::Location, runtime::Runner};

#[test]
fn sources_listed_in_several_runs_digest_as_a_clean_working_tree_does() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    let runner = Runner::new(root.clone(), false);
    let git = |args: &[&str]| runner.git(&root, args, None, 1024 * 1024).unwrap();
    git(&["init", "--quiet", "--template="]);
    std::fs::create_dir_all(root.join("src")).unwrap();
    std::fs::write(root.join("src/a.txt"), "a").unwrap();
    std::fs::write(root.join("src/b.txt"), "b").unwrap();
    git(&["add", "-A"]);
    git(&[
        "-c",
        "user.name=T",
        "-c",
        "user.email=t@example.invalid",
        "-c",
        "commit.gpgsign=false",
        "commit",
        "--quiet",
        "-m",
        "Start",
    ]);
    let commit = String::from_utf8(git(&["rev-parse", "HEAD"])).unwrap().trim().to_owned();
    // `src/b.txt` first and `src/a.txt` last, with more paths than one command line holds between them, none in the
    // repository: Git lists the two in different runs, `b` before `a`.
    let missing = (0..4_000).map(|index| format!("missing/{}/{index:05}.ts", "nested/directory/".repeat(4)));
    let sources: Vec<String> = std::iter::once("src/b.txt".to_owned())
        .chain(missing)
        .chain(std::iter::once("src/a.txt".to_owned()))
        .collect();
    let definition = json!({"renderer": {"sources": sources}});
    let location = Location::Bundle("bundle".into());
    let committed = runner
        .renderer_inputs(&definition, &location, &commit, &Tree::Commit(commit.clone()))
        .unwrap();
    let working = runner
        .renderer_inputs(&definition, &location, WORKING_TREE, &Tree::Checkout)
        .unwrap();
    assert_eq!(committed, working);
}
