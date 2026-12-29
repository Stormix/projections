# frozen_string_literal: true

module GitHubNext
  module Projections
    # RFC 8785 canonical JSON, the bytes the Engine hashes, as the other SDKs write it: object keys in UTF-16 code-unit
    # order, numbers and strings as JavaScript's `JSON.stringify` writes them, no white space.
    module CanonicalJson
      # The longest run of digits JavaScript writes before switching to exponent notation, and the most leading zeros.
      PLAIN_DIGITS = 21
      LEADING_ZEROS = 6
      # How `JSON.stringify` escapes each control character it names.
      ESCAPES = {"\b" => "\\b", "\t" => "\\t", "\n" => "\\n", "\f" => "\\f", "\r" => "\\r", '"' => '\\"', "\\" => "\\\\"}.freeze

      module_function

      # `value` as canonical JSON: a hash (string or symbol keys), an array, a string, a finite number, true, false, nil,
      # or a record as its JSON. A number JSON can't hold (NaN, an infinity) is a `RangeError`.
      def write(value)
        case value
        when nil then "null"
        when true then "true"
        when false then "false"
        when Numeric then number(value)
        when String, Symbol then string(value.to_s)
        when Hash then object(value)
        when Array then "[#{value.map { |item| write(item) }.join(',')}]"
        when Record then write(value.to_h)
        else raise TypeError, "JSON can't hold #{Messages.described(value)}"
        end
      end

      def object(value)
        # A string key and a symbol of the same name are one member, the last given, as `Json.jsonable` makes them; so
        # are names in different encodings that are one text in UTF-8.
        members = value.to_h { |key, item| [utf8(Json.member(key)), item] }
        sorted = members.sort_by { |key, _| key.encode(Encoding::UTF_16BE).b }
        "{#{sorted.map { |key, item| "#{string(key)}:#{write(item)}" }.join(',')}}"
      end

      # A number as JavaScript's `Number.prototype.toString` writes it, which RFC 8785 adopts: an integer as the double
      # JavaScript reads it as.
      def number(value)
        float = value.to_f
        unless float.finite?
          named = if float.nan? then "NaN"
                  elsif float.positive? then "Infinity"
                  else "-Infinity"
                  end
          raise RangeError, Messages.say(:number_not_finite, value: named)
        end
        return "0" if float.zero?

        "#{'-' if float.negative?}#{magnitude(float.abs)}"
      end

      # A positive finite double as JavaScript writes it, from the shortest digits that read back as it, which Ruby's
      # `Float#to_s` finds too.
      def magnitude(float)
        mantissa, exponent = float.to_s.split("e")
        whole, fraction = mantissa.split(".")
        digits = "#{whole}#{fraction}".sub(/\A0+/, "")
        point = whole.sub(/\A0+/, "").length + exponent.to_i
        point -= fraction.to_s[/\A0*/].length if whole.match?(/\A0+\z/)
        digits = digits.sub(/0+\z/, "")
        count = digits.length
        if count <= point && point <= PLAIN_DIGITS
          digits + ("0" * (point - count))
        elsif point.positive? && point <= PLAIN_DIGITS
          "#{digits[0, point]}.#{digits[point..]}"
        elsif point > -LEADING_ZEROS && point <= 0
          "0.#{'0' * -point}#{digits}"
        else
          power = point - 1
          lead = count == 1 ? digits : "#{digits[0]}.#{digits[1..]}"
          "#{lead}e#{power.negative? ? '-' : '+'}#{power.abs}"
        end
      end

      # A string as `JSON.stringify` writes it: only quotes, backslashes and control characters escaped. A string that
      # isn't UTF-8 is an `EncodingError`.
      def string(value)
        escaped = utf8(value).gsub(/["\\\x00-\x1f]/) { |character| ESCAPES.fetch(character) { format("\\u%04x", character.ord) } }
        "\"#{escaped}\""
      end

      # `value` in UTF-8, or an `EncodingError` when it isn't text.
      def utf8(value)
        text = value.encode(Encoding::UTF_8)
        raise EncodingError, "JSON strings are UTF-8, and #{text.inspect} isn't" unless text.valid_encoding?

        text
      end
    end

    # `value` as RFC 8785 canonical JSON, the bytes the Engine hashes.
    def self.canonical_json(value)
      CanonicalJson.write(value)
    end
  end
end
