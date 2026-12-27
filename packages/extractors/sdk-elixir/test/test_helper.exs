# Tests tagged :unix run tools through /bin/sh scripts, which Windows can't run. `tools test --filter NAME` runs only
# the test whose full name is NAME, which it passes in PROJECTIONS_TEST_FILTER, never on Windows' cmd.exe command line.
unix = if match?({:win32, _}, :os.type()), do: [:unix], else: []

case System.get_env("PROJECTIONS_TEST_FILTER") do
  nil -> ExUnit.start(exclude: unix)
  name -> ExUnit.start(exclude: [:test | unix], include: [test: name])
end
