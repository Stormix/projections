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
        // A template literal of a `const` string is read as the path it is.
        "GET /store/catalog/promotions/new CatalogController.promotions",
        "GET /store/products/promotions/new CatalogController.promotions",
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
    assert_eq!(extraction["metadata"]["unresolved"], 6);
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

/// Each unresolved entity's ID and data.
fn unresolved_data(extraction: &Value) -> Vec<(String, Value)> {
    extraction["entities"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|entity| entity["kind"] == "unresolved")
        .map(|entity| (entity["id"].as_str().unwrap().to_owned(), entity["data"].clone()))
        .collect()
}

#[test]
fn paths_built_from_static_values_are_read_through_the_repository_s_modules() {
    // A string enum, a sibling member in a template literal, a `const` with an assertion, a namespace and an ESM `.js`
    // specifier, reached through a barrel, a tsconfig path (its JSON with comments and a trailing comma) and `baseUrl`.
    let tsconfig = "{\n  // The workspace's libraries.\n  \"compilerOptions\": {\n    \"baseUrl\": \".\",\n    \"paths\": { \"@app/*\": [\"libs/*/src\"], },\n  },\n}\n";
    let enumeration =
        "export enum ApiPath {\n  Rest = 'rest',\n  Metadata = `${Rest}/metadata`,\n}\nexport const enum Numbered { First, Second }\n";
    let barrel =
        "export * from './api-path.enum';\nexport { ORDERS as ORDERS_PATH } from './segments.js';\nexport * as admin from './admin';\n";
    let segments = "export const ORDERS = 'orders' as const\nexport const ORDER = `${ORDERS}/:id`;\n";
    let admin = "export const Users = 'admin/users';\n";
    let controller = "import { Controller, Get, Post } from '@nestjs/common';\nimport { ApiPath, ORDERS_PATH, admin } from '@app/common';\nimport { ORDER } from 'libs/common/src/segments';\n\n@Controller(ApiPath.Rest)\nexport class OrdersController {\n  @Get(ORDERS_PATH)\n  list() {}\n\n  @Get(ORDER)\n  one() {}\n\n  @Post([`${ORDERS_PATH}/bulk`, ApiPath.Metadata])\n  bulk() {}\n}\n\n@Controller(admin.Users)\nexport class UsersController {\n  @Get()\n  list() {}\n}\n";
    let extraction = extract_files(
        &[
            ("tsconfig.json", tsconfig),
            ("libs/common/src/index.ts", barrel),
            ("libs/common/src/api-path.enum.ts", enumeration),
            ("libs/common/src/segments.ts", segments),
            ("libs/common/src/admin.ts", admin),
            ("apps/api/src/orders.controller.ts", controller),
        ],
        json!({"sources": ["apps"]}),
    );
    assert_eq!(
        table(&extraction),
        [
            "GET /admin/users UsersController.list",
            "GET /rest/orders OrdersController.list",
            "GET /rest/orders/:id OrdersController.one",
            "POST /rest/orders/bulk OrdersController.bulk",
            "POST /rest/rest/metadata OrdersController.bulk",
        ]
    );
    assert_eq!(unresolved(&extraction), []);
}

#[test]
fn only_static_strings_are_read_and_a_cycle_of_references_ends() {
    let controller = |path: &str| {
        format!(
            "import {{ Controller, Get }} from '@nestjs/common';\nimport {{ Loop, Missing }} from './a';\nimport {{ Package }} from 'some-package';\n\nlet Mutable = 'mutable';\nconst Ping = Pong;\nconst Pong = Ping;\nenum Numbered {{ First }}\nconst Routes = {{ list: 'list' }};\nconst Called = route('orders');\nconst Joined = 'a' + 'b';\n\n@Controller({path})\nexport class OrdersController {{\n  @Get()\n  list() {{}}\n}}\n"
        )
    };
    // Two modules that re-export everything from each other, neither declaring the name.
    let a = "export * from './b';\nexport const Loop = Missing;\nimport { Missing } from './b';\n";
    let b = "export * from './a';\n";
    for path in [
        "Mutable",
        "Ping",
        "Numbered.First",
        "Routes.list",
        "Called",
        "Joined",
        "Loop",
        "Missing",
        "Package",
        "`${Ping}/x`",
        "Undeclared",
    ] {
        let source = controller(path);
        let extraction = extract_files(
            &[("src/a.ts", a), ("src/b.ts", b), ("src/orders.controller.ts", &source)],
            json!({}),
        );
        assert!(table(&extraction).is_empty(), "{path}: {:?}", table(&extraction));
        assert_eq!(
            unresolved(&extraction),
            [(
                "unresolved:src/orders.controller.ts:OrdersController.list".to_owned(),
                "the controller's path is computed".to_owned()
            )],
            "{path}"
        );
    }
    // Through the same cycle, a name one of the modules declares is found.
    let a = "export * from './b';\nexport const Found: string = 'found';\n";
    let controller = "import { Controller, Get } from '@nestjs/common';\nimport { Found } from './b';\n@Controller(Found)\nexport class OrdersController {\n  @Get()\n  list() {}\n}\n";
    let extraction = extract_files(
        &[("src/a.ts", a), ("src/b.ts", b), ("src/orders.controller.ts", controller)],
        json!({}),
    );
    assert_eq!(table(&extraction), ["GET /found OrdersController.list"]);
}

