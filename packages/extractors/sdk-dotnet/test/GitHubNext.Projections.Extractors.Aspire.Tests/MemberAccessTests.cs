using GitHubNext.Projections.Extractors.Aspire;

namespace GitHubNext.Projections.Extractors.Tests.Aspire;

/// <summary>Member access: <c>.</c> and its null-conditional form <c>?.</c>, read alike.</summary>
public class MemberAccessTests
{
    [Fact]
    public void NullConditionalAccessIsMemberAccess()
    {
        var app = new AppHost();
        Reading.Evaluate(
            app,
            "AppHost.cs",
            """
                var builder = DistributedApplication.CreateBuilder(args);
                var cache = builder.AddRedis("cache");
                builder.AddProject<Projects.Api>("api").WithReference(cache);
                builder.AddProject<Projects.Api>("conditional")?.WithReference(cache);
                // Written apart, its `?` and its `.` read on alike.
                builder.AddProject<Projects.Api>("apart")?
                    .WithReference(cache);
                // A conditional's `?` isn't one, nor is a nullable type's.
                var scale = args.Length > 0 ? .5 : 1;
                IResourceBuilder<ProjectResource>? web = builder.AddProject<Projects.Api>("web");
                web?.WithReference(cache);
                """);
        Assert.Equal(["apart", "api", "cache", "conditional", "web"], app.Resources.Keys);
        Assert.Equal(
            [("apart", "cache"), ("api", "cache"), ("conditional", "cache"), ("web", "cache")],
            app.Edges.Keys.Where(key => key.Kind == "references").Select(key => (key.From, key.To)));
        Assert.Empty(app.Unresolved);
    }
}
