defmodule Projections.Ecto.SchemaTest do
  # `storefront/v1` and `v2` are a Phoenix storefront's Ecto schemas and migrations a few changes apart: v2 adds order
  # statuses, an inline embed, customer segments (a many-to-many through a join table no schema maps) and an analytics
  # event in its own prefix, and drops a customer column. Most schemas `use Storefront.Schema`, whose `__using__` sets
  # binary IDs and UTC timestamps.
  use ExUnit.Case, async: true

  import ExUnit.CaptureIO

  alias Projections.Ecto
  alias Projections.Ecto.{Attributes, Migrations, Reader}
  alias Projections.{Request, Testing}

  @moduletag :tmp_dir
  @storefront Path.expand("../../../ecto-schema/tests/fixtures/storefront", __DIR__)

  defp extract(root, inputs \\ %{}) do
    request = Testing.fixture_request(root, id: "database", inputs: inputs)

    {extraction, _log} =
      with_io(:stderr, fn -> Request.finish(request, Ecto.extract(request, &Ecto.defaults/1)) end)

    extraction
  end

  defp write(root, path, text) do
    path = Path.join(root, path)
    File.mkdir_p!(Path.dirname(path))
    File.write!(path, text)
  end

  defp entity(extraction, id),
    do: Enum.find(extraction["entities"], &(&1["id"] == id)) || flunk("no #{id}")

  defp ids(extraction, kind),
    do:
      for(%{"kind" => ^kind, "id" => id} <- extraction["entities"], do: id)
      |> Enum.uniq()
      |> Enum.sort()

  defp relationships(extraction, kind),
    do:
      for(%{"kind" => ^kind} = r <- extraction["relationships"], do: {r["from"], r["to"]})
      |> Enum.uniq()
      |> Enum.sort()

  test "reads schemas, their keys, associations and migration indexes" do
    extraction = extract(Path.join(@storefront, "v2"))
    assert extraction["presence"] == "present"

    assert ids(extraction, "table") == [
             "embedded:Storefront.Accounts.Address",
             "embedded:Storefront.Orders.Order.Adjustment",
             "table:/customers",
             "table:/line_items",
             "table:/orders",
             "table:/products",
             "table:/segments",
             "table:analytics/events"
           ]

    columns = fn table ->
      for %{"kind" => "column", "data" => %{"table" => ^table} = data, "label" => label} <-
            extraction["entities"],
          do: {label, data["type"]}
    end

    # `use Storefront.Schema` gives customers a binary ID and UTC timestamps; a virtual field is no column.
    assert columns.("table:/customers") |> Enum.sort() ==
             Enum.sort([
               {"id", ":binary_id"},
               {"email", ":string"},
               {"name", ":string"},
               {"role", "Ecto.Enum"},
               {"hashed_password", ":string"},
               {"address", "embeds_one Address"},
               {"inserted_at", ":utc_datetime"},
               {"updated_at", ":utc_datetime"}
             ])

    # A field's source is its column; `updated_at: false` leaves one timestamp.
    assert columns.("table:/orders") |> Enum.sort() ==
             Enum.sort([
               {"id", ":binary_id"},
               {"number", ":string"},
               {"status", "Ecto.Enum"},
               {"total_cents", ":integer"},
               {"currency_code", ":string"},
               {"customer_id", ":binary_id"},
               {"adjustments", "embeds_many Adjustment"},
               {"gift_card_code", ":string"},
               {"inserted_at", ":utc_datetime"}
             ])

    role = entity(extraction, "column:table%3A%2Fcustomers/role")
    assert role["data"]["values"] == "@roles"
    assert role["data"]["default"] == ":shopper"

    assert entity(extraction, "column:table%3A%2Forders/currency_code")["data"]["field"] ==
             "currency"

    assert entity(extraction, "column:table%3A%2Forders/gift_card_code")["data"]["conditions"] ==
             ["if Application.compile_env(:storefront, :gift_cards, false)"]

    # Composite keys, and a belongs_to that references a column other than the key.
    assert entity(
             extraction,
             "constraint:table%3A%2Fline_items/primary-key/%5B%22order_id%22%2C%22sku%22%5D"
           )["data"][
             "columns"
           ] == ["order_id", "sku"]

    keys = relationships(extraction, "foreign-key")
    assert {"column:table%3A%2Fline_items/product_sku", "column:table%3A%2Fproducts/sku"} in keys
    assert {"column:table%3A%2Forders/customer_id", "column:table%3A%2Fcustomers/id"} in keys
    assert relationships(extraction, "many-to-many") == [{"table:/customers", "table:/segments"}]

    # Migrations: created, dropped and prefixed indexes, a check, and an index on a table no schema maps.
    constraints =
      for %{"kind" => "constraint", "data" => %{"type" => type}, "label" => label} <-
            extraction["entities"],
          type not in ["primary-key", "foreign-key"],
          do: label

    assert Enum.sort(constraints) == [
             "customers_email_index",
             "events_customer_id_occurred_at_index",
             "orders_customer_id_index",
             "orders_number_index",
             "orders_status_index",
             "products_sku_index",
             "products_tags_index",
             "total_cents_not_negative"
           ]

    assert entity(extraction, "constraint:table%3A%2Forders/index/orders_status_index")["data"][
             "where"
           ] ==
             "status <> 'cart'"

    assert Enum.map(extraction["metadata"]["skipped"], & &1["reason"]) == [
             "SQL the migration executes isn't read",
             "unique customers_segments_customer_id_segment_id_index is on customers_segments, which no schema maps"
           ]
  end

  test "has_many adds the foreign key a related schema declares only as a field", %{tmp_dir: root} do
    write(root, "lib/blog/post.ex", ~S"""
    defmodule Blog.Post do
      use Ecto.Schema
      schema "posts" do
        has_many :comments, Blog.Comment
        has_one :cover, Blog.Image, foreign_key: :owner_id
      end
    end

    defmodule Blog.Comment do
      use Ecto.Schema
      schema "comments" do
        field :post_id, :id
      end
    end

    defmodule Blog.Image do
      use Ecto.Schema
      schema "images" do
        belongs_to :owner, Blog.Post
      end
    end
    """)

    assert relationships(extract(root), "foreign-key") == [
             {"column:table%3A%2Fcomments/post_id", "column:table%3A%2Fposts/id"},
             {"column:table%3A%2Fimages/owner_id", "column:table%3A%2Fposts/id"}
           ]
  end

  test "a revision without schemas is absent and migrations can be left out", %{tmp_dir: root} do
    write(root, "lib/shop/application.ex", "defmodule Shop.Application do\nend\n")
    absent = extract(root)
    assert absent["presence"] == "absent"
    assert absent["entities"] == []

    without = extract(Path.join(@storefront, "v2"), %{"migrations" => false})
    assert Enum.all?(ids(without, "constraint"), &(&1 =~ "primary-key" or &1 =~ "foreign-key"))

    only = extract(Path.join(@storefront, "v2"), %{"paths" => ["lib/storefront/catalog"]})
    assert ids(only, "table") == ["table:/products"]
  end

  test "foreign keys follow source columns, and paths keep shared defaults", %{tmp_dir: root} do
    write(root, "lib/shop/models.ex", ~S"""
    defmodule Shop.Customer do
      use Ecto.Schema
      schema("customers") do
        field :code, :string, source: :customer_code
      end
    end

    defmodule Shop.Order do
      use Ecto.Schema
      schema(
        "orders"
      ) do
        belongs_to :customer, Shop.Customer, source: :customer_uuid
        belongs_to :buyer, Shop.Customer, foreign_key: :buyer_code, define_field: false, references: :code
        field :buyer_code, :string, source: :buyer_ref
      end
    end
    """)

    assert relationships(extract(root), "foreign-key") == [
             {"column:table%3A%2Forders/buyer_ref", "column:table%3A%2Fcustomers/customer_code"},
             {"column:table%3A%2Forders/customer_uuid", "column:table%3A%2Fcustomers/id"}
           ]

    # Narrowed to orders, the shared `use Storefront.Schema` still gives binary IDs.
    orders = extract(Path.join(@storefront, "v2"), %{"paths" => ["./lib/storefront/orders"]})
    assert entity(orders, "column:table%3A%2Forders/id")["data"]["type"] == ":binary_id"
  end

  test "using macros bring aliases and the modules they use", %{tmp_dir: root} do
    write(root, "lib/shop/schema.ex", ~S"""
    defmodule Shop.Schema do
      defmacro __using__(which) when is_atom(which) do
        quote do
          use Ecto.Schema
          @timestamps_opts [type: :utc_datetime_usec]
          use Shop.Shared
        end
      end
    end

    defmodule Shop.Shared do
      defmacro __using__(_opts) do
        quote do
          alias Shop.{Accounts.User, Billing.Invoice}
        end
      end
    end
    """)

    write(root, "lib/shop/models.ex", ~S"""
    defmodule Shop.Accounts.User do
      use Shop.Schema
      schema "users" do
        has_many :invoices, Invoice
      end
    end

    defmodule Shop.Billing.Invoice do
      use Shop.Schema
      schema "invoices" do
        belongs_to :user, User
        timestamps()
      end
    end
    """)

    extraction = extract(root)

    assert relationships(extraction, "foreign-key") == [
             {"column:table%3A%2Finvoices/user_id", "column:table%3A%2Fusers/id"}
           ]

    assert entity(extraction, "column:table%3A%2Finvoices/inserted_at")["data"]["type"] ==
             ":utc_datetime_usec"
  end

  test "resolves aliases and nested modules" do
    source = ~S"""
    defmodule Shop.Catalog.Product do
      use Ecto.Schema
      alias Shop.Catalog.{Category, Variant}
      alias Shop.Accounts.Customer, as: Owner

      defmodule Price do
        use Ecto.Schema
        embedded_schema do
          field :amount, :decimal
        end
      end

      schema "products" do
        belongs_to :category, Category
        belongs_to :owner, Owner, foreign_key: :owner_uuid, type: :binary_id
        has_many :variants, Variant
        embeds_one :price, Price
        many_to_many :tags, Shop.Catalog.Tag, join_through: "products_tags"
        field :title, :string, source: :name
        field :score, :float, virtual: true
      end
    end
    """

    [price, product] =
      Reader.schemas(Projections.Elixir.parse!(source, "product.ex"), "product.ex", %{})

    assert price.module == "Shop.Catalog.Product.Price"
    assert hd(price.columns).type == ":binary_id"

    assert Enum.map(product.associations, & &1.target) == [
             "Shop.Catalog.Category",
             "Shop.Accounts.Customer",
             "Shop.Catalog.Variant",
             "Shop.Catalog.Product.Price",
             "Shop.Catalog.Tag"
           ]

    assert Enum.map(product.columns, &{&1.name, &1.type}) == [
             {"id", ":id"},
             {"category_id", ":id"},
             {"owner_uuid", ":binary_id"},
             {"price", "embeds_one Price"},
             {"name", ":string"}
           ]

    assert Enum.at(product.columns, 4).field == "title"
    assert Attributes.underscore("Shop.HTTPClient") == "http_client"
    # Case as Rust's `char` has it: a circled capital (Other_Uppercase) starts a word.
    assert Attributes.underscore("Shop.LineⒶ") == "line_ⓐ"
  end

  test "applies creates, drops and renames in order" do
    first = ~S"""
    defmodule Shop.Repo.Migrations.CreateCustomers do
      use Ecto.Migration

      def change do
        create table(:customers) do
          add :email, :string
        end

        create unique_index(:customers, [:email])
        create index(:customers, ["lower(name)"], name: :customers_name_search, using: :gin)
        create constraint(:customers, :email_present, check: "email <> ''")
        execute "CREATE INDEX customers_trgm ON customers USING gin (name gin_trgm_ops)"
      end
    end
    """

    second = ~S"""
    defmodule Shop.Repo.Migrations.RenameCustomers do
      use Ecto.Migration

      def up do
        drop index(:customers, ["lower(name)"], name: :customers_name_search)
        rename table(:customers), to: table(:buyers)
        create index(:buyers, [:inserted_at], where: "archived = false")
      end

      def down do
        drop table(:buyers)
      end
    end
    """

    migrations =
      %Migrations{}
      |> Migrations.apply("a.exs", Projections.Elixir.parse!(first, "a.exs"))
      |> Migrations.apply("b.exs", Projections.Elixir.parse!(second, "b.exs"))

    assert Enum.map(Migrations.indexes(migrations), &{&1.table, &1.kind, &1.name}) == [
             {"buyers", "index", "buyers_inserted_at_index"},
             {"buyers", "unique", "customers_email_index"},
             {"buyers", "check", "email_present"}
           ]

    assert length(migrations.skipped) == 1
    assert Migrations.default_index_name("users", ["lower(email)"]) == "users_lower_email_index"
    # A combining mark (U+093E) is alphabetic, as Rust's `char` has it, so a name keeps it.
    assert Migrations.default_index_name("users", ["नाम"]) == "users_नाम_index"
  end
end
