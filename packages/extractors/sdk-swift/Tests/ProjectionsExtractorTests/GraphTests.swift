import Testing

@testable import ProjectionsExtractor
@testable import ProjectionsExtractorTesting

@Suite(.watched) struct GraphTests {
    @Test func keepsItemsOnceByIDInOrder() throws {
        var graph = Graph(reserved: ["table"])
        try graph.add(Entity(id: "table:b", kind: "table", label: "B"))
        try graph.add(Entity(id: "table:a", kind: "table", label: "A"))
        try graph.add(Entity(id: "table:a", kind: "table", label: "again"))
        #expect(throws: ProtocolError.self) { try graph.add(Entity(id: " ", kind: "table", label: "C")) }
        try graph.add(Entity(id: "table:blank", kind: "table", label: " "))
        try graph.draw(Entity(id: "acme:cache", kind: "cache", label: "Cache"))
        // A key that starts with a combining mark: the colon before it still separates the namespace.
        var marked = Graph()
        try marked.draw(Entity(id: try ExtensionNamespace("acme").id("\u{301}cache"), kind: "cache", label: "Cache"))
        #expect(throws: ProtocolError.self) { try graph.draw(Entity(id: "table:c", kind: "table", label: "C")) }
        #expect(throws: ProtocolError.self) { try graph.draw(Entity(id: "Acme:c", kind: "k", label: "C")) }
        let id = try graph.connect("uses", from: "acme:cache", to: "table:a")
        #expect(id == "uses:acme:cache->table:a")
        #expect(throws: ProtocolError.self) {
            try graph.connect(Relationship(id: id, kind: "uses", from: "x", to: "y"))
        }
        let extraction = graph.extraction()
        #expect(extraction.entities.map(\.id) == ["acme:cache", "table:a", "table:b", "table:blank"])
        #expect(extraction.entities[1].label == "A")
    }

    @Test func composesAPipelineByName() throws {
        let stage = { (name: String) in Stage<[String]>(name) { $0.append(name) } }
        let pipeline = try Pipeline([stage("read"), stage("draw")]).after("read", stage("mine"))
        #expect(pipeline.names == ["read", "mine", "draw"])
        #expect(throws: ProtocolError.self) { try pipeline.before("gone", stage("x")) }
        #expect(throws: ProtocolError.self) { try pipeline.replacing("draw", with: stage("read")) }
    }

    @Test func checksThatAnExtensionKeepsTheBuiltInsItems() throws {
        let builtIn = Extraction(entities: [Entity(id: "api", kind: "service", label: "API")])
        let extended = Extraction(
            entities: builtIn.entities + [Entity(id: "acme:cache", kind: "cache", label: "Cache")])
        #expect(try Preservation.compose(builtIn: { builtIn }, extend: { extended }).added == ["acme:cache"])
        let changed = Extraction(entities: [Entity(id: "api", kind: "service", label: "Changed")])
        #expect {
            try Preservation.compose(builtIn: { builtIn }, extend: { changed })
        } throws: { error in
            (error as? PreservationError)?.message == "The extension changed built-in item api"
        }
    }

    @Test func refusesAnExtensionWhoseItemsTheSchemaRulesOut() throws {
        let builtIn = Extraction(entities: [Entity(id: "api", kind: "service", label: "API")])
        var unknown = Entity(id: "acme:b", kind: "cache", label: "B")
        unknown.unknownFields["colour"] = "red"
        let added: [Entity] = [
            Entity(id: "acme:a", kind: "cache", label: "A", confidence: Confidence(rawValue: "typo")),
            Entity(
                id: "acme:a", kind: "cache", label: "A",
                evidence: [Evidence(kind: "file", source: "a.swift", location: Location(line: 0))]),
            unknown,
        ]
        for entity in added {
            #expect(throws: PreservationError.self, "\(entity)") {
                try Preservation.compose(
                    builtIn: { builtIn }, extend: { Extraction(entities: builtIn.entities + [entity]) })
            }
        }
        var present = builtIn
        present.presence = Presence(rawValue: "typo")
        var unsafe = builtIn
        unsafe.metadata = ["count": .number(JSONNumber(9_007_199_254_740_992))]
        var infinite = builtIn
        infinite.metadata = ["count": try JSONValue.parse("1e400")]
        var deep = builtIn
        deep.metadata = ["deep": (0..<60).reduce(JSONValue.null) { inner, _ in .array([inner]) }]
        let declared: [Extraction] = [present, unsafe, infinite, deep]
        for extraction in declared {
            #expect(throws: PreservationError.self, "\(extraction)") {
                try Preservation.compose(builtIn: { builtIn }, extend: { extraction })
            }
        }
    }
}
