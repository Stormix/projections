# frozen_string_literal: true

require_relative "test_helper"
require "githubnext/projections/testing"

class TestingTest < Minitest::Test
  Projections = GitHubNext::Projections
  Testing = Projections::Testing

  # A built-in's pipeline over a list of service names, and a team's stage that adds a cache in its own namespace.
  NAMES = Projections.stage_names("services", draw: "draw")

  def built_in
    Projections::Pipeline.new([Projections::Stage.new(NAMES.draw) do |context|
      context.analysis.each { |name| context.graph.entity({id: "service:#{name}", kind: "service", label: name}) }
    end])
  end

  def extraction(pipeline)
    pipeline.run(Projections::Context.new(%w[api db], reserved: ["service"])).extraction
  end

  def test_an_extension_that_keeps_the_built_ins_items_is_its_items_and_its_own
    cache = Projections::Stage.new("team/cache") { |context| context.graph.draw({id: "team:cache", kind: "cache", label: "cache"}) }
    composed = Testing.compose(-> { extraction(built_in) }, -> { extraction(built_in.after(NAMES.draw, cache)) })

    assert_equal ["team:cache"], composed.added
  end

  def test_an_extension_that_draws_in_a_reserved_namespace_or_drops_an_item_fails
    reserved = Projections::Stage.new("team/api") { |context| context.graph.draw({id: "service:x", kind: "s", label: "x"}) }
    error = assert_raises(Projections::StageFailedError) { extraction(built_in.after(NAMES.draw, reserved)) }
    assert_equal 'Namespace "service" is reserved by the built-in', error.cause.message
    dropped = Projections::Stage.new("team/drop") { |context| context.analysis.delete("db") }
    error = assert_raises(Testing::PreservationError) do
      Testing.compose(-> { extraction(built_in) }, -> { extraction(built_in.before(NAMES.draw, dropped)) })
    end
    assert_equal "The extension lost built-in item service:db", error.message
  end

  def test_a_graph_takes_the_domain_factories_items_and_keeps_their_label_formats
    graph = Projections::Graph.new(["db"])
    column = Projections::Domains::Database.column("team:users.id", "id", Projections::Domains::Database::ColumnData.new(type: "int"))
    column.label_format = Projections::Schema::LabelFormat::TEXT
    graph.draw(column)
    graph.entity({id: "team:users", kind: "table", label: "users"})
    graph.connect(Projections::Domains::Database.foreign_key("fk", "team:users.id", "team:users", Projections::Domains::Database::ForeignKeyData.new))

    assert_equal "text", graph.entities.find { |entity| entity["id"] == "team:users.id" }["labelFormat"]
    assert_equal ["fk"], graph.relationships.map { |relationship| relationship["id"] }
  end

  def test_a_relationship_id_given_as_anything_but_text_is_refused_not_derived
    graph = Projections::Graph.new
    edge = {kind: "calls", from: "a", to: "b"}

    assert_raises(TypeError) { graph.connect(edge.merge(id: false)) }
    assert_equal ["calls:a->b"], graph.connect(edge.merge(id: nil)).relationships.map { |relationship| relationship["id"] }
  end

  def test_an_extension_that_changes_a_shared_string_in_place_is_caught
    label = +"api"
    built_in = -> { {entities: [{id: "a", kind: "k", label:}]} }
    extend = lambda do
      label.replace("changed")
      {entities: [{id: "a", kind: "k", label:}]}
    end
    error = assert_raises(Testing::PreservationError) { Testing.compose(built_in, extend) }
    assert_equal "The extension changed built-in item a", error.message
  end

  def test_an_equivalence_block_changes_nothing_the_composition_holds
    built_in = -> { {entities: [{id: "a", kind: "k", label: "A"}]} }
    extend = -> { {entities: [{id: "a", kind: "k", label: "a"}, {id: "b", kind: "k", label: "B"}]} }
    composed = Testing.compose(built_in, extend) do |before, after|
      after["id"].replace("z")
      before["label"].casecmp?(after["label"])
    end

    assert_equal %w[a b], composed.extraction["entities"].map { |entity| entity["id"] }
  end

  def test_the_harness_reads_evidence_and_label_runs_as_the_engine_does
    with = lambda do |entity, relationship = nil|
      -> { {entities: [{id: "a", kind: "k", label: "A"}, entity], relationships: [relationship].compact} }
    end
    built_in = -> { {entities: [{id: "a", kind: "k", label: "A"}]} }
    whole = {id: "b", kind: "k", label: "B", evidence: [{kind: "source", source: "a.rb", location: {line: 1.0, column: 3.0}}]}
    assert_equal ["b"], Testing.compose(built_in, with.call(whole)).added

    null_location = {id: "b", kind: "k", label: "B", evidence: [{kind: "source", source: "a.rb", location: nil}]}
    assert_raises(Testing::PreservationError) { Testing.compose(built_in, with.call(null_location)) }
    unlabeled = {id: "r", kind: "uses", from: "a", to: "b", labelParts: [{text: "uses", format: "text"}]}
    error = assert_raises(Testing::PreservationError) do
      Testing.compose(built_in, with.call({id: "b", kind: "k", label: "B"}, unlabeled))
    end
    assert_includes error.message, "labelParts needs a label"
  end

  def test_a_golden_file_is_written_on_request_and_compared_otherwise
    Dir.mktmpdir do |directory|
      file = File.join(directory, "golden/extraction.json")
      assert_raises(Testing::PreservationError) { Testing.match_golden(file, {a: 1}) }
      ENV[Testing::UPDATE_GOLDEN] = "1"
      Testing.match_golden(file, {a: 1})
      ENV.delete(Testing::UPDATE_GOLDEN)
      Testing.match_golden(file, {"a" => 1})
      assert_equal "{\n  \"a\": 1\n}\n", File.read(file)
      assert_raises(Testing::PreservationError) { Testing.match_golden(file, {a: 2}) }
    end
  ensure
    ENV.delete(Testing::UPDATE_GOLDEN)
  end

  def test_a_fixture_request_lists_the_fixtures_files
    Dir.mktmpdir do |directory|
      File.binwrite(File.join(directory, "Gemfile"), "")
      request = Testing.fixture_request(directory, inputs: {app: "web"})

      assert_equal ["Gemfile"], request.files
      assert_equal({"app" => "web"}, request.inputs)
      refute request.trusted?
    end
  end
end
