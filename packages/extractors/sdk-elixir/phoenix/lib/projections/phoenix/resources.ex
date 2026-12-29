defmodule Projections.Phoenix.Resources do
  @moduledoc false
  # `resources`: each action's routes in Phoenix's order, and nested routes at the member path.

  alias Projections.Elixir.{Block, Expr}
  alias Projections.Phoenix.{Evaluator, Names, Routes, Scope, Syntax}

  # A resource's actions, in the order Phoenix adds their routes.
  @actions ~w(index edit new show create update delete)

  @doc false
  # `resources path, Controller, options` and its nested routes.
  def resources(evaluator, statement, args, block, scope) do
    case resource(args, scope) do
      {:unresolved, reason} -> Evaluator.unresolved(evaluator, statement, reason, scope)
      {:ok, resource} -> draw(evaluator, statement, block, scope, resource)
    end
  end

  # What a resource's arguments say: its path, controller, actions and options, or why they can't be read.
  defp resource(args, scope) do
    {positional, pairs} = Syntax.split(args)

    with {:ok, path_arg, controller, rest} <- path_and_controller(positional),
         {:options, {:ok, pairs}} <-
           {:options, Routes.positional_options(List.first(rest), pairs)},
         {:path, path} when is_binary(path) <- {:path, Scope.text(scope, path_arg)},
         {:controller, name} when is_binary(name) <- {:controller, Expr.alias_name(controller)},
         singleton = singleton?(pairs),
         {:ok, actions} <- actions(pairs, singleton),
         {:module, module} when is_binary(module) <-
           {:module, Routes.module(controller, scope, true)} do
      {:ok,
       %{
         path: path,
         module: module,
         singleton: singleton,
         param: text(pairs, "param") || "id",
         name: text(pairs, "name") || Names.resource_name(name, "Controller"),
         actions: actions,
         pairs: pairs
       }}
    else
      {:unresolved, _reason} = unresolved -> unresolved
      {:options, :error} -> {:unresolved, "the resource's options are computed"}
      {:path, nil} -> {:unresolved, "the path is computed"}
      {:controller, nil} -> {:unresolved, "the controller is computed"}
      {:module, nil} -> {:unresolved, "the controller is computed"}
    end
  end

  defp path_and_controller([path, controller | rest]), do: {:ok, path, controller, rest}

  defp path_and_controller(_positional),
    do: {:unresolved, "resources takes a path and a controller"}

  defp singleton?(pairs) do
    case Syntax.keyword_value(pairs, "singleton") do
      nil -> false
      value -> Expr.bool(value) == true
    end
  end

  # A keyword's string or atom.
  defp text(pairs, key) do
    case Syntax.keyword_value(pairs, key) do
      nil -> nil
      value -> Expr.string(value) || Expr.atom(value)
    end
  end

  # The actions `only:` or `except:` leave of those the resource supports (all but `index` for a singleton).
  defp actions(pairs, singleton) do
    supported = Enum.reject(@actions, &(singleton and &1 == "index"))

    case {Syntax.keyword_value(pairs, "only"), Syntax.keyword_value(pairs, "except")} do
      {nil, nil} -> {:ok, supported}
      {nil, except} -> filtered(supported, Expr.atoms(except), false)
      {only, _} -> filtered(supported, Expr.atoms(only), true)
    end
  end

  defp filtered(_supported, nil, _keep), do: {:unresolved, "the resource's actions are computed"}
  defp filtered(supported, named, keep), do: {:ok, Enum.filter(supported, &(&1 in named == keep))}

  defp draw(evaluator, statement, block, scope, resource) do
    %{path: path, module: module, singleton: singleton, param: param, pairs: pairs} = resource
    helper = Routes.helper(scope, Syntax.keyword_value(pairs, "as"))
    route_pairs = Enum.filter(pairs, fn {key, _} -> key in ["private", "assigns"] end)
    options = Routes.options(scope, route_pairs)
    base = Syntax.segments(path)
    join = fn suffix -> "/" <> Enum.join(scope.path ++ base ++ suffix, "/") end
    # A singleton's member routes are at its own path.
    at = if singleton, do: [], else: [":#{param}"]

    evaluator =
      for action <- resource.actions,
          {verb, path} <- routes(action, join, at),
          reduce: evaluator do
        evaluator ->
          # Phoenix names an update's PUT route nothing, so it doesn't repeat the PATCH route's helper.
          route = %{
            target: :controller,
            verb: verb,
            path: path,
            module: module,
            action: Syntax.atom(action),
            name: if(verb == "PUT", do: nil, else: helper),
            options: options
          }

          Routes.push(evaluator, statement, route, scope)
      end

    case block do
      nil -> evaluator
      %Block{} -> nested(evaluator, block, scope, resource, base, route_pairs)
    end
  end

  defp routes("index", join, _at), do: [{"GET", join.([])}]
  defp routes("edit", join, at), do: [{"GET", join.(at ++ ["edit"])}]
  defp routes("new", join, _at), do: [{"GET", join.(["new"])}]
  defp routes("show", join, at), do: [{"GET", join.(at)}]
  defp routes("create", join, _at), do: [{"POST", join.([])}]
  defp routes("update", join, at), do: [{"PATCH", join.(at)}, {"PUT", join.(at)}]
  defp routes(_delete, join, at), do: [{"DELETE", join.(at)}]

  # Nested routes are in a scope at the member path, named and aliased by the resource; the member scope takes the
  # resource's `alias:` (`false` resets it) and its private and assigns.
  defp nested(evaluator, block, scope, resource, base, route_pairs) do
    %{singleton: singleton, param: param, name: name, pairs: pairs} = resource
    member = if singleton, do: [], else: [":#{name}_#{param}"]

    alias_names =
      case Syntax.keyword_value(pairs, "alias") do
        nil -> scope.alias
        value -> nested_alias(scope.alias, value)
      end

    inner = %{
      scope
      | path: scope.path ++ base ++ member,
        as: scope.as ++ [text(pairs, "as") || name],
        alias: alias_names,
        options:
          scope.options ++
            Enum.map(route_pairs, fn {key, value} -> "#{key}: #{Expr.compact(value)}" end)
    }

    {evaluator, _inner} = Evaluator.body(evaluator, block.body, inner)
    evaluator
  end

  defp nested_alias(aliases, value) do
    case {Expr.bool(value), Expr.alias_name(value)} do
      {false, _} -> []
      {_, nil} -> aliases
      {_, alias_name} -> aliases ++ [alias_name]
    end
  end
end
