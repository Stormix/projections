using System.Text.Json;
using System.Text.Json.Nodes;
using GitHubNext.Projections.Extractor;
using GitHubNext.Projections.Extractors.Dotnet;

namespace GitHubNext.Projections.Extractors.EfCore;

/// <summary>
/// The <c>efcore-schema</c> extractor, decomposed: <see cref="ReadModel"/>, which builds the project and reads the
/// application's EF Core model with the .NET helper, the stages that draw its relational model, and
/// <see cref="Defaults()"/>, which compose them as the built-in does.
/// A team's convention is a stage of its own, added with <see cref="Pipeline{TContext}.Before"/> or
/// <see cref="Pipeline{TContext}.After"/>, or one of these replaced or left out.
/// </summary>
public static class EfCoreSchema
{
    /// <summary>The built-in's ID.</summary>
    public const string Id = "efcore-schema";

    /// <summary>The domain schema it draws.</summary>
    public const string Schema = "database/v0";

    /// <summary>The name of the stage that draws each table.</summary>
    public const string StageTables = "efcore-schema/tables";

    /// <summary>The name of the stage that draws each column, contained by its table.</summary>
    public const string StageColumns = "efcore-schema/columns";

    /// <summary>The name of the stage that draws each primary and unique key, and the columns it covers.</summary>
    public const string StageKeys = "efcore-schema/keys";

    /// <summary>The name of the stage that draws each index, and the columns it covers.</summary>
    public const string StageIndexes = "efcore-schema/indexes";

    /// <summary>The name of the stage that draws each check constraint.</summary>
    public const string StageCheckConstraints = "efcore-schema/check-constraints";

    /// <summary>The name of the stage that draws each foreign key, a relation between two tables.</summary>
    public const string StageForeignKeys = "efcore-schema/foreign-keys";

    /// <summary>The name of the stage that reports what the extraction doesn't represent.</summary>
    public const string StageLimitations = "efcore-schema/limitations";

    /// <summary>What the extraction reads from, and so doesn't represent, in its metadata's limitations.</summary>
    public const string Limitation =
        "Relational IModel, not a live database inspection; views, sequences and provider-specific annotations are not represented.";

    /// <summary>The ID namespaces of the built-in's own items: an extension draws in a namespace of its own.</summary>
    public static IReadOnlyList<string> Reserved { get; } = ["table", "edge"];

    /// <summary>
    /// Draws each table of the model: labelled <c>schema.name</c>, or its name without a schema, and with a schema in
    /// it as its <c>namespace</c>.
    /// </summary>
    public static Stage<SchemaContext> Tables() => new(StageTables, context =>
    {
        foreach (var table in context.Model.Tables)
        {
            var data = new JsonObject
            {
                ["name"] = table.Name,
                ["schema"] = table.Schema,
                ["comment"] = table.Comment,
            };
            if (table.Schema is not null)
            {
                data["namespace"] = table.Schema;
            }
            context.Add(table.Id, "table", table.Schema is null ? table.Name : $"{table.Schema}.{table.Name}", data);
        }
    });

    /// <summary>Draws each column of the model, and its table's <c>contains</c> link to it.</summary>
    public static Stage<SchemaContext> Columns() => new(StageColumns, context =>
    {
        foreach (var column in context.Model.Columns)
        {
            context.Add(column.Id, "column", column.Name, new JsonObject
            {
                // EF Core's store type is already the database's own type name.
                ["type"] = column.StoreType,
                ["databaseType"] = column.StoreType,
                ["nullable"] = column.Nullable,
                ["maxLength"] = column.MaxLength,
                ["precision"] = column.Precision,
                ["scale"] = column.Scale,
                ["unicode"] = column.Unicode,
                ["fixedLength"] = column.FixedLength,
                ["defaultValue"] = column.DefaultValue,
                ["defaultValueSql"] = column.DefaultValueSql,
                ["computedColumnSql"] = column.ComputedColumnSql,
                ["stored"] = column.Stored,
                ["collation"] = column.Collation,
                ["comment"] = column.Comment,
                ["valueGeneration"] = SchemaContext.Strings(column.ValueGeneration),
            });
            context.Link("contains", column.Table, column.Id);
        }
    });

