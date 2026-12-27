defmodule Projections.Paths do
  @moduledoc false
  # Paths in the examined revision (the paths-and-processes tier, docs/contracts/extractors.md#conformance):
  # repository-relative paths that never leave the repository, as the Rust SDK's `paths` and the other SDKs' do.

  alias Projections.ExtractorInputError

  # The characters Windows doesn't allow in a file's name; with a trailing dot or space and the reserved device names,
  # the runner skips such paths there, and so does reading a Git tree.
  @windows_forbidden ~w(< > : " | ? * \\)
  @windows_reserved ~w(CON PRN AUX NUL)
  @windows_numbered ~w(COM LPT)
  @windows_ports ~w(1 2 3 4 5 6 7 8 9 ¹ ² ³)

  defp windows?, do: match?({:win32, _}, :os.type())

  # What separates a path's segments: `\` only on Windows; elsewhere it is a character of a file's name, as Git and
  # the file system treat it.
  defp separators, do: if(windows?(), do: ["/", "\\"], else: ["/"])

  defp split(path), do: String.split(path, separators())

  # Whether `path` holds a NUL or starts at a root, or on Windows holds a `:` anywhere: a drive, which a join starts
  # again from wherever it is, or an alternate data stream.
  defp leaves_at_once?(path) do
    String.contains?(path, <<0>>) or String.starts_with?(path, separators()) or
      (windows?() and String.contains?(path, ":"))
  end

  defp outside(relative),
    do: %ExtractorInputError{
      message: "Path must stay within the repository: #{relative}",
      path: relative
    }

  @doc false
  # The segments of the repository-relative `relative`, without `.` and empty ones, refusing one that leaves it.
  @spec segments(String.t()) :: [String.t()]
  def segments(relative) do
    segments = relative |> split() |> Enum.reject(&(&1 in ["", "."]))
    if leaves_at_once?(relative) or ".." in segments, do: raise(outside(relative)), else: segments
  end

  @doc false
  # `relative`, a repository-relative path, as a `/`-separated one: `.` and empty segments drop, and the repository's
  # root is "".
  @spec normalize(String.t()) :: String.t()
  def normalize(relative), do: relative |> segments() |> Enum.join("/")

  @doc false
  # `relative`, a path in the project `project`, as a repository-relative `/`-separated path, joined lexically: `.` and
  # empty segments drop, and each `..` climbs one directory, out of the project if it must, but never out of the
  # repository.
  @spec join(String.t(), String.t()) :: String.t()
  def join(project, relative) do
    unless is_binary(relative),
      do: raise(ArgumentError, "A path is a string, not #{inspect(relative)}")

    if leaves_at_once?(project) or leaves_at_once?(relative), do: raise(outside(relative))

    (split(project) ++ split(relative))
    |> Enum.reduce([], fn
      part, parts when part in ["", "."] -> parts
      "..", [] -> raise outside(relative)
      "..", [_ | parts] -> parts
      part, parts -> [part | parts]
    end)
    |> Enum.reverse()
    |> Enum.join("/")
  end

  @doc false
  # The file or directory `relative` (repository-relative) names under `root`, checked segment by segment: every parent
  # is a directory, none is a symlink (on Windows, a junction too), and the path itself exists and isn't one, unless
  # `allow_missing`. An error's `path` is `given`, the path as the extractor gave it.
  @spec resolve(String.t(), String.t(), String.t(), boolean()) :: String.t()
  def resolve(root, relative, given, allow_missing) do
    cannot = %ExtractorInputError{
      message: "Cannot access extractor input #{relative}",
      path: given
    }

    case segments(relative) do
      [] ->
        unless allow_missing or File.dir?(root), do: raise(cannot)
        root

      segments ->
        last = length(segments) - 1

        segments
        |> Enum.with_index()
        |> Enum.reduce(root, fn {segment, index}, cursor ->
          path = Path.join(cursor, segment)

          case File.lstat(path) do
            {:ok, %File.Stat{type: :symlink}} ->
              raise %ExtractorInputError{
                message: "Extractor input may not traverse symlinks: #{relative}",
                path: given
              }

            {:ok, %File.Stat{type: type}} when type != :directory and index < last ->
              raise %ExtractorInputError{
                message: "Extractor input parent must be a directory: #{relative}",
                path: given
              }

            {:ok, _} ->
              path

            {:error, :enoent} when allow_missing ->
              path

            {:error, _} ->
              raise cannot
          end
        end)
    end
  end

  @doc false
  # Whether Windows can't create the file `name`: a character it doesn't allow, a trailing dot or space, or a reserved
  # device name in one of its segments.
  @spec windows_reserved?(String.t()) :: boolean()
  def windows_reserved?(name) do
    name
    |> String.split("/")
    |> Enum.any?(fn segment ->
      stem = segment |> String.split(".") |> hd() |> String.trim_trailing(" ") |> String.upcase()
      {prefix, port} = String.split_at(stem, 3)

      String.contains?(segment, @windows_forbidden) or
        String.match?(segment, ~r/[\x00-\x1f]/) or
        String.ends_with?(segment, [".", " "]) or
        stem in @windows_reserved or
        (prefix in @windows_numbered and port in @windows_ports)
    end)
  end
end
