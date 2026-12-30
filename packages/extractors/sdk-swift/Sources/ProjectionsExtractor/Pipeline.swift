/// A named step of an extractor, over a context of the extractor's own type: a built-in's default pipeline is its
/// stages, which a team's extractor can add to, replace or remove by name.
public struct Stage<Context> {
    /// The stage's name, unique in its pipeline.
    public let name: String
    private let body: (inout Context) throws -> Void

    /// The stage `name`, which runs `body` on the context.
    public init(_ name: String, _ body: @escaping (inout Context) throws -> Void) {
        self.name = name
        self.body = body
    }

    /// Runs the stage on `context`.
    public func run(_ context: inout Context) throws {
        try body(&context)
    }
}

/// Stages run in order over one context, each named once. Composing one (``before(_:_:)``, ``after(_:_:)``,
/// ``replacing(_:with:)``, ``without(_:)``) returns a new pipeline, and one that names a stage it doesn't have, or
/// would have two stages with one name, fails before any stage runs. A stage's error is a ``StageError`` naming it,
/// which a failure's summary says.
public struct Pipeline<Context> {
    /// The stages, in the order they run.
    public let stages: [Stage<Context>]

    /// The pipeline of `stages`, in order.
    ///
    /// - Throws: ``ProtocolError`` when two stages have one name.
    public init(_ stages: [Stage<Context>]) throws {
        var seen = Set<ExactString>()
        for stage in stages where !seen.insert(ExactString(stage.name)).inserted {
            throw ProtocolError(
                Words.say(
                    Messages.stageDuplicate,
                    ["name": stage.name, "stages": stages.map(\.name).joined(separator: ", ")]
                )
            )
        }
        self.stages = stages
    }

    /// The stages' names, in order.
    public var names: [String] {
        stages.map(\.name)
    }

    /// This pipeline with `added` before the stage `name`.
    ///
    /// - Throws: ``ProtocolError`` when it has no stage `name`, or a stage added has a name it has.
    public func before(_ name: String, _ added: Stage<Context>...) throws -> Pipeline {
        try before(name, added)
    }

    /// This pipeline with `added` before the stage `name`.
    ///
    /// - Throws: ``ProtocolError`` when it has no stage `name`, or a stage added has a name it has.
    public func before(_ name: String, _ added: [Stage<Context>]) throws -> Pipeline {
        var composed = stages
        composed.insert(contentsOf: added, at: try index(of: name, "before"))
        return try Pipeline(composed)
    }

    /// This pipeline with `added` after the stage `name`.
    ///
    /// - Throws: ``ProtocolError`` when it has no stage `name`, or a stage added has a name it has.
    public func after(_ name: String, _ added: Stage<Context>...) throws -> Pipeline {
        try after(name, added)
    }

    /// This pipeline with `added` after the stage `name`.
    ///
    /// - Throws: ``ProtocolError`` when it has no stage `name`, or a stage added has a name it has.
    public func after(_ name: String, _ added: [Stage<Context>]) throws -> Pipeline {
        var composed = stages
        composed.insert(contentsOf: added, at: try index(of: name, "after") + 1)
        return try Pipeline(composed)
    }

    /// This pipeline with `stage` in place of the stage `name`.
    ///
    /// - Throws: ``ProtocolError`` when it has no stage `name`, or `stage` has the name of another it has.
    public func replacing(_ name: String, with stage: Stage<Context>) throws -> Pipeline {
        var composed = stages
        composed[try index(of: name, "in place of")] = stage
        return try Pipeline(composed)
    }

    /// This pipeline without the stage `name`.
    ///
    /// - Throws: ``ProtocolError`` when it has no stage `name`.
    public func without(_ name: String) throws -> Pipeline {
        var composed = stages
        composed.remove(at: try index(of: name, "without"))
        return try Pipeline(composed)
    }

    /// Runs each stage on `context`, in order.
    ///
    /// - Throws: ``StageError`` naming the stage that failed, wrapping its error.
    public func run(_ context: inout Context) throws {
        for stage in stages {
            do {
                try stage.run(&context)
            } catch {
                throw StageError(stage: stage.name, error: error)
            }
        }
    }

    private func index(of name: String, _ place: String) throws -> Int {
        guard let at = stages.firstIndex(where: { $0.name.isExactly(name) }) else {
            throw ProtocolError(
                Words.say(
                    Messages.stageMissing,
                    ["place": place, "name": name, "stages": names.joined(separator: ", ")]
                )
            )
        }
        return at
    }
}
