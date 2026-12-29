//! An AppHost's app model at two revisions, and its comparison.
//!
//! `shop/before` and `shop/after` are a synthetic shop's AppHost before and
//! after a change that adds ordering: an API and a worker with their own
//! database, a RabbitMQ broker added and referenced through helper extension
//! methods, a migrations container the catalog waits to complete, and an
//! Azure Container Apps environment added only when publishing. Their
//! extractions are goldens (`PROJECTIONS_UPDATE_GOLDEN=1` rewrites them) and
//! the graph renderer's Aspire scenario.

mod common;

use common::{fixtures, ready};
use projections_extractor_aspire_app_model::collect;
use projections_extractor_sdk::testing::{self, golden};
use projections_extractor_sdk::{Diagnostic, Failed, Summaries};
use serde_json::{Value, json};
use std::path::Path;

fn try_extract(revision: &str, inputs: Value) -> anyhow::Result<Value> {
    let root = fixtures().join(revision);
    let extraction = testing::extract(&common::context(&root, inputs), collect)?;
    projections_engine::normalize(&extraction, "").unwrap();
    Ok(extraction)
}

fn extract(revision: &str) -> Value {
    try_extract(revision, json!({})).unwrap()
}

fn entity<'a>(extraction: &'a Value, id: &str) -> &'a Value {
    extraction["entities"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["id"] == id)
        .unwrap_or_else(|| panic!("no entity {id}"))
}

fn relationship<'a>(extraction: &'a Value, kind: &str, from: &str, to: &str) -> Option<&'a Value> {
    extraction["relationships"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["kind"] == kind && r["from"] == from && r["to"] == to)
}

fn status(comparison: &Value, collection: &str, matches: impl Fn(&Value) -> bool) -> String {
    comparison["changes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| {
            c["collection"] == collection
                && c["after"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .chain(c["before"].as_array().unwrap())
                    .any(&matches)
        })
        .map_or_else(|| "unchanged".to_owned(), |c| c["status"].as_str().unwrap().to_owned())
}

const APP: &str = "src/Shop.AppHost";

fn id(name: &str) -> String {
    format!("{APP}:{name}")
}

