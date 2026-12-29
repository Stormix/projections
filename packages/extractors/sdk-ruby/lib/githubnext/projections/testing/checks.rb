# frozen_string_literal: true

module GitHubNext
  module Projections
    module Testing
      # How `compose` reads an extraction: checked against the extraction schema's structure, as the other SDKs' harnesses
      # check it.
      module Checks
        # The deepest an extraction's JSON nests, counted from the document as depth zero, as the TypeScript harness
        # allows.
        MAX_EXTRACTION_DEPTH = 50
        # The largest number JSON may hold in an extraction: JavaScript's safe integers, as the schema bounds them.
        MAX_SAFE = (2**53) - 1
        # An item's fields, as the extraction schema closes them: those each kind of item needs, and the rest it may have.
        OPTIONAL_FIELDS = %w[label labelFormat labelParts data previousIds evidence confidence].freeze
        ITEM_FIELDS = {"entities" => [%w[id kind], OPTIONAL_FIELDS], "relationships" => [%w[id kind from to], OPTIONAL_FIELDS]}.freeze
        DOCUMENT_FIELDS = %w[protocolVersion schema vocabularies entities relationships volatile presentation missingInputs
                             presence metadata].freeze
        LABEL_FORMATS = %w[code text].freeze
        CONFIDENCE = %w[authoritative derived inferred].freeze

        module_function

        # What an extractor answered (a hash, its keys strings or symbols, or a `Schema::Extraction`) as the extraction
        # it writes: its items in order, `protocolVersion` and its `schema` filled in, as `Projections.normalize` makes it.
        def answered(extraction)
          Normalization.document(extraction)
        end

        def canonical(value)
          CanonicalJson.write(value)
        end

        # Fails unless `extended` keeps each of `before`'s items, unchanged, or as `equivalent` allows.
        def preserved(before, extended, equivalent)
          %w[entities relationships].each do |field|
            by_id = extended[field].to_h { |item| [item["id"], item] }
            before[field].each do |item|
              found = by_id[item["id"]]
              raise PreservationError, Messages.say(:extension_lost_item, id: item["id"]) unless found
              next if canonical(item) == canonical(found)
              next if equivalent && equivalent.call(copied(item), copied(found)) == true

              raise PreservationError, Messages.say(:extension_changed_item, id: item["id"])
            end
          end
        end

        # `value` copied, its strings too, so a block given it can change nothing the checks hold.
        def copied(value)
          Json.parse(Json.generate(value))
        end

        def malformed(where)
          PreservationError.new("Extraction is not well formed: #{where}")
        end

        # `document` checked as an extraction and copied, its items in ID order, so nothing the extractor holds is shared
        # with it.
        def normalized(document)
          document = Json.jsonable(document) if document.is_a?(Hash) || document.is_a?(Record)
          raise malformed("an extraction is an object") unless document.is_a?(Hash)

          canonical(document)
          depth(document, 0)
          check_extraction(document)
          # A copy of every value, strings included, so nothing the extractor holds and later changes is shared with it.
        copy = Json.parse(Json.generate(document))
          %w[entities relationships].each { |field| copy[field] = copy[field].sort_by { |item| Normalization.order(item["id"]) } }
          check_ids(copy)
          copy
        end

        def depth(value, level)
          raise malformed("JSON nesting exceeds #{MAX_EXTRACTION_DEPTH} levels") if level > MAX_EXTRACTION_DEPTH

          children = case value
                     when Hash then value.values
                     when Array then value
                     else []
                     end
          children.each { |child| depth(child, level + 1) }
        end

        # Fails on two items with one ID, a previous ID claimed ambiguously, or a relationship to an entity not drawn.
        def check_ids(document)
          items = document["entities"] + document["relationships"]
          ids = {}
          items.each do |item|
            raise malformed("two items have the id #{Messages.quoted(item['id'])}") if ids.key?(item["id"])

            ids[item["id"]] = true
          end
          claims = {}
          %w[entities relationships].each do |field|
            document[field].each do |item|
              (item["previousIds"] || []).each do |previous|
                if ids.key?(previous) || (claims.key?(previous) && claims[previous] != field)
                  raise PreservationError, Messages.say(:extension_ambiguous_previous_id, id: Messages.quoted(previous))
                end

                claims[previous] = field
              end
            end
          end
          drawn = document["entities"].to_h { |entity| [entity["id"], true] }
          document["relationships"].each do |edge|
            next if drawn.key?(edge["from"]) && drawn.key?(edge["to"])

            raise PreservationError, "Relationship #{edge['id']} has an endpoint not drawn by the extraction"
          end
        end

        def text?(value)
          value.is_a?(String) && !value.strip.empty?
        end

        def unique_texts?(value)
          value.is_a?(Array) && value.all? { |each| text?(each) } && value.uniq.length == value.length
        end

        # A line or column: a whole number from 1, written as an integer or, as the Engine also reads it, a float.
        def position?(value)
          [Integer, Float].include?(value.class) && value.finite? && value == value.floor && value.between?(1, MAX_SAFE)
        end

        # `document` checked against the extraction schema's structure: its fields, closed, and its items'. The names of
        # domain schemas and vocabularies, and their rules, are the Engine's to check.
        def check_extraction(document)
          unknown = (document.keys - DOCUMENT_FIELDS).min
          raise malformed("an extraction has no field #{unknown}") if unknown
          raise malformed("/protocolVersion must be #{PROTOCOL_VERSION}") unless document["protocolVersion"] == PROTOCOL_VERSION &&
                                                                                  document["protocolVersion"].is_a?(Integer)
          raise malformed("/schema must name a domain schema") unless document["schema"].is_a?(String) &&
                                                                      document["schema"].include?("/")

          %w[entities relationships].each do |field|
            raise malformed("/#{field} must be an array") unless document[field].is_a?(Array)

            document[field].each_with_index { |item, index| check_item(item, field, index) }
          end
          check_document_fields(document)
          check_numbers(document, "")
        end

        def check_document_fields(document)
          if document.key?("vocabularies") && !unique_texts?(document["vocabularies"])
            raise malformed("/vocabularies must be distinct vocabulary names")
          end
          %w[volatile presentation].each do |field|
            next if !document.key?(field) || (document[field].is_a?(Array) && document[field].all?(Hash))

            raise malformed("/#{field} must be an array of objects")
          end
          if document.key?("missingInputs") && !unique_texts?(document["missingInputs"])
            raise malformed("/missingInputs must be distinct nonblank paths")
          end
          raise malformed("/metadata must be an object") if document.key?("metadata") && !document["metadata"].is_a?(Hash)

          presence = document["presence"]
          raise malformed("/presence must be present or absent") if document.key?("presence") && !%w[present absent].include?(presence)
          return unless presence == "absent" &&
                        (!document["entities"].empty? || !document["relationships"].empty? || Array(document["missingInputs"]).empty?)

          raise malformed("an absent extraction has no items, and names what is missing in /missingInputs")
        end

        def check_numbers(value, at)
          raise malformed("#{at} is a number beyond ±#{MAX_SAFE}") if value.is_a?(Numeric) && value.abs > MAX_SAFE

          children = case value
                     when Hash then value.to_a
                     when Array then value.each_with_index.map { |child, index| [index, child] }
                     else []
                     end
          children.each { |key, child| check_numbers(child, "#{at}/#{key}") }
        end

        def check_item(item, field, index)
          at = "/#{field}/#{index}"
          needs, optional = ITEM_FIELDS.fetch(field)
          raise malformed("#{at} must be an object") unless item.is_a?(Hash)

          needs.each { |name| raise malformed("#{at}/#{name} must be a nonblank string") unless text?(item[name]) }
          unknown = (item.keys - needs - optional).min
          raise malformed("#{at} has no field #{unknown}") if unknown
          if (field == "entities" || item.key?("label")) && !item["label"].is_a?(String)
            raise malformed("#{at}/label must be a string")
          end

          check_label(item, at)
          raise malformed("#{at}/data must be an object") if item.key?("data") && !item["data"].is_a?(Hash)
          if item.key?("previousIds") && !unique_texts?(item["previousIds"])
            raise malformed("#{at}/previousIds must be distinct nonblank strings")
          end

          check_evidence(item["evidence"], "#{at}/evidence") if item.key?("evidence")
          return if !item.key?("confidence") || CONFIDENCE.include?(item["confidence"])

          raise malformed("#{at}/confidence must be one of #{CONFIDENCE.join(', ')}")
        end

        def check_label(item, at)
          if item.key?("labelFormat") && !LABEL_FORMATS.include?(item["labelFormat"])
            raise malformed("#{at}/labelFormat must be code or text")
          end
          return unless item.key?("labelParts")
          raise malformed("#{at}/labelParts needs a label beside it") unless item["label"].is_a?(String)

          parts = item["labelParts"]
          runs = parts.is_a?(Array) && !parts.empty? && parts.all? do |part|
            part.is_a?(Hash) && part.keys.sort == %w[format text] && part["text"].is_a?(String) && !part["text"].empty? &&
              LABEL_FORMATS.include?(part["format"])
          end
          raise malformed("#{at}/labelParts must be runs of text, each with its format") unless runs
        end

        def check_evidence(evidence, at)
          raise malformed("#{at} must be an array") unless evidence.is_a?(Array)

          evidence.each_with_index do |each, index|
            where = "#{at}/#{index}"
            unless each.is_a?(Hash) && (each.keys - %w[kind source location]).empty? && text?(each["kind"]) &&
                   text?(each["source"])
              raise malformed("#{where} must be an object with a kind and a source, and nothing else but a location")
            end

            next unless each.key?("location")

            location = each["location"]
            next if location.is_a?(Hash) && (location.keys - %w[line column]).empty? && position?(location["line"]) &&
                    (!location.key?("column") || position?(location["column"]))

            raise malformed("#{where}/location must be an object with a line, and a column, from 1")
          end
        end
      end
    end
  end
end
