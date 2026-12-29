# frozen_string_literal: true

require_relative "test_helper"

class WrittenTest < Minitest::Test
  Projections = GitHubNext::Projections

  def test_the_signature_and_the_fragments_come_from_the_same_calls
    written = Projections::Written.new
                                  .push("def", kind: "keyword").push(" ").push("greet", kind: "name")
                                  .push("(", of: "/signatures/0/parameters").push("")
                                  .push("name", of: "/signatures/0/parameters/0", kind: "parameter")
                                  .push(")", of: "/signatures/0/parameters")

    assert_equal "def greet(name)", written.signature
    assert_equal({"text" => "def", "kind" => "keyword"}, written.fragments.first.to_h)
    assert_equal({"text" => " "}, written.fragments[1].to_h)
    assert_equal 6, written.fragments.size
    assert_equal "(name)", Projections::Written.text(written.fragments, of: "/signatures/0/parameters")
    assert_equal "name", Projections::Written.text(written.fragments.map(&:to_h), of: "/signatures/0/parameters/0")
    assert_equal "", Projections::Written.text([{text: "x", of: "/signatures/01"}], of: "/signatures/0")
  end

  def test_the_fragments_given_are_copies
    given = +"a"
    written = Projections::Written.new.push(given, of: "/type")
    written.fragments.first.text = "b"
    written.fragments.first.text.replace("c")
    written.fragments.first.of.replace("/x")
    given.replace("d")

    assert_equal "a", written.signature
    assert_equal "a", Projections::Written.text(written.fragments, of: "/type")
  end
end
