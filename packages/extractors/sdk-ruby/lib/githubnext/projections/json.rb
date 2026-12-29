# frozen_string_literal: true

require "json"

module GitHubNext
  module Projections
    # JSON as the protocol reads and writes it, with Ruby's own `json`: a document whose object has one member twice is
    # refused, as the Engine refuses it, and a value is written only when JSON holds it (a finite number, a string, an
    # array or an object of them; a record as its JSON; a symbol as its name).
    module Json
      # A JSON document that isn't one the protocol reads.
      class ParseError < StandardError; end

      # An object as `json` before 2.13 builds it: one that refuses a member it already has, as `json` sets each member
      # with `[]=`. From 2.13 it refuses one itself (`allow_duplicate_key: false`).
      class Members < Hash
        def []=(key, value)
          raise ParseError, "duplicate key #{Json.generate(key)}" if key?(key)

          super
        end
      end
      private_constant :Members

      # How the parser refuses a member twice: with its own option where it has one, else by building `Members`.
      STRICT = if Gem::Version.new(::JSON::VERSION) >= Gem::Version.new("2.13")
                 {allow_duplicate_key: false}.freeze
               else
                 {object_class: Members}.freeze
               end
      private_constant :STRICT

      module_function

      # The value the JSON `text` holds, its objects as hashes with string keys; a `ParseError` says why it isn't one,
      # such as a number too large for a double, which JSON's numbers, finite, never are.
      def parse(text)
        # Ruby's parser keeps a string's bytes as they are, so JSON that isn't UTF-8 is refused before it reads it.
        raise ParseError, "JSON text must be UTF-8" unless text.is_a?(String) && text.dup.force_encoding(Encoding::UTF_8).valid_encoding?

        finite(plain(::JSON.parse(text, **STRICT, allow_nan: false, max_nesting: false)))
      rescue ::JSON::ParserError, EncodingError => error
        raise ParseError, error.message
      end

      # `value` as compact JSON, as the other SDKs write it.
      def generate(value)
        ::JSON.generate(jsonable(value), allow_nan: false, max_nesting: false)
      end

      # `value`, failing on a number that isn't finite in it, or a string or member name that isn't Unicode: an escaped
      # lone surrogate (`"\uDC00"`), which Ruby's parser decodes to bytes that aren't UTF-8.
      def finite(value)
        case value
        when Hash
          value.each do |key, item|
            unicode(key)
            finite(item)
          end
        when Array then value.each { |item| finite(item) }
        when String then unicode(value)
        when Float then raise ParseError, Messages.say(:number_not_finite, value: value.to_s) unless value.finite?
        end
        value
      end

      # Fails on `string` unless it is well formed UTF-8.
      def unicode(string)
        raise ParseError, "JSON text holds a string that isn't Unicode: an unpaired surrogate" unless string.valid_encoding?
      end

      # `value` with every object a plain `Hash`: what `parse` gives.
      def plain(value)
        case value
        when Hash then value.each_with_object({}) { |(key, item), copy| copy[key] = plain(item) }
        when Array then value.map { |item| plain(item) }
        else value
        end
      end

      # `value` as plain JSON values: hashes with string keys, arrays, strings, finite numbers, booleans and nil, a
      # record as its JSON and a symbol as its name. A value JSON can't hold raises a `TypeError`, a number it can't a
      # `RangeError`.
      def jsonable(value)
        case value
        when Hash then value.each_with_object({}) { |(key, item), copy| copy[member(key)] = jsonable(item) }
        when Array then value.map { |item| jsonable(item) }
        when Record then jsonable(value.to_h)
        when Symbol then value.name
        when Float
          raise RangeError, Messages.say(:number_not_finite, value: value.to_s) unless value.finite?

          value
        when String, Integer, true, false, nil then value
        else raise TypeError, "JSON can't hold #{Messages.described(value)}"
        end
      end

      # An object's member name: a string, or a symbol's name.
      def member(key)
        case key
        when String then key
        when Symbol then key.name
        else raise TypeError, "A JSON object's member names are strings, not #{Messages.described(key)}"
        end
      end
    end
  end
end
