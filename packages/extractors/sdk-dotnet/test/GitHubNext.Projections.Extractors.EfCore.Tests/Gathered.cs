using System.Reflection;
using GitHubNext.Projections.Extractors.EfCore;

namespace GitHubNext.Projections.Extractors.Tests.EfCore;

/// <summary>
/// EF Core models as the helper reads them: two tables built here, with one of each thing the relational model holds, and
/// the application fixture's database, read from the facts the helper gathered.
/// </summary>
internal static class Gathered
{
    private const BindingFlags Internal = BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static;

    /// <summary>The <c>customers</c> table's ID, without a schema.</summary>
    public const string Customers = "table:[null,\"customers\"]";

    /// <summary>The <c>sales.orders</c> table's ID.</summary>
    public const string Orders = "table:[\"sales\",\"orders\"]";

    /// <summary>
    /// The model. The customers table's key is its primary key when <paramref name="primary"/>, else a unique one, and it
    /// has none unless <paramref name="customersKeyed"/>.
    /// </summary>
    public static SchemaModel Model(bool primary = true, bool customersKeyed = true) => new()
    {
        Tables = [new(Customers, "customers"), new(Orders, "orders", "sales", "Placed orders")],
        Columns =
        [
            new(Customers + ":column:\"Id\"", Customers, "Id", "INTEGER") { ValueGeneration = ["OnAdd"] },
            new(Orders + ":column:\"Id\"", Orders, "Id", "INTEGER") { ValueGeneration = ["OnAdd"] },
            new(Orders + ":column:\"CustomerId\"", Orders, "CustomerId", "INTEGER") { ValueGeneration = ["Never"] },
            new(Orders + ":column:\"Total\"", Orders, "Total", "decimal(18,2)")
            {
                Nullable = true, Precision = 18, Scale = 2, DefaultValue = "0", Comment = "", ValueGeneration = ["Never"],
            },
        ],
        Keys =
        [
            .. customersKeyed ? [new Key(Customers + ":key:\"PK_customers\"", Customers, "PK_customers", primary, ["Id"])] : Array.Empty<Key>(),
            new(Orders + ":key:\"PK_orders\"", Orders, "PK_orders", true, ["Id"]),
        ],
        Indexes =
        [
            new(Orders + ":index:\"IX_orders_CustomerId_Total\"", Orders, "IX_orders_CustomerId_Total", ["CustomerId", "Total"], false)
            {
                Descending = [false, true],
            },
        ],
        CheckConstraints = [new(Orders + ":check:\"CK_orders_total\"", Orders, "CK_orders_total", "Total >= 0")],
        ForeignKeys =
        [
            new(Orders + ":foreign-key:\"FK_orders_customers_CustomerId\"", Orders, "FK_orders_customers_CustomerId", Customers, ["CustomerId"], ["Id"], "Cascade"),
        ],
    };

    /// <summary>Where the test's fixtures are copied.</summary>
    public static string Fixture(string name) => Path.Combine(AppContext.BaseDirectory, "fixtures", name);

    /// <summary>
    /// The EF Core model the .NET helper read from the application fixture's database (<c>fixtures/database.facts.json</c>,
    /// pinned by efcore-schema's native output test), read by the library itself, as <see cref="EfCoreSchema.ReadModel"/>
    /// reads the helper's facts. The format is private, so its reader is internal, and the library gives no assembly its
    /// internals: this reaches the reader by reflection, and the tests use the model's public API alone.
    /// </summary>
    public static SchemaModel Database()
    {
        var library = typeof(SchemaModel).Assembly;
        var kinds = library.GetType("GitHubNext.Projections.Extractors.Dotnet.EfCoreFacts", throwOnError: true)!.GetProperty("Kinds", Internal)!.GetValue(null)!;
        var read = library.GetType("GitHubNext.Projections.Extractors.Dotnet.Facts", throwOnError: true)!.GetMethod("Read", Internal, [typeof(string), kinds.GetType()])!;
        var facts = read.Invoke(null, [File.ReadAllText(Fixture("database.facts.json")), kinds]);
        return (SchemaModel)typeof(SchemaModel).GetMethod("Of", Internal)!.Invoke(null, [facts])!;
    }
}
