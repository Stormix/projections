//! `go-orm-schema` detects every Go source, so a candidate keeps only the files that register models with an ORM:
//! xorm's `RegisterModel`, `Sync` or `Sync2`, or GORM's `AutoMigrate`, called with a model (`new(T)`, `&T{}` or
//! `T{}`) on that ORM (a value of its package's types, or a `RegisterModel` wrapper in a package that imports xorm),
//! read across the project's Go files by the extractor's own reader. A repository that imports no ORM gets no proposal.

use super::policies::Policy;
use std::collections::BTreeSet;
use std::path::Path;

/// The extractor this filters for.
const EXTRACTOR: &str = "go-orm-schema";

/// The file that declares a Go module, whose path resolves the imports of its packages.
const GO_MOD: &str = "go.mod";

/// Proposed only where a source registers a model.
pub(super) const POLICIES: &[Policy] =
    &[Policy::template(EXTRACTOR).detect(|scan, matched| sources(scan.id, scan.root, scan.listing.files, matched))];

/// The files of `matched` that register a model, when `extractor` is `go-orm-schema`, read with the project's other
/// Go sources and the `go.mod` files of `files`; else `matched` unchanged.
pub(super) fn sources<'a>(
    extractor: &str,
    root: &Path,
    files: &[String],
    matched: Vec<(&'a str, &'a String)>,
) -> Vec<(&'a str, &'a String)> {
    if extractor != EXTRACTOR {
        return matched;
    }
    let project = crate::project::directory(root);
    let modules = files.iter().filter(|file| *file == GO_MOD || file.ends_with(&format!("/{GO_MOD}")));
    let read = modules
        .chain(matched.iter().map(|(_, file)| *file).filter(|file| application(file)))
        .filter_map(|file| Some((file.clone(), super::files::read(&project.join(file))?)));
    let registering: BTreeSet<String> = projections_extractor_catalog::go_orm_registering_sources(read)
        .into_iter()
        .collect();
    matched.into_iter().filter(|(_, file)| registering.contains(*file)).collect()
}

/// Whether a Go source is the application's, not a test's nor a dependency's: those aren't read.
fn application(file: &str) -> bool {
    !file.ends_with("_test.go") && !file.split('/').any(|segment| segment == "vendor" || segment == "testdata")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn registering(project: &[(&str, &str)]) -> Vec<String> {
        let root = tempfile::tempdir().unwrap();
        for (path, text) in project {
            let path = root.path().join(path);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        }
        let files: Vec<String> = project.iter().map(|(path, _)| (*path).to_owned()).collect();
        let matched: Vec<(&str, &String)> = files
            .iter()
            .filter(|file| file.ends_with(".go"))
            .map(|file| ("**/*.go", file))
            .collect();
        sources(EXTRACTOR, root.path(), &files, matched)
            .into_iter()
            .map(|(_, file)| file.clone())
            .collect()
    }

    #[test]
    fn only_files_that_register_models_are_kept() {
        let db = "package db\n\nimport \"xorm.io/xorm\"\n\nfunc RegisterModel(bean any) {}\n";
        let user = "package user\n\nimport \"example.com/forge/models/db\"\n\nfunc init() { db.RegisterModel(new(User)) }\n";
        let shop = "package main\n\nimport \"gorm.io/gorm\"\n\nfunc migrate(db *gorm.DB) error {\n\treturn db.AutoMigrate(\n\t\t&models.Customer{},\n\t)\n}\n";
        let found = registering(&[
            ("go.mod", "module example.com/forge\n"),
            ("models/db/engine.go", db),
            ("models/user/user.go", user),
            ("models/user/user_test.go", user),
            ("cmd/shop/main.go", shop),
            ("main.go", "package main\nfunc main() {}\n"),
        ]);
        assert_eq!(found, ["models/user/user.go", "cmd/shop/main.go"]);
        let files = ["main.go".to_owned()];
        let matched: Vec<(&str, &String)> = files.iter().map(|file| ("**/*.go", file)).collect();
        assert_eq!(sources("go-dependencies", Path::new("."), &files, matched.clone()), matched);
    }

    #[test]
    fn a_package_function_named_sync_is_not_an_orm_s() {
        // A repository that imports no ORM, calling a function of its own named Sync with composite literals.
        let agent = "package agent\n\nimport (\n\t\"example.com/app/lib\"\n\tlocalproxycfg \"example.com/app/agent/proxycfg-sources/local\"\n)\n\nfunc (a *Agent) Start() {\n\tgo localproxycfg.Sync(&lib.StopChannelContext{StopCh: a.shutdownCh}, localproxycfg.SyncConfig{Manager: a.proxyConfig})\n}\n";
        let local = "package local\n\nfunc Sync(ctx context.Context, cfg SyncConfig) {}\n";
        let found = registering(&[
            ("go.mod", "module example.com/app\n"),
            ("agent/agent.go", agent),
            ("agent/proxycfg-sources/local/sync.go", local),
        ]);
        assert!(found.is_empty());
    }
}
