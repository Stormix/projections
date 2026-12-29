# frozen_string_literal: true

require "minitest/autorun"
require "rbconfig"
require "stringio"
require "timeout"
require "tmpdir"
require "fileutils"
require "open3"
require "githubnext/projections"

# What the SDK's tests share: requests for a revision on disk, and an extractor run as the runner runs one.
module Fixtures
  Projections = GitHubNext::Projections

  module_function

  # A request's JSON for the revision in `root`, with `repository`'s and `definition`'s members over the defaults.
  def request_json(root, repository: {}, definition: {}, trusted: true, **members)
    {
      "protocolVersion" => 0,
      "projection" => {"id" => "fixture", "definition" => {"id" => "fixture", **definition}},
      "repository" => {
        "mode" => "materialized",
        "root" => root,
        "revision" => {"kind" => "commit", "ref" => "HEAD", "commit" => "0" * 40, "dirty" => false},
        **repository
      },
      "capabilities" => {"trusted" => trusted, "network" => false},
      **members
    }
  end

  # The request for the revision in `root`.
  def request(root, log: StringIO.new, **options)
    Projections::Request.parse(Projections::Json.generate(request_json(root, **options)), log:)
  end

  # Runs `extract` as `Projections.run` does for a request for the revision in `root`: its exit status, what it wrote
  # to stdout and to stderr.
  def run(root, summaries: :sdk, **options, &extract)
    stdin = StringIO.new(Projections::Json.generate(request_json(root, **options)))
    stdout = StringIO.new
    stderr = StringIO.new
    status = 0
    begin
      Projections.run(summaries:, stdin:, stdout:, stderr:, &extract)
    rescue SystemExit => ended
      status = ended.status
    end
    [status, stdout.string, stderr.string]
  end

  # The command that runs `script`, Ruby code, with this Ruby.
  def ruby(script)
    [RbConfig.ruby, ["-e", script]]
  end
end
