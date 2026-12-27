defmodule Projections.Tool do
  @moduledoc false
  # The SDK's tool runner (Projections.Request.run/4): a program run from an argument list, never through a shell
  # (.decisions/0033-no-shell-string-parsing.md), with exactly the environment it's given, its stdout bounded and the
  # end of its stderr kept, as every SDK runs a tool. A failed run raises one of the tool errors, which a failure's
  # summary says in the SDK's words, led by the run's purpose. The runner supervises the extractor's whole process tree
  # and bounds it by the definition's `execution.timeoutMs`; a tool stays in that tree, so the runner's timeout stops
  # it with the extractor.

  alias Projections.{
    Contract,
    ToolError,
    ToolFailedError,
    ToolNotStartedError,
    ToolOutput,
    ToolOutputTooLargeError
  }

  # What precedes the kept end of a longer output.
  @omitted "[earlier output omitted]\n"
  # How much of a failed tool's output its message keeps, in bytes: with the extractor's context around it, it stays
  # inside the 4,096 characters of an extractor's stderr that the runner shows.
  @shown_bytes 3 * 1024
  # The characters cmd.exe reads as syntax in a batch file's arguments.
  @batch_syntax ["\"", "%", "&", "|", "<", ">", "^", "!", "\r", "\n"]
  # A kibibyte and a mebibyte, for sizes said to people.
  @kibibyte 1024
  @mebibyte 1024 * 1024
  # The variables every tool's base environment copies from the extractor's environment when it has them: the search
  # path, the Windows directory, the temporary directory the runner gives the extractor, the toolchain caches the runner
  # gives every extractor (Go's build and module caches, Cargo's target directory, and the list of those it set), and on
  # Windows the machine's locations and settings the runner gives every extractor and the empty stand-ins for the user's
  # data folders it gives one unless the definition grants the real ones, and the ecosystems' offline variables the
  # runner sets (only offline, with --offline), so the tools an extractor runs download nothing where they can.
  @base_variables ~w[
    PATH SystemRoot TMPDIR TMP TEMP GOCACHE GOMODCACHE CARGO_TARGET_DIR PROJECTIONS_TOOLCHAIN_CACHES SystemDrive windir
    ProgramFiles ProgramFiles(x86) ProgramW6432 CommonProgramFiles CommonProgramFiles(x86) CommonProgramW6432
    ProgramData ALLUSERSPROFILE PROCESSOR_ARCHITECTURE PROCESSOR_ARCHITEW6432 PATHEXT ComSpec NUMBER_OF_PROCESSORS OS
    APPDATA LOCALAPPDATA CARGO_NET_OFFLINE GOPROXY GONOPROXY npm_config_offline YARN_ENABLE_OFFLINE_MODE PIP_NO_INDEX
    UV_OFFLINE COMPOSER_DISABLE_NETWORK MAVEN_ARGS GIT_NO_LAZY_FETCH
  ]

  @tool_errors [ToolNotStartedError, ToolFailedError, ToolOutputTooLargeError, ToolError]

  @doc false
  @spec error?(term()) :: boolean()
  def error?(%module{}), do: module in @tool_errors
  def error?(_value), do: false

  @doc false
  # The `purpose` a tool's run was given, on one line, when there is one.
  @spec purpose(Exception.t()) :: String.t() | nil
  def purpose(%{purpose: purpose}), do: one_line(purpose)

  @doc false
  # What a failed tool says in a summary: which tool it was and how it ended.
  @spec summary(Exception.t()) :: String.t()
  def summary(%ToolFailedError{tool: tool, exit_status: status}),
    do: "#{tool} exited with exit code #{status}"

  def summary(%ToolNotStartedError{tool: tool}), do: "Could not start #{tool}"

  def summary(%ToolOutputTooLargeError{
        tool: tool,
        limit: limit,
        written: written,
        extraction_limit: extraction
      }),
      do: over_words(tool, limit, written, extraction)

  def summary(%ToolError{tool: tool}), do: "#{tool} failed"

  @doc false
  # The definition's `execution` settings, or %{}.
  def execution(definition) do
    case definition["execution"] do
      settings when is_map(settings) -> settings
      _ -> %{}
    end
  end

  @doc false
  # The definition's `execution.maxOutputBytes`, `DEFAULT_STDOUT` unless it says otherwise, never more than
  # `MAX_STDOUT`.
  @spec max_output(map()) :: pos_integer()
  def max_output(definition) do
    case execution(definition)["maxOutputBytes"] do
      limit when is_integer(limit) -> limit |> max(1) |> min(Contract.max_stdout())
      _ -> Contract.default_stdout()
    end
  end

  @doc false
  # The names of the environment variables the definition grants its tools (`execution.environment`).
  @spec granted(map()) :: [String.t()]
  def granted(definition) do
    case execution(definition)["environment"] do
      nil -> []
      names when is_list(names) -> if Enum.all?(names, &is_binary/1), do: names, else: not_names()
      _ -> not_names()
    end
  end

  defp not_names,
    do:
      raise(
        ArgumentError,
        "The definition's execution.environment must be an array of variable names"
      )

  @doc false
  # The base environment (a UTF-8 locale, UTC, and the base variables) plus each of `names` this process has.
  @spec environment([String.t()]) :: %{String.t() => String.t()}
  def environment(names) do
    for name <- @base_variables ++ names,
        (value = System.get_env(name)) != nil,
        into: %{"LANG" => "C.UTF-8", "LC_ALL" => "C.UTF-8", "TZ" => "UTC"} do
      {name, value}
    end
  end

  @doc false
  # Runs `tool` with `arguments` in `cwd` with exactly `environment`, writing `stdin` to it, and waits for it. Stdout
  # is bounded to `limit` bytes (at most `MAX_STDOUT`): a tool that writes more fails, saying how much it wrote, counted
  # up to `MAX_STDOUT`. Only the end of stderr is kept. `extraction_limit` is the extraction's limit when `limit` is the
  # run's own, lower `max_stdout`.
  @spec run(String.t(), [String.t()], keyword()) :: ToolOutput.t()
  def run(tool, arguments, options) do
    purpose = options[:purpose]
    cwd = Keyword.fetch!(options, :cwd)

    unless is_binary(tool) and tool != "" and
             Enum.all?([tool | arguments], &(is_binary(&1) and not String.contains?(&1, <<0>>))) do
      raise ArgumentError,
            "A tool is a nonempty program name and arguments, each a string without NULs"
    end

    if windows?(), do: check_batch_arguments(tool, arguments)
    environment = Keyword.fetch!(options, :environment)
    program = executable(tool, cwd, environment["PATH"])
    unless program && File.dir?(cwd), do: raise(ToolNotStartedError, tool: tool, purpose: purpose)
    limit = options |> Keyword.fetch!(:limit) |> max(0) |> min(Contract.max_stdout())

    {output, counted, status, stderr} =
      Projections.ToolProcess.run(program, arguments, cwd, environment, options[:stdin], limit)

    cond do
      status == :not_started ->
        raise ToolNotStartedError, tool: tool, purpose: purpose

      counted > limit ->
        written = if counted <= Contract.max_stdout(), do: counted

        raise ToolOutputTooLargeError,
          tool: tool,
          purpose: purpose,
          limit: limit,
          written: written,
          extraction_limit: options[:extraction_limit]

      status != 0 ->
        raise ToolFailedError,
          tool: tool,
          purpose: purpose,
          exit_status: status,
          stdout: String.replace_invalid(output),
          stderr: stderr

      not String.valid?(output) ->
        raise ToolError,
          tool: tool,
          purpose: purpose,
          message: "Extractor tool stdout is not UTF-8"

      true ->
        %ToolOutput{stdout: output, stderr: stderr}
    end
  end

  defp windows?, do: match?({:win32, _}, :os.type())

  # The program `tool` names: a path (relative to `cwd`), or a name found on the tool's `PATH`.
  defp executable(tool, cwd, path) do
    if String.contains?(tool, ["/", "\\"]) do
      program = Path.expand(tool, cwd)
      if File.regular?(program) and executable?(program), do: program
    else
      path = path || System.get_env("PATH")
      separator = if windows?(), do: ";", else: ":"

      search =
        if path do
          path
          |> String.split(separator)
          |> Enum.map(&Path.expand(&1, cwd))
          |> Enum.join(separator)
        end

      found =
        if search,
          do: :os.find_executable(String.to_charlist(tool), String.to_charlist(search)),
          else: :os.find_executable(String.to_charlist(tool))

      if found, do: List.to_string(found)
    end
  end

  # Whether the file `program` may be executed: on POSIX systems, it has an execute bit, so a file without one is a tool
  # that never started rather than one `/bin/sh` reports as exit status 126. Windows reads no such bit.
  defp executable?(program) do
    windows?() or
      match?(
        {:ok, %File.Stat{mode: mode}} when Bitwise.band(mode, 0o111) != 0,
        File.stat(program)
      )
  end

  # Refuses arguments a Windows batch file could not receive literally, without quoting their contents.
  defp check_batch_arguments(tool, arguments) do
    if String.ends_with?(String.downcase(tool), [".cmd", ".bat"]) do
      arguments
      |> Enum.with_index(1)
      |> Enum.each(fn {argument, position} ->
        if String.contains?(argument, @batch_syntax) do
          raise ArgumentError,
                "Argument #{position} of a batch file holds a character cmd.exe reads as syntax " <>
                  "(\" % & | < > ^ ! or a line break), which no argument list can pass to it as given: " <>
                  "run cmd.exe itself with the command line you mean, or a program rather than a batch file"
        end
      end)
    end
  end

  @doc false
  # The last `maximum` bytes of `data`, from the start of a line, after a note when anything was left out: a line the
  # cut falls inside is left out whole, since its end alone can hold what its start would have marked, such as a URL's
  # password without its `://`.
  @spec tail(binary(), non_neg_integer()) :: String.t()
  def tail(data, maximum) when byte_size(data) <= maximum, do: String.replace_invalid(data)

  def tail(data, maximum) do
    kept = binary_part(data, byte_size(data) - maximum, maximum)

    kept =
      if binary_part(data, byte_size(data) - maximum - 1, 1) == "\n" do
        kept
      else
        case :binary.match(kept, "\n") do
          {at, 1} -> binary_part(kept, at + 1, byte_size(kept) - at - 1)
          :nomatch -> ""
        end
      end

    @omitted <> String.replace_invalid(kept)
  end

  @doc false
  # What a failed tool said: the end of its stderr or, for a tool that reports errors on stdout, of its stdout.
  @spec said(String.t(), String.t()) :: String.t()
  def said(stdout, stderr) do
    blank = String.trim(String.replace_prefix(stderr, @omitted, "")) == ""
    said = if blank and String.trim(stdout) != "", do: stdout, else: stderr
    said |> String.replace(~r/\A[\r\n]+/, "") |> tail(@shown_bytes) |> String.trim()
  end

  defp one_line(purpose) when is_binary(purpose) do
    case String.split(purpose) do
      [] -> nil
      words -> Enum.join(words, " ")
    end
  end

  defp one_line(_purpose), do: nil

  # `count` bytes for people: `64 MiB`, `1.5 MiB`, `812 KiB`, `96 bytes`.
  defp size(count) when count >= @mebibyte and rem(count, @mebibyte) == 0,
    do: "#{div(count, @mebibyte)} MiB"

  defp size(count) when count >= @mebibyte,
    do: "#{:erlang.float_to_binary(count / @mebibyte, decimals: 1)} MiB"

  defp size(count) when count >= @kibibyte, do: "#{div(count, @kibibyte)} KiB"
  defp size(count), do: "#{count} bytes"

  # What `tool` writing `written` bytes (nil: more than `MAX_STDOUT`) past `limit` says: the run's own `max_stdout:`
  # when that was `limit`, below the extraction's (`extraction`), else the definition's `execution.maxOutputBytes`.
  defp over_words(tool, _limit, nil, _extraction) do
    most = Contract.max_stdout()

    "#{tool} wrote more than #{most} bytes (#{size(most)}) to stdout, the most execution.maxOutputBytes may allow: " <>
      "narrow what the projection extracts (its inputs or execution.scope) or split it into several"
  end

  defp over_words(tool, limit, written, nil) do
    most = Contract.max_stdout()

    "#{tool} wrote #{written} bytes (#{size(written)}) to stdout, more than the extraction's limit of #{limit} bytes " <>
      "(#{size(limit)}), which execution.maxOutputBytes sets: set execution.maxOutputBytes to at least #{written} " <>
      "(it may be up to #{most}, #{size(most)})"
  end

  defp over_words(tool, limit, written, extraction) do
    most = Contract.max_stdout()

    over =
      "#{tool} wrote #{written} bytes (#{size(written)}) to stdout, more than the command's limit of #{limit} bytes " <>
        "(#{size(limit)}), which its max_stdout option sets"

    if written <= extraction do
      "#{over}: set max_stdout to at least #{written} (it may be up to the extraction's limit of #{extraction} bytes, " <>
        "#{size(extraction)})"
    else
      "#{over}: set max_stdout and execution.maxOutputBytes to at least #{written} (execution.maxOutputBytes may be up " <>
        "to #{most}, #{size(most)})"
    end
  end
end
