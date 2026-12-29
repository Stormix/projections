# frozen_string_literal: true

module GitHubNext
  module Projections
    # A located message: a warning (`Request#warn`) or the first error of a failure (`Projections.fail`), with where it
    # is in the revision when known: its `path` (relative to the project), `line` and `column` (from 1), and a `code`.
    class Diagnostic < Data.define(:message, :path, :line, :column, :code)
      # The members a diagnostic's JSON has, in the order it writes them.
      MEMBERS = %w[message path line column code].freeze

      def initialize(message:, path: nil, line: nil, column: nil, code: nil)
        super
      end

      # `given` as a diagnostic, checked: a message (a string is one), a hash with a `message` and, where known, its
      # `path`, `line`, `column` and `code` (string or symbol keys), or a diagnostic. `label` names it in what a value
      # that isn't one raises (`A warning`, `The first error`).
      def self.from(given, label = "A diagnostic")
        value = given_members(given, label)
        message = value["message"]
        unless message.is_a?(String) && !message.strip.empty?
          raise TypeError, Messages.say(:diagnostic_needs_message, label:, message: Messages.quoted(message))
        end

        %w[path code].each do |field|
          next if value[field].nil? || value[field].is_a?(String)

          raise TypeError, Messages.say(:diagnostic_field_not_string, label:, field:, value: Messages.quoted(value[field]))
        end
        %w[line column].each do |field|
          next if value[field].nil? || (value[field].is_a?(Integer) && value[field] >= 1)

          raise TypeError,
                Messages.say(:diagnostic_field_not_positive, label:, field:, value: Messages.quoted(value[field]))
        end
        new(**MEMBERS.to_h { |field| [field.to_sym, value[field]] })
      end

      # `given`'s members by their JSON names.
      def self.given_members(given, label)
        case given
        when String then {"message" => given}
        when Diagnostic then given.as_json
        when Hash then given.transform_keys { |key| key.is_a?(Symbol) ? key.name : key }
        else raise TypeError, Messages.say(:diagnostic_not_object, label:, kind: Messages.described(given))
        end
      end
      private_class_method :given_members

      # Its JSON: its message, and its location and code where it has them.
      def as_json
        MEMBERS.each_with_object({}) do |field, json|
          value = public_send(field)
          json[field] = value unless value.nil?
        end
      end

      # `src/app.rb:12:5 E1: message`: its location, its code and its message, as much of them as it has.
      def to_s
        location = ([path, line, line && column].compact.join(":") if path)
        prefix = [location, code].compact.join(" ")
        prefix.empty? ? message : "#{prefix}: #{message}"
      end
    end
  end
end