#[test]
fn an_app_host_is_its_resources_references_and_waits() {
    if !ready() {
        return;
    }
    let base = extract("shop/before");
    let head = extract("shop/after");
    golden(&fixtures().join("shop/before.expected.json"), &base);
    golden(&fixtures().join("shop/after.expected.json"), &head);
    // The graph renderer's Aspire scenario is this extraction pair.
    let scenario = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../renderers/graph/fixtures");
    golden(&scenario.join("aspire-before.json"), &base);
    golden(&scenario.join("aspire-after.json"), &head);

    assert_eq!(head["presence"], "present");
    assert_eq!(head["metadata"]["appHosts"], 1);
    assert_eq!(head["metadata"]["unresolved"], json!([]));
    // The AppHost is its project, a boundary around every resource; the web application's builder isn't one.
    let host = entity(&head, &format!("app-host:{APP}"));
    assert_eq!(host["kind"], "app-host");
    assert_eq!(host["label"], "Shop.AppHost");
    assert_eq!(host["data"]["project"], "src/Shop.AppHost/Shop.AppHost.csproj");
    let resources: Vec<&str> = head["entities"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| e["kind"] != "app-host")
        .map(|e| e["label"].as_str().unwrap())
        .collect();
    assert_eq!(resources.len(), 13, "{resources:?}");
    for resource in &resources {
        assert!(
            relationship(&head, "contains", &format!("app-host:{APP}"), &id(resource)).is_some(),
            "{resource}"
        );
    }

    for (name, kind) in [
        ("postgres-password", "parameter"),
        ("postgres", "database-server"),
        ("catalogdb", "database"),
        ("cache", "cache"),
        ("messaging", "broker"),
        ("catalog-migrations", "container"),
        ("catalog-api", "project"),
        ("ordering-worker", "project"),
        ("storefront", "executable"),
        ("aca", "environment"),
    ] {
        assert_eq!(entity(&head, &id(name))["kind"], kind, "{name}");
    }
    let catalog = entity(&head, &id("catalog-api"));
    assert_eq!(catalog["data"]["project"], "src/Shop.Catalog.Api/Shop.Catalog.Api.csproj");
    assert_eq!(catalog["data"]["replicas"], 2);
    assert_eq!(catalog["evidence"][0]["source"], "src/Shop.AppHost/AppHost.cs");
    assert_eq!(catalog["evidence"][0]["location"]["line"], 20);
    assert_eq!(
        entity(&head, &id("catalog-migrations"))["data"]["image"],
        "shop/catalog-migrations:1.4"
    );
    let storefront = &entity(&head, &id("storefront"))["data"];
    assert_eq!(storefront["external"], true);
    assert_eq!(storefront["endpoints"], json!({"http": {"scheme": "http"}}));
    assert_eq!(storefront["arguments"], json!(["../Shop.Storefront"]));
    assert_eq!(entity(&head, &id("postgres-password"))["data"]["secret"], true);
    assert_eq!(entity(&head, &id("aca"))["data"]["conditional"], true);
    assert_eq!(
        entity(&head, &id("postgres"))["data"]["calls"],
        json!(["WithDataVolume", "WithLifetime"])
    );

    // Relationships: references, waits and parents, including those helper extension methods make.
    assert!(relationship(&head, "parent", &id("orderingdb"), &id("postgres")).is_some());
    for (from, to) in [
        ("ordering-api", "orderingdb"),
        ("ordering-api", "messaging"),
        ("ordering-worker", "messaging"),
    ] {
        assert!(
            relationship(&head, "references", &id(from), &id(to)).is_some(),
            "{from} references {to}"
        );
        assert!(
            relationship(&head, "waits-for", &id(from), &id(to)).is_some(),
            "{from} waits for {to}"
        );
    }
    let password = relationship(&head, "references", &id("postgres"), &id("postgres-password")).unwrap();
    assert_eq!(password["data"]["via"], json!(["AddPostgres(password)"]));
    let migrations = relationship(&head, "waits-for", &id("catalog-api"), &id("catalog-migrations")).unwrap();
    assert_eq!(migrations["data"]["via"], json!(["WaitForCompletion"]));

    // The comparison: ordering arrives, the catalog waits for its migrations, the basket for the cache.
    let comparison = projections_comparator_default::compare(&base, &head, &json!({})).unwrap();
    let entity_status = |name: &str| status(&comparison, "entities", |item| item == &json!(id(name)));
    for name in [
        "ordering-api",
        "ordering-worker",
        "orderingdb",
        "messaging",
        "catalog-migrations",
        "aca",
    ] {
        assert_eq!(entity_status(name), "added", "{name}");
    }
    for name in ["catalog-api", "postgres", "cache"] {
        assert_eq!(entity_status(name), "modified", "{name}");
    }
    assert_eq!(entity_status("basket-api"), "unchanged");
    let edge = |kind: &str, from: &str, to: &str| {
        let id = relationship(&head, kind, &id(from), &id(to))
            .or_else(|| relationship(&base, kind, &id(from), &id(to)))
            .unwrap()["id"]
            .clone();
        status(&comparison, "relationships", |item| item == &id)
    };
    assert_eq!(edge("waits-for", "basket-api", "cache"), "added");
    assert_eq!(edge("waits-for", "catalog-api", "catalog-migrations"), "added");
    assert_eq!(edge("waits-for", "catalog-api", "catalogdb"), "removed");
    assert_eq!(edge("references", "storefront", "ordering-api"), "added");
}

