//! phoenix-routes' output, pinned: the extraction (or failure) and the diagnostics it writes for each fixture and
//! input, byte for byte, so a change to how it is built can prove its output unchanged. The library's own tests
//! (`packages/extractors/sdk-elixir/phoenix/test/output_test.exs`) hold it to the same goldens.

use projections_extractor_phoenix_routes::{ID, collect};
use projections_extractor_sdk::testing::{self, golden as golden_value};
use projections_extractor_sdk::{Context, normalize_extraction, repository_files};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

fn fixtures() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

fn copy(from: &Path, to: &Path) {
    fs::create_dir_all(to).unwrap();
    for entry in fs::read_dir(from).unwrap() {
        let entry = entry.unwrap();
        if entry.file_type().unwrap().is_dir() {
            copy(&entry.path(), &to.join(entry.file_name()));
        } else {
            fs::copy(entry.path(), to.join(entry.file_name())).unwrap();
        }
    }
}

fn write(root: &Path, path: &str, text: &str) {
    let path = root.join(path);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
}

/// Compares `actual` with the file at `path`, byte for byte, or writes it there with `PROJECTIONS_UPDATE_GOLDEN=1`.
fn golden(path: &Path, actual: &str) {
    if std::env::var("PROJECTIONS_UPDATE_GOLDEN").as_deref() == Ok("1") {
        fs::write(path, actual).unwrap();
        return;
    }
    let expected =
        fs::read_to_string(path).unwrap_or_else(|error| panic!("{}: {error}; set PROJECTIONS_UPDATE_GOLDEN=1 to write it", path.display()));
    assert!(
        expected == actual,
        "{} differs from the output; set PROJECTIONS_UPDATE_GOLDEN=1 to accept:\n{actual}",
        path.display()
    );
}

/// A context examining `root` with `inputs`, read from itself as the runner's copy with no links in it (a fixture holds
/// none), with only `path`, the search path on which the built-in finds the machine's Elixir to run its program.
fn context(root: &Path, inputs: Value, path: &str) -> Context {
    let root = root.canonicalize().unwrap();
    let files = repository_files(&root).unwrap();
    let definition = json!({"id": "routes", "extractor": ID, "inputs": inputs});
    let mut request = testing::request(&root, definition, false);
    request["repository"]["linkFree"] = json!({"root": root});
    Context::new(ID, request)
        .unwrap()
        .with_environment(BTreeMap::from([("PATH".to_owned(), path.to_owned())]))
        .with_files(files)
}

/// Pins what collecting `root` with `inputs` writes: the extraction as `<name>.json` (or the failure as `<name>.txt`),
/// and its diagnostics as `<name>.diagnostics.txt` when it has any.
fn check(name: &str, root: &Path, inputs: Value) {
    let goldens = fixtures().join("goldens");
    fs::create_dir_all(&goldens).unwrap();
    let cx = context(root, inputs, &std::env::var("PATH").unwrap_or_default());
    let failed = match testing::extract(&cx, collect) {
        Ok(extraction) => {
            let pretty = serde_json::to_string_pretty(&extraction).unwrap();
            golden(&goldens.join(format!("{name}.json")), &format!("{pretty}\n"));
            false
        }
        Err(error) => {
            golden(&goldens.join(format!("{name}.txt")), &format!("{error:#}\n"));
            true
        }
    };
    let diagnostics = without_failure(&cx.diagnostics(), failed);
    let file = goldens.join(format!("{name}.diagnostics.txt"));
    if !diagnostics.is_empty() || file.exists() {
        golden(&file, &diagnostics);
    }
}

/// The log before the program's `error:` line restating a failure (with the stack trace of a stage's), which
/// `<name>.txt` pins: the built-in's own diagnostics.
fn without_failure(diagnostics: &str, failed: bool) -> String {
    if !failed {
        return diagnostics.to_owned();
    }
    diagnostics
        .split_inclusive('\n')
        .take_while(|line| !line.starts_with("error: "))
        .collect()
}

