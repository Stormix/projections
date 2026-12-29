# frozen_string_literal: true

module GitHubNext
  module Projections
    # An extractor's prefix for the IDs it adds; built-ins reserve their own prefixes.
    class Namespace
      # A namespace or a stage's own name: lowercase words joined by hyphens, starting with a letter (`soft-delete`).
      NAME = /\A[a-z][a-z0-9]*(?:-[a-z0-9]+)*\z/

      # Its name.
      attr_reader :name

      # The namespace `name`; fails when it isn't lowercase words joined by hyphens, or is one of `reserved`.
      def initialize(name, reserved = [])
        raise ArgumentError, "Invalid namespace #{Messages.quoted(name)}" unless name.is_a?(String) && name.match?(NAME)
        raise ArgumentError, "Namespace #{Messages.quoted(name)} is reserved by the built-in" if reserved.include?(name)

        @name = name
      end

      # The ID `<namespace>:<key>`; fails on an empty key.
      def id(key)
        raise ArgumentError, "Namespace #{name} needs a nonempty key" unless key.is_a?(String) && !key.empty?

        "#{name}:#{key}"
      end
    end

    # How a graph checks and orders the items it keeps.
    module Items
      # The fields an item may have besides the ones its kind needs, as the extraction's schema names them.
      ENTITY_FIELDS = %w[id kind label labelFormat labelParts data evidence confidence previousIds].freeze
      RELATIONSHIP_FIELDS = %w[id kind from to label labelFormat labelParts data evidence confidence previousIds].freeze

      module_function

      # `items`, by ID, in ID order, copied.
      def ordered(items)
        items.values.sort_by { |item| Normalization.order(item["id"]) }.map { |item| Json.plain(item) }
      end

      # Whether `value` is a string with more than white space.
      def text?(value)
        value.is_a?(String) && !value.strip.empty?
      end

      # Fails unless `data` is a JSON object.
      def checked_data(data)
        raise TypeError, "Item data must be a JSON object" unless data.is_a?(Hash)

        CanonicalJson.write(data)
      end

      # `node` checked and copied, its fields by their JSON names.
      def checked_node(node)
        raise TypeError, "A node is a hash with an id, kind and label" unless node.is_a?(Hash) || node.is_a?(Schema::Entity)

        json = Json.jsonable(node)
        raise TypeError, "A node needs an id, kind and label" unless text?(json["id"]) && text?(json["kind"]) &&
                                                                     json["label"].is_a?(String)

        checked_data(json["data"]) unless json["data"].nil?
        ENTITY_FIELDS.to_h { |field| [field, json[field]] }.compact
      end
    end

    # An extraction's items, kept once by ID and answered in ID order. A node is a hash (string or symbol keys) with an
    # `id` (`<namespace>:<key>`, stable across revisions), `kind`, `label` and optionally `data` (a JSON object of facts
    # about the item itself), `evidence`, `confidence` and `previousIds`; an edge has a `kind`, `from`, `to` and
    # optionally an `id` (else `kind:from->to`) and the rest.
    class Graph
      # The namespaces only the extractor's own stages add items in: `draw` refuses them.
      attr_reader :reserved

      def initialize(reserved = [])
        @reserved = reserved.to_a.dup.freeze
        @nodes = {}
        @edges = {}
      end

      # Adds an entity in a namespace the extractor doesn't reserve, as a team's stage does; fails on a reserved one.
      def draw(node)
        id = Json.jsonable(node)["id"] if node.is_a?(Hash) || node.is_a?(Schema::Entity)
        raise ArgumentError, "Node #{Messages.quoted(id)} needs a namespace" unless id.is_a?(String) && id.include?(":")

        namespace, key = id.split(":", 2)
        Namespace.new(namespace, reserved).id(key)
        entity(node)
      end

      # Adds an entity in any namespace, reserved ones included: what the extractor's own stages use. An entity added
      # again keeps the first.
      def entity(node)
        checked = Items.checked_node(node)
        raise ArgumentError, "Entity and relationship share ID #{Messages.quoted(checked['id'])}" if @edges.key?(checked["id"])

        @nodes[checked["id"]] ||= checked
        self
      end

      # Adds a relationship; its ID is `kind:from->to` unless the edge gives one.
      def connect(edge)
        edge = edge.is_a?(Hash) || edge.is_a?(Schema::Relationship) ? Json.jsonable(edge) : nil
        unless edge && %w[kind from to].all? { |field| Items.text?(edge[field]) }
          raise TypeError, "An edge needs a kind and both endpoints"
        end

        # Only an absent ID is derived: a given one, `false` included, is checked as given.
        id = edge["id"].nil? ? Projections.relationship_id(edge["kind"], edge["from"], edge["to"]) : edge["id"]
        raise TypeError, "A relationship needs a nonempty ID" unless Items.text?(id)

        Items.checked_data(edge["data"]) unless edge["data"].nil?
        raise ArgumentError, "Entity and relationship share ID #{Messages.quoted(id)}" if @nodes.key?(id)

        existing = @edges[id]
        if existing
          return self if %w[kind from to].all? { |field| existing[field] == edge[field] }

          raise ArgumentError, "Relationship ID #{Messages.quoted(id)} identifies different endpoints or kinds"
        end
        @edges[id] = {"id" => id, **Items::RELATIONSHIP_FIELDS.drop(1).to_h { |field| [field, edge[field]] }.compact}
        self
      end

      # Its entities, in ID order.
      def entities
        Items.ordered(@nodes)
      end

      # Its relationships, in ID order.
      def relationships
        Items.ordered(@edges)
      end
    end

    # A starting point and the steps a reach stage follows from it: a node's fields, and its `steps`.
    class Entry
      # Its node: its ID, kind, label and data.
      attr_reader :node

      def initialize(node, sealed)
        @node = node
        @steps = []
        @sealed = sealed
      end

      # Its ID.
      def id
        node["id"]
      end

      # The steps it runs, in the order they were added.
      def steps
        @steps.dup
      end

      # Adds a step it runs; fails once the entries are sealed.
      def run(step)
        raise "Entry steps cannot be added after reach" if @sealed.call

        @steps << step unless @steps.include?(step)
        self
      end
    end

    # The state the stages of one run share: the library's analysis, the graph and the entries. It carries only the
    # data being processed, never settings: a stage's options are captured by the factory that makes it.
    class Context
      # The model the extractor read the revision into, which its stages read.
      attr_reader :analysis
      # The items the stages add: the extraction's entities and relationships.
      attr_reader :graph
      # The extraction's metadata, which stages may add to.
      attr_reader :metadata

      # A context for one run over `analysis`, with a graph whose `reserved` namespaces are the extractor's own.
      def initialize(analysis, reserved: [])
        @analysis = analysis
        @graph = Graph.new(reserved)
        @metadata = {}
        @entries = {}
        @sealed = false
      end

      # Adds an entry point `namespace:key` that runs `steps`, as a team's stage does, in a namespace the extractor
      # doesn't reserve. An entry added again keeps its first label and data and gains the new steps.
      def add_entry(namespace, key, label, data, steps = [])
        entry({"id" => Namespace.new(namespace, graph.reserved).id(key), "kind" => namespace, "label" => label,
               "data" => data}, steps)
      end

      # Adds an entry point in any namespace, reserved ones included: what the extractor's own stages use.
      def entry(node, steps = [])
        raise "Entries cannot be added after reach; put the stage before reach" if @sealed

        checked = Items.checked_node(node)
        entry = (@entries[checked["id"]] ||= Entry.new(checked, -> { @sealed }))
        steps.each { |step| entry.run(step) }
        entry
      end

      # The entries added so far.
      def entries
        @entries.values
      end

      # Called by a reach stage before it consumes the entries.
      def seal_entries
        @sealed = true
      end

      # Draws the entries, even when the pipeline has no reach stage; `Pipeline#run` calls it.
      def finish
        seal_entries
        @entries.each_value { |entry| graph.entity(entry.node) }
        self
      end

      # The extraction its graph and metadata make, as `Projections.run`'s block answers one.
      def extraction(schema: DEFAULT_SCHEMA)
        {"schema" => schema, "entities" => graph.entities, "relationships" => graph.relationships,
         "metadata" => (metadata.empty? ? nil : metadata)}
      end
    end

    # A relationship's ID unless it gives one: `kind:from->to`, as every SDK derives it.
    def self.relationship_id(kind, from, to)
      "#{kind}:#{from}->#{to}"
    end

    # An extractor's stage names, to export as constants: each of `keys` under `namespace`, so
    # `stage_names("rails", routes: "routes").routes` is `"rails/routes"`. A name is the extractor's namespace, a slash
    # and the stage's own name; names are public API, and the namespace keeps two extractors' stages apart when a
    # pipeline composes both. Fails on a namespace or key that isn't lowercase words joined by hyphens.
    def self.stage_names(namespace, **keys)
      raise ArgumentError, "Invalid stage namespace #{Messages.quoted(namespace)}" unless namespace.is_a?(String) &&
                                                                                          namespace.match?(Namespace::NAME)

      keys.each do |constant, key|
        next if key.is_a?(String) && key.match?(Namespace::NAME)

        raise ArgumentError, "Invalid stage name #{Messages.quoted(key)} for #{constant}"
      end
      Data.define(*keys.keys).new(**keys.transform_values { |key| "#{namespace}/#{key}" })
    end
  end
end
