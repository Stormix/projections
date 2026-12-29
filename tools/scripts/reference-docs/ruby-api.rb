# frozen_string_literal: true

# The Ruby extractor SDK's public API, for its reference page (ruby-sdk.mjs): every public constant of
# `GitHubNext::Projections` and `GitHubNext::Projections::Testing` (the generated `Schema` and `Domains` aside), each
# class's and module's public methods its own sources define, and a `Data`'s members, with the comments above each, as
# JSON on stdout: `{entities, relationships, docs}` in the shape the page reads. Run with the SDK's `lib` on the load
# path, from the repository's root.

require "json"
require "githubnext/projections"
require "githubnext/projections/testing"

ROOT = Dir.pwd
SOURCES = File.join(ROOT, "packages/extractors/sdk-ruby/lib")
GENERATED = %i[Schema Domains].freeze

@entities = []
@relationships = []
@docs = {}
@lines = Hash.new { |cache, file| cache[file] = File.readlines(file, chomp: true) }

# A source location, repository-relative, when it is one of the SDK's own files.
def located(location)
  file, line = location
  return nil unless file&.start_with?("#{SOURCES}/")

  [file.delete_prefix("#{ROOT}/"), line]
end

# The comment lines directly above `line` of `file`, their markers removed.
def comment(file, line)
  lines = @lines[File.join(ROOT, file)]
  above = []
  at = line - 2
  while at >= 0 && lines[at].match?(/\A\s*#/)
    above.unshift(lines[at].sub(/\A\s*# ?/, ""))
    at -= 1
  end
  above.reject { |text| text.match?(/\A(?:frozen_string_literal|rubocop)/) }.join("\n").strip
end

# A declaration's source from `line`, through as many lines as its parentheses span: a method's name and parameters, an
# attribute's reader, and anything else as written, without a block it opens.
def declaration(file, line, name = nil)
  lines = @lines[File.join(ROOT, file)]
  text = lines[line - 1].strip
  at = line
  text = "#{text} #{lines[(at += 1) - 1].strip}" while text.count("(") > text.count(")") && at < lines.length
  return "attr_reader :#{name}" if name && text.start_with?("attr_")
  return text.sub(/\s+(?:do|\{)(?:\s*\|[^|]*\|)?\z/, "") unless text.start_with?("def ")

  depth = 0
  text.each_char.with_index do |character, index|
    depth += 1 if character == "("
    depth -= 1 if character == ")"
    return text[0, index] if depth.zero? && index > 4 && character == " "
  end
  text
end

def add(id, label, kind, location, signature, parent = nil)
  file, line = location
  @entities << {id:, kind:, label:, data: {signature:}, evidence: [{kind: "file", source: file, location: {line:}}]}
  @relationships << {id: "contains:#{parent}->#{id}", kind: "contains", from: parent, to: id} if parent
  doc = comment(file, line)
  @docs["#{file}:#{line}"] = doc unless doc.empty?
end

# A class's constructor, `.new`, when its sources define `initialize`: Ruby makes `initialize` private and inherits
# `.new`, so neither is among its public methods, yet its parameters are what `.new` takes.
def constructor_of(owner, id, named)
  return unless owner.is_a?(Class) && owner.private_instance_methods(false).include?(:initialize)
  return if owner.singleton_methods(false).include?(:new)

  location = located(owner.instance_method(:initialize).source_location)
  return unless location

  signature = declaration(*location, :initialize).sub(/\Adef initialize\b/, "def self.new")
  add("#{id}.new", "#{named}.new", "method", location, signature, id)
end

# Each public method `owner` defines in the SDK's sources, `.name` for its own and `#name` for an instance's, after
# `named`, its constructor first.
def methods_of(owner, id, named = "")
  constructor_of(owner, id, named)
  singles = owner.singleton_methods(false).map { |name| [".", owner.method(name)] }
  instances = owner.is_a?(Class) ? owner.public_instance_methods(false).map { |name| ["#", owner.instance_method(name)] } : []
  (singles + instances).each do |mark, method|
    location = located(method.source_location)
    next unless location

    add("#{id}#{mark}#{method.name}", "#{named}#{mark}#{method.name}", "method", location, declaration(*location, method.name), id)
  end
end

def members_of(klass, id, location)
  return unless klass < Data

  klass.members.each do |member|
    add("#{id}##{member}", "##{member}", "member", location, member.to_s, id)
  end
end

def walk(namespace, prefix)
  namespace.constants(false).sort.each do |name|
    next if namespace == GitHubNext::Projections && GENERATED.include?(name)

    location = located(namespace.const_source_location(name))
    next unless location

    value = namespace.const_get(name, false)
    id = "#{prefix}::#{name}"
    if value.is_a?(Module) && value != GitHubNext::Projections::Testing
      add(id, name.to_s, value.is_a?(Class) ? "class" : "module", location, declaration(*location), prefix)
      methods_of(value, id)
      members_of(value, id, location)
    elsif !value.is_a?(Module)
      add(id, name.to_s, "constant", location, declaration(*location), prefix)
    end
  end
end

projections = GitHubNext::Projections
testing = projections::Testing
# The two namespaces, which the page shows as its sections.
[[projections, :run], [testing, :compose]].each do |namespace, method|
  add(namespace.name, namespace.name, "module", located(namespace.method(method).source_location), "module #{namespace.name}")
end
walk(projections, "GitHubNext::Projections")
methods_of(projections, "GitHubNext::Projections", "Projections")
add("GitHubNext::Projections::Testing", "GitHubNext::Projections::Testing", "module",
    located(projections.const_source_location(:Testing)), "module GitHubNext::Projections::Testing")
walk(testing, "GitHubNext::Projections::Testing")
methods_of(testing, "GitHubNext::Projections::Testing", "Testing")

$stdout.write(JSON.generate({entities: @entities, relationships: @relationships, docs: @docs}))
