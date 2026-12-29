defmodule Projections.Ecto.OutputTest do
  # ecto-schema's output, pinned: the extraction (or failure) and the diagnostics it writes for each fixture and input,
  # against the goldens the built-in's crate pins (packages/extractors/ecto-schema/tests/fixtures/goldens), so the
  # library and the built-in that runs it write the same, byte for byte. PROJECTIONS_UPDATE_GOLDEN=1 writes them.
  # Its log is the process's stderr, which a test captures for every process.
  use ExUnit.Case, async: false

  import ExUnit.CaptureIO

  alias Projections.{JSON, Testing}

  @fixtures Path.expand("../../../ecto-schema/tests/fixtures", __DIR__)
  @goldens Path.join(@fixtures, "goldens")

  # Schemas that exercise what the fixtures don't: another library's macros with and without a block (with an `else`
  # section), conditions with `else`, `@primary_key false`, `@schema_prefix`, `@foreign_key_type`, a field's `source:`,
  # `Ecto.Enum` values, defaults, a key a field declares, `has_many` through and a related schema's foreign key,
  # `many_to_many`, an inline embed, `define_field: false` with `references:`, nested modules and aliases.
  @mixed ~S"""
  defmodule Shop.Schema do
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
  """

  @migration ~S"""
  defmodule Shop.Repo.Migrations.CreateUsers do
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
  """

  @moduletag :tmp_dir

  test "ecto-schema's output is pinned", %{tmp_dir: scratch} do
    for revision <- ["v1", "v2"] do
      check("storefront-#{revision}", Path.join([@fixtures, "storefront", revision]), %{})
    end

    v2 = Path.join([@fixtures, "storefront", "v2"])
    check("storefront-no-migrations", v2, %{"migrations" => false})
    check("storefront-catalog", v2, %{"paths" => ["lib/storefront/catalog"]})

    check("storefront-orders", v2, %{
      "paths" => "./lib/storefront/orders",
      "migrations" => "priv/repo/migrations"
    })

    check("storefront-paths-none", v2, %{"paths" => []})
    check("storefront-missing-path", v2, %{"paths" => ["lib/missing"]})

    mixed = Path.join(scratch, "mixed")
    write(mixed, "lib/shop/models.ex", @mixed)

    write(
      mixed,
      "lib/shop/broken.ex",
      "defmodule Shop.Broken do\n  schema \"broken\" do\n    field :x, \nend\n"
    )

    write(mixed, "priv/repo/migrations/20250101000000_create_users.exs", @migration)

    write(
      mixed,
      "priv/repo/migrations/20250102000000_broken.exs",
      "defmodule M do\n  def change do\n    create index(\nend\n"
    )

    write(
      mixed,
      "deps/ecto/lib/ecto/schema.ex",
      "defmodule Ecto.Dep do\n  schema \"deps\" do\n  end\nend\n"
    )

    write(
      mixed,
      "test/support/schema.ex",
      "defmodule Shop.TestSchema do\n  schema \"tests\" do\n  end\nend\n"
    )

    check("mixed", mixed, %{})

    empty = Path.join(scratch, "empty")
    write(empty, "lib/shop/application.ex", "defmodule Shop.Application do\nend\n")
    check("absent", empty, %{})

    # Nothing it would read, which the built-in says without Elixir, as the library does.
    nothing = Path.join(scratch, "nothing")
    write(nothing, "README.md", "No Elixir yet\n")
    check("absent-nothing", nothing, %{})
  end

  test "declared paths are normalized, and one that leaves the project is an invalid input" do
    v2 = Path.join([@fixtures, "storefront", "v2"])

    {0, plain, _logged} =
      run(v2, %{"paths" => ["lib/storefront/catalog"], "migrations" => "priv/repo/migrations"})

    # A `./` prefix, `.` segments and an inner `..` name the same directories.
    {0, spelled, _logged} =
      run(v2, %{
        "paths" => ["./lib/storefront/orders/../catalog/"],
        "migrations" => "./priv/./repo/migrations/"
      })

    assert spelled == plain

    {status, written, _logged} = run(v2, %{"paths" => ["lib/../../shared"]})
    assert status != 0
    %{"failure" => %{"summary" => summary, "first" => %{"message" => first}}} = written
    assert summary =~ "inputs.paths doesn't name directories or files"
    assert first == "inputs.paths must stay inside the project, and `lib/../../shared` leaves it"
  end

  # Making a link on Windows can need a privilege the run lacks; the failure doesn't depend on the system.
  @tag skip: match?({:win32, _}, :os.type()) && "links need a privilege on Windows"
  test "a source or migration that is a link fails the extraction, as the runner's copy leaves it out",
       %{tmp_dir: scratch} do
    elsewhere = Path.join(scratch, "elsewhere")

    write(
      elsewhere,
      "order.ex",
      ~s(defmodule Shop.Order do\n  use Ecto.Schema\n  schema "orders" do\n  end\nend\n)
    )

    # The links name files outside the repository by absolute path: none is left behind in it.
    on_exit(fn -> File.rm_rf!(scratch) end)

    for linked <- ["lib/shop/order.ex", "priv/repo/migrations/20250102000000_create_orders.exs"] do
      # The revision holds the file as a link; the runner's copy with no links in it leaves it out.
      revision = Path.join(scratch, "revision-#{Path.basename(linked)}")
      copy = Path.join(scratch, "copy-#{Path.basename(linked)}")

      write(
        copy,
        "lib/shop/user.ex",
        ~s(defmodule Shop.User do\n  use Ecto.Schema\n  schema "users" do\n  end\nend\n)
      )

      File.cp_r!(copy, revision)
      File.mkdir_p!(Path.dirname(Path.join(revision, linked)))
      File.ln_s!(Path.join(elsewhere, "order.ex"), Path.join(revision, linked))

      {status, written, _logged} = run(revision, %{}, copy)
      assert status != 0
      %{"failure" => %{"summary" => summary, "first" => %{"message" => first}}} = written
      assert summary =~ "An Elixir source can't be read"
      assert first == "Not a regular file: #{linked}"
    end
  end

  defp write(root, path, text) do
    path = Path.join(root, path)
    File.mkdir_p!(Path.dirname(path))
    File.write!(path, text)
  end

  # Pins what extracting `root` with `inputs` writes: the extraction as `<name>.json` (or the failure as `<name>.txt`),
  # and its diagnostics as `<name>.diagnostics.txt` when it has any.
  defp check(name, root, inputs) do
    {status, written, diagnostics} = run(root, inputs)

    if status == 0 do
      Testing.match_golden(Path.join(@goldens, "#{name}.json"), Map.delete(written, "warnings"))
    else
      %{"failure" => %{"summary" => summary} = failure} = written
      first = if failure["first"], do: ". First: #{failure["first"]["message"]}", else: ""
      text(Path.join(@goldens, "#{name}.txt"), summary <> first <> "\n")
    end

    file = Path.join(@goldens, "#{name}.diagnostics.txt")
    diagnostics = without_failure(diagnostics, status)
    if diagnostics != "" or File.exists?(file), do: text(file, diagnostics)
  end

  # The log without the SDK's `error:` line restating a failure, which `<name>.txt` pins, as the built-in's own
  # diagnostics are.
  defp without_failure(diagnostics, 0), do: diagnostics

  defp without_failure(diagnostics, _status) do
    diagnostics
    |> String.split("\n")
    |> Enum.reject(&String.starts_with?(&1, "error: "))
    |> Enum.join("\n")
  end

  defp text(file, actual) do
    if System.get_env(Testing.update_golden()) == "1",
      do: File.write!(file, actual),
      else: assert(File.read!(file) == actual, "#{file} differs:\n#{actual}")
  end

  # The built-in run as its process is, on `root` (read from `copy`, when given): its status, what it wrote and its log.
  defp run(root, inputs, copy \\ nil) do
    request = Testing.fixture_request(root, id: "database", inputs: inputs)
    # The runner's copy with no links in it, when it isn't the fixture itself.
    json =
      if copy,
        do: put_in(request.json, ["repository", "linkFree", "root"], copy),
        else: request.json

    {:ok, stdout} = StringIO.open("")

    {status, logged} =
      with_io(:stderr, fn ->
        Projections.Ecto.run(&Projections.Ecto.defaults/1,
          stdin: json |> JSON.encode!() |> IO.iodata_to_binary(),
          stdout: stdout,
          halt: false
        )
      end)

    {:ok, {_, written}} = StringIO.close(stdout)
    {status, JSON.decode!(written), logged}
  end
end