/// Routers that exercise what the fixtures don't: computed plugs and paths, forwards with options, resources with
/// `alias: false`, two routers in one file, loops over literals and over computed values, conditions with `else`,
/// another library's macros with and without a block (and its sections), `match`, quiet declarations, a plug outside a
/// pipeline, computed pipelines and singleton resources.
const MIXED: &str = r#"
defmodule ShopWeb.Router do
  use ShopWeb, :router
  import Phoenix.LiveDashboard.Router
  alias ShopWeb.Plugs
  @health "/health"

  pipeline :browser do
    plug :accepts, ["html"]
    plug :fetch_session
    if Mix.env() == :dev do
      plug Plugs.DevTools
    end
  end

  pipeline :api do
    plug :accepts, ["json"]
  end

  plug Plugs.Everywhere

  scope "/", ShopWeb, host: "shop." do
    pipe_through [:browser, Plugs.Locale]
    get "/health", @controller, :show
    get @health, HealthController, :show
    forward "/jobs", JobPlug, [], private: %{feature: :jobs}
    match :*, "/catch", CatchController, :all
    match :purge, "/cache", CacheController, :purge

    resources "/users", UserController, only: [:show], alias: false, private: %{area: :users} do
      get "/avatar", AvatarController, :show
      resources "/posts", PostController, except: [:delete], as: :writing
    end
    resources "/account", AccountController, singleton: true

    live_session :default, on_mount: ShopWeb.Auth do
      live "/dashboard", DashboardLive, :index
      live "/dashboard/:id", DashboardLive.Show, :show, as: :board
    end
  end

  scope "/api", ShopWeb.API, as: :api do
    pipe_through :api
    pipe_through pipes()
    for prefix <- ["/", "/repos/:repository"] do
      scope prefix do
        post "/publish", ReleaseController, :publish
      end
    end
    for kind <- Docs.kinds() do
      get "/files/#{kind}", DocsController, :file
    end
    if Application.compile_env(:shop, :beta) do
      get "/beta", BetaController, :index
    else
      get "/beta", BetaController, :closed
    end
    feature :reviews do
      get "/reviews", ReviewController, :index
    else
      get "/reviews", ReviewController, :off
    end
  end

  if Application.compile_env(:shop, :dev_routes) do
    scope "/dev" do
      pipe_through :browser
      live_dashboard "/dashboard", metrics: ShopWeb.Telemetry
      forward "/mailbox", Plug.Swoosh.MailboxPreview
    end
  end

  def helper, do: :ok
end

defmodule ShopWeb.AdminRouter do
  use Phoenix.Router
  get "/health", ShopWeb.HealthController, :show
end
"#;

#[test]
fn phoenix_routes_output_is_pinned() {
    let scratch = tempfile::tempdir().unwrap();
    let root = |name: &str| {
        let root = scratch.path().join(name);
        fs::create_dir_all(&root).unwrap();
        root
    };

    for revision in ["v1", "v2"] {
        let at = root(&format!("storefront-{revision}"));
        copy(&fixtures().join("storefront").join(revision), &at);
        check(&format!("storefront-{revision}"), &at, json!({}));
    }
    let umbrella = root("umbrella");
    copy(&fixtures().join("umbrella"), &umbrella);
    check("umbrella", &umbrella, json!({}));

    let monorepo = root("monorepo");
    copy(&fixtures().join("storefront/v2"), &monorepo.join("apps/storefront"));
    write(&monorepo, "lib/shop_web/router.ex", MIXED);
    write(
        &monorepo,
        "deps/phoenix/lib/phoenix_web/router.ex",
        "defmodule PhoenixWeb.Router do\n  use Phoenix.Router\nend\n",
    );
    write(
        &monorepo,
        "lib/shop_web/admin_router.ex",
        "defmodule ShopWeb.Admin do\n  use Phoenix.Router\n  get \"/\", ShopWeb.AdminController, :index\nend\n",
    );
    check("monorepo", &monorepo, json!({}));
    check("mixed", &monorepo, json!({"router": "lib/shop_web/router.ex"}));
    check(
        "selected",
        &monorepo,
        json!({"router": ["apps/storefront/lib/storefront_web/router.ex", "lib/missing_web/router.ex", "lib/shop_web/admin_router.ex"]}),
    );
    check("selected-missing", &monorepo, json!({"router": "lib/missing_web/router.ex"}));
    check("selected-none", &monorepo, json!({"router": []}));

    let empty = root("empty");
    write(&empty, "README.md", "No application yet\n");
    check("absent", &empty, json!({}));
    let broken = root("broken");
    write(
        &broken,
        "lib/shop_web/router.ex",
        "defmodule ShopWeb.Router do\n  use ShopWeb, :controller\nend\n",
    );
    check("not-a-router", &broken, json!({}));
}

