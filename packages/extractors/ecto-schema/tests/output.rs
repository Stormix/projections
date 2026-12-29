//! ecto-schema's output, pinned: the extraction (or failure) and the diagnostics it writes for each fixture and input,
//! byte for byte, so a change to how it is built can prove its output unchanged. The library's own tests
//! (`packages/extractors/sdk-elixir/ecto/test/output_test.exs`) hold it to the same goldens.

use projections_extractor_ecto_schema::{ID, collect};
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
    let definition = json!({"id": "database", "extractor": ID, "inputs": inputs});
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
    match testing::extract(&cx, collect) {
        Ok(extraction) => golden(
            &goldens.join(format!("{name}.json")),
            &format!("{}\n", serde_json::to_string_pretty(&extraction).unwrap()),
        ),
        Err(error) => golden(&goldens.join(format!("{name}.txt")), &format!("{error:#}\n")),
    }
    let diagnostics = cx.diagnostics();
    let file = goldens.join(format!("{name}.diagnostics.txt"));
    if !diagnostics.is_empty() || file.exists() {
        golden(&file, &diagnostics);
    }
}

/// Schemas that exercise what the fixtures don't: another library's macros with and without a block (with an `else`
/// section), conditions with `else`, `@primary_key false`, `@schema_prefix`, `@foreign_key_type`, a field's `source:`,
/// `Ecto.Enum` values, defaults, a key a field declares, `has_many` through and a related schema's foreign key,
/// `many_to_many`, an inline embed, `define_field: false` with `references:`, nested modules and aliases.
const MIXED: &str = r#"defmodule Shop.Schema do
  defmacro __using__(_opts) do
    quote do
      use Ecto.Schema
      @foreign_key_type :binary_id
      @timestamps_opts [type: :utc_datetime]
      alias Shop.Billing.Invoice
    end
  end
end

defmodule Shop.Accounts.User do
  use Shop.Schema
  import Shop.Fields
  alias Shop.Accounts.{Team, Profile}
  @primary_key {:uuid, :binary_id, autogenerate: true, source: :user_uuid}
  @schema_prefix "accounts"

  schema "users" do
    field :email, :string, source: :email_address, redact: true
    field :role, Ecto.Enum, values: [:admin, :member], default: :member
    field :age, :integer, default: 0
    money :balance
    soft_delete()
    belongs_to :team, Team, type: :id
    has_one :profile, Profile
    has_many :invoices, Invoice
    has_many :payments, through: [:invoices, :payments]
    many_to_many :groups, Shop.Accounts.Group, join_through: "users_groups"
    embeds_one :settings, Settings do
      field :theme, :string
      embeds_many :shortcuts, Shortcut do
        field :keys, {:array, :string}
      end
    end
    if Mix.env() == :dev do
      field :debug, :map
    else
      field :trace, :string
    end
    feature :billing do
      field :plan, :string
    else
      field :legacy_plan, :string
    end
    timestamps(updated_at: false)
  end

  defmodule Profile do
    use Ecto.Schema
    @primary_key false
    schema "profiles" do
      belongs_to :user, Shop.Accounts.User, foreign_key: :owner, references: :uuid, define_field: false
      field :owner, :binary_id, primary_key: true
      field :bio, :string
    end
  end
end

defmodule Shop.Billing.Invoice do
  use Shop.Schema
  schema "invoices" do
    field :user_id, :binary_id
    field :total, :decimal
    timestamps()
  end
end
"#;

const MIGRATION: &str = r#"defmodule Shop.Repo.Migrations.CreateUsers do
  use Ecto.Migration

  def change do
    create table(:users, prefix: "accounts") do
      add :email_address, :string
    end
    create unique_index(:users, [:email_address], prefix: "accounts")
    create index(:invoices, [:user_id, :inserted_at], name: :invoices_by_user)
    create constraint(:invoices, :total_positive, check: "total > 0")
    execute "CREATE EXTENSION citext"
    for column <- [:a, :b] do
      create index(:invoices, [column])
    end
    if Mix.env() == :prod do
      create index(:invoices, [:total])
    end
    create index(:ghosts, [:name])
  end
end
"#;

