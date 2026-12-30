import Testing

@testable import ProjectionsExtractor

@Suite(.watched) struct WrittenTests {
    private let parameters = "/signatures/0/parameters"

    @Test func aWrittenFormsSignatureIsItsFragmentsTextAndAStructuresTextIsItsFragments() {
        let first = parameters + "/0"
        let second = parameters + "/1"
        let written = Written()
            .pushing("void ", of: "/signatures/0/returns", kind: "type")
            .pushing("f", kind: "name")
            .pushing("(", of: parameters)
            .pushing("String", of: first + "/type", kind: "type")
            .pushing(" ", of: first)
            .pushing("a", of: first, kind: "parameter")
            .pushing(", ", of: parameters, kind: "separator")
            .pushing("", of: second)
            .pushing("int", of: second + "/type", kind: "type")
            .pushing(" ", of: second)
            .pushing("b", of: second, kind: "parameter")
            .pushing(")", of: parameters)
        #expect(written.signature == "void f(String a, int b)")
        #expect(written.fragments.count == 11)
        #expect(written.fragments[2] == API.WrittenFragment(text: "(", of: parameters))
        #expect(Written.text(written.fragments) == written.signature)
        #expect(Written.text(written.fragments, of: second) == "int b")
        #expect(Written.text(written.fragments, of: parameters) == "(String a, int b)")
        // A pointer belongs to a structure segment by segment, never by a prefix of a segment.
        #expect(Written.text(written.fragments, of: "/signatures/0/param") == "")
    }

    @Test func anEmptyWrittenFormHasNoFragments() {
        var written = Written()
        written.push("")
        #expect(written.fragments.isEmpty)
        #expect(written.signature == "")
    }
}
