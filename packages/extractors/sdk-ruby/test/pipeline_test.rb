# frozen_string_literal: true

require_relative "test_helper"

class PipelineTest < Minitest::Test
  Projections = GitHubNext::Projections

  def stage(name)
    Projections::Stage.new(name) { |ran| ran << name }
  end

  def test_a_composition_runs_its_stages_in_order
    pipeline = Projections::Pipeline.new([stage("a/one"), stage("a/two")])
                                    .before("a/two", stage("team/first"))
                                    .after("a/two", stage("team/last"))
                                    .replace("a/one", stage("team/one"))

    assert_equal %w[team/one team/first a/two team/last], pipeline.run([])
    assert_equal %w[team/one a/two], pipeline.without("team/first").without("team/last").stages.map(&:name)
  end

  def test_a_name_changed_after_the_pipeline_checked_it_never_renames_its_stage
    name = +"a/one"
    pipeline = Projections::Pipeline.new([stage(name), stage("a/two")])
    name.replace("a/two")

    assert_equal ["a/one", "a/two"], pipeline.stages.map(&:name)
  end

  def test_a_stage_the_pipeline_lacks_or_has_twice_fails_before_any_runs
    pipeline = Projections::Pipeline.new([stage("a/one")])

    missing = assert_raises(ArgumentError) { pipeline.before("a/two", stage("b/one")) }
    assert_equal "the pipeline was to run a stage before `a/two`, which it doesn't have; its stages are a/one",
                 missing.message
    duplicate = assert_raises(ArgumentError) { pipeline.after("a/one", stage("a/one")) }
    assert_equal "the pipeline has two stages named `a/one`; its stages are a/one, a/one", duplicate.message
  end

  def test_a_stage_that_fails_raises_its_failure_from_the_stages_error
    failing = Projections::Stage.new("a/fails") { raise KeyError, "token" }

    error = assert_raises(Projections::StageFailedError) { Projections::Pipeline.new([failing]).run([]) }
    assert_equal 'Stage "a/fails" failed', error.message
    assert_instance_of KeyError, error.cause
    assert_equal 'Stage "a/fails" failed with KeyError', Projections.const_get(:FailureSummary).of(error)
  end

  def test_text_added_to_a_stage_failures_message_never_reaches_the_summary
    failing = Projections::Stage.new("a/fails") { raise KeyError, "token" }
    error = assert_raises(Projections::StageFailedError) { Projections::Pipeline.new([failing]).run([]) }
    error.message << ": s3cr3t-token"
    GC.start(full_mark: true, immediate_sweep: true)

    assert_equal 'Stage "a/fails" failed with KeyError', Projections.const_get(:FailureSummary).of(error)
    refute_includes Projections.const_get(:FailureSummary).of(error, :messages), "s3cr3t-token"
  end
end
