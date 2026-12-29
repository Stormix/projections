//! How a program is found without trust, and where a checkout begins.

use super::{enclosing_checkout, search, within};
use std::fs;
use std::path::{Path, PathBuf};

/// An empty file named `name` in `directory`, made with the directory.
fn file(directory: &Path, name: &str) -> PathBuf {
    fs::create_dir_all(directory).unwrap();
    let file = directory.join(name);
    fs::write(&file, "").unwrap();
    file
}

fn path(directories: &[&Path]) -> std::ffi::OsString {
    std::env::join_paths(directories).unwrap()
}

/// A `.git` directory Git takes for a checkout's: one holding `HEAD`, `objects` and `refs`.
fn git_directory_in(directory: &Path) {
    let dot_git = directory.join(".git");
    fs::create_dir_all(dot_git.join("objects")).unwrap();
    fs::create_dir_all(dot_git.join("refs")).unwrap();
    fs::write(dot_git.join("HEAD"), "ref: refs/heads/main\n").unwrap();
}

#[test]
fn a_path_is_within_a_root_by_its_components_and_on_windows_regardless_of_case() {
    let (root, inside, folded) = (Path::new("/srv/repo"), Path::new("/srv/repo/bin"), Path::new("/SRV/Repo/bin"));
    assert!(within(inside, root, false));
    assert!(!within(folded, root, false));
    assert!(within(folded, root, true));
    assert!(within(root, root, true));
    // A sibling whose name starts with the root's isn't inside it.
    assert!(!within(Path::new("/srv/repository/bin"), root, true));
    assert!(!within(Path::new("/srv"), root, true));
}

#[test]
fn git_is_first_found_outside_the_checkout_a_subdirectory_is_in() {
    let scratch = tempfile::tempdir().unwrap();
    // As the SDK names a path, which on Windows drops the verbatim prefix `canonicalize` adds.
    let root = crate::canonical(scratch.path()).unwrap().join("checkout");
    git_directory_in(&root);
    fs::create_dir_all(root.join("packages").join("app")).unwrap();
    assert_eq!(enclosing_checkout(&root.join("packages").join("app")), root);
    assert_eq!(enclosing_checkout(&root), root);
    // Git passes over a `.git` it can't take for a checkout's, an empty one or one missing `objects`, and so does this.
    fs::create_dir_all(root.join("packages").join(".git")).unwrap();
    fs::create_dir_all(root.join("packages").join("app").join(".git").join("refs")).unwrap();
    fs::write(root.join("packages").join("app").join(".git").join("HEAD"), "x").unwrap();
    assert_eq!(enclosing_checkout(&root.join("packages").join("app")), root);
    // A checkout's `.git` may be a file (a worktree, a submodule) naming its Git directory.
    let worktree = crate::canonical(scratch.path()).unwrap().join("worktree");
    fs::create_dir_all(worktree.join("src")).unwrap();
    fs::write(worktree.join(".git"), "gitdir: ../checkout/.git\n").unwrap();
    assert_eq!(enclosing_checkout(&worktree.join("src")), worktree);
}

#[test]
fn a_git_file_is_a_checkouts_only_when_it_names_a_git_directory() {
    let scratch = tempfile::tempdir().unwrap();
    let base = crate::canonical(scratch.path()).unwrap();
    let (repo, sub) = (base.join("repo"), base.join("repo").join("sub"));
    git_directory_in(&repo);
    fs::create_dir_all(sub.join("deeper")).unwrap();
    fs::create_dir_all(repo.join("plain")).unwrap();
    // Git stops at none of these with a checkout, so the boundary stays the repository's.
    for planted in [
        "",
        "junk\n",
        "gitdir:../.git\n",
        "gitdir: \n",
        "gitdir: missing\n",
        "gitdir: ../plain\n",
    ] {
        fs::write(sub.join(".git"), planted).unwrap();
        assert_eq!(enclosing_checkout(&sub.join("deeper")), repo, "{planted:?}");
    }
    // One naming a Git directory, relative or absolute, is a boundary.
    fs::write(sub.join(".git"), "gitdir: ../.git\r\n").unwrap();
    assert_eq!(enclosing_checkout(&sub.join("deeper")), sub);
    fs::write(sub.join(".git"), format!("gitdir: {}\n", repo.join(".git").display())).unwrap();
    assert_eq!(enclosing_checkout(&sub.join("deeper")), sub);
}

