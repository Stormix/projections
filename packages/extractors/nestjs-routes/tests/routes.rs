//! `orders/v1` and `v2` are a NestJS orders service a few changes apart (v2 adds `GET /api/orders/:id`); `monorepo` is
//! two applications and a shared library with the edge cases: array paths, header and URI versioning, a global prefix's
//! exclusions, `RouterModule` children, computed paths, versions and prefixes, and decorators in comments, strings,
//! templates and regular expressions. The expected routes below follow NestJS's own path building. The renderer
//! scenario's fixtures are the golden extractions; regenerate them with
//! `PROJECTIONS_UPDATE_GOLDEN=1 cargo test -p projections-extractor-nestjs-routes`.

use projections_extractor_nestjs_routes::{collect, descriptor, relevance};
use projections_extractor_sdk::testing::{self, golden};
use projections_extractor_sdk::{normalize_extraction, repository_files};
use serde_json::{Value, json};
use std::fs;
use std::path::{Path, PathBuf};

fn fixtures() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures").canonicalize().unwrap()
}

fn extract(root: &Path, inputs: Value) -> Value {
    let files = repository_files(root).unwrap();
    let definition = json!({"id": "routes", "extractor": "nestjs-routes", "inputs": inputs});
    testing::extract(&testing::context(root, definition).with_files(files), collect).unwrap()
}

/// Each route's `METHOD path Controller.handler`, in ID order.
fn table(extraction: &Value) -> Vec<String> {
    extraction["entities"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|entity| entity["kind"] == "route")
        .map(|entity| {
            let data = &entity["data"];
            format!(
                "{} {} {}.{}",
                data["verbs"][0].as_str().unwrap(),
                data["path"].as_str().unwrap(),
                data["controller"].as_str().unwrap(),
                data["handler"].as_str().unwrap()
            )
        })
        .collect()
}

fn entity<'e>(extraction: &'e Value, id: &str) -> &'e Value {
    extraction["entities"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entity| entity["id"] == id)
        .unwrap_or_else(|| panic!("no {id}"))
}

#[test]
fn a_handler_added_to_a_controller_is_a_route() {
    let before = extract(&fixtures().join("orders/v1"), json!({}));
    let after = extract(&fixtures().join("orders/v2"), json!({}));
    assert!(!table(&before).contains(&"GET /api/orders/:id OrdersController.findOne".to_owned()));
    let table = table(&after);
    assert_eq!(
        table,
        [
            // RouterModule gives AdminModule's controllers its path, under the global prefix.
            "GET /api/admin/reports/daily ReportsController.daily",
            "GET /api/admin/reports/export ReportsController.export",
            "GET /api/events/orders EventsController.orders",
            "GET /api/orders OrdersController.findAll",
            "POST /api/orders OrdersController.create",
            "DELETE /api/orders/:id OrdersController.remove",
            "GET /api/orders/:id OrdersController.findOne",
            "POST /api/orders/:id/cancel OrdersController.cancel",
            // URI versioning: the controller's version, an array of paths, and a handler's own versions.
            "GET /api/v1/customers CustomersController.findAll",
            "GET /api/v1/customers/:customerId/orders CustomersController.orders",
            "GET /api/v1/customers/list CustomersController.findAll",
            "GET /api/v2/customers/:customerId/orders CustomersController.orders",
            // Excluded from the global prefix.
            "GET /health HealthController.check",
        ]
    );
    let find = &entity(&after, "route:/api/orders/:id GET")["data"];
    assert_eq!(find["params"], json!(["id"]));
    assert_eq!(find["guards"], json!(["JwtAuthGuard"]));
    assert_eq!(find["parameters"], json!(["@Param('id', ParseUUIDPipe) id: string"]));
    let remove = &entity(&after, "route:/api/orders/:id DELETE")["data"];
    assert_eq!(remove["status"], 204);
    assert_eq!(remove["decorators"], json!(["@Roles('admin')"]));
    assert_eq!(entity(&after, "route:/api/events/orders GET")["data"]["decorator"], "Sse");
    // A comment, a string and a test file's controller are not routes.
    assert_eq!(before["metadata"]["controllers"].as_array().unwrap().len(), 4);
}

