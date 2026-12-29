# frozen_string_literal: true

require_relative "test_helper"

class JsonTest < Minitest::Test
  Json = GitHubNext::Projections::Json

  def test_an_object_with_a_member_twice_is_refused
    error = assert_raises(Json::ParseError) { Json.parse('{"a": {"b": 1, "b": 2}}') }
    assert_match(/\Aduplicate key "b"/, error.message)
  end

  def test_json_that_isnt_utf8_is_refused_even_inside_a_string
    assert_raises(Json::ParseError) { Json.parse("[\"\xFF\"]".b) }
    assert_raises(GitHubNext::Projections::RequestError) { GitHubNext::Projections::Request.parse("{\"protocolVersion\": 0, \"x\": \"\xFF\"}".b) }
  end

  def test_an_escaped_lone_surrogate_is_refused_in_a_string_or_a_member_name
    assert_raises(Json::ParseError) { Json.parse('["\\uDC00"]') }
    assert_raises(Json::ParseError) { Json.parse('{"\\uD800": 1}') }
    assert_raises(GitHubNext::Projections::RequestError) { GitHubNext::Projections::Request.parse('{"protocolVersion": 0, "x": "\\uDC00"}') }
    assert_equal ["\u{1F600}"], Json.parse('["\\uD83D\\uDE00"]')
  end

  def test_a_number_too_large_for_a_double_is_refused
    error = assert_raises(Json::ParseError) { Json.parse('{"value": [1e400]}') }
    assert_equal "JSON numbers are finite, not Infinity", error.message
  end

  def test_objects_are_plain_hashes
    parsed = Json.parse('{"a": [{"b": 1}]}')

    assert_instance_of Hash, parsed
    assert_instance_of Hash, parsed["a"].first
  end

  def test_a_number_json_cannot_hold_is_refused_in_the_shared_words
    error = assert_raises(RangeError) { Json.generate({"a" => Float::INFINITY}) }
    assert_equal "JSON numbers are finite, not Infinity", error.message
  end

  def test_symbols_are_written_by_their_names
    assert_equal '{"kind":"table","ids":["a"]}', Json.generate({kind: :table, ids: [:a]})
  end

  def test_a_value_json_cannot_hold_is_refused
    assert_raises(TypeError) { Json.generate({"at" => Object.new}) }
  end
end
