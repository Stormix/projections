# frozen_string_literal: true

module GitHubNext
  module Projections
    # The failure report an extractor ends with, and the error line it writes to stderr, the run's log
    # (docs/contracts/extractors.md#failures-and-warnings).
    module Report
      # How many errors deep the report looks for the failure the extractor said, through causes: a cycle ends there.
      MAX_CAUSES = 16

      module_function

      # The failure report `error` ends the extractor with, `warnings` (`Diagnostic`s) beside it: the failure the
      # extractor said (`ExtractorFailedError`, the error or one of its causes, as a stage's failure wraps it), else a
      # summary in the SDK's words as `summaries` says (`:sdk` or `:messages`). Every string in it is well formed.
      def failure(error, warnings = [], summaries = :sdk)
        said = said(error)
        failure = said ? said.as_json : {"summary" => FailureSummary.of(error, summaries)}
        report = {"protocolVersion" => PROTOCOL_VERSION, "failure" => failure}
        report["warnings"] = warnings.map(&:as_json) unless warnings.empty?
        well_formed(report)
      end

      # The failure the extractor said: `error`, or the first of its causes, that is an `ExtractorFailedError`.
      def said(error)
        at = error
        MAX_CAUSES.times do
          # `===` asks the class, never the error, which may answer `is_a?` or `nil?` any way it likes.
          return at if ExtractorFailedError === at

          at = FailureSummary.cause_of(at)
          break if NilClass === at
        end
        nil
      end

      # Publishes `report` to `target`, the request's result file (`Publishing.target`), else to `io`, as far as it can:
      # one that can't be published (its file unwritable, say) is said on `log`, and the failure still ends the
      # extractor.
      def publish(target, report, io, log = $stderr)
        Publishing.publish(target, Json.generate(report), io)
      rescue StandardError => error
        begin
          log.write("error: the failure report could not be published: #{error.message}\n")
        rescue StandardError
          nil
        end
      end

      # `value` with every string in it well formed UTF-8: each byte that isn't is a replacement character, rather than
      # losing the report when it's written.
      def well_formed(value)
        case value
        when String then text(value)
        when Hash then value.to_h { |key, item| [text(key), well_formed(item)] }
        when Array then value.map { |item| well_formed(item) }
        else value
        end
      end

      # `string` as well formed UTF-8.
      def text(string)
        utf8 = string.encoding == Encoding::UTF_8 ? string : string.encode(Encoding::UTF_8, invalid: :replace, undef: :replace)
        utf8.valid_encoding? ? utf8 : utf8.scrub
      rescue EncodingError
        string.b.force_encoding(Encoding::UTF_8).scrub
      end

      # `error` as the log shows it: its message, class, backtrace and causes, as Ruby shows an error; its class alone
      # when that can't be had.
      def shown(error)
        return error.message if error.is_a?(ExtractorFailedError)

        error.full_message(highlight: false, order: :top).rstrip
      rescue StandardError
        FailureSummary.type_of(error) || "an error"
      end

      # Writes `error: <message>` to `log`, bounded as the runner reads it: at most `MAX_ERROR_BYTES`, a word the cut
      # falls inside left out, as a URL cut before its `@host` would keep credentials the runner's redaction can't
      # recognize.
      def error(log, message)
        line = text("error: #{message}")
        if line.bytesize > MAX_ERROR_BYTES
          kept = line.byteslice(0, MAX_ERROR_BYTES).scrub("")
          kept = kept.sub(/\S+\z/, "") unless line[kept.length]&.match?(/\s/)
          line = kept.rstrip
        end
        log.write("#{line}\n")
        log.flush
      rescue StandardError
        nil
      end
    end
  end
end
