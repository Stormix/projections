using System.Text.Json.Nodes;
using GitHubNext.Projections.Extractors.Aspire;

namespace GitHubNext.Projections.Extractors.Tests.Aspire;

/// <summary>The reader: what an AppHost's source declares, read statically.</summary>
public class ReaderTests
{
    private static AppHost App(string source)
    {
        var app = new AppHost
        {
            Directory = "src/Shop.AppHost",
            Label = "Shop.AppHost",
        };
        app.Projects["Shop_Api"] = "src/Shop.Api/Shop.Api.csproj";
        Reading.Evaluate(app, "src/Shop.AppHost/AppHost.cs", source);
        return app;
    }

    private static List<(string From, string To)> Edges(AppHost app, string kind) =>
        [.. app.Edges.Keys.Where(key => key.Kind == kind).Select(key => (key.From, key.To))];

    private static (string From, string To) Pair(string from, string to) => (from, to);

    private static List<string> Messages(AppHost app) => [.. app.Unresolved.Select(item => item.Message)];

    [Fact]
    public void ResourcesVariablesAndChainedRelationships()
    {
        var app = App("""

                // A comment: builder.AddRedis("not-a-resource");
                var builder = DistributedApplication.CreateBuilder(args);
                var password = builder.AddParameter("pg-password", secret: true);
                var postgres = builder.AddPostgres("postgres", password: password)
                    .WithDataVolume()
                    .WithPgAdmin();
                var catalog = postgres.AddDatabase("catalogdb");
                IResourceBuilder<RedisResource> cache = builder.AddRedis("cache");
                var api = builder.AddProject<Projects.Shop_Api>("api")
                    .WithReference(catalog).WaitFor(catalog)
                    .WithReference(cache, connectionName: "redis")
                    .WithHttpsEndpoint(port: 7443, name: "public")
                    .WithReplicas(2);
                builder.AddNpmApp("web", "../web", "dev")
                    .WithReference(api.GetEndpoint("https"))
                    .WithEnvironment("API_KEY", password)
                    .WithExternalHttpEndpoints()
                    .WaitForCompletion(builder.AddContainer("migrate", "shop/migrate", "1.2"));
                builder.Build().Run();
            """);
        string[] names = ["api", "cache", "catalogdb", "migrate", "pg-password", "postgres", "web"];
        Assert.Equal(names, app.Resources.Keys);
        Assert.Equal(
            ["project", "cache", "database", "container", "parameter", "database-server", "executable"],
            names.Select(name => app.Resources[name].Kind));
        Assert.Equal("src/Shop.Api/Shop.Api.csproj", app.Resources["api"].Data["project"]!.GetValue<string>());
        Assert.Equal("shop/migrate:1.2", app.Resources["migrate"].Data["image"]!.GetValue<string>());
        Assert.True(app.Resources["pg-password"].Data["secret"]!.GetValue<bool>());
        Assert.True(JsonNode.DeepEquals(new JsonArray("../web", "dev"), app.Resources["web"].Data["arguments"]));
        Assert.True(app.Resources["web"].Data["external"]!.GetValue<bool>());
        Assert.Equal(2, app.Resources["api"].Data["replicas"]!.GetValue<long>());
        var endpoints = new JsonObject(
            app.Resources["api"].Endpoints.Select(entry => KeyValuePair.Create(entry.Key, (JsonNode?)entry.Value.DeepClone())));
        Assert.True(
            JsonNode.DeepEquals(JsonNode.Parse("""{"public": {"scheme": "https", "port": 7443}}"""), endpoints),
            endpoints.ToJsonString());
        Assert.Equal(["WithDataVolume", "WithPgAdmin"], app.Resources["postgres"].Calls);
        Assert.Equal([Pair("catalogdb", "postgres")], Edges(app, "parent"));
        Assert.Equal(
            [
                Pair("api", "cache"),
                Pair("api", "catalogdb"),
                Pair("postgres", "pg-password"),
                Pair("web", "api"),
                Pair("web", "pg-password"),
            ],
            Edges(app, "references"));
        Assert.Equal([Pair("api", "catalogdb"), Pair("web", "migrate")], Edges(app, "waits-for"));
        SortedSet<string> Via(string kind, string from, string to) => app.Edges[(kind, from, to)].Via;
        Assert.Equal(["WithReference(connectionName redis)"], Via("references", "api", "cache"));
        Assert.Equal(["WithReference(endpoint https)"], Via("references", "web", "api"));
        Assert.Equal(["WithEnvironment(API_KEY)"], Via("references", "web", "pg-password"));
        Assert.Equal(["AddPostgres(password)"], Via("references", "postgres", "pg-password"));
        Assert.Equal(["WaitForCompletion"], Via("waits-for", "web", "migrate"));
        Assert.Empty(app.Unresolved);
    }

