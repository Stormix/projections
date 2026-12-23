using System.Collections;
using System.Globalization;

// The fake dotnet: the fake's directory, then the argv dotnet would receive. It records the run (its number in `count`,
// `argv.N` a line per argument, `env.N` a line per variable, and the helper's stdin in `stdin.N`), then writes what the
// test configured for that kind of run (`<run>.out`, `<run>.err` and `<run>.code`), as the shell fake does on Unix.
var fake = args[0];
var argv = args[1..];
var count = Path.Join(fake, "count");
var number = (File.Exists(count) ? int.Parse(File.ReadAllText(count).Trim(), CultureInfo.InvariantCulture) : 0) + 1;
File.WriteAllText(count, $"{number}\n");
File.WriteAllText(Path.Join(fake, $"argv.{number}"), string.Concat(argv.Select(argument => argument + "\n")));
var environment = Environment.GetEnvironmentVariables().Cast<DictionaryEntry>().Select(variable => $"{variable.Key}={variable.Value}\n");
File.WriteAllText(Path.Join(fake, $"env.{number}"), string.Concat(environment));
var run = argv.FirstOrDefault() switch
{
    "nuget" => argv[0],
    "msbuild" => argv.Contains("-getProperty:TargetFramework,TargetFrameworks") ? "frameworks" : "msbuild",
    "build" => argv.Contains("-p:EnableWindowsTargeting=true") ? "build-windows" : "build",
    _ => "helper",
};
if (run == "helper")
{
    using var stdin = Console.OpenStandardInput();
    using var recorded = File.Create(Path.Join(fake, $"stdin.{number}"));
    stdin.CopyTo(recorded);
}

var answer = Path.Join(fake, run);
var code = File.Exists($"{answer}.code") ? int.Parse(File.ReadAllText($"{answer}.code").Trim(), CultureInfo.InvariantCulture) : 0;
using (var stdout = Console.OpenStandardOutput())
{
    if (File.Exists($"{answer}.out"))
    {
        stdout.Write(File.ReadAllBytes($"{answer}.out"));
    }
    else if (run == "nuget")
    {
        var home = Environment.GetEnvironmentVariable("DOTNET_CLI_HOME") ?? "";
        stdout.Write(System.Text.Encoding.UTF8.GetBytes($"global-packages: {Path.Join(home, ".nuget", "packages")}/\n"));
    }
    else if (code == 0 && run.StartsWith("build", StringComparison.Ordinal))
    {
        const string prefix = "-getResultOutputFile:";
        var results = Path.Join(fake, "results.json");
        if (argv.LastOrDefault(argument => argument.StartsWith(prefix, StringComparison.Ordinal)) is { } file)
        {
            File.Copy(results, file[prefix.Length..], overwrite: true);
            stdout.Write("Build succeeded.\n"u8);
        }
        else
        {
            stdout.Write(File.ReadAllBytes(results));
        }
    }
}

if (File.Exists($"{answer}.err"))
{
    using var stderr = Console.OpenStandardError();
    stderr.Write(File.ReadAllBytes($"{answer}.err"));
}

return code;