#[test]
fn edge_cases_are_read_as_nest_reads_them_or_listed_as_unresolved() {
    let extraction = extract(&fixtures().join("monorepo"), json!({}));
    let table = table(&extraction);
    // Header versioning: the version is beside the path, so two handlers can share it.
    let list = &entity(&extraction, "route:apps/storefront:/store/catalog GET version 2")["data"];
    assert_eq!(
        (list["handler"].as_str(), list["versioning"].as_str()),
        (Some("listV2"), Some("HEADER"))
    );
    for expected in [
        "SEARCH /store/catalog/search CatalogController.search",
        "ALL /store/catalog/legacy/*path CatalogController.legacy",
        "ALL /products/legacy/*path CatalogController.legacy",
        "GET /catalog/docs CatalogController.docs",
        "GET /store/products/docs CatalogController.docs",
        "GET /store/products/by-slug/:slug CatalogController.show",
        "GET /store/catalog/plain-template CatalogController.plain",
        // RouterModule children and URI versioning with VERSION_NEUTRAL, under the global prefix.
        "GET /admin/console/users/accounts/:id UsersController.show",
        "GET /admin/v1/console/users/accounts/:id UsersController.show",
        "GET /admin/console/status ConsoleController.status",
        "GET /admin/console/audit/recent AuditController.recent",
        // Handlers inherited from the class a controller extends, unless it overrides them.
        "GET /admin/tenants TenantsController.list",
        "DELETE /admin/tenants/:id TenantsController.remove",
        "GET /admin/tenants/:id TenantsController.one",
    ] {
        assert!(table.contains(&expected.to_owned()), "{expected}: {table:#?}");
    }
    // An application whose global prefix the source doesn't show has no guessed routes, and nor does a library's
    // controller, which an application the source doesn't name mounts.
    assert!(
        !table
            .iter()
            .any(|row| row.contains("DailyController") || row.contains("PingController")),
        "{table:#?}"
    );
    // The first request method decorator wins; widgets and other frameworks' controllers aren't routes.
    assert!(
        !table
            .iter()
            .any(|row| row.starts_with("POST") || row.contains("Widget") || row.contains("OtherFramework"))
    );
    let reasons: Vec<&str> = extraction["entities"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|entity| entity["kind"] == "unresolved")
        .map(|entity| entity["data"]["reason"].as_str().unwrap())
        .collect();
    for reason in [
        "the path is computed",
        "the controller's path is computed",
        "the version is computed",
        "the global prefix is computed",
        "it is outside every application's directory, so which application's global prefix and versioning apply can't be told",
    ] {
        assert!(reasons.contains(&reason), "{reason}: {reasons:?}");
    }
    let inherited = entity(&extraction, "route:apps/admin:/admin/tenants/:id DELETE");
    assert_eq!(inherited["data"]["inheritedFrom"], "CrudController");
    assert_eq!(inherited["evidence"][0]["source"], "apps/admin/src/crud.controller.ts");
    assert!(entity(&extraction, "route:apps/admin:/admin/tenants/:id GET")["data"]["inheritedFrom"].is_null());
    let docs = &entity(&extraction, "route:apps/storefront:/store/products/docs GET version 1")["data"];
    assert_eq!(docs["redirect"], json!({"url": "https://docs.example.com/catalog", "status": 301}));
    assert_eq!(extraction["metadata"]["unresolved"], 7);
}

/// The extraction of a repository holding `files`, with `inputs`.
fn extract_files(files: &[(&str, &str)], inputs: Value) -> Value {
    let root = tempfile::tempdir().unwrap();
    for (path, text) in files {
        let path = root.path().join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }
    extract(root.path(), inputs)
}

/// Each unresolved entity's ID and reason.
fn unresolved(extraction: &Value) -> Vec<(String, String)> {
    extraction["entities"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|entity| entity["kind"] == "unresolved")
        .map(|entity| {
            (
                entity["id"].as_str().unwrap().to_owned(),
                entity["data"]["reason"].as_str().unwrap().to_owned(),
            )
        })
        .collect()
}

const CONTROLLER: &str =
    "import { Controller, Get } from '@nestjs/common';\n@Controller('orders')\nexport class OrdersController {\n  @Get()\n  list() {}\n}\n";