    /// <summary>
    /// Draws each key of the model, a <c>primary-key</c> or <c>unique-key</c>, with its table's <c>constraint</c> link
    /// to it and its <c>key-column</c> links to the columns it covers.
    /// </summary>
    public static Stage<SchemaContext> Keys() => new(StageKeys, context =>
    {
        foreach (var key in context.Model.Keys)
        {
            context.Add(key.Id, key.Primary ? "primary-key" : "unique-key", key.Name, new JsonObject
            {
                ["columns"] = SchemaContext.Strings(key.Columns),
            });
            context.Link("constraint", key.Table, key.Id);
            foreach (var column in key.Columns)
            {
                context.Link("key-column", key.Id, ColumnId(key.Table, column));
            }
        }
    });

    /// <summary>
    /// Draws each index of the model, with its table's <c>index</c> link to it and its <c>index-column</c> links to the
    /// columns it covers.
    /// </summary>
    public static Stage<SchemaContext> Indexes() => new(StageIndexes, context =>
    {
        foreach (var index in context.Model.Indexes)
        {
            context.Add(index.Id, "index", index.Name, new JsonObject
            {
                ["columns"] = SchemaContext.Strings(index.Columns),
                ["unique"] = index.Unique,
                ["filter"] = index.Filter,
                ["descending"] = index.Descending is { } descending ? new JsonArray([.. descending.Select(each => JsonValue.Create(each))]) : null,
            });
            context.Link("index", index.Table, index.Id);
            foreach (var column in index.Columns)
            {
                context.Link("index-column", index.Id, ColumnId(index.Table, column));
            }
        }
    });

    /// <summary>Draws each check constraint of the model, with its table's <c>constraint</c> link to it.</summary>
    public static Stage<SchemaContext> CheckConstraints() => new(StageCheckConstraints, context =>
    {
        foreach (var check in context.Model.CheckConstraints)
        {
            context.Add(check.Id, "check-constraint", check.Name, new JsonObject { ["sql"] = check.Sql });
            context.Link("constraint", check.Table, check.Id);
        }
    });

    /// <summary>Draws each foreign key of the model: a <c>relation</c> from its table to the table it refers to.</summary>
    public static Stage<SchemaContext> ForeignKeys() => new(StageForeignKeys, context =>
    {
        foreach (var foreignKey in context.Model.ForeignKeys)
        {
            context.Graph.Connect(new Relationship
            {
                Id = foreignKey.Id,
                Kind = "relation",
                From = foreignKey.Table,
                To = foreignKey.PrincipalTable,
                Data = new JsonObject
                {
                    ["columns"] = SchemaContext.Strings(foreignKey.Columns),
                    ["principalColumns"] = SchemaContext.Strings(foreignKey.PrincipalColumns),
                    ["onDelete"] = foreignKey.OnDelete,
                    ["name"] = foreignKey.Name,
                },
                Confidence = Confidence.Authoritative,
            });
        }
    });

    /// <summary>Reports <see cref="Limitation"/>.</summary>
    public static Stage<SchemaContext> Limitations() => new(StageLimitations, context => context.Limitations.Add(Limitation));

    /// <summary>
    /// The built-in's stages, in its order: what <c>efcore-schema</c> draws, each made by its factory. None takes options:
    /// the stages draw the model as it is.
    /// </summary>
    public static Pipeline<SchemaContext> Defaults() => new(Tables(), Columns(), Keys(), Indexes(), CheckConstraints(), ForeignKeys(), Limitations());

    /// <summary>
    /// Runs the extractor as a process, with <paramref name="stages"/> (by default <see cref="Defaults()"/>):
    /// <c>return EfCoreSchema.Run(EfCoreSchema.Defaults().After(EfCoreSchema.StageKeys, conventions));</c>. It reads the
    /// model (<see cref="ReadModel"/>), runs the stages over it and writes the extraction. It reports its user-facing
    /// failures with <see cref="global::GitHubNext.Projections.Extractor.Extractor.Fail"/>; any other error's summary is
    /// the SDK's own words.
    /// </summary>
    /// <param name="stages">The stages to run; <see cref="Defaults()"/> when null.</param>
    /// <returns>The process's exit code.</returns>
    public static int Run(Pipeline<SchemaContext>? stages = null) =>
        global::GitHubNext.Projections.Extractor.Extractor.Run(request => Extract(request, stages), keepReceivedJson: true);

