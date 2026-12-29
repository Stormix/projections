# frozen_string_literal: true

require_relative "test_helper"

class FailureSummaryTest < Minitest::Test
  Summary = GitHubNext::Projections.const_get(:FailureSummary)

  def raised(message, cause = nil)
    raise RuntimeError, message, cause:
  rescue RuntimeError => error
    error
  end

  def test_a_command_kernel_system_ran_says_how_it_ended_never_its_command
    error = begin
      system(RbConfig.ruby, "-e", "exit 3", "s3cr3t-token", exception: true)
    rescue RuntimeError => failed
      failed
    end

    assert_equal "A command exited with exit code 3", Summary.of(error)
    assert_equal "Cannot fetch: A command exited with exit code 3",
                 Summary.of(raised("Cannot fetch: #{error.message}", error), :messages)
  end

  def test_a_command_line_kernel_system_ran_is_never_shared_whatever_wraps_it
    error = begin
      system("exit 3 # s3cr3t-token", exception: true)
    rescue RuntimeError => failed
      failed
    end

    %W[Cannot\ fetch\ (#{error.message}) Cannot\ fetch:\ #{error.message} #{error.message}].each do |message|
      summary = Summary.of(raised(message, error), :messages)
      refute_includes summary, "s3cr3t-token"
      assert summary.end_with?("A command exited with exit code 3"), summary
    end
  end

  def test_a_command_line_kernel_system_ran_is_never_shared_when_its_message_grew_after_a_wrapper_quoted_it
    error = begin
      system("exit 3 # s3cr3t-token", exception: true)
    rescue RuntimeError => failed
      failed
    end
    wrapper = raised("Cannot fetch: #{error.message}", error)
    error.message << " (retried)"

    assert_equal "Cannot fetch: A command exited with exit code 3", Summary.of(wrapper, :messages)
  end

  def test_shared_messages_say_each_once_outermost_first
    error = raised("Cannot read the schema: the file is empty", raised("the file is empty"))

    assert_equal "Cannot read the schema: the file is empty", Summary.of(error, :messages)
    assert_equal "The extractor failed with RuntimeError", Summary.of(error)
  end

  def test_a_long_summary_is_cut_between_words
    summary = Summary.of(raised("#{'word ' * 300}https://user:s3cr3t@example.com"), :messages)

    assert_operator summary.length, :<=, Summary::MAX_SUMMARY_CHARS + 1
    assert summary.end_with?("word…")
  end
end