#[test]
fn configuration_the_source_doesn_t_show_leaves_routes_unresolved_until_an_input_says_it() {
    let main = "import { NestFactory } from '@nestjs/core';\nconst app = await NestFactory.create(AppModule);\napp.setGlobalPrefix(process.env.PREFIX ?? 'api');\n";
    let files = [("src/main.ts", main), ("src/orders.controller.ts", CONTROLLER)];
    let extraction = extract_files(&files, json!({}));
    assert!(table(&extraction).is_empty(), "no guessed, unprefixed route");
    assert!(unresolved(&extraction).contains(&(
        "unresolved:src/orders.controller.ts:OrdersController.list".to_owned(),
        "the global prefix is computed".to_owned()
    )));
    assert_eq!(
        table(&extract_files(&files, json!({"globalPrefix": "api"}))),
        ["GET /api/orders OrdersController.list"]
    );
    // Versioning, two calls that disagree, and module paths are no different.
    for main in [
        "import { NestFactory } from '@nestjs/core';\nconst app = await NestFactory.create(AppModule);\napp.enableVersioning(options);\n",
        "import { NestFactory } from '@nestjs/core';\nconst app = await NestFactory.create(AppModule);\napp.setGlobalPrefix('a');\napp.setGlobalPrefix('b');\n",
        "import { NestFactory, RouterModule } from '@nestjs/core';\nconst app = await NestFactory.create(AppModule);\nRouterModule.register(routes);\n",
        "import { NestFactory } from '@nestjs/core';\nconst app = await NestFactory.create(AppModule);\napp.setGlobalPrefix('api', { exclude: excluded });\n",
    ] {
        let extraction = extract_files(&[("src/main.ts", main), ("src/orders.controller.ts", CONTROLLER)], json!({}));
        assert!(table(&extraction).is_empty(), "{main}: {:?}", table(&extraction));
    }
}

#[test]
fn configuration_is_read_from_helpers_and_through_aliases() {
    let main = "import { NestFactory as Factory, RouterModule as Router } from '@nestjs/core';\nimport { Module } from '@nestjs/common';\nconst app = await Factory.create(AppModule);\nconfigure(app);\n@Module({ imports: [Router.register([{ path: 'shop', module: ShopModule }])] })\nclass AppModule {}\n@Module({ controllers: [OrdersController] })\nclass ShopModule {}\n";
    let setup = "export function configure(app) {\n  app.setGlobalPrefix('api');\n}\n";
    let extraction = extract_files(
        &[
            ("src/main.ts", main),
            ("src/setup.ts", setup),
            ("src/orders.controller.ts", CONTROLLER),
        ],
        json!({}),
    );
    assert_eq!(table(&extraction), ["GET /api/shop/orders OrdersController.list"]);
    assert_eq!(extraction["metadata"]["applications"][0]["bootstraps"], json!(["src/main.ts"]));
}

#[test]
fn nest_s_own_forwarding_calls_configure_nothing() {
    let main = "import { NestFactory } from '@nestjs/core';\nimport { configure } from './setup';\nasync function bootstrap() {\n  const app: INestApplication = await NestFactory.create(AppModule);\n  configure(app);\n}\n";
    // NestJS's own implementation of the method, outside every application's directory, configures none of them.
    let framework = "export class NestApplication {\n  private readonly config: ApplicationConfig;\n  public setGlobalPrefix(prefix: string, options?: GlobalPrefixOptions): this {\n    this.config.setGlobalPrefix(prefix);\n    return this;\n  }\n  public enableVersioning(options: VersioningOptions): this {\n    this.config.enableVersioning(options);\n    return this;\n  }\n}\n";
    // A helper in the application's directory configures it; tests, which discovery skips, configure none.
    let setup = "export function configure(app: INestApplication): void {\n  [1].forEach(() => versions(app));\n}\nexport const versions = async (application) =>\n  application.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });\n";
    let test = "const app = moduleRef.createNestApplication();\napp.setGlobalPrefix(prefix);\n";
    let files = [
        ("sample/cats/src/main.ts", main),
        ("sample/cats/src/setup.ts", setup),
        ("sample/cats/src/cats.controller.ts", CONTROLLER),
        ("packages/core/nest-application.ts", framework),
        ("integration/versioning/e2e/uri-versioning.spec.ts", test),
    ];
    let extraction = extract_files(&files, json!({}));
    assert_eq!(
        table(&extraction),
        ["GET /v1/orders OrdersController.list"],
        "{:?}",
        unresolved(&extraction)
    );
    assert_eq!(unresolved(&extraction), []);
}

