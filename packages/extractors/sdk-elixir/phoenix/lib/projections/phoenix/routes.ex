defmodule Projections.Phoenix.Routes do
  @moduledoc false
  # Routes to controllers, LiveViews and forwarded plugs, joined with their scope.

  alias Projections.Elixir.Expr
  alias Projections.Phoenix.{Evaluator, Route, Scope, Syntax}

  @doc false
  # A route's path joined with its scope's, or why it can't be.
  @spec path(Expr.t() | nil, Scope.t()) :: {:ok, String.t()} | {:unresolved, String.t()}
  def path(nil, _scope), do: {:unresolved, "the path is missing"}

  def path(expr, scope) do
    case Scope.text(scope, expr) do
      nil -> {:unresolved, "the path is computed"}
      path -> {:ok, "/" <> Enum.join(scope.path ++ Syntax.segments(path), "/")}
    end
  end

  @doc false
  # A plug or controller module joined with its scope's alias when `alias?` (an Erlang module's atom as written), or
  # `nil` when it is computed (`@controller`, a variable).
  @spec module(Expr.t(), Scope.t(), boolean()) :: String.t() | nil
  def module(expr, scope, alias?) do
    case {Expr.alias_name(expr), Expr.atom(expr)} do
      {module, _} when is_binary(module) and alias? and scope.alias != [] ->
        Enum.join(scope.alias, ".") <> "." <> module

      {module, _} when is_binary(module) ->
        module

      {nil, atom} when is_binary(atom) ->
        Expr.compact(expr)

      _ ->
        nil
    end
  end

  @doc false
  # The helper name an `as:` gives, prefixed by the scope's.
  @spec helper(Scope.t(), Expr.t() | nil) :: String.t() | nil
  def helper(_scope, nil), do: nil

  def helper(scope, as) do
    case Expr.atom(as) || Expr.string(as) do
      nil -> nil
      name -> Enum.join(scope.as ++ [name], "_")
    end
  end

  @doc false
  # Route options other than `as:` and `alias:`, with the scope's, as written.
  @spec options(Scope.t(), [{String.t(), Expr.t()}]) :: [String.t()]
  def options(scope, pairs) do
    scope.options ++
      for {key, value} <- pairs, key not in ["as", "alias"], do: "#{key}: #{Expr.compact(value)}"
  end

  @doc false
  # The evaluator with `route` added to its router, from `scope`.
  @spec push(Evaluator.t(), Expr.t(), map(), Scope.t()) :: Evaluator.t()
  def push(%Evaluator{} = evaluator, statement, fields, scope) do
    route =
      struct!(
        Route,
        Map.merge(fields, %{
          pipelines: scope.pipes,
          live_session: scope.live_session,
          hosts: scope.hosts,
          conditions: scope.conditions,
          source: evaluator.path,
          line: statement.line
        })
      )

    Evaluator.add(evaluator, :routes, route)
  end

  @doc false
  # Options given as a fourth positional argument (`get "/", Page, :home, [as: :root]`), added to `pairs`.
  @spec positional_options(Expr.t() | nil, [{String.t(), Expr.t()}]) ::
          {:ok, [{String.t(), Expr.t()}]} | :error
  def positional_options(nil, pairs), do: {:ok, pairs}

  def positional_options(options, pairs) do
    case Syntax.pairs_of(options) do
      nil -> :error
      given -> {:ok, pairs ++ given}
    end
  end

  # The options a route gives as its fourth positional argument, added to `pairs`.
  defp fourth_options(positional, pairs), do: positional_options(Enum.at(positional, 3), pairs)

  @doc false
  # `get path, Controller, :action, options` and the other verbs.
  def route(evaluator, statement, verb, args, scope) do
    {positional, pairs} = Syntax.split(args)

    with {:ok, plug, action, pairs} <- plug_and_action(positional, pairs),
         {:options, {:ok, pairs}} <- {:options, fourth_options(positional, pairs)},
         {:ok, path} <- path(List.first(positional), scope),
         {:module, module} when is_binary(module) <-
           {:module, module(plug, scope, aliased?(pairs))} do
      push(
        evaluator,
        statement,
        %{
          target: :controller,
          verb: verb,
          path: path,
          module: module,
          action: action,
          name: helper(scope, Syntax.keyword_value(pairs, "as")),
          options: options(scope, pairs)
        },
        scope
      )
    else
      {:unresolved, reason} ->
        Evaluator.unresolved(evaluator, statement, reason, scope)

      {:options, :error} ->
        Evaluator.unresolved(evaluator, statement, "the route's options are computed", scope)

      {:module, nil} ->
        Evaluator.unresolved(evaluator, statement, "the plug is computed", scope)
    end
  end

  # Whether a route's module is joined with its scope's alias: unless it says `alias: false`.
  defp aliased?(pairs) do
    case Syntax.keyword_value(pairs, "alias") do
      nil -> true
      value -> Expr.bool(value) != false
    end
  end

  defp plug_and_action([_, plug, action], pairs), do: {:ok, plug, action_text(action), pairs}
  defp plug_and_action([_, plug, action, _], pairs), do: {:ok, plug, action_text(action), pairs}
  # The keywords are the plug's options; the route has none.
  defp plug_and_action([_, plug], [_ | _] = pairs),
    do: {:ok, plug, "[" <> Syntax.keywords(pairs) <> "]", []}

  defp plug_and_action(_positional, _pairs),
    do: {:unresolved, "a route is a path, a plug and its options"}

  @doc false
  # `live path, LiveView, :action, options`.
  def live(evaluator, statement, args, scope) do
    {positional, pairs} = Syntax.split(args)

    with {:ok, view, action} <- view_and_action(positional),
         {:options, {:ok, pairs}} <- {:options, fourth_options(positional, pairs)},
         {:ok, path} <- path(List.first(positional), scope),
         {:module, module} when is_binary(module) <- {:module, module(view, scope, true)} do
      push(
        evaluator,
        statement,
        %{
          target: :live,
          verb: "GET",
          path: path,
          module: module,
          action: action,
          name: helper(scope, Syntax.keyword_value(pairs, "as")),
          options: options(scope, pairs)
        },
        scope
      )
    else
      {:unresolved, reason} ->
        Evaluator.unresolved(evaluator, statement, reason, scope)

      {:options, :error} ->
        Evaluator.unresolved(evaluator, statement, "the route's options are computed", scope)

      {:module, nil} ->
        Evaluator.unresolved(evaluator, statement, "the LiveView is computed", scope)
    end
  end

  defp view_and_action([_, view]), do: {:ok, view, nil}
  defp view_and_action([_, view, action]), do: {:ok, view, action_text(action)}
  defp view_and_action([_, view, action, _]), do: {:ok, view, action_text(action)}

  defp view_and_action(_positional),
    do: {:unresolved, "a live route is a path, a LiveView, an action and options"}

  @doc false
  # `forward path, Plug, plug_options, router_options`.
  def forward(evaluator, statement, args, scope) do
    {positional, pairs} = Syntax.split(args)

    with {:plug, plug} when plug != nil <- {:plug, Enum.at(positional, 1)},
         {:ok, path} <- forward_path(List.first(positional), scope),
         {:ok, plug_options, router_options} <- forward_options(positional, pairs),
         {:module, module} when is_binary(module) <- {:module, module(plug, scope, true)} do
      push(
        evaluator,
        statement,
        %{
          target: :forward,
          verb: "ANY",
          path: path,
          module: module,
          action: plug_options,
          name: helper(scope, Syntax.keyword_value(router_options, "as")),
          options: options(scope, router_options)
        },
        scope
      )
    else
      {:plug, nil} ->
        Evaluator.unresolved(evaluator, statement, "forward takes a path and a plug", scope)

      {:unresolved, reason} ->
        Evaluator.unresolved(evaluator, statement, reason, scope)

      {:module, nil} ->
        Evaluator.unresolved(evaluator, statement, "the plug is computed", scope)
    end
  end

  defp forward_path(expr, scope) do
    with {:ok, path} <- path(expr, scope) do
      if path |> String.split("/") |> Enum.any?(&String.starts_with?(&1, [":", "*"])),
        do: {:unresolved, "Phoenix forwards only static paths"},
        else: {:ok, path}
    end
  end

  # The plug's options as written and the router's options. Keywords after the plug are its options, unless they are
  # given positionally: then trailing keywords are the router's options.
  defp forward_options(positional, pairs) do
    case Enum.at(positional, 2) do
      nil when pairs != [] ->
        {:ok, Syntax.keywords(pairs), []}

      nil ->
        {:ok, nil, []}

      options ->
        case positional_options(Enum.at(positional, 3), []) do
          {:ok, router_options} -> {:ok, Expr.compact(options), router_options ++ pairs}
          :error -> {:unresolved, "the forward's options are computed"}
        end
    end
  end

  @doc false
  # An action as `mix phx.routes` prints it (`:index`), or its options as written.
  @spec action_text(Expr.t()) :: String.t()
  def action_text(expr) do
    case Expr.atom(expr) do
      nil -> Expr.compact(expr)
      atom -> Syntax.atom(atom)
    end
  end
end
