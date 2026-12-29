// The built-in as a custom extractor runs it: the request on stdin, the extraction or failure report on stdout.
import {run} from '@githubnext/projections-sdk/extractors/nestjs-routes'

await run()
