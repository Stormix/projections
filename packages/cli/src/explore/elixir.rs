//! `phoenix-routes` and `ecto-schema` proposals need the framework itself:
//! `phoenix-routes` detects every `router.ex` in a `*_web` folder, so a
//! candidate keeps only routers that use Phoenix's; `ecto-schema` detects every
//! Elixir source in a `lib` folder, so a candidate keeps only those that
//! declare a schema, and names those files as its relevance hints
//! ([`relevance`]).

use super::policies::Policy;
use serde_json::{Value, json};
use std::path::Path;

/// Each proposed only where a source defines what it reads; `ecto-schema` names those sources its relevance.
pub(super) const POLICIES: &[Policy] = &[
    Policy::template("ecto-schema")
        .detect(|scan, matched| sources(scan.id, scan.root, matched))
        .prepare(|definition, scan, matched, _| {
            relevance(definition, scan.id, matched);
            None
        }),
    Policy::template("phoenix-routes").detect(|scan, matched| sources(scan.id, scan.root, matched)),
];

/// Writes an `ecto-schema` proposal's relevance hints: the files of `matched` that declare a schema (see [`sources`]),
/// with its migrations, rather than its built-in default, every `.ex` file under a `lib` directory, which in an Elixir
/// application matches nearly every change (265 of hexpm's 337), so a sweep sampled unrelated ones and missed those
/// that changed the schema. A schema in a file added later is outside these hints: the sweep reaches it only through
/// its sample outside them, and says so when that one changed (`changedOutsideHints`). Hints a definition can't hold
/// (more files than it takes) are left to the default.
pub(super) fn relevance(definition: &mut Value, extractor: &str, matched: &[(&str, &String)]) {
    if extractor != "ecto-schema" || matched.is_empty() || definition.get("relevance").is_some() {
        return;
    }
    let mut files: Vec<&String> = matched.iter().map(|(_, file)| *file).collect();
    files.sort();
    files.dedup();
    // The built-in default for these very files: each named exactly, then its migrations.
    let mut named = definition.clone();
    named["inputs"]["paths"] = json!(files);
    let hints = json!(crate::extractors::relevance(&named));
    if crate::artifact::relevance_hints(&hints).is_ok() {
        definition["relevance"] = hints;
    }
}

/// The files of `matched` that hold what `extractor` reads, when it is `phoenix-routes` or `ecto-schema`; else
/// `matched` unchanged.
pub(super) fn sources<'a>(extractor: &str, root: &Path, matched: Vec<(&'a str, &'a String)>) -> Vec<(&'a str, &'a String)> {
    let holds: fn(&str) -> bool = match extractor {
        "phoenix-routes" => phoenix_router,
        "ecto-schema" => ecto_schema,
        _ => return matched,
    };
    let project = crate::project::directory(root);
    matched
        .into_iter()
        .filter(|(_, file)| super::files::read(&project, file).is_some_and(|text| holds(&text)))
        .collect()
}

/// Whether Elixir `text` defines a Phoenix router: `use Phoenix.Router`, or the `use MyAppWeb, :router` Phoenix
/// generates, with or without parentheses.
fn phoenix_router(text: &str) -> bool {
    static PATTERN: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    PATTERN
        .get_or_init(|| {
            regex::Regex::new(r"(?m)^[ \t]*use[ \t]*\(?[ \t]*(?:Phoenix\.Router\b|[A-Z][\w.]*[ \t]*,[ \t]*:router\b)")
                .expect("valid pattern")
        })
        .is_match(text)
}