#[test]
fn a_computed_path_keeps_its_method_the_rest_of_its_path_and_its_guards() {
    let source = "import { Controller, Get, Post, UseGuards, UseInterceptors } from '@nestjs/common';\n\n@UseGuards(JwtAuthGuard)\n@Controller(process.env.BASE)\nexport class OrdersController {\n  @UseGuards(RolesGuard)\n  @UseInterceptors(CacheInterceptor)\n  @Get([':id', ':id/items'])\n  one() {}\n}\n\n@Controller('carts')\nexport class CartsController {\n  @Post(route('checkout'))\n  checkout() {}\n}\n";
    let extraction = extract_files(&[("src/orders.controller.ts", source)], json!({}));
    assert!(table(&extraction).is_empty());
    let unresolved = unresolved_data(&extraction);
    let (id, one) = &unresolved[1];
    assert_eq!(id, "unresolved:src/orders.controller.ts:OrdersController.one");
    assert_eq!(one["verbs"], json!(["GET"]));
    assert_eq!(one["paths"], json!(["/${process.env.BASE}/:id", "/${process.env.BASE}/:id/items"]));
    assert_eq!(one["guards"], json!(["JwtAuthGuard", "RolesGuard"]));
    assert_eq!(one["interceptors"], json!(["CacheInterceptor"]));
    assert_eq!(
        one["signature"],
        "the controller's path is computed: process.env.BASE; GET /${process.env.BASE}/:id, /${process.env.BASE}/:id/items guards [JwtAuthGuard, RolesGuard] interceptors [CacheInterceptor]"
    );
    let (id, checkout) = &unresolved[0];
    assert_eq!(id, "unresolved:src/orders.controller.ts:CartsController.checkout");
    assert_eq!(checkout["verbs"], json!(["POST"]));
    assert_eq!(checkout["paths"], json!(["/carts/${route('checkout')}"]));
    assert_eq!(checkout["guards"], json!([]));
}

