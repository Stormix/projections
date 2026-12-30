// Extractor for the "{{id}}" projection.
//
// Projections builds and runs this package with `swift run` and reads one
// extraction from it: the entities and relationships that matter in this
// codebase, as data. `projections help authoring` explains the whole loop.
//
// The starter describes each top-level directory and the kinds of file it
// holds (their extensions): facts about the directory itself, so adding a file
// of a kind it already holds leaves it unchanged. Replace it with the facts
// this projection is about.
//
// It is a pipeline of named stages over a context of its own: read finds the
// facts and draw turns them into entities. read is where your own code goes.
// It can be plain Swift, with nothing of the SDK in it: code that takes what it
// needs and returns what it found, which the stage stores in the context.
//
// Rules: read the examined revision only through the request
// (request.files(), request.readText(path), request.root), never the network
// or the clock, so the same revision always gives the same extraction. Give
// items IDs that stay stable when unrelated things change
// ("route:GET /orders", not a list position).
//
// request.root is this projection's project (the directory holding its
// definition) in the examined revision. The definition's paths and inputs are
// relative to it; so are evidence paths.
//
// The Swift extractor SDK (ProjectionsExtractor) comes with the Projections
// CLI, which gives this package its copy (Package.swift says how): nothing of
// it needs to be in this repository. Build with Swift 6.4 or newer.

import ProjectionsExtractor

/// What the stages share: the request, what read found, and the graph draw draws.
struct Context {
    let request: Request
    /// Each top-level directory, and the extensions of the files it holds.
    var directories: [String: Set<String>] = [:]
    var graph = Graph()
}

/// The repository's top-level directories (hidden ones aside), each with the extensions of the files below it.
func topLevelDirectories(_ files: [String]) -> [String: Set<String>] {
    var directories: [String: Set<String>] = [:]
    for file in files where !file.hasPrefix(".") {
        let parts = file.split(separator: "/", omittingEmptySubsequences: false)
        guard parts.count > 1, let name = parts.last else { continue }
        var extensions = directories[String(parts[0])] ?? []
        if let dot = name.lastIndex(of: "."), dot > name.startIndex {
            extensions.insert(String(name[dot...]))
        }
        directories[String(parts[0])] = extensions
    }
    return directories
}

@main
struct Extract {
    /// Finds the facts: the reader. Replace its body with a call to your own code, and store what it returns.
    static var read: Stage<Context> {
        Stage("{{id}}:read") { context in
            context.directories = topLevelDirectories(try context.request.files())
        }
    }

    /// Draws an entity for each fact read found.
    static var draw: Stage<Context> {
        Stage("{{id}}:draw") { context in
            for name in context.directories.keys.sorted() {
                let extensions = (context.directories[name] ?? []).sorted()
                try context.graph.add(
                    Entity(
                        id: "directory:\(name)",
                        kind: "directory",
                        label: name,
                        data: ["extensions": .array(extensions.map(JSONValue.string))],
                        evidence: [Evidence(kind: "file", source: name)]
                    ))
            }
        }
    }

    static func main() {
        Extractor.run { request in
            var context = Context(request: request)
            try Pipeline([read, draw]).run(&context)
            // In the general graph/v0 schema; a closer one fits better once you know what this projection shows.
            return context.graph.extraction(schema: "graph/v0")
        }
    }
}
