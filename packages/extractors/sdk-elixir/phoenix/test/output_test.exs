defmodule Projections.Phoenix.OutputTest do
  # phoenix-routes' output, pinned: the extraction (or failure) and the diagnostics it writes for each fixture and input,
  # against the goldens the built-in's crate pins (packages/extractors/phoenix-routes/tests/fixtures/goldens), so the
  # library and the built-in that runs it write the same, byte for byte. PROJECTIONS_UPDATE_GOLDEN=1 writes them. Its
  # log is the process's stderr, which a test captures for every process.
  use ExUnit.Case, async: false

  import ExUnit.CaptureIO

  alias Projections.{JSON, Testing}

  @moduletag :tmp_dir

  @fixtures Path.expand("../../../phoenix-routes/tests/fixtures", __DIR__)
  @goldens Path.join(@fixtures, "goldens")

  # Routers that exercise what the fixtures don't: computed plugs and paths, forwards with options, resources with
  # `alias: false`, two routers in one file, loops over literals and over computed values, conditions with `else`,
  # another library's macros with and without a block (and its sections), `match`, quiet declarations, a plug outside a
  # pipeline, computed pipelines and singleton resources.
  @mixed ~S"""

  defmodule ShopWeb.Router do
    use ShopWeb, :router
    import Phoenix.LiveDashboard.Router
    alias ShopWeb.Plugs
    @health "/health"

    pipeline :browser do
      plug :accepts, ["html"]
      plug :fetch_session
      if Mix.env() == :dev do
        plug Plugs.DevTools
      end
    end

    pipeline :api do
      plug :accepts, ["json"]
    end

    plug Plugs.Everywhere

    scope "/", ShopWeb, host: "shop." do
      pipe_through [:browser, Plugs.Locale]
      get "/health", @controller, :show
      get @health, HealthController, :show
      forward "/jobs", JobPlug, [], private: %{feature: :jobs}
      match :*, "/catch", CatchController, :all
      match :purge, "/cache", CacheController, :purge

      resources "/users", UserController, only: [:show], alias: false, private: %{area: :users} do
        get "/avatar", AvatarController, :show
        resources "/posts", PostController, except: [:delete], as: :writing
      end
      resources "/account", AccountController, singleton: true

      live_session :default, on_mount: ShopWeb.Auth do
        live "/dashboard", DashboardLive, :index
        live "/dashboard/:id", DashboardLive.Show, :show, as: :board
      end
    end

    scope "/api", ShopWeb.API, as: :api do
      pipe_through :api
      pipe_through pipes()
      for prefix <- ["/", "/repos/:repository"] do
        scope prefix do
          post "/publish", ReleaseController, :publish
        end
      end
      for kind <- Docs.kinds() do
        get "/files/#{kind}", DocsController, :file
      end
      if Application.compile_env(:shop, :beta) do
        get "/beta", BetaController, :index
      else
        get "/beta", BetaController, :closed
      end
      feature :reviews do
        get "/reviews", ReviewController, :index
      else
        get "/reviews", ReviewController, :off
      end
    end

    if Application.compile_env(:shop, :dev_routes) do
      scope "/dev" do
        pipe_through :browser
        live_dashboard "/dashboard", metrics: ShopWeb.Telemetry
        forward "/mailbox", Plug.Swoosh.MailboxPreview
      end
    end

    def helper, do: :ok
  end

  defmodule ShopWeb.AdminRouter do
    use Phoenix.Router
    get "/health", ShopWeb.HealthController, :show
  end
  """

  test "the output is pinned", %{tmp_dir: scratch} do
    for revision <- ["v1", "v2"] do
      check("storefront-#{revision}", Path.join([@fixtures, "storefront", revision]), %{})
    end

    check("umbrella", Path.join(@fixtures, "umbrella"), %{})

    monorepo = Path.join(scratch, "monorepo")
    File.mkdir_p!(Path.join(monorepo, "apps"))

    File.cp_r!(
      Path.join([@fixtures, "storefront", "v2"]),
      Path.join([monorepo, "apps", "storefront"])
    )

    write(monorepo, "lib/shop_web/router.ex", @mixed)

    write(
      monorepo,
      "deps/phoenix/lib/phoenix_web/router.ex",
      "defmodule PhoenixWeb.Router do\n  use Phoenix.Router\nend\n"
    )

    write(
      monorepo,
      "lib/shop_web/admin_router.ex",
      "defmodule ShopWeb.Admin do\n  use Phoenix.Router\n  get \"/\", ShopWeb.AdminController, :index\nend\n"
    )

    check("monorepo", monorepo, %{})
    check("mixed", monorepo, %{"router" => "lib/shop_web/router.ex"})

    check("selected", monorepo, %{
      "router" => [
        "apps/storefront/lib/storefront_web/router.ex",
        "lib/missing_web/router.ex",
        "lib/shop_web/admin_router.ex"
      ]
    })

    check("selected-missing", monorepo, %{"router" => "lib/missing_web/router.ex"})
    check("selected-none", monorepo, %{"router" => []})

    empty = Path.join(scratch, "empty")
    write(empty, "README.md", "No application yet\n")
    check("absent", empty, %{})

    broken = Path.join(scratch, "broken")

    write(
      broken,
      "lib/shop_web/router.ex",
      "defmodule ShopWeb.Router do\n  use ShopWeb, :controller\nend\n"
    )

    check("not-a-router", broken, %{})
  end

  # Making a link on Windows can need a privilege the run lacks; the failure doesn't depend on the system.
  @tag skip: match?({:win32, _}, :os.type()) && "links need a privilege on Windows"
  test "a router that is a link fails the extraction, as the runner's copy leaves it out", %{
    tmp_dir: scratch
  } do
    elsewhere = Path.join(scratch, "elsewhere")
    write(elsewhere, "router.ex", "defmodule ShopWeb.Router do\n  use Phoenix.Router\nend\n")
    # The link names a file outside the repository by absolute path: none is left behind in it.
    on_exit(fn -> File.rm_rf!(scratch) end)

    # The revision holds the router as a link; the runner's copy with no links in it leaves it out.
    revision = Path.join(scratch, "revision")
    copy = Path.join(scratch, "copy")
    write(copy, "README.md", "A shop\n")
    File.cp_r!(copy, revision)
    linked = "lib/shop_web/router.ex"
    File.mkdir_p!(Path.dirname(Path.join(revision, linked)))
    File.ln_s!(Path.join(elsewhere, "router.ex"), Path.join(revision, linked))

    for inputs <- [%{}, %{"router" => linked}] do
      {status, written, _logged} = run(revision, inputs, copy)
      assert status != 0
      %{"failure" => %{"summary" => summary, "first" => %{"message" => first}}} = written
      assert summary =~ "A router file can't be read"
      assert first == "Not a regular file: #{linked}"
    end
  end

  defp write(root, path, text) do
    path = Path.join(root, path)
    File.mkdir_p!(Path.dirname(path))
    File.write!(path, text)
  end

  # Pins what extracting `root` with `inputs` writes: the extraction as `<name>.json` (or the failure as `<name>.txt`),
  # and its diagnostics as `<name>.diagnostics.txt` when it has any.
  defp check(name, root, inputs) do
    {status, written, diagnostics} = run(root, inputs)

    if status == 0 do
      Testing.match_golden(Path.join(@goldens, "#{name}.json"), Map.delete(written, "warnings"))
    else
      %{"failure" => %{"summary" => summary} = failure} = written
      text(Path.join(@goldens, "#{name}.txt"), summary <> first(failure["first"]) <> "\n")
    end

    file = Path.join(@goldens, "#{name}.diagnostics.txt")
    diagnostics = without_failure(diagnostics, status)
    if diagnostics != "" or File.exists?(file), do: text(file, diagnostics)
  end

  # A failure's first error as the built-in's crate writes it: `. First: path:line: message`.
  defp first(nil), do: ""

  defp first(%{"message" => message} = first) do
    case {first["path"], first["line"]} do
      {nil, _} -> ". First: #{message}"
      {path, nil} -> ". First: #{path}: #{message}"
      {path, line} -> ". First: #{path}:#{line}: #{message}"
    end
  end

  # The log before the SDK's `error:` restating a failure (and the stack trace of a stage's), which `<name>.txt` pins,
  # as the built-in's own diagnostics are.
  defp without_failure(diagnostics, 0), do: diagnostics

  defp without_failure(diagnostics, _status) do
    diagnostics
    |> String.split("\n")
    |> Enum.take_while(&(not String.starts_with?(&1, "error: ")))
    |> Enum.join("\n")
  end

  defp text(file, actual) do
    if System.get_env(Testing.update_golden()) == "1",
      do: File.write!(file, actual),
      else: assert(File.read!(file) == actual, "#{file} differs:\n#{actual}")
  end

  # The built-in run as its process is, on `root` (read from `copy`, when given): its status, what it wrote and its log.
  defp run(root, inputs, copy \\ nil) do
    request = Testing.fixture_request(root, id: "routes", inputs: inputs)
    # The runner's copy with no links in it, when it isn't the fixture itself.
    json =
      if copy,
        do: put_in(request.json, ["repository", "linkFree", "root"], copy),
        else: request.json

    {:ok, stdout} = StringIO.open("")

    {status, logged} =
      with_io(:stderr, fn ->
        Projections.Phoenix.run(&Projections.Phoenix.defaults/1,
          stdin: json |> JSON.encode!() |> IO.iodata_to_binary(),
          stdout: stdout,
          halt: false
        )
      end)

    {:ok, {_, written}} = StringIO.close(stdout)
    {status, JSON.decode!(written), logged}
  end
end
