using System.Text.Json.Nodes;

namespace GitHubNext.Projections.Extractor.Conformance;

/// <summary>Each family's answer to one of its cases: the value, or an exception whose message is the error.</summary>
internal static class Families
{
    internal static readonly Dictionary<string, Func<JsonObject, JsonNode?>> All = new(StringComparer.Ordinal)
    {
        ["protocol"] = ProtocolFamily.Answer,
        ["failures"] = FailuresFamily.Answer,
        ["result"] = ResultFamily.Answer,
        ["scope-globs"] = ProtocolFamily.Answer,
        ["round-trip"] = RoundTripFamily.Answer,
        ["files"] = FilesFamily.Answer,
        ["canonical"] = CanonicalFamily.Answer,
        ["contract"] = ContractFamily.Answer,
        ["paths"] = PathsFamily.Answer,
        ["processes"] = ProcessesFamily.Answer,
        ["generations"] = GenerationsFamily.Answer,
        ["tokens"] = TokensFamily.Answer,
        ["composition"] = CompositionFamily.Answer,
        ["preservation"] = PreservationFamily.Answer,
        ["well-formed"] = WellFormedFamily.Answer,
    };
}