#[test]
fn static_values_follow_typescript_s_scoping_and_stay_bounded() {
    let controller = |before: &str, path: &str| {
        format!(
            "import {{ Controller, Get }} from '@nestjs/common';\n{before}\n@Controller({path})\nexport class C {{\n  @Get()\n  list() {{}}\n}}\n"
        )
    };
    let routes = |files: &[(&str, &str)]| table(&extract_files(files, json!({})));
    let orders = ["GET /orders C.list"];
    // A declarator after one the reader doesn't read is still read.
    let source = controller("import { ORDERS } from './constants';", "ORDERS");
    let constants = "export const LIMIT = 10, ORDERS = 'orders';\n";
    assert_eq!(routes(&[("src/constants.ts", constants), ("src/c.controller.ts", &source)]), orders);
    // A module's private declaration doesn't hide the export it re-exports under the same name.
    let source = controller("import { PATH } from './barrel';", "PATH");
    let barrel = "const PATH = 'internal';\nexport * from './public';\n";
    let public = "export const PATH = 'orders';\n";
    let files = [
        ("src/barrel.ts", barrel),
        ("src/public.ts", public),
        ("src/c.controller.ts", &source),
    ];
    assert_eq!(routes(&files), orders);
    // An enum member's sibling isn't the module's binding of the same name.
    let source = controller("enum E { Part = 'orders', Full = `${Part}/:id` }\nconst Part = E.Full;", "Part");
    assert_eq!(routes(&[("src/c.controller.ts", &source)]), ["GET /orders/:id C.list"]);
    // A later base in an `extends` list keeps the paths an earlier one maps.
    let source = controller("import { ORDERS } from '@paths';", "ORDERS");
    let files = [
        (
            "tsconfig.json",
            "{ \"extends\": [\"./tsconfig.paths.json\", \"./tsconfig.strict.json\"] }\n",
        ),
        (
            "tsconfig.paths.json",
            "{ \"compilerOptions\": { \"paths\": { \"@paths\": [\"src/paths.ts\"] } } }\n",
        ),
        ("tsconfig.strict.json", "{ \"compilerOptions\": { \"strict\": true } }\n"),
        ("src/paths.ts", "export const ORDERS = 'orders';\n"),
        ("src/c.controller.ts", &source),
    ];
    assert_eq!(routes(&files), orders);
    // Inside a function, a parameter may shadow the module's constant.
    let nested = "import { Controller, Get } from '@nestjs/common';\nconst PREFIX = 'public';\nexport function make(PREFIX: string) {\n  @Controller(PREFIX)\n  class C {\n    @Get()\n    list() {}\n  }\n  return C;\n}\n";
    assert!(routes(&[("src/c.controller.ts", nested)]).is_empty());
    // A template that repeats another, nested, grows past any path's length and stays computed.
    let mut repeated = "const P0 = 'x';\n".to_owned();
    for level in 1..=5 {
        let previous = format!("${{P{}}}", level - 1).repeat(100);
        repeated.push_str(&format!("const P{level} = `{previous}`;\n"));
    }
    let source = controller(&repeated, "P5");
    let extraction = extract_files(&[("src/c.controller.ts", &source)], json!({}));
    assert!(table(&extraction).is_empty());
    assert_eq!(
        unresolved(&extraction),
        [(
            "unresolved:src/c.controller.ts:C.list".to_owned(),
            "the controller's path is computed".to_owned()
        )]
    );
}

#[test]
fn a_tsconfig_maps_module_specifiers_as_typescript_does() {
    let controller = |import: &str| {
        format!(
            "import {{ Controller, Get }} from '@nestjs/common';\n{import}\n@Controller(ORDERS)\nexport class C {{\n  @Get()\n  list() {{}}\n}}\n"
        )
    };
    let routes = |files: &[(&str, &str)]| table(&extract_files(files, json!({})));
    let wrong = "export const ORDERS = 'wrong';\n";
    let orders = ["GET /orders C.list"];
    // Only the best matching pattern's targets are tried: one that's absent doesn't fall through to a shorter prefix.
    let source = controller("import { ORDERS } from '@app/orders';");
    let tsconfig = "{ \"compilerOptions\": { \"paths\": { \"@app/orders\": [\"libs/absent.ts\"], \"@app/*\": [\"libs/*\"] } } }\n";
    let files = [
        ("tsconfig.json", tsconfig),
        ("libs/orders.ts", wrong),
        ("src/c.controller.ts", &source),
    ];
    assert!(routes(&files).is_empty());
    // An inherited pattern's targets are relative to the `baseUrl` a later tsconfig sets.
    let source = controller("import { ORDERS } from '@paths/paths';");
    let base = "{ \"compilerOptions\": { \"baseUrl\": \".\", \"paths\": { \"@paths/*\": [\"src/*\"] } } }\n";
    let files = [
        ("tsconfig.base.json", base),
        (
            "tsconfig.json",
            "{ \"extends\": \"./tsconfig.base.json\", \"compilerOptions\": { \"baseUrl\": \"./app\" } }\n",
        ),
        ("src/paths.ts", wrong),
        ("app/src/paths.ts", "export const ORDERS = 'orders';\n"),
        ("app/src/c.controller.ts", &source),
    ];
    assert_eq!(routes(&files), orders);
    // A `baseUrl` outside the checkout maps nothing, rather than the tsconfig's own directory.
    let source = controller("import { ORDERS } from '@path';");
    let tsconfig = "{ \"compilerOptions\": { \"baseUrl\": \"../..\", \"paths\": { \"@path\": [\"inside.ts\"] } } }\n";
    let files = [
        ("apps/tsconfig.json", tsconfig),
        ("apps/inside.ts", wrong),
        ("apps/c.controller.ts", &source),
    ];
    assert!(routes(&files).is_empty());
    // Bases many tsconfigs share are each read once: eight levels of sixteen, every one extending the whole next level.
    let level = |depth: usize| (0..16).map(move |index| format!("t{depth}-{index}.json"));
    let extending = |depth: usize| {
        let bases: Vec<String> = level(depth).map(|base| format!("\"./{base}\"")).collect();
        format!("{{ \"extends\": [{}] }}\n", bases.join(", "))
    };
    let mut configs = vec![("tsconfig.json".to_owned(), extending(1))];
    for depth in 1..8 {
        configs.extend(level(depth).map(|config| (config, extending(depth + 1))));
    }
    let paths = "{ \"compilerOptions\": { \"paths\": { \"@paths\": [\"src/paths.ts\"] } } }\n";
    configs.extend(level(8).map(|config| (config, paths.to_owned())));
    let source = controller("import { ORDERS } from '@paths';");
    let mut files: Vec<(&str, &str)> = configs.iter().map(|(path, text)| (path.as_str(), text.as_str())).collect();
    files.push(("src/paths.ts", "export const ORDERS = 'orders';\n"));
    files.push(("src/c.controller.ts", &source));
    assert_eq!(routes(&files), orders);
}

