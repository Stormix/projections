using System.ComponentModel;
using System.Diagnostics;
using System.Globalization;
using System.Text;

namespace GitHubNext.Projections.Extractor;

/// <summary>
/// Runs tools as children of the extractor process, without a shell. The runner supervises the extractor's whole
/// process tree (a process group on Unix, a Job Object on Windows) and bounds it by the definition's
/// <c>execution.timeoutMs</c>; a child stays in that tree, so the runner's timeout and cancellation stop it with the
/// extractor.
/// </summary>
internal static class ToolRunner
{
    /// <summary>What precedes the kept end of a longer output.</summary>
    internal const string Omitted = "[earlier output omitted]\n";

    /// <summary>How much of a failed tool's output its message keeps, in bytes: with the extractor's context around it,
    /// it stays inside the 4,096 characters of an extractor's stderr that the runner shows.</summary>
    internal const int ShownBytes = 3 * 1024;

    /// <summary>How much of a pipe one read takes.</summary>
    private const int ChunkBytes = 8 * 1024;

    /// <summary>The characters cmd.exe reads as syntax in a batch file's arguments.</summary>
    private const string BatchSyntax = "\"%&|<>^!\r\n";

    /// <summary>A kibibyte, for sizes said to people.</summary>
    private const long Kibibyte = 1024;

    /// <summary>A mebibyte, for sizes said to people.</summary>
    private const long Mebibyte = 1024 * 1024;

    /// <summary>UTF-8 that refuses invalid bytes rather than replacing them.</summary>
    private static readonly UTF8Encoding StrictUtf8 = new(encoderShouldEmitUTF8Identifier: false, throwOnInvalidBytes: true);

    /// <summary>
    /// Runs <paramref name="tool" /> with <paramref name="arguments" /> in <paramref name="workingDirectory" /> with
    /// exactly <paramref name="environment" />, writing <paramref name="stdin" /> (UTF-8) to it. Stdout is bounded to
    /// <paramref name="limit" /> bytes (at most <see cref="Contract.MaxStdout" />): a tool that writes more fails, saying
    /// how much it wrote, counted up to <see cref="Contract.MaxStdout" />, and that its command's own limit was
    /// <paramref name="limit" /> when <paramref name="extractionLimit" /> is set. Only the last <see cref="Contract.MaxStderr" />
    /// bytes of stderr are kept.
    /// </summary>
    internal static ToolOutput Run(
        string tool,
        IReadOnlyList<string> arguments,
        string workingDirectory,
        ReadOnlyMemory<byte> stdin,
        IReadOnlyDictionary<string, string> environment,
        int limit,
        int? extractionLimit = null)
    {
        limit = Math.Clamp(limit, 0, Contract.MaxStdout);
        if (tool.Length == 0 || tool.Contains('\0', StringComparison.Ordinal) || arguments.Any(argument => argument.Contains('\0', StringComparison.Ordinal)))
        {
            throw new ArgumentException("Extractor command must be a nonempty argv without NULs", nameof(tool));
        }

        // A name without a path is the tool's own PATH's to find, as every SDK finds it, never this process's.
        var program = ToolPath.Resolved(tool, environment) ?? throw new ToolNotStartedException($"Could not start {tool}", tool, null);
        if (OperatingSystem.IsWindows())
        {
            CheckBatchArguments(program, arguments);
        }

        var start = new ProcessStartInfo(program)
        {
            UseShellExecute = false,
            WorkingDirectory = workingDirectory,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
        };
        foreach (var argument in arguments)
        {
            start.ArgumentList.Add(argument);
        }

        start.Environment.Clear();
        foreach (var (name, value) in environment)
        {
            start.Environment[name] = value;
        }

        using var process = Started(start, tool);
        var writer = Task.Run(() => Write(process.StandardInput.BaseStream, stdin));
        var stdout = Task.Run(() => Bounded(process.StandardOutput.BaseStream, limit));
        var stderr = Task.Run(() => Tail(process.StandardError.BaseStream, Contract.MaxStderr));
        var (output, written) = stdout.GetAwaiter().GetResult();
        if (written > Contract.MaxStdout)
        {
            // The reader stopped early; stop the tool rather than wait on a full pipe.
            Stop(process);
        }

        var diagnostic = stderr.GetAwaiter().GetResult();
        process.WaitForExit();
        writer.GetAwaiter().GetResult();
        if (written > limit)
        {
            throw new ToolOutputTooLargeException(tool, limit, written <= Contract.MaxStdout ? written : null, extractionLimit);
        }

        if (process.ExitCode != 0)
        {
            throw new ToolFailedException(tool, process.ExitCode, output, diagnostic);
        }

        string text;
        try
        {
            text = StrictUtf8.GetString(output);
        }
        catch (DecoderFallbackException error)
        {
            throw new ToolException("Extractor tool stdout is not UTF-8", tool, error);
        }

        return new ToolOutput(text, Encoding.UTF8.GetString(diagnostic));
    }

    /// <summary>Refuses arguments a resolved Windows batch file could not receive literally, without quoting their contents.</summary>
    internal static void CheckBatchArguments(string program, IReadOnlyList<string> arguments)
    {
        if (!program.EndsWith(".cmd", StringComparison.OrdinalIgnoreCase) && !program.EndsWith(".bat", StringComparison.OrdinalIgnoreCase))
        {
            return;
        }

        for (var index = 0; index < arguments.Count; index++)
        {
            if (arguments[index].Any(character => BatchSyntax.Contains(character, StringComparison.Ordinal)))
            {
                throw new ArgumentException(
                    $"Argument {index + 1} of a batch file holds a character cmd.exe reads as syntax (\" % & | < > ^ ! or a line break), which no argument list can pass to it as given: run cmd.exe itself with the command line you mean, or a program rather than a batch file");
            }
        }
    }

