// The stages that read the revision: its TypeScript files, what each declares, its controllers and modules, and the
// paths built from static values; and the one that draws the entities.
import {entities} from './build.ts'
import {MAX_SOURCE_BYTES} from './constants.ts'
import {Nest, readController} from './controllers.ts'
import {failing} from './failure.ts'
import {inherit} from './inheritance.ts'
import {modules} from './modules.ts'
import type {Routing} from './routing.ts'
import {nothingScanned, scan} from './scan.ts'
import {NOT_UTF8, notTypescript, select} from './sources.ts'
import {Values} from './values.ts'

/** The text `bytes` are, when they are UTF-8; a leading byte order mark is kept. */
function utf8(bytes: Uint8Array): string | undefined {
  try {
    return new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytes)
  } catch {
    return undefined
  }
}

/**
 * The files stage: each TypeScript file `sources` selects (checked as `inputs.sources` is), or discovery finds, and its
 * source. A file named as TypeScript that isn't UTF-8 (an MPEG transport stream video segment, `seg_000.ts`) isn't
 * TypeScript source: it's left out and listed in `metadata.skipped` with why, and one that isn't a video is a warning
 * too, in case it's a controller saved in another encoding.
 */
export function readFiles(routing: Routing, sources: readonly string[] | undefined): void {
  const [paths, skipped] = select(routing.revision, sources)
  routing.discovered = sources === undefined
  for (const path of skipped) {
    const dot = path.lastIndexOf('.')
    const extension = dot < 0 ? '' : path.slice(dot + 1)
    routing.warn({message: `not read: nestjs-routes reads TypeScript controllers (.ts, .mts, .cts), not .${extension}`, path})
  }
  const unread: {file: string; reason: string}[] = []
  for (const path of paths) {
    let bytes: Uint8Array
    try {
      bytes = routing.revision.readBytes(path, MAX_SOURCE_BYTES)
    } catch (error) {
      throw failing("A TypeScript source file can't be read", path, error)
    }
    const source = utf8(bytes)
    if (source === undefined) {
      const reason = notTypescript(bytes)
      if (reason === NOT_UTF8) {
        routing.warn({message: "skipped, as it isn't UTF-8 text: save it as UTF-8 if it is TypeScript source", path})
      }
      unread.push({file: path, reason})
      continue
    }
    routing.files.push({path, source, scanned: nothingScanned()})
  }
  if (unread.length) routing.metadata.skipped = unread
}

/**
 * The scan stage: what each file declares. Every file is scanned, whether or not it names NestJS: a helper that
 * configures the application (`configure(app)`) or a base class a controller extends needn't. A file that can't be
 * tokenized is skipped, and an import that can't be read is left out, each with a warning.
 */
export function scanFiles(routing: Routing): void {
  for (const file of routing.files) {
    try {
      file.scanned = scan(file.source)
    } catch (error) {
      routing.warn({
        message: `skipped, as it can't be tokenized: ${error instanceof Error ? error.message : String(error)}`,
        path: file.path,
      })
    }
    for (const problem of file.scanned.problems) routing.warn({message: problem.message, path: file.path, line: problem.line})
  }
}

/**
 * The controllers stage: the controllers and modules each file declares with NestJS's decorators (those imported from
 * `packages`), each controller with the handlers it inherits.
 */
export function readControllers(routing: Routing, packages: readonly string[]): void {
  for (const file of routing.files) {
    const nest = Nest.of(file.scanned.imports, packages)
    for (const declared of file.scanned.classes) {
      const controller = readController(file.path, declared, nest)
      if (controller) routing.controllers.push(controller)
    }
    routing.modules.push(...modules(file.path, file.scanned, nest))
  }
  inherit(routing, packages)
}

/**
 * The values stage: each controller's and handler's path built from static values (string enum members, `const` strings
 * and template literals of them, in the repository's own modules) read as the path it is. Whatever else is computed
 * stays so, for the routes stage to list as unresolved.
 */
export function readValues(routing: Routing): void {
  const values = new Values(routing.revision, routing.files)
  // A class inside a function may see a parameter or local that shadows the module's name, so its paths stay computed.
  const moduleScope = (file: string, name: string) => {
    const declared = routing.files
      .filter(source => source.path === file)
      .flatMap(source => source.scanned.classes.filter(found => found.name === name))
    const [only] = declared
    return declared.length === 1 && only?.moduleScope === true
  }
  for (const controller of routing.controllers) {
    if ('computed' in controller.paths && moduleScope(controller.file, controller.class)) {
      const paths = values.paths(controller.file, controller.paths.computed)
      if (paths) controller.paths = {listed: paths}
    }
    for (const handler of controller.handlers) {
      const [name, file] = handler.inherited ?? [controller.class, controller.file]
      if ('computed' in handler.paths && moduleScope(file, name)) {
        const paths = values.paths(file, handler.paths.computed)
        if (paths) handler.paths = {listed: paths}
      }
    }
  }
}

/** The entities stage: each route and unresolved declaration; IDs name applications when there are several. */
export function draw(routing: Routing): void {
  routing.entities = entities(routing.routes, routing.unresolved, routing.applications.length)
}
