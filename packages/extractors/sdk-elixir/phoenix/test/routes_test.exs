defmodule Projections.Phoenix.RoutesTest do
  # `storefront/v1` and `v2` are a Phoenix 1.7 storefront's router a few changes apart; `umbrella` is an umbrella project
  # whose web application has its own router. The expected route tables below follow `Phoenix.Router`'s own expansion
  # (scope joins, resource actions in Phoenix's order, member paths named after the controller).
  use ExUnit.Case, async: true

  import ExUnit.CaptureIO

  alias Projections.{Extractor, Request, Testing}
  alias Projections.Phoenix

  @moduletag :tmp_dir

  @fixtures Path.expand("../../../phoenix-routes/tests/fixtures", __DIR__)

  defp extract(root, inputs \\ %{}) do
    request = Testing.fixture_request(root, id: "routes", inputs: inputs)

    {extraction, _log} =
      with_io(:stderr, fn ->
        Request.finish(request, Phoenix.extract(request, &Phoenix.defaults/1))
      end)

    extraction
  end

  defp storefront(revision) do
    path = "lib/storefront_web/router.ex"
    source = File.read!(Path.join([@fixtures, "storefront", revision, path]))
    assert [router] = Phoenix.read(path, source)
    router.routes
  end

  defp table(routes) do
    for route <- routes,
        do: "#{route.verb} #{route.path} #{route.module || "-"} #{route.action || "-"}"
  end

  defp entity(extraction, id),
    do: Enum.find(extraction["entities"], &(&1["id"] == id)) || flunk("no #{id}")

  defp write(root, path, text) do
    path = Path.join(root, path)
    File.mkdir_p!(Path.dirname(path))
    File.write!(path, text)
  end

  test "expands scopes, resources and nesting as Phoenix does" do
    assert table(storefront("v2")) == [
             "GET / StorefrontWeb.PageController :home",
             "GET /about StorefrontWeb.PageController :about",
             "GET /products StorefrontWeb.ProductController :index",
             "GET /products/:slug StorefrontWeb.ProductController :show",
             "GET /catalog StorefrontWeb.CatalogLive.Index :index",
             "GET /catalog/:category StorefrontWeb.CatalogLive.Index :category",
             # A singleton has no index, and its member routes are at its own path.
             "GET /account/profile/edit StorefrontWeb.Accounts.ProfileController :edit",
             "GET /account/profile/new StorefrontWeb.Accounts.ProfileController :new",
             "GET /account/profile StorefrontWeb.Accounts.ProfileController :show",
             "POST /account/profile StorefrontWeb.Accounts.ProfileController :create",
             "PATCH /account/profile StorefrontWeb.Accounts.ProfileController :update",
             "PUT /account/profile StorefrontWeb.Accounts.ProfileController :update",
             "DELETE /account/session StorefrontWeb.Accounts.SessionController :delete",
             "GET /account/orders StorefrontWeb.Accounts.OrderLive.Index :index",
             "GET /account/orders/:id StorefrontWeb.Accounts.OrderLive.Show :show",
             "GET /admin/customers StorefrontWeb.Admin.CustomerController :index",
             "GET /admin/customers/:id/edit StorefrontWeb.Admin.CustomerController :edit",
             "GET /admin/customers/new StorefrontWeb.Admin.CustomerController :new",
             "GET /admin/customers/:id StorefrontWeb.Admin.CustomerController :show",
             "POST /admin/customers StorefrontWeb.Admin.CustomerController :create",
             "PATCH /admin/customers/:id StorefrontWeb.Admin.CustomerController :update",
             "PUT /admin/customers/:id StorefrontWeb.Admin.CustomerController :update",
             "DELETE /admin/customers/:id StorefrontWeb.Admin.CustomerController :delete",
             # Nested routes are under the member path, its parameter named after the controller.
             "GET /admin/customers/:customer_id/notes StorefrontWeb.Admin.NoteController :index",
             "POST /admin/customers/:customer_id/notes StorefrontWeb.Admin.NoteController :create",
             "DELETE /admin/customers/:customer_id/notes/:id StorefrontWeb.Admin.NoteController :delete",
             "POST /admin/customers/:customer_id/impersonate StorefrontWeb.Admin.ImpersonationController :create",
             "GET /admin/orders StorefrontWeb.Admin.OrderController :index",
             "GET /admin/orders/:id/edit StorefrontWeb.Admin.OrderController :edit",
             "GET /admin/orders/:id StorefrontWeb.Admin.OrderController :show",
             "PATCH /admin/orders/:id StorefrontWeb.Admin.OrderController :update",
             "PUT /admin/orders/:id StorefrontWeb.Admin.OrderController :update",
             "GET /admin/orders/:order_id/refunds/new StorefrontWeb.Admin.RefundController :new",
             "POST /admin/orders/:order_id/refunds StorefrontWeb.Admin.RefundController :create",
             "GET /admin/gift_cards StorefrontWeb.Admin.GiftCardController :index",
             "GET /admin/gift_cards/:id/edit StorefrontWeb.Admin.GiftCardController :edit",
             "GET /admin/gift_cards/new StorefrontWeb.Admin.GiftCardController :new",
             "GET /admin/gift_cards/:id StorefrontWeb.Admin.GiftCardController :show",
             "POST /admin/gift_cards StorefrontWeb.Admin.GiftCardController :create",
             "PATCH /admin/gift_cards/:id StorefrontWeb.Admin.GiftCardController :update",
             "PUT /admin/gift_cards/:id StorefrontWeb.Admin.GiftCardController :update",
             "DELETE /admin/gift_cards/:id StorefrontWeb.Admin.GiftCardController :delete",
             "GET /admin/gift_cards StorefrontWeb.Admin.FeatureController :disabled",
             "GET /api/v1/orders StorefrontWeb.API.V1.OrderController :index",
             "GET /api/v1/orders/:id StorefrontWeb.API.V1.OrderController :show",
             "POST /api/v1/orders StorefrontWeb.API.V1.OrderController :create",
             "PATCH /api/v1/orders/:id StorefrontWeb.API.V1.OrderController :update",
             "PUT /api/v1/orders/:id StorefrontWeb.API.V1.OrderController :update",
             "ANY /api/v1/ping StorefrontWeb.API.V1.HealthController :ping",
             "OPTIONS /api/v1/orders StorefrontWeb.API.V1.CorsController :preflight",
             "HEAD /api/v1/orders/:id StorefrontWeb.API.V1.OrderController :head",
             "POST /webhooks/payments StorefrontWeb.Webhooks.PaymentController :receive",
             # `alias: false` keeps the controller as written.
             "PUT /webhooks/inventory/:sku InventoryController :update",
             "PATCH /webhooks/shipments/:id StorefrontWeb.Webhooks.ShipmentController :update",
             "ANY /dev/mailbox Plug.Swoosh.MailboxPreview -",
             "GET /dev/flags StorefrontWeb.FlagController :index"
           ]
  end

  test "routes record their pipelines, live sessions, names, hosts and conditions" do
    routes = storefront("v2")
    find = fn verb, path -> Enum.find(routes, &(&1.verb == verb and &1.path == path)) end
    signature = fn verb, path -> Phoenix.signature(find.(verb, path)) end

    assert signature.("GET", "/about") ==
             "StorefrontWeb.PageController :about as about pipe_through [:browser]"

    assert signature.("GET", "/account/orders/:id") ==
             "live StorefrontWeb.Accounts.OrderLive.Show :show pipe_through [:browser, :require_customer] live_session :account"

    assert signature.("PATCH", "/admin/orders/:id") ==
             "StorefrontWeb.Admin.OrderController :update pipe_through [:browser, :require_customer, :staff]"

    assert signature.("GET", "/api/v1/orders") ==
             ~S(StorefrontWeb.API.V1.OrderController :index pipe_through [:api] host "api.")

    assert signature.("POST", "/webhooks/payments") ==
             "StorefrontWeb.Webhooks.PaymentController :receive pipe_through [:api] private: %{raw_body: true}"

    assert signature.("ANY", "/dev/mailbox") ==
             "forward Plug.Swoosh.MailboxPreview pipe_through [:browser]"

    assert signature.("GET", "/dev/flags") ==
             "StorefrontWeb.FlagController :index pipe_through [:browser] if Application.compile_env(:storefront, :dev_routes)"

    [first, second] = Enum.filter(routes, &(&1.path == "/admin/gift_cards" and &1.verb == "GET"))
    assert first.conditions == ["within within_feature :gift_cards"]
    assert second.conditions == ["within within_feature :gift_cards else"]

    # A resource's `as:` names its routes, an update's PUT excepted, and its nested routes' prefix.
    named =
      for route <- routes, String.starts_with?(route.path, "/account/profile"), do: route.name

    assert named == List.duplicate(nil, 6)
  end

  test "reads a router into its routes, pipelines and what it can't expand" do
    extraction = extract(Path.join([@fixtures, "storefront", "v2"]))
    assert extraction["presence"] == "present"

    assert entity(extraction, "pipeline:staff")["data"]["signature"] ==
             "StorefrontWeb.Plugs.RequireRole, role: :staff → StorefrontWeb.Plugs.AuditTrail (if Application.compile_env(:storefront, :audit_staff, true))"

    assert entity(extraction, "live_session:account")["data"]["signature"] ==
             "on_mount: [{StorefrontWeb.Accounts.Auth, :ensure_authenticated}], layout: {StorefrontWeb.Layouts, :account}"

    assert entity(extraction, "route:/admin/gift_cards GET #2")["data"]["action"] == ":disabled"
    assert entity(extraction, "forward:/dev/mailbox")["label"] == "/dev/mailbox"
    # A route's verb is words and its path code; a forward is its path, code as undeclared.
    refute Map.has_key?(entity(extraction, "forward:/dev/mailbox"), "labelParts")

    assert entity(extraction, "route:/admin/gift_cards GET #2")["labelParts"] == [
             %{"text" => "GET ", "format" => "text"},
             %{"text" => "/admin/gift_cards", "format" => "code"}
           ]

    unresolved =
      for %{"kind" => "unresolved"} = item <- extraction["entities"],
          do: {item["label"], item["data"]["signature"]}

    assert Enum.sort(unresolved) == [
             {"get @health_path, StorefrontWeb.HealthController, :show", "the path is computed"},
             {~S(live_dashboard "/dashboard", metrics: StorefrontWeb.Telemetry),
              "`live_dashboard` isn't part of Phoenix's router if Application.compile_env(:storefront, :dev_routes)"}
           ]

    assert extraction["metadata"]["unresolved"] == 2
  end

  test "an umbrella's web application is found and names its routes" do
    extraction = extract(Path.join(@fixtures, "umbrella"))

    assert Enum.map(extraction["entities"], & &1["id"]) == [
             "pipeline:apps/market_web:api",
             "route:apps/market_web:/api/stalls GET",
             "route:apps/market_web:/api/stalls/:id GET"
           ]

    assert extraction["metadata"]["routers"] == [
             %{
               "router" => "apps/market_web/lib/market_web/router.ex",
               "module" => "MarketWeb.Router"
             }
           ]
  end

  test "discovered or declared routers are the subject, and a revision without them is absent", %{
    tmp_dir: root
  } do
    app = Path.join(root, "app")

    write(
      app,
      "lib/shop_web/router.ex",
      "defmodule ShopWeb.Router do\n  use ShopWeb, :router\nend\n"
    )

    discovered = extract(app)
    assert discovered["presence"] == "present"
    refute Map.has_key?(discovered, "missingInputs")

    declared = extract(app, %{"router" => ["lib/shop_web/router.ex", "lib/admin_web/router.ex"]})
    assert declared["presence"] == "present"
    assert declared["missingInputs"] == ["lib/admin_web/router.ex"]
    assert extract(app, %{"router" => "lib/admin_web/router.ex"})["presence"] == "absent"

    # A declared router is found however its path is written in the project, and its evidence names it as written.
    for router <- ["lib/./shop_web/router.ex", "lib/admin_web/../shop_web/router.ex"] do
      found = extract(app, %{"router" => router})
      assert found["presence"] == "present", router
      assert found["metadata"]["routers"] == [%{"router" => router, "module" => "ShopWeb.Router"}]
    end

    # An absent one is named by its path in the project.
    dotted = extract(app, %{"router" => "lib/./x"})
    assert dotted["presence"] == "absent"
    assert dotted["missingInputs"] == ["lib/x"]

    empty = Path.join(root, "empty")
    File.mkdir_p!(empty)
    assert extract(empty)["presence"] == "absent"

    # A file that defines no Phoenix router is an error, not an empty route table.
    write(app, "lib/shop_web/router.ex", "defmodule ShopWeb.Router do\n  use Plug.Router\nend\n")
    request = Testing.fixture_request(app, id: "routes")

    failure =
      try do
        with_io(:stderr, fn -> Phoenix.extract(request, &Phoenix.defaults/1) end)
        flunk("a file without a router didn't fail")
      rescue
        error in Projections.StageFailedError -> error.cause
      end

    assert failure.summary ==
             "A router file defines no Phoenix router: name the routers to read with inputs.router"

    assert failure.first.message ==
             "no module in it uses Phoenix.Router (or `use MyAppWeb, :router`)"

    assert failure.first.path == "lib/shop_web/router.ex"
    assert failure.first.line == nil
  end

  test "a router outside the project is an invalid input", %{tmp_dir: root} do
    write(
      root,
      "web/lib/web_web/router.ex",
      "defmodule WebWeb.Router do\n  use Phoenix.Router\nend\n"
    )

    File.mkdir_p!(Path.join(root, "app"))
    router = "../web/lib/web_web/router.ex"
    fixture = Testing.fixture_request(root, id: "routes", inputs: %{"router" => router})
    nested = put_in(fixture.json, ["repository", "project"], "app")
    request = nested |> Projections.JSON.encode!() |> IO.iodata_to_binary() |> Request.read!()

    failure =
      assert_raise Projections.ExtractorFailedError, fn ->
        Phoenix.extract(request, &Phoenix.defaults/1)
      end

    assert failure.summary ==
             "inputs.router doesn't name router files: name each router to read, such as lib/shop_web/router.ex, or leave it out to find them"

    assert failure.first.message ==
             "inputs.router must stay inside the project, and `../web/lib/web_web/router.ex` leaves it"
  end

  test "computed plugs, resource scopes, forward options and shared applications", %{
    tmp_dir: root
  } do
    source = """

    defmodule ShopWeb.Router do
      use ShopWeb, :router

      scope "/", ShopWeb do
        get "/health", @controller, :show
        forward "/jobs", JobPlug, [], private: %{feature: :jobs}

        resources "/users", UserController, only: [:show], alias: false, private: %{area: :users} do
          get "/avatar", AvatarController, :show
        end
      end
    end

    defmodule ShopWeb.AdminRouter do
      use Phoenix.Router
      get "/health", ShopWeb.HealthController, :show
    end
    """

    [shop | _] = Phoenix.read("lib/shop_web/router.ex", source)
    assert hd(shop.unresolved).reason == "the plug is computed"

    assert Enum.map(shop.routes, &Phoenix.signature/1) == [
             "forward ShopWeb.JobPlug, [] private: %{feature: :jobs}",
             "ShopWeb.UserController :show private: %{area: :users}",
             # A resource's `alias: false` resets its nested routes' alias; its private options reach them.
             "AvatarController :show private: %{area: :users}"
           ]

    # Two routers in one application are told apart by module, so their IDs never collide.
    write(root, "lib/shop_web/router.ex", source)
    extraction = extract(root)
    Extractor.normalize(extraction)
    ids = Enum.map(extraction["entities"], & &1["id"])
    assert "route:ShopWeb.Router:/users/:user_id/avatar GET" in ids
    assert "route:ShopWeb.AdminRouter:/health GET" in ids
  end

  test "a loop over literals expands once per value" do
    source = ~S"""

    defmodule ShopWeb.Router do
      use Phoenix.Router

      scope "/api", ShopWeb.API do
        for prefix <- ["/", "/repos/:repository"] do
          scope prefix do
            post "/publish", ReleaseController, :publish
          end
        end

        for kind <- [:readme, :changelog] do
          get "/docs/#{kind}", DocsController, :show
        end

        for kind <- Docs.kinds() do
          get "/files/#{kind}", DocsController, :file
        end
      end
    end
    """

    [router] = Phoenix.read("lib/shop_web/router.ex", source)

    assert Enum.map(router.routes, & &1.path) == [
             "/api/publish",
             "/api/repos/:repository/publish",
             "/api/docs/readme",
             "/api/docs/changelog"
           ]

    # A loop over computed values stays unresolved.
    assert hd(router.unresolved).reason == "the path is computed"
  end

  test "a signature writes hosts and quoted atoms as Rust's Debug writes strings" do
    source =
      "defmodule ShopWeb.Router do\n  use Phoenix.Router\n\n" <>
        "  scope \"/\", host: [\"a\u200bb\", \"\u0085x\", \"日本\"] do\n" <>
        "    get \"/x\", PageController, :\"a\u0301\"\n  end\nend\n"

    [router] = Phoenix.read("lib/shop_web/router.ex", source)

    assert Enum.map(router.routes, &Phoenix.signature/1) == [
             ~S(PageController :"a\u{301}" host "a\u{200b}b", "\u{85}x", "日本")
           ]
  end

  test "finds routers and names their applications" do
    assert Phoenix.discovered?("lib/shop_web/router.ex")
    assert Phoenix.discovered?("apps/shop_web/lib/shop_web/router.ex")
    refute Phoenix.discovered?("lib/_web/router.ex")
    refute Phoenix.discovered?("lib/shop/router.ex")
    assert Phoenix.ignored?("deps/phoenix/lib/phoenix_web/router.ex")
    refute Phoenix.ignored?("apps/shop_web/lib/shop_web/router.ex")
    assert Phoenix.application("lib/shop_web/router.ex") == ""
    assert Phoenix.application("apps/shop_web/lib/shop_web/router.ex") == "apps/shop_web"
    assert Phoenix.application("lib/shop_web/admin_router.ex") == "admin_router"
    assert Phoenix.application("web/router.ex") == "web"
  end

  test "names resources as Phoenix does" do
    assert Phoenix.resource_name("ShopWeb.Admin.UserProfileController", "Controller") ==
             "user_profile"

    assert Phoenix.underscore("HTTPClient") == "http_client"
    assert Phoenix.underscore("APIKey2Token") == "api_key2_token"
  end
end
