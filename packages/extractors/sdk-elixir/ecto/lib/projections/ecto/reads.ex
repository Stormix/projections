defmodule Projections.Ecto.Reads do
  @moduledoc false
  # How the stages read the revision's Elixir sources and migrations, from the runner's copy with no links in it: one
  # that can't be read, a link the copy leaves out included, fails the extraction, as the Rust built-in failed it.

  alias Projections.{Extractor, Request}

  # Whether `path`, one of the revision's files, is missing from the runner's copy with no links in it: a link, or a
  # file below one, which the copy leaves out.
  defp left_out?(request, path) do
    case Request.repository(request)["linkFree"] do
      %{"root" => root} when is_binary(root) ->
        relative = Request.repository_path(request, path)
        File.lstat(Path.join([root | String.split(relative, "/")])) == {:error, :enoent}

      _other ->
        false
    end
  end

  @doc false
  # The source at `path`, failing with what to do when it can't be read as one.
  @spec read!(Request.t(), String.t()) :: String.t()
  def read!(request, path) do
    if left_out?(request, path), do: unreadable(path, "Not a regular file: #{path}")
    Request.read_text!(request, path)
  rescue
    error in [Projections.ExtractorInputError] -> unreadable(path, Exception.message(error))
  end

  defp unreadable(path, why) do
    Extractor.fail(
      "An Elixir source can't be read: save it as UTF-8, at most 32 MiB, or leave it out with inputs.paths or inputs.migrations",
      %{message: why, path: path}
    )
  end
end