#[test]
fn calls_on_what_may_be_the_application_configure_it() {
    let core = "import { NestFactory } from '@nestjs/core';\n";
    let factory = format!("{core}export function createApp() {{\n  return NestFactory.create(AppModule);\n}}\n");
    let main = "import { createApp } from './app.factory';\nconst app = await createApp();\napp.setGlobalPrefix('api');\n";
    let then = format!("{core}NestFactory.create(AppModule).then((app) => app.setGlobalPrefix('api'));\n");
    let awaited = format!("{core}(await NestFactory.create(AppModule)).setGlobalPrefix('api');\n");
    let unused = "export function configure(app) {\n  app.setGlobalPrefix('api');\n}\n";
    // A helper named as the method, called on its parameter, is a use of it, not an implementation forwarding it.
    let same_named = "export function setGlobalPrefix(app) {\n  app.setGlobalPrefix('api');\n}\n";
    let created = format!("{core}const app = await NestFactory.create(AppModule);\n");
    let cases: [&[(&str, &str)]; 5] = [
        &[("src/app.factory.ts", &factory), ("src/main.ts", main)],
        &[("src/main.ts", &then)],
        &[("src/main.ts", &awaited)],
        // A helper that no application is passed to by name may still be given one, through an import or a callback.
        &[("src/main.ts", &created), ("src/setup.ts", unused)],
        &[("src/main.ts", &created), ("src/setup.ts", same_named)],
    ];
    for files in cases {
        let mut files = files.to_vec();
        files.push(("src/orders.controller.ts", CONTROLLER));
        let extraction = extract_files(&files, json!({}));
        assert_eq!(table(&extraction), ["GET /api/orders OrdersController.list"], "{files:?}");
        assert_eq!(unresolved(&extraction), []);
    }
}

#[test]
fn an_application_bootstrapped_below_its_src_folder_is_that_folder_s_parent() {
    let worker = "import { NestFactory } from '@nestjs/core';\nimport { configure } from '../app.common';\nconst app = await NestFactory.create(ApiModule);\nconfigure(app);\n";
    let common = |prefix: &str| format!("export function configure(app) {{\n  app.setGlobalPrefix({prefix});\n}}\n");
    let files = |common: &str| -> Vec<(&'static str, String)> {
        vec![
            ("server/src/workers/api.ts", worker.to_owned()),
            ("server/src/workers/microservices.ts", worker.to_owned()),
            ("server/src/app.common.ts", common.to_owned()),
            ("server/src/controllers/orders.controller.ts", CONTROLLER.to_owned()),
        ]
    };
    let extract = |files: &[(&str, String)], inputs: Value| {
        let files: Vec<(&str, &str)> = files.iter().map(|(path, text)| (*path, text.as_str())).collect();
        extract_files(&files, inputs)
    };
    let extraction = extract(&files(&common("'api'")), json!({}));
    assert_eq!(table(&extraction), ["GET /api/orders OrdersController.list"]);
    assert_eq!(extraction["metadata"]["applications"][0]["root"], "server");
    assert_eq!(
        extraction["metadata"]["applications"][0]["bootstraps"],
        json!(["server/src/workers/api.ts", "server/src/workers/microservices.ts"])
    );
    // A prefix from configuration is the input's, now that the controller is in the application.
    let computed = files(&common("process.env.PREFIX"));
    assert!(table(&extract(&computed, json!({}))).is_empty());
    assert_eq!(
        table(&extract(&computed, json!({"globalPrefix": "api"}))),
        ["GET /api/orders OrdersController.list"]
    );
}

#[test]
fn options_a_spread_may_set_and_handlers_an_ancestor_overrides_are_unresolved() {
    let source = "import { Controller, Get } from '@nestjs/common';\n@Controller({ ...options })\nexport class A {\n  @Get()\n  a() {}\n}\n@Controller({ path: 'safe', ...options })\nexport class B {\n  @Get()\n  b() {}\n}\nabstract class Base {\n  @Get('x')\n  foo() {}\n  @Get('y')\n  bar() {}\n}\nclass Middle extends Base {\n  foo() {}\n}\n@Controller('c')\nexport class C extends Middle {}\n";
    let extraction = extract_files(&[("src/c.controller.ts", source)], json!({}));
    assert_eq!(table(&extraction), ["GET /c/y C.bar"]);
    assert_eq!(
        unresolved(&extraction),
        [
            (
                "unresolved:src/c.controller.ts:A.a".to_owned(),
                "the controller's path is computed".to_owned()
            ),
            (
                "unresolved:src/c.controller.ts:B.b".to_owned(),
                "the controller's path is computed".to_owned()
            ),
            (
                "unresolved:src/c.controller.ts:C.foo".to_owned(),
                "Middle.foo overrides it without a request method decorator".to_owned()
            ),
        ]
    );
}

