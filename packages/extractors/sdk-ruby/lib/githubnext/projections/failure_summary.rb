# frozen_string_literal: true

module GitHubNext
  module Projections
    # A failure's summary, of an error the extractor didn't report with `Projections.fail`, in the SDK's words alone
    # (.decisions/0034-failure-summaries-are-the-sdks-words.md): which of a pipeline's stages failed, outermost first,
    # then how a failed tool the error holds ended, through its causes, else the class of the first error that isn't a
    # stage's failure. Never a message: one could repeat what a tool was given or wrote, or a secret, and the summary is
    # shared beyond the run's log, which keeps the whole error and which the runner's summary points to. With
    # `summaries: :messages`, the extractor designates its errors' messages for output instead: the summary is their
    # messages, outermost first, a failed tool still said only in the SDK's words.
    module FailureSummary
      # How many errors deep a summary follows an error's causes: a cycle ends there.
      MAX_CAUSES = 16
      # The longest class name a summary says.
      MAX_TYPE_CHARS = 128
      # The most characters a summary keeps, as the Rust SDK's: a reason is one line someone reads.
      MAX_SUMMARY_CHARS = 1000
      # Unicode's White_Space characters, where a summary may be cut: what ends a URL in running text for the runner's
      # credential redaction (Rust's `char::is_whitespace`).
      WHITE_SPACE = "\t\n\v\f\r \u0085\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a" \
                    "\u2028\u2029\u202f\u205f\u3000"
      # What may separate a message's own words from its cause's message it repeats, besides white space.
      SEPARATORS = ":;,-"
      # What a summary calls a failed command it didn't run itself: Projections names a program only from its own tool
      # runner (.decisions/0033-no-shell-string-parsing.md).
      A_COMMAND = "A command"
      # How `Kernel#system` with `exception: true` says a command failed: its exit status, or the signal that stopped it.
      SYSTEM_FAILED = /\ACommand failed with (?:exit (\d+)|SIG\w+ \(signal (\d+)\)|signal (\d+))(?::|\z)/

      # That message's fixed start, wherever another message quotes it: what follows it is the command, whatever the
      # error's message says now.
      SYSTEM_QUOTED = /Command failed with (?:exit \d+|SIG\w+ \(signal \d+\)|signal \d+)(?::|\b)/
      private_constant :SYSTEM_QUOTED

      # The methods every error and class has, read through their own classes, never a method an error's class or
      # singleton redefines, which could run anything or say anything.
      CAUSE = Exception.instance_method(:cause)
      CLASS = Kernel.instance_method(:class)
      NAME = Module.instance_method(:name)
      TO_S = Exception.instance_method(:to_s)
      HELD = Kernel.instance_method(:instance_variable_get)
      ID = BasicObject.instance_method(:__id__)
      private_constant :CAUSE, :CLASS, :NAME, :TO_S, :HELD, :ID

      # The errors pipelines raised for stages that failed, each with its words: an error raised another way, whatever
      # it says, never reaches a summary as a stage's. Held weakly, so a handled failure and what it holds are freed, and
      # by identity, so no error's own `hash` or `eql?` runs.
      STAGES = ObjectSpace::WeakMap.new
      private_constant :STAGES

      module_function

      # Records that a pipeline raised `error` for a stage that failed, saying `words`: a frozen copy, so text added to
      # the error's message after it was raised never reaches a summary as the pipeline's. A weak map holds its values
      # weakly too, so the error holds the copy, which lives as long as it does.
      def stage_failed(error, words)
        held = words.dup.freeze
        error.instance_variable_set(:@projections_stage_words, held)
        STAGES[error] = held
      end

      # The summary of `error`, as `summaries` (`:sdk` or `:messages`) says.
      def of(error, summaries = :sdk)
        messages = summaries == :messages
        visited = {}
        said = []
        stages = []
        kind = nil
        at = error
        MAX_CAUSES.times do
          break if NilClass === at

          id = ID.bind_call(at)
          break if visited.key?(id)

          visited[id] = true
          tool = tool_failure(at)
          return with_tool(at, tool, stages, said, messages) if tool

          stage = STAGES[at]
          if stage.nil?
            kind ||= type_of(at)
          elsif !stages.include?(stage)
            stages << stage
          end
          # An error's text is asked for only when it may be shared. A stage's failure says the pipeline's words,
          # whatever its message says since.
          message = stage || (messages ? message_of(at) : "")
          said << message unless message.empty? || said.include?(message)
          at = cause_of(at)
        end
        return summarized(said) if messages

        failed = stages.pop || Messages.say(:extractor_failed)
        bounded([*stages, kind ? "#{failed} with #{kind}" : failed].join(": "))
      end

      # The summary when messages are shared: the messages' own words, else the shared one.
      def summarized(said)
        own = own_words(said)
        own.empty? ? Messages.say(:extractor_failed) : bounded(own.join(": "))
      end

      # The summary of an error chain that reaches a failed tool, `at`, which says `tool`: led by the purpose its run was
      # given, either way. With messages shared, the tool follows the words around it, its own message never: nor does
      # a message holding the tool's whole message, which ends with what a tool the SDK's runner ran wrote, or holds the
      # command `Kernel#system` ran.
      def with_tool(at, tool, stages, said, messages)
        ran = CLASS.bind_call(at) <= ToolError
        purpose = ran ? HELD.bind_call(at, :@purpose) : nil
        return led(purpose, [*stages, tool].join(": ")) unless messages

        whole = ran ? HELD.bind_call(at, :@raised) || message_of(at) : message_of(at)
        # A `Kernel#system` error's message can grow after a wrapper quoted it, so a wrapper is cut where it quotes the
        # message's fixed start.
        quoted = ran ? whole : SYSTEM_QUOTED
        own = own_words(said, whole).map { |message| without_tool(message, quoted) }.reject(&:empty?)
        led(purpose, [*own, tool].join(": "))
      end

      # What a failed tool says: one the SDK's runner ran (`ToolError`), which tool and how, in the SDK's words; one
      # `Kernel#system` ran with `exception: true`, how it ended, never its program or its command line, which can hold
      # a token and which the summary never parses. Nil for any other error.
      def tool_failure(error)
        klass = CLASS.bind_call(error)
        return HELD.bind_call(error, :@words) || "#{A_COMMAND} failed" if klass <= ToolError
        return nil unless klass == RuntimeError

        ended = TO_S.bind_call(error).match(SYSTEM_FAILED)
        return nil unless ended

        return "#{A_COMMAND} exited with exit code #{ended[1]}" if ended[1]

        "#{A_COMMAND} was stopped by #{Tools.stopped_by(Integer(ended[2] || ended[3]))}"
      rescue StandardError
        nil
      end

      # The error `error` was raised from or while handling: its cause.
      def cause_of(error)
        CAUSE.bind_call(error)
      rescue StandardError
        nil
      end

      # The class `error` is (`RuntimeError`), as a summary may say it: a name without its namespace, never text; nil
      # for a class without one.
      def type_of(error)
        name = NAME.bind_call(CLASS.bind_call(error))
        return nil unless name.is_a?(String)

        name = name.rpartition("::").last
        name.match?(/\A[A-Z]\w*\z/) && name.length <= MAX_TYPE_CHARS ? name : nil
      rescue StandardError
        nil
      end

      # `error`'s message, for summaries that share them; "" when it can't be had.
      def message_of(error)
        said = error.message
        said.is_a?(String) ? said.strip : ""
      rescue StandardError
        ""
      end

      # `summary` led by `purpose`, the author's words for what the extractor was doing, when there is one; bounded.
      def led(purpose, summary)
        bounded(purpose ? "#{purpose} failed: #{summary}" : summary)
      end

      # `text` when it has at most `MAX_SUMMARY_CHARS` characters, else at most that many of them followed by an
      # ellipsis, as the Rust SDK cuts a summary. A cut inside a word keeps none of that word: a URL cut before its
      # `@host` would keep credentials no redaction can recognize.
      def bounded(text)
        return text if text.length <= MAX_SUMMARY_CHARS

        cut = MAX_SUMMARY_CHARS
        cut -= 1 while cut.positive? && !WHITE_SPACE.include?(text[cut])
        "#{text[0, cut].sub(/[#{Regexp.escape(WHITE_SPACE)}]+\z/o, '')}…"
      end

      # `message` without `said`, its cause's message, when it ends with it whole, after nothing or a separator (white
      # space, `:`, `;`, `,` or `-`): the chain says it next. What's left loses its trailing separators. Words that only
      # end as the cause's message does are the author's own.
      def without_repeat(message, said)
        return message if said.empty? || !message.end_with?(said)

        before = message[0, message.length - said.length]
        return message unless before.empty? || WHITE_SPACE.include?(before[-1]) || SEPARATORS.include?(before[-1])

        trimmed(before, SEPARATORS)
      end

      # `message` without `whole`, a failed tool's whole message (or a pattern for its start): cut back to where it
      # starts, at the message's start or after `: ` or `(`, wherever it does, then without trailing separators. A
      # message that quotes only part of what the tool wrote is the author's own text.
      def without_tool(message, whole)
        return message if whole == ""

        at = message.index(whole)
        until at.nil?
          before = message[0, at]
          return trimmed(before, "#{SEPARATORS}(") if before.empty? || before.end_with?(": ", "(")

          at = message.index(whole, at + 1)
        end
        message
      end

      # `messages`, outermost first, each without the next's when it ends with it whole (`without_repeat`), the last
      # without `last`; those left with nothing are left out. `last` itself never is one of them.
      def own_words(messages, last = "")
        messages.each_with_index.filter_map do |message, index|
          own = without_repeat(message, messages[index + 1] || last)
          own unless own.empty?
        end
      end

      # `text` without the separators and white space it ends with.
      def trimmed(text, separators)
        text.sub(/[#{Regexp.escape(separators + WHITE_SPACE)}]+\z/, "")
      end
    end
  end
end
