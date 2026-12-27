defmodule Projections.ToolTest do
  use ExUnit.Case, async: true

  import Projections.Test.Requests

  alias Projections.{Request, ToolFailedError, ToolNotStartedError, ToolOutputTooLargeError}

  setup {Projections.Test.Requests, :tmp_dir}

  setup %{tmp_dir: root} do
    write = fn name, script ->
      path = Path.join(root, name)
      File.write!(path, "#!/bin/sh\n" <> script)
      File.chmod!(path, 0o755)
      path
    end

    %{root: root, write: write}
  end

  @tag :unix
  test "runs a tool with its arguments as given, its stdin, and exactly the environment it's given",
       %{root: root, write: write} do
    tool =
      write.(
        "tool",
        ~S(printf '%s|' "$@"; cat; printf '|%s|%s' "${GRANTED-unset}" "${HIDDEN-unset}")
      )

    System.put_env("GRANTED", "yes")
    System.put_env("HIDDEN", "secret")
    request = request(root, %{"execution" => %{"environment" => ["GRANTED"]}})
    output = Request.run(request, tool, ["a b", "$HOME", "'q'"], stdin: "in")
    assert output.stdout == "a b|$HOME|'q'|in|yes|unset"
  end

  @tag :unix
  test "a tool that fails keeps the end of its stderr, and its summary says only how it ended", %{
    root: root,
    write: write
  } do
    tool = write.("fails", "echo 'secret on stderr' >&2\nexit 3\n")

    error =
      assert_raise ToolFailedError, fn ->
        Request.run(request(root), tool, [], purpose: "Reading\n the widgets")
      end

    assert error.exit_status == 3
    assert error.stderr == "secret on stderr\n"
    assert Exception.message(error) =~ "secret on stderr"

    assert Projections.FailureSummary.of(error, :sdk) ==
             "Reading the widgets failed: #{tool} exited with exit code 3"
  end

  @tag :unix
  test "a tool that writes more than its run allows fails, saying which setting raises it", %{
    root: root,
    write: write
  } do
    tool = write.("loud", "printf 'abc'\n")

    error =
      assert_raise ToolOutputTooLargeError, fn ->
        Request.run(request(root), tool, [], max_stdout: 2)
      end

    assert error.written == 3
    assert Exception.message(error) =~ "set max_stdout to at least 3"
  end

  test "a tool that isn't there didn't start, and an untrusted run starts none", %{root: root} do
    assert_raise ToolNotStartedError, fn ->
      Request.run(request(root), "projections-no-such-tool")
    end

    unless match?({:win32, _}, :os.type()) do
      File.write!(Path.join(root, "not-executable"), "#!/bin/sh\n")
      File.chmod!(Path.join(root, "not-executable"), 0o644)

      assert_raise ToolNotStartedError, fn ->
        Request.run(request(root), "./not-executable")
      end
    end

    untrusted = %{
      request(root)
      | json: put_in(request(root).json, ["capabilities", "trusted"], false)
    }

    assert_raise Projections.TrustRequiredError, fn ->
      Request.run(untrusted, "projections-no-such-tool")
    end
  end

  @tag :unix
  test "relative and empty PATH entries are resolved from the tool's working directory", %{
    root: root,
    write: write
  } do
    File.mkdir_p!(Path.join(root, "bin"))
    write.("bin/path-tool", "printf found")
    write.("local-tool", "printf local")

    assert Request.run(request(root), "path-tool", [], env: %{"PATH" => "./bin"}).stdout ==
             "found"

    assert Request.run(request(root), "local-tool", [], env: %{"PATH" => ""}).stdout == "local"
  end

  @tag :unix
  test "an exec failure is distinct from a tool exiting 126 or 127", %{root: root, write: write} do
    broken = Path.join(root, "broken")
    File.write!(broken, "#!/no-such-projections-interpreter\n")
    File.chmod!(broken, 0o755)
    assert_raise ToolNotStartedError, fn -> Request.run(request(root), broken) end

    for status <- [126, 127] do
      tool = write.("exit-#{status}", "exit #{status}")
      error = assert_raise ToolFailedError, fn -> Request.run(request(root), tool) end
      assert error.exit_status == status
    end
  end

  @tag :unix
  test "the macOS shell marks an exec failure but not a tool's exit", %{root: root, write: write} do
    broken = Path.join(root, "broken")
    marker = Path.join(root, "marker")
    errors = Path.join(root, "errors")
    File.write!(broken, "#!/no-such-projections-interpreter\n")
    File.chmod!(broken, 0o755)
    script = Projections.ToolProcess.start_script({:unix, :darwin})

    {_, status} =
      System.cmd("/bin/bash", ["--posix", "-c", script, "/dev/null", errors, marker, broken])

    assert status != 0
    assert File.exists?(marker)

    File.rm!(marker)
    tool = write.("exit-127", "exit 127")

    {_, status} =
      System.cmd("/bin/bash", ["--posix", "-c", script, "/dev/null", errors, marker, tool])

    assert status == 127
    refute File.exists?(marker)
  end

  test "the end of a long output keeps whole lines, after a note" do
    assert Projections.Tool.tail("first\nsecond\nthird\n", 8) ==
             "[earlier output omitted]\nthird\n"

    assert Projections.Tool.tail("short", 8) == "short"
  end
end
