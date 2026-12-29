# frozen_string_literal: true

require "digest"

module GitHubNext
  module Projections
    # Earlier generated values, by declared path and basis: the generation store's snapshot for this run
    # (docs/design/generated-values.md). `Generations.read` reads the one a request names; `generate` reuses a value it
    # holds for the same declared path and basis, so equal inputs give byte-identical text.
    class Generations
      # A basis part's name: a letter, then up to 63 letters, digits, `_` or `-`.
      PART_NAME = /\A[A-Za-z][A-Za-z0-9_-]{0,63}\z/

      # The generation store's snapshot the request names (`generations.file`, JSON Lines of `{path, basis, value}`),
      # or an empty one: the first run, `--regenerate`, or a runner that keeps no store. Never fails a run over the
      # store: an unreadable snapshot is empty, and a damaged line is skipped, its value generated again.
      def self.read(request)
        message = request.is_a?(Request) ? request.message.to_h : request
        settings = message["generations"] if message.is_a?(Hash)
        file = settings["file"] if settings.is_a?(Hash)
        return new unless file.is_a?(String) && !file.empty?

        text = begin
          File.read(file, encoding: Encoding::UTF_8)
        rescue SystemCallError, IOError, ArgumentError
          # ArgumentError: a path File can't name, one holding a NUL.
          ""
        end
        new(text.each_line.each_with_object({}) do |line, values|
          entry = begin
            Json.parse(line) if line.valid_encoding? && !line.strip.empty?
          rescue Json::ParseError
            nil
          end
          next unless entry.is_a?(Hash) && entry["path"].is_a?(String) && entry["basis"].is_a?(String) && entry.key?("value")

          values[[entry["path"], entry["basis"]]] = entry["value"]
        end)
      end

      def initialize(values = {})
        @values = values.dup
      end

      # How many values the snapshot holds.
      def size
        @values.size
      end

      # The stored value for a declaration's `path` (its pattern, `*` segments and all) and a basis, or nil.
      def [](path, basis)
        @values[[path, Projections.basis_digest(basis)]]
      end

      # The stored value for `path` and `basis` when there is one; otherwise the block's, generated now.
      def generate(path, basis)
        key = [path, Projections.basis_digest(basis)]
        @values.key?(key) ? @values[key] : yield
      end
    end

    # `sha256:` and the lowercase hex SHA-256 of `text`'s UTF-8 bytes; text that isn't valid UTF-8 is refused, as
    # canonical JSON refuses it.
    def self.sha256(text)
      utf8 = text.encode(Encoding::UTF_8)
      raise EncodingError, "Basis text is UTF-8, and #{text.inspect} isn't" unless utf8.valid_encoding?

      "sha256:#{Digest::SHA256.hexdigest(utf8)}"
    end

    # A basis from what a value was generated from, `parts` by name: each part hashed (a string as its UTF-8 bytes,
    # anything else as its canonical JSON), except the parts named in `verbatim` (`model` unless given), kept as
    # written so a change can say which model replaced which. Put in the source the model read, the prompt (with its
    # examples and parameters) and, when a model change should count, the pinned model ID; never seeds, timestamps or
    # credentials.
    def self.basis(parts, verbatim: ["model"])
      count = parts.is_a?(Hash) ? parts.size : 0
      unless count.positive? && count <= MAX_BASIS_PARTS
        raise ArgumentError, Messages.say(:basis_part_count, maxBasisParts: MAX_BASIS_PARTS, count:)
      end

      kept = verbatim.map(&:to_s)
      parts.each_with_object({}) do |(name, value), basis|
        name = name.to_s if name.is_a?(Symbol)
        raise ArgumentError, Messages.say(:basis_part_name, name: Messages.quoted(name)) unless name.is_a?(String) &&
                                                                                                 name.match?(Generations::PART_NAME)

        basis[name] = if kept.include?(name)
                        verbatim_part(name, value)
                      else
                        sha256(value.is_a?(String) ? value : canonical_json(value))
                      end
      end
    end

    # A part kept as written: a nonempty string of at most `MAX_BASIS_PART_BYTES` in UTF-8, as the Engine counts them.
    def self.verbatim_part(name, value)
      text = value.encode(Encoding::UTF_8) if value.is_a?(String)
      raise EncodingError, "Basis text is UTF-8, and #{value.inspect} isn't" if text && !text.valid_encoding?
      return text if text && !text.empty? && text.bytesize <= MAX_BASIS_PART_BYTES

      raise ArgumentError, Messages.say(:basis_verbatim_part, name:, maxBasisPartBytes: MAX_BASIS_PART_BYTES)
    end
    private_class_method :verbatim_part

    # A basis's digest: `sha256:` over its canonical JSON. With a declared path, the generation store's key.
    def self.basis_digest(basis)
      sha256(canonical_json(basis))
    end
  end
end
