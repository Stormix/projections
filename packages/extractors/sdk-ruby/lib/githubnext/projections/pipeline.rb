# frozen_string_literal: true

module GitHubNext
  module Projections
    # A pipeline's stage failed: `Stage "<name>" failed`, raised with the stage's error as its cause. A failure's
    # summary says these words, the SDK's own, for a stage the pipeline ran, never what its cause says.
    class StageFailedError < Error
      # The stage that failed.
      attr_reader :stage

      def initialize(stage)
        @stage = stage
        super("Stage #{Json.generate(stage)} failed")
      end
    end

    # A named stage of a pipeline: an operation over the shared context, run in the pipeline's order. Its name is the
    # extractor's namespace and its own (`turbo/tasks`); what it does is a block, or anything that responds to `call`,
    # given the context.
    class Stage
      # Its name: the extractor's namespace and its own.
      attr_reader :name

      def initialize(name, operation = nil, &block)
        raise ArgumentError, "A stage needs a name" unless name.is_a?(String) && !name.empty?
        raise ArgumentError, "The stage `#{name}` needs an operation or a block, not both" if operation && block

        # A frozen copy, so a name changed after the pipeline checked it never renames the stage.
        @name = name.dup.freeze
        @operation = operation || block
        raise ArgumentError, "The stage `#{name}` needs an operation that responds to call" unless @operation.respond_to?(:call)
      end

      # Runs it over `context`.
      def call(context)
        @operation.call(context)
      end

      # Its class and name, as a line of text.
      def inspect
        "#<#{self.class.name} #{name}>"
      end
    end

    # Immutable, ordered named stages over one shared context, which a team composes with stages of its own (`before`,
    # `after`, `replace`, `without`, each a new pipeline). The other SDKs have the same pipeline, with the same names and
    # messages.
    class Pipeline
      # Its stages, in the order they run.
      attr_reader :stages

      # A pipeline of `stages`, in order; fails when two have one name, before any runs.
      def initialize(stages = [])
        stages = stages.to_a.dup.freeze
        names = {}
        stages.each do |stage|
          raise TypeError, "A pipeline's stages are Stages, not #{Messages.described(stage)}" unless stage.is_a?(Stage)
          if names.key?(stage.name)
            raise ArgumentError, Messages.say(:stage_duplicate, name: stage.name, stages: stages.map(&:name).join(", "))
          end

          names[stage.name] = true
        end
        @stages = stages
      end

      # A new pipeline with `added` before the stage named `name`; fails when it has no such stage, or a name twice.
      def before(name, *added)
        index = index(name, "before")
        Pipeline.new([*stages[...index], *added, *stages[index..]])
      end

      # A new pipeline with `added` after the stage named `name`; fails when it has no such stage, or a name twice.
      def after(name, *added)
        index = index(name, "after") + 1
        Pipeline.new([*stages[...index], *added, *stages[index..]])
      end

      # A new pipeline with `stage` in place of the one named `name`; fails when it has no such stage.
      def replace(name, stage)
        index = index(name, "in place of")
        Pipeline.new([*stages[...index], stage, *stages[index + 1..]])
      end

      # A new pipeline without the stage named `name`; fails when it has no such stage.
      def without(name)
        index = index(name, "without")
        Pipeline.new([*stages[...index], *stages[index + 1..]])
      end

      # Runs each stage over `context`, in order, and answers it; a `Context` is finished then, its entries drawn. A
      # stage's failure raises `StageFailedError` (`Stage "<name>" failed`), its cause the stage's error.
      def run(context)
        stages.each do |stage|
          stage.call(context)
        rescue StandardError, ScriptError
          failure = StageFailedError.new(stage.name)
          FailureSummary.stage_failed(failure, failure.message)
          raise failure
        end
        context.finish if context.is_a?(Context)
        context
      end

      private

      def index(name, place)
        found = stages.index { |stage| stage.name == name }
        return found if found

        raise ArgumentError, Messages.say(:stage_missing, place:, name:, stages: stages.map(&:name).join(", "))
      end
    end
  end
end
