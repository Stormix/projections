# frozen_string_literal: true

module GitHubNext
  module Projections
    # The shared protocol messages, and how the SDK names values in them, as the other SDKs do
    # (packages/schemas/fixtures/sdk/protocol.json): in JSON's terms.
    module Messages
      module_function

      # The shared message `name` (the contract's name for it, in snake_case), each of its `{placeholder}`s filled from
      # `values`.
      def say(name, **values)
        TEMPLATES.fetch(name).gsub(/\{([a-zA-Z]+)\}/) do
          placeholder = Regexp.last_match(1).to_sym
          values.key?(placeholder) ? values[placeholder].to_s : Regexp.last_match(0)
        end
      end

      # `value` as JSON writes it (`"a"`, `3`, `null`), or as Ruby inspects it when JSON can't.
      def quoted(value)
        Json.generate(value)
      rescue StandardError
        value.inspect
      end

      # What kind of JSON value `value` is, with its article (`a string`, `an object`, `null`).
      def described(value)
        case value
        when nil then "null"
        when true, false then "a boolean"
        when Numeric then "a number"
        when String, Symbol then "a string"
        when Array then "an array"
        when Hash, Record then "an object"
        else article(value.class.name || "object")
        end
      end

      # `noun` after its indefinite article.
      def article(noun)
        noun.match?(/\A[aeiou]/i) ? "an #{noun}" : "a #{noun}"
      end
    end
  end
end
