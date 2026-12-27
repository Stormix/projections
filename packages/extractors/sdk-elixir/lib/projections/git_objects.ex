defmodule Projections.GitObjects do
  @moduledoc false
  # The examined revision read from Git's object store, with nothing on disk (`repository.mode` `git-objects`): its tree
  # listed with `git ls-tree` and its blobs read, on demand, with one `git cat-file --batch`, as the Rust SDK reads
  # them. A process holds the batch's port, so any process of the extractor may read through it, one read at a time.

  use GenServer

  # The tree entries that are files: regular files, executables and symbolic links. A submodule's gitlink, or any
  # other special entry, isn't one.
  @file_modes ["100644", "100755", "120000"]
  # A symbolic link's mode: listed, as Git lists it, but never read.
  @symlink "120000"
  # How long a read may wait for Git.
  @timeout :infinity
  # How long the batch may write nothing in the middle of a blob before the read gives up on it, in milliseconds: a
  # corrupt object can leave `git cat-file --batch` short of the bytes its header promised, waiting for its next line.
  @idle_milliseconds 60_000

  @doc false
  # A reader of the tree `tree` in the Git directory `directory`, its files listed, that lives as long as `owner`, the
  # process that owns the request: never linked to whichever process asked first, so one that crashes takes no reader
  # the request's other processes share.
  @spec start(String.t(), String.t(), pid()) :: GenServer.on_start()
  def start(directory, tree, owner) do
    unless is_binary(tree) and tree =~ ~r/\A[0-9a-fA-F]{40,}\z/ do
      raise Projections.RequestError, "repository.git.tree must be a Git object ID"
    end

    unless is_binary(directory) and directory != "" do
      raise Projections.RequestError, "A git-objects request names no repository.git.directory"
    end

    GenServer.start(__MODULE__, {directory, tree, listed(directory, tree), owner})
  end

  @doc false
  # The examined commit's reader, in `git-objects` mode (`repository.git`), started once per request, whichever process
  # asks first, and again should it have ended.
  @spec of(Projections.Request.t()) :: pid()
  def of(%Projections.Request{state: state} = request) do
    case :ets.lookup(state, :git_objects) do
      [{_, reader} = entry] ->
        if Process.alive?(reader) do
          reader
        else
          :ets.delete_object(state, entry)
          of(request)
        end

      [] ->
        git = Projections.Request.repository(request)["git"] || %{}
        {:ok, reader} = start(git["directory"], git["tree"], :ets.info(state, :owner))

        if :ets.insert_new(state, {:git_objects, reader}) do
          reader
        else
          GenServer.stop(reader)
          of(request)
        end
    end
  end

  @doc false
  # The tree's files, repository-relative, in byte order.
  @spec files(pid()) :: [String.t()]
  def files(reader), do: GenServer.call(reader, :files, @timeout)

  @doc false
  # The bytes of the regular file `relative` (repository-relative), at most `max_bytes`: `{:error, why}` for one the
  # tree doesn't have, a symbolic link, which reads never follow, or one larger.
  @spec read(pid(), String.t(), non_neg_integer()) :: {:ok, binary()} | {:error, String.t()}
  def read(reader, relative, max_bytes),
    do: GenServer.call(reader, {:read, relative, max_bytes}, @timeout)

  # Each file of the tree, by its repository-relative path: its mode and blob.
  defp listed(directory, tree) do
    directory
    |> Projections.Git.run!(["ls-tree", "-r", "-z", "--full-tree", tree])
    |> String.split(<<0>>, trim: true)
    |> Enum.reduce(%{}, fn line, entries ->
      unless String.valid?(line), do: raise("Git tree paths are not UTF-8")

      case String.split(line, "\t", parts: 2) do
        [record, name] ->
          case String.split(record) do
            [mode, "blob", blob] when mode in @file_modes ->
              if windows?() and Projections.Paths.windows_reserved?(name),
                do: entries,
                else: Map.put(entries, name, {mode, blob})

            [_mode, _kind, _object] ->
              entries

            _ ->
              raise "Invalid Git tree entry"
          end

        _ ->
          raise "Invalid Git tree entry"
      end
    end)
  end

  defp windows?, do: match?({:win32, _}, :os.type())

  @impl true
  def init({directory, tree, entries, owner}) do
    Process.monitor(owner)
    {:ok, %{directory: directory, tree: tree, entries: entries, port: nil, owner: owner}}
  end

  @impl true
  def handle_call(:files, _from, state),
    do: {:reply, state.entries |> Map.keys() |> Enum.sort(), state}

  def handle_call({:read, relative, max_bytes}, _from, state) do
    case Map.fetch(state.entries, relative) do
      :error ->
        {:reply, {:error, "Cannot open extractor input #{relative}"}, state}

      {:ok, {@symlink, _blob}} ->
        {:reply, {:error, "Not a regular file: #{relative}"}, state}

      {:ok, {_mode, blob}} ->
        read_blob(state, relative, blob, max_bytes)
    end
  end

  # The reply to a read of `blob`: Git that can't start, or a batch that ends mid-read (a corrupt object, say), is an
  # error the read returns, never one that ends the reader; the next read starts another batch.
  defp read_blob(state, relative, blob, max_bytes) do
    state = started(state)

    try do
      case blob(state.port, blob, max_bytes, state.tree) do
        {:ok, data} ->
          {:reply, {:ok, data}, state}

        {:error, why} ->
          {:reply, {:error, "Cannot read extractor input #{relative}: #{why}"}, state}
      end
    rescue
      error in RuntimeError ->
        {:reply, {:error, "Cannot read extractor input #{relative}: #{Exception.message(error)}"},
         closed(state)}
    end
  rescue
    error in [RuntimeError, ErlangError] ->
      {:reply, {:error, "Cannot read extractor input #{relative}: #{Exception.message(error)}"},
       state}
  end

  # The state with its batch closed, if it still runs.
  defp closed(%{port: nil} = state), do: state

  defp closed(state) do
    try do
      Port.close(state.port)
    rescue
      ArgumentError -> :ok
    end

    %{state | port: nil}
  end

  @impl true
  # The batch ended: the next read starts another.
  def handle_info({port, {:exit_status, _status}}, %{port: port} = state),
    do: {:noreply, %{state | port: nil}}

  # The request's owner ended, and the request with it.
  def handle_info({:DOWN, _ref, :process, owner, _reason}, %{owner: owner} = state),
    do: {:stop, :normal, state}

  def handle_info(_message, state), do: {:noreply, state}

  # The `git cat-file --batch` that reads blob IDs from its standard input, started when first needed.
  defp started(%{port: nil} = state) do
    {argv, environment} = Projections.Git.command(state.directory, ["cat-file", "--batch"])

    git =
      System.find_executable("git") ||
        raise "Could not start git, which reading the revision needs"

    environment =
      for {name, value} <- environment, do: {String.to_charlist(name), String.to_charlist(value)}

    port =
      Port.open({:spawn_executable, git}, [
        :binary,
        :exit_status,
        :use_stdio,
        :hide,
        args: argv,
        env: environment
      ])

    %{state | port: port}
  end

  defp started(state), do: state

  # The blob `blob`, from the batch: its header, then its bytes and a newline.
  defp blob(port, blob, max_bytes, tree) do
    Port.command(port, blob <> "\n")
    {header, rest} = line(port, "")

    case String.split(header) do
      [^blob, "blob", size] ->
        size = String.to_integer(size)

        if size > max_bytes do
          # Consumed, so the next read stays in step.
          skip(port, byte_size(rest), size + 1)
          {:error, "exceeds #{max_bytes} bytes"}
        else
          {data, _rest} = take(port, rest, size + 1)

          if binary_part(data, size, 1) == "\n",
            do: {:ok, binary_part(data, 0, size)},
            else: {:error, "Truncated Git object #{blob}"}
        end

      _ ->
        {:error, "Git object #{blob} is missing from the tree #{tree}"}
    end
  end

  # The batch's next line, and what it wrote after it.
  defp line(port, buffer) do
    case :binary.split(buffer, "\n") do
      [line, rest] -> {line, rest}
      [_partial] -> line(port, buffer <> receive_data(port))
    end
  end

  # `count` bytes of the batch's output, and what it wrote after them.
  defp take(_port, buffer, count) when byte_size(buffer) >= count,
    do: {binary_part(buffer, 0, count), binary_part(buffer, count, byte_size(buffer) - count)}

  defp take(port, buffer, count), do: take(port, buffer <> receive_data(port), count)

  # Reads and drops the batch's output until `count` bytes have come, `held` of them already.
  defp skip(_port, held, count) when held >= count, do: :ok
  defp skip(port, held, count), do: skip(port, held + byte_size(receive_data(port)), count)

  defp receive_data(port) do
    idle =
      Application.get_env(:githubnext_projections, :git_idle_milliseconds, @idle_milliseconds)

    receive do
      {^port, {:data, data}} -> data
      {^port, {:exit_status, status}} -> raise "git exited with exit code #{status}"
    after
      idle -> raise "git wrote nothing for #{idle} ms in the middle of an object"
    end
  end
end
