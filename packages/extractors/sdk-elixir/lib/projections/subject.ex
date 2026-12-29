defmodule Projections.Subject do
  @moduledoc false
  # The extractor's subject: the anchors it checks (Projections.Request.subject_exists?/2, subject_matches?/2) and what
  # an extraction reports of them, `presence` and `missingInputs`, as every SDK reports them.

  alias Projections.{Request, ScopeGlob, Words}

  @doc false
  # Projections.Request.subject_exists?/2.
  @spec exists?(Request.t(), String.t()) :: boolean()
  def exists?(request, path) do
    name = anchor_name(path, false)
    require_in_scope!(name, Request.project(request), Request.repository(request), false)

    exists =
      name == "" or
        Enum.any?(Request.files(request), &(&1 == name or String.starts_with?(&1, name <> "/")))

    anchor(request, name, exists)
  end

  @doc false
  # Projections.Request.subject_matches?/2 and /3.
  @spec matches?(Request.t(), String.t(), [String.t()] | nil) :: boolean()
  def matches?(request, pattern, files \\ nil) do
    name = anchor_name(pattern, true)
    require_in_scope!(name, Request.project(request), Request.repository(request), true)
    expression = glob(name)

    anchor(
      request,
      name,
      Enum.any?(files || Request.files(request), &Regex.match?(expression, &1))
    )
  end

  @doc false
  # Projections.Request.subject_matches_any?/2: the alternatives normalized as matches?/2 normalizes them, those outside
  # the scope left out unless every one is (one that isn't a valid anchor is still an error), and those that match,
  # else every one, checked as anchors.
  @spec matches_any?(Request.t(), [String.t()]) :: boolean()
  def matches_any?(request, patterns) do
    alternatives =
      Enum.map(patterns, fn
        pattern when is_binary(pattern) ->
          pattern |> strip_dot_slashes() |> String.trim_trailing("/")

        pattern ->
          pattern
      end)

    reachable =
      Enum.filter(alternatives, fn pattern ->
        outside_scope(
          anchor_name(pattern, true),
          Request.project(request),
          Request.repository(request),
          true
        ) == nil
      end)

    alternatives = if reachable == [], do: alternatives, else: reachable
    files = Request.files(request)

    matching =
      Enum.filter(alternatives, fn pattern ->
        Enum.any?(files, &Regex.match?(glob(pattern), &1))
      end)

    Enum.each(if(matching == [], do: alternatives, else: matching), &matches?(request, &1))
    matching != []
  end

  # Records that the anchor `name` was checked, and whether it exists, in the request's state.
  defp anchor(%Request{state: state}, name, exists) do
    :ets.insert(state, {:subject_checked, true})

    if exists,
      do: :ets.insert(state, {:subject_found, true}),
      else: :ets.insert(state, {{:missing, name}, true})

    exists
  end

  @doc false
  # What the request's subject checks found: whether any was made, whether any anchor exists, and those that don't.
  @spec found(Request.t()) :: %{checked: boolean(), found: boolean(), missing: [String.t()]}
  def found(%Request{state: state}) do
    %{
      checked: :ets.member(state, :subject_checked),
      found: :ets.member(state, :subject_found),
      missing: state |> :ets.match({{:missing, :"$1"}, :_}) |> List.flatten() |> Enum.sort()
    }
  end

  @doc false
  # The anchor `anchor` names, without a leading `./` or a trailing `/`; "" for the project itself, which only a path
  # anchor may name.
  @spec anchor_name(term(), boolean()) :: String.t()
  def anchor_name(anchor, glob?) do
    invalid = fn ->
      raise ArgumentError, Words.say(:anchor_invalid, anchor: Words.quoted(anchor))
    end

    unless is_binary(anchor) and String.trim(anchor) != "", do: invalid.()

    if String.starts_with?(anchor, "/") or ".." in String.split(anchor, "/") do
      raise ArgumentError, Words.say(:anchor_outside_project, anchor: Words.quoted(anchor))
    end

    name = anchor |> strip_dot_slashes() |> String.trim_trailing("/")

    cond do
      name not in ["", "."] -> name
      glob? -> invalid.()
      true -> ""
    end
  end

  defp strip_dot_slashes("./" <> rest), do: strip_dot_slashes(rest)
  defp strip_dot_slashes(name), do: name

  @doc false
  # Why the anchor `name` is outside a declared scope, or nil when it isn't. It is in the scope when `scope` or
  # `declaredScope` holds it, the latter matched as the runner matches its globs, so an anchor a glob declares is absent
  # at a revision that lacks it. A pattern with a wildcard is matched within the listed scope instead: the scope can't
  # tell a pattern whose files the revision lacks from one outside it.
  @spec outside_scope(String.t(), String.t(), map(), boolean()) :: String.t() | nil
  def outside_scope(name, project, repository, glob?) do
    scope = repository["scope"]

    cond do
      name == "" or not is_list(scope) or (glob? and String.contains?(name, ["*", "?"])) ->
        nil

      true ->
        path = if project == "", do: name, else: "#{project}/#{name}"
        declared = repository["declaredScope"]

        cond do
          Enum.any?(scope, &(path == &1 or String.starts_with?(path, &1 <> "/"))) ->
            nil

          is_list(declared) and ScopeGlob.within_declared?(declared, path) ->
            nil

          true ->
            Words.say(:anchor_outside_scope,
              anchor: Words.quoted(path),
              scope: Enum.join(declared || scope, ", ")
            )
        end
    end
  end

  @doc false
  # An anchor outside a declared scope is an error, not absence: the revision's files there aren't listed.
  @spec require_in_scope!(String.t(), String.t(), map(), boolean()) :: :ok
  def require_in_scope!(name, project, repository, glob?) do
    case outside_scope(name, project, repository, glob?) do
      nil -> :ok
      outside -> raise ArgumentError, outside
    end
  end

  @doc false
  # The Rust SDK's glob grammar for a subject anchor: `*` within a folder, `**` across folders, `**/` any folders, `?`
  # one character.
  @spec glob(String.t()) :: Regex.t()
  def glob(pattern), do: Regex.compile!("^" <> glob_source(pattern, []) <> "\\z", "u")

  defp glob_source("**/" <> rest, source), do: glob_source(rest, ["(?:.*/)?" | source])
  defp glob_source("**" <> rest, source), do: glob_source(rest, [".*" | source])
  defp glob_source("*" <> rest, source), do: glob_source(rest, ["[^/]*" | source])
  defp glob_source("?" <> rest, source), do: glob_source(rest, ["[^/]" | source])
  defp glob_source("", source), do: source |> Enum.reverse() |> IO.iodata_to_binary()

  defp glob_source(<<character::utf8, rest::binary>>, source),
    do: glob_source(rest, [Regex.escape(<<character::utf8>>) | source])

  @doc false
  # `document` (an extraction's JSON object) with what its subject checks found: the anchors it lacks are missing inputs
  # when the subject is absent (once one exists, those checked beside it aren't, unless the extractor reports it absent
  # itself), and its presence, unless given.
  @spec with_subject(map(), %{checked: boolean(), found: boolean(), missing: [String.t()]}) ::
          map()
  def with_subject(document, %{checked: checked, found: found, missing: missing}) do
    document =
      if missing != [] and (not found or document["presence"] == "absent") do
        given = document["missingInputs"]

        # A missingInputs that isn't a list of strings is left as given, for Projections to report.
        if given == nil or (is_list(given) and Enum.all?(given, &is_binary/1)) do
          Map.put(document, "missingInputs", Enum.sort(Enum.uniq((given || []) ++ missing)))
        else
          document
        end
      else
        document
      end

    if checked and not Map.has_key?(document, "presence") do
      if not found and (document["entities"] != [] or document["relationships"] != []) do
        raise ArgumentError,
              Words.say(:subject_absent_with_items,
                missing: missing |> Enum.sort() |> Enum.join(", ")
              )
      end

      Map.put(document, "presence", if(found, do: "present", else: "absent"))
    else
      document
    end
  end
end