    /// <summary>
    /// The last <paramref name="maximum" /> UTF-8 bytes of <paramref name="text" />, from the start of a line, after
    /// <see cref="Omitted" /> when anything was left out: a line the cut falls inside is left out whole, since its end
    /// alone can hold what its start would have marked, such as a URL's password without its <c>://</c>, so a failure's
    /// message, which can be its summary, shows no part of one the runner can't recognise. A character is never cut.
    /// </summary>
    internal static string End(string text, int maximum)
    {
        var bytes = Encoding.UTF8.GetBytes(text);
        if (bytes.Length <= maximum)
        {
            return text;
        }

        var start = bytes.Length - maximum;
        while (start < bytes.Length && IsContinuation(bytes[start]))
        {
            start++;
        }

        var kept = bytes.AsSpan(start);
        if (bytes[start - 1] != (byte)'\n')
        {
            var newline = kept.IndexOf((byte)'\n');
            kept = newline < 0 ? [] : kept[(newline + 1)..];
        }

        return Omitted + Encoding.UTF8.GetString(kept);
    }

    /// <summary><paramref name="bytes" /> for people: <c>64 MiB</c>, <c>1.5 MiB</c>, <c>812 KiB</c>, <c>96 bytes</c>.</summary>
    internal static string Size(long bytes)
    {
        if (bytes >= Mebibyte && bytes % Mebibyte == 0)
        {
            return string.Create(CultureInfo.InvariantCulture, $"{bytes / Mebibyte} MiB");
        }

        if (bytes >= Mebibyte)
        {
            return string.Create(CultureInfo.InvariantCulture, $"{bytes / (double)Mebibyte:F1} MiB");
        }

        if (bytes >= Kibibyte)
        {
            return string.Create(CultureInfo.InvariantCulture, $"{bytes / Kibibyte} KiB");
        }

        return string.Create(CultureInfo.InvariantCulture, $"{bytes} bytes");
    }

    private static bool IsContinuation(byte value) => (value & 0b1100_0000) == 0b1000_0000;

    private static Process Started(ProcessStartInfo start, string tool)
    {
        try
        {
            return Process.Start(start) ?? throw new ToolNotStartedException($"Could not start {tool}", tool, null);
        }
        catch (Exception error) when (error is Win32Exception or IOException or InvalidOperationException)
        {
            throw new ToolNotStartedException($"Could not start {tool}", tool, error);
        }
    }

    /// <summary>Writes <paramref name="input" /> to the tool and closes its stdin; a tool that stopped reading is fine.</summary>
    private static void Write(Stream pipe, ReadOnlyMemory<byte> input)
    {
        try
        {
            using (pipe)
            {
                pipe.Write(input.Span);
            }
        }
        catch (IOException)
        {
            // The tool closed its stdin (a broken pipe): it needs no more of it.
        }
    }

    /// <summary>
    /// What <paramref name="pipe" /> writes, kept up to <paramref name="limit" /> bytes, and how much it wrote: counted
    /// past the limit, until it closes or passes <see cref="Contract.MaxStdout" />.
    /// </summary>
    private static (byte[] Output, long Written) Bounded(Stream pipe, int limit)
    {
        using var output = new MemoryStream();
        var buffer = new byte[ChunkBytes];
        long written = 0;
        while (true)
        {
            var count = Read(pipe, buffer);
            if (count == 0)
            {
                return (output.ToArray(), written);
            }

            written += count;
            if (written > Contract.MaxStdout)
            {
                return (output.ToArray(), written);
            }

            if (written <= limit)
            {
                output.Write(buffer, 0, count);
            }
        }
    }

    /// <summary>
    /// Everything <paramref name="pipe" /> writes until it closes, keeping only its last <paramref name="maximum" />
    /// bytes, after <see cref="Omitted" /> when it wrote more, from the start of a line: a line the cut falls inside is
    /// left out whole, since its end alone can hold what its start would have marked, such as a URL's password without
    /// its <c>://</c>. A line that starts right at the cut is kept.
    /// </summary>
    internal static byte[] Tail(Stream pipe, int maximum)
    {
        // One byte more than it keeps, to tell whether the cut falls between lines.
        var kept = new byte[maximum + 1 + ChunkBytes];
        var length = 0;
        var buffer = new byte[ChunkBytes];
        while (true)
        {
            var count = Read(pipe, buffer);
            if (count == 0)
            {
                break;
            }

            if (length + count > kept.Length)
            {
                var keep = Math.Min(length, maximum + 1);
                Array.Copy(kept, length - keep, kept, 0, keep);
                length = keep;
            }

            Array.Copy(buffer, 0, kept, length, count);
            length += count;
        }

        if (length <= maximum)
        {
            return kept[..length];
        }

        var end = kept.AsSpan(length - maximum, maximum);
        if (kept[length - maximum - 1] != (byte)'\n')
        {
            var newline = end.IndexOf((byte)'\n');
            end = newline < 0 ? [] : end[(newline + 1)..];
        }

        return [.. Encoding.UTF8.GetBytes(Omitted), .. end];
    }

    /// <summary>One read of <paramref name="pipe" />; 0 when it closed or broke.</summary>
    private static int Read(Stream pipe, byte[] buffer)
    {
        try
        {
            return pipe.Read(buffer);
        }
        catch (IOException)
        {
            return 0;
        }
    }

    private static void Stop(Process process)
    {
        try
        {
            process.Kill(entireProcessTree: true);
        }
        catch (Exception error) when (error is InvalidOperationException or Win32Exception or NotSupportedException)
        {
            // It already exited.
        }
    }
}
