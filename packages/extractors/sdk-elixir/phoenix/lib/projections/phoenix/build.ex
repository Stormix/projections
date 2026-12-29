defmodule Projections.Phoenix.Build do
  @moduledoc """
  The `api/v0` entities of a router (`entities/2`): one per route, forward, pipeline, live session
  and unresolved declaration. A pipeline's plugs and a live session's options are recorded once, on
  it; each route names the pipelines and live session it goes through, in its `signature/1`.
  """

  alias Projections.Phoenix.{Route, Router, Syntax}

  # The longest label an unresolved declaration's first line keeps, in characters, before it is cut with an ellipsis.
  @label_limit 80

  @doc """
  What a route reaches and what it goes through, as one line:
  `ShopWeb.PageController :home pipe_through [:browser]`,
  `live ShopWeb.UserLive.Index :index live_session :default`,
  `forward Plug.Swoosh.MailboxPreview`.
  """
  @spec signature(Route.t()) :: String.t()
  def signature(%Route{} = route) do
    module = route.module || ""

    reaches =
      case {route.target, route.action} do
        {:controller, action} when action != nil -> "#{module} #{action}"
        {:live, action} when action != nil -> "live #{module} #{action}"
        {:live, nil} -> "live #{module}"
        {:forward, options} when options != nil -> "forward #{module}, #{options}"
        {_, nil} -> "forward #{module}"
      end

    [
      reaches,
      route.name && " as #{route.name}",
      route.pipelines != [] && " pipe_through [#{pipe_list(route.pipelines)}]",
      route.live_session && " live_session :#{route.live_session}",
      route.hosts != [] && " host " <> Enum.map_join(route.hosts, ", ", &Syntax.quoted/1),
      Enum.map(route.options, &" #{&1}"),
      Enum.map(route.conditions, &" #{&1}")
    ]
    |> Enum.reject(&(&1 in [nil, false]))
    |> IO.iodata_to_binary()
  end

  @doc "The entities of `router`, in the application at `app` (its directory, `\"\"` at the repository root)."
  @spec entities(String.t(), Router.t()) :: [map()]
  def entities(app, %Router{} = router) do
    items =
      Enum.map(router.pipelines, &pipeline(app, router, &1)) ++
        Enum.map(router.live_sessions, &live_session(app, router, &1)) ++
        Enum.map(router.routes, &route(app, router, &1)) ++
        Enum.map(router.unresolved, &unresolved(app, router, &1))

    {entities, _seen} =
      Enum.map_reduce(items, %{}, fn entity, seen ->
        count = Map.get(seen, entity["id"], 0) + 1
        id = if count == 1, do: entity["id"], else: "#{entity["id"]} ##{count}"
        {Map.put(entity, "id", id), Map.put(seen, entity["id"], count)}
      end)

    entities
  end

  defp pipeline(app, router, pipeline) do
    plugs = if pipeline.plugs == [], do: "no plugs", else: Enum.join(pipeline.plugs, " → ")

    %{
      "id" => id("pipeline", app, pipeline.name),
      "kind" => "pipeline",
      "label" => pipeline.name,
      "confidence" => "authoritative",
      "data" => %{
        "signature" => with_conditions(plugs, pipeline.conditions),
        "plugs" => pipeline.plugs,
        "conditions" => pipeline.conditions,
        "router" => router.module
      },
      "evidence" => evidence(pipeline.source, pipeline.line)
    }
  end

  defp live_session(app, router, session) do
    options = if session.options == [], do: "no options", else: Enum.join(session.options, ", ")

    %{
      "id" => id("live_session", app, session.name),
      "kind" => "live_session",
      "label" => session.name,
      "confidence" => "authoritative",
      "data" => %{
        "signature" => with_conditions(options, session.conditions),
        "options" => session.options,
        "conditions" => session.conditions,
        "router" => router.module
      },
      "evidence" => evidence(session.source, session.line)
    }
  end

  defp route(app, router, %Route{target: target} = route) do
    {kind, identity, label} =
      case target do
        :forward ->
          {"forward", id("forward", app, route.path), route.path}

        _ ->
          {"route", id("route", app, "#{route.path} #{route.verb}"),
           "#{route.verb} #{route.path}"}
      end

    entity = %{
      "id" => identity,
      "kind" => kind,
      "label" => label,
      "confidence" => "authoritative",
      "data" => %{
        "signature" => signature(route),
        "verbs" => [route.verb],
        "path" => route.path,
        "target" => Atom.to_string(target),
        "module" => route.module,
        "action" => route.action,
        "name" => route.name,
        "pipelines" => route.pipelines,
        "liveSession" => route.live_session,
        "hosts" => route.hosts,
        "options" => route.options,
        "conditions" => route.conditions,
        "router" => router.module
      },
      "evidence" => evidence(route.source, route.line)
    }

    # A route's label is its verb in words, then its path in code; a forward's is its path, code as undeclared.
    case target do
      :forward -> entity
      _ -> label_parts(entity, [{"text", "#{route.verb} "}, {"code", route.path}])
    end
  end

  defp unresolved(app, router, item) do
    first = Syntax.first_line(item.text)
    characters = String.codepoints(first)

    label =
      if length(characters) > @label_limit,
        do: Enum.join(Enum.take(characters, @label_limit - 1)) <> "…",
        else: first

    %{
      "id" => id("unresolved", app, "#{item.source}:#{first}"),
      "kind" => "unresolved",
      "label" => label,
      "confidence" => "authoritative",
      "data" => %{
        "signature" => with_conditions(item.reason, item.conditions),
        "text" => item.text,
        "reason" => item.reason,
        "conditions" => item.conditions,
        "router" => router.module
      },
      "evidence" => evidence(item.source, item.line)
    }
  end

  # An item's ID: its kind, its application's directory, then its key. A route's key is its path, then its verb after a
  # space, which sorts before any path character, so IDs order routes by path.
  defp id(kind, "", key), do: "#{kind}:#{key}"
  defp id(kind, app, key), do: "#{kind}:#{app}:#{key}"

  # Pipelines as `pipe_through` names them: `:browser` for a pipeline, a plug module as it is.
  defp pipe_list(names) do
    Enum.map_join(names, ", ", fn name ->
      if uppercase_first?(name), do: name, else: ":" <> name
    end)
  end

  defp uppercase_first?(<<c::utf8, _::binary>>), do: Projections.Elixir.Characters.uppercase?(c)
  defp uppercase_first?(_name), do: false

  defp with_conditions(signature, conditions), do: Enum.join([signature | conditions], " ")

  defp evidence(source, line),
    do: [%{"kind" => "phoenix-routes", "source" => source, "location" => %{"line" => line}}]

  # An item's label from runs of code and text: the label is the runs joined. Empty runs are dropped and neighbors in
  # one format joined; a label of one format is declared whole (`labelFormat`) instead, and an empty one not at all.
  defp label_parts(item, parts) do
    runs =
      parts
      |> Enum.reject(fn {_format, text} -> text == "" end)
      |> Enum.chunk_by(fn {format, _text} -> format end)
      |> Enum.map(fn [{format, _} | _] = run ->
        {format, Enum.map_join(run, fn {_, text} -> text end)}
      end)

    item =
      item
      |> Map.put("label", Enum.map_join(runs, fn {_, text} -> text end))
      |> Map.drop(["labelFormat", "labelParts"])

    case runs do
      [] ->
        item

      [{format, _}] ->
        Map.put(item, "labelFormat", format)

      runs ->
        Map.put(
          item,
          "labelParts",
          Enum.map(runs, fn {format, text} -> %{"text" => text, "format" => format} end)
        )
    end
  end
end
