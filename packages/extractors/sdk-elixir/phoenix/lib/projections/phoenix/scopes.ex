defmodule Projections.Phoenix.Scopes do
  @moduledoc false
  # `scope` and `live_session`: the state they give the routes inside them.

  alias Projections.Elixir.{Block, Expr}
  alias Projections.Phoenix.{Evaluator, LiveSession, Scope, Syntax}

  @doc false
  # `scope "/path", Alias, options do … end`: its block, evaluated in the scope it opens.
  def scope(evaluator, statement, _args, nil, outer),
    do: Evaluator.unresolved(evaluator, statement, "a scope without a block", outer)

  def scope(evaluator, statement, args, %Block{} = block, outer) do
    {positional, pairs} = Syntax.split(args)

    with {:ok, path, alias_name, options} <- arguments(positional, outer),
         {:ok, pairs} <- with_options(pairs, options),
         {:ok, scope, path, alias_name, reset} <- keywords(pairs, outer, path, alias_name) do
      scope = if path, do: %{scope | path: scope.path ++ Syntax.segments(path)}, else: scope

      scope =
        case {reset, alias_name} do
          {true, _} -> %{scope | alias: []}
          {false, nil} -> scope
          {false, alias_name} -> %{scope | alias: scope.alias ++ [alias_name]}
        end

      {evaluator, _scope} = Evaluator.body(evaluator, block.body, scope)
      evaluator
    else
      {:unresolved, reason} -> Evaluator.unresolved(evaluator, statement, reason, outer)
    end
  end

  # `scope path`, `scope path, Alias`, `scope path, options`, `scope path, Alias, options` or `scope options`: the path,
  # the alias and the options given positionally.
  defp arguments([], _outer), do: {:ok, nil, nil, nil}

  defp arguments([first | rest], outer) do
    case {Scope.text(outer, first), rest} do
      {nil, []} -> {:ok, nil, nil, first}
      {nil, _} -> {:unresolved, "the scope's path is computed"}
      {path, rest} when length(rest) <= 2 -> path_arguments(path, rest)
      {_path, _} -> {:unresolved, "the scope's path is computed"}
    end
  end

  defp path_arguments(path, []), do: {:ok, path, nil, nil}

  defp path_arguments(path, [second]) do
    case Expr.alias_name(second) do
      nil -> {:ok, path, nil, second}
      alias_name -> {:ok, path, alias_name, nil}
    end
  end

  defp path_arguments(path, [second, third]) do
    case Expr.alias_name(second) do
      nil -> {:unresolved, "the scope's alias is computed"}
      alias_name -> {:ok, path, alias_name, third}
    end
  end

  defp with_options(pairs, nil), do: {:ok, pairs}

  defp with_options(pairs, options) do
    case Syntax.pairs_of(options) do
      nil -> {:unresolved, "the scope's options are computed"}
      given -> {:ok, pairs ++ given}
    end
  end

  # The scope the keywords open from `outer`, with the path and alias they give and whether `alias: false` resets it.
  defp keywords(pairs, outer, path, alias_name) do
    Enum.reduce_while(pairs, {:ok, outer, path, alias_name, false}, fn {key, value},
                                                                       {:ok, scope, path,
                                                                        alias_name, reset} ->
      case keyword(key, value, outer, scope) do
        {:path, path} -> {:cont, {:ok, scope, path, alias_name, reset}}
        :reset_alias -> {:cont, {:ok, scope, path, alias_name, true}}
        {:alias, alias_name} -> {:cont, {:ok, scope, path, alias_name, reset}}
        {:scope, scope} -> {:cont, {:ok, scope, path, alias_name, reset}}
        {:unresolved, _reason} = unresolved -> {:halt, unresolved}
      end
    end)
  end

  defp keyword("path", value, outer, _scope) do
    case Scope.text(outer, value) do
      nil -> {:unresolved, "the scope's path is computed"}
      path -> {:path, path}
    end
  end

  defp keyword("alias", value, _outer, _scope) do
    case {Expr.bool(value), Expr.alias_name(value)} do
      {false, _} -> :reset_alias
      {_, nil} -> {:unresolved, "the scope's alias is computed"}
      {_, alias_name} -> {:alias, alias_name}
    end
  end

  defp keyword("as", value, _outer, scope) do
    case {Expr.bool(value), Expr.atom(value) || Expr.string(value)} do
      {false, _} -> {:scope, %{scope | as: []}}
      {_, nil} -> {:unresolved, "the scope's helper prefix is computed"}
      {_, name} -> {:scope, %{scope | as: scope.as ++ [name]}}
    end
  end

  defp keyword("host", value, _outer, scope) do
    case hosts(value) do
      nil -> {:unresolved, "the scope's host is computed"}
      hosts -> {:scope, %{scope | hosts: hosts}}
    end
  end

  defp keyword(key, value, _outer, scope),
    do: {:scope, %{scope | options: scope.options ++ ["#{key}: #{Expr.compact(value)}"]}}

  defp hosts(value) do
    case {Expr.string(value), Expr.list(value)} do
      {host, _} when is_binary(host) ->
        [host]

      {nil, nil} ->
        nil

      {nil, items} ->
        hosts =
          Enum.map(items, fn
            {:positional, expr} -> Expr.string(expr)
            {:pair, _, _} -> nil
          end)

        if Enum.any?(hosts, &is_nil/1), do: nil, else: hosts
    end
  end

  @doc false
  # `live_session :name, options do … end`: its block's LiveView routes, in the session.
  def live_session(evaluator, statement, args, block, outer) do
    case {Syntax.positional_atom(List.first(args)), block} do
      {name, %Block{} = block} when is_binary(name) ->
        {positional, pairs} = Syntax.split(tl(args))

        case with_options(pairs, List.first(positional)) do
          {:unresolved, _} ->
            Evaluator.unresolved(
              evaluator,
              statement,
              "the live_session's options are computed",
              outer
            )

          {:ok, given} ->
            session = %LiveSession{
              name: name,
              options: Enum.map(given, fn {key, value} -> "#{key}: #{Expr.compact(value)}" end),
              conditions: outer.conditions,
              source: evaluator.path,
              line: statement.line
            }

            evaluator = Evaluator.add(evaluator, :live_sessions, session)

            {evaluator, _scope} =
              Evaluator.body(evaluator, block.body, %{outer | live_session: name})

            evaluator
        end

      _ ->
        Evaluator.unresolved(
          evaluator,
          statement,
          "a live_session is a name, options and a block",
          outer
        )
    end
  end
end
