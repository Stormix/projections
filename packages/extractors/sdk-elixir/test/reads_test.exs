defmodule Projections.ReadsTest do
  use ExUnit.Case, async: true

  alias Projections.{ExtractorInputError, JSON, Request}

  setup {Projections.Test.Requests, :tmp_dir}

  # A request for the revision in `root`, materialized, with `repository` over it.
  defp request(root, repository \\ %{}) do
    %{
      "protocolVersion" => 0,
      "projection" => %{"id" => "reads", "definition" => %{"id" => "reads"}},
      "repository" =>
        Map.merge(
          %{
            "mode" => "materialized",
            "root" => root,
            "revision" => %{
              "kind" => "commit",
              "ref" => "HEAD",
              "commit" => String.duplicate("0", 40),
              "dirty" => false
            }
          },
          repository
        ),
      "capabilities" => %{"trusted" => true, "network" => false}
    }
    |> JSON.encode!()
    |> IO.iodata_to_binary()
    |> Request.read!()
  end

  defp write(root, name, text) do
    path = Path.join(root, name)
    File.mkdir_p!(Path.dirname(path))
    File.write!(path, text)
  end

  test "reads the revision's files from the runner's copy with no links in it, within the scope",
       %{tmp_dir: root} do
    write(root, "app/lib/a.ex", "defmodule A, do: nil")
    write(root, "app/mix.exs", "")
    write(root, "shared/config.ex", "shared")

    request =
      request(root, %{
        "project" => "app",
        "linkFree" => %{"root" => root},
        "scope" => ["app/lib", "shared"]
      })

    assert Request.read_text!(request, "lib/a.ex") == "defmodule A, do: nil"
    # A file of the revision outside the project, within the scope.
    assert Request.read_text!(request, "../shared/config.ex") == "shared"

    assert {:error, %ExtractorInputError{message: message}} =
             Request.read_file(request, "mix.exs")

    assert message =~ "outside its declared scope (app/lib, shared)"

    assert_raise ExtractorInputError, ~r/must stay within the repository/, fn ->
      Request.read_file!(request, "../../etc/passwd")
    end

    assert_raise ExtractorInputError, ~r/not a file of the examined revision/, fn ->
      Request.read_file!(request, "lib/gone.ex")
    end

    assert_raise ExtractorInputError, ~r/exceeds 3 bytes/, fn ->
      Request.read_file!(request, "lib/a.ex", max_bytes: 3)
    end
  end

  @tag :unix
  test "a file that can't be opened is an input error, not a crash", %{tmp_dir: root} do
    write(root, "locked.txt", "secret")
    File.chmod!(Path.join(root, "locked.txt"), 0o000)
    request = request(root, %{"linkFree" => %{"root" => root}})

    # Root opens any file, so there's nothing to refuse.
    case File.read(Path.join(root, "locked.txt")) do
      {:ok, _} ->
        :ok

      {:error, :eacces} ->
        assert {:error, %ExtractorInputError{message: message}} =
                 Request.read_file(request, "locked.txt")

        assert message =~ "Cannot read extractor input locked.txt: permission denied"
    end
  end

  test "without the runner's copy, reads from disk are refused rather than risked", %{
    tmp_dir: root
  } do
    write(root, "a.txt", "a")

    assert_raise ExtractorInputError, ~r/extractor.linkFree/, fn ->
      Request.read_file!(request(root), "a.txt")
    end
  end

  @tag :unix
  test "a path that passes a symlink is refused before a tool runs in it", %{tmp_dir: root} do
    File.mkdir_p!(Path.join(root, "real"))
    File.ln_s!(Path.join(root, "real"), Path.join(root, "link"))
    request = request(root)
    assert Request.resolve_path(request, "real") == Path.join(root, "real")

    assert_raise ExtractorInputError, ~r/may not traverse symlinks/, fn ->
      Request.resolve_path(request, "link")
    end

    assert Request.resolve_path(request, "missing", allow_missing: true) ==
             Path.join(root, "missing")
  end

  test "a commit given as Git objects is listed from its tree and read from it", %{tmp_dir: root} do
    write(root, "src/a.txt", "from the tree")
    write(root, "big.txt", "0123456789")

    git = fn arguments ->
      {_, 0} =
        System.cmd("git", ["-c", "user.name=t", "-c", "user.email=t@t"] ++ arguments, cd: root)
    end

    git.(["init", "-q"])
    git.(["add", "-A"])
    {tree, 0} = System.cmd("git", ["write-tree"], cd: root)
    File.rm_rf!(Path.join(root, "src"))

    objects = %{
      "mode" => "git-objects",
      "root" => nil,
      "git" => %{"directory" => Path.join(root, ".git"), "tree" => String.trim(tree)}
    }

    request = request(root, objects)

    assert Request.files(request) == ["big.txt", "src/a.txt"]
    assert Request.read_text!(request, "src/a.txt") == "from the tree"

    assert_raise ExtractorInputError, ~r/exceeds 4 bytes/, fn ->
      Request.read_file!(request, "big.txt", max_bytes: 4)
    end

    # The batch stays in step after a blob it skipped.
    assert Request.read_text!(request, "src/a.txt") == "from the tree"

    # A process that reads first and then crashes takes no reader the request's other processes share.
    shared = request(root, objects)

    {pid, monitor} =
      spawn_monitor(fn ->
        Request.read_text!(shared, "src/a.txt")
        exit(:crashed)
      end)

    assert_receive {:DOWN, ^monitor, :process, ^pid, :crashed}
    assert Request.read_text!(shared, "src/a.txt") == "from the tree"

    assert_raise ExtractorInputError, ~r/Cannot open/, fn ->
      Request.read_file!(request, "gone.txt")
    end

    # A corrupt object (its header claims more bytes than it holds, so the batch stops mid-read) is an error the read
    # returns; the reader goes on to read the next with another batch.
    Application.put_env(:githubnext_projections, :git_idle_milliseconds, 200)
    on_exit(fn -> Application.delete_env(:githubnext_projections, :git_idle_milliseconds) end)
    {blob, 0} = System.cmd("git", ["rev-parse", "#{String.trim(tree)}:big.txt"], cd: root)
    blob = String.trim(blob)

    object =
      Path.join([root, ".git", "objects", binary_part(blob, 0, 2), binary_part(blob, 2, 38)])

    File.chmod!(object, 0o644)
    File.write!(object, :zlib.compress("blob 99" <> <<0>> <> "abc"))
    corrupt = request(root, objects)

    assert {:error, %ExtractorInputError{message: message}} =
             Request.read_file(corrupt, "big.txt")

    assert message =~ "Cannot read extractor input big.txt: git wrote nothing for 200 ms"
    assert Request.read_text!(corrupt, "src/a.txt") == "from the tree"
  end
end