#[cfg(unix)]
#[test]
fn a_git_file_naming_a_git_directory_whose_path_isnt_utf_8_is_a_checkouts() {
    use std::os::unix::ffi::OsStrExt;
    let scratch = tempfile::tempdir().unwrap();
    let base = crate::canonical(scratch.path()).unwrap();
    let named = base.join(std::ffi::OsStr::from_bytes(b"caf\xe9"));
    // Some file systems (APFS) refuse a name that isn't UTF-8; Linux's take it, and CI runs this there.
    if fs::create_dir_all(&named).is_err() {
        return;
    }
    git_directory_in(&named);
    let worktree = base.join("worktree");
    fs::create_dir_all(worktree.join("src")).unwrap();
    let mut gitfile = b"gitdir: ".to_vec();
    gitfile.extend_from_slice(named.join(".git").as_os_str().as_bytes());
    gitfile.push(b'\n');
    fs::write(worktree.join(".git"), gitfile).unwrap();
    assert_eq!(enclosing_checkout(&worktree.join("src")), worktree);
}

#[test]
fn a_checkout_inside_a_home_directory_checkout_still_finds_the_homes_git() {
    // A dotfiles checkout at the home directory, Git installed under it, and the checkout examined below it.
    let scratch = tempfile::tempdir().unwrap();
    let home = crate::canonical(scratch.path()).unwrap().join("home");
    git_directory_in(&home);
    let installed = home.join(".local").join("bin");
    let git = file(&installed, "git");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&git, fs::Permissions::from_mode(0o755)).unwrap();
    }
    let checkout = home.join("projects").join("app");
    git_directory_in(&checkout);
    fs::create_dir_all(checkout.join("src")).unwrap();
    let root = enclosing_checkout(&checkout.join("src"));
    assert_eq!(root, checkout);
    // The pre-root probe excludes the checkout, not the home directory, so the home's Git is found.
    let excluded: [&Path; 2] = [&root, &checkout.join("src")];
    assert_eq!(search("git", &path(&[&installed]), false, Some(&excluded)), Some(git));
}

#[cfg(unix)]
#[test]
fn a_checkouts_git_directory_reached_through_a_link_is_its() {
    let scratch = tempfile::tempdir().unwrap();
    let base = crate::canonical(scratch.path()).unwrap();
    let (checkout, metadata) = (base.join("checkout"), base.join("metadata"));
    git_directory_in(&metadata);
    fs::create_dir_all(checkout.join("src")).unwrap();
    std::os::unix::fs::symlink(metadata.join(".git"), checkout.join(".git")).unwrap();
    assert_eq!(enclosing_checkout(&checkout.join("src")), checkout);
}

#[test]
fn a_git_directory_is_one_git_takes_its_head_and_its_common_directory_as_git_does() {
    let scratch = tempfile::tempdir().unwrap();
    let base = crate::canonical(scratch.path()).unwrap();
    let root = base.join("checkout");
    git_directory_in(&root);
    // A nested `.git` whose `HEAD` Git rejects is passed over, as Git passes it over.
    let nested = root.join("vendor").join("lib");
    fs::create_dir_all(nested.join(".git").join("objects")).unwrap();
    fs::create_dir_all(nested.join(".git").join("refs")).unwrap();
    fs::write(nested.join(".git").join("HEAD"), "junk\n").unwrap();
    fs::create_dir_all(nested.join("src")).unwrap();
    assert_eq!(enclosing_checkout(&nested.join("src")), root);
    // An object ID is a `HEAD` too.
    fs::write(nested.join(".git").join("HEAD"), format!("{}\n", "a".repeat(40))).unwrap();
    assert_eq!(enclosing_checkout(&nested.join("src")), nested);
    // A `.git` keeping its objects and refs in the directory its `commondir` names is a checkout's.
    let linked = base.join("linked");
    fs::create_dir_all(linked.join(".git")).unwrap();
    fs::write(linked.join(".git").join("HEAD"), "ref: refs/heads/topic\n").unwrap();
    fs::write(linked.join(".git").join("commondir"), "../../checkout/.git\n").unwrap();
    fs::create_dir_all(linked.join("src")).unwrap();
    assert_eq!(enclosing_checkout(&linked.join("src")), linked);
}