#[test]
fn static_values_are_read_as_typescript_declares_and_exports_them() {
    let controller = |before: &str, path: &str| {
        format!(
            "import {{ Controller, Get }} from '@nestjs/common';\n{before}\n@Controller({path})\nexport class C {{\n  @Get()\n  list() {{}}\n}}\n"
        )
    };
    let routes = |files: &[(&str, &str)]| table(&extract_files(files, json!({})));
    let orders = ["GET /orders C.list"];
    // An ambient `const` without a semicolon ends at its line: it has no value, and the next declaration is read.
    let ambient = "declare const PREFIX: string\nconst ORDERS = 'orders';";
    assert_eq!(routes(&[("src/c.controller.ts", &controller(ambient, "ORDERS"))]), orders);
    assert!(routes(&[("src/c.controller.ts", &controller(ambient, "PREFIX"))]).is_empty());
    // A module's own exported `let` is what it exports by that name, not a re-exported module's `const`.
    let source = controller("import { PATH } from './barrel';", "PATH");
    let files = [
        ("src/barrel.ts", "export let PATH = 'dynamic';\nexport * from './public';\n"),
        ("src/public.ts", "export const PATH = 'orders';\n"),
        ("src/c.controller.ts", &source),
    ];
    assert!(routes(&files).is_empty());
    // Of `paths` patterns with prefixes as long, the first written is TypeScript's.
    let source = controller("import { ORDERS } from '@app/orders/special';", "ORDERS");
    let tsconfig = "{ \"compilerOptions\": { \"paths\": { \"@app/*/special\": [\"right/*\"], \"@app/*\": [\"wrong/*\"] } } }\n";
    let files = [
        ("tsconfig.json", tsconfig),
        ("right/orders.ts", "export const ORDERS = 'orders';\n"),
        ("wrong/orders/special.ts", "export const ORDERS = 'wrong';\n"),
        ("src/c.controller.ts", &source),
    ];
    assert_eq!(routes(&files), orders);
    // An enum member that repeats a sibling, nested, is read once per member however often it's repeated.
    let mut members = vec!["P0 = 'orders'".to_owned()];
    for level in 1..=5 {
        members.push(format!("P{level} = `${{P{}}}`", level - 1));
    }
    let mut empty = vec!["Q0 = ''".to_owned()];
    for level in 1..=5 {
        empty.push(format!("Q{level} = `{}`", format!("${{Q{}}}", level - 1).repeat(100)));
    }
    let enums = format!("enum E {{ {} }}\nenum F {{ {} }}", members.join(", "), empty.join(", "));
    let path = "`${E.P5}${F.Q5}`";
    assert_eq!(routes(&[("src/c.controller.ts", &controller(&enums, path))]), orders);
    // A value read first through a long search of modules without it still reads as an alias's, deeper in.
    let source = "import { Controller, Get } from '@nestjs/common';\nimport { PATH } from './barrel';\nconst ALIAS = PATH;\n@Controller(PATH)\nexport class A {\n  @Get()\n  list() {}\n}\n@Controller(ALIAS)\nexport class B {\n  @Get()\n  list() {}\n}\n";
    let chain: Vec<(String, String)> = (1..=20)
        .map(|level| (format!("src/d{level}.ts"), format!("export * from './d{}';\n", level + 1)))
        .collect();
    let mut files: Vec<(&str, &str)> = chain.iter().map(|(path, text)| (path.as_str(), text.as_str())).collect();
    files.push(("src/barrel.ts", "export * from './d1';\nexport * from './public';\n"));
    files.push(("src/public.ts", "export const PATH = 'orders';\n"));
    files.push(("src/c.controller.ts", source));
    assert_eq!(routes(&files), ["GET /orders A.list", "GET /orders B.list"]);
    // A module's own exported generator or destructured `const` is what it exports by that name; a destructuring
    // declarator doesn't end its declaration; and a line starting with `*` goes on multiplying.
    for barrel in [
        "export function* PATH() {}\nexport * from './public';\n",
        "export const { PATH } = config;\nexport * from './public';\n",
    ] {
        let source = controller("import { PATH } from './barrel';", "PATH");
        let files = [
            ("src/barrel.ts", barrel),
            ("src/public.ts", "export const PATH = 'orders';\n"),
            ("src/c.controller.ts", &source),
        ];
        assert!(routes(&files).is_empty(), "{barrel}");
    }
    let destructured = controller("const { ignored } = config, ORDERS = 'orders';", "ORDERS");
    assert_eq!(routes(&[("src/c.controller.ts", &destructured)]), orders);
    // A name in a destructuring default is read, not declared.
    let source = controller("import { PATH } from './barrel';", "PATH");
    let files = [
        (
            "src/barrel.ts",
            "const PATH = 'private';\nexport const { x = PATH } = {};\nexport * from './public';\n",
        ),
        ("src/public.ts", "export const PATH = 'orders';\n"),
        ("src/c.controller.ts", &source),
    ];
    assert_eq!(routes(&files), orders);
    let multiplied = controller("const BASE: any = '2';\nconst PATH = BASE\n* 3;", "PATH as any");
    assert!(routes(&[("src/c.controller.ts", &multiplied)]).is_empty());
    // A module's own exported namespace is what it exports by that name, not a re-exported module's enum; an enum it
    // merges with is still read.
    let source = controller("import { Paths } from './barrel';", "Paths.Rest");
    for keyword in ["namespace", "module"] {
        let barrel = format!("export {keyword} Paths {{\n  export const Rest = process.env.REST;\n}}\nexport * from './public';\n");
        let files = [
            ("src/barrel.ts", barrel.as_str()),
            ("src/public.ts", "export enum Paths { Rest = 'orders' }\n"),
            ("src/c.controller.ts", &source),
        ];
        assert!(routes(&files).is_empty(), "{keyword}");
    }
    let merged = "export enum Paths { Rest = 'orders' }\nexport namespace Paths {\n  export function helper() {}\n}\n";
    let files = [("src/barrel.ts", merged), ("src/c.controller.ts", &source)];
    assert_eq!(routes(&files), orders);
    // A specifier without an extension names `.ts` or a folder's `index.ts`, never `.mts`.
    let source = controller("import { ORDERS } from './paths';", "ORDERS");
    let files = [
        ("src/paths.mts", "export const ORDERS = 'wrong';\n"),
        ("src/paths/index.ts", "export const ORDERS = 'orders';\n"),
        ("src/c.controller.ts", &source),
    ];
    assert_eq!(routes(&files), orders);
    // A JavaScript file it may name before a folder's index, or the folder's own `package.json`, leaves it unread.
    for (unread, text) in [
        ("src/paths.js", "export const ORDERS = 'actual';\n"),
        ("src/paths/package.json", "{ \"main\": \"./actual.js\" }\n"),
    ] {
        let files = [
            (unread, text),
            ("src/paths/index.ts", "export const ORDERS = 'wrong';\n"),
            ("src/c.controller.ts", &source),
        ];
        assert!(routes(&files).is_empty(), "{unread}");
    }
    // Of a `paths` pattern's targets, the first that names a module is TypeScript's, read here or not.
    let source = controller("import { ORDERS } from '@paths';", "ORDERS");
    let files = [
        (
            "tsconfig.json",
            "{ \"compilerOptions\": { \"paths\": { \"@paths\": [\"first\", \"second\"] } } }\n",
        ),
        ("first.tsx", "export const ORDERS = 'first';\n"),
        ("second.ts", "export const ORDERS = 'wrong';\n"),
        ("src/c.controller.ts", &source),
    ];
    assert!(routes(&files).is_empty());
    // `const` in an assertion or a type parameter declares nothing.
    let asserted = "let PATH = 'old';\n'checked' as const\nPATH = 'first';\nPATH = 'actual';";
    assert!(routes(&[("src/c.controller.ts", &controller(asserted, "PATH"))]).is_empty());
    let parameter = "import { PREFIX } from './paths';\nclass Holder<const PREFIX extends string> {}";
    let files = [
        ("src/paths.ts", "export const PREFIX = 'orders';\n"),
        ("src/c.controller.ts", &controller(parameter, "PREFIX")),
    ];
    assert_eq!(routes(&files), orders);
}

