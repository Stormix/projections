# frozen_string_literal: true

# The Ruby SDK's conformance driver (docs/contracts/extractors.md#conformance): reads one case, `{"family", "case"}`,
# on stdin and writes `{"value"}` or `{"error"}` on stdout. Every case runs in this process through the SDK's public
# API, which reads a request from any stream and writes to any, except a result case, which runs as an extractor runs,
# in a process of its own whose stdout a child shares. Not part of the gem.

require "open3"
require "rbconfig"
require "stringio"
require "tempfile"
require_relative "../lib/githubnext/projections"
require_relative "../lib/githubnext/projections/testing"

module Conformance
  Projections = GitHubNext::Projections

  # How many characters of what a failed tool wrote a failures case's `quote` keeps.
  QUOTED_CHARS = 60

  # The argument that runs this driver as a result case's extractor.
  RESULT = "--result"

  # The environment variable a result case's extractor reads its case from.
  CASE = "PROJECTIONS_CONFORMANCE_CASE"

  module_function

  # A case's accessor, by its TypeScript name.
  def accessor(request, name)
    case name
    when "project" then request.project
    when "repositoryRoot" then request.repository_root
    when "root" then request.root
    when "checkout" then request.checkout
    when "cacheDirectory" then request.cache_directory
    when "id" then request.id
    when "definition" then request.definition
    when "inputs" then request.inputs
    when "trusted" then request.trusted?
    else raise "no accessor #{name}"
    end
  end

  # A protocol case: the case's request (or its text) read, then its accessors answered, its checks, warnings and
  # failure or extraction run, as an extractor written in Ruby would.
  def protocol(given)
    text = given.key?("stdinText") ? given["stdinText"] : Projections::Json.generate(given["stdin"])
    request = Projections::Request.parse(text, log: StringIO.new)
    return given["accessors"].to_h { |name| [name, accessor(request, name)] } if given.key?("accessors")

    checked = (given["checks"] || []).map do |name, argument|
      case name
      when "subjectExists" then request.subject_exists?(argument)
      when "subjectMatches" then request.subject_matches?(argument)
      else raise "no check #{name}"
      end
    end
    (given["warnings"] || []).each { |warning| request.warn(warning) }
    return request.failure_report(failure(given["fail"])) if given.key?("fail")
    return checked unless given.key?("result")

    written = StringIO.new
    request.write(given["result"], written)
    Projections::Json.parse(written.string)
  end

  # The failure `Projections.fail` raises for a case's `fail`, `[summary, first?]`.
  def failure(fail)
    Projections.fail(*fail)
  rescue Projections::ExtractorFailedError => error
    error
  end

  # A round-trip case: a request or an extraction read into the SDK's types, every field read, and written again.
  def round_trip(given)
    text = Projections::Json.generate(given["value"])
    record = if given["message"] == "request"
               Projections::Request.parse(text).message
             else
               Projections::Schema::Extraction.from_h(Projections::Json.parse(text))
             end
    read(record)
    record.to_h
  end

  # Reads every field of `value`, a record, and of every record it holds.
  def read(value)
    case value
    when Projections::Record then value.class.fields.each_key { |name| read(value.public_send(name)) }
    when Array then value.each { |item| read(item) }
    end
  end

  # A contract case: the value the SDK uses for the constant the case names.
  def contract(given)
    constant = given["name"].gsub(/([a-z0-9])([A-Z])/, '\1_\2').upcase
    raise "The SDK has no constant #{constant}" unless Projections.const_defined?(constant, false)

    Projections.const_get(constant, false)
  end

  # A failures case: an extractor run as `Projections.run` runs one, on the case's request, that warns and then fails
  # as the case says, or raises its error, each message's the one around the next's. Its answer is the failure report
  # it wrote, its exit status and what it wrote to stderr.
  def failures(given)
    stdout = StringIO.new
    stderr = StringIO.new
    summaries = given["summaries"] == "messages" ? :messages : :sdk
    status = 0
    begin
      stdin = StringIO.new(Projections::Json.generate(given["stdin"]))
      Projections.run(summaries:, stdin:, stdout:, stderr:) do |request|
        (given["warnings"] || []).each { |warning| request.warn(warning) }
        Projections.fail(*given["fail"]) if given.key?("fail")
        raise wrapped(request, given) if given.key?("tools")

        raise chained(given["raise"])
      end
    rescue SystemExit => ended
      status = ended.status
    end
    {"exit" => status, "report" => Projections::Json.parse(stdout.string), "stderr" => stderr.string}
  end

  # `error` raised, so that it is raised from `cause`, as Ruby chains errors; answered.
  def raised(error, cause)
    raise error, cause:
  rescue StandardError => raised
    raised
  end

  # An error with each of `messages`, each caused by the next.
  def chained(messages)
    messages.reverse.reduce(nil) { |cause, message| raised(RuntimeError.new(message), cause) }
  end

  # The error a failures case's tool ends with: as the SDK's runner raises it, with `runner`, given its purpose; else
  # as Ruby raises for a program that fails, `Kernel#system` with `exception: true`. What it wrote to stderr goes to
  # `wrote`.
  def tool_error(request, tool, wrote)
    if tool["runner"]
      ran(request, tool, wrote)
    else
      system_error(tool, wrote)
    end
  end

  def ran(request, tool, wrote)
    command = tool["command"]
    request.run(command.first, command.drop(1), purpose: tool["purpose"], max_stdout: tool["maxStdout"])
    raise "the tool #{tool} succeeded"
  rescue Projections::ToolError => error
    wrote << error.stderr if error.is_a?(Projections::ToolFailedError)
    error
  end

  def system_error(tool, wrote)
    Tempfile.create("stderr") do |file|
      file.close
      # Ruby runs a command line, one string, with the shell; it has no argument list a shell runs.
      command = tool.key?("command") ? tool["command"] : [tool["shell"]]
      system(*command, out: File::NULL, err: file.path, exception: true)
      raise "the tool #{tool} succeeded"
    rescue RuntimeError => error
      raise unless error.message.start_with?("Command failed")

      wrote << File.read(file.path)
      error
    end
  end

  # A failures case's tools' error, through each of its `wrap` in turn.
  def wrapped(request, given)
    wrote = +""
    error = tool_error(request, given["tools"].first, wrote)
    given["tools"].drop(1).each { |tool| tool_error(request, tool, +"") }
    (given["wrap"] || []).each do |wrap|
      raise "Ruby has no error that holds several, which gaps.json declares" if wrap.key?("aggregate")

      error = if wrap.key?("stage")
                staged(wrap["stage"], error)
              else
                raised(RuntimeError.new(around(wrap, error, wrote)), error)
              end
    end
    error
  end

  # The error a pipeline raises for a stage named `name` that raises `error`.
  def staged(name, error)
    Projections::Pipeline.new([Projections::Stage.new(name) { raise error }]).run(Object.new)
  rescue Projections::StageFailedError => failed
    failed
  end

  # The message a `cause`, `same`, `dashed`, `repeat`, `quote` or `embed` wrap raises around `error`; a quote is of
  # what the first tool wrote to stderr, `wrote`.
  def around(wrap, error, wrote)
    if wrap.key?("cause") then wrap["cause"]
    elsif wrap.key?("dashed") then "#{wrap['dashed']} - #{error.message}"
    elsif wrap.key?("same") then error.message
    elsif wrap.key?("repeat") then "#{wrap['repeat']}: #{error.message}"
    elsif wrap.key?("quote") then "#{wrap['quote']}: #{wrote[0, QUOTED_CHARS]}"
    else "#{wrap['embed']} (#{error.message})"
    end
  end

  # A tokens case: the estimate the SDK gives the case's text, and the pieces its pre-tokenizer splits it into.
  def tokens(given)
    text = given["text"] || ""
    estimate = Projections.estimate_tokens(text, estimator: given["estimator"], family: given["family"])
    {"expected" => estimate.as_json, "pieces" => Projections.const_get(:Tokens).pieces(text, given["estimator"])}
  end

  # A composition case: its stages, each recording its name in the context (one named `fails` fails), composed.
  def composition(given)
    stage = lambda do |name|
      Projections::Stage.new(name) do |ran|
        raise "the stage `fails` ran" if name == "fails"

        ran << name
      end
    end
    pipeline = Projections::Pipeline.new(given["stages"].map(&stage))
    given["operations"].each do |operation, name, argument|
      pipeline = case operation
                 when "replace" then pipeline.replace(name, stage.call(argument))
                 when "without" then pipeline.without(name)
                 else pipeline.public_send(operation, name, *argument.map(&stage))
                 end
    end
    given["run"] ? pipeline.run([]) : pipeline.stages.map(&:name)
  end

  # A preservation case: the harness over the built-in's extraction and the extension's (`again` the second time).
  def preservation(given)
    runs = 0
    extend = lambda do
      runs += 1
      Projections::Json.plain(runs > 1 && given.key?("again") ? given["again"] : given["extended"])
    end
    {"added" => Projections::Testing.compose(-> { Projections::Json.plain(given["builtIn"]) }, extend).added}
  end

  # A well-formed case: the harness over one extraction, as the built-in's and the extension's alike.
  def well_formed(given)
    extraction = -> { Projections::Json.plain(given["extraction"]) }
    Projections::Testing.compose(extraction, extraction)
    {"wellFormed" => true}
  end

  # A result case, run as an extractor runs: its exit status and what it wrote to stdout. The runner reads its result.
  def result(given)
    environment = {CASE => Projections::Json.generate(given)}
    stdin = Projections::Json.generate(given["stdin"])
    stdout, _, status = Open3.capture3(environment, RbConfig.ruby, __FILE__, RESULT, stdin_data: stdin, binmode: true)
    {"exit" => status.exitstatus, "stdout" => stdout.force_encoding(Encoding::UTF_8).scrub}
  end

  # A result case's extractor: it reads the request, prints around publishing its extraction or failing, and runs its
  # child, whose stdout is the extractor's.
  def publishing(given)
    printed = given["print"] || {}
    Projections.run do
      if printed.key?("before")
        puts printed["before"]
        $stdout.flush
      end
      system(*given["child"]["command"], exception: true) if given.key?("child")
      Projections.fail(given["fail"]) if given.key?("fail")
      {entities: given["entities"] || []}
    end
    puts printed["after"] if printed.key?("after")
  end

  FAMILIES = {
    "protocol" => method(:protocol),
    "scope-globs" => method(:protocol),
    "round-trip" => method(:round_trip),
    "contract" => method(:contract),
    "failures" => method(:failures),
    "result" => method(:result),
    "tokens" => method(:tokens),
    "composition" => method(:composition),
    "preservation" => method(:preservation),
    "well-formed" => method(:well_formed)
  }.freeze

  # Answers the case on stdin.
  def answer
    given = Projections::Json.parse($stdin.binmode.read)
    family = FAMILIES[given["family"]]
    return {"error" => "this driver has no family #{given['family']}"} unless family

    {"value" => family.call(given["case"])}
  rescue StandardError => error
    {"error" => error.message}
  end
end

if ARGV.first == Conformance::RESULT
  Conformance.publishing(GitHubNext::Projections::Json.parse(ENV.fetch(Conformance::CASE)))
else
  $stdout.binmode.write(GitHubNext::Projections::Json.generate(Conformance.answer))
end
