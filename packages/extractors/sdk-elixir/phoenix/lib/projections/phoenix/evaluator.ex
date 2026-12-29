defmodule Projections.Phoenix.Evaluator do
  @moduledoc """
  Evaluates a router module's body with a router DSL (`Projections.Phoenix.Dsl`), as
  `Phoenix.Router` builds its routes: scopes join their paths, aliases, helper prefixes and hosts,
  `pipe_through` appends to the scope's pipelines, `resources` expands to its actions in Phoenix's
  order, and `live` and `forward` route to their modules. Anything that needs the compiled
  application is listed as unresolved, never guessed.

  It is what a macro works with: each function takes the evaluator and returns it with what it
  evaluated added, which `router/1` gives as a `Projections.Phoenix.Router`. `expand/4` evaluates router DSL
  a macro stands for; `scope/5`, `live_session/5`, `resources/5`, `route/5`, `live/4` and `forward/4`
  are Phoenix's macros of those names, given their arguments; `body/3` and `statement/3` evaluate
  statements as the DSL does; `unknown/3` evaluates a macro as another library's; and
  `unresolved/4` lists a declaration whose routes aren't expanded.
  """

  alias Projections.Elixir.{Block, Expr}
  alias Projections.Phoenix.{Dsl, Invocation, Pipeline, Router, Scope, Syntax, Unresolved}

  @enforce_keys [:path, :module, :dsl]
  defstruct [:path, :module, :dsl, routes: [], pipelines: [], live_sessions: [], unresolved: []]

  @typedoc """
  The evaluator of one router module: the file it is in, the module, its DSL, and what it has
  evaluated so far, each kind latest first (`router/1` gives them in the router's order).
  """
  @type t :: %__MODULE__{
          path: String.t(),
          module: String.t(),
          dsl: Dsl.t(),
          routes: [Projections.Phoenix.Route.t()],
          pipelines: [Pipeline.t()],
          live_sessions: [Projections.Phoenix.LiveSession.t()],
          unresolved: [Unresolved.t()]
        }

  @doc "What the evaluator has evaluated so far, as its router module's `Projections.Phoenix.Router`."
  @spec router(t()) :: Router.t()
  def router(%__MODULE__{} = evaluator) do
    %Router{
      module: evaluator.module,
      routes: Enum.reverse(evaluator.routes),
      pipelines: Enum.reverse(evaluator.pipelines),
      live_sessions: Enum.reverse(evaluator.live_sessions),
      unresolved: Enum.reverse(evaluator.unresolved)
    }
  end

  @doc false
  # The evaluator with `item` added to what it has evaluated of `kind` (`:routes`, `:pipelines`, `:live_sessions` or
  # `:unresolved`), each kept latest first so adding one doesn't copy the others.
  @spec add(t(), atom(), struct()) :: t()
  def add(%__MODULE__{} = evaluator, kind, item), do: Map.update!(evaluator, kind, &[item | &1])

  @doc "Lists `expr` as a declaration whose routes aren't expanded, for `reason`, under `scope`'s conditions."
  @spec unresolved(t(), Expr.t(), String.t(), Scope.t()) :: t()
  def unresolved(
        %__MODULE__{} = evaluator,
        %Expr{} = expr,
        reason,
        %Scope{} = scope
      ) do
    item = %Unresolved{
      text: expr.text,
      reason: reason,
      conditions: scope.conditions,
      source: evaluator.path,
      line: expr.line
    }

    add(evaluator, :unresolved, item)
  end

  @doc "Evaluates the statements `body` in `scope`, which a `pipe_through` among them adds to."
  @spec body(t(), [Expr.t()], Scope.t()) :: {t(), Scope.t()}
  def body(evaluator, body, scope) do
    Enum.reduce(body, {evaluator, scope}, fn statement, {evaluator, scope} ->
      statement(evaluator, statement, scope)
    end)
  end

  @doc """
  Evaluates one statement as the DSL's macro of its name does: one the DSL lacks is evaluated as
  another library's macro (`unknown/3`).
  """
  @spec statement(t(), Expr.t(), Scope.t()) :: {t(), Scope.t()}
  def statement(evaluator, %Expr{kind: {:attribute, _, _}}, scope), do: {evaluator, scope}

  def statement(evaluator, statement, scope) do
    case Expr.local_call(statement) do
      nil ->
        {unresolved(evaluator, statement, "Elixir the routes reader doesn't evaluate", scope),
         scope}

      {name, args, block} ->
        invocation = %Invocation{statement: statement, name: name, args: args, block: block}

        case Dsl.get(evaluator.dsl, name) do
          nil -> unknown(evaluator, invocation, scope)
          evaluate -> evaluate.(evaluator, invocation, scope)
        end
    end
  end

  @doc """
  Another library's macro, which the router DSL doesn't know: with a block (such as a feature
  flag's), its routes are listed with the macro as their condition, since whether and how it
  includes them depends on the macro; without one, it is listed as unresolved.
  """
  @spec unknown(t(), Invocation.t(), Scope.t()) :: {t(), Scope.t()}
  def unknown(evaluator, %Invocation{block: nil} = invocation, scope) do
    reason = "`#{invocation.name}` isn't part of Phoenix's router"
    {unresolved(evaluator, invocation.statement, reason, scope), scope}
  end

  def unknown(evaluator, %Invocation{statement: statement, block: block}, scope) do
    head = statement.text |> Syntax.first_line() |> Syntax.strip_suffix(" do")
    within = fn condition -> %{scope | conditions: scope.conditions ++ [condition]} end
    {evaluator, _inner} = body(evaluator, block.body, within.("within #{head}"))

    evaluator =
      Enum.reduce(block.sections, evaluator, fn {section, statements}, evaluator ->
        {evaluator, _inner} = body(evaluator, statements, within.("within #{head} #{section}"))
        evaluator
      end)

    {evaluator, scope}
  end

  @doc """
  Evaluates `elixir`, router DSL that `statement` stands for, in `scope`, as if it were written at
  `statement`'s line: every expression it holds, however many lines it spans, gives that line as its
  evidence. How a house macro says which Phoenix routes it draws. The evaluator and the scope after
  it, or the `Projections.Elixir.SyntaxError` of `elixir` that isn't valid.
  """
  @spec expand(t(), Expr.t(), String.t(), Scope.t()) ::
          {:ok, {t(), Scope.t()}} | {:error, Projections.Elixir.SyntaxError.t()}
  def expand(evaluator, %Expr{} = statement, elixir, scope) do
    with {:ok, statements} <- Projections.Elixir.parse(elixir, evaluator.path) do
      {:ok, body(evaluator, Enum.map(statements, &at_line(&1, statement.line)), scope)}
    end
  end

  @doc "`if test do … else … end` and `unless`: each branch's routes, with the condition it is under."
  @spec condition(
          t(),
          Expr.t(),
          String.t(),
          [Projections.Elixir.arg()],
          Block.t() | nil,
          Scope.t()
        ) :: t()
  def condition(evaluator, statement, name, args, block, scope) do
    case {args, block} do
      {[{:positional, test} | _], %Block{} = block} ->
        negated = if name == "if", do: "unless", else: "if"
        then = %{scope | conditions: scope.conditions ++ ["#{name} #{Expr.compact(test)}"]}
        {evaluator, _then} = body(evaluator, block.body, then)

        case Block.section(block, "else") do
          nil ->
            evaluator

          otherwise ->
            inner = %{
              scope
              | conditions: scope.conditions ++ ["#{negated} #{Expr.compact(test)}"]
            }

            {evaluator, _inner} = body(evaluator, otherwise, inner)
            evaluator
        end

      _ ->
        unresolved(evaluator, statement, "`#{name}` without a block", scope)
    end
  end

  @doc "`pipeline :name do … end`: the pipeline and its plugs, in order."
  @spec pipeline(t(), Expr.t(), [Projections.Elixir.arg()], Block.t() | nil, Scope.t()) :: t()
  def pipeline(%__MODULE__{} = evaluator, statement, args, block, scope) do
    case {Syntax.positional_atom(List.first(args)), block} do
      {name, %Block{} = block} when is_binary(name) ->
        pipeline = %Pipeline{
          name: name,
          plugs: Projections.Phoenix.Plugs.collect(block.body, []),
          conditions: scope.conditions,
          source: evaluator.path,
          line: statement.line
        }

        add(evaluator, :pipelines, pipeline)

      _ ->
        unresolved(evaluator, statement, "a pipeline is a name and a block of plugs", scope)
    end
  end

  @doc "`scope \"/path\", Alias, options do … end`: its block, evaluated in the scope it opens."
  @spec scope(t(), Expr.t(), [Projections.Elixir.arg()], Block.t() | nil, Scope.t()) :: t()
  defdelegate scope(evaluator, statement, args, block, outer), to: Projections.Phoenix.Scopes

  @doc "`live_session :name, options do … end`: its block's LiveView routes, in the session."
  @spec live_session(t(), Expr.t(), [Projections.Elixir.arg()], Block.t() | nil, Scope.t()) :: t()
  defdelegate live_session(evaluator, statement, args, block, outer),
    to: Projections.Phoenix.Scopes

  @doc "`get path, Controller, :action, options` and the other verbs, as `verb`."
  @spec route(t(), Expr.t(), String.t(), [Projections.Elixir.arg()], Scope.t()) :: t()
  defdelegate route(evaluator, statement, verb, args, scope), to: Projections.Phoenix.Routes

  @doc "`live path, LiveView, :action, options`."
  @spec live(t(), Expr.t(), [Projections.Elixir.arg()], Scope.t()) :: t()
  defdelegate live(evaluator, statement, args, scope), to: Projections.Phoenix.Routes

  @doc "`forward path, Plug, plug_options, router_options`."
  @spec forward(t(), Expr.t(), [Projections.Elixir.arg()], Scope.t()) :: t()
  defdelegate forward(evaluator, statement, args, scope), to: Projections.Phoenix.Routes

  @doc "`resources path, Controller, options`: each action's routes in Phoenix's order, and its nested routes."
  @spec resources(t(), Expr.t(), [Projections.Elixir.arg()], Block.t() | nil, Scope.t()) :: t()
  defdelegate resources(evaluator, statement, args, block, scope),
    to: Projections.Phoenix.Resources

  @doc "The routers `statements` (a file's, at `path`) define, evaluated with `dsl`: each module that uses `Phoenix.Router`, at any depth."
  @spec routers([Expr.t()], String.t(), Dsl.t()) :: [Router.t()]
  def routers(statements, path, %Dsl{} = dsl \\ Dsl.phoenix()) do
    Enum.flat_map(statements, fn statement ->
      case Expr.local_call(statement) do
        {"defmodule", [{:positional, name} | _], %Block{body: inside}} ->
          if router?(inside) do
            module = Expr.alias_name(name) || Expr.compact(name)
            evaluator = %__MODULE__{path: path, module: module, dsl: dsl}
            {evaluator, _scope} = body(evaluator, inside, %Scope{})
            [router(evaluator)]
          else
            routers(inside, path, dsl)
          end

        _ ->
          []
      end
    end)
  end

  # Whether a module's body makes it a Phoenix router: `use Phoenix.Router` or `use MyAppWeb, :router`.
  defp router?(statements) do
    Enum.any?(statements, fn statement ->
      case Expr.local_call(statement) do
        {"use", args, _block} -> uses_router?(args)
        _ -> false
      end
    end)
  end

  defp uses_router?([{:positional, module} | rest]) do
    case {Expr.alias_name(module), rest} do
      {"Phoenix.Router", _} -> true
      {_, [{:positional, kind} | _]} -> Expr.atom(kind) == "router"
      _ -> false
    end
  end

  defp uses_router?(_args), do: false

  # `expr`, and everything in it, placed at `line`.
  defp at_line(%Expr{} = expr, line) do
    kind =
      case expr.kind do
        {:attribute, name, value} when value != nil -> {:attribute, name, at_line(value, line)}
        {:list, items} -> {:list, args_at(items, line)}
        {:tuple, items} -> {:tuple, args_at(items, line)}
        {:map, struct, entries} -> {:map, struct && at_line(struct, line), args_at(entries, line)}
        {:call, call} -> {:call, call_at(call, line)}
        {:binary, op, left, right} -> {:binary, op, at_line(left, line), at_line(right, line)}
        {:unary, op, operand} -> {:unary, op, at_line(operand, line)}
        {:fn, clauses} -> {:fn, Enum.map(clauses, &at_line(&1, line))}
        other -> other
      end

    %{expr | kind: kind, line: line}
  end

  defp call_at(call, line) do
    block =
      case call.block do
        nil ->
          nil

        %Block{body: body, sections: sections} ->
          %Block{
            body: Enum.map(body, &at_line(&1, line)),
            sections:
              for(
                {name, statements} <- sections,
                do: {name, Enum.map(statements, &at_line(&1, line))}
              )
          }
      end

    %{
      call
      | receiver: call.receiver && at_line(call.receiver, line),
        args: args_at(call.args, line),
        block: block
    }
  end

  defp args_at(args, line) do
    Enum.map(args, fn
      {:positional, value} -> {:positional, at_line(value, line)}
      {:pair, key, value} -> {:pair, key, at_line(value, line)}
    end)
  end
end
