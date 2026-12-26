// A team's own extractor, built on @githubnext/projections-prisma: its tables with a `deleted_at` column are soft-deleted, and the
// projection shows each one's convention beside the tables @githubnext/projections-prisma builds. Everything else is the
// package's default build, unchanged.
import {defaults, PRISMA, run, tableId, tables, type ContractStage} from '@githubnext/projections-prisma'

const softDelete: ContractStage = {
  name: 'shop/soft-delete',
  run(context) {
    const {contract} = context.analysis
    for (const [namespace, name, table] of tables(contract)) {
      if (!('deleted_at' in table.columns)) continue
      const id = `soft-delete:${name}`
      context.graph.draw({id, kind: 'soft-delete', label: `${name} (soft-deleted)`, data: {column: 'deleted_at'}})
      context.graph.connect({kind: 'soft-deletes', from: id, to: tableId(contract, namespace, name)})
    }
  },
}

await run(options => defaults(options).after(PRISMA.TABLES, softDelete))
