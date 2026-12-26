using GitHubNext.Projections.Extractor;
using GitHubNext.Projections.Extractors.Dotnet;

// The built-in whose facts the helper gathers, its extraction's schema, and whether it composes an application
// (`composition`) or compiles a public API (`compiler`); the extractor request on stdin. It writes the facts as the
// helper wrote them, or its error on the last line of stderr (`error: …`), as an extractor process does.
if (args.Length != 3 || args[2] is not ("composition" or "compiler"))
{
    await Console.Error.WriteLineAsync("error: usage: <built-in> <schema> <composition|compiler>, with the request on stdin");
    return 2;
}

try
{
    var request = Request.ReadStdin(keepReceivedJson: true);
    var (helper, installed) = DotnetHelper.Locate();
    var contract = new HelperContract(args[0], args[1], args[2] == "composition", _ => { });
    var read = DotnetHelper.Read(request, contract, helper, facts: true, installed);
    if (read.Kind != HelperReadKind.Facts)
    {
        await Console.Error.WriteLineAsync("error: the helper gathered no facts: the request gives an extraction as it is");
        return 1;
    }

    await Console.Out.WriteAsync(read.Value!.ToJsonString());
    return 0;
}
catch (ExtractorFailedException failure)
{
    await Console.Error.WriteLineAsync($"error: {failure.Message}");
    return 1;
}
