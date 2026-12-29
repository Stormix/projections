# frozen_string_literal: true

require_relative "test_helper"

class ToolsTest < Minitest::Test
  Projections = GitHubNext::Projections
  # A tool's children outlive it in another directory than the run's, which Windows can't remove while a process works
  # in it.
  AWAY = "chdir: RbConfig::CONFIG['bindir']"

  def setup
    @root = Dir.mktmpdir
  end

  def teardown
    FileUtils.remove_entry(@root)
  end

  def test_a_tool_runs_with_its_arguments_as_given_and_the_tool_environment
    request = Fixtures.request(@root, definition: {"execution" => {"environment" => ["PROJECTIONS_TEST_GRANTED"]}})
    script = 'print ARGV.join("|"), "|", ENV.key?("PROJECTIONS_TEST_GRANTED"), "|", ENV.key?("PROJECTIONS_TEST_OTHER")'
    program, arguments = Fixtures.ruby(script)

    with_environment("PROJECTIONS_TEST_GRANTED" => "1", "PROJECTIONS_TEST_OTHER" => "1") do
      output = request.run(program, [*arguments, "a b", "$HOME"])
      assert_equal "a b|$HOME|true|false", output.stdout
    end
  end

  def test_a_tool_that_fails_says_how_it_ended_and_what_it_wrote
    program, arguments = Fixtures.ruby('$stderr.puts "no such gem"; exit 3')

    error = assert_raises(Projections::ToolFailedError) { Fixtures.request(@root).run(program, arguments) }
    assert_equal 3, error.exit_status
    assert_equal "#{program} exited with exit code 3: no such gem", error.message
  end

  def test_a_tool_over_the_extractions_limit_fails_saying_which_setting_raises_it
    request = Fixtures.request(@root, definition: {"execution" => {"maxOutputBytes" => 2}})
    program, arguments = Fixtures.ruby('print "abc"')

    error = assert_raises(Projections::ToolOutputTooLargeError) { request.run(program, arguments) }
    assert_equal 3, error.written
    assert_includes error.message, "set execution.maxOutputBytes to at least 3"
  end

  def test_a_tool_whose_child_writes_past_the_most_anything_reads_fails_rather_than_waiting
    child = "loop { $stdout.write(\"x\" * 65_536) }"
    program, arguments = Fixtures.ruby("Process.wait(spawn(RbConfig.ruby, \"-e\", #{child.dump}, #{AWAY}))")

    error = Timeout.timeout(120) do
      assert_raises(Projections::ToolOutputTooLargeError) { Fixtures.request(@root).run(program, arguments) }
    end
    assert_nil error.written
  end

  def test_a_tool_whose_quiet_child_holds_stderr_fails_when_it_writes_too_much
    script = "spawn(RbConfig.ruby, '-e', 'sleep 20', #{AWAY}); loop { $stdout.write('x' * 65_536) }"
    program, arguments = Fixtures.ruby(script)

    error = Timeout.timeout(15) do
      assert_raises(Projections::ToolOutputTooLargeError) { Fixtures.request(@root).run(program, arguments) }
    end
    assert_nil error.written
  end

  def test_text_added_to_a_tool_failures_message_never_reaches_the_summary
    request = Fixtures.request(@root, definition: {"execution" => {"maxOutputBytes" => 2}})
    program, arguments = Fixtures.ruby('print "abc"')
    error = assert_raises(Projections::ToolOutputTooLargeError) { request.run(program, arguments) }
    error.message << ": s3cr3t-token"

    refute_includes Projections.const_get(:FailureSummary).of(error), "s3cr3t-token"
  end

  def test_a_tool_failures_output_stays_out_of_a_wrapper_that_quoted_it_before_its_message_grew
    program, arguments = Fixtures.ruby('$stderr.print "s3cr3t-token"; exit 3')
    error = assert_raises(Projections::ToolFailedError) { Fixtures.request(@root).run(program, arguments) }
    wrapper = begin
      begin
        raise error
      rescue Projections::ToolFailedError => failed
        raise RuntimeError, "Cannot fetch: #{failed.message}"
      end
    rescue RuntimeError => wrapped
      wrapped
    end
    error.message << " (retried)"

    summary = Projections.const_get(:FailureSummary).of(wrapper, :messages)
    refute_includes summary, "s3cr3t-token"
    assert summary.start_with?("Cannot fetch"), summary
  end

  def test_a_tool_whose_quiet_child_holds_stdin_fails_when_it_writes_too_much
    child = "spawn(RbConfig.ruby, '-e', 'sleep 20', out: File::NULL, err: File::NULL, #{AWAY})"
    program, arguments = Fixtures.ruby("#{child}; loop { $stdout.write(\"x\" * 65_536) }")

    error = Timeout.timeout(15) do
      assert_raises(Projections::ToolOutputTooLargeError) do
        Fixtures.request(@root).run(program, arguments, stdin: "x" * 1_048_576)
      end
    end
    assert_nil error.written
  end

  def test_a_tool_named_without_a_path_is_found_on_the_tool_environments_path
    error = assert_raises(Projections::ToolNotStartedError) do
      Fixtures.request(@root).run("projections-no-such-tool", purpose: "Listing the gems")
    end
    assert_equal "Listing the gems", error.purpose
    assert_equal "Could not start projections-no-such-tool", error.message
  end

  def test_an_untrusted_run_runs_no_tool
    program, arguments = Fixtures.ruby("exit 0")

    assert_raises(Projections::TrustRequiredError) { Fixtures.request(@root, trusted: false).run(program, arguments) }
  end

  def test_a_signal_is_said_by_its_name
    assert_equal "SIGKILL", Projections.const_get(:Tools).stopped_by(9)
  end

  private

  def with_environment(values)
    saved = values.keys.to_h { |name| [name, ENV.fetch(name, nil)] }
    values.each { |name, value| ENV[name] = value }
    yield
  ensure
    saved.each { |name, value| ENV[name] = value }
  end
end
