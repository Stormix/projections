defmodule Projections.Stage do
  @moduledoc """
  A named step of a `Projections.Pipeline`: a function from the pipeline's context to the context
  the next stage gets. Stages are named `owner/step` (`acme/read`), so a team composes its own
  beside a built-in's by name.
  """

  @enforce_keys [:name, :run]
  defstruct [:name, :run]

  @type t(context) :: %__MODULE__{name: String.t(), run: (context -> context)}
  @type t :: t(term())

  @doc """
  A stage's name, to give a library's stages as functions: `key` under `namespace`, so
  `name("prisma", "tables")` is `"prisma/tables"`. Names are public API, and the namespace keeps two
  extractors' stages apart when a pipeline composes both. Raises `ArgumentError` on a namespace or
  key that isn't lowercase words joined by hyphens.
  """
  @spec name(String.t(), String.t()) :: String.t()
  def name(namespace, key) do
    unless Projections.Namespace.name?(namespace),
      do: raise(ArgumentError, "Invalid stage namespace #{Projections.Words.quoted(namespace)}")

    unless Projections.Namespace.name?(key),
      do: raise(ArgumentError, "Invalid stage name #{Projections.Words.quoted(key)}")

    "#{namespace}/#{key}"
  end

  @doc "The stage `name`, which runs `run` on the context and gives the next stage what it returns."
  @spec new(String.t(), (context -> context)) :: t(context) when context: var
  def new(name, run) when is_binary(name) and name != "" and is_function(run, 1),
    do: %__MODULE__{name: name, run: run}

  def new(name, run) do
    raise ArgumentError,
          "A stage needs a name, a nonempty string, and a function of one context, not #{inspect(name)} and #{inspect(run)}"
  end
end

defmodule Projections.Pipeline do
  @moduledoc """
  Named stages run in order over a context of the library's own type, each taking the context the
  one before it returned:

      pipeline =
        Projections.Pipeline.new([
          Projections.Stage.new("acme/read", &read/1),
          Projections.Stage.new("acme/draw", &draw/1)
        ])

      pipeline
      |> Projections.Pipeline.insert_after("acme/read", [Projections.Stage.new("team/filter", &filter/1)])
      |> Projections.Pipeline.run(context)

  A team extends a pipeline by name: `insert_before/3`, `insert_after/3`, `replace/3` and `without/2` each
  return a new pipeline. One that names a stage the pipeline doesn't have, or would leave it two
  stages with one name, raises `ArgumentError` before any stage runs. A stage that fails raises
  `Projections.StageFailedError`, which names it.
  """

  alias Projections.{Stage, StageFailedError, Words}

  defstruct stages: []

  @type t(context) :: %__MODULE__{stages: [Stage.t(context)]}
  @type t :: t(term())

  @doc "A pipeline of `stages`, in order; raises `ArgumentError` when two have one name."
  @spec new([Stage.t(context)]) :: t(context) when context: var
  def new(stages) when is_list(stages) do
    names = Enum.map(stages, fn %Stage{name: name} -> name end)

    case names -- Enum.uniq(names) do
      [] ->
        %__MODULE__{stages: stages}

      [twice | _] ->
        raise ArgumentError,
              Words.say(:stage_duplicate, name: twice, stages: Enum.join(names, ", "))
    end
  end

  @doc "The stages' names, in order."
  @spec names(t()) :: [String.t()]
  def names(%__MODULE__{stages: stages}), do: Enum.map(stages, & &1.name)

  @doc "The pipeline with `stages` before the stage `name`."
  @spec insert_before(t(context), String.t(), [Stage.t(context)]) :: t(context) when context: var
  def insert_before(pipeline, name, stages),
    do: insert(pipeline, index(pipeline, name, "before"), stages)

  @doc "The pipeline with `stages` after the stage `name`."
  @spec insert_after(t(context), String.t(), [Stage.t(context)]) :: t(context) when context: var
  def insert_after(pipeline, name, stages),
    do: insert(pipeline, index(pipeline, name, "after") + 1, stages)

  @doc "The pipeline with `stage` in place of the stage `name`."
  @spec replace(t(context), String.t(), Stage.t(context)) :: t(context) when context: var
  def replace(%__MODULE__{stages: stages} = pipeline, name, %Stage{} = stage),
    do: new(List.replace_at(stages, index(pipeline, name, "in place of"), stage))

  @doc "The pipeline without the stage `name`."
  @spec without(t(context), String.t()) :: t(context) when context: var
  def without(%__MODULE__{stages: stages} = pipeline, name),
    do: new(List.delete_at(stages, index(pipeline, name, "without")))

  @doc """
  Runs each stage in order on `context`, each given what the one before it returned; returns what
  the last returns. A stage that raises, throws or exits raises `Projections.StageFailedError`
  naming it, its `cause` what it raised (or `{kind, value}` for a value it threw or an exit).
  """
  @spec run(t(context), context) :: context when context: var
  def run(%__MODULE__{stages: stages}, context) do
    Enum.reduce(stages, context, fn %Stage{name: name, run: run}, context ->
      try do
        run.(context)
      rescue
        error -> reraise StageFailedError, [stage: name, cause: error], __STACKTRACE__
      catch
        kind, value when kind in [:throw, :exit] ->
          reraise StageFailedError, [stage: name, cause: {kind, value}], __STACKTRACE__
      end
    end)
  end

  defp insert(%__MODULE__{stages: stages}, at, added) do
    Enum.each(added, fn %Stage{} -> :ok end)
    {before, after_it} = Enum.split(stages, at)
    new(before ++ added ++ after_it)
  end

  defp index(%__MODULE__{} = pipeline, name, place) do
    Enum.find_index(pipeline.stages, &(&1.name == name)) ||
      raise ArgumentError,
            Words.say(:stage_missing,
              place: place,
              name: name,
              stages: Enum.join(names(pipeline), ", ")
            )
  end
end
