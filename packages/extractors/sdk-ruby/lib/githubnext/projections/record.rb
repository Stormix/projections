# frozen_string_literal: true

module GitHubNext
  module Projections
    # A record of the protocol or a domain schema over the JSON object it reads and writes (schema.rb and domains/ are
    # generated from the schemas with `field`). Each field has a reader and a writer in Ruby's case
    # (`entity.previous_ids`, `entity.label = "A"`), so a request is read leniently and written back exactly: a member
    # this SDK doesn't know is kept, and `to_h` is the record's JSON. A reader answers nil for a member that is absent
    # or JSON's null, and a writer given nil removes it. A record a field holds is read as its record, and an array of
    # records is the record's own array, so `extraction.entities << entity` adds to the extraction.
    class Record
      # A field: its reader's name, its JSON member, its type (`:string`, `:boolean`, `:integer`, `:number`, `:json`,
      # `:object`, a record's name as a symbol, or one of those in brackets for an array of them), and whether the
      # schema requires it.
      Field = Data.define(:name, :member, :type, :required)

      class << self
        # The record's fields, by reader.
        def fields
          @fields ||= {}
        end

        # Declares a field: its reader and writer.
        def field(name, member, type, required: false)
          fields[name] = Field.new(name:, member:, type:, required:)
          define_method(name) { read_member(member, type) }
          define_method(:"#{name}=") { |value| write_member(member, value) }
        end

        # The record over `json`, a hash with string keys as `Json.parse` gives, which it reads and writes in place.
        def from_h(json)
          raise TypeError, "A #{record_name} is a JSON object, not #{Messages.described(json)}" unless json.is_a?(Hash)

          allocate.tap { |record| record.instance_variable_set(:@json, json) }
        end

        # The record class `name` names in this record's module, a schema's or a domain's.
        def resolve(name)
          namespace = self.name.rpartition("::").first
          Object.const_get("#{namespace}::#{name}")
        end

        # The record's name, as messages say it.
        def record_name
          name.rpartition("::").last
        end
      end

      # A new record with `values` for its fields, by reader (`Entity.new(id: "a", kind: "k", label: "A")`); the
      # arrays it requires start empty.
      def initialize(**values)
        @json = {}
        self.class.fields.each_value do |field|
          @json[field.member] = [] if field.required && field.type.is_a?(Array) && !values.key?(field.name)
        end
        values.each do |name, value|
          raise ArgumentError, "A #{self.class.record_name} has no field #{name}" unless self.class.fields.key?(name)

          public_send(:"#{name}=", value)
        end
      end

      # The member `member` as it is held: JSON, or a record a reader made of it.
      def [](member)
        @json[member]
      end

      # Sets the member `member` to `value`, JSON or a record; nil removes it.
      def []=(member, value)
        write_member(member, value)
      end

      # Whether it has the member `member`.
      def key?(member)
        @json.key?(member)
      end

      # The record's JSON: a new hash with string keys, every record in it as its own JSON.
      def to_h
        Json.plain(Json.jsonable(@json))
      end

      # The record's JSON, as `JSON.generate` writes it.
      def to_json(*arguments)
        to_h.to_json(*arguments)
      end

      # Whether `other` is a record of the same class with the same JSON.
      def ==(other)
        other.instance_of?(self.class) && other.to_h == to_h
      end
      alias eql? ==

      # A hash of its class and JSON, as `==` compares them.
      def hash
        [self.class, to_h].hash
      end

      # Its class and JSON, as a line of text.
      def inspect
        "#<#{self.class.name} #{Json.generate(to_h)}>"
      rescue StandardError
        "#<#{self.class.name}>"
      end
      alias to_s inspect

      private

      # The member `member` read as `type`: a record (in place, so writing it writes this one), an array of records
      # (the array itself, its objects made records), or the JSON as it is.
      def read_member(member, type)
        value = @json[member]
        return value if value.nil?

        if type.is_a?(Array)
          read_array(value, type.first)
        elsif record_type?(type) && value.is_a?(Hash)
          @json[member] = self.class.resolve(type).from_h(value)
        else
          value
        end
      end

      def read_array(value, item)
        return value unless value.is_a?(Array) && record_type?(item)

        record = self.class.resolve(item)
        value.map! { |each| each.is_a?(Hash) ? record.from_h(each) : each }
      end

      def record_type?(type)
        type.is_a?(Symbol) && type.match?(/\A[A-Z]/)
      end

      def write_member(member, value)
        if value.nil?
          @json.delete(member)
        else
          @json[member] = value
        end
      end
    end
  end
end