#[test]
fn ecto_schema_output_is_pinned() {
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
    let v2 = scratch.path().join("storefront-v2");
    check("storefront-no-migrations", &v2, json!({"migrations": false}));
    check("storefront-catalog", &v2, json!({"paths": ["lib/storefront/catalog"]}));
    check(
        "storefront-orders",
        &v2,
        json!({"paths": "./lib/storefront/orders", "migrations": "priv/repo/migrations"}),
    );
    check("storefront-paths-none", &v2, json!({"paths": []}));
    check("storefront-missing-path", &v2, json!({"paths": ["lib/missing"]}));

    let mixed = root("mixed");
    write(&mixed, "lib/shop/models.ex", MIXED);
    write(
        &mixed,
        "lib/shop/broken.ex",
        "defmodule Shop.Broken do\n  schema \"broken\" do\n    field :x, \nend\n",
    );
    write(&mixed, "priv/repo/migrations/20250101000000_create_users.exs", MIGRATION);
    write(
        &mixed,
        "priv/repo/migrations/20250102000000_broken.exs",
        "defmodule M do\n  def change do\n    create index(\nend\n",
    );
    write(
        &mixed,
        "deps/ecto/lib/ecto/schema.ex",
        "defmodule Ecto.Dep do\n  schema \"deps\" do\n  end\nend\n",
    );
    write(
        &mixed,
        "test/support/schema.ex",
        "defmodule Shop.TestSchema do\n  schema \"tests\" do\n  end\nend\n",
    );
    check("mixed", &mixed, json!({}));

    let empty = root("empty");
    write(&empty, "lib/shop/application.ex", "defmodule Shop.Application do\nend\n");
    check("absent", &empty, json!({}));

    // Nothing the library would read, which the built-in says without Elixir, as the library does.
    let nothing = root("nothing");
    write(&nothing, "README.md", "No Elixir yet\n");
    check("absent-nothing", &nothing, json!({}));
}

/// A revision without Elixir sources or migrations has no schema, which the built-in says without Elixir.
#[test]
fn an_absent_revision_needs_no_elixir() {
    let scratch = tempfile::tempdir().unwrap();
    write(scratch.path(), "README.md", "No Elixir yet\n");
    write(scratch.path(), "test/support/schema.ex", "defmodule Shop.TestSchema do\nend\n");
    write(scratch.path(), "priv/repo/seeds.exs", "IO.puts(:seeded)\n");
    for inputs in [json!({}), json!({"migrations": false})] {
        let cx = context(scratch.path(), inputs.clone(), "");
        let extraction = testing::extract(&cx, collect).unwrap_or_else(|error| panic!("{inputs}: {error:#}"));
        assert_eq!(extraction["presence"], "absent", "{inputs}");
    }
}

/// A declared path that leaves the project is an invalid input, which the built-in says without Elixir, as the
/// library does.
#[test]
fn a_path_that_leaves_the_project_is_invalid_without_elixir() {
    let scratch = tempfile::tempdir().unwrap();
    write(scratch.path(), "lib/shop.ex", "defmodule Shop do\nend\n");
    for (inputs, path) in [
        (json!({"paths": ["lib/../../shared"]}), "inputs.paths"),
        (json!({"migrations": "../priv/repo/migrations"}), "inputs.migrations"),
    ] {
        let cx = context(scratch.path(), inputs.clone(), "");
        let error = format!("{:#}", testing::extract(&cx, collect).unwrap_err());
        assert!(
            error.contains(&format!("{path} must stay inside the project, and `")),
            "{inputs}: {error}"
        );
    }
}

/// The `database` renderer's scenario fixtures are the storefront revisions' extractions, as the runner normalizes them.
#[test]
fn the_database_renderer_scenario_is_this_extractor_s_output() {
    let renderer = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../renderers/database/fixtures");
    let path = std::env::var("PATH").unwrap_or_default();
    for (revision, name) in [("v1", "ecto-storefront-before.json"), ("v2", "ecto-storefront-after.json")] {
        let cx = context(&fixtures().join("storefront").join(revision), json!({}), &path);
        let extraction = normalize_extraction(&testing::extract(&cx, collect).unwrap()).unwrap();
        golden_value(&renderer.join(name), &extraction);
    }
}
