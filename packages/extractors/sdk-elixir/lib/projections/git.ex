defmodule Projections.Git do
  @moduledoc false
  # Git as the SDK runs it to read a revision: configured as the runner configures it, with no system or global
  # configuration, hooks, pager, filesystem monitor, replacement objects, optional locks, prompts or fetching of
  # missing objects.

  # The file Git reads as an empty configuration on this platform.
  defp no_configuration, do: if(match?({:win32, _}, :os.type()), do: "NUL", else: "/dev/null")

  @doc false
  # Git's arguments for `arguments` in the Git directory `directory`, and its environment.
  @spec command(String.t(), [String.t()]) :: {[String.t()], [{String.t(), String.t()}]}
  def command(directory, arguments) do
    argv = [
      "--git-dir",
      directory,
      "--no-pager",
      "-c",
      "core.fsmonitor=false",
      "-c",
      "core.hooksPath=" <> no_configuration()
    ]

    environment = [
      {"GIT_CONFIG_NOSYSTEM", "1"},
      {"GIT_CONFIG_GLOBAL", no_configuration()},
      {"GIT_NO_REPLACE_OBJECTS", "1"},
      {"GIT_OPTIONAL_LOCKS", "0"},
      {"GIT_TERMINAL_PROMPT", "0"},
      {"GIT_NO_LAZY_FETCH", "1"}
    ]

    {argv ++ arguments, environment}
  end

  @doc false
  # What `git` writes to stdout for `arguments` in the Git directory `directory`; raises when it can't start or fails,
  # what it wrote to stderr going to the run's log.
  @spec run!(String.t(), [String.t()]) :: binary()
  def run!(directory, arguments) do
    {argv, environment} = command(directory, arguments)

    git =
      System.find_executable("git") ||
        raise "Could not start git, which reading the revision needs"

    case System.cmd(git, argv, env: environment, stderr_to_stdout: false) do
      {output, 0} -> output
      {_output, status} -> raise "git exited with exit code #{status}"
    end
  end
end
