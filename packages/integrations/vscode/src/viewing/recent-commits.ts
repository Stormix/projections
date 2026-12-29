import {decodeRunnerResponse, type Sweep} from '@githubnext/projections-schemas/runner'
import * as vscode from 'vscode'
import {recentCommitsChecked, recentPollMs, recentProjectionsLimit, refusalExcerptLength, statusAccepted, statusOk} from '../constants.ts'
import {recentChanges} from '../choices/recent.js'
import type {RecentState} from '../choices/viewing-rows.js'
import {sweepProgress} from '../develop-model.js'
import type {FolderModel} from '../folder-model.js'
import type {Recent, ViewingHost} from './types.js'
import {noop} from '../noop.ts'

const themeOf = (): 'light' | 'dark' => {
  const kind = vscode.window.activeColorTheme.kind
  return kind === vscode.ColorThemeKind.Dark || kind === vscode.ColorThemeKind.HighContrast ? 'dark' : 'light'
}

/** A run this extension hasn't heard of from the backend yet: none, or one it is starting. */
const idle = (status: Sweep['status']): Sweep => ({id: '', status, error: null, changes: [], projections: [], cells: []})

/** A run over the recent commits' state: none yet, running, failed or cancelled, else done. */
function runStatus(sweep: Sweep | undefined): RecentState['status'] {
  if (!sweep) return 'none'
  if (sweep.status === 'running') return 'running'
  return sweep.status === 'failed' || sweep.status === 'cancelled' ? sweep.status : 'done'
}

/** Each folder's run over the recent commits (`/api/sweep`), the thumbnails of what they change and those hidden. */
export class RecentCommits {
  private readonly recent = new Map<string, Recent>()
  /** For tests: how many times recent commits were checked. */
  finds = 0

  private readonly host: ViewingHost
  private readonly changed: () => void

  constructor(host: ViewingHost, changed: () => void) {
    this.host = host
    this.changed = changed
  }

  state(model: FolderModel): Recent {
    const key = model.folder.uri.toString()
    let recent = this.recent.get(key)
    if (!recent) {
      recent = {thumbnails: new Map(), hidden: new Set()}
      this.recent.set(key, recent)
    }
    return recent
  }

  /** The folders' runs, by folder URI, for drawing their thumbnails again. */
  entries() {
    return this.recent.entries()
  }

  recentState(model: FolderModel): RecentState {
    const recent = this.state(model)
    const sweep = recent.sweep
    // Until the backend reports the run's projections, all of the folder's are expected to run.
    const reported = sweep?.projections ?? []
    const ready = reported.length > 0 ? reported.filter(row => row.status === 'ready').length : model.projections.length
    return {
      status: runStatus(sweep),
      changes: sweep
        ? recentChanges({
            changes: sweep.changes,
            cells: sweep.cells,
            title: id => model.title(id),
            hidden: recent.hidden,
          })
        : [],
      progress: sweepProgress(sweep, ready),
    }
  }

  /** Find Recent Changes: the last commits, each checked with every projection, then thumbnails of those that change one. */
  async find(model: FolderModel, reveal = true) {
    await model.load()
    const recent = this.state(model)
    if (recent.sweep?.status === 'running') return
    const projections = model.projections.map(definition => definition.id)
    if (!projections.length) return
    // Marked running at once, so expanding the group again doesn't start another.
    recent.sweep = idle('running')
    this.changed()
    if (reveal) await vscode.commands.executeCommand('projections.viewing.focus')
    // A run that fails to start, or whose answers can't be read, ends `failed`, so Find Recent Changes can run again.
    let id: string
    try {
      id = await this.start(model, projections)
      this.finds++
      recent.sweep = {...idle('running'), id}
      recent.thumbnails.clear()
      recent.hidden.clear()
      this.changed()
      await this.follow(model, recent, id)
    } catch (error) {
      recent.sweep = {...recent.sweep, status: 'failed'}
      this.changed()
      throw error
    }
    if (recent.sweep.id === id && recent.sweep.status === 'running') recent.sweep = {...recent.sweep, status: 'cancelled'}
    this.changed()
    await this.renderThumbnails(model, recent)
  }

  /** Starts a run over the last commits with `projections`: its ID, or why it didn't start. */
  private async start(model: FolderModel, projections: string[]): Promise<string> {
    const started = await this.host
      .request(model.folder, {
        method: 'POST',
        path: '/api/sweep',
        body: {projections: projections.slice(0, recentProjectionsLimit), last: recentCommitsChecked},
      })
      .catch((error: unknown) => ({status: 0, body: {error: error instanceof Error ? error.message : String(error)}}))
    if (started.status !== statusAccepted) {
      throw new Error(
        `Checking recent commits didn't start (${started.status}): ${JSON.stringify(started.body).slice(0, refusalExcerptLength)}`,
      )
    }
    return decodeRunnerResponse('sweepStart', started.body).id
  }

  /** Follows the run until it ends (or the person cancels it), with the view's progress. */
  private follow(model: FolderModel, recent: Recent, id: string) {
    return vscode.window.withProgress(
      {
        location: {viewId: 'projections.viewing'},
        title: 'Checking recent commits',
        cancellable: true,
      },
      async (_progress, token) => {
        const cancel = token.onCancellationRequested(
          () => void this.host.request(model.folder, {method: 'POST', path: '/api/sweep', body: {cancel: true}}).catch(noop),
        )
        try {
          for (;;) {
            const response = await this.host.request(model.folder, {method: 'GET', path: '/api/sweep'})
            if (response.status !== statusOk) break
            const {sweep} = decodeRunnerResponse('sweep', response.body)
            if (sweep?.id !== id) break
            recent.sweep = sweep
            this.changed()
            if (sweep.status !== 'running') break
            await new Promise(resolve => {
              setTimeout(resolve, recentPollMs)
            })
          }
        } finally {
          cancel.dispose()
        }
      },
    )
  }

  /** Each recent commit's thumbnail of the first projection it changes, in VS Code's colour mode, one at a time. */
  async renderThumbnails(model: FolderModel, recent: Recent) {
    const theme = themeOf()
    if (recent.theme !== theme) recent.thumbnails.clear()
    recent.theme = theme
    const id = recent.sweep?.id
    for (const change of this.recentState(model).changes) {
      if (recent.thumbnails.has(change.key)) continue
      const query = new URLSearchParams({
        projection: change.projections[0]!.id,
        before: change.before,
        after: change.after,
        'color-mode': theme,
      })
      const response = await this.host
        .request(model.folder, {
          method: 'GET',
          path: `/api/sweep/thumbnail?${query}`,
        })
        .catch(() => undefined)
      if (recent.sweep?.id !== id || recent.theme !== theme) return
      const base64 = (response?.body as {base64?: unknown} | null)?.base64
      recent.thumbnails.set(
        change.key,
        response?.status === statusOk && typeof base64 === 'string' ? `data:image/png;base64,${base64}` : null,
      )
      this.changed()
    }
  }
}
