# frozen_string_literal: true

module GitHubNext
  module Projections
    # What a failure's summary may share of an error the extractor doesn't report with `fail`: `:sdk`, only the SDK's
    # words, or `:messages`, the error's messages.
    SUMMARIES = %i[sdk messages].freeze

    module_function

    # Runs the extractor process: reads the request on stdin, gives it to the block, the extractor, and publishes the
    # extraction the block answers (a `Schema::Extraction`, or a hash as `normalize` takes it), finished, to the file
    # the request names, so stdout is free for any output (else to stdout); answers it. A block that writes the
    # extraction itself (`Request#write`) may answer anything.
    #
    # An error the block raises ends the process with status 1 and a failure report in its place: the summary of an
    # `ExtractorFailedError` (`Projections.fail`), else the SDK's words alone, the stage that failed, how a tool
    # `Request#run` ran ended, or the error's class (`The extractor failed with KeyError`), never its message, which
    # can hold a tool's output or a secret. The whole error goes to stderr, the run's log. `summaries: :messages`
    # designates your errors' messages for output instead: you are then responsible for none of them holding a tool's
    # output or a secret, and a tool's failure still says only the SDK's words.
    def run(summaries: :sdk, stdin: $stdin, stdout: $stdout, stderr: $stderr)
      raise ArgumentError, "Summaries are #{SUMMARIES.join(' or ')}, not #{summaries.inspect}" unless SUMMARIES.include?(summaries)
      raise ArgumentError, "Projections.run needs a block: the extractor" unless block_given?

      line_feeds(stdout, stderr)
      request = nil
      begin
        request = Request.read(stdin, log: stderr)
        extraction = yield request
        request.written? ? extraction : request.write(extraction, stdout)
      # Exiting, running out of memory and a signal (SIGINT's `Interrupt`, SIGTERM's `SignalException`) end the process
      # as they would without the SDK: a run stopped or timed out isn't the extractor's failure to report.
      rescue SystemExit, NoMemoryError, SignalException
        raise
      rescue Exception => error # rubocop:disable Lint/RescueException -- every failure is the extractor's report
        report(error, request, summaries, stdout, stderr)
        exit 1
      end
    end

    # Ends the extractor because it failed for `summary`, in your own words, the first error it found being `first` (a
    # message, or a hash or `Diagnostic` as `Request#warn` takes): raises `ExtractorFailedError`, which `run` writes as
    # the failure report, with the warnings reported so far. Keep tool output and secrets out of `summary`; put a tool's
    # own text in `first`'s message.
    def fail(summary, first = nil)
      raise ExtractorFailedError.new(summary, first)
    end

    # Writes `messages` to stderr, the run's log, each on a line of its own, as `puts` writes them. The way to write
    # diagnostics: stdout isn't the extraction's when the request names a result file, but stderr is always the log. A
    # warning to show with the projection is `Request#warn`'s, which reports it in the extraction.
    def log(*messages)
      $stderr.puts(*messages)
      $stderr.flush
    end

    # Writes `error`'s failure report, unless stdout already holds the extraction, and its whole error to `stderr`.
    def report(error, request, summaries, stdout, stderr)
      if request.nil?
        Report.publish(nil, Report.failure(error, [], summaries), stdout, stderr)
      elsif !request.written?
        request.publish_report(request.failure_report(error, summaries:), stdout, stderr)
      end
      Report.error(stderr, Report.shown(error))
    end
    private_class_method :report

    # Has `streams` write each line ending as `\n` on every platform: a text stream on Windows would write `\r\n`, so
    # what an extractor writes, its log included, would differ from the same extractor's elsewhere.
    def line_feeds(*streams)
      return unless Gem.win_platform?

      streams.each { |stream| stream.binmode if stream.respond_to?(:binmode) }
    end
    private_class_method :line_feeds
  end
end
