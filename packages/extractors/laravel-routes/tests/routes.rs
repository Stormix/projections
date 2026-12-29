//! `helpdesk/v1` and `v2` are a Laravel 11 helpdesk's routes a few changes apart, registered by `bootstrap/app.php`;
//! `legacy` is a Laravel 10 application whose `RouteServiceProvider` registers its route files and whose `Http\Kernel`
//! declares its middleware. The renderer scenario's fixtures are the golden extractions; regenerate them with
//! `PROJECTIONS_UPDATE_GOLDEN=1 cargo test -p projections-extractor-laravel-routes`. Each extraction runs the built-in's
//! program with this machine's PHP, as an extraction does.

mod common;

use projections_extractor_laravel_routes::{collect, programs, requires_trust};
use projections_extractor_sdk::normalize_extraction;
use projections_extractor_sdk::testing::{self, golden};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

fn fixtures() -> PathBuf {
    projections_extractor_sdk::canonical(&Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")).unwrap()
}

fn extract_diagnosed(root: &Path, inputs: Value) -> (Value, String) {
    let cx = common::context(&projections_extractor_sdk::canonical(root).unwrap(), inputs);
    let extraction = testing::extract(&cx, collect).unwrap();
    (extraction, cx.diagnostics())
}

fn extract(root: &Path, inputs: Value) -> Value {
    extract_diagnosed(root, inputs).0
}

/// Each entity as `label  signature`.
fn table(extraction: &Value, kind: &str) -> Vec<String> {
    extraction["entities"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| e["kind"] == kind)
        .map(|e| format!("{}  {}", e["label"].as_str().unwrap(), e["data"]["signature"].as_str().unwrap()))
        .collect()
}

fn has(table: &[String], line: &str) {
    assert!(table.iter().any(|l| l == line), "{line} not in {table:#?}");
}

#[test]
fn expands_groups_resources_and_registration_as_route_list_does() {
    let extraction = extract(&fixtures().join("helpdesk/v2"), json!({}));
    assert_eq!(extraction["presence"], "present");
    let routes = table(&extraction, "route");
    let c = "App\\Http\\Controllers";
    for line in [
        // `withRouting(web:)` puts routes/web.php in the web group, and the auth.php it requires with it.
        "GET|HEAD /  Closure as home middleware [web]".to_owned(),
        "GET|HEAD /about  view about as about middleware [web]".to_owned(),
        "ANY /help  redirect /docs/getting-started 302 middleware [web]".to_owned(),
        format!("POST /logout  {c}\\Auth\\SessionController@destroy as logout middleware [web, auth]"),
        format!("POST /login  {c}\\Auth\\SessionController@store middleware [web, guest, throttle:login]"),
        // A resource's actions, with `middlewareFor` on one of them.
        format!("GET|HEAD /tickets/create  {c}\\TicketController@create as tickets.create middleware [web, auth, verified]"),
        format!(
            "DELETE /tickets/{{ticket}}  {c}\\TicketController@destroy as tickets.destroy middleware [web, auth, verified, can:delete,ticket]"
        ),
        // A shallow nested resource's member routes are at its own path.
        format!(
            "POST /tickets/{{ticket}}/comments  {c}\\CommentController@store as tickets.comments.store middleware [web, auth, verified]"
        ),
        format!("PUT|PATCH /comments/{{comment}}  {c}\\CommentController@update as comments.update middleware [web, auth, verified]"),
        format!("GET|HEAD /settings/profile/edit  {c}\\Settings\\ProfileController@edit as profile.edit middleware [web, auth, verified]"),
        // A controller group's methods, a named prefix group's names, and constraints.
        format!(
            "GET|HEAD /admin/teams/{{team:slug}}  {c}\\Admin\\TeamController@show as admin.teams.show middleware [web, auth, can:administer, password.confirm]"
        ),
        format!(
            "GET|HEAD /admin/reports/{{period}}  {c}\\Admin\\ReportController@show as admin.reports.show middleware [web, auth, can:administer, password.confirm] where {{period: week|month|quarter}}"
        ),
        format!(
            "PATCH /tickets/{{ticket}}/close  {c}\\TicketController@close as tickets.close middleware [web, auth, verified] where {{ticket: [0-9]+}}"
        ),
        format!("GET|HEAD /  {c}\\StatusPageController@show as status.show middleware [web] domain {{team}}.status.example.test"),
        format!("GET|HEAD /dev/mail-preview  {c}\\Dev\\MailPreviewController middleware [web] if (app()->environment('local'))"),
        // `withRouting(api:)` prefixes `api` and adds the api group; `apiResource` has no create or edit.
        format!(
            "GET|HEAD /api/v2/tickets/{{ticket}}  {c}\\Api\\V2\\TicketController@show as api.v2.tickets.show middleware [api, auth:sanctum, ability:tickets:read]"
        ),
        "GET|HEAD /api/status  Closure middleware [api] withoutMiddleware [throttle:api]".to_owned(),
        "GET|HEAD /up  health check".to_owned(),
        // `then:` registers routes/webhooks.php under its own group; a loop over a literal list is expanded.
        format!("POST /webhooks/mail/ses  {c}\\Webhooks\\MailWebhookController@handle as webhooks.mail.ses middleware [webhooks]"),
    ] {
        has(&routes, &line);
    }
    assert!(
        !routes.iter().any(|r| r.starts_with("GET|HEAD /api/v1/tickets/create")),
        "{routes:#?}"
    );
    // routes/console.php declares commands, not routes.
    let files = &extraction["metadata"]["applications"][0]["files"];
    assert_eq!(files.as_array().unwrap().len(), 4, "{files}");
}

#[test]
fn middleware_configuration_and_unexpanded_declarations_are_entities() {
    let (extraction, diagnostics) = extract_diagnosed(&fixtures().join("helpdesk/v2"), json!({}));
    let middleware = table(&extraction, "middleware");
    has(
        &middleware,
        "web  append App\\Http\\Middleware\\HandleInertiaRequests, append Illuminate\\Http\\Middleware\\AddLinkHeadersForPreloadedAssets",
    );
    has(&middleware, "ability  Laravel\\Sanctum\\Http\\Middleware\\CheckForAnyAbility");
    has(
        &middleware,
        "webhooks  App\\Http\\Middleware\\VerifyWebhookSignature, throttle:120,1",
    );
    has(&middleware, "validateCsrfTokens  except: ['webhooks/*']");
    let unresolved = table(&extraction, "unresolved");
    assert_eq!(unresolved, ["Route::feeds()  a Route method Projections doesn't expand"]);
    assert!(diagnostics.contains("1 routing declarations weren't expanded"), "{diagnostics}");
}

#[test]
fn an_older_application_s_provider_kernel_and_unregistered_files_are_read() {
    let (extraction, diagnostics) = extract_diagnosed(&fixtures().join("legacy"), json!({}));
    let routes = table(&extraction, "route");
    // The provider's `namespace` qualifies string actions; `Route::group([...])` nests its attributes.
    has(
        &routes,
        "GET|HEAD /  App\\Http\\Controllers\\HomeController@index as home middleware [web]",
    );
    has(
        &routes,
        "GET|HEAD /account/invoices/{invoice}  App\\Http\\Controllers\\Billing\\InvoiceController@show as account.invoices.show middleware [web, auth]",
    );
    has(&routes, "GET|HEAD /api/user  Closure middleware [api, auth:sanctum]");
    has(
        &routes,
        "GET|HEAD /partners/{partner}  App\\Http\\Controllers\\PartnerController@show",
    );
    let middleware = table(&extraction, "middleware");
    has(
        &middleware,
        "api  throttle:api, Illuminate\\Routing\\Middleware\\SubstituteBindings",
    );
    has(&middleware, "auth  App\\Http\\Middleware\\Authenticate");
    has(
        &table(&extraction, "unresolved"),
        "Auth::routes(['register' => false])  adds a package's routes, which aren't expanded",
    );
    assert!(diagnostics.contains("routes/partners.php isn't registered"), "{diagnostics}");
    assert_eq!(
        extraction["metadata"]["applications"][0]["registration"],
        "app/Providers/RouteServiceProvider.php"
    );
}

#[test]
fn only_laravel_applications_are_read_and_a_revision_without_routes_is_absent() {
    let root = tempfile::tempdir().unwrap();
    let write = |path: &str, text: &str| {
        let full = root.path().join(path);
        std::fs::create_dir_all(full.parent().unwrap()).unwrap();
        std::fs::write(full, text).unwrap();
    };
    write("shop/composer.json", r#"{"require": {"laravel/framework": "^11.0"}}"#);
    write("shop/routes/web.php", "<?php\nRoute::get('/cart', CartController::class);\n");
    write("tool/composer.json", r#"{"require": {"illuminate/routing": "^11.0"}}"#);
    write("tool/routes/web.php", "<?php\nRoute::get('/tool', ToolController::class);\n");
    let extraction = extract(root.path(), json!({}));
    let ids: Vec<&str> = extraction["entities"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids, ["route:shop:/cart GET|HEAD"]);
    let empty = tempfile::tempdir().unwrap();
    assert_eq!(extract(empty.path(), json!({}))["presence"], "absent");
}

/// The `api` renderer's scenario fixtures are these revisions' extractions, as the runner normalizes them.
#[test]
fn the_api_renderer_scenario_is_this_extractor_s_output() {
    let renderer = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../renderers/api/fixtures");
    for (revision, name) in [("v1", "laravel-before.json"), ("v2", "laravel-after.json")] {
        let extraction = normalize_extraction(&extract(&fixtures().join("helpdesk").join(revision), json!({}))).unwrap();
        golden(&renderer.join(name), &extraction);
    }
}

#[test]
fn a_registration_alone_presents_the_routes_it_loads_as_laravel_keeps_them() {
    let root = tempfile::tempdir().unwrap();
    let write = |path: &str, text: &str| {
        let full = root.path().join(path);
        std::fs::create_dir_all(full.parent().unwrap()).unwrap();
        std::fs::write(full, text).unwrap();
    };
    write("composer.json", r#"{"require": {"laravel/framework": "^11.0"}}"#);
    // No routes/ directory: the routing callback loads a file of its own.
    write(
        "bootstrap/app.php",
        "<?php\nreturn Application::configure(basePath: dirname(__DIR__))\n    ->withRouting(using: function () {\n        Route::middleware('api')->group(base_path('app/Http/Routes/api.php'));\n    })\n    ->create();\n",
    );
    write(
        "app/Http/Routes/api.php",
        "<?php\n\
         Route::get('/status', 'StatusController@old');\n\
         Route::get('/status', 'StatusController@show');\n\
         Route::get('/reports', ['uses' => 'ReportController@index', 'as' => 'reports', 'middleware' => ['auth', 'can:report']]);\n\
         Route::resource('tickets', TicketController::class)->only(['index', 'destroy'])->withoutMiddlewareFor('destroy', 'api');\n\
         if (true) {\n    return;\n}\n\
         Route::get('/unreachable', 'UnreachableController@show');\n",
    );
    let (extraction, _) = extract_diagnosed(root.path(), json!({"application": "."}));
    assert_eq!(extraction["presence"], "present");
    let routes = table(&extraction, "route");
    // The later registration of `/status` replaces the earlier, as Laravel's route collection does.
    assert_eq!(
        routes.iter().filter(|line| line.starts_with("GET|HEAD /status")).count(),
        1,
        "{routes:#?}"
    );
    has(&routes, "GET|HEAD /status  StatusController@show middleware [api]");
    has(
        &routes,
        "GET|HEAD /reports  ReportController@index as reports middleware [api, auth, can:report]",
    );
    has(
        &routes,
        "GET|HEAD /tickets  TicketController@index as tickets.index middleware [api]",
    );
    has(
        &routes,
        "DELETE /tickets/{ticket}  TicketController@destroy as tickets.destroy middleware [api] withoutMiddleware [api]",
    );
    assert!(!routes.iter().any(|line| line.contains("/unreachable")), "{routes:#?}");
}

#[test]
fn a_route_whose_constraint_is_a_constant_or_computed_is_listed_once() {
    let root = tempfile::tempdir().unwrap();
    let write = |path: &str, text: &str| {
        let full = root.path().join(path);
        std::fs::create_dir_all(full.parent().unwrap()).unwrap();
        std::fs::write(full, text).unwrap();
    };
    write(
        "composer.json",
        r#"{"require": {"laravel/framework": "^11.0"}, "autoload": {"psr-4": {"App\\": ["app/", "legacy/"]}}}"#,
    );
    // A typed constant, as PHP 8.3 writes it, in the file PSR-4 maps the class to.
    write(
        "app/Helpers/Uuid.php",
        "<?php\n\nnamespace App\\Helpers;\n\nclass Uuid\n{\n    public const string REGEX = '[0-9a-f]{8}-[0-9a-f]{4}';\n}\n",
    );
    // Composer loads the first mapped file that exists: a later one is never read, even when the first's constant
    // isn't a literal.
    write(
        "legacy/Helpers/Uuid.php",
        "<?php\nnamespace App\\Helpers;\nclass Uuid { const REGEX = 'legacy'; }\n",
    );
    write(
        "app/Helpers/Ids.php",
        "<?php\nnamespace App\\Helpers;\nclass Ids { const PATTERN = self::BASE . '+'; }\n",
    );
    write(
        "legacy/Helpers/Ids.php",
        "<?php\nnamespace App\\Helpers;\nclass Ids { const PATTERN = 'legacy'; }\n",
    );
    // The class is the one its namespace declares, not another of the same short name in the file.
    write(
        "app/Helpers/Slug.php",
        "<?php\nnamespace Legacy { class Slug { const REGEX = 'legacy'; } }\nnamespace App\\Helpers { class Slug { const REGEX = '[a-z-]+'; } }\n",
    );
    write(
        "routes/web.php",
        "<?php\n\
         use App\\Helpers\\Uuid;\n\
         Route::get('songs/{song}/play-url', PlayUrlController::class)->where(['song' => Uuid::REGEX]);\n\
         Route::put('songs/{song}/rating', RateSongController::class)->where('song', Uuid::REGEX);\n\
         Route::get('albums/{album}', AlbumController::class)->where('album', config('routes.album'));\n\
         Route::get('artists/{artist}', ArtistController::class)->whereIn('artist', Artists::NAMES);\n\
         Route::get('ids/{id}', IdController::class)->where('id', \\App\\Helpers\\Ids::PATTERN);\n\
         Route::get('slugs/{slug}', SlugController::class)->where('slug', \\App\\Helpers\\Slug::REGEX);\n\
         Route::get('codes/{code}', CodeController::class)->where(expression: config('routes.code  pattern'),\n    name: 'code');\n",
    );
    let (extraction, diagnostics) = extract_diagnosed(root.path(), json!({}));
    let routes = table(&extraction, "route");
    let pattern = "[0-9a-f]{8}-[0-9a-f]{4}";
    assert_eq!(
        routes,
        [
            "GET|HEAD /albums/{album}  AlbumController middleware [web] computed where('album', config('routes.album'))".to_owned(),
            "GET|HEAD /artists/{artist}  ArtistController middleware [web] computed whereIn('artist', Artists::NAMES)".to_owned(),
            "GET|HEAD /codes/{code}  CodeController middleware [web] computed where(expression: config('routes.code pattern'), name: 'code')"
                .to_owned(),
            "GET|HEAD /ids/{id}  IdController middleware [web] computed where('id', \\App\\Helpers\\Ids::PATTERN)".to_owned(),
            "GET|HEAD /slugs/{slug}  SlugController middleware [web] where {slug: [a-z-]+}".to_owned(),
            format!("GET|HEAD /songs/{{song}}/play-url  PlayUrlController middleware [web] where {{song: {pattern}}}"),
            format!("PUT /songs/{{song}}/rating  RateSongController middleware [web] where {{song: {pattern}}}"),
        ]
    );
    // Nothing is listed apart from its route.
    assert!(
        table(&extraction, "unresolved").is_empty(),
        "{:#?}",
        table(&extraction, "unresolved")
    );
    assert!(!diagnostics.contains("weren't expanded"), "{diagnostics}");
    let album = extraction["entities"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["label"] == "GET|HEAD /albums/{album}")
        .unwrap();
    assert_eq!(album["data"]["computed"], json!(["where('album', config('routes.album'))"]));
    // The data keeps each argument in full, a string's spaces included; only the signature shortens it.
    let code = extraction["entities"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["label"] == "GET|HEAD /codes/{code}")
        .unwrap();
    assert_eq!(
        code["data"]["computed"],
        json!(["where(expression: config('routes.code  pattern'), name: 'code')"])
    );
}

#[test]
fn a_route_whose_modifiers_are_computed_is_listed_once() {
    let root = tempfile::tempdir().unwrap();
    let write = |path: &str, text: &str| {
        let full = root.path().join(path);
        std::fs::create_dir_all(full.parent().unwrap()).unwrap();
        std::fs::write(full, text).unwrap();
    };
    write("composer.json", r#"{"require": {"laravel/framework": "^11.0"}}"#);
    // A loop over a literal list whose routes read their middleware from a variable it doesn't bind.
    write(
        "routes/web.php",
        "<?php\n\
         $endpoints = ['ping' => PingController::class, 'stream' => StreamController::class];\n\
         foreach ($endpoints as $endpoint => $controller) {\n\
         \x20   Route::get(\"rest/{$endpoint}\", $controller)->middleware(Arr::wrap($features[$endpoint] ?? []));\n\
         }\n\
         Route::get('/a', AController::class)->name(config('routes.a'))->withoutMiddleware($skipped);\n\
         Route::get('/b', BController::class)->domain(env('DOMAIN'))->prefix($locale);\n\
         Route::get('/c', CController::class)->can($ability)->defaults('page', now());\n",
    );
    let (extraction, diagnostics) = extract_diagnosed(root.path(), json!({}));
    assert_eq!(
        table(&extraction, "route"),
        [
            "GET|HEAD /a  AController middleware [web] computed name(config('routes.a')) computed withoutMiddleware($skipped)",
            "GET|HEAD /b  BController middleware [web] computed domain(env('DOMAIN')) computed prefix($locale)",
            "GET|HEAD /c  CController middleware [web] computed can($ability) computed defaults('page', now())",
            "GET|HEAD /rest/ping  PingController middleware [web] computed middleware(Arr::wrap($features[$endpoint] ?? []))",
            "GET|HEAD /rest/stream  StreamController middleware [web] computed middleware(Arr::wrap($features[$endpoint] ?? []))",
        ]
    );
    // Nothing is listed apart from its route.
    assert!(
        table(&extraction, "unresolved").is_empty(),
        "{:#?}",
        table(&extraction, "unresolved")
    );
    assert!(!diagnostics.contains("weren't expanded"), "{diagnostics}");
}

#[test]
fn a_route_whose_prefix_or_domain_is_computed_is_never_taken_for_another_at_its_path() {
    let root = tempfile::tempdir().unwrap();
    let write = |path: &str, text: &str| {
        let full = root.path().join(path);
        std::fs::create_dir_all(full.parent().unwrap()).unwrap();
        std::fs::write(full, text).unwrap();
    };
    write("composer.json", r#"{"require": {"laravel/framework": "^11.0"}}"#);
    write(
        "bootstrap/app.php",
        "<?php\nreturn Application::configure(basePath: dirname(__DIR__))\n    ->withRouting(using: function () {\n        Route::group([], base_path('routes/web.php'));\n    })\n    ->create();\n",
    );
    write(
        "routes/web.php",
        "<?php\n\
         Route::get('/status', AController::class)->prefix(config('routes.prefix'));\n\
         Route::get('/status', BController::class);\n\
         Route::get('/health', CController::class)->domain(env('DOMAIN'));\n\
         Route::get('/health', DController::class);\n\
         Route::get('/ping', EController::class);\n\
         Route::get('/ping', FController::class);\n",
    );
    let (extraction, _) = extract_diagnosed(root.path(), json!({}));
    // Where a computed prefix or domain puts a route isn't known, so neither it nor the route at the path it shows
    // replaces the other; a route registered again at the same place still replaces the earlier one.
    assert_eq!(
        table(&extraction, "route"),
        [
            "GET|HEAD /health  CController computed domain(env('DOMAIN'))",
            "GET|HEAD /health  DController",
            "GET|HEAD /ping  FController",
            "GET|HEAD /status  AController computed prefix(config('routes.prefix'))",
            "GET|HEAD /status  BController",
        ]
    );
}

#[test]
fn it_runs_the_machines_php_and_needs_no_trust() {
    let named: Vec<String> = programs(&json!({})).into_iter().map(|program| program.program).collect();
    assert_eq!(named, ["php"]);
    assert!(!requires_trust(&json!({"application": "apps/helpdesk"})));
}

/// A revision with no route file or registration is absent without PHP, as the program says it is: its anchors, the
/// metadata and the limitations are the library's.
#[test]
fn a_revision_without_routes_is_absent_as_its_program_says() {
    let empty = tempfile::tempdir().unwrap();
    let root = projections_extractor_sdk::canonical(empty.path()).unwrap();
    let without_php = common::context(&root, json!({})).with_environment(std::collections::BTreeMap::new());
    let absent = testing::extract(&without_php, collect).unwrap();
    assert_eq!(absent["presence"], "absent");
    // A route file outside any Laravel application is the program's to read: it runs, and finds no application.
    let tool = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(tool.path().join("tool/routes")).unwrap();
    std::fs::write(
        tool.path().join("tool/routes/web.php"),
        "<?php\nRoute::get('/tool', ToolController::class);\n",
    )
    .unwrap();
    let root = projections_extractor_sdk::canonical(tool.path()).unwrap();
    let program = testing::extract(&common::context(&root, json!({})), collect).unwrap();
    assert_eq!(absent, program);
}
