defmodule Projections.RevisionFiles do
  @moduledoc false
  # The examined revision's own files, repository-relative and `/`-separated: those the runner listed
  # (`repository.files`), else those of the commit's tree it gives as Git objects, else a walk of a materialized copy,
  # else what Git lists in a checkout.

  alias Projections.Words

  @git_objects "git-objects"

  @doc false
  @spec names(map()) :: [String.t()]
  def names(repository) do
    listing = get_in(repository, ["files", "file"])

    cond do
      is_binary(listing) and listing != "" -> listed_before(listing)
      repository["mode"] == @git_objects -> tree(repository["git"] || %{})
      repository["mode"] == "materialized" -> walk(root!(repository), "")
      true -> listed(root!(repository))
    end
  end

  defp root!(repository) do
    case repository["root"] do
      root when is_binary(root) and root != "" -> root
      _ -> raise Projections.RequestError, Words.say(:no_root)
    end
  end

  # The revision's own files the runner listed in `file` (`repository.files.file`): a JSON array of paths.
  defp listed_before(file) do
    names = file |> File.read!() |> Projections.JSON.decode!()

    if is_list(names) and Enum.all?(names, &is_binary/1) do
      names
    else
      raise Projections.RequestError, Words.say(:file_list_not_paths, file: file)
    end
  end

  # Files and symlinks under `directory`, `/`-separated and relative to it, without following symlinked directories.
  defp walk(directory, prefix) do
    directory
    |> File.ls!()
    |> Enum.flat_map(fn entry ->
      path = Path.join(directory, entry)

      case File.lstat(path) do
        {:ok, %File.Stat{type: :directory}} -> walk(path, prefix <> entry <> "/")
        {:ok, %File.Stat{type: type}} when type in [:regular, :symlink] -> [prefix <> entry]
        _ -> []
      end
    end)
  end

  # What Git lists in the checkout `directory`, relative to it: tracked files and untracked ones it doesn't ignore. A
  # tracked file deleted from the working tree is listed too, and a nested repository as `name/`: neither is a file.
  defp listed(directory) do
    directory
    |> git(
      [
        "-c",
        "core.fsmonitor=false",
        "ls-files",
        "-z",
        "--cached",
        "--others",
        "--exclude-standard"
      ],
      []
    )
    |> String.split(<<0>>, trim: true)
    |> Enum.filter(fn name ->
      not String.ends_with?(name, "/") and
        match?(
          {:ok, %File.Stat{type: type}} when type in [:regular, :symlink],
          File.lstat(Path.join(directory, name))
        )
    end)
  end

  # The files of the commit's tree the runner gives as Git objects (`repository.git`): its blobs and symbolic links,
  # never a submodule, which isn't a file.
  defp tree(%{"directory" => directory, "tree" => tree})
       when is_binary(directory) and is_binary(tree) do
    File.cwd!()
    |> git(["ls-tree", "-r", "-z", "--full-tree", tree], [
      {"GIT_DIR", directory},
      {"GIT_NO_REPLACE_OBJECTS", "1"}
    ])
    |> String.split(<<0>>, trim: true)
    |> Enum.flat_map(fn entry ->
      [mode_and_type, name] = String.split(entry, "\t", parts: 2)

      case String.split(mode_and_type, " ") do
        [_mode, "blob", _object] -> [name]
        _ -> []
      end
    end)
  end

  defp tree(_git),
    do:
      raise(
        Projections.RequestError,
        "This request's repository.git names no Git directory and tree to read"
      )

  defp git(directory, arguments, environment) do
    case System.cmd("git", arguments, cd: directory, env: environment, stderr_to_stdout: false) do
      {output, 0} ->
        output

      {_output, status} ->
        raise "git #{Enum.join(arguments, " ")} exited with exit code #{status}"
    end
  end
end
