using System.Text.Json.Nodes;
using GitHubNext.Projections.Extractor;
using GitHubNext.Projections.Extractors.Aspire.Lexing;

namespace GitHubNext.Projections.Extractors.Aspire;

/// <summary>An AppHost: the directory of its project (or file-based app) and what its source declares.</summary>
public sealed class AppHost
{
    /// <summary>Its directory, repository-relative (project-relative): <c>.</c> for the root.</summary>
    public string Directory { get; set; } = "";

    /// <summary>What it is called: its project file's name, or its directory's.</summary>
    public string Label { get; set; } = "";

    /// <summary>Its project file, when it has one (a file-based AppHost has none).</summary>
    public string? Project { get; set; }

    /// <summary>The files that declare it.</summary>
    public List<string> Files { get; } = [];

    /// <summary>The projects its <c>Projects.*</c> types name: the class name to the project file's path.</summary>
    public SortedDictionary<string, string> Projects { get; } = new(ByteOrder.Instance);

    /// <summary>The directories of the other projects it references, such as a shared project of constants.</summary>
    public List<string> References { get; } = [];

    /// <summary>The repository's directories that hold one project file, to it: a project named by its directory is that file.</summary>
    public SortedDictionary<string, string> ProjectFiles { get; } = new(ByteOrder.Instance);

    /// <summary>What kind of resource each <c>Add*</c> method adds: the kinds the evaluate stage was made with (<see cref="AspireAppModel.Evaluate"/>).</summary>
    public Kinds Kinds { get; set; } = Kinds.Aspire();

    /// <summary>Its resources, by key: each one's entity's ID and label within the AppHost.</summary>
    public SortedDictionary<string, Resource> Resources { get; } = new(ByteOrder.Instance);

    /// <summary>The relationships between its resources, by kind (<c>references</c>, <c>waits-for</c>, <c>parent</c>), source and target key.</summary>
    public SortedDictionary<(string Kind, string From, string To), Edge> Edges { get; } = new(EdgeOrder.Instance);

    /// <summary>The calls it couldn't resolve statically, listed in <c>metadata.unresolved</c>.</summary>
    public List<Unresolved> Unresolved { get; } = [];

    /// <summary>The <c>const</c> fields its source and the projects it references declare.</summary>
    internal ConstantFields Constants { get; set; } = new();

    /// <summary>The conditional compilation symbols its project defines (<c>&lt;DefineConstants&gt;</c>).</summary>
    internal Symbols Symbols { get; set; } = new();

    /// <summary>
    /// The project file a project's repository path names: a directory with one project file is that file, so
    /// <c>AddProject("api", "../Api")</c> and <c>Projects.Api</c> name the same project.
    /// </summary>
    /// <param name="path">A project file's or a project directory's repository path.</param>
    public string ProjectFile(string path) => ProjectFiles.TryGetValue(path, out var file) ? file : path;

    /// <summary>Edges in order of kind, source and target, each compared in UTF-8 byte order.</summary>
    private sealed class EdgeOrder : IComparer<(string Kind, string From, string To)>
    {
        public static EdgeOrder Instance { get; } = new();

        public int Compare((string Kind, string From, string To) x, (string Kind, string From, string To) y)
        {
            var kind = ByteOrder.Instance.Compare(x.Kind, y.Kind);
            if (kind != 0)
            {
                return kind;
            }

            var from = ByteOrder.Instance.Compare(x.From, y.From);
            return from != 0 ? from : ByteOrder.Instance.Compare(x.To, y.To);
        }
    }
}

/// <summary>A resource an <c>Add*</c> call adds.</summary>
public sealed class Resource
{
    /// <summary>
    /// The condition of the conditional compilation branch (<c>#if</c>) that adds it, when the known symbols don't decide
    /// it: a resource of the same name in another branch is another resource.
    /// </summary>
    public string? Condition { get; set; }

    /// <summary>Its entity's kind (<see cref="Kinds"/>): <c>project</c>, <c>container</c>, <c>database</c>, <c>cache</c>, <c>broker</c>, … or <c>resource</c>.</summary>
    public required string Kind { get; set; }

    /// <summary>Its entity's data: the <c>method</c> that adds it and what its arguments and calls say.</summary>
    public JsonObject Data { get; set; } = [];

    /// <summary>Its endpoints, by name.</summary>
    public SortedDictionary<string, JsonObject> Endpoints { get; } = new(ByteOrder.Instance);

    /// <summary>The calls on it that configure it.</summary>
    public List<string> Calls { get; } = [];

    /// <summary>Whether a condition or loop that may not run adds it.</summary>
    public bool Conditional { get; set; }

    /// <summary>The file where it is added.</summary>
    public required string File { get; set; }

    /// <summary>The line where it is added.</summary>
    public int Line { get; set; }
}

/// <summary>A relationship between two resources.</summary>
public sealed class Edge
{
    /// <summary>The calls that make it, with what they name (<c>WithEnvironment(API_URL)</c>).</summary>
    public SortedSet<string> Via { get; } = new(ByteOrder.Instance);

    /// <summary>Whether only a condition or loop that may not run makes it.</summary>
    public bool Conditional { get; set; }
}

/// <summary>A call that couldn't be resolved statically, where it is and why.</summary>
/// <param name="File">The file it is in.</param>
/// <param name="Line">Its line.</param>
/// <param name="Message">Why it couldn't be resolved.</param>
public sealed record Unresolved(string File, int Line, string Message)
{
    /// <summary>In order of file, line and message, the files and messages in UTF-8 byte order.</summary>
    internal static int Compare(Unresolved one, Unresolved other)
    {
        var file = ByteOrder.Instance.Compare(one.File, other.File);
        if (file != 0)
        {
            return file;
        }

        var line = one.Line.CompareTo(other.Line);
        return line != 0 ? line : ByteOrder.Instance.Compare(one.Message, other.Message);
    }
}
