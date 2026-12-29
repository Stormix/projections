defmodule Projections.Phoenix.Dsl do
  @moduledoc """
  The router DSL a `Projections.Phoenix.Evaluator` evaluates a router with: each macro by its name.
  `phoenix/0` is `Phoenix.Router`'s own; a team's routing macros are macros of its own beside them.

  A macro is a function of the evaluator, the `Projections.Phoenix.Invocation` and the
  `Projections.Phoenix.Scope` it is in, returning the evaluator and the scope after it: a
  `pipe_through` adds to the scope, and every other macro of Phoenix's returns the scope it was
  given.

      # `health_check` is the team's macro for the route every service has.
      dsl =
        Projections.Phoenix.Dsl.define(Projections.Phoenix.Dsl.phoenix(), "health_check", fn evaluator, call, scope ->
          case Projections.Phoenix.Evaluator.expand(evaluator, call.statement, ~S(get "/up", HealthController, :show), scope) do
            {:ok, evaluated} -> evaluated
            {:error, error} -> {Projections.Phoenix.Evaluator.unresolved(evaluator, call.statement, Exception.message(error), scope), scope}
          end
        end)

  A macro the DSL doesn't have is another library's (`Projections.Phoenix.Evaluator.unknown/3`).
  """

  alias Projections.Elixir.Expr
  alias Projections.Phoenix.{Evaluator, Invocation, Scope}

  defstruct macros: %{}

  @typedoc "How a macro evaluates an invocation, in the scope it is in."
  @type macro :: (Evaluator.t(), Invocation.t(), Scope.t() -> {Evaluator.t(), Scope.t()})

  @type t :: %__MODULE__{macros: %{String.t() => macro()}}

  # The HTTP verb macros.
  @verbs ~w(get post put patch delete options connect trace head)

  # Module-level declarations that define no routes.
  @quiet ~w(use import alias require def defp defmacro defmacrop defdelegate defstruct defoverridable defmodule defguard defguardp)

  @doc """
  `Phoenix.Router`'s DSL, as it builds the routes: `pipeline`, `pipe_through`, `scope`,
  `live_session`, `resources`, `live`, `forward`, `match` and the verbs, with `if`, `unless`, `for`
  over literals, `plug` outside a pipeline (unresolved) and the module-level declarations that add
  no routes.
  """
  @spec phoenix() :: t()
  def phoenix do
    dsl =
      %__MODULE__{}
      |> define("pipeline", fn e, call, scope ->
        {Evaluator.pipeline(e, call.statement, call.args, call.block, scope), scope}
      end)
      |> define("pipe_through", &pipe_through/3)
      |> define("scope", fn e, call, scope ->
        {Evaluator.scope(e, call.statement, call.args, call.block, scope), scope}
      end)
      |> define("live_session", fn e, call, scope ->
        {Evaluator.live_session(e, call.statement, call.args, call.block, scope), scope}
      end)
      |> define("resources", fn e, call, scope ->
        {Evaluator.resources(e, call.statement, call.args, call.block, scope), scope}
      end)
      |> define("live", fn e, call, scope ->
        {Evaluator.live(e, call.statement, call.args, scope), scope}
      end)
      |> define("forward", fn e, call, scope ->
        {Evaluator.forward(e, call.statement, call.args, scope), scope}
      end)
      |> define("match", &match/3)
      |> define("for", &for_loop/3)
      |> define("plug", fn e, call, scope ->
        {Evaluator.unresolved(e, call.statement, "a plug outside a pipeline", scope), scope}
      end)

    dsl =
      Enum.reduce(@verbs, dsl, fn verb, dsl ->
        upper = String.upcase(verb)

        define(dsl, verb, fn e, call, scope ->
          {Evaluator.route(e, call.statement, upper, call.args, scope), scope}
        end)
      end)

    dsl =
      Enum.reduce(~w(if unless), dsl, fn name, dsl ->
        define(dsl, name, fn e, call, scope ->
          {Evaluator.condition(e, call.statement, call.name, call.args, call.block, scope), scope}
        end)
      end)

    Enum.reduce(@quiet, dsl, fn name, dsl ->
      define(dsl, name, fn e, _call, scope -> {e, scope} end)
    end)
  end

  @doc "The DSL with the macro `name`, replacing any it had."
  @spec define(t(), String.t(), macro()) :: t()
  def define(%__MODULE__{macros: macros} = dsl, name, evaluate) when is_function(evaluate, 3),
    do: %{dsl | macros: Map.put(macros, name, evaluate)}

  @doc "The DSL without the macro `name`, so its uses are another library's macro's."
  @spec remove(t(), String.t()) :: t()
  def remove(%__MODULE__{macros: macros} = dsl, name),
    do: %{dsl | macros: Map.delete(macros, name)}

  @doc "The macro `name`, if the DSL has it."
  @spec get(t(), String.t()) :: macro() | nil
  def get(%__MODULE__{macros: macros}, name), do: Map.get(macros, name)

  @doc "The names of its macros, in byte order."
  @spec names(t()) :: [String.t()]
  def names(%__MODULE__{macros: macros}), do: macros |> Map.keys() |> Enum.sort()

  # `pipe_through pipes`: the pipelines and plug modules, appended to the scope's.
  defp pipe_through(e, call, scope) do
    case call.args do
      [{:positional, pipes}] ->
        case pipelines(pipes) do
          nil ->
            {Evaluator.unresolved(e, call.statement, "the pipelines are computed", scope), scope}

          pipes ->
            {e, %{scope | pipes: scope.pipes ++ pipes}}
        end

      _ ->
        {Evaluator.unresolved(
           e,
           call.statement,
           "pipe_through takes one pipeline or a list of them",
           scope
         ), scope}
    end
  end

  # The pipelines and plug modules a `pipe_through` names: one, or a list of them.
  defp pipelines(expr) do
    one = fn expr -> Expr.atom(expr) || Expr.alias_name(expr) end

    case Expr.list(expr) do
      nil ->
        case one.(expr) do
          nil -> nil
          pipe -> [pipe]
        end

      items ->
        pipes =
          Enum.map(items, fn
            {:positional, item} -> one.(item)
            {:pair, _, _} -> nil
          end)

        if Enum.any?(pipes, &is_nil/1), do: nil, else: pipes
    end
  end

  # `match :verb, path, plug, action, options`; `:*` is every verb.
  defp match(e, call, scope) do
    case call.args do
      [{:positional, verb} | rest] ->
        case Expr.atom(verb) do
          nil -> {Evaluator.unresolved(e, call.statement, "the verb is computed", scope), scope}
          "*" -> {Evaluator.route(e, call.statement, "ANY", rest, scope), scope}
          atom -> {Evaluator.route(e, call.statement, String.upcase(atom), rest, scope), scope}
        end

      _ ->
        {Evaluator.unresolved(
           e,
           call.statement,
           "match takes a verb, a path, a plug and its options",
           scope
         ), scope}
    end
  end

  # `for variable <- [literals] do … end`, its block once per value; a loop over computed values is another macro's
  # block, as Phoenix's router doesn't know it either.
  defp for_loop(e, call, scope) do
    case {call.block, Projections.Phoenix.Loops.literal_loop(call.args)} do
      {block, {variable, values}} when block != nil ->
        e =
          Enum.reduce(values, e, fn value, e ->
            inner = %{scope | bindings: scope.bindings ++ [{variable, value}]}
            {e, _inner} = Evaluator.body(e, block.body, inner)
            e
          end)

        {e, scope}

      _ ->
        Evaluator.unknown(e, call, scope)
    end
  end
end
