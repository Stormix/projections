// The gates of the code ecosystems the repository builds beside npm and Cargo: Go, .NET, Java, Swift, Elixir, PHP, Ruby
// and Python's distributions, in the order `gates` runs them.
import {dotnetPackagesPlan, dotnetPlan} from './dotnet.ts'
import {elixirPlan} from './elixir.ts'
import type {Gate} from './gates.ts'
import {goPlan} from './go-modules.ts'
import {TOOLS} from './invocation.ts'
import {javaPlan} from './java.ts'
import {phpPlan} from './php.ts'
import {pythonDistsPlan} from './python-dists.ts'
import {rubyPlan} from './ruby.ts'
import {swiftGate} from './swift.ts'

/** The ecosystems' gates. */
export const ecosystemGates: Gate[] = [
  {
    name: 'go',
    fast: true,
    description: 'Go modules are formatted as gofmt formats them and pass go vet (npm run check:go)',
    plan: goPlan,
    fix: `${TOOLS} fix --only gofmt`,
  },
  {
    name: 'dotnet',
    fast: true,
    description:
      '.NET solutions build with warnings as errors and their lock files, and are formatted as dotnet format formats them (npm run check:dotnet)',
    plan: dotnetPlan,
    fix: `${TOOLS} fix --only dotnet-format`,
  },
  {
    name: 'dotnet-packages',
    description:
      "The .NET packages pack with the contents and metadata their solution's packages.json records, and install from a local folder source (npm run check:dotnet-packages)",
    after: ['dotnet'],
    plan: dotnetPackagesPlan,
  },
  {
    name: 'java',
    fast: true,
    description: 'Java projects compile for Java 17, every lint an error; the Maven repository packs and proves (npm run check:java)',
    plan: javaPlan,
  },
  swiftGate,
  {
    name: 'elixir',
    fast: true,
    description: 'Mix projects are formatted as mix format formats them and compile with every warning an error (npm run check:elixir)',
    plan: elixirPlan,
  },
  {
    name: 'php',
    fast: true,
    description: 'PHP projects parse, every file checked by php -l; the Composer archive packs and proves (npm run check:php)',
    plan: phpPlan,
  },
  {
    name: 'ruby',
    fast: true,
    description: 'Ruby projects parse, and their libraries load, without a warning; the gem builds and proves (npm run check:ruby)',
    plan: rubyPlan,
  },
  {
    name: 'python-dists',
    description:
      "The Python distributions build twice to the same bytes, hold their packages' files and the release's metadata, and run extractors installed from the wheels (npm run check:python-dists)",
    plan: pythonDistsPlan,
  },
]
