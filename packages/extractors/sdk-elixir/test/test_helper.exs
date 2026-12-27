# Tests tagged :unix run tools through /bin/sh scripts, which Windows can't run.
ExUnit.start(exclude: if(match?({:win32, _}, :os.type()), do: [:unix], else: []))