#[test]
fn controllers_in_unsupported_languages_are_reported_and_the_supported_extensions_are_detected() {
    let files = [("src/page.controller.tsx", CONTROLLER), ("src/orders.controller.mts", CONTROLLER)];
    let root = tempfile::tempdir().unwrap();
    for (path, text) in files {
        fs::create_dir_all(root.path().join("src")).unwrap();
        fs::write(root.path().join(path), text).unwrap();
    }
    let definition = json!({"id": "routes", "extractor": "nestjs-routes", "inputs": {}});
    let cx = testing::context(root.path(), definition).with_files(repository_files(root.path()).unwrap());
    let extraction = testing::extract(&cx, collect).unwrap();
    assert_eq!(table(&extraction), ["GET /orders OrdersController.list"]);
    assert!(
        cx.diagnostics()
            .contains("src/page.controller.tsx: not read: nestjs-routes reads TypeScript controllers (.ts, .mts, .cts), not .tsx"),
        "{}",
        cx.diagnostics()
    );
    for pattern in ["**/*.controller.mts", "**/*.controller.cts"] {
        assert!(descriptor().detects.contains(&pattern), "{pattern}");
    }
}

/// A `.ts` file that is an MPEG transport stream video segment (`seg_000.ts`): 188-byte packets, each starting with the
/// sync byte `0x47`, and bytes that aren't UTF-8.
fn video_segment() -> Vec<u8> {
    let mut packet = [0xff_u8; 188];
    packet[0] = 0x47;
    packet.repeat(4)
}

#[test]
fn a_ts_file_that_is_not_typescript_is_skipped_and_listed() {
    let root = tempfile::tempdir().unwrap();
    fs::create_dir_all(root.path().join("src")).unwrap();
    fs::create_dir_all(root.path().join("apps/console/public/videos")).unwrap();
    fs::write(root.path().join("src/orders.controller.ts"), CONTROLLER).unwrap();
    fs::write(root.path().join("apps/console/public/videos/seg_000.ts"), video_segment()).unwrap();
    fs::write(root.path().join("src/latin1.ts"), b"export const caf\xe9 = 1;\n").unwrap();
    let definition = json!({"id": "routes", "extractor": "nestjs-routes", "inputs": {}});
    let cx = testing::context(root.path(), definition).with_files(repository_files(root.path()).unwrap());
    let extraction = testing::extract(&cx, collect).unwrap();
    assert_eq!(table(&extraction), ["GET /orders OrdersController.list"]);
    assert_eq!(
        extraction["metadata"]["skipped"],
        json!([
            {"file": "apps/console/public/videos/seg_000.ts", "reason": "an MPEG transport stream (video), not TypeScript"},
            {"file": "src/latin1.ts", "reason": "not UTF-8 text, so not TypeScript source"},
        ])
    );
    assert!(
        cx.diagnostics()
            .contains("src/latin1.ts: skipped, as it isn't UTF-8 text: save it as UTF-8 if it is TypeScript source"),
        "{}",
        cx.diagnostics()
    );
    assert!(!cx.diagnostics().contains("seg_000.ts"), "{}", cx.diagnostics());
    assert!(
        extract(&fixtures().join("orders/v1"), json!({}))["metadata"]
            .get("skipped")
            .is_none()
    );
}

#[test]
fn the_descriptor_reads_files_only_and_detects_controllers() {
    let descriptor = descriptor();
    assert_eq!((descriptor.schema, descriptor.renderer), ("api/v0", "api"));
    assert!(descriptor.detects.contains(&"**/*.controller.ts"));
    assert_eq!(relevance(&json!({})), ["**/*.ts", "**/*.mts", "**/*.cts"]);
    assert_eq!(relevance(&json!({"sources": ["apps/api/src"]})), ["apps/api/src"]);
}

#[test]
fn a_revision_without_controllers_is_absent() {
    let empty = tempfile::tempdir().unwrap();
    fs::create_dir_all(empty.path().join("src")).unwrap();
    fs::write(empty.path().join("src/main.ts"), "export const ready = true;\n").unwrap();
    assert_eq!(extract(empty.path(), json!({}))["presence"], "absent");
    assert_eq!(extract(&fixtures().join("orders/v1"), json!({}))["presence"], "present");
}

/// The `api` renderer's scenario fixtures are these revisions' extractions, as the runner normalizes them.
#[test]
fn the_api_renderer_scenario_is_this_extractor_s_output() {
    let renderer = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../renderers/api/fixtures");
    for (revision, name) in [("v1", "nestjs-before.json"), ("v2", "nestjs-after.json")] {
        let extraction = normalize_extraction(&extract(&fixtures().join("orders").join(revision), json!({}))).unwrap();
        golden(&renderer.join(name), &extraction);
    }
}

