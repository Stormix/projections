defmodule Projections.ElixirTest do
  use ExUnit.Case, async: true

  alias Projections.Elixir.{Block, Expr, Lexer}

  defp toks(text), do: text |> Lexer.tokens("t.ex") |> Enum.map(& &1.tok)

  test "reads keys, atoms, sigils and heredocs" do
    assert toks("get \"/\", Page, :home, as: :root # c\n") == [
             {:ident, "get"},
             {:str, "/", false},
             {:punct, ","},
             {:alias, "Page"},
             {:punct, ","},
             {:atom, "home"},
             {:punct, ","},
             {:key, "as"},
             {:atom, "root"},
             :newline,
             :eof
           ]

    assert toks("~w(a b)a") == [{:sigil, "w", "a b", "a"}, :eof]

    assert Enum.at(toks("@doc \"\"\"\n  Hello \"there\"\n  \"\"\"\nx"), 2) ==
             {:str, "Hello \"there\"", false}

    assert Enum.at(toks("a :: b"), 1) == {:op, "::"}
    assert hd(toks("x?: 1")) == {:key, "x?"}
    assert hd(toks("?a")) == {:char, "?a"}
    assert hd(toks("\"/\#{a <> \"}\"}\"")) == {:str, "/\#{a <> \"}\"}", true}
    assert hd(toks(":\"foo bar\"")) == {:atom, "foo bar"}
    assert Enum.at(toks("x not in y"), 1) == {:op, "not in"}
    assert hd(toks("~H\"\"\"\n<div>{@x}</div>\n\"\"\"")) == {:sigil, "H", "<div>{@x}</div>", ""}
    assert hd(toks("\"/\\u0061\\x62\\u{63}\\s\"")) == {:str, "/abc ", false}
    assert hd(toks("~~~x")) == {:op, "~~~"}
    assert hd(toks(":nonode@nohost")) == {:atom, "nonode@nohost"}
    assert hd(toks(":<<>>")) == {:atom, "<<>>"}
    assert hd(toks("~S(a\\)b)")) == {:sigil, "S", "a\\)b", ""}
    assert hd(toks("1_000.5e-3")) == {:number, "1000.5e-3"}
    assert Enum.at(toks("[==: 2]"), 1) == {:key, "=="}
  end

  test "reads names as Rust's char classes have them, combining marks and other letters included" do
    assert toks("field :नाम, :ⓐbc") == [
             {:ident, "field"},
             {:atom, "नाम"},
             {:punct, ","},
             {:atom, "ⓐbc"},
             :eof
           ]

    assert {:error, %{line: 1, message: "unexpected character '\\u{180e}'"}} =
             Projections.Elixir.parse(":x\u180Ey", "t.ex")
  end

  test "compacts whitespace outside strings" do
    assert Projections.Elixir.compact("[\n  :a,\n  :b\n]") == "[:a, :b]"
    assert Projections.Elixir.compact("foo(\"a  b\",\n  1)") == "foo(\"a  b\", 1)"
    assert Projections.Elixir.compact("[:a, # first\n :b, \"\#{x}\"]") == "[:a, :b, \"\#{x}\"]"
    assert Projections.Elixir.compact("default: ~s(#fff)") == "default: ~s(#fff)"

    assert Projections.Elixir.compact("default: ~s(order #42), x: 'a #b'") ==
             "default: ~s(order #42), x: 'a #b'"

    assert Projections.Elixir.compact("[?\", # quote\n :a]") == "[?\", :a]"
  end

  @router """

  defmodule ShopWeb.Router do
    use ShopWeb, :router

    pipeline :browser do
  plug :accepts, ["html"]
  plug :put_root_layout, html: {ShopWeb.Layouts, :root}
    end

    scope "/", ShopWeb do
  pipe_through [:browser]
  get "/", PageController, :home
  resources "/users", UserController, only: [:index, :show] do
    resources "/posts", PostController
  end
    end

    if Application.compile_env(:shop, :dev_routes) do
  scope "/dev" do
    forward "/mailbox", Plug.Swoosh.MailboxPreview
  end
    else
  get("/x", X, :y)
    end
  end
  """

  test "reads calls with and without parentheses and their blocks" do
    assert {:ok, [module]} = Projections.Elixir.parse(@router, "router.ex")
    {"defmodule", [{:positional, name} | _], %Block{body: statements}} = Expr.call(module)
    assert Expr.alias_name(name) == "ShopWeb.Router"
    assert length(statements) == 4
    {_, _, %Block{body: plugs}} = Expr.call(Enum.at(statements, 1))
    {_, plug_args, _} = Expr.call(Enum.at(plugs, 1))
    assert {:pair, "html", %Expr{kind: {:tuple, _}}} = Enum.at(plug_args, 1)
    {"scope", scope_args, %Block{body: routes}} = Expr.call(Enum.at(statements, 2))
    assert length(scope_args) == 2
    {_, resources_args, nested} = Expr.call(Enum.at(routes, 2))
    {:pair, _, only} = Enum.at(resources_args, 2)
    assert Expr.atoms(only) == ["index", "show"]
    assert length(nested.body) == 1
    {"if", [{:positional, test}], branches} = Expr.call(Enum.at(statements, 3))
    assert test.text == "Application.compile_env(:shop, :dev_routes)"
    assert length(Block.section(branches, "else")) == 1
  end

  @user ~S"""

  defmodule Shop.Accounts.User do
    use Ecto.Schema
    import Ecto.Changeset
    alias Shop.Orders.{Order, Item}

    @primary_key {:id, :binary_id, autogenerate: true}
    @foreign_key_type :binary_id
    @required ~w(email name)a
    @type t :: %__MODULE__{email: String.t() | nil}

    schema "users" do
  field :email, :string
  field :role, Ecto.Enum, values: [:admin, :member], default: :member
  belongs_to :org, Shop.Org, type: :id
  has_many :orders, Order, on_delete: :delete_all
  timestamps(type: :utc_datetime)
    end

    def changeset(user, attrs \\ %{}) do
  user
  |> cast(attrs, @required)
  |> validate_required(@required)
  |> unique_constraint(:email)
    end

    defp check(%{valid?: true} = changeset), do: changeset
    defp other(x) when is_map(x) and not is_nil(x), do: Enum.map(x, fn {k, v} -> {k, v} end)
    def multi(x) do
  case x do
    {:ok, v} ->
      v
    _ -> nil
  end
    end
    def caps, do: &String.upcase/1
  end
  """

  test "reads schema modules with attributes, operators and functions" do
    [module] = Projections.Elixir.parse!(@user, "user.ex")
    {_, _, %Block{body: statements}} = Expr.call(module)

    assert %Expr{kind: {:attribute, "primary_key", %Expr{kind: {:tuple, items}}}} =
             Enum.at(statements, 3)

    assert items |> Enum.drop(2) |> Projections.Elixir.keyword("autogenerate") |> Expr.bool()

    schema = Enum.find(statements, &match?({"schema", _, _}, Expr.call(&1)))
    {_, [{:positional, table}], %Block{body: fields}} = Expr.call(schema)
    assert Expr.string(table) == "users"
    assert length(fields) == 5
    {_, role, _} = Expr.call(Enum.at(fields, 1))
    assert role |> Projections.Elixir.keyword("default") |> Expr.atom() == "member"
    {"timestamps", timestamps, _} = Expr.call(Enum.at(fields, 4))
    assert timestamps |> Projections.Elixir.keyword("type") |> Expr.atom() == "utc_datetime"
  end

  test "reports unbalanced source with its line" do
    assert {:error, error} =
             Projections.Elixir.parse("scope \"/\" do\n  get \"/\", A, :b\n", "router.ex")

    assert String.starts_with?(Exception.message(error), "router.ex:3: expected `end`")
    assert {:error, error} = Projections.Elixir.parse("x = \"open\n", "a.ex")
    assert Exception.message(error) =~ "unterminated string"

    assert {:error, error} =
             Projections.Elixir.parse(
               "defmodule M do\n  def change do\n    create index(\nend\n",
               "m.exs"
             )

    assert Exception.message(error) == "m.exs:4: expected an expression, found `end`"
    assert {:error, error} = Projections.Elixir.parse("x = $", "a.ex")
    assert Exception.message(error) == "a.ex:1: unexpected character '$'"
    assert {:error, error} = Projections.Elixir.parse("x = \"\\x\"", "a.ex")
    assert Exception.message(error) == "a.ex:1: invalid escape \\x"
  end

  test "keeps each expression's line and text, a parenthesized one's with its parentheses" do
    [call] = Projections.Elixir.parse!("\nfoo (1 +\n 2), :b", "a.ex")

    assert %Expr{
             line: 2,
             text: "foo (1 +\n 2), :b",
             kind: {:call, %{args: [{:positional, sum}, _]}}
           } = call

    assert %Expr{line: 2, text: "(1 +\n 2)", kind: {:binary, "+", _, _}} = sum
  end
end
