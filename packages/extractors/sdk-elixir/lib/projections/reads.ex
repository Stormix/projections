defmodule Projections.Reads do
  @moduledoc false
  # Reading a file of the examined revision (Projections.Request.read_file!/3): only one of its own files, within the
  # declared scope, from its Git objects or from the runner's copy with no links in it, never through a symlink.

  alias Projections.{ExtractorInputError, Paths, Request}

  @git_objects "git-objects"
  # How much of a file one read takes.
  @chunk_bytes 64 * 1024

  @doc false
  @spec read!(Request.t(), String.t(), non_neg_integer()) :: binary()
  def read!(request, relative, max_bytes) do
    normalized = Request.repository_path(request, relative)
    repository = Request.repository(request)
    in_scope!(request, normalized, relative, repository["scope"])

    if repository["mode"] == @git_objects do
      case Projections.GitObjects.read(Projections.GitObjects.of(request), normalized, max_bytes) do
        {:ok, data} ->
          data

        {:error, why} ->
          raise ExtractorInputError, message: why, path: relative
      end
    else
      copy = link_free_root(repository)

      unless MapSet.member?(Request.revision_set(request), normalized),
        do: raise(not_revision(normalized, relative))

      read_copied(copy, normalized, relative, max_bytes)
    end
  end

  # The repository-relative `normalized` path, when the extractor may read it: within `scope`, when the definition
  # declares one. The scope is indexed once per request, and each read looks up the path and its parents.
  defp in_scope!(_request, _normalized, _relative, scope) when not is_list(scope), do: :ok

  defp in_scope!(request, normalized, relative, scope) do
    paths = Request.scope_set(request)
    parts = String.split(normalized, "/")

    unless Enum.any?(
             1..length(parts),
             &MapSet.member?(paths, parts |> Enum.take(&1) |> Enum.join("/"))
           ) do
      raise ExtractorInputError,
        message:
          "The extractor read #{normalized}, outside its declared scope (#{Enum.map_join(scope, ", ", &Paths.normalize/1)}); declare it in the definition's scope",
        path: relative
    end
  end

  # The runner's copy of the revision's files with no link in it (`repository.linkFree.root`): the only place on disk
  # the SDK reads, since Erlang can't open a file without following a link at some component.
  defp link_free_root(repository) do
    case repository["linkFree"] do
      %{"root" => root} when is_binary(root) and root != "" ->
        if Path.type(root) == :absolute,
          do: root,
          else:
            raise(
              Projections.RequestError,
              "The extractor request's repository.linkFree.root must be absolute, not #{root}"
            )

      _ ->
        raise ExtractorInputError,
          message:
            "Erlang can't open a file without following a symlink at some component of its path, so the Elixir SDK " <>
              "reads the revision's files only from the runner's copy with no links in it: name every operating " <>
              "system in the definition's extractor.linkFree, [\"linux\", \"macos\", \"windows\"]",
          path: nil
    end
  end

  defp not_revision(normalized, relative) do
    %ExtractorInputError{
      message:
        "#{normalized} is not a file of the examined revision (it doesn't exist, or Git ignores it)",
      path: relative
    }
  end

  # The bytes of `normalized` in the runner's copy, at most `max_bytes`: a regular file, which the copy only holds.
  defp read_copied(copy, normalized, relative, max_bytes) do
    path = Path.join([copy | String.split(normalized, "/")])

    case File.lstat(path) do
      {:ok, %File.Stat{type: :regular, size: size}} when size > max_bytes ->
        raise ExtractorInputError,
          message:
            "Cannot read extractor input #{relative}: #{reason("exceeds #{max_bytes} bytes")}",
          path: relative

      {:ok, %File.Stat{type: :regular}} ->
        bounded(path, relative, max_bytes)

      {:ok, _} ->
        raise ExtractorInputError,
          message: "Cannot read extractor input #{relative}: #{reason("not a regular file")}",
          path: relative

      {:error, reason} ->
        raise ExtractorInputError,
          message: "Cannot read extractor input #{relative}: #{reason(reason)}",
          path: relative
    end
  end

  defp reason(why) when is_binary(why), do: why
  defp reason(why), do: why |> :file.format_error() |> List.to_string()

  # The file read to its end, a chunk past the bound at most: it may grow while it is read.
  defp bounded(path, relative, max_bytes) do
    case :file.open(path, [:read, :binary, :raw]) do
      {:ok, device} ->
        try do
          read_chunks(device, [], 0, relative, max_bytes)
        after
          :file.close(device)
        end

      {:error, why} ->
        raise ExtractorInputError,
          message: "Cannot read extractor input #{relative}: #{reason(why)}",
          path: relative
    end
  end

  defp read_chunks(device, chunks, size, relative, max_bytes) do
    case :file.read(device, @chunk_bytes) do
      {:ok, chunk} when size + byte_size(chunk) > max_bytes ->
        raise ExtractorInputError,
          message:
            "Cannot read extractor input #{relative}: #{reason("exceeded #{max_bytes} bytes while reading")}",
          path: relative

      {:ok, chunk} ->
        read_chunks(device, [chunk | chunks], size + byte_size(chunk), relative, max_bytes)

      :eof ->
        chunks |> Enum.reverse() |> IO.iodata_to_binary()

      {:error, reason} ->
        raise ExtractorInputError,
          message: "Cannot read extractor input #{relative}: #{reason(reason)}",
          path: relative
    end
  end
end
