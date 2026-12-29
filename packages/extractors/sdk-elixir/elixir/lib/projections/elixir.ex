defmodule Projections.Elixir do
  @moduledoc """
  Reads Elixir source (a Phoenix router, Ecto schema modules and migrations) without running Elixir
  code, Mix or the compiler: the reader the Elixir built-ins share.

  `parse/2` turns source into expressions (`Projections.Elixir.Expr`) with Elixir's operator
  precedence: calls with and without parentheses, local and remote (`Mix.env()`), with their
  positional and keyword arguments and their `do`/`end` blocks (`else`, `rescue`, `catch` and
  `after` sections included), which bind to the outermost call as in Elixir; `do:` keywords become
  one-statement blocks. Literals are read as data: atoms (quoted ones too), strings (escapes
  decoded, interpolation kept as text), heredocs, charlists, sigils (`~w(a b)a` and heredoc sigils),
  numbers, lists, keyword lists, tuples, maps and structs, aliases (`MyApp.Accounts.User`,
  `__MODULE__`) and module attributes (`@primary_key {...}`). `fn` blocks, clauses
  (`pattern -> body`), captures and the rest of Elixir's operators are read so that they don't stop
  the reader.

  It doesn't expand macros or evaluate anything, and it reads the same whichever Elixir runs it.
  Each expression keeps its line and source text, so a reader can quote what it didn't interpret
  rather than guess. Only source that isn't valid Elixir (an unterminated string or heredoc, a block
  never closed) is an error, a `Projections.Elixir.SyntaxError` naming the file and line.

      {:ok, statements} = Projections.Elixir.parse(source, "lib/shop_web/router.ex")
  """

  alias Projections.Elixir.{Compact, Expr, Parser, SyntaxError}

  @typedoc "An argument or a list, tuple or map item: positional, or a keyword pair (`only: [:index]`)."
  @type arg :: {:positional, Expr.t()} | {:pair, String.t(), Expr.t()}

  @doc """
  The top-level expressions of the Elixir source `text`, read from `path` (named in errors), or the
  `Projections.Elixir.SyntaxError` where it isn't valid Elixir, such as an unterminated string or
  an unclosed `do` block.
  """
  @spec parse(String.t(), String.t()) :: {:ok, [Expr.t()]} | {:error, SyntaxError.t()}
  def parse(text, path) when is_binary(text) and is_binary(path) do
    {:ok, Parser.parse(text, path)}
  catch
    {:syntax_error, line, message} ->
      {:error, %SyntaxError{path: path, line: line, message: message}}
  end

  @doc "`parse/2`, raising its `Projections.Elixir.SyntaxError`."
  @spec parse!(String.t(), String.t()) :: [Expr.t()]
  def parse!(text, path) do
    case parse(text, path) do
      {:ok, statements} -> statements
      {:error, error} -> raise error
    end
  end

  @doc """
  `text` on one line: runs of whitespace collapsed and comments removed outside strings, charlists
  and sigils, which are kept as written.

      iex> Projections.Elixir.compact("[\\n  :a,\\n  :b\\n]")
      "[:a, :b]"
  """
  @spec compact(String.t()) :: String.t()
  def compact(text), do: Compact.compact(text)

  @doc "A keyword list's value for `key`, from a call's arguments or a list's items."
  @spec keyword([arg()], String.t()) :: Expr.t() | nil
  def keyword(items, key) do
    Enum.find_value(items, fn
      {:pair, ^key, value} -> value
      _ -> nil
    end)
  end
end
