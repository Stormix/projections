# `tools test --filter NAME` runs only the test whose full name is NAME, which it passes in PROJECTIONS_TEST_FILTER,
# never on Windows' cmd.exe command line.
case System.get_env("PROJECTIONS_TEST_FILTER") do
  nil -> ExUnit.start()
  name -> ExUnit.start(exclude: [:test], include: [test: name])
end