/// `frontend/before` and `frontend/after`: a web front end that references and waits for its API, both of which become
/// conditional when the front end moves under a configuration switch. The graph renderer's `aspire-frontend`
/// scenario is this pair: two relationships of different kinds between the same two resources, modified together.
#[test]
fn a_front_end_added_under_a_switch_makes_its_references_and_waits_conditional() {
    if !ready() {
        return;
    }
    let base = extract("frontend/before");
    let head = extract("frontend/after");
    let scenario = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../renderers/graph/fixtures");
    golden(&scenario.join("aspire-frontend-before.json"), &base);
    golden(&scenario.join("aspire-frontend-after.json"), &head);
    let (front, api) = ("src/Todo.AppHost:webfrontend", "src/Todo.AppHost:webapi");
    for kind in ["references", "waits-for"] {
        assert!(
            relationship(&base, kind, front, api).unwrap()["data"].get("conditional").is_none(),
            "{kind}"
        );
        assert_eq!(
            relationship(&head, kind, front, api).unwrap()["data"]["conditional"],
            true,
            "{kind}"
        );
    }
}

#[test]
fn a_file_based_app_host_and_its_project_directives() {
    if !ready() {
        return;
    }
    let extraction = extract("file-based");
    let host = entity(&extraction, "app-host:apphost");
    assert_eq!(host["label"], "apphost");
    assert!(host["data"].get("project").is_none());
    assert_eq!(entity(&extraction, "apphost:api")["data"]["project"], "api/Api.csproj");
    assert!(relationship(&extraction, "references", "apphost:api", "apphost:cache").is_some());
}

#[test]
fn a_revision_without_an_app_host_is_absent() {
    if !ready() {
        return;
    }
    let extraction = try_extract("shop/after", json!({"include": ["src/Shop.Catalog.Api/**"]})).unwrap();
    assert_eq!(extraction["presence"], "absent");
    assert_eq!(extraction["entities"], json!([]));
    let excluded = try_extract("shop/after", json!({"exclude": ["src/Shop.AppHost/**"]})).unwrap();
    assert_eq!(excluded["presence"], "absent");
}

/// `shared-names` names its resources with `const` fields of a shared project the AppHost references, names one
/// project by its directory, adds some through helpers in another file of its project, and has two test fixtures that
/// build throwaway AppHosts in instance methods.
#[test]
fn names_from_referenced_constants_and_test_fixtures() {
    if !ready() {
        return;
    }
    let extraction = extract("shared-names");
    let id = |name: &str| format!("src/AppHost:{name}");
    assert_eq!(extraction["metadata"]["appHosts"], 1, "test projects' AppHosts are skipped");
    let names: Vec<&str> = extraction["entities"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| e["kind"] != "app-host")
        .map(|e| e["label"].as_str().unwrap())
        .collect();
    assert_eq!(
        names,
        [
            "billing-worker",
            "shop-bus",
            "shop-postgres",
            "shop-worker",
            "shopdb",
            "webapi",
            "webfrontend"
        ]
    );
    // Added by helpers another file of the AppHost's project declares (one in a C# 14 extension block), and read there.
    let worker = entity(&extraction, &id("billing-worker"));
    assert_eq!(worker["evidence"][0]["source"], "src/AppHost/Resources/Messaging.cs");
    assert!(relationship(&extraction, "references", &id("billing-worker"), &id("shop-bus")).is_some());
    assert!(relationship(&extraction, "references", &id("billing-worker"), &id("webapi")).is_some());
    assert!(relationship(&extraction, "waits-for", &id("billing-worker"), &id("shop-bus")).is_some());
    assert_eq!(
        entity(&extraction, &id("shop-bus"))["data"]["calls"],
        json!(["WithManagementPlugin"])
    );
    assert!(relationship(&extraction, "references", &id("webapi"), &id("shopdb")).is_some());
    assert!(relationship(&extraction, "waits-for", &id("webfrontend"), &id("webapi")).is_some());
    assert!(relationship(&extraction, "references", &id("shop-worker"), &id("webapi")).is_some());
    // A project named by its directory is its project file, as one named by its `Projects` type is.
    assert_eq!(entity(&extraction, &id("webapi"))["data"]["project"], "src/Web/Web.csproj");
    assert_eq!(
        entity(&extraction, &id("shop-worker"))["data"]["project"],
        "src/Worker/Worker.csproj"
    );
    assert_eq!(
        extraction["metadata"]["unresolved"],
        json!(["src/AppHost/Program.cs:22: AddRedis: the resource's name `Names.Cache` isn't a constant string"])
    );

    // Read back in, each fixture is an AppHost with the resources its instance method adds.
    let all = try_extract("shared-names", json!({"includeTests": true})).unwrap();
    assert_eq!(all["metadata"]["appHosts"], 3);
    for (host, resource) in [
        ("src/AppHost.Specs", "fixture-cache"),
        ("src/AppHost.Specs", "fixture-postgres"),
        ("tests/Integration", "integration-broker"),
    ] {
        let resource = format!("{host}:{resource}");
        assert!(
            relationship(&all, "contains", &format!("app-host:{host}"), &resource).is_some(),
            "{resource}"
        );
    }
    let error = try_extract("shared-names", json!({"includeTests": "yes"})).unwrap_err();
    // The shared summary is the built-in's own words, what to set it to.
    let failed = Failed::summarized(&error, Summaries::Sdk);
    assert_eq!(failed.summary, "inputs.includeTests isn't a boolean: set it to true or false");
    assert_eq!(failed.first, Some(Diagnostic::new("inputs.includeTests must be a boolean")));
}

