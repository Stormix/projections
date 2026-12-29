defmodule Projections.RequestTest do
  use ExUnit.Case, async: true

  alias Projections.{JSON, Request, RequestError}

  setup {Projections.Test.Requests, :tmp_dir}

  test "accepts numeric protocol versions equal to zero" do
    for version <- ["0", "0.0", "0e10"] do
      assert %Request{} = Request.read!(~s({"protocolVersion":#{version}}))
    end

    for version <- ["true", "1", "null"] do
      assert_raise RequestError, fn -> Request.read!(~s({"protocolVersion":#{version}})) end
    end
  end

  test "scope matches exact files and directory boundaries", %{tmp_dir: root} do
    names = ["app/lib/a.ex", "app/lib/nested/b.ex", "app/library/c.ex", "app/mix.exs"]
    listing = Path.join(root, "files.json")
    File.write!(listing, JSON.encode!(names))

    request =
      Projections.Test.Requests.request(root)
      |> then(fn request ->
        %{request | json: put_in(request.json, ["repository", "files"], %{"file" => listing})}
      end)
      |> then(fn request ->
        %{request | json: put_in(request.json, ["repository", "project"], "app")}
      end)
      |> then(fn request ->
        %{
          request
          | json: put_in(request.json, ["repository", "scope"], ["app/lib", "app/mix.exs"])
        }
      end)

    assert Request.files(request) == ["lib/a.ex", "lib/nested/b.ex", "mix.exs"]
  end

  test "a glob anchor among the files that hold the subject is absent when none of them matches",
       %{tmp_dir: root} do
    listing = Path.join(root, "files.json")
    File.write!(listing, JSON.encode!(["lib/shop/application.ex", "lib/shop/user.ex"]))

    request = fn ->
      Projections.Test.Requests.request(root)
      |> then(&%{&1 | json: put_in(&1.json, ["repository", "files"], %{"file" => listing})})
    end

    absent = request.()
    refute Request.subject_matches?(absent, "**/lib/**/*.ex", [])
    assert Request.finish(absent, [])["presence"] == "absent"
    assert Request.finish(absent, [])["missingInputs"] == ["**/lib/**/*.ex"]

    present = request.()
    assert Request.subject_matches?(present, "**/lib/**/*.ex", ["lib/shop/user.ex"])
    assert Request.finish(present, [])["presence"] == "present"
  end

  test "git objects listing ignores replacement trees", %{tmp_dir: root} do
    git = fn args ->
      {output, 0} = System.cmd("git", args, cd: root)
      String.trim(output)
    end

    git.(["init", "-q"])
    File.write!(Path.join(root, "original"), "original")
    git.(["add", "original"])
    tree = git.(["write-tree"])
    git.(["rm", "-q", "--cached", "original"])
    File.write!(Path.join(root, "replacement"), "replacement")
    git.(["add", "replacement"])
    replacement = git.(["write-tree"])
    git.(["replace", tree, replacement])

    request = Projections.Test.Requests.request(root)

    repository = %{
      "mode" => "git-objects",
      "git" => %{"directory" => Path.join(root, ".git"), "tree" => tree}
    }

    request = %{request | json: put_in(request.json, ["repository"], repository)}
    assert Request.files(request) == ["original"]
  end
end