#[cfg(unix)]
#[test]
fn a_head_that_links_outside_refs_is_not_gits() {
    let scratch = tempfile::tempdir().unwrap();
    let base = crate::canonical(scratch.path()).unwrap();
    let (outer, inner) = (base.join("outer"), base.join("outer").join("inner"));
    git_directory_in(&outer);
    fs::create_dir_all(inner.join(".git").join("objects")).unwrap();
    fs::create_dir_all(inner.join(".git").join("refs")).unwrap();
    std::os::unix::fs::symlink("/etc/hosts", inner.join(".git").join("HEAD")).unwrap();
    assert_eq!(enclosing_checkout(&inner), outer);
    // Nor do a whole `refs` and a name that only starts with it, since Git asks for `refs/`.
    for target in ["refs", "refs-evil/heads/main"] {
        fs::remove_file(inner.join(".git").join("HEAD")).unwrap();
        std::os::unix::fs::symlink(target, inner.join(".git").join("HEAD")).unwrap();
        assert_eq!(enclosing_checkout(&inner), outer, "{target}");
    }
    // One that links into `refs/` is.
    fs::remove_file(inner.join(".git").join("HEAD")).unwrap();
    std::os::unix::fs::symlink("refs/heads/main", inner.join(".git").join("HEAD")).unwrap();
    assert_eq!(enclosing_checkout(&inner), inner);
}

#[test]
fn with_only_a_git_git_rejects_above_the_highest_one_is_the_boundary() {
    let scratch = tempfile::tempdir().unwrap();
    let base = crate::canonical(scratch.path()).unwrap();
    let (outer, inner) = (base.join("outer"), base.join("outer").join("inner"));
    fs::create_dir_all(outer.join(".git")).unwrap();
    fs::create_dir_all(inner.join(".git")).unwrap();
    fs::create_dir_all(inner.join("sub")).unwrap();
    // Excluding too much is safe, and too little isn't.
    assert_eq!(enclosing_checkout(&inner.join("sub")), outer);
}

/// A main checkout in `base` with two linked worktrees beside it, as `git worktree add` lays them out: each worktree's
/// `.git` file names its Git directory under the main one's `worktrees`, which names it back in `gitdir`.
pub(crate) fn linked_worktrees(base: &Path) -> (PathBuf, PathBuf, PathBuf) {
    let main = base.join("main");
    git_directory_in(&main);
    let mut worktrees = Vec::new();
    for name in ["one", "two"] {
        let worktree = base.join(name);
        let git = main.join(".git").join("worktrees").join(name);
        fs::create_dir_all(&git).unwrap();
        fs::write(git.join("HEAD"), "ref: refs/heads/topic\n").unwrap();
        fs::write(git.join("commondir"), "../..\n").unwrap();
        fs::write(git.join("gitdir"), format!("{}\n", worktree.join(".git").display())).unwrap();
        fs::create_dir_all(&worktree).unwrap();
        fs::write(worktree.join(".git"), format!("gitdir: {}\n", git.display())).unwrap();
        worktrees.push(worktree);
    }
    let two = worktrees.pop().unwrap();
    (main, worktrees.pop().unwrap(), two)
}

#[test]
fn a_program_is_never_found_in_another_checkout_of_the_excluded_ones_repository() {
    let scratch = tempfile::tempdir().unwrap();
    let base = crate::canonical(scratch.path()).unwrap();
    let (main, one, two) = linked_worktrees(&base);
    // As Windows names it, so no execute bit is asked for.
    file(&two.join("bin"), "git.exe");
    file(&main.join("bin"), "git.exe");
    let installed = file(&base.join("machine"), "git.exe");
    let searched = path(&[&two.join("bin"), &main.join("bin"), &base.join("machine")]);
    // Examining one worktree, neither its sibling's `bin` nor the main checkout's is searched.
    assert_eq!(search("git.exe", &searched, true, Some(&[&one])), Some(installed.clone()));
    // Nor, examining the main checkout, its worktrees'.
    assert_eq!(search("git.exe", &searched, true, Some(&[&main])), Some(installed));
    // A worktree Git records that is gone is no reason to find nothing.
    fs::remove_dir_all(&two).unwrap();
    assert!(search("git.exe", &path(&[&base.join("machine")]), true, Some(&[&one])).is_some());
}

