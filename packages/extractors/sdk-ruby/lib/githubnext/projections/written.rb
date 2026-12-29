# frozen_string_literal: true

module GitHubNext
  module Projections
    # A declaration's written form (`api/v0`'s `data.written`, docs/design/signature-pieces.md), built a fragment at a
    # time, so `signature` and `fragments` come from the same calls and always agree: its text as its language writes
    # it, as ordered fragments that join to exactly `data.signature`.
    class Written
      def initialize
        @fragments = []
      end

      # Appends `text`, belonging to the `contract` structure `of` (a JSON Pointer) and of kind `kind` (such as
      # `"keyword"`, `"name"` or `"type"`); answers the written form, to push the next fragment. Empty text appends
      # nothing.
      def push(text, of: nil, kind: nil)
        raise TypeError, "A written fragment's text is a string" unless text.is_a?(String)

        @fragments << Domains::Api::WrittenFragment.new(text: text.dup, of: of&.dup, kind: kind&.dup) unless text.empty?
        self
      end

      # The declaration's text: the fragments' texts joined, `data.signature`.
      def signature
        Written.text(@fragments)
      end

      # The fragments so far, in order, as new `Domains::Api::WrittenFragment`s (copies, strings and all): `data.written`.
      def fragments
        @fragments.map { |fragment| Domains::Api::WrittenFragment.from_h(fragment.to_h.transform_values(&:dup)) }
      end

      # A written form's text: every fragment's joined, or, given a structure's JSON Pointer `of`, only the fragments
      # that belong to it (whose `of` is that pointer or one inside it). `fragments` are `WrittenFragment`s or their
      # JSON.
      def self.text(fragments, of: nil)
        fragments.filter_map do |fragment|
          fragment = Domains::Api::WrittenFragment.from_h(fragment.transform_keys(&:to_s)) if fragment.is_a?(Hash)
          fragment.text if of.nil? || belongs_to?(fragment.of, of)
        end.join
      end

      # Whether a fragment belonging to `of` belongs to `structure`: that pointer, or one inside it.
      def self.belongs_to?(of, structure)
        !of.nil? && (of == structure || of.start_with?("#{structure}/"))
      end
      private_class_method :belongs_to?
    end
  end
end
