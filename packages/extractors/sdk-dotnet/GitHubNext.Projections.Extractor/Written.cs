using System.Text;
using GitHubNext.Projections.Extractor.Domains;

namespace GitHubNext.Projections.Extractor;

/// <summary>
/// A declaration's written form (<c>api/v0</c>'s <c>data.written</c>, docs/design/signature-pieces.md), built a
/// fragment at a time, so <see cref="Signature"/> and <see cref="Fragments"/> come from the same calls and always
/// agree: its text as its language writes it, as ordered fragments that join to exactly <c>data.signature</c>.
/// </summary>
public sealed class Written
{
    private readonly List<Api.WrittenFragment> fragments = [];

    /// <summary>
    /// Appends <paramref name="text"/>, belonging to the <c>contract</c> structure <paramref name="of"/> (a JSON
    /// Pointer) and of kind <paramref name="kind"/>. Empty text appends nothing.
    /// </summary>
    /// <param name="text">The fragment's text.</param>
    /// <param name="of">The JSON Pointer of the <c>contract</c> structure it belongs to, or none.</param>
    /// <param name="kind">What it is, lexically, such as <c>keyword</c>, <c>name</c> or <c>type</c>, or nothing.</param>
    /// <returns>This written form, to push the next fragment.</returns>
    public Written Push(string text, string? of = null, string? kind = null)
    {
        ArgumentNullException.ThrowIfNull(text);
        if (text.Length > 0)
        {
            fragments.Add(new Api.WrittenFragment { Text = text, Of = of, Kind = kind });
        }

        return this;
    }

    /// <summary>
    /// The declaration's text: the fragments' texts joined, <c>data.signature</c>.
    /// </summary>
    public string Signature => Text(fragments);

    /// <summary>
    /// The fragments so far, in order: <c>data.written</c>.
    /// </summary>
    public IReadOnlyList<Api.WrittenFragment> Fragments => fragments.AsReadOnly();

    /// <summary>
    /// A written form's text: every fragment's joined, or, given a structure's JSON Pointer <paramref name="of"/>,
    /// only the fragments that belong to it (whose <c>of</c> is that pointer or one inside it).
    /// </summary>
    /// <param name="fragments">The written form's fragments, in order.</param>
    /// <param name="of">The JSON Pointer of a <c>contract</c> structure, or none for the whole text.</param>
    /// <returns>The fragments' texts joined.</returns>
    public static string Text(IEnumerable<Api.WrittenFragment> fragments, string? of = null)
    {
        ArgumentNullException.ThrowIfNull(fragments);
        var text = new StringBuilder();
        foreach (var fragment in fragments)
        {
            if (of is null || BelongsTo(fragment.Of, of))
            {
                text.Append(fragment.Text);
            }
        }

        return text.ToString();
    }

    /// <summary>Whether a fragment belonging to <paramref name="of"/> belongs to <paramref name="structure"/>: that
    /// pointer, or one inside it.</summary>
    private static bool BelongsTo(string? of, string structure) =>
        of is not null
        && of.StartsWith(structure, StringComparison.Ordinal)
        && (of.Length == structure.Length || of[structure.Length] == '/');
}