/// `resource-helpers` adds every resource through helpers in other files of its project (`AppHost/Resources/*.cs`),
/// each a member of a C# 14 extension block: a generic one constrained `where TProject : IProjectMetadata, new()`
/// called with `Projects.*` type arguments, one that returns a record of the databases it adds in an object
/// initializer, another a positional record of the services, and one that loops over the databases.
#[test]
fn resources_added_by_helpers_in_other_files_of_the_project() {
    if !ready() {
        return;
    }
    let extraction = extract("resource-helpers");
    let id = |name: &str| format!("AppHost:{name}");
    let names: Vec<&str> = extraction["entities"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| e["kind"] != "app-host" && e["data"]["method"] != "AddResourceGroup")
        .map(|e| e["label"].as_str().unwrap())
        .collect();
    assert_eq!(
        names,
        [
            "accountsdb",
            "api",
            "cache",
            "identity",
            "mail",
            "ordersdb",
            "postgres",
            "postgres-password",
            "storage",
            "storage-setup",
            "web"
        ]
    );
    // `AddService<TProject>` is a helper, not an integration, and its `AddProject<TProject>` is the type it was given.
    let api = entity(&extraction, &id("api"));
    assert_eq!(api["kind"], "project");
    assert_eq!(api["data"]["project"], "src/Api/Api.csproj");
    assert_eq!(api["evidence"][0]["source"], "AppHost/Resources/ServiceResources.cs");
    assert_eq!(
        entity(&extraction, &id("identity"))["data"]["project"],
        "src/Identity/Identity.csproj"
    );
    // Databases an object initializer adds under a condition, each referenced in a loop over the record's members.
    assert_eq!(entity(&extraction, &id("ordersdb"))["data"]["conditional"], true);
    for service in ["api", "identity"] {
        for database in ["ordersdb", "accountsdb"] {
            assert!(
                relationship(&extraction, "references", &id(service), &id(database)).is_some(),
                "{service} references {database}"
            );
            assert!(
                relationship(&extraction, "waits-for", &id(service), &id(database)).is_some(),
                "{service} waits for {database}"
            );
        }
    }
    // A positional record's property is the argument in its position; an extension property is its resource's.
    assert!(relationship(&extraction, "references", &id("web"), &id("api")).is_some());
    assert!(relationship(&extraction, "references", &id("web"), &id("identity")).is_none());
    assert!(relationship(&extraction, "references", &id("identity"), &id("mail")).is_some());
    assert!(relationship(&extraction, "references", &id("postgres"), &id("postgres-password")).is_some());
    assert!(relationship(&extraction, "parent", &id("cache"), &id("backing-services")).is_some());
    assert!(relationship(&extraction, "waits-for", &id("storage-setup"), &id("storage")).is_some());
    // A helper no file of the project declares is reported, not silently dropped.
    assert_eq!(
        extraction["metadata"]["unresolved"],
        json!(["AppHost/AppHost.cs:18: ConfigureTelemetry: not a helper the AppHost's project declares, so what it adds isn't drawn"])
    );
}