#[test]
fn exclusions_are_read_when_the_input_says_the_prefix() {
    let health = "import { Controller, Get } from '@nestjs/common';\n@Controller('health')\nexport class HealthController {\n  @Get()\n  check() {}\n}\n";
    let main = |options: &str| {
        format!(
            "import {{ NestFactory }} from '@nestjs/core';\nconst app = await NestFactory.create(AppModule);\napp.setGlobalPrefix(process.env.X ?? 'api', {options});\n"
        )
    };
    let known = main("{ exclude: ['health'] }");
    let files = [
        ("src/main.ts", known.as_str()),
        ("src/health.controller.ts", health),
        ("src/orders.controller.ts", CONTROLLER),
    ];
    assert_eq!(
        table(&extract_files(&files, json!({"globalPrefix": "api"}))),
        ["GET /api/orders OrdersController.list", "GET /health HealthController.check"]
    );
    // Exclusions the source doesn't show may leave out any route: none is prefixed by a guess.
    let unknown = main("{ exclude: unknown }");
    let files = [
        ("src/main.ts", unknown.as_str()),
        ("src/health.controller.ts", health),
        ("src/orders.controller.ts", CONTROLLER),
    ];
    let extraction = extract_files(&files, json!({"globalPrefix": "api"}));
    assert!(table(&extraction).is_empty(), "{:?}", table(&extraction));
    assert!(unresolved(&extraction).contains(&(
        "unresolved:src/health.controller.ts:HealthController.check".to_owned(),
        "an exclusion from the global prefix is computed".to_owned()
    )));
}

#[test]
fn a_controller_with_a_const_type_parameter_has_routes() {
    let source = "import { Controller, Get } from '@nestjs/common';\n@Controller('items')\nexport class C<const T extends string> {\n  @Get()\n  list() {}\n}\n";
    assert_eq!(
        table(&extract_files(&[("src/c.controller.ts", source)], json!({}))),
        ["GET /items C.list"]
    );
}

#[test]
fn inheriting_many_handlers_takes_linear_time() {
    use projections_extractor_nestjs_routing::{STAGE_APPLICATIONS, STAGE_ENTITIES, STAGE_ROUTES, defaults, extract as compose};
    let methods = 100_000;
    let mut source = String::from(
        "import { Controller, Get } from '@nestjs/common';\nabstract class Base {\n  @Get('base')\n  base() {}\n}\n@Controller('c')\nexport class C extends Base {\n",
    );
    for index in 0..methods {
        source.push_str(&format!("  @Get('p{index}')\n  m{index}() {{}}\n"));
    }
    source.push_str("}\n");
    let root = tempfile::tempdir().unwrap();
    fs::create_dir_all(root.path().join("src")).unwrap();
    fs::write(root.path().join("src/c.controller.ts"), source).unwrap();
    let path = root.path().to_owned();
    let (sender, receiver) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        // Only reading the controllers, whose stage inherits handlers: building routes and entities isn't measured.
        let pipeline = |options: &_| {
            defaults(options)
                .without(STAGE_APPLICATIONS)
                .without(STAGE_ROUTES)
                .without(STAGE_ENTITIES)
        };
        let definition = json!({"id": "routes", "extractor": "nestjs-routes", "inputs": {}});
        let cx = testing::context(&path, definition).with_files(repository_files(&path).unwrap());
        let extraction = testing::extract(&cx, |cx| compose(cx, pipeline)).unwrap();
        let _ = sender.send(extraction["metadata"]["controllers"].as_array().unwrap().len());
    });
    let controllers = receiver.recv_timeout(std::time::Duration::from_secs(15)).expect("took over 15 s");
    assert_eq!(controllers, 1);
}

#[test]
fn a_division_after_a_property_named_return_keeps_the_later_handlers() {
    for (access, pattern) in [(".", "/}/"), ("?.", "/}/"), (".", "/\"/")] {
        let source = format!(
            "import {{ Controller, Get }} from '@nestjs/common';\n@Controller('c') export class C {{\n  @Get('first') first() {{ const obj = {{ return: 8 }}; const n = obj{access}return / '['.length; const r = {pattern}; }}\n  @Get('later') later() {{}}\n}}\n"
        );
        let extraction = extract_files(&[("src/c.controller.ts", source.as_str())], json!({}));
        assert_eq!(table(&extraction), ["GET /c/first C.first", "GET /c/later C.later"], "{source}");
    }
}
