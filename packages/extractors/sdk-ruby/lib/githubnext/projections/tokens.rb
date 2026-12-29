# frozen_string_literal: true

module GitHubNext
  module Projections
    # An estimate of how many tokens a language model counts in a text: the `estimate`, the range a real count is
    # expected to fall in (`low` to `high`), and what made it (`estimator`, `family`).
    TokenEstimate = Data.define(:estimate, :low, :high, :estimator, :family) do
      # Its JSON, as the other SDKs write it.
      def as_json
        {"estimate" => estimate, "estimator" => estimator, "family" => family, "high" => high, "low" => low}
      end
    end

    # Token estimates: a port of the reference estimator (packages/tokens, Rust), which
    # packages/schemas/fixtures/token-estimates.json holds this port to. A version's weight table decides everything
    # an estimate depends on, and a version never changes, so an estimate pinned to one is the same in every release.
    module Tokens
      # Costs are thousandths of a token, and ranges per mille of the estimate.
      MILLI = 1000
      # The tables every version has, in order; each script's table follows them, in the order of `scripts`.
      FIXED_TABLES = %w[spaces newlines lower capitalized upper common prefix digits punct breaks cjk emoji].freeze
      TABLE = FIXED_TABLES.each_with_index.to_h.freeze
      # The classes a weight table names a range with, besides a script.
      NAMED_CLASSES = %w[digit blank newline punct cjk emoji].freeze
      # The table a run of a class other than a letter's costs by.
      RUN_TABLES = {"digit" => "digits", "cjk" => "cjk", "emoji" => "emoji"}.freeze

      module_function

      # A version's weight table, read the first time it is used. A character class is a fixed name, or the index of a
      # letter's script in the table's `scripts`.
      def estimator(version)
        @estimators ||= {}
        @estimators[version] ||= begin
          unless version.is_a?(String) && TokenWeights::TABLES.key?(version)
            raise ArgumentError, "unknown token estimator #{Messages.quoted(version)}; expected one of " \
                                 "#{TOKEN_ESTIMATORS.join(', ')}"
          end

          parsed(version, Json.parse(TokenWeights::TABLES.fetch(version)))
        end
      end

      def parsed(version, table)
        scripts = table["scripts"]
        names = FIXED_TABLES + scripts
        families = table["families"].to_h do |name, column|
          [name, {name:, range: column["range"], spans: column["spans"], costs: names.map { |each| column["tables"][each] }}]
        end
        {
          version:, scripts:, other: scripts.index("other"),
          ranges: table["classes"].map do |first, last, kind|
            [first.to_i(16), last.to_i(16), NAMED_CLASSES.include?(kind) ? kind : scripts.index(kind)]
          end,
          common: table["common"].split(" ").reject(&:empty?).to_h { |word| [word, true] },
          default: table["default"], families:
        }
      end

      def ascii_class(character)
        case character
        when "A".."Z" then "upper"
        when "a".."z" then "lower"
        when "0".."9" then "digit"
        when " " then "space"
        when "\n", "\r" then "newline"
        when "\t", "\v", "\f" then "blank"
        else "punct"
        end
      end

      # A character's class: ASCII by its rules, anything else by the range holding it, else the `other` script.
      def classify(character, table)
        code = character.ord
        return ascii_class(character) if code < 0x80

        ranges = table[:ranges]
        found = ranges.bsearch_index { |range| range[1] >= code }
        found && ranges[found][0] <= code ? ranges[found][2] : table[:other]
      end

      def letter?(kind)
        %w[upper lower].include?(kind) || kind.is_a?(Integer)
      end

      def whitespace?(kind)
        %w[space blank newline].include?(kind)
      end

      # Whether a blank joins the piece after it, as o200k's pattern joins it: a space joins a word, punctuation, CJK or
      # emoji (digits take none), and any other blank, such as a tab, joins a word as its prefix.
      def joins?(blank, following)
        return letter?(following) || %w[punct cjk emoji].include?(following) if blank == "space"

        blank == "blank" && letter?(following)
      end

      # A word's ASCII letters by its shape: lowercase, uppercase, capitalized, or an uppercase run before a capitalized
      # word (`HTTPServer` costs as `HTTP` and `Server`).
      def word_terms(uppers, lowers)
        if uppers.zero? then [[TABLE["lower"], lowers]]
        elsif lowers.zero? then [[TABLE["upper"], uppers]]
        elsif uppers == 1 then [[TABLE["capitalized"], 1 + lowers]]
        else [[TABLE["upper"], uppers - 1], [TABLE["capitalized"], 1 + lowers]]
        end
      end

      # The pieces the reference pre-tokenizer makes (packages/tokens/src/pieces.rs): `[[text, [[table, length], …]]]`.
      def split(text, table)
        Pieces.new(text.chars, table).split
      end

      def cost(costs, length)
        lengths = costs["lengths"]
        return 0 if length.zero?
        return lengths[length - 1] if length <= lengths.length

        lengths.last + (costs["beyond"] * (length - lengths.length))
      end

      def rounded(pieces, family, empty)
        milli = pieces.sum { |_, terms| terms.sum { |kind, length| cost(family[:costs][kind], length) } }
        empty ? 0 : [1, (milli + (MILLI / 2)) / MILLI].max
      end

      def scaled(estimate, bounds)
        low = [estimate * bounds["low"] / MILLI, [estimate, 1].min].max
        [low, -(-estimate * bounds["high"] / MILLI)]
      end

      # Estimates how many tokens a language model counts in `text`, with estimator version `estimator` (and `family`,
      # or the version's default). The version is never implicit, so an estimate is the same in every release;
      # `Request#estimate_tokens` takes it from the definition's `tokens`.
      def estimate(text, estimator:, family: nil)
        table = estimator(estimator)
        name = family.nil? ? table[:default] : family
        column = table[:families][name]
        unless column
          raise ArgumentError, "unknown token family #{Messages.quoted(name)} in estimator #{estimator}; expected one of " \
                               "#{table[:families].keys.sort.join(', ')}"
        end

        pieces = split(text, table)
        estimate = rounded(pieces, column, text.empty?)
        low, high = if column[:range]
                      scaled(estimate, column[:range])
                    else
                      ends = column[:spans].map do |each|
                        spanned = table[:families].fetch(each)
                        scaled(rounded(pieces, spanned, text.empty?), spanned[:range])
                      end
                      [ends.map(&:first).min, ends.map(&:last).max]
                    end
        TokenEstimate.new(estimate:, low:, high:, estimator:, family: name)
      end

      # The pieces a version's pre-tokenizer splits `text` into, each `[text, [[table, length], …]]`: the shared
      # cases'.
      def pieces(text, version)
        table = estimator(version)
        names = FIXED_TABLES + table[:scripts]
        split(text, table).map { |piece, terms| [piece, terms.map { |kind, length| [names[kind], length] }] }
      end

      # The reference pre-tokenizer over a text's characters.
      class Pieces
        def initialize(characters, table)
          @characters = characters
          @table = table
          @classes = characters.map { |character| Tokens.classify(character, table) }
          @pieces = []
        end

        def split
          index = 0
          while index < @classes.length
            kind = @classes[index]
            index = if Tokens.whitespace?(kind) then whitespace(index)
                    elsif Tokens.letter?(kind) then word(index, index, false)
                    elsif kind == "punct" && index + 1 < @classes.length && Tokens.letter?(@classes[index + 1])
                      word(index, index + 1, true)
                    else run_piece(index, index)
                    end
          end
          @pieces
        end

        private

        def run(start)
          finish = start
          finish += 1 while finish < @classes.length && yield(@classes[finish])
          finish
        end

        def emit(start, finish, terms)
          @pieces << [@characters[start...finish].join, terms.select { |_, length| length.positive? }]
        end

        def run_piece(origin, start)
          kind = @classes[start]
          finish = run(start) { |other| other == kind }
          breaks = kind == "punct" ? run(finish) { |other| other == "newline" } : finish
          emit(origin, breaks, [[TABLE.fetch(RUN_TABLES.fetch(kind, "punct")), finish - start], [TABLE["breaks"], breaks - finish]])
          breaks
        end

        def word(origin, start, prefixed)
          lower = ->(kind) { kind == "lower" || kind.is_a?(Integer) }
          uppers = run(start) { |kind| kind == "upper" }
          finish = uppers < @classes.length && lower.call(@classes[uppers]) ? run(uppers, &lower) : uppers
          terms = prefixed ? [[TABLE["prefix"], 1]] : []
          scripts = @classes[start...finish].grep(Integer)
          if @table[:common].key?(@characters[start...finish].join)
            terms << [TABLE["common"], 1]
          elsif !scripts.empty?
            terms << [FIXED_TABLES.length + scripts.max, finish - start]
          else
            terms.concat(Tokens.word_terms(uppers - start, finish - uppers))
          end
          emit(origin, finish, terms)
          finish
        end

        def whitespace(start)
          finish = run(start) { |kind| Tokens.whitespace?(kind) }
          last_break = (start...finish).reverse_each.find { |at| @classes[at] == "newline" }
          if last_break
            emit(start, last_break + 1, [[TABLE["newlines"], last_break + 1 - start]])
            return last_break + 1
          end
          last = finish - 1
          following = @classes[finish]
          if following.nil? || !Tokens.joins?(@classes[last], following)
            emit(start, finish, [[TABLE["spaces"], finish - start]])
            return finish
          end
          emit(start, last, [[TABLE["spaces"], last - start]]) if last > start
          Tokens.letter?(following) ? word(last, finish, @classes[last] == "blank") : run_piece(last, finish)
        end
      end
    end

    # The token estimator versions this SDK ships, oldest first.
    TOKEN_ESTIMATORS = TokenWeights::TABLES.keys.sort_by(&:to_i).freeze

    # Estimates how many tokens a language model counts in `text`, with the estimator version `estimator` (and `family`,
    # or the version's default): a `TokenEstimate`.
    def self.estimate_tokens(text, estimator:, family: nil)
      Tokens.estimate(text, estimator:, family:)
    end
  end
end
