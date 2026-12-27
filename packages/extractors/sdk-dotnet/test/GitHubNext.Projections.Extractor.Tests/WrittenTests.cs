namespace GitHubNext.Projections.Extractor.Tests;

public class WrittenTests
{
    private const string Parameters = "/signatures/0/parameters";
    private const string First = Parameters + "/0";
    private const string Second = Parameters + "/1";

    private static Written Method() =>
        new Written()
            .Push("void ", "/signatures/0/returns", "type")
            .Push("M", "/signatures/0", "name")
            .Push("(", Parameters)
            .Push("string", First + "/type", "type")
            .Push(" ", First)
            .Push("a", First, "parameter")
            .Push(", ", Parameters, "separator")
            .Push("int", Second + "/type", "type")
            .Push("", Second)
            .Push(" ", Second)
            .Push("b", Second, "parameter")
            .Push(")", Parameters);

    [Fact]
    public void ASignatureIsItsFragmentsText()
    {
        var written = Method();
        Assert.Equal("void M(string a, int b)", written.Signature);
        Assert.All(written.Fragments, fragment => Assert.NotEmpty(fragment.Text));
        var open = written.Fragments[2];
        Assert.Equal(("(", Parameters, (string?)null), (open.Text, open.Of, open.Kind));
    }

    [Theory]
    [InlineData(null, "void M(string a, int b)")]
    [InlineData(Second, "int b")]
    [InlineData(Parameters, "(string a, int b)")]
    [InlineData("/signatures/0", "void M(string a, int b)")]
    // A pointer belongs to a structure segment by segment, never by a prefix of a segment.
    [InlineData("/signatures/0/param", "")]
    public void AStructuresTextIsItsFragments(string? of, string expected) =>
        Assert.Equal(expected, Written.Text(Method().Fragments, of));
}
