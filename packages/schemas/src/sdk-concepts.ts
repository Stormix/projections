// The concept table of the extractor SDK contract (sdk.ts): each concept every SDK shares, and each SDK's names for
// it, which tools/sdkgen writes into docs/contracts/extractors.md and extractor-sdks.test.mjs checks the SDKs declare.
import type {SdkConcept} from './sdk.js'

const scriptEntry = {gap: 'a script reads `request` and calls `result()`'}
const scriptFail = {gap: '`fail()` writes it and exits'}

/** Each shared concept and each SDK's names for it. */
export const sdkConcepts: readonly SdkConcept[] = [
  {
    concept: 'Read the request',
    cells: {
      typescript: ['readRequest()', 'request'],
      python: ['read_request()', 'request'],
      rust: ['Context::read'],
      go: ['ReadRequest'],
      dotnet: ['Request.ReadStdin()', 'Request.Read()'],
      java: ['Request.readStdin()', 'Request.read()'],
    },
  },
  {
    concept: "The project's directory",
    cells: {
      typescript: ['Request.root'],
      python: ['Request.root'],
      rust: ['Context::root'],
      go: ['Request.Root'],
      dotnet: ['Request.Root'],
      java: ['Request.root()'],
    },
  },
  {
    concept: "The repository's root",
    cells: {
      typescript: ['Request.repositoryRoot'],
      python: ['Request.repository_root'],
      rust: ['Context::repository_root'],
      go: ['Request.RepositoryRoot'],
      dotnet: ['Request.RepositoryRoot'],
      java: ['Request.repositoryRoot()'],
    },
  },
  {
    concept: 'The project',
    cells: {
      typescript: ['Request.project'],
      python: ['Request.project'],
      rust: ['Context::project'],
      go: ['Request.Project'],
      dotnet: ['Request.Project'],
      java: ['Request.project()'],
    },
  },
  {
    concept: "The revision's files",
    cells: {
      typescript: ['Request.files()'],
      python: ['Request.files()'],
      rust: ['Context::files'],
      go: ['Request.Files'],
      dotnet: ['Request.Files()'],
      java: ['Request.files()'],
    },
  },
  {
    concept: 'The definition',
    cells: {
      typescript: ['Request.definition'],
      python: ['Request.definition'],
      rust: ['Context::definition'],
      go: ['Request.Definition'],
      dotnet: ['Request.Definition'],
      java: ['Request.definition()'],
    },
  },
  {
    concept: 'Its inputs',
    cells: {
      typescript: ['Request.inputs'],
      python: ['Request.inputs'],
      rust: ['input'],
      go: ['Request.Inputs', 'Request.DecodeInputs'],
      dotnet: ['Request.Inputs'],
      java: ['Request.inputs()'],
    },
  },
  {
    concept: 'Installed dependencies',
    cells: {
      typescript: ['Request.checkout'],
      python: ['Request.checkout'],
      rust: ['Context::checkout'],
      go: ['Request.Checkout'],
      dotnet: ['Request.Checkout'],
      java: ['Request.checkout()'],
    },
  },
  {
    concept: "The extractor's cache",
    cells: {
      typescript: ['Request.cacheDirectory'],
      python: ['Request.cache_directory'],
      rust: ['Context::cache_directory'],
      go: ['Request.CacheDirectory'],
      dotnet: ['Request.CacheDirectory'],
      java: ['Request.cacheDirectory()'],
    },
  },
  {
    concept: 'Trust',
    cells: {
      typescript: ['Request.trusted'],
      python: ['Request.trusted'],
      rust: ['Context::trusted'],
      go: ['Request.Trusted'],
      dotnet: ['Request.Trusted'],
      java: ['Request.trusted()'],
    },
  },
  {
    concept: 'Run a tool, with a purpose',
    cells: {
      typescript: ['Request.run()'],
      python: ['Request.run()'],
      rust: ['Context::tool', 'ToolCommand'],
      go: ['Request.Run'],
      dotnet: ['Request.Run()'],
      java: ['Request.run()', 'ToolCommand'],
    },
  },
  {
    concept: 'A subject anchor, a path',
    cells: {
      typescript: ['Request.subjectExists()'],
      python: ['Request.subject_exists()'],
      rust: ['Context::subject_exists'],
      go: ['Request.SubjectExists'],
      dotnet: ['Request.SubjectExists()'],
      java: ['Request.subjectExists()'],
    },
  },
  {
    concept: 'A subject anchor, a glob',
    cells: {
      typescript: ['Request.subjectMatches()'],
      python: ['Request.subject_matches()'],
      rust: ['Context::subject_matches'],
      go: ['Request.SubjectMatches'],
      dotnet: ['Request.SubjectMatches()'],
      java: ['Request.subjectMatches()'],
    },
  },
  {
    concept: "Report the subject's presence",
    cells: {
      typescript: ['extraction()'],
      python: ['extraction()'],
      rust: ['Context::finish'],
      go: ['Request.Finish'],
      dotnet: ['Request.Finish()'],
      java: ['Request.finish()'],
    },
  },
  {
    concept: 'The extraction, checked and sorted',
    cells: {
      typescript: ['extraction()'],
      python: ['extraction()'],
      rust: ['extraction', 'normalize_extraction'],
      go: ['Extraction', 'Normalize'],
      dotnet: ['Request.Finish()'],
      java: ['Request.finish()'],
    },
  },
  {
    concept: 'Write it, once',
    cells: {
      typescript: ['result()'],
      python: ['result()'],
      rust: ['run'],
      go: ['Result', 'Write'],
      dotnet: ['Request.Write()'],
      java: ['Request.write()'],
    },
  },
  {
    concept: 'Run the extractor process',
    cells: {
      typescript: scriptEntry,
      python: scriptEntry,
      rust: ['run', 'serve'],
      go: ['Run'],
      dotnet: ['Extractor.Run()', 'Extractor.RunAsync()'],
      java: ['Extractor.run()'],
    },
  },
  {concept: "The protocol's version", constants: ['protocolVersion']},
  {concept: 'The default schema', constants: ['defaultSchema']},
  {
    concept: 'A presentation declaration',
    cells: {
      typescript: ['Presentation'],
      python: ['Presentation'],
      rust: ['Presentation'],
      go: ['Presentation'],
      dotnet: ['Presentation'],
      java: ['Presentation'],
    },
  },
  {
    concept: "A generated value's basis",
    cells: {typescript: ['basis()'], python: ['basis()'], rust: ['Basis'], go: ['NewBasis'], dotnet: ['Basis.Of()'], java: ['Basis.of()']},
  },
  {
    concept: 'Its digest',
    cells: {
      typescript: ['basisDigest()'],
      python: ['basis_digest()'],
      rust: ['basis_digest'],
      go: ['BasisDigest'],
      dotnet: ['Basis.Digest()'],
      java: ['Basis.digest()'],
    },
  },
  {
    concept: 'The generation store',
    cells: {
      typescript: ['generations()'],
      python: ['generations()'],
      rust: ['Context::generations'],
      go: ['LoadGenerations'],
      dotnet: ['Generations.Read()'],
      java: ['Generations.read()'],
    },
  },
  {
    concept: 'Reuse or generate a value',
    cells: {
      typescript: ['Generations.generate'],
      python: ['Generations.generate'],
      rust: ['Generations::generate'],
      go: ['Generate'],
      dotnet: ['Generations.Generate()'],
      java: ['Generations.generate()'],
    },
  },
  {
    concept: 'Canonical JSON',
    cells: {
      typescript: ['canonicalJson()'],
      python: ['canonical_json()'],
      rust: ['canonical_json'],
      go: ['CanonicalJSON'],
      dotnet: ['CanonicalJson.Write()'],
      java: ['CanonicalJson.write()'],
    },
  },
  {concept: 'The basis limits', constants: ['maxBasisParts', 'maxBasisPartBytes']},
  {
    concept: "Write a declaration's written form",
    cells: {
      typescript: ['Written'],
      python: ['Written'],
      rust: ['Written'],
      go: ['Written'],
      dotnet: ['Written'],
      java: ['Written'],
    },
  },
  {
    concept: "A written form's text",
    cells: {
      typescript: ['writtenText()'],
      python: ['written_text()'],
      rust: ['written_text'],
      go: ['WrittenText'],
      dotnet: ['Written.Text()'],
      java: ['Written.text()'],
    },
  },
  {
    concept: 'Compose a pipeline of stages',
    cells: {
      typescript: ['Pipeline'],
      python: ['Pipeline'],
      rust: ['pipeline::Pipeline'],
      go: ['pipeline.Pipeline'],
      dotnet: ['Pipeline'],
      java: ['Pipeline'],
    },
  },
  {
    concept: "Check an extension preserves the built-in's items",
    cells: {
      typescript: ['compose()'],
      python: ['compose()'],
      rust: ['testing::compose'],
      go: ['pipeline.Preserve'],
      dotnet: ['Preservation.Compose()'],
      java: ['Preservation.compose()'],
    },
  },
  {
    concept: 'Report a warning',
    cells: {
      typescript: ['warn()'],
      python: ['warn()'],
      rust: ['Context::warn'],
      go: ['Request.Warn'],
      dotnet: ['Request.Warn()'],
      java: ['Request.warn()'],
    },
  },
  {
    concept: 'A located message',
    cells: {
      typescript: ['Diagnostic'],
      python: {gap: 'a dict with its fields, or a string for a message alone'},
      rust: ['Diagnostic'],
      go: ['Diagnostic'],
      dotnet: ['Diagnostic'],
      java: ['Diagnostic'],
    },
  },
  {concept: 'The most warnings kept', constants: ['maxWarnings']},
  {
    concept: "Write to the run's log",
    cells: {
      typescript: ['log()'],
      python: ['log()'],
      rust: {gap: "`eprintln!` writes to stderr, the run's log"},
      go: ['Log'],
      dotnet: ['Extractor.Log()'],
      java: ['Extractor.log()'],
    },
  },
  {
    concept: 'Report a failure',
    cells: {
      typescript: ['fail()'],
      python: ['fail()'],
      rust: ['fail'],
      go: ['Fail'],
      dotnet: ['Extractor.Fail()'],
      java: ['Extractor.fail()'],
    },
  },
  {
    concept: 'The failure, as an error',
    cells: {
      typescript: scriptFail,
      python: scriptFail,
      rust: ['Failed'],
      go: ['Failed'],
      dotnet: ['ExtractorFailedException'],
      java: ['ExtractorFailedException'],
    },
  },
  {
    concept: "Estimate tokens, with the definition's estimator",
    cells: {
      typescript: ['Request.estimateTokens()'],
      python: ['Request.estimate_tokens()'],
      rust: ['Context::estimate_tokens'],
      go: ['Request.EstimateTokens'],
      dotnet: ['Request.EstimateTokens()'],
      java: ['Request.estimateTokens()'],
    },
  },
  {
    concept: 'Estimate tokens, with a named estimator',
    cells: {
      typescript: ['estimateTokens()'],
      python: ['estimate_tokens()'],
      rust: ['estimate_tokens'],
      go: ['EstimateTokens'],
      dotnet: ['Tokens.Estimate()'],
      java: ['Tokens.estimate()'],
    },
  },
  {
    concept: 'The token estimator versions',
    cells: {
      typescript: ['TOKEN_ESTIMATORS'],
      python: ['TOKEN_ESTIMATORS'],
      rust: ['token_estimators'],
      go: ['TokenEstimators'],
      dotnet: ['Tokens.Estimators'],
      java: ['Tokens.ESTIMATORS'],
    },
  },
]