/// Whether Elixir `text` declares an Ecto schema: `schema "table"` (`schema(` with the table on the next line too)
/// or `embedded_schema`.
fn ecto_schema(text: &str) -> bool {
    static PATTERN: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    PATTERN
        .get_or_init(|| regex::Regex::new(r#"(?m)^[ \t]*(?:schema\s*(?:\(\s*)?"|embedded_schema\b)"#).expect("valid pattern"))
        .is_match(text)
}

#[cfg(test)]
mod tests {
    use super::{ecto_schema, phoenix_router, relevance, sources};
    use serde_json::json;
    use std::fs;

    #[test]
    fn an_ecto_schema_proposal_is_hinted_by_the_files_that_declare_a_schema() {
        let (user, package) = (
            "lib/hexpm/accounts/user.ex".to_owned(),
            "lib/hexpm/repository/package.ex".to_owned(),
        );
        let matched = vec![("lib/**/*.ex", &user), ("lib/**/*.ex", &package)];
        let template = || json!({"id": "ecto-schema", "extractor": "ecto-schema", "renderer": "database"});
        let mut definition = template();
        relevance(&mut definition, "ecto-schema", &matched);
        assert_eq!(
            definition["relevance"],
            json!([
                "lib/hexpm/accounts/user.ex",
                "lib/hexpm/repository/package.ex",
                "**/priv/*/migrations/**"
            ])
        );
        // Its inputs stay as proposed: the hints only steer a sweep.
        assert!(
            definition.get("inputs").is_none_or(|inputs| inputs.get("paths").is_none()),
            "{definition}"
        );
        assert!(crate::artifact::validate_definition(&definition).is_ok());
        // Too many to hold, the default applies; another extractor's are its own.
        let many: Vec<String> = (0..100).map(|number| format!("lib/app/schema_{number}.ex")).collect();
        let mut crowded = template();
        relevance(
            &mut crowded,
            "ecto-schema",
            &many.iter().map(|file| ("lib/**/*.ex", file)).collect::<Vec<_>>(),
        );
        assert!(crowded.get("relevance").is_none());
        let mut other = template();
        relevance(&mut other, "phoenix-routes", &matched);
        assert!(other.get("relevance").is_none());
    }

    #[test]
    fn proposals_keep_phoenix_routers_and_ecto_schemas() {
        assert!(phoenix_router("defmodule ShopWeb.Router do\n  use ShopWeb, :router\n"));
        assert!(phoenix_router("defmodule Api.Router do\n  use Phoenix.Router\n"));
        assert!(!phoenix_router("defmodule ShopWeb.Router do\n  use Plug.Router\n"));
        assert!(phoenix_router("  use(Phoenix.Router)\n"));
        assert!(phoenix_router("  use ShopWeb, :router # routing macros\n"));
        assert!(!phoenix_router("  # use ShopWeb, :router\n"));
        assert!(ecto_schema("  schema \"customers\" do\n"));
        assert!(ecto_schema("  embedded_schema do\n"));
        assert!(ecto_schema("  schema(\n    \"customers\"\n  ) do\n"));
        assert!(!ecto_schema("  @moduledoc \"Builds a schema for the API\"\n"));

        let root = tempfile::tempdir().unwrap();
        fs::create_dir_all(root.path().join("lib/shop")).unwrap();
        fs::write(
            root.path().join("lib/shop/customer.ex"),
            "defmodule Shop.Customer do\n  use Ecto.Schema\n  schema \"customers\" do\n  end\nend\n",
        )
        .unwrap();
        fs::write(root.path().join("lib/shop/application.ex"), "defmodule Shop.Application do\nend\n").unwrap();
        let (customer, application) = ("lib/shop/customer.ex".to_owned(), "lib/shop/application.ex".to_owned());
        let matched = vec![("lib/**/*.ex", &application), ("lib/**/*.ex", &customer)];
        let kept: Vec<&String> = sources("ecto-schema", root.path(), matched.clone())
            .into_iter()
            .map(|(_, f)| f)
            .collect();
        assert_eq!(kept, [&customer]);
        assert_eq!(sources("rails-schema", root.path(), matched.clone()).len(), 2);
        assert!(sources("phoenix-routes", root.path(), matched).is_empty());
    }
}
