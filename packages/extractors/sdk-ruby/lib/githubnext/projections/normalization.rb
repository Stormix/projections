# frozen_string_literal: true

module GitHubNext
  module Projections
    # An extraction as the runner reads it: its items checked and in the Engine's order, and its fields
    # (docs/contracts/extractors.md). `Projections.normalize` does this, and `Request#finish` adds what the subject's
    # checks found.
    module Normalization
      # An extraction's optional fields, besides its entities and relationships.
      OPTIONAL = %w[metadata missingInputs presence presentation vocabularies volatile].freeze

      # The optional fields a Ruby hash may name in snake_case.
      SNAKE = {"missing_inputs" => "missingInputs"}.freeze

      # What each kind of item needs besides its ID, and what a message calls one.
      REQUIRED = {
        "entities" => [%w[kind label], "entity"],
        "relationships" => [%w[kind from to], "relationship"]
      }.freeze

      module_function

      # `extraction` (a `Schema::Extraction`, or a hash with string or symbol keys) as the runner reads it, a hash:
      # `protocolVersion` and its `schema` (`DEFAULT_SCHEMA` unless it names another) first, its entities and
      # relationships (each an array of hashes with an `id`, or a hash of them keyed by ID) checked and in order of ID,
      # then its optional fields, those that are nil left out.
      def document(extraction)
        given = given(extraction)
        schema = given.delete("schema")
        schema = DEFAULT_SCHEMA if schema.nil?
        unless schema.is_a?(String) && schema.include?("/")
          raise ArgumentError, Messages.say(:schema_not_domain, defaultSchema: Messages.quoted(DEFAULT_SCHEMA),
                                                                schema: Messages.quoted(schema))
        end

        document = {"protocolVersion" => PROTOCOL_VERSION, "schema" => schema}
        REQUIRED.each_key { |field| document[field] = items(given.key?(field) ? given.delete(field) : [], field) }
        unique(document)
        given.each do |name, value|
          unless OPTIONAL.include?(name)
            raise ArgumentError, Messages.say(:extraction_unknown_field, field: Messages.quoted(name),
                                                                         fields: OPTIONAL.join(", "))
          end

          document[name] = value unless value.nil?
        end
        document
      end

      # The extraction's members as plain JSON, by their JSON names, without its protocol version, which it writes.
      def given(extraction)
        unless extraction.is_a?(Hash) || extraction.is_a?(Schema::Extraction)
          raise TypeError, "An extraction is a Hash or a Schema::Extraction, not #{Messages.described(extraction)}"
        end

        plain = Json.jsonable(extraction)
        plain.delete("protocolVersion")
        plain.transform_keys { |key| SNAKE.fetch(key, key) }
      end

      # `items`, an extraction's `field`, checked and in the Engine's order.
      def items(items, field)
        required, singular = REQUIRED.fetch(field)
        listed = listed(items, field)
        listed.each do |item|
          id = item["id"]
          unless id.is_a?(String) && !id.empty?
            raise ArgumentError, Messages.say(:item_id_not_string, item: Messages.article(singular).capitalize,
                                                                   id: Messages.quoted(id))
          end

          required.each do |name|
            next if item[name].is_a?(String)

            raise ArgumentError, Messages.say(:item_needs_field, item: singular, id: Messages.quoted(id), field: name)
          end
        end
        listed.sort_by { |item| order(item["id"]) }
      end

      # `items` as a list of objects, each with its ID.
      def listed(items, field)
        case items
        when Hash
          items.map do |key, item|
            unless item.is_a?(Hash)
              raise TypeError, Messages.say(:item_not_object, field:, key: Messages.quoted(key),
                                                              kind: Messages.described(item))
            end
            if item.key?("id") && item["id"] != key
              raise ArgumentError, Messages.say(:item_key_mismatch, field:, key: Messages.quoted(key),
                                                                    id: Messages.quoted(item["id"]))
            end

            {"id" => key, **item}
          end
        when Array
          items.each_with_index.map do |item, index|
            unless item.is_a?(Hash)
              raise TypeError, Messages.say(:item_not_object, field:, key: index, kind: Messages.described(item))
            end
            raise ArgumentError, Messages.say(:item_no_id, field:, index:) unless item.key?("id")

            item
          end
        else
          raise TypeError, Messages.say(:items_not_collection, field:, kind: Messages.described(items))
        end
      end

      # The Engine's order of IDs: their UTF-16 code units, which big-endian UTF-16 bytes compare in.
      def order(id)
        id.encode(Encoding::UTF_16BE).b
      end

      # Fails when two items share an ID: entities and relationships share one set.
      def unique(document)
        seen = {}
        (document["entities"] + document["relationships"]).each do |item|
          first = seen[item["id"]]
          if first
            raise ArgumentError, Messages.say(:duplicate_id, id: Messages.quoted(item["id"]), first: named(first),
                                                             second: named(item))
          end

          seen[item["id"]] = item
        end
      end

      # An item as a duplicate ID's message names it, as the Engine does: its label (a relationship without one, its
      # endpoints), and where its first evidence is.
      def named(item)
        name = if item["label"].nil? && item.key?("from")
                 "#{Messages.quoted(item['from'])} \u2192 #{Messages.quoted(item['to'])}"
               else
                 Messages.quoted(item["label"])
               end
        # Evidence is the runner's to check: a malformed one names nothing, rather than failing here.
        evidence = item["evidence"]
        first = evidence.first if evidence.is_a?(Array)
        return name unless first.is_a?(Hash) && first["source"].is_a?(String)

        line = first["location"]["line"] if first["location"].is_a?(Hash)
        # A whole number written as `3.0` is line 3, as the Engine reads it.
        line = line.to_i if line.is_a?(Float) && line.finite? && line == line.to_i
        "#{name} (#{first['source']}#{":#{line}" if line.is_a?(Integer)})"
      end
    end

    # `extraction` (a `Schema::Extraction`, or a hash with string or symbol keys) as the runner reads it: its items
    # checked and in order of ID, `protocolVersion` and its `schema` filled in, and the optional fields that are nil
    # left out. Without a request's subject: `Request#finish` adds that.
    def self.normalize(extraction)
      Schema::Extraction.from_h(Normalization.document(extraction))
    end
  end
end