/// `layered` is a layered solution's AppHost: every resource is named by a `const string` field of a static class in a
/// Shared project its project file references for its code, one by a `static readonly string` field there, the
/// template's `#if` branches each add their own database, and a test AppHost beside it is skipped.
#[test]
fn names_from_a_referenced_shared_project() {
    if !ready() {
        return;
    }
    let extraction = extract("layered");
    let id = |name: &str| format!("src/AppHost:{name}");
    assert_eq!(extraction["metadata"]["appHosts"], 1);
    assert_eq!(extraction["metadata"]["unresolved"], json!([]));
    let names: Vec<&str> = extraction["entities"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| e["kind"] != "app-host")
        .map(|e| e["label"].as_str().unwrap())
        .collect();
    // Each `#if` branch's database is its own.
    let (postgres, sqlite) = ("LayeredDb [UsePostgreSQL]", "LayeredDb [else]");
    let dbserver = "dbserver [UsePostgreSQL]";
    assert_eq!(
        names,
        [postgres, sqlite, "aca-env", dbserver, "layered-cache", "webapi", "webfrontend"]
    );
    assert_eq!(entity(&extraction, &id("webapi"))["data"]["project"], "src/Web/Web.csproj");
    for (from, to) in [
        ("webapi", postgres),
        ("webapi", sqlite),
        ("webapi", "layered-cache"),
        ("webfrontend", "webapi"),
    ] {
        assert!(
            relationship(&extraction, "references", &id(from), &id(to)).is_some(),
            "{from} references {to}"
        );
    }
    assert!(relationship(&extraction, "waits-for", &id("webapi"), &id(sqlite)).is_some());
    assert!(relationship(&extraction, "parent", &id(postgres), &id(dbserver)).is_some());
    assert!(relationship(&extraction, "parent", &id(sqlite), &id(dbserver)).is_none());
    // A branch's resource carries its branch's test though no other branch adds its name.
    assert_eq!(entity(&extraction, &id(dbserver))["data"]["condition"], "UsePostgreSQL");
    assert_eq!(entity(&extraction, &id("webfrontend"))["data"]["conditional"], true);
}

