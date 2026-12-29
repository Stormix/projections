# frozen_string_literal: true

require_relative "test_helper"

class RunTest < Minitest::Test
  Projections = GitHubNext::Projections

  def setup
    @root = Dir.mktmpdir
    File.binwrite(File.join(@root, "Gemfile"), "")
  end

  def teardown
    FileUtils.remove_entry(@root)
  end

  def test_the_extraction_the_block_answers_is_written_with_its_warnings
    status, stdout, stderr = Fixtures.run(@root) do |request|
      request.warn({message: "Slow to read", path: "Gemfile", line: 1})
      {entities: request.files.map { |path| {id: "file:#{path}", kind: "file", label: path} }}
    end

    assert_equal 0, status
    assert_equal(
      {"protocolVersion" => 0, "schema" => "graph/v0",
       "entities" => [{"id" => "file:Gemfile", "kind" => "file", "label" => "Gemfile"}], "relationships" => [],
       "warnings" => [{"message" => "Slow to read", "path" => "Gemfile", "line" => 1}]},
      Projections::Json.parse(stdout)
    )
    assert_equal "warning: Gemfile:1: Slow to read\n", stderr
  end

  def test_an_error_is_reported_in_the_sdks_words_with_the_whole_error_on_stderr
    status, stdout, stderr = Fixtures.run(@root) { |request| request.inputs.fetch("token-s3cr3t") }

    assert_equal 1, status
    assert_equal({"protocolVersion" => 0, "failure" => {"summary" => "The extractor failed with KeyError"}},
                 Projections::Json.parse(stdout))
    assert_includes stderr, "token-s3cr3t"
  end

  def test_a_failure_the_extractor_says_is_its_summary_and_first_error
    status, stdout, stderr = Fixtures.run(@root) do
      Projections.fail("The bundle didn't resolve", {message: "Could not find rails", path: "Gemfile.lock", line: 3})
    end

    assert_equal 1, status
    assert_equal(
      {"protocolVersion" => 0, "failure" => {"summary" => "The bundle didn't resolve",
                                             "first" => {"message" => "Could not find rails", "path" => "Gemfile.lock",
                                                         "line" => 3}}},
      Projections::Json.parse(stdout)
    )
    assert_equal "error: The bundle didn't resolve. First: Gemfile.lock:3: Could not find rails\n", stderr
  end

  def test_a_failure_in_a_stage_names_the_stage_and_says_the_extractors_own_failure
    stage = Projections::Stage.new("bundler/gems") { Projections.fail("No Gemfile.lock") }

    _, stdout, = Fixtures.run(@root) { Projections::Pipeline.new([stage]).run(Object.new) }

    assert_equal({"summary" => "No Gemfile.lock"}, Projections::Json.parse(stdout)["failure"])
  end

  def test_the_extraction_is_published_to_the_result_file_and_stdout_is_free
    Dir.mktmpdir do |results|
      file = File.join(results, "extraction.json")
      status, stdout, = Fixtures.run(@root, result: {"file" => file, "maxBytes" => 1000}) { {} }

      assert_equal 0, status
      assert_equal "", stdout
      assert_equal "graph/v0", Projections::Json.parse(File.read(file))["schema"]
      assert_equal ["extraction.json"], Dir.children(results)
    end
  end

  def test_a_result_file_that_could_not_be_published_is_left_to_the_failure_report
    Dir.mktmpdir do |results|
      file = File.join(results, "extraction.json")
      # A folder that isn't empty where the file goes: the rename onto it fails.
      FileUtils.mkdir_p(File.join(file, "taken"))
      request = Fixtures.request(@root, result: {"file" => file, "maxBytes" => 1000})

      assert_raises(SystemCallError) { request.write({}) }
      refute_predicate request, :written?
      assert_equal ["extraction.json"], Dir.children(results)

      FileUtils.remove_entry(file)
      request.write({})

      assert_predicate request, :written?
      assert_equal "graph/v0", Projections::Json.parse(File.read(file))["schema"]
    end
  end

  def test_an_extraction_written_twice_fails
    status, stdout, = Fixtures.run(@root) do |request|
      request.write({}, StringIO.new)
      request.write({}, StringIO.new)
    end

    assert_equal 1, status
    # The extraction holds stdout's one document, so the failure is the log's alone.
    assert_equal "", stdout
  end

  def test_a_glob_anchor_matches_a_name_holding_a_line_feed
    skip "Windows allows no line feed in a file's name" if Gem.win_platform?
    FileUtils.mkdir_p(File.join(@root, "a\nb"))
    File.binwrite(File.join(@root, "a\nb/Gemfile"), "")

    assert Fixtures.request(@root).subject_matches?("**/Gemfile")
  end

  def test_a_stage_failure_is_summarized_whatever_the_error_says_of_its_hash
    error = Class.new(StandardError) { def hash = raise("no hash") }
    stage = Projections::Stage.new("bundler/gems") { raise error }

    _, stdout, = Fixtures.run(@root) { Projections::Pipeline.new([stage]).run(Object.new) }
    assert_match(/\AStage "bundler\/gems" failed/, Projections::Json.parse(stdout)["failure"]["summary"])
  end

  # An error whose identity, and whether it is nil, can't be asked of it.
  Unanswering = Class.new(StandardError) do
    def __id__ = raise("no identity")
    def nil? = raise("no answer")
  end

  def test_a_failure_is_reported_whatever_the_error_says_of_its_identity
    _, stdout, = Fixtures.run(@root) { raise Unanswering }
    assert_equal "The extractor failed with Unanswering", Projections::Json.parse(stdout)["failure"]["summary"]
  end

  def test_a_failure_is_reported_whatever_an_error_it_wraps_says_of_its_identity
    _, stdout, = Fixtures.run(@root) do
      raise Unanswering
    rescue Unanswering
      raise "Cannot read the schema"
    end
    assert_equal "The extractor failed with RuntimeError", Projections::Json.parse(stdout)["failure"]["summary"]
  end

  def test_a_signal_ends_the_process_as_it_would_without_the_sdk_never_as_a_failure_report
    [Interrupt.new, SignalException.new("TERM")].each do |signal|
      stdout = StringIO.new
      raised = assert_raises(signal.class) do
        Projections.run(stdin: StringIO.new(Projections::Json.generate(Fixtures.request_json(@root))), stdout:,
                        stderr: StringIO.new) { raise signal }
      end
      assert_same signal, raised
      assert_equal "", stdout.string
    end
  end

  def test_a_scope_holds_its_entries_and_what_its_folders_hold_never_a_sibling_sharing_a_prefix
    %w[app/a.rb app/deep/b.rb apple/c.rb lib/x.rb lib/y.rb].each do |path|
      FileUtils.mkdir_p(File.dirname(File.join(@root, path)))
      File.write(File.join(@root, path), "")
    end
    request = Fixtures.request(@root, repository: {"scope" => %w[app lib/x.rb]})

    assert_equal %w[app/a.rb app/deep/b.rb lib/x.rb], request.files
  end

  def test_a_schema_that_is_not_a_string_is_refused_not_defaulted
    error = assert_raises(ArgumentError) { Projections.normalize({schema: false}) }
    assert_equal 'schema must name a domain schema, such as "graph/v0", not false', error.message
  end

  def test_a_request_that_is_not_json_fails_with_a_report
    stdout = StringIO.new
    error = assert_raises(SystemExit) do
      Projections.run(stdin: StringIO.new("{"), stdout:, stderr: StringIO.new) { {} }
    end

    assert_equal 1, error.status
    assert_equal "The extractor failed with RequestError", Projections::Json.parse(stdout.string)["failure"]["summary"]
  end
end
