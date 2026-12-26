using System.Text.Json.Nodes;
using GitHubNext.Projections.Extractor;
using GitHubNext.Projections.Extractor.Testing;
using GitHubNext.Projections.Extractors.PublicApi;

namespace GitHubNext.Projections.Extractors.Tests.PublicApi;

/// <summary>The README's Extending example, built as an extension builds it: on the library's public API alone.</summary>
public class ExtendTests
{
    private const string Hidden = "System.ComponentModel.EditorBrowsableAttribute(System.ComponentModel.EditorBrowsableState.Never)";

    /// <summary>
    /// A house convention, the README's Extending example: a declaration hidden from IntelliSense is marked, in the
    /// convention's own namespace, linked to the declaration, while the built-in's items stay as they were.
    /// </summary>
    [Fact]
    public void AConventionComposesOnTheDefaultsAndKeepsTheBuiltInsItems()
    {
        var conventions = new ExtensionNamespace("conventions", DotnetPublicApi.Reserved);
        var hidden = new Stage<ApiContext>("hidden-declarations", context =>
        {
            foreach (var declaration in context.Model.Declarations)
            {
                var attributes = declaration.Contract["attributes"]?.AsArray().Select(attribute => attribute?.GetValue<string>()) ?? [];
                if (!attributes.Contains(Hidden))
                {
                    continue;
                }

                var mark = context.Graph.Draw(new Entity
                {
                    Id = conventions.Id($"hidden:{declaration.Id}"),
                    Kind = "mark",
                    Label = $"{declaration.Name} is hidden from IntelliSense",
                });
                context.Graph.Connect("marks", mark, declaration.Id);
            }
        });
        var model = Library();
        var stages = DotnetPublicApi.Defaults().After(DotnetPublicApi.StageDeclarations, hidden);

        var composition = Preservation.Compose(
            () => DotnetPublicApi.Draw(model),
            () => DotnetPublicApi.Draw(model, stages));

        Assert.Equal(
            ["conventions:hidden:api:Lib:M:Lib.Box.Raw", "marks:conventions:hidden:api:Lib:M:Lib.Box.Raw->api:Lib:M:Lib.Box.Raw"],
            composition.Added);
    }

    /// <summary>A library with a type, a method on it, and a second method hidden from IntelliSense.</summary>
    private static ApiModel Library()
    {
        static JsonObject Contract(string declaration, params string[] attributes) => new()
        {
            ["declaration"] = declaration,
            ["term"] = declaration,
            ["visibility"] = "public",
            ["attributes"] = new JsonArray([.. attributes.Select(attribute => JsonValue.Create(attribute))]),
        };

        return new ApiModel
        {
            Project = "Lib/Lib.csproj",
            Assembly = new CompiledAssembly("api:Lib", "Lib"),
            Declarations =
            [
                new("api:Lib:T:Lib.Box", "type", "Box", "api:Lib", "public class Lib.Box", Contract("class")),
                new("api:Lib:M:Lib.Box.Open", "method", "Open", "api:Lib:T:Lib.Box", "public void Lib.Box.Open()", Contract("method")),
                new("api:Lib:M:Lib.Box.Raw", "method", "Raw", "api:Lib:T:Lib.Box", "public void Lib.Box.Raw()", Contract("method", Hidden)),
            ],
        };
    }
}