/// `templated` is a `dotnet new` template's AppHost before and after a change that adds a SQLite branch to its
/// database choice and makes its frontend optional. The template's options are symbols nothing defines, so each branch
/// they decide is read as conditional code; the `UseTelemetry` its `Directory.Build.props` defines, an
/// `Optimized` only a Release build defines and an `#if false` are decided or not as the compiler would.
#[test]
fn conditional_compilation_branches_are_each_their_own() {
    if !ready() {
        return;
    }
    let base = extract("templated/before");
    let head = extract("templated/after");
    let id = |name: &str| format!("src/AppHost:{name}");
    let labels = |extraction: &Value| -> Vec<String> {
        extraction["entities"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|e| e["kind"] != "app-host")
            .map(|e| e["label"].as_str().unwrap().to_owned())
            .collect()
    };
    // Each branch's database is its own, under its own server; neither is the first branch's.
    let postgres = "TemplateDb [UsePostgres]";
    let sql = "TemplateDb [UseSqlServer]";
    let sqlite = "TemplateDb [else]";
    let (cache, frontend, profiler) = ("cache [UseRedis]", "frontend [!UseApiOnly]", "profiler [Optimized]");
    assert_eq!(
        labels(&head),
        [
            postgres,
            sql,
            sqlite,
            "api",
            cache,
            "collector",
            "dbserver [UsePostgres]",
            "dbserver [UseSqlServer]",
            frontend,
            profiler
        ]
    );
    let database = entity(&head, &id(sql));
    assert_eq!(database["kind"], "database");
    assert_eq!(database["data"]["conditional"], true);
    assert_eq!(database["data"]["condition"], "!UsePostgres && UseSqlServer");
    assert_eq!(entity(&head, &id(sqlite))["data"]["method"], "AddSqlite");
    assert!(relationship(&head, "parent", &id(postgres), &id("dbserver [UsePostgres]")).is_some());
    assert!(relationship(&head, "parent", &id(sql), &id("dbserver [UsePostgres]")).is_none());
    for database in [postgres, sql, sqlite] {
        for kind in ["references", "waits-for"] {
            let edge = relationship(&head, kind, &id("api"), &id(database)).unwrap_or_else(|| panic!("api {kind} {database}"));
            assert_eq!(edge["data"]["conditional"], true, "{kind} {database}");
        }
    }
    // A call between `#if` and `#endif` in a chain is conditional; what isn't in a branch isn't.
    assert_eq!(entity(&head, &id(cache))["data"]["condition"], "UseRedis");
    assert_eq!(
        relationship(&head, "references", &id("api"), &id(cache)).unwrap()["data"]["conditional"],
        true
    );
    assert!(entity(&head, &id("api"))["data"].get("conditional").is_none());
    // Symbols the project defines decide their branches; one only a conditioned property group defines doesn't.
    assert!(entity(&head, &id("collector"))["data"].get("conditional").is_none());
    assert_eq!(entity(&head, &id(profiler))["data"]["condition"], "Optimized");
    assert_eq!(head["metadata"]["unresolved"], json!([]));

    // The comparison: the SQLite branch's database arrives without re-keying its siblings, and wrapping the frontend
    // in a new `#if` makes it that branch's.
    let comparison = projections_comparator_default::compare(&base, &head, &json!({})).unwrap();
    let entity_status = |name: &str| status(&comparison, "entities", |item| item == &json!(id(name)));
    assert_eq!(entity_status(sqlite), "added");
    assert_eq!(entity_status("frontend"), "removed");
    assert_eq!(entity_status(frontend), "added");
    for unchanged in [postgres, sql, "api", cache, "collector"] {
        assert_eq!(entity_status(unchanged), "unchanged", "{unchanged}");
    }
    let edge = relationship(&head, "references", &id("api"), &id(sqlite)).unwrap()["id"].clone();
    assert_eq!(status(&comparison, "relationships", |item| item == &edge), "added");
}

/// `branches` is a template's AppHost whose `#if`/`#elif`/`#else` chain picks its database, before and after a change
/// that deletes its PostgreSQL branch. Each branch's resources are keyed by the branch's own test, so the surviving
/// branches keep their IDs (dbserver too, though no other branch adds one now) and are modified: their full
/// conditions changed. Its extractions are the graph renderer's Aspire branches scenario.
#[test]
fn deleting_a_branch_leaves_its_siblings_identities() {
    if !ready() {
        return;
    }
    let base = extract("branches/before");
    let head = extract("branches/after");
    let scenario = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../renderers/graph/fixtures");
    golden(&scenario.join("aspire-branches-before.json"), &base);
    golden(&scenario.join("aspire-branches-after.json"), &head);
    let id = |name: &str| format!("src/AppHost:{name}");
    let comparison = projections_comparator_default::compare(&base, &head, &json!({})).unwrap();
    let entity_status = |name: &str| status(&comparison, "entities", |item| item == &json!(id(name)));
    for removed in ["AppDb [UsePostgreSQL]", "dbserver [UsePostgreSQL]"] {
        assert_eq!(entity_status(removed), "removed", "{removed}");
    }
    for survivor in ["AppDb [UseSqlServer]", "AppDb [else]", "dbserver [UseSqlServer]"] {
        assert_eq!(entity_status(survivor), "modified", "{survivor}");
    }
    assert_eq!(
        entity(&base, &id("dbserver [UseSqlServer]"))["data"]["condition"],
        "!UsePostgreSQL && UseSqlServer"
    );
    assert_eq!(entity(&head, &id("dbserver [UseSqlServer]"))["data"]["condition"], "UseSqlServer");
    assert_eq!(entity(&head, &id("AppDb [else]"))["data"]["condition"], "!UseSqlServer");
    assert!(relationship(&head, "parent", &id("AppDb [UseSqlServer]"), &id("dbserver [UseSqlServer]")).is_some());
}

