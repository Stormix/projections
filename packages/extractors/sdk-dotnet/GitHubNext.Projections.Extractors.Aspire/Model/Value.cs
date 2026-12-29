namespace GitHubNext.Projections.Extractors.Aspire.Model;

/// <summary>What an expression evaluates to, as far as the source tells.</summary>
internal abstract class Value : IEquatable<Value>
{
    public static readonly Value Builder = new Singleton("Builder");

    /// <summary><c>null</c>: no resource, so a call on it makes none.</summary>
    public static readonly Value Null = new Singleton("Null");

    public static readonly Value Unknown = new Singleton("Unknown");

    public abstract bool Equals(Value? other);

    public override bool Equals(object? obj) => Equals(obj as Value);

    public override int GetHashCode() => 0;

    private sealed class Singleton(string name) : Value
    {
        public override bool Equals(Value? other) => ReferenceEquals(this, other);

        public override string ToString() => name;
    }

    /// <summary>A resource, by key.</summary>
    public sealed class Resource(string key) : Value
    {
        public string Key { get; } = key;

        public override bool Equals(Value? other) => other is Resource resource && resource.Key == Key;
    }

    /// <summary>Something of a resource: an endpoint (named when constant), its connection string, a property.</summary>
    public sealed class Part(string key, string? endpoint) : Value
    {
        public string Key { get; } = key;

        public string? Endpoint { get; } = endpoint;

        public override bool Equals(Value? other) => other is Part part && part.Key == Key && part.Endpoint == Endpoint;
    }

    public sealed class Str(string text) : Value
    {
        public string Text { get; } = text;

        public override bool Equals(Value? other) => other is Str str && str.Text == Text;
    }

    /// <summary>What a condition chooses between: a variable assigned in a branch, a conditional expression, a helper's returns.</summary>
    public sealed class Either(List<Value> options) : Value
    {
        public List<Value> Options { get; } = options;

        public override bool Equals(Value? other) => other is Either either && either.Options.SequenceEqual(Options);
    }

    /// <summary>An object or collection the source constructs: what it holds, each with the member that holds it when named.</summary>
    public sealed class Object(List<(string? Name, Value Value)> members) : Value
    {
        public List<(string? Name, Value Value)> Members { get; } = members;

        public override bool Equals(Value? other) =>
            other is Object @object
            && @object.Members.Count == Members.Count
            && @object.Members.Zip(Members).All(pair => pair.First.Name == pair.Second.Name && pair.First.Value.Equals(pair.Second.Value));
    }

    /// <summary>A member of an enum the AppHost's project declares: the enum's name and the member's.</summary>
    public sealed class Enum(string type, string member) : Value
    {
        public string Type { get; } = type;

        public string Member { get; } = member;

        public override bool Equals(Value? other) => other is Enum value && value.Type == Type && value.Member == Member;
    }

    /// <summary>One value for <paramref name="values"/>: the value they all are, else each that they may be.</summary>
    public static Value Merge(IEnumerable<Value> values)
    {
        var options = new List<Value>();
        foreach (var value in values)
        {
            var flat = value is Either either ? either.Options : [value];
            foreach (var option in flat)
            {
                if (!options.Contains(option))
                {
                    options.Add(option);
                }
            }
        }

        return options.Count switch
        {
            0 => Unknown,
            1 => options[0],
            _ => new Either(options),
        };
    }
}
