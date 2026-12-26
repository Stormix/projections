//! `go-orm-schema` detects every Go source, so a candidate keeps only the files that may register models with an ORM:
//! xorm's `RegisterModel`, `Sync` or `Sync2`, or GORM's `AutoMigrate`, called with a model (`new(T)`, `&T{}` or
//! `T{}`), a `Sync`, `Sync2` or `AutoMigrate` only in a file that imports xorm or GORM. The check is cheap and may
//! propose where the extraction, which decides which calls are made on the ORM, finds nothing.

use super::policies::Policy;
use std::path::Path;

/// The extractor this filters for.
const EXTRACTOR: &str = "go-orm-schema";

/// Proposed only where a source registers a model.
pub(super) const POLICIES: &[Policy] = &[Policy::template(EXTRACTOR).detect(|scan, matched| sources(scan.id, scan.root, matched))];

/// The files of `matched` that register a model, when `extractor` is `go-orm-schema`; else `matched` unchanged.
pub(super) fn sources<'a>(extractor: &str, root: &Path, matched: Vec<(&'a str, &'a String)>) -> Vec<(&'a str, &'a String)> {
    if extractor != EXTRACTOR {
        return matched;
    }
    let project = crate::project::directory(root);
    matched
        .into_iter()
        .filter(|(_, file)| !file.ends_with("_test.go") && !file.split('/').any(|segment| segment == "vendor" || segment == "testdata"))
        .filter(|(_, file)| super::files::read(&project.join(file)).is_some_and(|text| registers(&text)))
        .collect()
}

/// Whether Go `text` may register a model.
fn registers(text: &str) -> bool {
    projections_extractor_catalog::registers_go_orm_models(text)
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
        sources(EXTRACTOR, root.path(), matched)
            .into_iter()
            .map(|(_, file)| file.clone())
            .collect()
    }

    #[test]
    fn only_files_that_register_models_are_kept() {
        assert!(!registers("func RegisterModel(bean any) { tables = append(tables, bean) }"));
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
        assert_eq!(sources("go-dependencies", Path::new("."), matched.clone()), matched);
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
