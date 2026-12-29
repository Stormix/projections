# frozen_string_literal: true

require_relative "test_helper"

class GenerationsTest < Minitest::Test
  Projections = GitHubNext::Projections

  def basis
    Projections.basis({source: "class A {}", prompt: {text: "Summarize", n: 1.5}, model: "gpt-5"})
  end

  def test_a_basis_and_its_digest_are_every_sdks
    assert_equal(
      {"source" => "sha256:107310d1668e0941284e7595573d77788d10959a91d6eb1a53c03b4faba0bc97",
       "prompt" => "sha256:5a5f01feccd5d1301d9cf6e63e6f37a32774a3f0cd8be2e71a4048c1a95c5b03", "model" => "gpt-5"},
      basis
    )
    assert_equal "sha256:4d8ca0f8f17e34a7d502a8c84ae9e230ae58b32a1d5e1f67967155088c012c8c", Projections.basis_digest(basis)
  end

  def test_canonical_json_writes_as_javascript_writes
    assert_equal %({"z":[1e+21,0.1,0],"é":"\u2028\\n"}), Projections.canonical_json({"é" => "\u2028\n", z: [1e21, 0.1, -0.0]})
    assert_raises(RangeError) { Projections.canonical_json(Float::NAN) }
    assert_equal '{"a":2}', Projections.canonical_json({:a => 1, "a" => 2})
  end

  def test_names_one_text_in_utf8_are_one_member_whatever_their_encoding
    assert_equal '{"é":2}', Projections.canonical_json({"é" => 1, "é".encode(Encoding::ISO_8859_1) => 2})
  end

  def test_a_basis_part_kept_verbatim_is_a_short_string
    error = assert_raises(ArgumentError) { Projections.basis({model: ""}) }
    assert_equal "Basis part model is kept verbatim, so it must be a nonempty string of at most 256 bytes", error.message
    assert_raises(ArgumentError) { Projections.basis({}) }
    assert_raises(EncodingError) { Projections.basis({source: "caf\xC3"}) }
    latin1 = ("é" * 200).encode(Encoding::ISO_8859_1)
    assert_raises(ArgumentError) { Projections.basis({model: latin1}) }
    assert_equal({"model" => "é" * 100}, Projections.basis({model: ("é" * 100).encode(Encoding::ISO_8859_1)}))
  end

  def test_a_stored_value_is_reused_for_an_equal_basis_and_a_damaged_line_skipped
    Dir.mktmpdir do |directory|
      file = File.join(directory, "generations.jsonl")
      stored = {"path" => "/data/summary", "basis" => Projections.basis_digest(basis), "value" => "stored"}
      File.binwrite(file, "#{Projections::Json.generate(stored)}\n{not json\n\xFF damaged\n".b)
      generations = Projections::Generations.read(Fixtures.request(directory, generations: {"file" => file}))

      assert_equal 1, generations.size
      assert_equal("stored", generations.generate("/data/summary", basis) { flunk "generated again" })
      assert_equal("new", generations.generate("/data/other", basis) { "new" })
    end
  end

  def test_a_snapshot_path_file_cant_name_is_an_empty_store
    Dir.mktmpdir do |directory|
      generations = Projections::Generations.read(Fixtures.request(directory, generations: {"file" => "a\0b"}))

      assert_equal 0, generations.size
    end
  end
end
