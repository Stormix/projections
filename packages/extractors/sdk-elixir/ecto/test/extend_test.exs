defmodule Projections.Ecto.ExtendTest do
  # The extension conformance test (docs/design/built-ins-from-public-parts.md): a team's schema macros composed on top of
  # the built-in's default composition, through the public library alone, without changing the built-in. Its macros are
  # the example the README's "Extending" section shows. And the factories work as their inputs do: a stage made by hand
  # keeps the invariants the definition's inputs have.
  use ExUnit.Case, async: true

  import ExUnit.CaptureIO

  alias Projections.Ecto
  alias Projections.Ecto.{Dsl, Options, Reader, Schema}
  alias Projections.{Pipeline, Request, Stage, Testing}
  alias Projections.Elixir.Expr

  @moduletag :tmp_dir

  @schema """
  defmodule Shop.Accounts.User do
    use Ecto.Schema
    import Shop.Fields

    schema "users" do
      field :email, :string
      money :balance
      soft_delete()
      timestamps()
    end
  end
  """

  # Reads `elixir` in place of the macro's statement, or lists the statement as unread when it isn't Elixir.
  defp expand(reader, schema, call, within, elixir) do
    case Reader.expand(reader, schema, call.statement, elixir, within) do
      {:ok, read} -> read
      {:error, _} -> {reader, Schema.unread(schema, call.statement)}
    end
  end

  # The team's macros: `money :name` stores an amount and its currency in two columns, and `soft_delete()` adds the
  # column every soft-deleted table has.
  defp macros do
    Dsl.ecto()
    |> Dsl.define("money", fn reader, schema, call, within ->
      case call.args do
        [{:positional, %Expr{kind: {:atom, name}}} | _] ->
          expand(
            reader,
            schema,
            call,
            within,
            "field :#{name}_amount, :decimal\nfield :#{name}_currency, :string"
          )

        _ ->
          {reader, schema}
      end
    end)
    |> Dsl.define("soft_delete", &expand(&1, &2, &3, &4, "field :deleted_at, :utc_datetime"))
  end

  # The conventions on top of the built-in: its schemas stage made with the team's macros.
  defp compose(options),
    do:
      options
      |> Ecto.defaults()
      |> Pipeline.replace(Ecto.stage_schemas(), Ecto.schemas_stage(macros()))

  # The extraction `compose` makes of an application whose only schema is `source`.
  defp extraction(root, source, compose) do
    File.mkdir_p!(Path.join(root, "lib/shop/accounts"))
    File.write!(Path.join(root, "lib/shop/accounts/user.ex"), source)
    request = Testing.fixture_request(root, id: "database")

    {extraction, _log} =
      with_io(:stderr, fn -> Request.finish(request, Ecto.extract(request, compose)) end)

    extraction
  end

  defp column(extraction, name),
    do: Enum.find(extraction["entities"], &(&1["kind"] == "column" and &1["label"] == name))

  defp table(extraction), do: Enum.find(extraction["entities"], &(&1["kind"] == "table"))

  test "a team's schema macros compose on the default", %{tmp_dir: root} do
    composed =
      Testing.Preservation.compose(
        fn -> extraction(root, @schema, &Ecto.defaults/1) end,
        fn -> extraction(root, @schema, &compose/1) end,
        # The table's unread statements are the built-in's own: those the macros read aren't unread any more.
        equivalent: fn item, found ->
          item["kind"] == "table" and
            Map.delete(item["data"], "unread") == Map.delete(found["data"], "unread")
        end
      )

    # The built-in can't know the macros: it lists them in the table's unread statements.
    assert table(composed.built_in)["data"]["unread"] == ["money :balance", "soft_delete()"]
    refute Map.has_key?(table(composed.extraction)["data"], "unread")

    for {name, type, line} <- [
          {"balance_amount", ":decimal", 7},
          {"balance_currency", ":string", 7},
          {"deleted_at", ":utc_datetime", 8}
        ] do
      refute column(composed.built_in, name)
      found = column(composed.extraction, name)
      assert found["data"]["type"] == type
      assert hd(found["evidence"])["location"]["line"] == line
    end
  end

  test "an Ecto macro under a house name means the same", %{tmp_dir: root} do
    schema =
      String.replace(
        @schema,
        "    money :balance\n    soft_delete()\n",
        "    references :owner, Shop.Owner\n"
      )

    house = Dsl.define(Dsl.ecto(), "references", Dsl.get(Dsl.ecto(), "belongs_to"))

    original =
      extraction(
        Path.join(root, "a"),
        String.replace(schema, "references", "belongs_to"),
        &Ecto.defaults/1
      )

    aliased =
      extraction(Path.join(root, "b"), schema, fn options ->
        options
        |> Ecto.defaults()
        |> Pipeline.replace(Ecto.stage_schemas(), Ecto.schemas_stage(house))
      end)

    assert column(aliased, "owner_id")["data"] == column(original, "owner_id")["data"]
    refute column(aliased, "owner")
    assert Enum.map(aliased["entities"], & &1["id"]) == Enum.map(original["entities"], & &1["id"])
  end

  test "a composition naming a stage it lacks fails before any stage runs" do
    error =
      assert_raise ArgumentError, fn ->
        %Options{}
        |> Ecto.defaults()
        |> Pipeline.insert_after("tables", [Stage.new("team/mine", & &1)])
      end

    assert Exception.message(error) =~ "tables"

    assert Exception.message(error) =~
             "ecto-schema/files, ecto-schema/schemas, ecto-schema/migrations, ecto-schema/entities"
  end

  defp failure(root, stages) do
    request = Testing.fixture_request(root, id: "db")

    try do
      Ecto.extract(request, fn _options -> Pipeline.new(stages) end)
      flunk("the composition didn't fail")
    rescue
      error -> failed(error)
    end
  end

  defp failed(%Projections.ExtractorFailedError{} = error), do: error
  defp failed(%Projections.StageFailedError{cause: cause}), do: failed(cause)

  defp input_failure(inputs) do
    Options.read(inputs)
    flunk("#{inspect(inputs)} didn't fail")
  rescue
    error in Projections.ExtractorFailedError -> error
  end

  test "the files stage needs a path as inputs.paths does", %{tmp_dir: root} do
    by_hand = [
      Ecto.files([]),
      Ecto.schemas_stage(Dsl.ecto()),
      Ecto.migrations(nil),
      Ecto.entities()
    ]

    assert failure(root, by_hand) == input_failure(%{"paths" => []})

    assert input_failure(%{"paths" => []}).summary ==
             "inputs.paths doesn't name directories or files: name those to read schemas from, or leave it out to read every lib directory"

    assert input_failure(%{"paths" => []}).first.message ==
             "inputs.paths must name at least one directory or file"
  end

  test "the files and migrations stages check each entry as their inputs do", %{tmp_dir: root} do
    for {by_hand, inputs} <- [
          {[
             Ecto.files([""]),
             Ecto.schemas_stage(Dsl.ecto()),
             Ecto.migrations(nil),
             Ecto.entities()
           ], %{"paths" => [""]}},
          {[
             Ecto.files(nil),
             Ecto.schemas_stage(Dsl.ecto()),
             Ecto.migrations([""]),
             Ecto.entities()
           ], %{"migrations" => [""]}}
        ] do
      assert failure(root, by_hand) == input_failure(inputs)
    end
  end

  test "a single path or directory is checked as a list of one is" do
    for {single, list} <- [
          {%{"paths" => ""}, %{"paths" => [""]}},
          {%{"paths" => " "}, %{"paths" => [" "]}},
          {%{"migrations" => ""}, %{"migrations" => [""]}}
        ] do
      assert input_failure(single) == input_failure(list)
    end

    assert Options.read(%{"migrations" => false}).migrations == []
    assert Options.read(%{"migrations" => []}) == Options.read(%{"migrations" => false})
    assert input_failure(%{"paths" => nil}).first.message == "inputs.paths must be an array"

    assert input_failure(%{"migrations" => [1]}).first.message ==
             "inputs.migrations must be a nonempty string"
  end

  test "the schemas stage reads with the DSL it was made with", %{tmp_dir: root} do
    File.mkdir_p!(Path.join(root, "lib/shop"))

    File.write!(
      Path.join(root, "lib/shop/user.ex"),
      "defmodule Shop.User do\n  use Ecto.Schema\n\n  schema \"users\" do\n    field :email, :string\n    soft_delete()\n  end\nend\n"
    )

    soft_delete =
      Dsl.define(
        Dsl.ecto(),
        "soft_delete",
        &expand(&1, &2, &3, &4, "field :deleted_at, :utc_datetime")
      )

    columns = fn compose ->
      request = Testing.fixture_request(root, id: "db")

      {extraction, _log} =
        with_io(:stderr, fn -> Request.finish(request, Ecto.extract(request, compose)) end)

      for %{"kind" => "column", "label" => label} <- extraction["entities"], do: label
    end

    refute "deleted_at" in columns.(&Ecto.defaults/1)

    by_hand =
      columns.(fn _ ->
        Pipeline.new([
          Ecto.files(nil),
          Ecto.schemas_stage(soft_delete),
          Ecto.migrations(nil),
          Ecto.entities()
        ])
      end)

    assert "deleted_at" in by_hand

    assert by_hand ==
             columns.(fn options ->
               options
               |> Ecto.defaults()
               |> Pipeline.replace(Ecto.stage_schemas(), Ecto.schemas_stage(soft_delete))
             end)
  end
end
