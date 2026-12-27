defmodule Projections.ToolOutput do
  @moduledoc """
  What a tool `Projections.Request.run/4` ran wrote, when it ran to a usable result: its `stdout`,
  as UTF-8, and the end of its `stderr` (its last `Projections.Contract.max_stderr/0` bytes, from
  the start of a line, after a note when it wrote more).
  """
  defstruct [:stdout, :stderr]
  @type t :: %__MODULE__{stdout: String.t(), stderr: String.t()}
end

defmodule Projections.ToolNotStartedError do
  @moduledoc """
  A tool `Projections.Request.run/4` was to run didn't start: it doesn't exist, isn't executable,
  or its working directory is missing. A failure's summary says `Could not start <tool>`, led by
  the run's `purpose`.
  """
  defexception [:tool, :purpose]

  @impl true
  def message(%__MODULE__{tool: tool}), do: "Could not start #{tool}"
end

defmodule Projections.ToolFailedError do
  @moduledoc """
  A tool `Projections.Request.run/4` ran failed: it exited with `exit_status`, not 0. Its message
  ends with what it said: the end of its `stderr`, else of its `stdout`. A failure's summary says
  only `<tool> exited with exit code <status>`, led by the run's `purpose`, never what it wrote.
  """
  defexception [:tool, :purpose, :exit_status, :stdout, :stderr]

  @impl true
  def message(%__MODULE__{} = error) do
    words = Projections.Tool.summary(error)

    case Projections.Tool.said(error.stdout || "", error.stderr || "") do
      "" -> words
      said -> "#{words}: #{said}"
    end
  end
end

defmodule Projections.ToolOutputTooLargeError do
  @moduledoc """
  A tool `Projections.Request.run/4` ran wrote more to stdout than the extraction may read, or than
  its run allowed (`max_stdout:`): its message says which setting raises the `limit` (the run's
  `max_stdout:` or the definition's `execution.maxOutputBytes`), or that none can. `written` is how
  much it wrote, nil when that was more than `Projections.Contract.max_stdout/0`;
  `extraction_limit` is the extraction's limit when the run's own, lower `max_stdout:` was `limit`.
  """
  defexception [:tool, :purpose, :limit, :written, :extraction_limit]

  @impl true
  def message(%__MODULE__{} = error), do: Projections.Tool.summary(error)
end

defmodule Projections.ToolError do
  @moduledoc """
  A tool `Projections.Request.run/4` ran that couldn't run to a usable result for another reason:
  it wrote stdout that isn't UTF-8.
  """
  defexception [:tool, :purpose, :message]
end