/// A revision without an application's router, or without the routers `inputs.router` declares, has no routes, and an
/// `inputs.router` that names none, or one outside the project, is an error: the built-in says each without Elixir.
#[test]
fn an_absent_revision_and_an_invalid_input_need_no_elixir() {
    let scratch = tempfile::tempdir().unwrap();
    write(scratch.path(), "README.md", "No application yet\n");
    write(
        scratch.path(),
        "deps/phoenix/lib/phoenix_web/router.ex",
        "defmodule PhoenixWeb.Router do\nend\n",
    );
    write(scratch.path(), "lib/shop/router.ex", "defmodule Shop.Router do\nend\n");
    let cx = context(scratch.path(), json!({}), "");
    let extraction = testing::extract(&cx, collect).unwrap();
    assert_eq!(extraction["presence"], "absent");
    assert_eq!(extraction["missingInputs"], json!(["**/lib/*_web/router.ex"]));
    // Declared routers the revision lacks, named by their paths in the project, as the library names them.
    let cx = context(
        scratch.path(),
        json!({"router": ["./lib/./missing_web/router.ex", "lib/x/../a_web/router.ex"]}),
        "",
    );
    let extraction = testing::extract(&cx, collect).unwrap();
    assert_eq!(extraction["presence"], "absent");
    assert_eq!(
        extraction["missingInputs"],
        json!(["lib/a_web/router.ex", "lib/missing_web/router.ex"])
    );
    for router in [
        json!([]),
        json!([""]),
        json!(7),
        json!("../web/lib/web_web/router.ex"),
        json!(["/lib/x"]),
    ] {
        let cx = context(scratch.path(), json!({"router": router}), "");
        let error = format!("{:#}", testing::extract(&cx, collect).unwrap_err());
        assert!(error.starts_with("inputs.router doesn't name router files"), "{router}: {error}");
    }
    // A declared scope whose glob holds the router, which this revision lacks, so the expanded scope is empty.
    let root = scratch.path().canonicalize().unwrap();
    let definition = json!({"id": "routes", "extractor": ID, "inputs": {"router": "lib/missing_web/router.ex"}});
    let mut request = testing::request(&root, definition, false);
    request["repository"]["linkFree"] = json!({"root": root});
    request["repository"]["scope"] = json!([]);
    request["repository"]["declaredScope"] = json!(["lib/missing_web/**"]);
    let cx = Context::new(ID, request)
        .unwrap()
        .with_environment(BTreeMap::from([("PATH".to_owned(), String::new())]))
        .with_files(vec![]);
    let extraction = testing::extract(&cx, collect).unwrap();
    assert_eq!(extraction["presence"], "absent");
    assert_eq!(extraction["missingInputs"], json!(["lib/missing_web/router.ex"]));
    let cx = context(
        scratch.path(),
        json!({"router": ["lib/shop_web/router.ex", "lib/../../web/router.ex"]}),
        "",
    );
    let error = format!("{:#}", testing::extract(&cx, collect).unwrap_err());
    assert!(
        error.ends_with("inputs.router must stay inside the project, and `lib/../../web/router.ex` leaves it"),
        "{error}"
    );
}

/// The `api` renderer's scenario fixtures are the storefront revisions' extractions, as the runner normalizes them.
#[test]
fn the_api_renderer_scenario_is_this_extractor_s_output() {
    let renderer = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../renderers/api/fixtures");
    let path = std::env::var("PATH").unwrap_or_default();
    for (revision, name) in [("v1", "phoenix-before.json"), ("v2", "phoenix-after.json")] {
        let cx = context(&fixtures().join("storefront").join(revision), json!({}), &path);
        let extraction = normalize_extraction(&testing::extract(&cx, collect).unwrap()).unwrap();
        golden_value(&renderer.join(name), &extraction);
    }
}
