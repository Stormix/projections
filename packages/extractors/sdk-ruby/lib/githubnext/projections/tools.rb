# frozen_string_literal: true

module GitHubNext
  module Projections
    # What a tool wrote, when it ran to a usable result: its `stdout`, as UTF-8, and the end of its `stderr` (its last
    # `MAX_STDERR` bytes, from the start of a line, after a note when it wrote more).
    ToolOutput = Data.define(:stdout, :stderr)

    # A tool `Request#run` ran that couldn't run to a usable result: it didn't start (`ToolNotStartedError`), failed
    # (`ToolFailedError`), wrote more than the extraction may read (`ToolOutputTooLargeError`), or wrote stdout that
    # isn't UTF-8. A failure's summary says only which tool and how, led by its `purpose`.
    class ToolError < Error
      # The tool, as it was named to `Request#run`.
      attr_reader :tool
      # What the extractor was doing, in its author's words, on one line; nil when it gave none.
      attr_reader :purpose

      def initialize(message, tool, words, purpose = nil)
        super(message)
        @tool = tool
        @purpose = Tools.one_line(purpose)
        # What a failure's summary says of it: the SDK's words alone, a frozen copy, so text added to the message the
        # error was raised with never reaches a summary.
        @words = words.dup.freeze
        # The message as raised, a frozen copy, so a summary still finds it where a wrapper quoted it once text was
        # added to the message since.
        @raised = message.dup.freeze
      end
    end

    # A tool that didn't start: it doesn't exist, isn't executable, or its working directory is missing.
    class ToolNotStartedError < ToolError
      def initialize(tool, purpose = nil)
        super("Could not start #{tool}", tool, "Could not start #{tool}", purpose)
      end
    end

    # A tool that ran and failed: it exited with an `exit_status` other than 0, or a signal stopped it (`signal`, its
    # number). Its message ends with what it `said`: the end of its `stderr`, else of its `stdout`.
    class ToolFailedError < ToolError
      # Its exit status, or nil when a signal stopped it.
      attr_reader :exit_status
      # The number of the signal that stopped it, or nil.
      attr_reader :signal
      # What it wrote to stdout.
      attr_reader :stdout
      # The end of what it wrote to stderr (its last `MAX_STDERR` bytes, from the start of a line).
      attr_reader :stderr
      # The end of its stderr, else of its stdout, as its message ends.
      attr_reader :said

      def initialize(tool, status, stdout, stderr, purpose = nil)
        @exit_status = status.exitstatus
        @signal = status.termsig
        words = if @signal
                  "#{tool} was stopped by #{Tools.stopped_by(@signal)}"
                else
                  "#{tool} exited with exit code #{@exit_status}"
                end
        @stdout = stdout
        @stderr = stderr
        @said = Tools.said(stdout, stderr)
        super(@said.empty? ? words : "#{words}: #{@said}", tool, words, purpose)
      end
    end

    # A tool that wrote more to stdout than the extraction may read, or than its run allowed (`max_stdout:`): its
    # message says which setting (the run's `max_stdout:` or the definition's `execution.maxOutputBytes`) raises the
    # `limit`, or that none can. `written` is how much it wrote, nil when that was more than `MAX_STDOUT`;
    # `extraction_limit` is the extraction's limit when the run's own, lower `max_stdout:` was `limit`, else nil.
    class ToolOutputTooLargeError < ToolError
      # The most it was allowed to write to stdout.
      attr_reader :limit
      # How much it wrote to stdout, or nil when that was more than `MAX_STDOUT`.
      attr_reader :written
      # The extraction's limit when the run's own `max_stdout:`, lower, was `limit`; else nil.
      attr_reader :extraction_limit

      def initialize(tool, limit, written, purpose = nil, extraction_limit = nil)
        @limit = limit
        @written = written
        @extraction_limit = extraction_limit
        words = Tools.over_words(tool, limit, written, extraction_limit)
        super(words, tool, words, purpose)
      end
    end

    # The SDK's tool runner: a program run from an argument list, never through a shell
    # (.decisions/0033-no-shell-string-parsing.md), with exactly the environment it's given, its stdout bounded and the
    # end of its stderr kept, as every SDK runs a tool. The runner supervises the extractor's whole process tree and
    # bounds it by the definition's `execution.timeoutMs`; a tool stays in that tree, so the runner's timeout stops it
    # with the extractor.
    module Tools
      # What precedes the kept end of a longer output.
      OMITTED = "[earlier output omitted]\n"
      # How much of a failed tool's output its message keeps, in bytes: with the extractor's context around it, it stays
      # inside the 4,096 characters of an extractor's stderr that the runner shows.
      SHOWN_BYTES = 3 * 1024
      # How much of a pipe one read takes.
      CHUNK_BYTES = 8 * 1024
      # How long a tool stopped for writing too much has for its stderr to end before the SDK stops reading it: a child
      # it started may hold the pipe open for as long as it runs.
      OVERFLOW_GRACE_SECONDS = 1
      # The characters cmd.exe reads as syntax in a batch file's arguments.
      BATCH_SYNTAX = /["%&|<>^!\r\n]/
      # A kibibyte and a mebibyte, for sizes said to people.
      KIBIBYTE = 1024
      MEBIBYTE = 1024 * 1024
      # What Windows tries after a name without an extension when `PATHEXT` doesn't say.
      WINDOWS_EXTENSIONS = ".COM;.EXE;.BAT;.CMD"

      # The variables every tool's base environment copies from the extractor's environment when it has them: the
      # search path, the Windows directory, the temporary directory the runner gives the extractor, the toolchain caches
      # the runner gives every extractor (Go's build and module caches, Cargo's target directory, and the list of those
      # it set), and on Windows the machine's locations and settings the runner gives every extractor and the empty
      # stand-ins for the user's data folders it gives one unless the definition grants the real ones, and the
      # ecosystems' offline variables the runner sets (only offline, `--offline`, so the tools an extractor runs
      # download nothing where they can).
      BASE_VARIABLES = %w[
        PATH SystemRoot TMPDIR TMP TEMP GOCACHE GOMODCACHE CARGO_TARGET_DIR PROJECTIONS_TOOLCHAIN_CACHES SystemDrive
        windir ProgramFiles ProgramFiles(x86) ProgramW6432 CommonProgramFiles CommonProgramFiles(x86) CommonProgramW6432
        ProgramData ALLUSERSPROFILE PROCESSOR_ARCHITECTURE PROCESSOR_ARCHITEW6432 PATHEXT ComSpec NUMBER_OF_PROCESSORS OS
        APPDATA LOCALAPPDATA CARGO_NET_OFFLINE GOPROXY GONOPROXY npm_config_offline YARN_ENABLE_OFFLINE_MODE PIP_NO_INDEX
        UV_OFFLINE COMPOSER_DISABLE_NETWORK MAVEN_ARGS GIT_NO_LAZY_FETCH
      ].freeze

      # The signals whose numbers every POSIX system shares, by name: a platform whose `Signal.list` names fewer
      # (Windows names neither SIGKILL nor SIGTERM's peers) still says them, as every SDK does.
      STANDARD_SIGNALS = {
        1 => "SIGHUP", 2 => "SIGINT", 3 => "SIGQUIT", 4 => "SIGILL", 5 => "SIGTRAP", 6 => "SIGABRT", 8 => "SIGFPE",
        9 => "SIGKILL", 11 => "SIGSEGV", 13 => "SIGPIPE", 14 => "SIGALRM", 15 => "SIGTERM"
      }.freeze

      module_function

      # The definition's `execution` settings, or `{}`.
      def execution(definition)
        settings = definition.is_a?(Hash) ? definition["execution"] : nil
        settings.is_a?(Hash) ? settings : {}
      end

      # The definition's `execution.maxOutputBytes`, `DEFAULT_STDOUT` unless it says otherwise, never more than
      # `MAX_STDOUT`.
      def max_output(definition)
        limit = execution(definition)["maxOutputBytes"]
        return DEFAULT_STDOUT unless limit.is_a?(Integer)

        limit.clamp(1, MAX_STDOUT)
      end

      # The names of the environment variables the definition grants its tools (`execution.environment`).
      def granted(definition)
        granted = execution(definition)["environment"]
        return [] if granted.nil?
        unless granted.is_a?(Array) && granted.all?(String)
          raise ArgumentError, "The definition's execution.environment must be an array of variable names"
        end

        granted.dup
      end

      # The base environment (a UTF-8 locale, UTC, and `BASE_VARIABLES`) plus each of `names` this process has.
      def environment(names)
        environment = {"LANG" => "C.UTF-8", "LC_ALL" => "C.UTF-8", "TZ" => "UTC"}
        (BASE_VARIABLES + names).each do |name|
          value = ENV.fetch(name, nil)
          environment[name] = value unless value.nil?
        end
        environment
      end

      # `purpose` on one line, its white space runs made single spaces; nil when nothing is left.
      def one_line(purpose)
        return nil unless purpose.is_a?(String)

        words = purpose.split
        words.empty? ? nil : words.join(" ")
      end

      # What stopped a process, said after `was stopped by`: the signal `number`'s name when the platform knows it
      # (`SIGKILL`), else its POSIX-standard name, else `signal` and its number.
      def stopped_by(number)
        name = Signal.signame(number)
        return "SIG#{name}" if name

        STANDARD_SIGNALS.fetch(number, "signal #{number}")
      end

      # `count` bytes for people: `64 MiB`, `1.5 MiB`, `812 KiB`, `96 bytes`.
      def size(count)
        if count >= MEBIBYTE && (count % MEBIBYTE).zero?
          "#{count / MEBIBYTE} MiB"
        elsif count >= MEBIBYTE
          format("%.1f MiB", count.fdiv(MEBIBYTE))
        elsif count >= KIBIBYTE
          "#{count / KIBIBYTE} KiB"
        else
          "#{count} bytes"
        end
      end

      # What `tool` writing `written` bytes (nil: more than `MAX_STDOUT`) past `limit` says: the run's own
      # `max_stdout:` when that was `limit`, below the extraction's (`extraction_limit`), else the definition's
      # `execution.maxOutputBytes`.
      def over_words(tool, limit, written, extraction_limit)
        most = size(MAX_STDOUT)
        if written.nil?
          return "#{tool} wrote more than #{MAX_STDOUT} bytes (#{most}) to stdout, the most execution.maxOutputBytes " \
                 "may allow: narrow what the projection extracts (its inputs or execution.scope) or split it into several"
        end
        if extraction_limit.nil?
          return "#{tool} wrote #{written} bytes (#{size(written)}) to stdout, more than the extraction's limit of " \
                 "#{limit} bytes (#{size(limit)}), which execution.maxOutputBytes sets: set execution.maxOutputBytes " \
                 "to at least #{written} (it may be up to #{MAX_STDOUT}, #{most})"
        end
        over = "#{tool} wrote #{written} bytes (#{size(written)}) to stdout, more than the command's limit of #{limit} " \
               "bytes (#{size(limit)}), which its max_stdout sets"
        if written <= extraction_limit
          return "#{over}: set max_stdout to at least #{written} (it may be up to the extraction's limit of " \
                 "#{extraction_limit} bytes, #{size(extraction_limit)})"
        end
        "#{over}: set max_stdout and execution.maxOutputBytes to at least #{written} (execution.maxOutputBytes may " \
          "be up to #{MAX_STDOUT}, #{most})"
      end

      # The last `maximum` bytes of `data`, from the start of a line, after a note when anything was left out: a line
      # the cut falls inside is left out whole, since its end alone can hold what its start would have marked, such as
      # a URL's password without its `://`.
      def tail(data, maximum)
        data = data.b
        return text(data) if data.bytesize <= maximum

        kept = data.byteslice(data.bytesize - maximum, maximum)
        unless data.getbyte(data.bytesize - maximum - 1) == "\n".ord
          newline = kept.index("\n")
          kept = newline.nil? ? "".b : kept.byteslice(newline + 1..)
        end
        OMITTED + text(kept)
      end

      # `data`'s bytes as UTF-8 text, each byte that isn't UTF-8 a replacement character.
      def text(data)
        data.dup.force_encoding(Encoding::UTF_8).scrub
      end

      # What a failed tool said: the end of its stderr or, for a tool that reports errors on stdout, of its stdout.
      def said(stdout, stderr)
        blank = stderr.delete_prefix(OMITTED).strip.empty?
        told = blank && !stdout.strip.empty? ? stdout : stderr
        tail(told.sub(/\A[\r\n]+/, "").b, SHOWN_BYTES).strip
      end

      # Refuses arguments a Windows batch file could not receive literally, without quoting their contents.
      def check_batch_arguments(program, arguments)
        return unless program.downcase.end_with?(".cmd", ".bat")

        arguments.each.with_index(1) do |argument, position|
          next unless argument.match?(BATCH_SYNTAX)

          raise ArgumentError,
                "Argument #{position} of a batch file holds a character cmd.exe reads as syntax " \
                "(\" % & | < > ^ ! or a line break), which no argument list can pass to it as given: run cmd.exe " \
                "itself with the command line you mean, or a program rather than a batch file"
        end
      end

      # The program `tool` names: `tool` itself when it has a path; else the first program of that name in a directory
      # on `environment`'s `PATH` (with its `PATHEXT` on Windows), as an absolute path, or nil when there's none or no
      # `PATH`, as the other SDKs find it, never on this process's. A relative `PATH` entry is relative to `directory`,
      # where the tool runs.
      def program(tool, environment, directory)
        return tool if tool.include?("/") || (Gem.win_platform? && tool.include?("\\"))

        path = variable(environment, "PATH")
        return nil if path.nil?

        path.split(File::PATH_SEPARATOR).each do |entry|
          next if entry.empty?

          candidates(File.expand_path(entry, directory), tool, environment).each do |file|
            return file if File.file?(file) && (Gem.win_platform? || File.executable?(file))
          end
        end
        nil
      end

      # `environment`'s variable `name`, in any case on Windows, as Windows reads names.
      def variable(environment, name)
        return environment[name] unless Gem.win_platform?

        environment.find { |key, _| key.casecmp?(name) }&.last
      end

      # The files `tool` in `directory` may be: on Windows, without an extension, it with each of `PATHEXT`'s.
      def candidates(directory, tool, environment)
        path = File.join(directory, tool)
        return [path] if !Gem.win_platform? || tool.include?(".")

        given = variable(environment, "PATHEXT")
        extensions = given.nil? || given.empty? ? WINDOWS_EXTENSIONS : given
        extensions.split(";").reject(&:empty?).map { |extension| "#{path}#{extension}" }
      end

      # Runs `tool` with `arguments` in `directory` with exactly `environment`, writing `stdin` to it, and waits for it.
      # Stdout is bounded to `limit` bytes (at most `MAX_STDOUT`): a tool that writes more fails, saying how much it
      # wrote, counted up to `MAX_STDOUT`. Only the end of stderr is kept. `extraction_limit` is the extraction's limit
      # when `limit` is the run's own, lower `max_stdout:`.
      def run(tool, arguments, directory:, stdin:, environment:, limit:, purpose:, extraction_limit: nil)
        argv = [tool, *arguments]
        unless tool.is_a?(String) && !tool.empty? && argv.all? { |part| part.is_a?(String) && !part.include?("\0") }
          raise ArgumentError, "A tool's command must be a nonempty argument list of strings without NULs"
        end

        program = program(tool, environment, directory)
        raise ToolNotStartedError.new(tool, purpose) if program.nil?

        check_batch_arguments(program, arguments) if Gem.win_platform?
        limit = limit.clamp(0, MAX_STDOUT)
        status, output, ending = spawned(program, tool, arguments, directory, environment, stdin.to_s.b, limit, purpose)
        stderr = tail(ending, MAX_STDERR)
        if output[:counted] > limit
          written = output[:counted] <= MAX_STDOUT ? output[:counted] : nil
          raise ToolOutputTooLargeError.new(tool, limit, written, purpose, extraction_limit)
        end
        raise ToolFailedError.new(tool, status, text(output[:kept]), stderr, purpose) unless status.success?

        stdout = output[:kept].force_encoding(Encoding::UTF_8)
        unless stdout.valid_encoding?
          raise ToolError.new("Extractor tool stdout is not UTF-8", tool, "Extractor tool stdout is not UTF-8", purpose)
        end

        ToolOutput.new(stdout:, stderr:)
      end

      # Runs `program` (named `tool`) and waits for it: how it ended, what it wrote to stdout (`kept`, its first `limit`
      # bytes, and how much it wrote, `counted`) and the end of its stderr.
      def spawned(program, tool, arguments, directory, environment, data, limit, purpose)
        stdin_read, stdin_write = IO.pipe
        stdout_read, stdout_write = IO.pipe
        stderr_read, stderr_write = IO.pipe
        begin
          pid = Process.spawn(environment, [program, tool], *arguments, chdir: directory, unsetenv_others: true,
                                                                        in: stdin_read, out: stdout_write,
                                                                        err: stderr_write, close_others: true)
        rescue SystemCallError, ArgumentError
          [stdin_read, stdin_write, stdout_read, stdout_write, stderr_read, stderr_write].each(&:close)
          raise ToolNotStartedError.new(tool, purpose)
        end
        [stdin_read, stdout_write, stderr_write].each(&:close)
        threads = [Thread.new { write(stdin_write, data) }, Thread.new { read_end(stderr_read) }]
        output = read_bounded(stdout_read, limit)
        if output[:counted] > MAX_STDOUT
          # Past the most anything reads, stop the tool rather than wait on a full pipe, and close the pipe: a child the
          # tool started, still writing to it (and holding stderr), stops on a broken pipe rather than waiting forever.
          Process.kill(:KILL, pid)
          stdout_read.close
        end
        _, status = Process.wait2(pid)
        if output[:counted] > MAX_STDOUT && !threads.all? { |thread| thread.join(OVERFLOW_GRACE_SECONDS) }
          # A child it started still holds stdin or stderr: stop writing and reading them rather than wait on it.
          [stdin_write, stderr_read].each(&:close)
        end
        threads.first.join
        ending = threads.last.value
        [stdout_read, stderr_read].each(&:close)
        [status, output, ending]
      end

      # What `pipe` writes, kept up to `limit` bytes, with how much it wrote, up to past `MAX_STDOUT`.
      def read_bounded(pipe, limit)
        kept = "".b
        counted = 0
        while (chunk = read_chunk(pipe))
          counted += chunk.bytesize
          kept << chunk if counted <= limit
          break if counted > MAX_STDOUT
        end
        {kept:, counted:}
      end

      # The end of what `pipe` writes: its last `MAX_STDERR` bytes and one more, to tell whether the cut falls between
      # lines.
      def read_end(pipe)
        kept = "".b
        while (chunk = read_chunk(pipe))
          kept << chunk
          kept = kept.byteslice(kept.bytesize - MAX_STDERR - 1..) if kept.bytesize > 2 * (MAX_STDERR + 1)
        end
        kept
      end

      # The next chunk `pipe` writes, or nil at its end or once it is closed.
      def read_chunk(pipe)
        pipe.readpartial(CHUNK_BYTES)
      rescue IOError
        nil
      end

      # Writes `data` to the tool and closes its stdin; a tool that stopped reading is fine.
      def write(pipe, data)
        pipe.write(data)
      rescue IOError, SystemCallError
        nil
      ensure
        begin
          pipe.close
        rescue IOError, SystemCallError
          nil
        end
      end
    end
  end
end