    [Fact]
    public void HelpersInTheSameFileAreFollowed()
    {
        var app = App("""

                var builder = DistributedApplication.CreateBuilder(args);
                var messaging = builder.AddMessaging("bus");
                AddWorker(builder, "orders-worker").WithReference(messaging);
                builder.AddProject<Projects.Shop_Api>("api").WithBus(messaging);
                builder.Build().Run();

                static IResourceBuilder<ContainerResource> AddWorker(IDistributedApplicationBuilder builder, string name)
                    => builder.AddContainer(name, "shop/worker");

                public static class Extensions
                {
                    public static IResourceBuilder<RabbitMQServerResource> AddMessaging(this IDistributedApplicationBuilder builder, string name)
                    {
                        var user = builder.AddParameter($"{name}-user");
                        return builder.AddRabbitMQ(name).WithManagementPlugin();
                    }

                    public static IResourceBuilder<T> WithBus<T>(this IResourceBuilder<T> resource, IResourceBuilder<RabbitMQServerResource> bus, bool wait = true)
                        where T : IResourceWithEnvironment, IResourceWithWaitSupport
                    {
                        if (wait)
                        {
                            resource.WaitFor(bus);
                        }
                        return resource.WithReference(bus);
                    }
                }
            """);
        Assert.Equal(["api", "bus", "orders-worker"], app.Resources.Keys);
        Assert.Equal("broker", app.Resources["bus"].Kind);
        Assert.Equal("shop/worker", app.Resources["orders-worker"].Data["image"]!.GetValue<string>());
        Assert.Equal([Pair("api", "bus"), Pair("orders-worker", "bus")], Edges(app, "references"));
        Assert.Equal([Pair("api", "bus")], Edges(app, "waits-for"));
        Assert.True(app.Edges[("waits-for", "api", "bus")].Conditional);
        // The interpolated name is computed: listed, not guessed.
        var unresolved = Assert.Single(app.Unresolved);
        Assert.Contains("isn't a constant string", unresolved.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void WhatNeedsTheProgramToRunIsUnresolved()
    {
        var app = App("""

                var builder = DistributedApplication.CreateBuilder(args);
                var api = builder.AddProject<Projects.Shop_Api>("api").WithReference(Shared.Cache(builder));
                foreach (var name in new[] { "a", "b" })
                {
                    builder.AddContainer(name, "image");
                }
                if (builder.ExecutionContext.IsPublishMode)
                {
                    builder.AddAzureKeyVault("secrets");
                }
                unknown.WaitFor(api);
            """);
        Assert.Equal(["api", "secrets"], app.Resources.Keys);
        Assert.True(app.Resources["secrets"].Conditional);
        Assert.Equal("resource", app.Resources["secrets"].Kind);
        Assert.Equal("AddAzureKeyVault", app.Resources["secrets"].Data["method"]!.GetValue<string>());
        Assert.Equal(
            [
                "WithReference(Shared.Cache(builder)): the argument isn't a resource this file declares",
                "AddContainer: the resource's name `name` isn't a constant string",
                "WaitFor: `unknown` isn't a resource this file declares",
            ],
            Messages(app));
        Assert.Equal(3, app.Unresolved[0].Line);
    }

    [Fact]
    public void ConstantNamesStringsAndComments()
    {
        var app = App(""""

                const string Prefix = "shop";
                /* builder.AddRedis("commented"); */
                #if DEBUG
                var builder = DistributedApplication.CreateBuilder(args);
                #endif
                builder.AddRedis(Prefix + "-cache");
                builder.AddContainer(name: nameof(Seq), image: @"datalust\seq");
                builder.AddContainer("raw", """
                    image/with "quotes"
                    """);
                builder.AddContainer("escaped", "a\"b").WithEnvironment("URL", $"http://{{literal}}");
            """");
        Assert.Equal(["Seq", "escaped", "raw", "shop-cache"], app.Resources.Keys);
        Assert.Equal("datalust\\seq", app.Resources["Seq"].Data["image"]!.GetValue<string>());
        Assert.Equal("image/with \"quotes\"", app.Resources["raw"].Data["image"]!.GetValue<string>());
        Assert.Equal("a\"b", app.Resources["escaped"].Data["image"]!.GetValue<string>());
    }

    [Fact]
    public void AnAppHostCallsCreateBuilder()
    {
        Assert.True(AspireAppModel.DeclaresAppHost("var builder = DistributedApplication.CreateBuilder(args);"));
        Assert.True(AspireAppModel.DeclaresAppHost(
            "#:sdk Aspire.AppHost.Sdk@13.0.0\nvar b = DistributedApplication\n    .CreateBuilder(args);"));
        Assert.False(AspireAppModel.DeclaresAppHost("var builder = WebApplication.CreateBuilder(args);"));
        Assert.False(AspireAppModel.DeclaresAppHost("// DistributedApplication.CreateBuilder(args)\nvar x = 1;"));
    }

    [Fact]
    public void ProjectReferencesNameProjectResources()
    {
        var project = """
            <Project Sdk="Aspire.AppHost.Sdk/13.0.0">
              <ItemGroup>
                <ProjectReference Include="..\Shop.Api\Shop.Api.csproj" />
                <ProjectReference Include="..\Shop.Shared\Shop.Shared.csproj" IsAspireProjectResource="false" />
              </ItemGroup>
            </Project>
            """;
        var app = Reading.Host(new Dictionary<string, string>
        {
            ["src/Shop.AppHost/Shop.AppHost.csproj"] = project,
            ["src/Shop.AppHost/AppHost.cs"] = "var builder = DistributedApplication.CreateBuilder(args);\n",
        });
        Assert.Equal([KeyValuePair.Create("Shop_Api", "src/Shop.Api/Shop.Api.csproj")], app.Projects);
        Assert.Equal(["src/Shop.Api", "src/Shop.Shared"], app.References);
        // A reference that leaves the repository keeps its `..`.
        var outside = Reading.Host(new Dictionary<string, string>
        {
            ["AppHost.csproj"] = Reading.AppHostProject("<ItemGroup><ProjectReference Include=\"../outside\" /></ItemGroup>"),
            ["AppHost.cs"] = "var builder = DistributedApplication.CreateBuilder(args);\n",
        });
        Assert.Equal(["../outside"], outside.References);
    }

    [Fact]
    public void ArgumentsBindAsCsharpBindsThem()
    {
        var app = App("""

                var builder = global::Aspire.Hosting.DistributedApplication.CreateBuilder(args);
                var password = builder.AddParameter("password", secret: true);
                builder.AddContainer(name: "web", "shop/web", "1.0")
                    .WithEnvironment(parameter: password, name: "PASSWORD");
                builder.AddContainer("api", "localhost:5000/shop/api", "v1").WithImageTag("v2");
                AddCache(builder: builder, "cache");
                builder.AddRedis("\u0063ache-\x0032");
                builder.AddAzureSqlServer("sql").ConfigureInfrastructure(infra => { }).AddDatabase("db");

                static IResourceBuilder<RedisResource> AddCache(IDistributedApplicationBuilder builder, string name)
                    => builder.AddRedis(name);
            """);
        Assert.Equal(["api", "cache", "cache-2", "db", "password", "sql", "web"], app.Resources.Keys);
        Assert.Equal("shop/web:1.0", app.Resources["web"].Data["image"]!.GetValue<string>());
        Assert.Equal("localhost:5000/shop/api:v2", app.Resources["api"].Data["image"]!.GetValue<string>());
        Assert.Equal([Pair("web", "password")], Edges(app, "references"));
        Assert.Equal(["WithEnvironment(PASSWORD)"], app.Edges[("references", "web", "password")].Via);
        Assert.Equal([Pair("db", "sql")], Edges(app, "parent"));
        Assert.Equal(["ConfigureInfrastructure"], app.Resources["sql"].Calls);
    }

    [Fact]
    public void WhatAConditionChoosesBetweenIsEveryAlternative()
    {
        var app = App("""

                var builder = DistributedApplication.CreateBuilder(args);
                var cache = builder.AddRedis("local");
                if (builder.ExecutionContext.IsPublishMode)
                {
                    cache = builder.AddRedis("published");
                }
                var api = builder.AddProject<Projects.Shop_Api>("api").WithReference(cache);
                api.WithReference(Store(builder, true));
                switch (mode)
                {
                    case "publish":
                        builder.AddRabbitMQ("published-bus");
                        break;
                    default:
                        builder.AddRabbitMQ("local-bus");
                        break;
                }
                AddServices(builder);

                static IResourceBuilder<IResourceWithConnectionString> Store(IDistributedApplicationBuilder builder, bool publish)
                {
                    if (publish)
                    {
                        return builder.AddAzureStorage("cloud");
                    }
                    return builder.AddContainer("disk", "shop/disk");
                }

                static void AddServices(IDistributedApplicationBuilder b)
                {
                    var db = b.AddPostgres("pg").AddDatabase("db");
                    AddWorker();

                    void AddWorker() => b.AddProject<Projects.Shop_Api>("worker").WithReference(db);
                }
            """);
        Assert.False(app.Resources["local"].Conditional);
        foreach (var name in new[] { "published", "published-bus", "local-bus", "cloud", "disk" })
        {
            Assert.True(app.Resources[name].Conditional, name);
        }

        Assert.Equal(
            [
                Pair("api", "cloud"),
                Pair("api", "disk"),
                Pair("api", "local"),
                Pair("api", "published"),
                Pair("worker", "db"),
            ],
            Edges(app, "references"));
        foreach (var to in new[] { "cloud", "disk", "local", "published" })
        {
            Assert.True(app.Edges[("references", "api", to)].Conditional, to);
        }

        Assert.False(app.Edges[("references", "worker", "db")].Conditional);
        Assert.Empty(app.Unresolved);
    }

    [Fact]
    public void ConditionalCompilationReadsTheBranchesSymbolsDecide()
    {
        var source = """

                #define Local
                #undef Cloud
                var builder = DistributedApplication.CreateBuilder(args);
                #if (UseRedis || UseValkey) && !Cloud
                var cache = builder.AddRedis("cache");
                    #if Local
                builder.AddContainer("local-only", "busybox");
                    #elif Mirror
                builder.AddContainer("mirror", "busybox");
                    #endif
                #elif Defined
                builder.AddContainer("defined", "busybox");
                #else
                builder.AddContainer("fallback", "busybox");
                #endif
                #if Defined && Other
                builder.AddContainer("other", "busybox");
                #elif Cloud
                builder.AddContainer("cloud", "busy"box);
                #endif
                #if !Defined
                builder.AddContainer("never", "busybox");
                #endif
                #if Defined == Local
                builder.AddContainer("both", "busybox");
                #endif
            """;
        // Its project defines `Defined`.
        var app = Reading.Host(new Dictionary<string, string>
        {
            ["AppHost/AppHost.csproj"] = Reading.AppHostProject("<PropertyGroup><DefineConstants>Defined</DefineConstants></PropertyGroup>"),
            ["AppHost/AppHost.cs"] = source,
        });
        (string, string?)[] conditions =
        [
            ("both", null),
            ("cache [UseRedis || UseValkey]", "(UseRedis || UseValkey)"),
            ("defined [else]", "!(UseRedis || UseValkey)"),
            ("local-only [UseRedis || UseValkey]", "(UseRedis || UseValkey)"),
            ("other [Other]", "Other"),
        ];
        Assert.Equal(conditions, app.Resources.Select(entry => (entry.Key, entry.Value.Condition)));
        foreach (var (key, resource) in app.Resources)
        {
            Assert.True(resource.Conditional == (resource.Condition is not null), key);
        }

        // A symbol a branch that may not be read defines or undefines is unknown after it.
        var set = new AppHost();
        Reading.Evaluate(
            set,
            "AppHost.cs",
            "#if DEBUG\n#define USE_REDIS\n#else\n#undef USE_REDIS\n#endif\nvar builder = DistributedApplication.CreateBuilder(args);\n#if USE_REDIS\nbuilder.AddRedis(\"cache\");\n#endif\n");
        Assert.Equal("USE_REDIS", set.Resources["cache [USE_REDIS]"].Condition);
        // Each branch starts from the variables before the group: one doesn't see another's.
        var branches = new AppHost();
        Reading.Evaluate(
            branches,
            "AppHost.cs",
            "var builder = DistributedApplication.CreateBuilder(args);\n#if A\nvar server = builder.AddPostgres(\"server\");\nvar db = server.AddDatabase(\"db\");\n#else\nvar server = builder.AddSqlServer(\"server\");\nvar db = server.AddDatabase(\"db\");\n#endif\nbuilder.AddProject<Projects.Api>(\"api\").WithReference(db);\n");
        // An assignment in a branch replaces what the variable held before the group, there.
        var assigned = new AppHost();
        Reading.Evaluate(
            assigned,
            "AppHost.cs",
            "var builder = DistributedApplication.CreateBuilder(args);\nvar server = builder.AddPostgres(\"pg\");\n#if A\nserver = builder.AddSqlServer(\"sql\");\nserver.AddDatabase(\"db\");\n#endif\n");
        Assert.Equal([Pair("db [A]", "sql [A]")], Edges(assigned, "parent"));
        // An `#else` with no statements keeps what the variable held before the group.
        var empty = new AppHost();
        Reading.Evaluate(
            empty,
            "AppHost.cs",
            "var builder = DistributedApplication.CreateBuilder(args);\nvar cache = builder.AddRedis(\"local\");\n#if A\ncache = builder.AddRedis(\"cloud\");\n#else\n// nothing\n#endif\nbuilder.AddProject<Projects.Api>(\"api\").WithReference(cache);\n");
        Assert.Equal([Pair("api", "cloud [A]"), Pair("api", "local")], Edges(empty, "references"));
        var parents = Edges(branches, "parent");
        Assert.Equal([Pair("db [A]", "server [A]"), Pair("db [else]", "server [else]")], parents);
        Assert.Equal([Pair("api", "db [A]"), Pair("api", "db [else]")], Edges(branches, "references"));
        // Nothing reads the branches the symbols rule out, nor every branch of an undecided group.
        var every = new AppHost();
        Reading.Evaluate(
            every,
            "AppHost.cs",
            "var builder = DistributedApplication.CreateBuilder(args);\n#if A\nbuilder.AddRedis(\"a\");\n#elif B\nbuilder.AddRedis(\"a\");\n#else\nbuilder.AddRedis(\"a\");\n#endif\n");
        Assert.Equal(["a [A]", "a [B]", "a [else]"], every.Resources.Keys);
    }

    [Fact]
    public void ABranchResourceIsKeyedByItsOwnTestWhateverItsSiblings()
    {
        static List<(string Key, string? Condition)> Keys(string source)
        {
            var app = new AppHost();
            Reading.Evaluate(app, "AppHost.cs", $"var builder = DistributedApplication.CreateBuilder(args);\n{source}");
            return [.. app.Resources.Select(entry => (entry.Key, entry.Value.Condition))];
        }

        var before = Keys(
            "#if UsePostgreSQL\nvar dbserver = builder.AddAzurePostgresFlexibleServer(\"dbserver\");\nvar db = dbserver.AddDatabase(\"Db\");\n#elif UseSqlServer\nvar dbserver = builder.AddAzureSqlServer(\"dbserver\");\nvar db = dbserver.AddDatabase(\"Db\");\n#else\nvar db = builder.AddSqlite(\"Db\");\n#endif\n");
        Assert.Equal(
            [
                ("Db [UsePostgreSQL]", "UsePostgreSQL"),
                ("Db [UseSqlServer]", "!UsePostgreSQL && UseSqlServer"),
                ("Db [else]", "!UsePostgreSQL && !UseSqlServer"),
                ("dbserver [UsePostgreSQL]", "UsePostgreSQL"),
                ("dbserver [UseSqlServer]", "!UsePostgreSQL && UseSqlServer"),
            ],
            before);
        // Deleting the first branch leaves the survivors' keys alone, dbserver's included though no branch shares its
        // name now; only their full conditions change.
        var after = Keys(
            "#if UseSqlServer\nvar dbserver = builder.AddAzureSqlServer(\"dbserver\");\nvar db = dbserver.AddDatabase(\"Db\");\n#else\nvar db = builder.AddSqlite(\"Db\");\n#endif\n");
        Assert.Equal(
            [
                ("Db [UseSqlServer]", "UseSqlServer"),
                ("Db [else]", "!UseSqlServer"),
                ("dbserver [UseSqlServer]", "UseSqlServer"),
            ],
            after);
        // A nested branch's key leads with its enclosing branches' tests.
        var nested = Keys(
            "#if Cloud\n#if UseRedis\nbuilder.AddRedis(\"cache\");\n#else\nbuilder.AddGarnet(\"cache\");\n#endif\n#endif\n#if Fast\n#else\nbuilder.AddGarnet(\"cache\");\n#endif\n");
        Assert.Equal(
            [
                ("cache [Cloud / UseRedis]", "Cloud && UseRedis"),
                ("cache [Cloud / else]", "Cloud && !UseRedis"),
                ("cache [else]", "!Fast"),
            ],
            nested);
        // Two `#else`s of different groups that add the same name are told apart by the later one's full condition.
        var colliding = Keys("#if A\n#else\nbuilder.AddRedis(\"cache\");\n#endif\n#if B\n#else\nbuilder.AddGarnet(\"cache\");\n#endif\n");
        Assert.Equal([("cache [else: !B]", "!B"), ("cache [else]", "!A")], colliding);
    }

    [Fact]
    public void ConstantsAreReadWithTheirProjectsSymbols()
    {
        var names = "static class Names {\n#if !Cloud\n    public const string Cache = \"local\";\n#else\n    public const string Cache = \"cloud\";\n#endif\n}\n";
        var app = Reading.Host(new Dictionary<string, string>
        {
            ["AppHost/AppHost.csproj"] = Reading.AppHostProject("<PropertyGroup><DefineConstants>Cloud</DefineConstants></PropertyGroup>"),
            ["AppHost/Names.cs"] = names,
            ["AppHost/AppHost.cs"] = "var builder = DistributedApplication.CreateBuilder(args);\nbuilder.AddRedis(Names.Cache);\n",
        });
        Assert.Equal(["cloud"], app.Resources.Keys);
    }

    /// <summary>
    /// Which of <paramref name="symbols"/> the AppHost in <paramref name="files"/> (beside <c>src/AppHost/AppHost.cs</c>)
    /// has defined: what it adds under an <c>#if</c> of one it defines is unconditional.
    /// </summary>
    private static List<string> Defined(Dictionary<string, string> files, params string[] symbols)
    {
        files["src/AppHost/AppHost.cs"] = "var builder = DistributedApplication.CreateBuilder(args);\n"
            + string.Concat(symbols.Select(symbol => $"#if {symbol}\nbuilder.AddRedis(\"{symbol}\");\n#endif\n"));
        var app = Reading.Host(files);
        return [.. symbols.Where(symbol => app.Resources.TryGetValue(symbol, out var resource) && resource.Condition is null)];
    }

    [Fact]
    public void DefineConstantsAreReadFromUnconditionedPropertyGroups()
    {
        var props = """
            <Project>
                  <Import Project="$([MSBuild]::GetPathOfFileAbove('Directory.Build.props', '$(MSBuildThisFileDirectory)../'))" />
                  <PropertyGroup><DefineConstants>Replacing</DefineConstants></PropertyGroup>
                  <PropertyGroup Label="Build">
                    <DefineConstants>$(DefineConstants);First;Second</DefineConstants>
                    <DefineConstants Condition="'$(X)' == 'y'">$(DefineConstants);Conditioned</DefineConstants>
                  </PropertyGroup>
                  <PropertyGroup Condition="'$(Configuration)' == 'Release'"><DefineConstants>Release</DefineConstants></PropertyGroup>
                  <!-- <PropertyGroup><DefineConstants>Commented</DefineConstants></PropertyGroup> -->
                </Project>
            """;
        var project = "<Project Sdk=\"Aspire.AppHost.Sdk/13.0.0\"><PropertyGroup><DefineConstants>$(DefineConstants),Third</DefineConstants></PropertyGroup>"
            + "<Choose><When Condition=\"'$(X)' == 'y'\"><PropertyGroup><DefineConstants>$(DefineConstants);Chosen</DefineConstants></PropertyGroup></When></Choose>"
            + "<Target Name=\"T\"><PropertyGroup><DefineConstants>$(DefineConstants);Targeted</DefineConstants></PropertyGroup></Target>"
            + "<Target Name=\"BeforeBuild\" /><PropertyGroup><DefineConstants>$(DefineConstants);Fourth</DefineConstants></PropertyGroup></Project>";
        string[] symbols = ["Gone", "Replacing", "First", "Second", "Third", "Fourth", "Conditioned", "Release", "Commented", "Chosen", "Targeted"];
        // The outer props file, which the nearer one imports first, is replaced by it.
        Assert.Equal(
            ["Replacing", "First", "Second", "Third", "Fourth"],
            Defined(
                new()
                {
                    ["Directory.Build.props"] = "<Project><PropertyGroup><DefineConstants>Gone</DefineConstants></PropertyGroup></Project>",
                    ["src/Directory.Build.props"] = props,
                    ["src/AppHost/AppHost.csproj"] = project,
                },
                symbols));
        // An empty `<DefineConstants />` clears them.
        Assert.Empty(Defined(
            new()
            {
                ["src/Directory.Build.props"] = props,
                ["src/AppHost/AppHost.csproj"] = Reading.AppHostProject("<PropertyGroup><DefineConstants /></PropertyGroup>"),
            },
            symbols));
        // MSBuild imports the nearest one, and the one above it only when that imports it, unconditionally.
        Dictionary<string, string> Nested(string nested) => new()
        {
            ["Directory.Build.props"] = "<Project><PropertyGroup><DefineConstants>Outer</DefineConstants></PropertyGroup></Project>",
            ["src/Directory.Build.props"] = nested,
            ["src/AppHost/AppHost.csproj"] = Reading.AppHostProject(),
        };
        Assert.Empty(Defined(Nested("<Project />"), "Outer"));
        Assert.Equal(
            ["Outer"],
            Defined(
                Nested("<Project><Import Project=\"$([MSBuild]::GetPathOfFileAbove('Directory.Build.props', '$(MSBuildThisFileDirectory)../'))\" /></Project>"),
                "Outer"));
        Assert.Empty(Defined(Nested("<Project><Import Project=\"../Directory.Build.props\" Condition=\"false\" /></Project>"), "Outer"));
    }

    [Fact]
    public void BuilderCallsInLambdasAreReadOrReported()
    {
        var app = App("""

                var builder = DistributedApplication.CreateBuilder(args);
                var names = new[] { "orders", "billing" };
                var queues = names.Select(name => builder.AddRabbitMQ(name)).ToList();
                builder.AddProject<Projects.Shop_Api>("api")
                    .RunAsContainer(container => container.WithLifetime(ContainerLifetime.Persistent))
                    .WithReference(queues[0]);
                builder.Eventing.Subscribe<BeforeStartEvent>((e, token) =>
                {
                    builder.AddRedis("late-cache");
                    builder.AddContainer(e.Name, "busybox");
                    return Task.CompletedTask;
                });
                var mode = Environment.GetEnvironmentVariable("MODE");
                var store = mode switch
                {
                    "cloud" => builder.AddAzureStorage("cloud-store"),
                    _ => builder.AddContainer("disk-store", "busybox"),
                };
                var picked = Pick("cloud") switch { "cloud" => builder.AddRedis("picked"), _ => builder.AddRedis("not-picked") };
                if (builder.AddRedis("tested") is var tested && tested is not null) { }
                if (settings.AddResourceName == ".AddRedis(") { }
                var keyed = names.ToDictionary(elementSelector: (string name) => builder.AddKafka(name + "-topic"), keySelector: name => name);
                builder.AddProject<Projects.Shop_Api>("reader").WithReference(keyed["orders"]);
                var guarded = mode switch
                {
                    "a" when builder.AddRedis("guard") is not null => builder.AddRedis("guarded"),
                    "b" => builder.AddService<Projects.Shop_Api, Settings>("generic"),
                    _ => builder.AddRedis("fallback"),
                };
                var settled = "c" switch { "a" => builder.AddRedis("not-settled"), _ => builder.AddRedis("settled") };
                builder.AddResource(new CustomResource(name: GetName(), connectionString: "Host=localhost"));

                static string Pick(string name) => name;
            """);
        // A lambda `Select` runs for each element is read for each, unconditionally; a callback, once and conditionally.
        Assert.False(app.Resources["orders"].Conditional);
        Assert.False(app.Resources["billing"].Conditional);
        Assert.True(app.Resources["late-cache"].Conditional);
        // A switch on what isn't known is each arm, conditionally; on a constant, the arm it matches.
        Assert.True(app.Resources["cloud-store"].Conditional);
        Assert.True(app.Resources["disk-store"].Conditional);
        Assert.False(app.Resources["picked"].Conditional);
        Assert.False(app.Resources.ContainsKey("not-picked"));
        Assert.Contains(Pair("api", "orders"), Edges(app, "references"));
        Assert.DoesNotContain(Pair("api", "billing"), Edges(app, "references"));
        // Named selectors are assigned by name; a discard arm on a known value is that arm only; a generic call's type
        // arguments don't split an arm.
        Assert.Equal([Pair("reader", "orders-topic")], Edges(app, "references").Where(edge => edge.From == "reader"));
        Assert.False(app.Resources["settled"].Conditional);
        Assert.False(app.Resources.ContainsKey("not-settled"));
        foreach (var name in new[] { "guarded", "generic", "fallback" })
        {
            Assert.True(app.Resources.ContainsKey(name), name);
        }

        Assert.False(app.Resources.ContainsKey("Host=localhost"));
        // Nothing is skipped silently: a name a lambda's parameter gives, and a call in an expression the reader doesn't
        // follow, are unresolved.
        var messages = Messages(app);
        Assert.Contains(messages, message => message.StartsWith("AddContainer: the resource's name `e.Name`", StringComparison.Ordinal));
        static string Unread(string name) => $"{name}: called in an expression that isn't read statically, so what it adds isn't drawn";
        // The pattern match, and the guard; not a property or a string that looks like one.
        Assert.Equal(2, messages.Count(message => message == Unread("AddRedis")));
        Assert.DoesNotContain(messages, message => message.StartsWith("AddResourceName", StringComparison.Ordinal));
        Assert.Contains(messages, message => message.StartsWith("AddResource: the resource's name", StringComparison.Ordinal));
    }

    [Fact]
    public void CatalogsCollectionsAndCapturedVariables()
    {
        var app = App("""

                var builder = DistributedApplication.CreateBuilder(args);
                var names = new[] { "orders", "billing" };
                var reversed = names.Reverse().Select(name => builder.AddRabbitMQ(name)).ToArray();
                builder.AddProject<Projects.Shop_Api>("consumer").WithReference(reversed[0]);
                var ordered = Enum.GetValues<Valued>().Select(v => builder.AddRedis("valued")).ToArray();
                var services = Enum.GetValues<Service>().ToDictionary(s => s, s => builder.AddProject<Projects.Shop_Api>(s.Name));
                var fronts = services.Select(entry => builder.AddNpmApp(entry.Key.Name + "-web", "../web").WithReference(entry.Value)).ToList();
                var cache = builder.AddRedis("old");
                new[] { "new" }.ToList().ForEach(name => { cache = builder.AddRedis(name); });
                builder.AddProject<Projects.Shop_Api>("cached").WithReference(cache);
                var picked = builder.AddRedis("tested-ternary") is not null ? 1 : 2;
                var generic = names.ToDictionary(n => n, n => builder.AddService<Projects.Shop_Api, Settings>(n + "-svc"));
                var Service = GetRuntimeServices();
                builder.AddRedis(Service.Api.Name);

                enum Service { Api, Worker }
                enum Valued { Worker = 10, Api = 0 }
                static class Catalog
                {
                    extension(Service service)
                    {
                        internal System.String Name => service.Entry.Name;
                        private (Dictionary<string, bool> Flags, string Name) Entry => service switch
                        {
                            Service.Api => (new(), "api"),
                            _ => (new(), "worker"),
                        };
                    }
                }
            """);
        var references = Edges(app, "references");
        // A reordered collection's positions aren't known: each element may be the first.
        Assert.Contains(Pair("consumer", "orders"), references);
        Assert.Contains(Pair("consumer", "billing"), references);
        Assert.Equal("broker", app.Resources["orders"].Kind);
        // A dictionary's entries have its keys and values; a qualified return type and a generic tuple element are read.
        foreach (var (front, service) in new[] { ("api-web", "api"), ("worker-web", "worker") })
        {
            Assert.Contains(Pair(front, service), references);
        }

        // A lambda assigns a captured variable; a ternary's test and a generic call's arguments are read.
        Assert.Contains(Pair("cached", "new"), references);
        Assert.DoesNotContain(Pair("cached", "old"), references);
        Assert.True(app.Resources.ContainsKey("orders-svc"));
        Assert.True(app.Resources.ContainsKey("billing-svc"));
        var messages = Messages(app);
        Assert.Contains(messages, message => message.StartsWith("AddRedis: called in an expression", StringComparison.Ordinal));
        // An enum with explicit values isn't enumerated (its lambda is read once, conditionally), and a variable hides an
        // enum of its name.
        Assert.True(app.Resources["valued"].Conditional);
        Assert.Contains(messages, message => message.Contains("`Service.Api.Name`", StringComparison.Ordinal));
        // What follows a block-bodied lambda in its statement is reported on the statement's line.
        var lines = new AppHost();
        Reading.Evaluate(
            lines,
            "AppHost.cs",
            "var builder = DistributedApplication.CreateBuilder(args);\nbuilder.Configure(c =>\n{\n    c.Run();\n}, builder.AddRedis(\"x\") is null);\n");
        Assert.Equal([2, 2], lines.Unresolved.Select(item => item.Line));
    }

    [Fact]
    public void AMethodThatCreatesABuilderRunsUnlessAnotherCallsIt()
    {
        var initialize = """

                    public async Task InitializeAsync()
                    {
                        var builder = DistributedApplication.CreateBuilder(new DistributedApplicationOptions());
                        _cache = builder.AddRedis("cache");
                        builder.AddProject<Projects.Shop_Api>("api").WithReference(_cache);
                        if (Publish())
                        {
                            Optional();
                        }
                    }
            """;
        var optional = """

                    private void Optional()
                    {
                        var builder = global::Aspire.Hosting.DistributedApplication.CreateBuilder();
                        builder.AddContainer("optional", "shop/optional");
                    }
            """;
        // Whichever is declared first, the one called under a condition runs only there, so what it adds stays conditional.
        foreach (var (first, second) in new[] { (initialize, optional), (optional, initialize) })
        {
            var app = App($"public class Fixture\n{{\n    private IResourceBuilder<RedisResource> _cache;\n{first}\n{second}\n}}\n");
            Assert.Equal(["api", "cache", "optional"], app.Resources.Keys);
            Assert.Equal([Pair("api", "cache")], Edges(app, "references"));
            Assert.True(app.Resources["optional"].Conditional);
            Assert.False(app.Resources["cache"].Conditional);
        }
    }

    [Fact]
    public void ConstFieldsNameResources()
    {
        var shared = """

                namespace Shop.Shared
                {
                    public static class Services
                    {
                        private const string Prefix = "shop";
                        public const string Api = Prefix + "-api", Database = Prefix + "db";
                        public const string Cache = Names.Cache;
                        public static class Queues { public const string Orders = "orders"; }
                    }
                    internal static class Names { internal const string Cache = "cache"; }
                    internal static class Other { internal const string Api = "other-api"; }
                    public static class Outer
                    {
                        public const string Prefix = "outer";
                        // Declared before the `Prefix` it names, which isn't `Outer.Prefix`.
                        public static class Nested { public const string Api = Prefix + "-api"; public const string Prefix = "inner"; }
                    }
                }
                namespace Other.Shop.Shared
                {
                    public static class Services { public const string Cache = "elsewhere"; }
                }
            """;
        var app = Reading.Host(new Dictionary<string, string>
        {
            ["src/Shop.Shared/Shop.Shared.csproj"] = "<Project Sdk=\"Microsoft.NET.Sdk\" />",
            ["src/Shop.Shared/Services.cs"] = shared,
            ["src/Shop.AppHost/Shop.AppHost.csproj"] = SharedReference,
            ["src/Shop.AppHost/AppHost.cs"] = """

                using static Shop.Shared.Services;
                var builder = DistributedApplication.CreateBuilder(args);
                var db = builder.AddPostgres("pg").AddDatabase(Database);
                builder.AddRedis(global::Shop.Shared.Services.Cache);
                builder.AddRabbitMQ(Services.Queues.Orders);
                builder.AddProject<Projects.Shop_Api>(Services.Api).WithReference(db);
                // `using static` imports the class's own constants, not a nested class's.
                builder.AddContainer(Orders, "image");
                builder.AddContainer(global::Shop.Shared.Outer.Nested.Api, "image");
                // Two fields with different values: `global::` names one.
                builder.AddContainer(Shop.Shared.Services.Cache, "image");
            """,
        });
        Assert.Equal(["cache", "inner-api", "orders", "pg", "shop-api", "shopdb"], app.Resources.Keys);
        Assert.Equal([Pair("shop-api", "shopdb")], Edges(app, "references"));
        Assert.Equal(2, app.Unresolved.Count);
        Assert.Contains("`Orders`", app.Unresolved[0].Message, StringComparison.Ordinal);
        Assert.Contains("`Shop.Shared.Services.Cache`", app.Unresolved[1].Message, StringComparison.Ordinal);
    }

    /// <summary>An AppHost project that references <c>src/Shop.Shared</c>, a project that isn't a resource.</summary>
    private static readonly string SharedReference = Reading.AppHostProject(
        "<ItemGroup><ProjectReference Include=\"..\\Shop.Shared\\Shop.Shared.csproj\" IsAspireProjectResource=\"false\" /></ItemGroup>");

    [Fact]
    public void AProgramsOwnConstFieldsNameResources()
    {
        var source = """

                namespace Shop.AppHost;

                public static class Program
                {
                    private const string Api = "api", Cache = Api + "-cache";

                    public static void Main(string[] args)
                    {
                        var builder = DistributedApplication.CreateBuilder(args);
                        builder.AddRedis(Cache);
                        builder.AddProject<Projects.Shop_Api>(Api);
                    }
                }
            """;
        var app = Reading.Host(new Dictionary<string, string>
        {
            ["src/Shop.AppHost/Shop.AppHost.csproj"] = Reading.AppHostProject(),
            ["src/Shop.AppHost/AppHost.cs"] = source,
        });
        Assert.Equal(["api", "api-cache"], app.Resources.Keys);
        Assert.Empty(app.Unresolved);
    }

    [Fact]
    public void TestProjectsAreRecognizedByTheirProjectFilesAndDirectories()
    {
        foreach (var project in new[]
        {
            "<Project Sdk=\"Microsoft.NET.Sdk\"><PropertyGroup><IsTestProject> true </IsTestProject></PropertyGroup></Project>",
            "<Project Sdk=\"MSTest.Sdk/3.6.0\"></Project>",
            "<Project><Sdk Name=\"MSTest.Sdk\" Version=\"3.6.0\" /></Project>",
            "<Project><ItemGroup><PackageReference Include=\"Microsoft.NET.Test.Sdk\" Version=\"17.0.0\" /></ItemGroup></Project>",
            "<Project><ItemGroup><PackageReference Version=\"2.9.0\" Include=\"xunit\" /></ItemGroup></Project>",
            "<Project><ItemGroup><PackageReference Include=\"NUnit\" /></ItemGroup></Project>",
        })
        {
            Assert.True(SkippedAsATest(new() { ["Shop.AppHost/Shop.AppHost.csproj"] = project, ["Shop.AppHost/AppHost.cs"] = Declaring }), project);
        }

        foreach (var project in new[]
        {
            "<Project Sdk=\"Aspire.AppHost.Sdk/13.0.0\"><PropertyGroup><IsTestProject>false</IsTestProject></PropertyGroup></Project>",
            "<Project><ItemGroup><PackageReference Include=\"xunit.analyzers.helpers\" /><ProjectReference Include=\"..\\Tests\\Tests.csproj\" /></ItemGroup></Project>",
            "<Project><!-- <PropertyGroup><IsTestProject>true</IsTestProject></PropertyGroup> --><ItemGroup><!--<PackageReference Include=\"xunit\" />--></ItemGroup></Project>",
        })
        {
            Assert.False(SkippedAsATest(new() { ["Shop.AppHost/Shop.AppHost.csproj"] = project, ["Shop.AppHost/AppHost.cs"] = Declaring }), project);
        }

        foreach (var file in new[]
        {
            "tests/Fixture.cs",
            "src/test/AppHost.cs",
            "src/Shop.AppHost.UnitTests/Fixture.cs",
            "Shop.Tests/X.cs",
        })
        {
            Assert.True(SkippedAsATest(new() { [file] = Declaring }), file);
        }

        foreach (var file in new[]
        {
            "src/Shop.AppHost/AppHost.cs",
            "tests.cs",
            "src/Contests/AppHost.cs",
            "src/LatestTests/AppHost.cs",
        })
        {
            Assert.False(SkippedAsATest(new() { [file] = Declaring }), file);
        }
    }

    [Fact]
    public void AGlobsQuestionMarkIsOneCharacterOutsideTheBasicPlane()
    {
        // `😀` is one character, two UTF-16 code units: `?` matches it whole, and two `?`s don't split it.
        var files = new Dictionary<string, string> { ["\U0001F600.cs"] = Declaring };
        Assert.Single(Reading.Hosts(files, include: ["?.cs"]));
        Assert.Empty(Reading.Hosts(files, include: ["??.cs"]));
        Assert.Single(Reading.Hosts(files, include: ["*?.cs"]));
    }

    /// <summary>Source that declares an AppHost.</summary>
    private const string Declaring = "var builder = DistributedApplication.CreateBuilder(args);\nbuilder.AddRedis(\"cache\");\n";

    /// <summary>Whether the AppHost in <paramref name="files"/> is read only when test projects are.</summary>
    private static bool SkippedAsATest(Dictionary<string, string> files)
    {
        Assert.Single(Reading.Hosts(files, tests: true));
        return Reading.Hosts(files).Count == 0;
    }

    [Fact]
    public void HelpersInOtherFilesAreReadInTheirOwnScope()
    {
        var helpers = """

                namespace Shop.AppHost.Resources;

                public static class Backend
                {
                    private const string Cache = "backend";
                    private const string Bus = "bus";

                    public static IResourceBuilder<RedisResource> AddBackend(this IDistributedApplicationBuilder builder, string name = Cache)
                        => builder.AddRedis(name);

                    public static IResourceBuilder<RabbitMQServerResource> AddBus(this IDistributedApplicationBuilder builder)
                        => builder.AddRabbitMQ(Bus);

                    extension<T>(IResourceBuilder<T> resource) where T : IResourceWithEnvironment
                    {
                        public IResourceBuilder<T> WithBus(IResourceBuilder<RabbitMQServerResource> bus) => resource.WithReference(bus);
                    }
                }
            """;
        var source = """

                var builder = DistributedApplication.CreateBuilder(args);
                // The caller's variables aren't the helper's.
                var Cache = "frontend";
                var Bus = "not-the-bus";
                var bus = builder.AddBus();
                builder.AddBackend();
                builder.AddProject<Projects.Shop_Api>("api").WithBus(bus);
            """;
        var app = Reading.Host(new Dictionary<string, string>
        {
            ["src/Shop.AppHost/Shop.AppHost.csproj"] = Reading.AppHostProject(),
            ["src/Shop.AppHost/Resources/Backend.cs"] = helpers,
            ["src/Shop.AppHost/AppHost.cs"] = source,
        });
        Assert.Equal(["api", "backend", "bus"], app.Resources.Keys);
        Assert.Equal("src/Shop.AppHost/Resources/Backend.cs", app.Resources["backend"].File);
        // A generic extension block's members extend its receiver.
        Assert.Equal([Pair("api", "bus")], Edges(app, "references"));
        Assert.Empty(app.Unresolved);
    }

    [Fact]
    public void ThisCallsAndVariablesNamedLikeTypes()
    {
        var shared = "namespace Shop.Shared { public static class Services { public const string Cache = \"cache\"; } }";
        var app = Reading.Host(new Dictionary<string, string>
        {
            ["src/Shop.Shared/Shop.Shared.csproj"] = "<Project Sdk=\"Microsoft.NET.Sdk\" />",
            ["src/Shop.Shared/Services.cs"] = shared,
            ["src/Shop.AppHost/Shop.AppHost.csproj"] = SharedReference,
            ["src/Shop.AppHost/Fixture.cs"] = """

                public class Fixture
                {
                    public void Initialize()
                    {
                        var builder = DistributedApplication.CreateBuilder();
                        builder.AddRedis(Services.Cache);
                        if (Publish())
                        {
                            this.Optional(builder);
                        }
                        // A variable hides the type its name shares: its `Cache` is computed.
                        var Services = GetRuntimeNames();
                        builder.AddRedis(Services.Cache);
                    }

                    private void Optional(IDistributedApplicationBuilder builder)
                    {
                        var other = DistributedApplication.CreateBuilder();
                        builder.AddContainer("optional", "shop/optional");
                    }
                }
            """,
        });
        Assert.Equal(["cache", "optional"], app.Resources.Keys);
        Assert.True(app.Resources["optional"].Conditional);
        var unresolved = Assert.Single(app.Unresolved);
        Assert.Contains("`Services.Cache`", unresolved.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void ConstantsNameWhatTheirFilesImport()
    {
        var prefixes = "namespace Shop.Shared; public static class Prefixes { public const string Prefix = \"shop\"; }";
        var services = "using static Shop.Shared.Prefixes;\nnamespace Shop.Names; public static class Services { public const string Api = Prefix + \"-api\"; }";
        var app = Reading.Host(new Dictionary<string, string>
        {
            ["AppHost.csproj"] = Reading.AppHostProject(),
            ["Shared/Prefixes.cs"] = prefixes,
            ["Names/Services.cs"] = services,
            ["AppHost.cs"] = "using Shop.Names;\nvar builder = DistributedApplication.CreateBuilder(args);\nbuilder.AddRedis(Services.Api);\n",
        });
        Assert.Equal(["shop-api"], app.Resources.Keys);
    }

    [Fact]
    public void LoopsExpressionBodiedGenericsAndGenericParameters()
    {
        // Each loop's variable is its own: a second loop of the same name, under a condition, sees only its collection.
        var loops = App("""

            var builder = DistributedApplication.CreateBuilder(args);
            var a = builder.AddRedis("a");
            var b = builder.AddRedis("b");
            var api = builder.AddProject<Projects.Api>("api");
            var worker = builder.AddProject<Projects.Worker>("worker");
            if (args.Length > 0)
            {
                foreach (var item in new[] { a })
                {
                    api.WithReference(item);
                }
                foreach (var item in new[] { b })
                    worker.WithReference(item);
            }
            builder.Build().Run();

            """);
        Assert.Equal([Pair("api", "a"), Pair("worker", "b")], Edges(loops, "references"));

        // An expression-bodied generic helper with a `new()` constraint returns its object; a positional record's
        // parameters with generic types (`Func<string, string>`) are one property each.
        var helpers = App("""

            var builder = DistributedApplication.CreateBuilder(args);
            var services = Make<Projects.Api>(builder);
            builder.AddContainer("web", "web").WithReference(services.Api);
            builder.Build().Run();

            static Services Make<T>(IDistributedApplicationBuilder builder) where T : IProjectMetadata, new() => new Services(
                s => s, builder.AddProject<T>("api"), builder.AddProject<Projects.Identity>("identity"));

            record Services(Func<string, string> Format, IResourceBuilder<ProjectResource> Api, IResourceBuilder<ProjectResource> Identity);

            """);
        Assert.Equal([Pair("web", "api")], Edges(helpers, "references"));
    }

    [Fact]
    public void StaticReadonlyStringFieldsNameResources()
    {
        var shared = """

                namespace Shop.Shared;

                public static class Names
                {
                    private static readonly string Prefix = "shop-";
                    public static readonly string Cache = Prefix + "cache", Broker = Prefix + "bus";
                    internal readonly static System.String Queue = Services.Orders;
                    public static readonly TimeSpan Timeout = TimeSpan.FromSeconds(30);
                    public static readonly string Computed = Environment.GetEnvironmentVariable("NAME");
                    public readonly string Instance = "instance";
                    public static string Mutable = "mutable";
                    [Obsolete("Use Cache")] public static readonly string Legacy = "legacy", Old = Legacy + "-old";
                    public static readonly string Unused, Store = "store";
                    // C# initializes these in order: `Early` reads `Late` while it is still null.
                    public static readonly string Early = Late + "-early";
                    public static readonly string Late = "late";
                    public static readonly string Itself = Names.Itself + "-again";
                }
                public static class Attributed { [Obsolete] public const string Api = "api"; }
                public static class Services { public const string Orders = "orders"; }
            """;
        var app = Reading.Host(new Dictionary<string, string>
        {
            ["src/Shop.Shared/Shop.Shared.csproj"] = "<Project Sdk=\"Microsoft.NET.Sdk\" />",
            ["src/Shop.Shared/Names.cs"] = shared,
            ["src/Shop.AppHost/Shop.AppHost.csproj"] = SharedReference,
            ["src/Shop.AppHost/AppHost.cs"] = """

                using Shop.Shared;
                var builder = DistributedApplication.CreateBuilder(args);
                builder.AddRedis(Names.Cache);
                builder.AddRabbitMQ(Names.Broker).AddQueue(Names.Queue);
                builder.AddContainer(Names.Computed, "image");
                builder.AddContainer(Names.Instance, "image");
                builder.AddContainer(Names.Mutable, "image");
                builder.AddContainer(Names.Old, "image");
                builder.AddContainer(Names.Store, "image");
                builder.AddContainer(Attributed.Api, "image");
                builder.AddContainer(Names.Late, "image");
                builder.AddContainer(Names.Early, "image");
                builder.AddContainer(Names.Itself, "image");
            """,
        });
        Assert.Equal(["api", "late", "legacy-old", "orders", "shop-bus", "shop-cache", "store"], app.Resources.Keys);
        // Computed at run time, an instance field, a field that isn't readonly, one that reads a field C# hasn't
        // initialized yet (or itself): none is a constant name.
        var unresolved = Messages(app);
        Assert.Equal(5, unresolved.Count);
        foreach (var name in new[] { "Names.Computed", "Names.Instance", "Names.Mutable", "Names.Early", "Names.Itself" })
        {
            Assert.Contains(unresolved, message => message.Contains(name, StringComparison.Ordinal));
        }
    }

    [Fact]
    public void AVariableNamedNullIsNotTheLiteral()
    {
        var app = App("""

                var builder = DistributedApplication.CreateBuilder(args);
                var services = builder.AddContainer("services", "shop/services");
                var @null = builder.AddRedis("cache");
                @null.WithParentRelationship(services);
            """);
        Assert.Equal([Pair("cache", "services")], Edges(app, "parent"));
        Assert.Empty(app.Unresolved);
    }
}
