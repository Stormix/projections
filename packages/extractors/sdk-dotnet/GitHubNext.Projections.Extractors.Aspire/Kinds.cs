namespace GitHubNext.Projections.Extractors.Aspire;

/// <summary>
/// What kind of resource each <c>Add*</c> method adds: Aspire's integrations' methods by name and suffix
/// (<see cref="Aspire"/>), and the methods a team defines (<see cref="Define"/>), which come first. An integration the
/// table doesn't name is a <c>resource</c>, with its method in <c>data.method</c>, rather than a guess.
/// </summary>
public sealed class Kinds : IEquatable<Kinds>
{
    private static readonly string[] Projects = ["AddProject", "AddCSharpApp", "AddAzureFunctionsProject"];
    private static readonly string[] Containers = ["AddContainer", "AddDockerfile"];
    private static readonly string[] Executables = ["AddExecutable", "AddDotnetTool", "AddDotnetCliTool"];
    private static readonly string[] Parameters = ["AddParameter", "AddParameterFromConfiguration"];

    private static readonly string[] DatabaseServers =
    [
        "AddPostgres", "AddSqlServer", "AddMySql", "AddMongoDB", "AddOracle", "AddAzurePostgresFlexibleServer", "AddAzureSqlServer",
        "AddAzureCosmosDB", "AddMilvus", "AddQdrant", "AddElasticsearch", "AddRavenDB", "AddSurrealServer", "AddMariaDB",
        "AddCouchDB", "AddKurrentDB", "AddEventStore",
    ];

    /// <summary>A database that is a file rather than a server's (SQLite's).</summary>
    private static readonly string[] Databases = ["AddSqlite"];

    private static readonly string[] Caches = ["AddRedis", "AddGarnet", "AddValkey", "AddAzureRedis", "AddAzureManagedRedis", "AddMemcached"];

    private static readonly string[] Brokers =
    [
        "AddRabbitMQ", "AddKafka", "AddNats", "AddAzureServiceBus", "AddAzureEventHubs", "AddActiveMQ", "AddLavinMQ",
    ];

    private static readonly string[] Storage =
    [
        "AddAzureStorage", "AddBlobs", "AddTables", "AddQueues", "AddDataLake", "AddBlobContainer", "AddQueue",
        "AddMinioContainer", "AddSeaweedFS",
    ];

    /// <summary>The prefixes of the methods that configure a resource and return the same resource's builder.</summary>
    private static readonly string[] Configuring = ["With", "Wait", "Run", "Publish", "As", "Exclude", "Disable", "On", "Configure"];

    private readonly SortedDictionary<string, string> _defined = new(GitHubNext.Projections.Extractor.ByteOrder.Instance);

    /// <summary>Aspire's own and its community toolkit's integrations, as the built-in reads them.</summary>
    public static Kinds Aspire() => new();

    /// <summary>
    /// Says <paramref name="method"/> adds a resource of <paramref name="kind"/> (<c>AddAcmeQueue</c> adds a
    /// <c>broker</c>), in place of what its name says. Only the resource's kind changes: what the method's arguments
    /// mean, and what is redacted, still follows its name.
    /// </summary>
    /// <param name="method">The <c>Add*</c> method.</param>
    /// <param name="kind">The entity kind of the resource it adds.</param>
    /// <returns>These kinds, to define more.</returns>
    public Kinds Define(string method, string kind)
    {
        ArgumentNullException.ThrowIfNull(method);
        ArgumentNullException.ThrowIfNull(kind);
        _defined[method] = kind;
        return this;
    }

    /// <summary>The entity kind of a resource <paramref name="method"/> adds: the kind defined for it, else what its name says.</summary>
    /// <param name="method">The <c>Add*</c> method.</param>
    public string Kind(string method)
    {
        ArgumentNullException.ThrowIfNull(method);
        return _defined.TryGetValue(method, out var kind) ? kind : Named(method);
    }

    /// <summary>The methods defined, with their kinds, in order of method.</summary>
    public IEnumerable<(string Method, string Kind)> Defined() => _defined.Select(entry => (entry.Key, entry.Value));

    /// <summary>A copy of these kinds, which defining more doesn't change.</summary>
    public Kinds Copy()
    {
        var copy = new Kinds();
        foreach (var (method, kind) in _defined)
        {
            copy._defined[method] = kind;
        }

        return copy;
    }

    /// <inheritdoc/>
    public bool Equals(Kinds? other) => other is not null && _defined.SequenceEqual(other._defined);

    /// <inheritdoc/>
    public override bool Equals(object? obj) => Equals(obj as Kinds);

    /// <inheritdoc/>
    public override int GetHashCode() => _defined.Count;

    /// <summary>
    /// The entity kind of a resource an <c>Add*</c> method adds, from its name alone: what its arguments mean (a
    /// project's path, a parameter's secret) follows it, whatever kind a team defines for the method.
    /// </summary>
    internal static string Named(string method)
    {
        bool Is(string[] list) => list.Contains(method);
        bool Ends(string suffix) => method.EndsWith(suffix, StringComparison.Ordinal);
        if (Is(Projects) || Ends("Project"))
        {
            return "project";
        }
        else if (Is(Containers))
        {
            return "container";
        }
        else if (Is(Executables) || Ends("App"))
        {
            return "executable";
        }
        else if (Is(Parameters))
        {
            return "parameter";
        }
        else if (method == "AddConnectionString")
        {
            return "connection-string";
        }
        else if (method == "AddExternalService")
        {
            return "external-service";
        }
        else if (Is(DatabaseServers))
        {
            return "database-server";
        }
        else if (Is(Databases) || Ends("Database"))
        {
            return "database";
        }
        else if (Is(Caches))
        {
            return "cache";
        }
        else if (Is(Brokers))
        {
            return "broker";
        }
        else if (Is(Storage))
        {
            return "storage";
        }
        else if (Ends("Queue"))
        {
            return "queue";
        }
        else if (Ends("Topic") || Ends("Hub"))
        {
            return "topic";
        }
        else if (Ends("Subscription") || Ends("ConsumerGroup"))
        {
            return "subscription";
        }
        else if (Ends("Environment"))
        {
            return "environment";
        }
        else
        {
            return "resource";
        }
    }

    /// <summary>Whether <paramref name="method"/> adds a resource: <c>Add</c> and a capital.</summary>
    internal static bool Adds(string method) => StartsCapitalized(method, "Add");

    /// <summary>Whether <paramref name="method"/>, called on a resource, configures it and returns the same resource's builder.</summary>
    internal static bool Configures(string method) => Configuring.Any(prefix => StartsCapitalized(method, prefix));

    /// <summary>Whether <paramref name="method"/> is <paramref name="prefix"/> and then an uppercase letter.</summary>
    private static bool StartsCapitalized(string method, string prefix) =>
        method.StartsWith(prefix, StringComparison.Ordinal)
        && Characters.First(method[prefix.Length..]) is { } next
        && Characters.IsUppercase(next);
}