#[cfg(unix)]
#[test]
fn a_main_checkout_whose_git_links_elsewhere_is_still_kept_out() {
    let scratch = tempfile::tempdir().unwrap();
    let base = crate::canonical(scratch.path()).unwrap();
    let (main, one) = (base.join("main"), base.join("one"));
    // The main checkout's metadata lives elsewhere, its `.git` a link to it, and a worktree is recorded through the link.
    let metadata = base.join("metadata");
    git_directory_in(&metadata);
    fs::rename(metadata.join(".git"), base.join("store")).unwrap();
    fs::create_dir_all(&main).unwrap();
    std::os::unix::fs::symlink(base.join("store"), main.join(".git")).unwrap();
    let git = main.join(".git").join("worktrees").join("one");
    fs::create_dir_all(&git).unwrap();
    fs::write(git.join("HEAD"), "ref: refs/heads/topic\n").unwrap();
    fs::write(git.join("commondir"), "../..\n").unwrap();
    fs::write(git.join("gitdir"), format!("{}\n", one.join(".git").display())).unwrap();
    fs::create_dir_all(&one).unwrap();
    fs::write(one.join(".git"), format!("gitdir: {}\n", git.display())).unwrap();
    file(&main.join("bin"), "git.exe");
    let installed = file(&base.join("machine"), "git.exe");
    let searched = path(&[&main.join("bin"), &base.join("machine")]);
    assert_eq!(search("git.exe", &searched, true, Some(&[&one])), Some(installed));
}

#[cfg(unix)]
#[test]
fn a_checkout_whose_git_links_into_another_keeps_that_one_out_too() {
    let scratch = tempfile::tempdir().unwrap();
    let base = crate::canonical(scratch.path()).unwrap();
    let (top, other) = (base.join("top"), base.join("other"));
    git_directory_in(&other);
    fs::create_dir_all(&top).unwrap();
    std::os::unix::fs::symlink(other.join(".git"), top.join(".git")).unwrap();
    file(&other.join("bin"), "git.exe");
    let installed = file(&base.join("machine"), "git.exe");
    let searched = path(&[&other.join("bin"), &base.join("machine")]);
    assert_eq!(search("git.exe", &searched, true, Some(&[&top])), Some(installed));
}

/// A bare repository `repo.git` in `base` with linked worktrees `one` and `two` beside it, as `git worktree add` lays
/// them out from one.
pub(crate) fn bare_with_worktrees(base: &Path) -> (PathBuf, PathBuf, PathBuf) {
    let bare = base.join("repo.git");
    for directory in ["objects", "refs"] {
        fs::create_dir_all(bare.join(directory)).unwrap();
    }
    fs::write(bare.join("HEAD"), "ref: refs/heads/main\n").unwrap();
    let mut worktrees = Vec::new();
    for name in ["one", "two"] {
        let worktree = base.join(name);
        let git = bare.join("worktrees").join(name);
        fs::create_dir_all(&git).unwrap();
        fs::write(git.join("HEAD"), "ref: refs/heads/topic\n").unwrap();
        fs::write(git.join("commondir"), "../..\n").unwrap();
        fs::write(git.join("gitdir"), format!("{}\n", worktree.join(".git").display())).unwrap();
        fs::create_dir_all(&worktree).unwrap();
        fs::write(worktree.join(".git"), format!("gitdir: {}\n", git.display())).unwrap();
        worktrees.push(worktree);
    }
    let two = worktrees.pop().unwrap();
    (bare, worktrees.pop().unwrap(), two)
}

#[test]
fn a_bare_repository_excluded_alone_keeps_its_worktrees_out() {
    let scratch = tempfile::tempdir().unwrap();
    let base = crate::canonical(scratch.path()).unwrap();
    let (bare, _, two) = bare_with_worktrees(&base);
    file(&two.join("bin"), "git.exe");
    let installed = file(&base.join("machine"), "git.exe");
    let searched = path(&[&two.join("bin"), &base.join("machine")]);
    assert_eq!(search("git.exe", &searched, true, Some(&[&bare])), Some(installed.clone()));
    // So does a worktree's own Git directory under `worktrees`, excluded alone.
    let own = bare.join("worktrees").join("one");
    assert_eq!(search("git.exe", &searched, true, Some(&[&own])), Some(installed));
}
