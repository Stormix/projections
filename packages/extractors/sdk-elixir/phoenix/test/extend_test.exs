defmodule Projections.Phoenix.ExtendTest do
  # The extension conformance test (docs/design/built-ins-from-public-parts.md): a team's routing macros composed on top
  # of the built-in's default composition, through the public library alone, without changing the built-in. Its macros
  # are the example the README's "Extending" section shows. And the factories work as their inputs do: a stage made by
  # hand keeps the invariants the definition's inputs have.
  use ExUnit.Case, async: true

  import ExUnit.CaptureIO

  alias Projections.{Pipeline, Request, Stage, Testing}
  alias Projections.Phoenix
  alias Projections.Phoenix.{Dsl, Evaluator, Options}

  @moduletag :tmp_dir

  @router """
  defmodule ShopWeb.Router do
    use ShopWeb, :router

    pipeline :browser do
      plug :fetch_session
    end

    pipeline :admin do
      plug ShopWeb.RequireAdmin
    end

    scope "/", ShopWeb do
      pipe_through :browser
      get "/", PageController, :home
      health_check
    end

    admin_scope "/admin" do
      resources "/reports", ReportController, only: [:index]
    end
  end
  """

  # What the admin area's routes go through.
  @admin "pipe_through [:browser, :admin]"

  # Evaluates `elixir` in place of the macro's statement, or lists the statement as unresolved when it isn't Elixir.
  defp expand(evaluator, call, scope, elixir) do
    case Evaluator.expand(evaluator, call.statement, elixir, scope) do
      {:ok, evaluated} ->
        evaluated

      {:error, error} ->
        {Evaluator.unresolved(evaluator, call.statement, Exception.message(error), scope), scope}
    end
  end

  # The team's macros: `health_check` draws the health route every service has (its scope's `HealthController`), and
  # `admin_scope path do … end` is a scope of the admin area's controllers that goes through the browser and admin
  # pipelines.
  defp macros do
    Dsl.phoenix()
    |> Dsl.define("health_check", &expand(&1, &2, &3, ~S(get "/up", HealthController, :show)))
    |> Dsl.define("admin_scope", fn evaluator, call, scope ->
      with [path | _] <- call.args,
           {:ok, args} <- Phoenix.arguments("ShopWeb.Admin, as: :admin"),
           {:ok, {evaluator, admin}} <- admin(evaluator, call, scope) do
        {Evaluator.scope(evaluator, call.statement, [path | args], call.block, admin), scope}
      else
        {:error, %Projections.Elixir.SyntaxError{} = error} ->
          {Evaluator.unresolved(evaluator, call.statement, Exception.message(error), scope),
           scope}

        _ ->
          {Evaluator.unresolved(
             evaluator,
             call.statement,
             "admin_scope takes a path and a block",
             scope
           ), scope}
      end
    end)
  end

  # The scope the admin area's routes are in: `scope`, going through its pipelines.
  defp admin(evaluator, call, scope),
    do: Evaluator.expand(evaluator, call.statement, @admin, scope)

  # The conventions on top of the built-in: its evaluate stage made with the team's macros.
  defp compose(options),
    do:
      options
      |> Phoenix.defaults()
      |> Pipeline.replace(Phoenix.stage_evaluate(), Phoenix.evaluate(macros()))

  # The extraction `compose` makes of an application whose router is `source`.
  defp extraction(root, source, compose) do
    File.mkdir_p!(Path.join(root, "lib/shop_web"))
    File.write!(Path.join(root, "lib/shop_web/router.ex"), source)
    request = Testing.fixture_request(root, id: "routes")

    {extraction, _log} =
      with_io(:stderr, fn -> Request.finish(request, Phoenix.extract(request, compose)) end)

    extraction
  end

  defp entity(extraction, id), do: Enum.find(extraction["entities"], &(&1["id"] == id))

  test "a team's routing macros compose on the default", %{tmp_dir: root} do
    built_in = extraction(root, @router, &Phoenix.defaults/1)

    # The built-in can't know the macros: the health check is unresolved, and the admin scope's routes are listed under
    # it as a condition, at the wrong path. What the macros replace is all the extension doesn't keep.
    assert Enum.any?(built_in["entities"], &String.starts_with?(&1["id"], "unresolved:"))
    assert entity(built_in, "route:/reports GET")

    composed =
      Testing.Preservation.compose(
        fn ->
          replaced =
            &(String.starts_with?(&1["id"], "unresolved:") or &1["id"] == "route:/reports GET")

          %{built_in | "entities" => Enum.reject(built_in["entities"], replaced)}
        end,
        fn -> extraction(root, @router, &compose/1) end
      )

    refute Enum.any?(
             composed.extraction["entities"],
             &String.starts_with?(&1["id"], "unresolved:")
           )

    assert composed.added == ["route:/admin/reports GET", "route:/up GET"]

    health = entity(composed.extraction, "route:/up GET")
    assert health["data"]["module"] == "ShopWeb.HealthController"
    assert health["data"]["pipelines"] == ["browser"]
    assert hd(health["evidence"])["location"]["line"] == 15

    reports = entity(composed.extraction, "route:/admin/reports GET")["data"]
    assert reports["module"] == "ShopWeb.Admin.ReportController"
    assert reports["pipelines"] == ["browser", "admin"]
  end

  test "arguments are only a macro's arguments" do
    assert {:ok, args} = Phoenix.arguments(~S("/admin", ShopWeb.Admin, as: :admin))
    assert length(args) == 3

    for elixir <- ["\"/a\" do\nend", "\"/a\"\nget \"/b\""] do
      assert {:error, _why} = Phoenix.arguments(elixir), inspect(elixir)
    end
  end

  test "a composition naming a stage it lacks fails before any stage runs" do
    error =
      assert_raise ArgumentError, fn ->
        %Options{}
        |> Phoenix.defaults()
        |> Pipeline.insert_after("routes", [Stage.new("mine", & &1)])
      end

    assert Exception.message(error) =~ "routes"

    assert Exception.message(error) =~
             "phoenix-routes/files, phoenix-routes/evaluate, phoenix-routes/entities"
  end

  defp failure(root, stages) do
    request = Testing.fixture_request(root, id: "routes")

    try do
      Phoenix.extract(request, fn _options -> Pipeline.new(stages) end)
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

  test "the files stage needs a router as inputs.router does", %{tmp_dir: root} do
    by_hand = [Phoenix.files([]), Phoenix.evaluate(Dsl.phoenix()), Phoenix.entities_stage()]
    assert failure(root, by_hand) == input_failure(%{"router" => []})

    assert input_failure(%{"router" => []}).summary ==
             "inputs.router doesn't name router files: name each router to read, such as lib/shop_web/router.ex, or leave it out to find them"

    assert input_failure(%{"router" => []}).first.message ==
             "inputs.router must name at least one router file"
  end

  test "the files stage checks each router as inputs.router does", %{tmp_dir: root} do
    for router <- [[""], [" "], ["lib/web/router.ex", "a\0b"]] do
      by_hand = [Phoenix.files(router), Phoenix.evaluate(Dsl.phoenix()), Phoenix.entities_stage()]
      assert failure(root, by_hand) == input_failure(%{"router" => router}), inspect(router)
    end
  end

  test "a single router is checked as a list of one is" do
    for router <- ["", " "] do
      assert input_failure(%{"router" => router}) == input_failure(%{"router" => [router]})
    end

    assert input_failure(%{"router" => nil}).first.message == "inputs.router must be an array"

    assert input_failure(%{"router" => [1]}).first.message ==
             "inputs.router must be a nonempty string"
  end

  test "the evaluate stage evaluates with the DSL it was made with", %{tmp_dir: root} do
    router =
      "defmodule ShopWeb.Router do\n  use ShopWeb, :router\n\n  scope \"/\", ShopWeb do\n    health_check\n  end\nend\n"

    health_check =
      Dsl.define(
        Dsl.phoenix(),
        "health_check",
        &expand(&1, &2, &3, ~S(get "/up", HealthController, :show))
      )

    routes = fn compose ->
      for %{"kind" => "route", "label" => label} <- extraction(root, router, compose)["entities"],
          do: label
    end

    assert routes.(&Phoenix.defaults/1) == []

    by_hand =
      routes.(fn _ ->
        Pipeline.new([
          Phoenix.files(nil),
          Phoenix.evaluate(health_check),
          Phoenix.entities_stage()
        ])
      end)

    assert by_hand == ["GET /up"]

    assert by_hand ==
             routes.(fn options ->
               options
               |> Phoenix.defaults()
               |> Pipeline.replace(Phoenix.stage_evaluate(), Phoenix.evaluate(health_check))
             end)
  end
end
