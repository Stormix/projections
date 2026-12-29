# frozen_string_literal: true

module GitHubNext
  module Projections
    # A request the SDK can't read: none on stdin, one that isn't JSON or a JSON object, one of another protocol
    # version, or one without what an accessor needs (a `repository.root`).
    class RequestError < Error; end

    # The extractor request: the protocol's JSON object, read from stdin, with accessors for what extractors usually
    # read, the subject's anchors it checks, the warnings it reports, and the extraction it finishes and writes.
    # `Projections.run` reads one and gives it to the extractor.
    class Request
      # The mode in which the runner gives the revision as Git objects, with nothing on disk.
      GIT_OBJECTS = "git-objects"
      # How much of stdin one read takes.
      CHUNK_BYTES = 64 * 1024

      # The warnings `warn` reported, at most `MAX_WARNINGS` of them, as `Diagnostic`s.
      attr_reader :warnings

      # Reads the request from `io` (stdin unless given), at most `MAX_REQUEST_BYTES`; `log` is where its warnings
      # also go (stderr unless given). Raises `RequestError` when there is none (a terminal sends none) or it isn't
      # one this SDK reads.
      def self.read(io = $stdin, log: $stderr)
        raise RequestError, Messages.say(:no_request) if io.respond_to?(:tty?) && io.tty?

        parse(bounded(io), log:)
      end

      # The request the JSON `text` holds; `log` is where its warnings also go (stderr unless given). Raises
      # `RequestError` when it isn't one this SDK reads.
      def self.parse(text, log: $stderr)
        begin
          value = Json.parse(text.b.force_encoding(Encoding::UTF_8))
        rescue Json::ParseError => error
          raise RequestError, Messages.say(:request_not_json, error: error.message)
        end
        raise RequestError, Messages.say(:request_not_object) unless value.is_a?(Hash)

        unless value.key?("protocolVersion")
          raise RequestError, Messages.say(:request_no_protocol_version, protocolVersion: PROTOCOL_VERSION)
        end

        version = value["protocolVersion"]
        # 0.0 and 0e10 are this protocol's too.
        unless version.is_a?(Numeric) && version.zero?
          raise RequestError, Messages.say(:request_protocol_version, version: Messages.quoted(version),
                                                                      protocolVersion: PROTOCOL_VERSION)
        end

        value["protocolVersion"] = PROTOCOL_VERSION
        new(value, log:)
      end

      # All of `io`, as bytes, failing past the most a request may hold.
      def self.bounded(io)
        io.binmode if io.respond_to?(:binmode)
        data = "".b
        while (chunk = io.read(CHUNK_BYTES))
          if data.bytesize + chunk.bytesize > MAX_REQUEST_BYTES
            raise RequestError, "The extractor request on stdin is over #{MAX_REQUEST_BYTES} bytes, the most it holds"
          end

          data << chunk.b
        end
        data
      end
      private_class_method :bounded

      # A request over `json`, its protocol's object as `Json.parse` gives it. `Request.read` and `Request.parse` make
      # one, checked.
      def initialize(json, log: $stderr)
        @json = json
        @log = log
        @warnings = []
        @subject = Subject.new(project, repository)
        @written = false
      end

      # The request as the protocol's types: a `Schema::Request` over a copy of its JSON, which writes it back as it
      # was read, members this SDK doesn't know included.
      def message
        @message ||= Schema::Request.from_h(Json.plain(@json))
      end

      # `repository`: where the examined revision is and what it is, as JSON.
      def repository
        object(@json["repository"])
      end

      # The definition's project, relative to the repository's root and `/`-separated; `""` for the root.
      def project
        project = repository["project"]
        project.is_a?(String) ? project : ""
      end

      # The examined revision's root directory (`repository.root`); a `RequestError` when the request has none, as in
      # `git-objects` mode.
      def repository_root
        root = repository["root"]
        raise RequestError, Messages.say(:no_root) unless root.is_a?(String) && !root.empty?

        root
      end

      # The project's directory in the examined revision: read its files here, and give evidence relative to it.
      def root
        within(repository_root, project)
      end

      # The project's files in the examined revision, project-relative, `/`-separated and in byte order: those in
      # `repository.scope` when it declares one. They are the revision's own files, what Git lists for it (a commit's
      # tree; in the working tree, tracked files and untracked ones it doesn't ignore), and the build output the
      # definition declares (`repository.buildOutputs`), even where Git ignores it. The runner lists them before any
      # prepare step runs (`repository.files`), so they are the same in every workspace mode, and installed
      # dependencies and generated files are never among them, though they stay on disk to read by path. List the
      # revision's files with this rather than walking `root` or running `git ls-files` yourself, which fails in a copy.
      def files
        scope = repository["scope"]
        # Indexed, as a scope a glob expanded can hold an entry per file: each path is looked up by itself and its folders.
        entries = scope&.to_h { |entry| [entry, true] }
        prefix = project.empty? ? "" : "#{project}/"
        names = revision_names.select do |path|
          path.start_with?(prefix) && (entries.nil? || ScopeGlob.within_entries?(entries, path))
        end
        names.map { |path| path.delete_prefix(prefix) }.uniq.sort
      end

      # `relative`, a path in the project, as a repository-relative `/`-separated path: `..` may leave the project, but
      # never the repository, which raises `ExtractorInputError`.
      def repository_path(relative)
        Paths.join(project, relative)
      end

      # Where `relative`, a path in the project, is on disk: in the revision's directory, reached through directories
      # alone, never a symbolic link, and existing unless `allow_missing:`; else `ExtractorInputError` says why. Use it
      # for a directory to run a tool in; read files with `read_bytes` or `read_text`.
      def resolve_path(relative, allow_missing: false)
        Paths.resolve(repository_root, repository_path(relative), allow_missing:, given: relative)
      end

      # The bytes of `relative`, a file of the revision (a path in the project), at most `max_bytes`. It is never read
      # through a symbolic link, even one swapped in after the path was checked, and only when it is one of the
      # revision's own files: within the declared scope, and among its files (a file Git ignores in a checkout isn't
      # one). A path refused raises `ExtractorInputError`, saying why; a file that can't be read, or holds more than
      # `max_bytes`, raises `IOError`. A commit given as Git objects is read from them.
      def read_bytes(relative, max_bytes: MAX_READ_BYTES)
        normalized = repository_path(relative)
        within_scope(normalized, relative)
        objects = repository["mode"] == GIT_OBJECTS
        # A symbolic link is refused before the listing is read, so the refusal says why; Git objects refuse one when
        # read.
        Paths.resolve(repository_root, normalized, given: relative) unless objects
        @revision ||= revision_names.to_h { |name| [Paths.normalize(name), true] }
        unless @revision.key?(normalized)
          raise ExtractorInputError.new(
            "#{normalized} is not a file of the examined revision (it doesn't exist, or Git ignores it)", relative
          )
        end
        return git_objects.read(normalized, max_bytes) if objects

        Paths.read_beneath(repository_root, normalized, max_bytes)
      end

      # `relative`, a UTF-8 file of the revision (a path in the project, at most `MAX_READ_BYTES`), read as
      # `read_bytes` reads it. A leading byte order mark is kept; a file that isn't UTF-8 raises `IOError`.
      def read_text(relative)
        text = read_bytes(relative).force_encoding(Encoding::UTF_8)
        raise IOError, "Cannot read UTF-8 extractor input #{relative}" unless text.valid_encoding?

        text
      end

      # Estimates how many tokens a language model counts in `text`, with the estimator version and family the
      # definition's `tokens` names (`family:` overrides its family): a `TokenEstimate`. A definition without `tokens`
      # is an error: the version is never implicit, so an extraction's estimates are the same in every release.
      def estimate_tokens(text, family: nil)
        settings = definition["tokens"]
        unless settings.is_a?(Hash) && settings["estimator"]
          raise ArgumentError, Messages.say(:tokens_need_estimator, function: "Request#estimate_tokens")
        end

        Tokens.estimate(text, estimator: settings["estimator"], family: family || settings["family"])
      end

      # Whether `path`, an anchor of what the projection describes (its subject: a workflow, a manifest, a schema
      # file), is one of the project's `files` or a folder holding some. `finish` reports the subject's `presence`:
      # `absent` when no anchor checked exists (the extraction must then have no items, and names those anchors in
      # `missingInputs`), else `present`, when anchors checked beside one that exists, such as a fallback location,
      # aren't missing. Don't check inputs whose absence leaves the subject in place this way.
      def subject_exists?(path)
        name = @subject.anchor_name(path)
        @subject.require_in_scope(name)
        exists = name.empty? || listing.any? { |file| file == name || file.start_with?("#{name}/") }
        @subject.record(name, exists)
        exists
      end

      # `subject_exists?` for a glob anchor: whether `pattern` (`*` within a folder, `**` across folders, `?` one
      # character) matches one of the project's `files`. One that matches none is a missing input when no anchor
      # exists. Like a path anchor, a pattern without a wildcard outside a declared scope is an error; one with a
      # wildcard is matched within the scope.
      def subject_matches?(pattern)
        name = @subject.anchor_name(pattern, glob: true)
        @subject.require_in_scope(name, glob: true)
        expression = Subject.glob(name)
        matches = listing.any? { |file| expression.match?(file) }
        @subject.record(name, matches)
        matches
      end

      # `subject_matches?` for alternative globs an extractor discovers its subject with when its inputs don't name it,
      # such as `**/*.gemspec` and `**/Gemfile`: whether any matches one of the project's `files`. Those that match are
      # the anchors, so an alternative the revision doesn't use isn't recorded as missing; when none matches, every one
      # is. An alternative without a wildcard outside a declared scope isn't one this extractor can check, so it is left
      # out, and it is an error only when every one is.
      def subject_matches_any?(patterns)
        alternatives = patterns.map do |pattern|
          pattern.is_a?(String) ? pattern.sub(%r{\A(?:\./)+}, "").sub(%r{/+\z}, "") : pattern
        end
        reachable = alternatives.select do |pattern|
          @subject.outside_scope(@subject.anchor_name(pattern, glob: true), glob: true).nil?
        end
        alternatives = reachable unless reachable.empty?
        matching = alternatives.select { |pattern| listing.any? { |file| Subject.glob(pattern).match?(file) } }
        (matching.empty? ? alternatives : matching).each { |pattern| subject_matches?(pattern) }
        !matching.empty?
      end

      # The project's directory where its dependencies (a bundle, node_modules) are installed, or nil.
      def checkout
        checkout = repository["checkout"]
        checkout.is_a?(String) && !checkout.empty? ? within(checkout, project) : nil
      end

      # The custom extractor's own cache directory for its projection (also `PROJECTIONS_EXTRACTOR_CACHE`), or nil:
      # kept across runs and revisions for what it builds and downloads, never its extractions.
      def cache_directory
        directory = object(@json["cache"])["directory"]
        directory.is_a?(String) && !directory.empty? ? directory : nil
      end

      # The projection's ID.
      def id
        object(@json["projection"])["id"]
      end

      # The projection's definition, as JSON.
      def definition
        object(object(@json["projection"])["definition"])
      end

      # The definition's `inputs`, or `{}`.
      def inputs
        object(definition["inputs"])
      end

      # Whether the run is trusted (`--trust`).
      def trusted?
        object(@json["capabilities"])["trusted"] == true
      end

      # Fails with `TrustRequiredError` unless the run is trusted (`--trust`): call it immediately before running
      # ecosystem tools or repository code. `run` calls it unless told the tool runs no repository code.
      def require_trust
        return if trusted?

        raise TrustRequiredError,
              "#{definition['id'] || 'Extractor'} executes ecosystem tools or repository code; review it and pass --trust."
      end

      # The most a tool may write to stdout: what the extractor itself may write, the definition's
      # `execution.maxOutputBytes` (`DEFAULT_STDOUT` unless it says otherwise, never more than `MAX_STDOUT`).
      def max_tool_output
        Tools.max_output(definition)
      end

      # The names of the environment variables the definition grants its tools (`execution.environment`).
      def granted_variables
        Tools.granted(definition)
      end

      # The environment a tool runs with: the base one (a UTF-8 locale, UTC, and `PATH`, `SystemRoot`, the temporary
      # directory and toolchain caches the runner gives the extractor, and on Windows its machine locations and user
      # folder stand-ins) plus each of `names` (by default the definition's grants) this process has, all with this
      # process's values.
      def tool_environment(names = nil)
        Tools.environment(names || granted_variables)
      end

      # Runs `tool` (a path, or a name found on the tool environment's `PATH`) with `arguments`, each passed as it is,
      # never through a shell, and waits for it; answers a `ToolOutput`. It checks trust first (unless `require_trust:`
      # is false, for a tool that runs no repository code), and runs in the project's directory unless `chdir:` names
      # another, with `tool_environment` and `environment:` over it, its stdout bounded by `max_tool_output` (and
      # `max_stdout:`, never more), reading `stdin:` (a string). When it fails it raises a `ToolError`
      # (`ToolNotStartedError`, `ToolFailedError`, `ToolOutputTooLargeError`), which a failure's summary says only in
      # the SDK's words, led by `purpose:`: what the extractor was doing, in your words (`purpose: "Building the
      # application"` gives `Building the application failed: bundle exited with exit code 1`), whatever the summaries.
      # The summary is shared beyond the run's log: you are responsible for `purpose:` holding no tool output and no
      # secret. A blank one is none.
      def run(tool, arguments = [], purpose: nil, chdir: nil, stdin: nil, environment: nil, max_stdout: nil,
              require_trust: true)
        self.require_trust if require_trust
        extraction = max_tool_output
        # The run's own cap, when it is lower than the extraction's and so the limit the tool is held to.
        capped = !max_stdout.nil? && max_stdout < extraction
        Tools.run(tool, arguments.to_a, directory: chdir || root, stdin:,
                                        environment: tool_environment.merge(environment || {}),
                                        limit: capped ? max_stdout : extraction, purpose:,
                                        extraction_limit: capped ? extraction : nil)
      end

      # Reports `warning` about the examined revision without failing: a message, or a hash or `Diagnostic` with a
      # `message` and, where known, its `path` (relative to the project), `line`, `column` and `code`. The extraction is
      # written with it among its `warnings`, which Projections records with the saved extraction's limitations; it also
      # goes to stderr. At most `MAX_WARNINGS` are kept.
      def warn(warning)
        checked = Diagnostic.from(warning, "A warning")
        @log.write("warning: #{checked}\n")
        @warnings << checked if @warnings.length < MAX_WARNINGS
        checked
      end

      # `extraction` (a `Schema::Extraction`, or a hash with string or symbol keys) as the runner reads it, as
      # `Projections.normalize` makes it, with the subject's `presence` and the anchors it lacks among its
      # `missingInputs`, when the extractor checked its subject (`subject_exists?`, `subject_matches?`): `absent` when
      # none of the anchors exists, which fails if there are items, else `present`, unless the extractor gave one. The
      # anchors it lacks are added to `missingInputs` when none exists, or when `presence` is given as `absent`: once one
      # exists, those checked beside it aren't missing.
      def finish(extraction)
        Schema::Extraction.from_h(@subject.apply(Normalization.document(extraction)))
      end

      # Publishes `extraction`, finished, once: to the file the request names in `result` (and only there, so stdout is
      # free for any output), else to `io`, stdout unless given, with the warnings `warn` reported beside it; answers
      # it. More than the runner reads fails with `ExtractorFailedError` instead.
      def write(extraction, io = $stdout)
        raise ArgumentError, Messages.say(:result_written_twice, function: "Request#write") if @written

        finished = finish(extraction)
        document = finished.to_h
        document["warnings"] = @warnings.map(&:as_json) unless @warnings.empty?
        text = Json.generate(document)
        target = Publishing.target(@json)
        if target && text.bytesize > target[:max_bytes]
          # More than the runner reads: the extractor fails saying so instead, in the shared words.
          raise ExtractorFailedError, Messages.say(:result_too_large, bytes: text.bytesize, maxBytes: target[:max_bytes])
        end

        # Stdout is claimed before it's written, since bytes may reach it before a failure and a report can't follow
        # them. A result file is published whole or not at all, so it's claimed once it is: a failure to publish it
        # leaves the file to the failure report.
        @written = true unless target
        Publishing.publish(target, text, io)
        @written = true
        finished
      end

      # Whether `write` published the extraction, or began writing it to stdout.
      def written?
        @written
      end

      # The failure report `error` ends the extractor with, the warnings reported so far beside it: an
      # `ExtractorFailedError`'s summary and first error, else a summary in the SDK's words as `summaries` says (`:sdk`
      # or `:messages`).
      def failure_report(error, summaries: :sdk)
        Report.failure(error, @warnings, summaries)
      end

      # Publishes `report`, a failure report, as `write` publishes an extraction, as far as it can: one that can't be
      # published is said on `log`.
      def publish_report(report, io = $stdout, log = $stderr)
        Report.publish(Publishing.target(@json), report, io, log)
      end

      private

      # The project's files, listed once.
      def listing
        @listing ||= files
      end

      # The revision's own files, repository-relative, with the build outputs the definition declares: what `files`
      # lists, before it narrows them to the project and the scope.
      def revision_names
        listing = object(repository["files"])["file"]
        names = if listing.is_a?(String) && !listing.empty?
                  Files.listed_before(listing)
                elsif repository["mode"] == GIT_OBJECTS
                  git_objects.files
                elsif repository["mode"] == "materialized"
                  Files.walk(repository_root)
                else
                  Files.git(repository_root)
                end
        outputs = repository["buildOutputs"]
        names + (outputs.is_a?(Array) ? outputs.grep(String) : [])
      end

      # Fails unless `normalized`, the repository-relative path of `relative`, is within the declared scope. A scope's
      # globs can list thousands of paths: indexed once, each read checks the path and its parents.
      def within_scope(normalized, relative)
        scope = repository["scope"]
        return if scope.nil?

        @scope ||= scope.to_h { |entry| [entry.split("/").reject { |part| ["", "."].include?(part) }.join("/"), true] }
        parts = normalized.split("/")
        return if (1..parts.length).any? { |end_at| @scope.key?(parts.first(end_at).join("/")) }

        raise ExtractorInputError.new(
          "The extractor read #{normalized}, outside its declared scope (#{scope.join(', ')}); declare it in the " \
          "definition's scope", relative
        )
      end

      # The examined commit's Git objects, in `git-objects` mode (`repository.git`), opened once.
      def git_objects
        @git_objects ||= begin
          git = object(repository["git"])
          GitObjects.new(git["directory"], git["tree"])
        end
      end

      def object(value)
        value.is_a?(Hash) ? value : {}
      end

      def within(directory, project)
        project.empty? ? directory : File.join(directory, *project.split("/"))
      end
    end
  end
end