    /// <summary>
    /// The extraction of the request's definition, as <see cref="Run"/> writes it: what <paramref name="stages"/> draw
    /// from the model <see cref="ReadModel"/> reads, or the extraction it gives as it is.
    /// </summary>
    /// <param name="request">The extractor request, read keeping its JSON as received.</param>
    /// <param name="stages">The stages to run; <see cref="Defaults()"/> when null.</param>
    public static Extraction Extract(Request request, Pipeline<SchemaContext>? stages = null)
    {
        var read = ReadModel(request);
        if (read.Given is { } given)
        {
            return given;
        }

        var extraction = Draw(read.Model!, stages);
        Validate(JsonSerializer.SerializeToNode(extraction)!.AsObject());
        return extraction;
    }

    /// <summary>
    /// Reads the application's EF Core model for the request's definition: it builds the project with the repository's
    /// own <c>dotnet</c> and runs the prebuilt .NET helper on it, in its own process, which loads the application and
    /// reads its model. A pre-exported snapshot, or a revision without what the inputs name, is an extraction to give as
    /// it is, with no model.
    /// </summary>
    /// <param name="request">The extractor request, read keeping its JSON as received (the helper reads it).</param>
    public static ModelRead ReadModel(Request request)
    {
        ArgumentNullException.ThrowIfNull(request);
        var (helper, installed) = DotnetHelper.Locate();
        var read = DotnetHelper.Read(request, Contract, helper, facts: true, installed);
        return read.Kind == HelperReadKind.Extraction
            ? new ModelRead(null, DotnetValues.GivenExtraction(read.Value))
            : new ModelRead(SchemaModel.Of(Facts.Read(read.Value!.ToJsonString(), EfCoreFacts.Kinds)), null);
    }

    /// <summary>What the extractor reads from the helper, and the check its extraction passes.</summary>
    private static readonly HelperContract Contract = new(Id, Schema, Composition: true, Validate);

    /// <summary>Every column must have <c>data.type</c>, its store type.</summary>
    private static void Validate(JsonObject extraction)
    {
        foreach (var node in extraction["entities"]?.AsArray() ?? [])
        {
            var column = node?["kind"] is JsonValue kind && kind.GetValueKind() == JsonValueKind.String && kind.GetValue<string>() == "column";
            var typed = node?["data"]?["type"] is JsonValue type && type.GetValueKind() == JsonValueKind.String;
            if (column && !typed)
            {
                throw new InvalidOperationException("Every EF Core column must have data.type");
            }
        }
    }

    /// <summary>The extraction <paramref name="stages"/> (by default <see cref="Defaults()"/>) draw from <paramref name="model"/>.</summary>
    /// <param name="model">The application's EF Core model.</param>
    /// <param name="stages">The stages to run; <see cref="Defaults()"/> when null.</param>
    public static Extraction Draw(SchemaModel model, Pipeline<SchemaContext>? stages = null)
    {
        var context = new SchemaContext(model);
        (stages ?? Defaults()).Run(context);
        return context.ToExtraction();
    }

    /// <summary>The ID of the column <paramref name="name"/> of the table <paramref name="table"/>: as the model names it.</summary>
    /// <param name="table">The table's ID.</param>
    /// <param name="name">The column's name.</param>
    public static string ColumnId(string table, string name) => $"{table}:column:{JsonSerializer.Serialize(name)}";

    /// <summary>
    /// The ID of a structural link: <c>edge:</c>, its kind and both ends as JSON, escaped as <see cref="JsonSerializer"/>
    /// escapes by default, as the helper's IDs are.
    /// </summary>
    /// <param name="kind">What the link is.</param>
    /// <param name="from">The ID of the entity it starts at.</param>
    /// <param name="to">The ID of the entity it ends at.</param>
    public static string LinkId(string kind, string from, string to) => $"edge:{kind}:{JsonSerializer.Serialize(new[] { from, to })}";
}

/// <summary>
/// What <see cref="EfCoreSchema.ReadModel"/> read: the application's EF Core model, or an extraction to give as it is
/// (a snapshot, or a revision without what the inputs name).
/// </summary>
/// <param name="Model">The model, when the helper read one.</param>
/// <param name="Given">The extraction to give as it is, when there is no model.</param>
public sealed record ModelRead(SchemaModel? Model, Extraction? Given);
