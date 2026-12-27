defmodule Projections.ToolProcess do
  @moduledoc false
  # An Erlang port gives a program a pipe for stdin and one for stdout, and no way to close the first while reading the
  # second, or to read its stderr. So on POSIX systems the tool starts through `/bin/sh`, with a script of our own that
  # never changes: it opens the tool's stdin from a file (or /dev/null) and its stderr to a file, and `exec`s the
  # tool's argument list as given, which it never parses. On Windows the tool starts directly: its stderr goes to the
  # extractor's, the run's log, and what it's given on stdin is written to it without closing it.

  alias Projections.Contract

  # On exec failure the shell exits and its trap records that the tool never started; a successful exec replaces the
  # shell without running the trap, even when the tool itself later exits 126 or 127.
  @start ~S(in=$0; err=$1; marker=$2; shift 2; trap 'printf failed > "$marker"' 0; exec "$@" <"$in" 2>"$err")

  @doc false
  # macOS /bin/sh is Bash 3.2, which otherwise exits on a failed exec without running its exit trap. With execfail it
  # goes on to the next command, but its failed exec has already cleared the trap, so that command writes the marker.
  def start_script({:unix, :darwin}),
    do: "shopt -s execfail; " <> @start <> ~S(; printf failed > "$marker"; exit 126)

  def start_script(_), do: @start

  @doc false
  # Runs `program`: what it wrote to stdout, kept up to `limit` bytes, how much it wrote, how it exited (`:not_started`
  # when it couldn't start, nil when it was stopped for writing too much) and the end of its stderr.
  @spec run(String.t(), [String.t()], String.t(), map(), binary() | nil, non_neg_integer()) ::
          {binary(), non_neg_integer(), integer() | :not_started | nil, String.t()}
  def run(program, arguments, cwd, environment, stdin, limit) do
    if windows?() do
      port = open(program, arguments, cwd, environment)
      if port && stdin, do: Port.command(port, stdin)
      {output, counted, status} = if port, do: collect(port, limit), else: {"", 0, :not_started}
      {output, counted, status, ""}
    else
      directory = private_directory()
      input = if stdin, do: Path.join(directory, "stdin"), else: "/dev/null"
      errors = Path.join(directory, "stderr")
      marker = Path.join(directory, "not-started")

      try do
        if stdin, do: File.write!(input, stdin)
        File.write!(errors, "")

        port =
          open(
            "/bin/sh",
            ["-c", start_script(:os.type()), input, errors, marker, program | arguments],
            cwd,
            environment
          )

        {output, counted, status} = if port, do: collect(port, limit), else: {"", 0, :not_started}
        status = if File.exists?(marker), do: :not_started, else: status
        {output, counted, status, Projections.Tool.tail(read_end(errors), Contract.max_stderr())}
      after
        File.rm_rf(directory)
      end
    end
  end

  # A directory of this run's own for the tool's stdin and stderr: created afresh under the temporary directory, so no
  # other process's file or link is there, with a name no one can guess, and readable by this user alone.
  defp private_directory do
    name = "projections-tool-" <> Base.encode16(:crypto.strong_rand_bytes(16), case: :lower)
    directory = Path.join(System.tmp_dir!(), name)

    case :file.make_dir(directory) do
      :ok ->
        File.chmod!(directory, 0o700)
        directory

      {:error, :eexist} ->
        private_directory()

      {:error, reason} ->
        raise File.Error,
          reason: reason,
          action: "make a directory for a tool's stdin and stderr",
          path: directory
    end
  end

  # The port running `program`, or nil when it couldn't start.
  defp open(program, arguments, cwd, environment) do
    # Exactly the environment given: every other variable this process has is unset.
    unset =
      for {name, _} <- System.get_env(),
          not Map.has_key?(environment, name),
          do: {String.to_charlist(name), false}

    given =
      for {name, value} <- environment, do: {String.to_charlist(name), String.to_charlist(value)}

    Port.open({:spawn_executable, program}, [
      :binary,
      :exit_status,
      :use_stdio,
      :hide,
      args: arguments,
      cd: cwd,
      env: unset ++ given
    ])
  rescue
    ErlangError -> nil
  end

  # What the tool writes to stdout, kept up to `limit` bytes, with how much it wrote, up to past `MAX_STDOUT`, and how
  # it exited.
  defp collect(port, limit), do: collect(port, limit, [], 0)

  defp collect(port, limit, kept, counted) do
    receive do
      {^port, {:data, chunk}} ->
        counted = counted + byte_size(chunk)
        kept = if counted <= limit, do: [kept | chunk], else: kept

        if counted > Contract.max_stdout() do
          # The tool is stopped rather than read further: it would otherwise wait on a full pipe.
          stop(port)
          {IO.iodata_to_binary(kept), counted, nil}
        else
          collect(port, limit, kept, counted)
        end

      {^port, {:exit_status, status}} ->
        {IO.iodata_to_binary(kept), counted, status}
    end
  end

  defp stop(port) do
    case Port.info(port, :os_pid) do
      {:os_pid, pid} when not is_nil(pid) ->
        System.cmd("kill", ["-KILL", Integer.to_string(pid)], stderr_to_stdout: true)

      _ ->
        :ok
    end

    Port.close(port)
  rescue
    _ -> :ok
  end

  # The end of the file `path`: its last `MAX_STDERR` bytes and one more, to tell whether the cut falls between lines.
  defp read_end(path) do
    size = File.stat!(path).size
    keep = min(size, Contract.max_stderr() + 1)
    {:ok, device} = :file.open(path, [:read, :binary, :raw])

    try do
      {:ok, data} = if keep == 0, do: {:ok, ""}, else: :file.pread(device, size - keep, keep)
      data
    after
      :file.close(device)
    end
  end

  defp windows?, do: match?({:win32, _}, :os.type())
end
