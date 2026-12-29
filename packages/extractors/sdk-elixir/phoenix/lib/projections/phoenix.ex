defmodule Projections.Phoenix do
  @moduledoc """
  The core of the `phoenix-routes` built-in, public so a team composes its own routing macros on top
  of it rather than fork it: the route table a Phoenix application's router declares, read without
  compiling the application, Mix or its dependencies, as `api/v0`.

  The router's macros are evaluated as `Phoenix.Router` evaluates them, so scopes, `pipe_through`,
  `resources` (with `only:`, `except:`, singletons and nesting), `live`, `live_session` and
  `forward` expand to the routes `mix phx.routes` prints, each with the pipelines it goes through.
  Anything that needs the compiled application (another library's route macros, computed
  arguments) is listed as unresolved rather than guessed.

  The built-in is `defaults/1`, a pipeline of named stages over a `Projections.Phoenix.Routing`,
  each made by its factory: `files/1` (`stage_files/0`) finds and reads each router file,
  `evaluate/1` (`stage_evaluate/0`) evaluates its router modules with the router DSL
  (`Projections.Phoenix.Dsl`) and `entities_stage/0` (`stage_entities/0`) draws their routes. The
  definition's inputs are read once, into `Projections.Phoenix.Options`, and a stage gets its part
  when it's made. A team's routing macros are macros of its own in that DSL
  (`Projections.Phoenix.Dsl.define/3`, built from `Projections.Phoenix.Evaluator.expand/4`,
  `Projections.Phoenix.Evaluator.scope/5` and the other macros' evaluations), given to the evaluate
  stage it makes in place of the built-in's; `run/1` runs a composition as an extractor:

      alias Projections.Phoenix.{Dsl, Evaluator}

      # `health_check` is the team's macro for the route every service has.
      dsl =
        Dsl.define(Dsl.phoenix(), "health_check", fn evaluator, call, scope ->
          case Evaluator.expand(evaluator, call.statement, ~S(get "/up", MyAppWeb.HealthController, :show), scope) do
            {:ok, evaluated} -> evaluated
            {:error, error} -> {Evaluator.unresolved(evaluator, call.statement, Exception.message(error), scope), scope}
          end
        end)

      Projections.Phoenix.run(fn options ->
        options
        |> Projections.Phoenix.defaults()
        |> Projections.Pipeline.replace(Projections.Phoenix.stage_evaluate(), Projections.Phoenix.evaluate(dsl))
      end)
  """

  alias Projections.{Extractor, Request, Stage}
  alias Projections.Elixir.Expr
  alias Projections.Phoenix.{Build, Dsl, Evaluator, Names, Options, Route, Router, Routing}

  @stage_files "phoenix-routes/files"
  @stage_evaluate "phoenix-routes/evaluate"
  @stage_entities "phoenix-routes/entities"

  @limitations [
    "The routes the router module declares, read statically: routes another library's macros add (live_dashboard and the like), routes built from computed values (a for loop over a literal list is expanded), and a forwarded plug's own routes are listed as unresolved or as their forward, not expanded.",
    "Conditions such as `if Application.compile_env(:app, :dev_routes)` are recorded as written, not evaluated: a route under one is listed with it. Routes in another macro's block are listed with that macro as their condition.",
    "Helper names are recorded where an `as:` option gives them, prefixed by their scopes'; Phoenix's default helper names aren't derived.",
    "Aliases are joined as the scopes write them; `alias` directives in the router module aren't expanded.",
    "Routes are listed by path, not in the order Phoenix matches them."
  ]

  # Directories whose routers describe other applications: tests, fixtures, dependencies, build output.
  @ignored ~w(test tests fixtures examples vendor node_modules tmp deps _build priv)

  # The routers discovered without `inputs.router`, outside ignored folders.
  @discovered "**/lib/*_web/router.ex"

  @typedoc "A composition of the built-in's stages, from its options."
  @type compose :: (Options.t() -> Projections.Pipeline.t(Routing.t()))

  @doc "The built-in's name, which `run/2` reports its failures under."
  @spec extractor() :: String.t()
  def extractor, do: "phoenix-routes"

  @doc "The stage that finds each router file and reads it."
  @spec stage_files() :: String.t()
  def stage_files, do: @stage_files

  @doc "The stage that evaluates the router modules each file defines with the router DSL its stage is made with (`evaluate/1`)."
  @spec stage_evaluate() :: String.t()
  def stage_evaluate, do: @stage_evaluate

  @doc "The stage that draws each router's routes, pipelines, live sessions and unresolved declarations as entities."
  @spec stage_entities() :: String.t()
  def stage_entities, do: @stage_entities

  @doc "What the reader always leaves out, listed in `metadata.limitations`."
  @spec limitations() :: [String.t()]
  def limitations, do: @limitations

  @doc "The pattern of the routers discovered without `inputs.router`, the subject: `**/lib/*_web/router.ex`."
  @spec discovered_pattern() :: String.t()
  def discovered_pattern, do: @discovered

  @doc "Whether `path` is an application's router, `[<app>/]lib/<name>_web/router.ex`."
  @spec discovered?(String.t()) :: boolean()
  def discovered?(path) do
    case path |> String.split("/") |> Enum.reverse() do
      ["router.ex", web, "lib" | _] -> String.ends_with?(web, "_web") and byte_size(web) > 4
      _ -> false
    end
  end

  @doc "Whether `path` is under a folder whose routers describe other applications (tests, dependencies, build output)."
  @spec ignored?(String.t()) :: boolean()
  def ignored?(path),
    do: path |> String.split("/") |> Enum.drop(-1) |> Enum.any?(&(&1 in @ignored))

  @doc """
  What a router's IDs are prefixed with: its application's directory (`apps/shop_web` for
  `apps/shop_web/lib/shop_web/router.ex`, nothing at the root), and its file's name when it isn't
  `router.ex`. When several routers read share one, each is prefixed with its module too.
  """
  @spec application(String.t()) :: String.t()
  def application(path) do
    {directory, file} =
      case :binary.matches(path, "/") do
        [] -> {"", path}
        matches -> path |> split_at(matches |> List.last() |> elem(0))
      end

    root =
      case last_index(directory, "/lib/") do
        nil when directory == "lib" -> ""
        nil -> if String.starts_with?(directory, "lib/"), do: "", else: directory
        index -> binary_part(directory, 0, index)
      end

    stem = Projections.Phoenix.Syntax.strip_suffix(file, ".ex")

    case {root, stem} do
      {root, "router"} -> root
      {"", stem} -> stem
      {root, stem} -> "#{root}/#{stem}"
    end
  end

  defp split_at(path, index),
    do: {binary_part(path, 0, index), binary_part(path, index + 1, byte_size(path) - index - 1)}

  # The byte index of the last occurrence of `pattern` in `text`, overlapping ones included.
  defp last_index(text, pattern) do
    last = byte_size(text) - byte_size(pattern)

    if last < 0,
      do: nil,
      else: Enum.find(last..0//-1, &(binary_part(text, &1, byte_size(pattern)) == pattern))
  end

  @doc "The routers a file defines, with Phoenix's router DSL; fails when it doesn't parse or defines none."
  @spec read(String.t(), String.t()) :: [Router.t()]
  def read(path, source), do: read_with(path, source, Dsl.phoenix())

  @doc """
  The routers a file defines, evaluated with `dsl`; fails (`Projections.Extractor.fail/2`) when it
  doesn't parse or defines none.
  """
  @spec read_with(String.t(), String.t(), Dsl.t()) :: [Router.t()]
  def read_with(path, source, %Dsl{} = dsl) do
    case Projections.Elixir.parse(source, path) do
      {:error, error} ->
        Extractor.fail(
          "A router file doesn't parse as Elixir: fix it, or report it if Elixir compiles it",
          %{message: error.message, path: path, line: error.line}
        )

      {:ok, statements} ->
        case Evaluator.routers(statements, path, dsl) do
          [] ->
            Extractor.fail(
              "A router file defines no Phoenix router: name the routers to read with inputs.router",
              %{
                message: "no module in it uses Phoenix.Router (or `use MyAppWeb, :router`)",
                path: path
              }
            )

          found ->
            found
        end
    end
  end

  @doc "The routers `statements` (a file's, at `path`) define: each module that uses `Phoenix.Router`, at any depth."
  @spec routers([Expr.t()], String.t()) :: [Router.t()]
  def routers(statements, path), do: Evaluator.routers(statements, path, Dsl.phoenix())

  @doc "The routers `statements` (a file's, at `path`) define, evaluated with `dsl`."
  @spec routers_with([Expr.t()], String.t(), Dsl.t()) :: [Router.t()]
  def routers_with(statements, path, %Dsl{} = dsl), do: Evaluator.routers(statements, path, dsl)

  @doc """
  The arguments `elixir` writes, as a macro would take them (`"/admin", ShopWeb.Admin, as: :admin`):
  how a macro of a team's own hands a scope or route its arguments. An error, with why, when it isn't
  only a macro's arguments.
  """
  @spec arguments(String.t()) :: {:ok, [Projections.Elixir.arg()]} | {:error, String.t()}
  def arguments(elixir) do
    case Projections.Elixir.parse("arguments #{elixir}\n", "arguments") do
      {:ok, [statement]} ->
        case Expr.local_call(statement) do
          {"arguments", args, nil} -> {:ok, args}
          _ -> {:error, "`#{elixir}` isn't only a macro's arguments"}
        end

      {:ok, _statements} ->
        {:error, "`#{elixir}` isn't only a macro's arguments"}

      {:error, error} ->
        {:error, Exception.message(error)}
    end
  end

  @doc "The entities of `router`, in the application at `app` (its directory, `\"\"` at the repository root)."
  @spec entities(String.t(), Router.t()) :: [map()]
  defdelegate entities(app, router), to: Build

  @doc "What a route reaches and what it goes through, as one line (`Projections.Phoenix.Build.signature/1`)."
  @spec signature(Route.t()) :: String.t()
  defdelegate signature(route), to: Build

  @doc "`MyAppWeb.UserController` to `user`, as `Phoenix.Naming.resource_name/2` names a resource."
  @spec resource_name(String.t(), String.t()) :: String.t()
  defdelegate resource_name(module, suffix), to: Names

  @doc "`UserProfile` to `user_profile` and `HTTPClient` to `http_client`, as `Macro.underscore/1` writes them."
  @spec underscore(String.t()) :: String.t()
  defdelegate underscore(name), to: Names

  @doc """
  The files stage (`stage_files/0`): the router files `router` selects (`Projections.Phoenix.Options`'
  `router`), or every application's when it's `nil`.
  """
  @spec files([String.t()] | nil) :: Stage.t(Routing.t())
  def files(router), do: Stage.new(@stage_files, &Routing.read_files(&1, router))

  @doc """
  The evaluate stage (`stage_evaluate/0`): the router modules each file defines, evaluated with
  `dsl`: Phoenix's own (`Projections.Phoenix.Dsl.phoenix/0`), or that with a team's macros defined.
  """
  @spec evaluate(Dsl.t()) :: Stage.t(Routing.t())
  def evaluate(%Dsl{} = dsl), do: Stage.new(@stage_evaluate, &Routing.evaluate(&1, dsl))

  @doc "The entities stage (`stage_entities/0`): each router's routes, pipelines, live sessions and unresolved declarations."
  @spec entities_stage() :: Stage.t(Routing.t())
  def entities_stage, do: Stage.new(@stage_entities, &Routing.draw/1)

  @doc """
  The `phoenix-routes` built-in: its stages, in order, the files stage given
  `Projections.Phoenix.Options`' `router` and the evaluate stage Phoenix's router DSL.
  """
  @spec defaults(Options.t()) :: Projections.Pipeline.t(Routing.t())
  def defaults(%Options{} = options),
    do:
      Projections.Pipeline.new([files(options.router), evaluate(Dsl.phoenix()), entities_stage()])

  @doc """
  The extraction `compose` makes of the revision `request` examines, the definition's inputs read
  into `Projections.Phoenix.Options` first: the built-in's, for `&defaults/1`. Its fields, as
  `Projections.Request.finish/2` takes them.
  """
  @spec extract(Request.t(), compose()) :: keyword()
  def extract(%Request{} = request, compose) when is_function(compose, 1) do
    pipeline = compose.(Options.read(request))
    pipeline |> Projections.Pipeline.run(Routing.new(request)) |> Routing.extraction()
  end

  @doc """
  Runs `compose` as an extractor process (`Projections.Extractor.run/2`): reads the request on stdin
  and writes the extraction. The built-in is `run(&defaults/1)`.
  """
  @spec run(compose(), keyword()) :: non_neg_integer() | no_return()
  def run(compose, options \\ []), do: Extractor.run(&extract(&1, compose), options)
end