/// `catalogs` is an AppHost before and after a refactor that moves its resources into helpers: an enum of services
/// whose names an extension property's `switch` gives, added by a lambda `ToDictionary` runs for each member, a
/// database named from an engine's catalog, and custom resources (`AddResource(new GroupResource(name))`). Every name
/// is known statically, so the refactor draws no resource added or removed.
#[test]
fn names_from_catalogs_lambdas_and_custom_resources() {
    if !ready() {
        return;
    }
    let base = extract("catalogs/before");
    let head = extract("catalogs/after");
    let id = |name: &str| format!("AppHost:{name}");
    let labels = |extraction: &Value| -> Vec<String> {
        extraction["entities"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|e| e["kind"] != "app-host")
            .map(|e| e["label"].as_str().unwrap().to_owned())
            .collect()
    };
    let expected = [
        "api",
        "identity",
        "mail",
        "postgres",
        "postgres-password",
        "postgres-vault",
        "seeder",
        "services",
        "tools",
        "web",
    ];
    assert_eq!(labels(&base), expected);
    assert_eq!(labels(&head), expected);
    assert_eq!(head["metadata"]["unresolved"], json!([]));
    let group = entity(&head, &id("services"));
    assert_eq!(group["data"]["method"], "AddResource");
    assert_eq!(group["data"]["type"], "GroupResource");
    assert!(entity(&head, &id("api"))["data"].get("conditional").is_none());
    for service in ["api", "identity"] {
        for (kind, to) in [
            ("references", "postgres-vault"),
            ("waits-for", "postgres-vault"),
            ("references", "mail"),
            ("parent", "services"),
        ] {
            assert!(relationship(&head, kind, &id(service), &id(to)).is_some(), "{service} {kind} {to}");
        }
    }
    // The dictionary's entry for `Service.Api`, not every service.
    assert!(relationship(&head, "references", &id("web"), &id("api")).is_some());
    assert!(relationship(&head, "references", &id("web"), &id("identity")).is_none());
    assert!(relationship(&head, "parent", &id("seeder"), &id("tools")).is_some());

    let comparison = projections_comparator_default::compare(&base, &head, &json!({})).unwrap();
    for name in expected {
        let status = status(&comparison, "entities", |item| item == &json!(id(name)));
        assert!(status != "added" && status != "removed", "{name} {status}");
    }
}

/// `null-conditional` chains calls with `?.`, written together and split across lines, on what an integration adds, on a
/// helper that returns `null` when its feature is off and on a variable a condition sets to `null`: each is resolved as
/// `.` is, its edges drawn and none of it unresolved.
#[test]
fn null_conditional_calls_resolve_as_member_calls() {
    if !ready() {
        return;
    }
    let extraction = extract("null-conditional");
    let id = |name: &str| format!("AppHost:{name}");
    let edge = |kind: &str, from: &str, to: &str| relationship(&extraction, kind, &id(from), &id(to));
    for child in ["api", "connector", "worker"] {
        assert!(edge("parent", child, "services").is_some(), "{child}'s parent is services");
    }
    assert!(edge("references", "worker", "cache").is_some());
    // The helper's project, and the variable's container, exist only on one path: so does what is called on them.
    assert_eq!(entity(&extraction, &id("connector"))["data"]["conditional"], true);
    assert_eq!(edge("parent", "connector", "services").unwrap()["data"]["conditional"], true);
    assert_eq!(edge("waits-for", "reports", "cache").unwrap()["data"]["conditional"], true);
    assert_eq!(
        extraction["metadata"]["unresolved"],
        json!(["AppHost/AppHost.cs:21: WaitFor: `gateway` isn't a resource this file declares"])
    );
}
