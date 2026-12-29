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

/// Stages run in order over one context. A stage's error is a ``StageError`` naming it, which a failure's summary
/// says.
public struct Pipeline<Context> {
    /// The stages, in the order they run.
    public let stages: [Stage<Context>]

    /// The pipeline of `stages`, in order.
    public init(_ stages: [Stage<Context>]) {
        self.stages = stages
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
}