#[test]
fn static_values_are_read_only_inside_the_checkout_and_never_through_a_symlink() {
    let parent = tempfile::tempdir().unwrap();
    let (root, outside) = (parent.path().join("repo"), parent.path().join("outside"));
    let write = |path: &Path, text: &str| {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    };
    write(&outside.join("secret.ts"), "export const SECRET = 'leaked';\n");
    write(
        &outside.join("tsconfig.base.json"),
        "{ \"compilerOptions\": { \"baseUrl\": \".\", \"paths\": { \"@leak\": [\"secret.ts\"] } } }\n",
    );
    // A package's tsconfig isn't followed, even one a checkout holds.
    write(
        &root.join("node_modules/@tsconfig/node20/tsconfig.json"),
        "{ \"compilerOptions\": { \"baseUrl\": \"../../..\", \"paths\": { \"@pkg\": [\"src/inside.ts\"] } } }\n",
    );
    write(
        &root.join("tsconfig.json"),
        "{ \"extends\": [\"../outside/tsconfig.base.json\", \"@tsconfig/node20/tsconfig.json\"] }\n",
    );
    write(
        &root.join("apps/tsconfig.json"),
        "{ \"compilerOptions\": { \"baseUrl\": \"../..\", \"paths\": { \"@up/*\": [\"../../outside/*\"] } } }\n",
    );
    write(&root.join("src/inside.ts"), "export const INSIDE = 'inside';\n");
    let controller = |name: &str, import: &str| {
        format!(
            "import {{ Controller, Get }} from '@nestjs/common';\n{import}\n@Controller(VALUE)\nexport class {name} {{\n  @Get()\n  list() {{}}\n}}\n"
        )
    };
    let mut leaks = vec![
        (
            "src/relative.controller.ts",
            "Relative",
            "import { SECRET as VALUE } from '../../outside/secret';",
        ),
        ("src/extended.controller.ts", "Extended", "import { SECRET as VALUE } from '@leak';"),
        ("src/package.controller.ts", "Package", "import { INSIDE as VALUE } from '@pkg';"),
        ("apps/up.controller.ts", "Up", "import { SECRET as VALUE } from '@up/secret';"),
        (
            "apps/base.controller.ts",
            "Base",
            "import { SECRET as VALUE } from 'outside/secret';",
        ),
    ];
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(outside.join("secret.ts"), root.join("src/link.ts")).unwrap();
        std::os::unix::fs::symlink(&outside, root.join("src/linked")).unwrap();
        leaks.push(("src/link.controller.ts", "Link", "import { SECRET as VALUE } from './link';"));
        leaks.push((
            "src/linked.controller.ts",
            "Linked",
            "import { SECRET as VALUE } from './linked/secret';",
        ));
    }
    for (path, name, import) in &leaks {
        write(&root.join(path), &controller(name, import));
    }
    // The same read, inside the checkout, is read.
    write(
        &root.join("src/inside.controller.ts"),
        &controller("Inside", "import { INSIDE as VALUE } from './inside';"),
    );
    // Selected, the links are reached only through imports: the files stage itself refuses to read a symlink.
    let extraction = extract(&root, json!({"sources": ["src/*.controller.ts", "apps/*.controller.ts"]}));
    assert_eq!(table(&extraction), ["GET /inside Inside.list"]);
    let reasons = unresolved(&extraction);
    assert_eq!(reasons.len(), leaks.len(), "{reasons:?}");
    for (path, name, _) in &leaks {
        let id = format!("unresolved:{path}:{name}.list");
        assert!(
            reasons.contains(&(id.clone(), "the controller's path is computed".to_owned())),
            "{id}: {reasons:?}"
        );
    }
}
