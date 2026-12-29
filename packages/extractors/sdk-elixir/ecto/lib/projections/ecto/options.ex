defmodule Projections.Ecto.Options do
  @moduledoc """
  The built-in's inputs, read once from the definition (`read/1`) into the typed options a
  composition is built from: the only module that reads `inputs`, so each stage gets its part when
  it's created, never while it runs.

    * `paths`: `inputs.paths`, the directories and files whose schemas are read, at least one, the
      part `Projections.Ecto.files/1` takes; `nil` reads every `lib` directory's.
    * `migrations`: `inputs.migrations`, the migration directories to apply, the part
      `Projections.Ecto.migrations/1` takes; `nil` finds every `priv/<repo>/migrations`, and an
      empty list (`false`, or `[]`) applies none.

  Each path is normalized (`Projections.Elixir.Paths.normalize/1`: `./lib/` is `lib`, and
  `web/../lib` is `lib`), and one that leaves the project is an invalid input.
  """

  alias Projections.Elixir.Paths
  alias Projections.Extractor

  defstruct paths: nil, migrations: nil

  @type t :: %__MODULE__{paths: [String.t()] | nil, migrations: [String.t()] | nil}

  @doc """
  The built-in's inputs, read from the definition `request` names, or from `inputs` (a map),
  failing as the built-in does on an invalid one (`Projections.Extractor.fail/2`).
  """
  @spec read(Projections.Request.t() | map()) :: t()
  def read(%Projections.Request{} = request),
    do: request |> Projections.Request.inputs() |> read()

  def read(inputs) when is_map(inputs) do
    paths =
      case Map.fetch(inputs, "paths") do
        :error -> nil
        {:ok, path} when is_binary(path) -> [path]
        {:ok, value} -> strings(value, "inputs.paths", &invalid_paths/1)
      end

    paths = if paths, do: checked_paths!(paths)

    migrations =
      case Map.fetch(inputs, "migrations") do
        :error -> nil
        {:ok, true} -> nil
        {:ok, false} -> []
        {:ok, directory} when is_binary(directory) -> [directory]
        {:ok, value} -> strings(value, "inputs.migrations", &invalid_migrations/1)
      end

    migrations = if migrations, do: checked_migrations!(migrations)
    %__MODULE__{paths: paths, migrations: migrations}
  end

  @doc false
  # `paths` normalized (`Projections.Elixir.Paths.normalize/1`), once it names at least one directory or file, each a
  # nonempty string inside the project, as `inputs.paths` must (a single path as a list of one); the files stage checks
  # it too.
  @spec checked_paths!([String.t()]) :: [String.t()]
  def checked_paths!(paths) do
    if paths == [], do: invalid_paths("inputs.paths must name at least one directory or file")
    entries(paths, "inputs.paths", &invalid_paths/1)
    normalized(paths, "inputs.paths", &invalid_paths/1)
  end

  @doc false
  # `directories` normalized, once each is a nonempty string inside the project, as `inputs.migrations`' must be (a
  # single directory as a list of one); none applies no migrations. The migrations stage checks it too.
  @spec checked_migrations!([String.t()]) :: [String.t()]
  def checked_migrations!(directories) do
    entries(directories, "inputs.migrations", &invalid_migrations/1)
    normalized(directories, "inputs.migrations", &invalid_migrations/1)
  end

  # Each of `paths` normalized, failing with `invalid` on one that leaves the project.
  defp normalized(paths, label, invalid) do
    Enum.map(paths, fn path ->
      case Paths.normalize(path) do
        {:ok, normalized} ->
          normalized

        {:error, :outside_project} ->
          invalid.("#{label} must stay inside the project, and `#{path}` leaves it")
      end
    end)
  end

  defp invalid_paths(why) do
    Extractor.fail(
      "inputs.paths doesn't name directories or files: name those to read schemas from, or leave it out to read every lib directory",
      why
    )
  end

  defp invalid_migrations(why) do
    Extractor.fail(
      "inputs.migrations doesn't name directories: name the migration directories to apply, or set it to false to apply none",
      why
    )
  end

  # `value` as a list of nonempty strings, failing with `invalid` on why it isn't one.
  defp strings(value, label, invalid) when is_list(value) do
    entries(value, label, invalid)
    value
  end

  defp strings(_value, label, invalid), do: invalid.("#{label} must be an array")

  # That each of `values` is a nonempty string without NULs, as an entry of the input `label` must be.
  defp entries(values, label, invalid) do
    Enum.each(values, fn
      value when is_binary(value) ->
        if String.trim(value) == "" or String.contains?(value, <<0>>),
          do: invalid.("#{label} must be a nonempty string without NULs")

      _ ->
        invalid.("#{label} must be a nonempty string")
    end)
  end
end
