import Foundation
import Testing

@testable import ProjectionsExtractor

@Suite(.watched) struct GenerationsTests {
    @Test func hashesWithSHA256() {
        #expect(SHA256.hex("".utf8) == "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855")
        #expect(SHA256.hex("abc".utf8) == "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
        #expect(
            SHA256.hex(String(repeating: "a", count: 1_000).utf8)
                == "41edece42d63e8d9bf515a9ba6932e1c20cbc9f5a5d134645adb5db1b9737ea3")
    }

    @Test func writesCanonicalJSONAsTheOtherSDKsDo() throws {
        let value = try JSONValue.parse(
            #"{"b":[1,2.5,1e21,null,true,1e-7,100.0],"a":"x\n","é":0.1,"😀":1,"｡":2}"#)
        #expect(try value.canonicalJSON == #"{"a":"x\n","b":[1,2.5,1e+21,null,true,1e-7,100],"é":0.1,"😀":1,"｡":2}"#)
    }

    @Test func digestsABasisAsTheOtherSDKsDo() throws {
        // The Python SDK's basis() and basis_digest() of the same parts.
        let parts = try JSONValue.parse(
            #"{"model":"gpt-x","text":"héllo 😀","n":{"b":[1,2.5,1e21,null,true],"a":"x","é":0.1}}"#)
        let basis = try Basis(json: parts.objectValue ?? [:])
        #expect(basis.json["model"] == "gpt-x")
        #expect(basis.json["text"] == "sha256:a53c56966616f0ec3ed9db7ea07a6034430149528bbaba8966c284f9373669c2")
        #expect(basis.json["n"] == "sha256:4e1cb19fa45790d283ce79a3af04ba20764d6300e15f84acea35c6a140ce979e")
        #expect(basis.digest == "sha256:db7e9fb4536ea8e2c8f54b3bfd77b8471fe9195a2f227299729c0f60b4a80252")
    }

    @Test func refusesABasisOutsideItsLimits() {
        #expect(throws: ProtocolError.self) { try Basis([:]) }
        #expect(throws: ProtocolError.self) { try Basis(["1st": "x"]) }
        #expect(throws: ProtocolError.self) { try Basis(["model": ""]) }
        #expect(throws: ProtocolError.self) { try Basis(["model": String(repeating: "m", count: 257)]) }
        // RFC 8785 can't write a number no finite double holds, which a basis would otherwise hash as null.
        #expect(throws: ProtocolError.self) { try Basis(json: ["n": try JSONValue.parse("1e400")]) }
    }

    @Test func reusesAStoredValueForAnEqualBasis() throws {
        let basis = try Basis(["model": "m", "text": "t"])
        let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString).path
        defer { try? FileManager.default.removeItem(atPath: file) }
        let entry: JSONValue = ["path": "/entities/a/data/summary", "basis": .string(basis.digest), "value": "stored"]
        let other: JSONValue = ["path": "/entities/c/data/summary", "basis": .string(basis.digest), "value": "kept"]
        // Windows line ends, as a store checked out with autocrlf has them.
        try Data(("\u{FEFF}" + entry.json + "\r\nnot json\r\n" + other.json + "\r\n").utf8).write(
            to: URL(fileURLWithPath: file))
        let store = Generations.read(file: file)
        #expect(store.count == 2)
        #expect(store.generate(path: "/entities/a/data/summary", basis: basis) { "new" } == "stored")
        #expect(store.generate(path: "/entities/b/data/summary", basis: basis) { "new" } == "new")
        // A damaged byte inside a stored string isn't read as a replacement character: the store is read as empty.
        var damaged = Data(entry.json.utf8)
        damaged[damaged.range(of: Data("stored".utf8))!.lowerBound] = 0xFF
        try damaged.write(to: URL(fileURLWithPath: file))
        #expect(Generations.read(file: file).count == 0)
    }

    @Test func estimatesTokensWithTheDefinitionsEstimator() throws {
        let request = try Request(
            data: ProjectionsExtractorTests.request(definition: ["id": "t", "tokens": ["estimator": "1"]]))
        #expect(try request.estimateTokens("").estimate == 0)
        #expect(try request.estimateTokens("hello world").family == "typical")
        let none = try Request(data: ProjectionsExtractorTests.request())
        #expect(throws: ProtocolError.self) { try none.estimateTokens("x") }
    }
}
