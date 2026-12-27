defmodule Projections.RequestError do
  @moduledoc """
  The extractor request can't be read, or doesn't say what the extractor asked of it: it isn't
  JSON, speaks another protocol version, or has no `repository.root` to read the revision from.
  The message is the one every SDK says.
  """
  defexception [:message]
end

defmodule Projections.TrustRequiredError do
  @moduledoc """
  The extractor was to run ecosystem tools or repository code in a run that isn't trusted:
  Projections runs it trusted only with `--trust`.
  """
  defexception [:message]
end

defmodule Projections.ExtractorInputError do
  @moduledoc """
  A path of the examined revision the extractor may not read, saying why: it leaves the
  repository, traverses a symlink, has a parent that isn't a directory, can't be accessed, is
  outside the declared scope, or isn't one of the revision's files. `path` is the path the
  extractor gave.
  """
  defexception [:message, :path]
end

defmodule Projections.ExtractorFailedError do
  @moduledoc """
  The extractor failed for `summary`, the first error it found being `first` (a
  `Projections.Diagnostic`, or nil): what `Projections.Extractor.fail/2` raises. The failure
  report says both, as given, wherever it is raised, even as the `cause` of another exception.
  """
  defexception [:summary, :first]

  @type t :: %__MODULE__{summary: String.t(), first: Projections.Diagnostic.t() | nil}

  @impl true
  def message(%__MODULE__{summary: summary, first: nil}), do: summary

  def message(%__MODULE__{summary: summary, first: first}) do
    stop = if String.ends_with?(summary, [".", "!", "?", ":"]), do: "", else: "."
    "#{summary}#{stop} First: #{Projections.Diagnostic.text(first)}"
  end
end

defmodule Projections.StageFailedError do
  @moduledoc """
  A stage of a `Projections.Pipeline` failed: `stage` names it, and `cause` is what it raised (an
  exception, or `{kind, value}` for a value it threw or an exit). A failure's summary says which
  stage failed, in the SDK's words, never what its cause says.
  """
  defexception [:stage, :cause]

  @type t :: %__MODULE__{stage: String.t(), cause: Exception.t() | {:throw | :exit, term()}}

  @impl true
  def message(%__MODULE__{stage: stage, cause: cause}),
    do: "The stage `#{stage}` failed: #{said(cause)}"

  defp said({kind, value}), do: Exception.format_banner(kind, value)
  defp said(cause), do: Exception.message(cause)
end
