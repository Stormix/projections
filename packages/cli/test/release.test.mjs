import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {chmod, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import test from 'node:test'
import YAML from 'yaml'
import {majorTagMove} from '../../../tools/scripts/major-tag.mjs'
import {changelogAnchors, checkReleaseBody, fitReleaseBody, releaseBodyLimit} from '../../../tools/scripts/release-notes.mjs'
import {normalizedChecksums} from '../../../tools/scripts/release-checksums.mjs'
import {assetName, vsce} from '../../integrations/vscode/scripts/release-asset.mjs'

const read = file => readFile(new URL(`../../../${file}`, import.meta.url), 'utf8')
const workflow = async file => YAML.parse(await read(`.github/workflows/${file}`))
const lockfile = YAML.parse(await read('.github/workflows/actions.lock'))
/** Asserts a workflow runs an action at an exact release tag that the workflow dependency lockfile locks for it. */
function assertLocked(file, uses, message = uses) {
  assert.match(uses, /^[\w.-]+\/[\w./-]+@v\d+\.\d+\.\d+$/u, message)
  const [action, ref] = uses.split('@')
  const key = `${action.split('/').slice(0, 2).join('/')}@${ref}`
  assert.ok(lockfile.workflows[`.github/workflows/${file}`]?.includes(key), `${message} is locked for ${file}`)
}
const assets = {
  'aarch64-apple-darwin': 'darwin-arm64',
  'x86_64-apple-darwin': 'darwin-amd64',
  'aarch64-unknown-linux-musl': 'linux-arm64',
  'x86_64-unknown-linux-musl': 'linux-amd64',
  'aarch64-pc-windows-msvc': 'windows-arm64',
  'x86_64-pc-windows-msvc': 'windows-amd64',
}
/** VS Code's target for each release target, whose executable its .vsix bundles. */
const vsceTargets = {
  'aarch64-apple-darwin': 'darwin-arm64',
  'x86_64-apple-darwin': 'darwin-x64',
  'aarch64-unknown-linux-musl': 'linux-arm64',
  'x86_64-unknown-linux-musl': 'linux-x64',
  'aarch64-pc-windows-msvc': 'win32-arm64',
  'x86_64-pc-windows-msvc': 'win32-x64',
}

/** The value of one top-level `[dist]` key, as single-line TOML source text. */
function setting(toml, key) {
  const section = toml.split(/^\[/mu).find(part => part.startsWith('dist]'))
  const joined = section.replaceAll(
    /\[[^\S\n]*\n([^\]]*)\]/gu,
    (_, items) =>
      `[${items
        .split('\n')
        .map(item => item.trim())
        .filter(Boolean)
        .join(' ')
        // A formatted array ends its last item with a comma, which TOML allows.
        .replace(/,$/u, '')}]`,
  )
  return new RegExp(`^${key}\\s*=\\s*(.+?)\\s*$`, 'm').exec(joined)?.[1]
}

test('dist releases every target natively with attestations, no source tarball and no updater', async () => {
  const toml = await read('dist-workspace.toml')
  assert.equal(setting(toml, 'ci'), '"github"')
  assert.equal(setting(toml, 'packages'), '["projections-cli"]')
  assert.equal(setting(toml, 'source-tarball'), 'false', 'A source tarball would publish the whole repository')
  assert.equal(setting(toml, 'github-attestations'), 'true')
  assert.equal(setting(toml, 'github-release'), '"announce"')
  // release-approval.yml drafts the release with notes read from a file; dist's create step reads them from the
  // environment, which long notes put over Linux's 128 KiB limit (v0.3.5).
  assert.equal(setting(toml, 'create-release'), 'false')
  assert.equal(setting(toml, 'install-updater'), 'false')
  assert.equal(setting(toml, 'installers'), '["shell", "powershell"]')
  assert.equal(setting(toml, 'install-path'), '["$PROJECTIONS_INSTALL_DIR/", "~/.projections/bin"]')
  assert.match(setting(toml, 'cargo-dist-version'), /^"\d+\.\d+\.\d+"$/u)
  const targets = [...setting(toml, 'targets').matchAll(/"([^"]+)"/gu)].map(match => match[1])
  assert.deepEqual(targets.toSorted(), Object.keys(assets).toSorted())
  const runners = toml.split('[dist.github-custom-runners]')[1].split(/^\[/mu)[0]
  for (const target of [...targets, 'global']) {
    assert.match(runners, new RegExp(`^${target} = "[\\w.-]+"$`, 'm'), `${target} needs a runner`)
  }
  const commits = toml.split('[dist.github-action-commits]')[1].split(/^\[/mu)[0]
  for (const line of commits.trim().split('\n')) assert.match(line, /^"[\w/-]+" = "v\d+\.\d+\.\d+"$/u, line)
  assert.equal(setting(toml, 'plan-jobs'), '["./release-inputs"]')
  assert.equal(setting(toml, 'global-artifacts-jobs'), '["./release-proof"]')
  assert.equal(setting(toml, 'publish-jobs'), '["./release-approval"]')
  // dist skips a publish job for a prerelease without it, and would announce the prerelease unapproved.
  assert.equal(setting(toml, 'publish-prereleases'), 'true')
  assert.equal(
    setting(toml, 'post-announce-jobs'),
    '["./schemas-pages", "./publish-schemas", "./publish-npm", "./publish-nuget", "./publish-packagist", "./publish-hex", "./publish-pypi", "./publish-rubygems", "./tag-go-module", "./sync-swift-mirror", "./move-major-tag"]',
  )
})

test('the generated workflow pins every action and announces only after every proof passes', async () => {
  const release = await workflow('release.yml')
  for (const [name, job] of Object.entries(release.jobs)) {
    if (job.uses) {
      assert.match(
        job.uses,
        /^\$\/\.github\/workflows\/(release-inputs|release-proof|release-approval|schemas-pages|publish-schemas|publish-npm|publish-nuget|publish-packagist|publish-hex|publish-pypi|publish-rubygems|tag-go-module|sync-swift-mirror|move-major-tag)\.yml$/u,
        name,
      )
    }
    for (const step of job.steps ?? []) if (step.uses) assertLocked('release.yml', step.uses, `${name}: ${step.uses}`)
  }
  assert.ok(release.jobs.host.needs.includes('custom-release-proof'))
  assert.match(release.jobs.host.if, /needs\.custom-release-proof\.result == 'success'/u)
  // Announced only once a person approves the release.
  assert.deepEqual(release.jobs['custom-release-approval'].needs, ['plan', 'host'])
  assert.deepEqual(release.jobs.announce.needs, ['plan', 'host', 'custom-release-approval'])
  assert.match(release.jobs.announce.if, /needs\.custom-release-approval\.result == 'success'/u)
  // contents: write drafts the release once approved; announce publishes that draft with its assets.
  assert.deepEqual(release.jobs['custom-release-approval'].permissions, {
    actions: 'read',
    attestations: 'write',
    contents: 'write',
    'id-token': 'write',
  })
  const announce = release.jobs.announce.steps.find(step => step.name === 'Create GitHub Release')
  assert.deepEqual(Object.keys(announce.env).toSorted(), ['PRERELEASE_FLAG', 'RELEASE_COMMIT'])
  assert.match(announce.run, /gh release upload "\$\{\{ needs\.plan\.outputs\.tag \}\}" artifacts\/\*/u)
  assert.match(announce.run, /gh release edit "\$\{\{ needs\.plan\.outputs\.tag \}\}" .*--draft=false/u)
  assert.deepEqual(release.jobs['custom-release-proof'].permissions, {contents: 'read'})
  // dist attests the CLI archives as it builds them, so its build jobs' token is read-only.
  assert.deepEqual(release.jobs['build-local-artifacts'].permissions, {attestations: 'write', contents: 'read', 'id-token': 'write'})
  // The JSON Schemas and the npm and NuGet packages are published only once the release is announced. The npm and NuGet
  // jobs dispatch publish-npm.yml and publish-nuget.yml at the release's tag, so each registry's trusted publishing sees
  // that workflow rather than release.yml, and the schemas site dispatches schemas-pages.yml on the default branch, the
  // only one the github-pages environment allows.
  for (const [job, permissions] of [
    ['custom-schemas-pages', {actions: 'write', contents: 'read', deployments: 'read', 'id-token': 'write', pages: 'write'}],
    ['custom-publish-schemas', {contents: 'read', 'id-token': 'write'}],
    ['custom-publish-npm', {actions: 'write', contents: 'read', 'id-token': 'write'}],
    ['custom-publish-nuget', {actions: 'write', attestations: 'read', contents: 'read', 'id-token': 'write'}],
    ['custom-publish-packagist', {actions: 'write', attestations: 'read', contents: 'read'}],
    ['custom-publish-hex', {actions: 'write', attestations: 'read', contents: 'read', 'id-token': 'write'}],
    ['custom-publish-pypi', {actions: 'write', attestations: 'read', contents: 'read', 'id-token': 'write'}],
    ['custom-publish-rubygems', {actions: 'write', attestations: 'read', contents: 'read', 'id-token': 'write'}],
  ]) {
    assert.deepEqual(release.jobs[job].needs, ['plan', 'announce'], job)
    assert.deepEqual(release.jobs[job].permissions, permissions, job)
  }
  // The major version tag moves after the release is announced, with a deploy key rather than the workflow's token.
  assert.deepEqual(release.jobs['custom-move-major-tag'].needs, ['plan', 'announce'])
  assert.deepEqual(release.jobs['custom-move-major-tag'].permissions, {contents: 'read'})
  // The Go module's tag is created once the release is announced, with the workflow's token, which starts no workflow.
  assert.deepEqual(release.jobs['custom-tag-go-module'].needs, ['plan', 'announce'])
  assert.deepEqual(release.jobs['custom-tag-go-module'].permissions, {contents: 'write'})
  // The Swift mirror is synced once the release is announced, with a deploy key rather than the workflow's token.
  assert.deepEqual(release.jobs['custom-sync-swift-mirror'].needs, ['plan', 'announce'])
  assert.deepEqual(release.jobs['custom-sync-swift-mirror'].permissions, {attestations: 'read', contents: 'read'})
})

test("a release tags the Go module with its version, under the module's directory, through the API", async () => {
  const go = await workflow('tag-go-module.yml')
  assert.deepEqual(go.permissions, {})
  assert.equal(go.env.MODULE_DIRECTORY, 'packages/extractors/sdk-go')
  assert.match(await read(`${go.env.MODULE_DIRECTORY}/go.mod`), new RegExp(`^module ${go.env.MODULE.replaceAll('.', '\\.')}$`, 'mu'))
  const job = go.jobs.tag
  assert.deepEqual(job.permissions, {contents: 'write'})
  for (const step of job.steps) {
    if (step.uses) assertLocked('tag-go-module.yml', step.uses)
    if (step.run) assert.equal(step.run.includes('${{'), false, 'Expressions must enter through environment, not shell text')
  }
  const tag = job.steps.find(step => step.name === "Tag the module at the release's commit").run
  // A pushed tag would start release.yml, whose trigger matches it; one the workflow's token creates starts nothing.
  assert.match(tag, /gh api "repos\/\$REPOSITORY\/git\/refs" -f "ref=refs\/tags\/\$name" -f "sha=\$commit"/u)
  assert.match(tag, /name="\$MODULE_DIRECTORY\/\$TAG"/u)
  assert.doesNotMatch(tag, /git push|--force|PATCH/u, 'a version never moves')
})

test('custom release jobs pin actions, use least privilege and name each executable for gh', async () => {
  const setup = YAML.parse(await read('.github/release-build-setup.yml'))
  // dist fails on unnamed build-setup steps.
  assert.ok(setup.every(step => step.name))
  for (const file of ['release-inputs.yml', 'release-proof.yml']) {
    const custom = await workflow(file)
    assert.deepEqual(custom.permissions, {})
    assert.deepEqual(Object.keys(custom.on), ['workflow_call'])
    for (const [name, job] of Object.entries(custom.jobs)) {
      const write = Object.entries(job.permissions)
        .filter(([, value]) => value === 'write')
        .map(([key]) => key)
        .toSorted()
      assert.deepEqual(write, [], `${file} ${name}`)
      for (const step of job.steps) {
        if (step.uses) assertLocked(file, step.uses, `${file}: ${step.uses}`)
        assert.equal(step.uses?.startsWith('actions/attest@') ?? false, false, 'attested only once the release is approved')
        if (step.run) assert.equal(step.run.includes('${{'), false, 'Expressions must enter through environment, not shell text')
        if (step.uses?.startsWith('actions/checkout@')) assert.equal(step.with['persist-credentials'], false)
      }
    }
  }
  const steps = (await workflow('release-proof.yml')).jobs.prove.steps
  const naming = steps.find(step => step.name === 'Extract the executable under its gh name').run
  for (const [target, id] of Object.entries(assets)) {
    assert.match(naming, new RegExp(`${target}\\) id=${id} vsce=${vsceTargets[target]} ;;`))
  }
  assert.match(naming, /"gh-projections-\$id"/u)
  assert.match(
    steps.find(step => step.name === 'Prove the installed binary').run,
    /cli\/test\/binary\.mjs --binary "release\/\$ASSET" --gh-extension/u,
  )
  assert.equal(steps.at(-1).with.name, 'artifacts-gh-${{ env.ID }}', 'announce publishes every artifacts-* artifact')
  assert.deepEqual(steps.at(-1).with.path.trim().split('\n'), [
    'release/${{ env.ASSET }}',
    'release/${{ env.ASSET }}.sha256',
    'release/${{ env.VSIX }}',
    'release/${{ env.VSIX }}.sha256',
  ])
})

test('every native proof packages the VS Code extension with its executable and installs it with VS Code', async () => {
  const inputs = (await workflow('release-inputs.yml')).jobs.inputs.steps
  assert.ok(inputs.some(step => step.with?.name === 'vscode-extension' && step.with.path.trim() === 'packages/integrations/vscode/dist/'))
  const steps = (await workflow('release-proof.yml')).jobs.prove.steps
  assert.ok(steps.some(step => step.with?.name === 'vscode-extension' && step.with.path === 'packages/integrations/vscode/dist'))
  const run = steps.find(step => step.name === 'Package and install the VS Code extension').run
  assert.match(
    run,
    /node packages\/integrations\/vscode\/scripts\/release-asset\.mjs --target "\$VSCE_TARGET" --binary "release\/\$ASSET" --out vsix/u,
  )
  const index = name => steps.findIndex(step => step.name === name || step.uses?.startsWith(name))
  assert.ok(index('Prove the installed binary') < index('Package and install the VS Code extension'))
  assert.equal(assetName('0.2.0', 'win32-arm64'), 'projections-vscode-0.2.0-win32-arm64.vsix')
  // The same vsce as npm run tools -- install, which packages development builds.
  assert.match(await read('tools/cli/src/commands/install.ts'), new RegExp(`VSCE = '${vsce.replaceAll('.', '\\.')}'`))
})

test("only a stable release that is its major version's newest moves the major version tag", async () => {
  const release = (tagName, isPrerelease = false, isDraft = false) => ({tagName, isPrerelease, isDraft})
  const releases = [release('v0.1.0'), release('v0.2.0'), release('v0.3.0-beta.1', true), release('v1.0.0'), release('v0.9.0', false, true)]
  assert.deepEqual(majorTagMove('v0.2.0', releases), {major: 'v0'}, 'v1.0.0 is another major version')
  assert.deepEqual(majorTagMove('v1.0.0', releases), {major: 'v1'}, 'created if missing')
  assert.match(majorTagMove('v0.1.0', releases).reason, /v0\.2\.0 is newer than v0\.1\.0, so v0 stays/u, 'never backwards')
  assert.match(majorTagMove('v0.3.0-beta.1', releases).reason, /not a stable release tag/u)
  assert.match(majorTagMove('v0.9.0', releases).reason, /not a published stable release/u, 'a draft')
  const job = (await workflow('move-major-tag.yml')).jobs.move
  // The tag ruleset's only bypass is a deploy key, whose private half is a secret of the major-tag environment.
  assert.deepEqual(job.permissions, {contents: 'read'})
  assert.equal(job.environment, 'major-tag')
  const move = job.steps.find(step => step.name === 'Move the tag')
  assert.equal(move.run.includes('${{'), false, 'Expressions must enter through environment, not shell text')
  assert.equal(move.env.DEPLOY_KEY, '${{ secrets.MAJOR_TAG_DEPLOY_KEY }}')
  assert.match(move.run, /node tools\/scripts\/major-tag\.mjs "\$TAG"/u)
  assert.match(move.run, /push -q --force "\$remote" "\$commit:refs\/tags\/\$major"/u)
  assert.match(move.run, /remote="git@github\.com:\$REPOSITORY\.git"/u)
  assert.match(move.run, /StrictHostKeyChecking=yes/u)
  for (const step of job.steps) if (step.uses) assertLocked('move-major-tag.yml', step.uses)
})

/** Whether a workflow expression can be as long as the release notes: the whole plan or manifest, or its notes. */
function takesNotes(expression) {
  const source = /inputs\.plan|needs\.(?:plan|host)\.outputs\.val|steps\.[\w-]+\.outputs\.manifest/gu
  for (const match of expression.matchAll(source)) {
    const before = expression.slice(0, match.index)
    const after = expression.slice(match.index + match[0].length)
    const field = /^\)\.(?:announcement_tag|announcement_title|announcement_is_prerelease|publish_prereleases)\b/u
    if (/fromJson\($/u.test(before) && field.test(after)) continue
    // Truthiness and comparisons evaluate to booleans.
    if (/^\s*(?:&&|[!=]=)/u.test(after)) continue
    return true
  }
  return false
}

test('no release step takes the plan, the manifest or the release notes through its environment', async () => {
  // The plan and dist-manifest.json carry the release notes twice, and a variable over Linux's 128 KiB limit stops
  // the step's shell from starting: the release proof's PLAN failed v0.3.4, announce's ANNOUNCEMENT_BODY v0.3.5. A
  // step's environment, and the inputs of an action it uses (which reach it as INPUT_* variables), take only short
  // fields; release-approval.yml reads the notes from dist-manifest.json.
  assert.equal(takesNotes('${{ fromJson(needs.host.outputs.val).announcement_github_body }}'), true)
  assert.equal(takesNotes('${{ inputs.plan }}'), true)
  assert.equal(takesNotes("${{ inputs.tag || (inputs.plan && fromJson(inputs.plan).announcement_tag) || '' }}"), false)
  const release = await workflow('release.yml')
  const files = [
    'release.yml',
    ...Object.values(release.jobs).flatMap(job => (job.uses ? [job.uses.replace('$/.github/workflows/', '')] : [])),
  ]
  assert.ok(files.includes('publish-schemas.yml') && files.includes('release-approval.yml'))
  for (const file of files) {
    for (const [name, job] of Object.entries((await workflow(file)).jobs)) {
      const values = [
        ...Object.entries(job.env ?? {}),
        ...(job.steps ?? []).flatMap(step => [...Object.entries(step.env ?? {}), ...(step.uses ? Object.entries(step.with ?? {}) : [])]),
      ]
      for (const [key, value] of values) {
        assert.equal(takesNotes(String(value)), false, `${file} ${name} ${key}: pass short fields of the plan, never the plan or its notes`)
      }
    }
  }
})

test('notes too long for a GitHub release link their Fixes to CHANGELOG.md, then all of them', () => {
  const url = 'https://github.com/o/r/blob/v1.0.0/CHANGELOG.md#fixes'
  const section = 'https://github.com/o/r/blob/v1.0.0/CHANGELOG.md#v100'
  const tail = '## Install x 1.0.0\n\n```sh\ncurl … | sh\n```\n'
  const body = (fixes, rest = 'An intro.') => `## Release Notes\n\n${rest}\n\n### Fixes\n\n${fixes}\n\n${tail}`
  const short = body('- **A fix** (#1).')
  assert.deepEqual(fitReleaseBody(short, {fixesUrl: url}), {body: short, shortened: undefined})

  // A heading-like line in fenced code inside Fixes doesn't end it.
  const fixes = ['- **A fix** (#1).', '  ```sh', '  # not a heading', '  ```', `- ${'f'.repeat(2000)}`].join('\n')
  const fitted = fitReleaseBody(body(fixes), {fixesUrl: url, limit: 1000})
  assert.equal(fitted.shortened, 'fixes')
  assert.ok(fitted.body.length <= 1000)
  assert.match(
    fitted.body,
    /### Fixes\n\nThis release's fixes are in \[CHANGELOG\.md\]\(https:\/\/github\.com\/o\/r\/blob\/v1\.0\.0\/CHANGELOG\.md#fixes\)/u,
  )
  assert.doesNotMatch(fitted.body, /not a heading|f{2000}/u)
  assert.ok(fitted.body.startsWith('## Release Notes\n\nAn intro.\n\n') && fitted.body.endsWith(tail), 'the rest stays')

  // Fixes aren't enough: the notes become the link, and dist's sections stay.
  const notes = fitReleaseBody(body('- **A fix** (#1).', 'i'.repeat(400)), {fixesUrl: url, notesUrl: section, limit: 300})
  assert.equal(notes.shortened, 'notes')
  assert.equal(
    notes.body,
    `## Release Notes\n\nThis release's notes are in [CHANGELOG.md](${section}): they're longer than the 300 characters GitHub allows a release.\n\n${tail}`,
  )
  assert.throws(
    () => fitReleaseBody(body('x', 'i'.repeat(400)), {fixesUrl: url, limit: 10}),
    /is \d+ characters with its notes a link, over the 10 characters/u,
  )
})

test("a code fence in the notes that never closes can't pair with one in dist's sections and take them", () => {
  // dist's installer section is fenced: a stray fence in the notes must not close against it.
  const changelog = `- **A fix** (#1).\n  \x60\x60\x60sh\n${'i'.repeat(400)}\n\n### Fixes\n\n${'f'.repeat(400)}`
  const tail = '## Install x 1.0.0\n\n### Install prebuilt binaries via shell script\n\n\x60\x60\x60sh\ncurl … | sh\n\x60\x60\x60\n'
  const body = `## Release Notes\n\n${changelog}\n\n${tail}`
  for (const known of [changelog, undefined]) {
    const fixes = fitReleaseBody(body, {changelog: known, fixesUrl: 'f', notesUrl: 'n', limit: 700})
    assert.equal(fixes.shortened, 'fixes', String(known === undefined))
    assert.ok(
      fixes.body.endsWith(
        `[CHANGELOG.md](f): with them, these notes are longer than the 700 characters GitHub allows a release.\n\n${tail}`,
      ),
    )
    const notes = fitReleaseBody(body, {changelog: known, fixesUrl: 'f', notesUrl: 'n', limit: 300})
    assert.equal(notes.shortened, 'notes')
    assert.ok(notes.body.endsWith(`\n\n${tail}`), notes.body)
  }
})

test("a release's Fixes link points at its own section of CHANGELOG.md, a prerelease's at its base version's", () => {
  const changelog = [
    '# Changelog',
    '## v0.4.0',
    '### Fixes',
    '```md',
    '### Fixes',
    '```',
    '## v0.3.0',
    '### Highlights',
    '### Fixes',
    '## v0.2.0',
    '### Highlights',
  ].join('\n')
  assert.deepEqual(changelogAnchors(changelog, 'v0.4.0'), {section: 'v040', fixes: 'fixes'})
  assert.deepEqual(changelogAnchors(changelog, 'v0.4.0-beta.1'), {section: 'v040', fixes: 'fixes'})
  assert.deepEqual(changelogAnchors(changelog, 'v0.3.0'), {section: 'v030', fixes: 'fixes-1'}, 'code blocks define no anchor')
  assert.deepEqual(changelogAnchors(changelog, 'v0.2.0'), {section: 'v020', fixes: ''})
  assert.deepEqual(changelogAnchors(changelog, 'v0.1.0'), {section: '', fixes: ''})
  // A stray fence in one release can't pair with a fence in another and hide the headings between.
  const stray = ['## v0.5.0', '- x', '```', '## v0.4.0', '### Fixes', '```sh', 'y', '```'].join('\n')
  assert.deepEqual(changelogAnchors(stray, 'v0.4.0'), {section: 'v040', fixes: 'fixes'})
})

test('the release pull request fails when its notes would be too long for a GitHub release, saying what to shorten', () => {
  const manifest = (fixes, intro = releaseBodyLimit - 100) => ({
    announcement_tag: 'v1.0.0',
    announcement_github_body: `## Release Notes\n\n${'i'.repeat(intro)}\n\n### Fixes\n\n${fixes}\n\n## Install\n`,
  })
  assert.equal(checkReleaseBody({announcement_tag: 'v1.0.0', announcement_github_body: 'short'}), undefined)
  const enough = checkReleaseBody(manifest('f'.repeat(1000), releaseBodyLimit - 500))
  assert.match(enough, /v1\.0\.0's GitHub release body would be [\d,]+ characters, \d+ over the 125,000 GitHub allows/u)
  assert.match(enough, /moving its Fixes section \(1,0\d\d characters\) to a link to CHANGELOG\.md is enough/u)
  assert.match(enough, /the release still publishes/u)
  // Longer than the excess, but not once the link takes their place.
  assert.match(checkReleaseBody(manifest('f'.repeat(500))), /its Fixes section is only 5\d\d characters, so trim other sections too/u)
  assert.match(
    checkReleaseBody(manifest('f'.repeat(50), releaseBodyLimit)),
    /its Fixes section is only \d+ characters, so trim other sections too/u,
  )
})

test('every release attaches the package tarball, proved with the release CLI in a scaffolded renderer and without React', async () => {
  const {steps, permissions} = (await workflow('release-proof.yml')).jobs.package
  assert.deepEqual(permissions, {contents: 'read'})
  const run = name => steps.find(step => step.name === name)?.run ?? ''
  assert.ok(
    steps.some(step => step.with?.name === 'artifacts-build-local-x86_64-unknown-linux-musl'),
    'the release Linux executable',
  )
  const check = steps.find(step => step.name === 'Check the version')
  assert.match(check.env.TAG, /fromJson\(inputs\.plan\)\.announcement_tag/u)
  assert.match(check.run, /tools -- version \$\{tag:\+--tag "\$tag"\}/u)
  assert.match(run('Build and pack the package'), /node packages\/sdk\/scripts\/release-asset\.mjs release\n/u)
  const proof = 'Prove the tarball in a scaffolded renderer and a renderer without React'
  const prove = run(proof)
  assert.match(prove, /cli\/scripts\/release-asset\.mjs dist-archives x86_64-unknown-linux-musl projections cli-release/u)
  // Outside packages/cli/dist and target/, so the CLI scaffolds as a release does: on its release's tarball URL.
  assert.match(
    prove,
    /PROJECTIONS_CLI="\$PWD\/cli-release\/projections" node packages\/sdk\/scripts\/check-pack\.mjs --tarball "release\/\$ASSET"/u,
  )
  const upload = steps.at(-1)
  assert.equal(upload.with.name, 'artifacts-npm-package', 'announce publishes every artifacts-* artifact')
  assert.deepEqual(upload.with.path.trim().split('\n'), ['release/${{ env.ASSET }}', 'release/${{ env.ASSET }}.sha256'])
})

test('every release attaches the .NET packages, packed with the helper it embeds, checked and installed from a local folder', async () => {
  const {steps, permissions} = (await workflow('release-proof.yml')).jobs['nuget-packages']
  assert.deepEqual(permissions, {contents: 'read'})
  assert.ok(
    steps.some(
      step => step.uses?.startsWith('actions/download-artifact@') && step.with.name === 'embedded-inputs' && step.with.path === 'packages',
    ),
    'the helper the release embeds',
  )
  const check = steps.find(step => step.name === 'Check the version')
  assert.match(check.env.TAG, /fromJson\(inputs\.plan\)\.announcement_tag/u)
  assert.match(check.run, /tools -- version \$\{tag:\+--tag "\$tag"\}/u)
  assert.equal(
    steps.find(step => step.name === 'Pack, check and install the packages').run,
    'node packages/extractors/sdk-dotnet/scripts/release-asset.mjs release',
  )
  const upload = steps.at(-1)
  assert.equal(upload.with.name, 'artifacts-nuget-packages', 'announce publishes every artifacts-* artifact')
  assert.deepEqual(upload.with.path.trim().split('\n'), ['release/*.nupkg', 'release/*.nupkg.sha256'])
})

test('NuGet.org publishing is inert until configured, needs a protected environment, and publishes only the attested release assets', async t => {
  const nuget = await workflow('publish-nuget.yml')
  assert.deepEqual(nuget.permissions, {})
  assert.deepEqual(Object.keys(nuget.on).toSorted(), ['workflow_call', 'workflow_dispatch'])
  const {configured, dispatch, publish} = nuget.jobs
  assert.equal(configured.steps[0].env.METHOD, '${{ vars.NUGET_PUBLISHING }}')
  // Once configured, the nuget environment the publish names must be protected, as release-approval.yml requires of
  // release: GitHub would create a missing one unprotected, and NuGet.org's policy names no branch.
  assert.deepEqual(configured.permissions, {actions: 'read'})
  const protection = configured.steps[1]
  assert.equal(protection.if, "steps.check.outputs.ready == 'true'")
  assert.deepEqual(protection.env, {GH_TOKEN: '${{ github.token }}', ENVIRONMENT: 'nuget', TAGS: 'v*.*.*'})
  await assertEnvironmentCheck(t, protection.run, 'nuget')
  assert.match(configured.steps[0].run, /^\s+trusted\)$/mu, 'trusted publishing is the only method')
  assert.match(dispatch.if, /needs\.configured\.outputs\.ready == 'true'/u)
  assert.match(dispatch.steps[0].run, /gh workflow run publish-nuget\.yml --repo "\$REPOSITORY" --ref "\$TAG" -f tag="\$TAG"/u)
  assert.match(publish.if, /needs\.configured\.outputs\.ready == 'true' && inputs\.tag != ''/u)
  assert.equal(publish.environment, 'nuget')
  assert.deepEqual(publish.permissions, {contents: 'read', attestations: 'read', 'id-token': 'write'})
  for (const step of publish.steps) {
    if (step.uses) assertLocked('publish-nuget.yml', step.uses)
    if (step.run) assert.equal(step.run.includes('${{'), false, 'Expressions must enter through environment, not shell text')
  }
  assert.equal(
    publish.steps.some(step => step.uses?.startsWith('actions/checkout@')),
    false,
    'it publishes what the release attached, never a repack',
  )
  const names = publish.steps.map(step => step.name ?? step.uses)
  const verify = publish.steps.find(step => step.name === "Download and verify the release's packages").run
  assert.match(verify, /sha256sum --check --strict/u)
  assert.match(
    verify,
    /gh attestation verify "\$package" --repo "\$REPOSITORY" \\\n\s+--signer-workflow "\$REPOSITORY\/\.github\/workflows\/release-approval\.yml"/u,
  )
  assert.ok(
    names.indexOf("Download and verify the release's packages") < names.indexOf('nuget/login@v1.2.0'),
    'verified before a key exists',
  )
  assert.match(
    publish.steps.at(-1).run,
    /dotnet nuget push "\$package" .*--source https:\/\/api\.nuget\.org\/v3\/index\.json --skip-duplicate/u,
  )
})

test('Packagist publishing is inert until configured, needs a protected environment, and mirrors only the attested release asset', async t => {
  const packagist = await workflow('publish-packagist.yml')
  assert.deepEqual(packagist.permissions, {})
  assert.deepEqual(Object.keys(packagist.on).toSorted(), ['workflow_call', 'workflow_dispatch'])
  const {configured, dispatch, publish} = packagist.jobs
  assert.equal(configured.steps[0].env.METHOD, '${{ vars.PACKAGIST_PUBLISHING }}')
  assert.match(configured.steps[0].run, /^\s+mirror\) echo ready=true/mu, 'the mirror repository is the only method')
  assert.deepEqual(configured.permissions, {actions: 'read'})
  const protection = configured.steps[1]
  assert.equal(protection.if, "steps.check.outputs.ready == 'true'")
  assert.deepEqual(protection.env, {GH_TOKEN: '${{ github.token }}', ENVIRONMENT: 'packagist', TAGS: 'v*.*.*'})
  await assertEnvironmentCheck(t, protection.run, 'packagist')
  assert.match(dispatch.steps[0].run, /gh workflow run publish-packagist\.yml --repo "\$REPOSITORY" --ref "\$TAG" -f tag="\$TAG"/u)
  assert.match(publish.if, /needs\.configured\.outputs\.ready == 'true' && inputs\.tag != ''/u)
  assert.equal(publish.environment, 'packagist')
  assert.deepEqual(publish.permissions, {contents: 'read', attestations: 'read'})
  for (const step of publish.steps) {
    assert.equal(step.uses, undefined, 'it runs no action')
    if (step.run) assert.equal(step.run.includes('${{'), false, 'Expressions must enter through environment, not shell text')
  }
  const names = publish.steps.map(step => step.name ?? step.id)
  const verify = publish.steps.find(step => step.name === "Download and verify the release's Composer package").run
  assert.match(verify, /sha256sum --check --strict/u)
  assert.match(verify, /--signer-workflow "\$REPOSITORY\/\.github\/workflows\/release-approval\.yml"/u)
  const push = publish.steps.at(-1)
  assert.ok(names.indexOf("Download and verify the release's Composer package") < names.indexOf(push.name), 'verified before a push')
  assert.equal(push.env.TOKEN, '${{ secrets.PACKAGIST_MIRROR_TOKEN }}')
  assert.match(push.run, /unzip -q "packages\/githubnext-projections-php-\$VERSION\.zip" -d mirror/u)
  assert.match(push.run, /extraheader=\$header/u, 'the token never enters a URL')
})

test("NuGet publishing takes only the release approval's attestation at the release's tag, matched exactly", async t => {
  const verify = (await workflow('publish-nuget.yml')).jobs.publish.steps.find(
    step => step.name === "Download and verify the release's packages",
  )
  assert.deepEqual(Object.keys(verify.env).toSorted(), ['GH_TOKEN', 'REPOSITORY', 'REPOSITORY_ID', 'TAG', 'VERSION'])
  const directory = await mkdtemp(path.join(tmpdir(), 'projections-publish-nuget-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  // A fake gh: `release download` writes one package with its .sha256; `attestation verify` reports the certificate
  // the case gives, as gh does once its own policy (a prefix match on --signer-workflow up to 2.101.0) passes.
  const gh = path.join(directory, 'bin', 'gh')
  await mkdir(path.dirname(gh))
  await writeFile(
    gh,
    `#!/usr/bin/env node
const {createHash} = require('node:crypto')
const {mkdirSync, writeFileSync} = require('node:fs')
const args = process.argv.slice(2)
if (args[0] === 'release') {
  const dir = args[args.indexOf('--dir') + 1]
  const name = 'GitHubNext.Projections.Extractor.1.2.3.nupkg'
  mkdirSync(dir, {recursive: true})
  writeFileSync(dir + '/' + name, 'package')
  writeFileSync(dir + '/' + name + '.sha256', createHash('sha256').update('package').digest('hex') + '  ' + name + '\\n')
} else {
  process.stdout.write(JSON.stringify([{verificationResult: {signature: {certificate: JSON.parse(process.env.CERTIFICATE)}}}]))
}
`,
  )
  await chmod(gh, 0o755)
  const run = async (name, certificate) => {
    const cwd = path.join(directory, name)
    await mkdir(cwd)
    const result = spawnSync('bash', ['-c', verify.run], {
      cwd,
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${path.dirname(gh)}${path.delimiter}${process.env.PATH}`,
        GH_TOKEN: 'token',
        TAG: 'v1.2.3',
        VERSION: '1.2.3',
        REPOSITORY: 'githubnext/projections',
        REPOSITORY_ID: '1457238537',
        CERTIFICATE: JSON.stringify(certificate),
      },
    })
    return {code: result.status, output: result.stdout + result.stderr}
  }
  const approved = {
    issuer: 'https://token.actions.githubusercontent.com',
    subjectAlternativeName: 'https://github.com/githubnext/projections/.github/workflows/release-approval.yml@refs/tags/v1.2.3',
    sourceRepositoryRef: 'refs/tags/v1.2.3',
    sourceRepositoryIdentifier: 1457238537,
  }
  const passed = await run('approved', approved)
  assert.equal(passed.code, 0, passed.output)
  assert.match(passed.output, /its checksum and the release approval's attestation match/u)
  for (const [why, certificate] of [
    [
      'impostor',
      {
        ...approved,
        subjectAlternativeName:
          'https://github.com/githubnext/projections/.github/workflows/release-approval.yml-impostor.yml@refs/tags/v1.2.3',
      },
    ],
    [
      'another-tag',
      {
        ...approved,
        subjectAlternativeName: 'https://github.com/githubnext/projections/.github/workflows/release-approval.yml@refs/tags/v1.2.2',
        sourceRepositoryRef: 'refs/tags/v1.2.2',
      },
    ],
    ['another-repository', {...approved, sourceRepositoryIdentifier: 42}],
    ['another-issuer', {...approved, issuer: 'https://example.com'}],
  ]) {
    const failed = await run(why, certificate)
    assert.equal(failed.code, 1, `${why}: ${failed.output}`)
    assert.match(failed.output, /Nothing was published/u, why)
  }
})

test('npm publishing, once configured, needs a protected npm environment', async t => {
  const {configured} = (await workflow('publish-npm.yml')).jobs
  assert.equal(configured.steps[0].env.METHOD, '${{ vars.NPM_PUBLISHING }}')
  // GitHub would create a missing environment unprotected, and npm's trusted publisher names no branch.
  assert.deepEqual(configured.permissions, {actions: 'read'})
  const protection = configured.steps[1]
  assert.equal(protection.if, "steps.check.outputs.ready == 'true'")
  assert.deepEqual(protection.env, {GH_TOKEN: '${{ github.token }}', ENVIRONMENT: 'npm', TAGS: 'v*.*.*'})
  await assertEnvironmentCheck(t, protection.run, 'npm')
})

test('every release attaches the Java SDK as a Maven repository, proved on Java 17 with its jars alone', async () => {
  const {steps, permissions} = (await workflow('release-proof.yml')).jobs['maven-package']
  assert.deepEqual(permissions, {contents: 'read'})
  const java = steps.find(step => step.uses?.startsWith('actions/setup-java@'))
  assert.deepEqual(java.with['java-version'].trim().split('\n'), ['17', '25'], "the SDK's floor, and a JDK that packs its Java 22 classes")
  const check = steps.find(step => step.name === 'Check the version')
  assert.match(check.env.TAG, /fromJson\(inputs\.plan\)\.announcement_tag/u)
  assert.match(check.run, /tools -- version \$\{tag:\+--tag "\$tag"\}/u)
  const pack = steps.find(step => step.name === 'Pack and prove the Maven repository').run
  assert.match(pack, /node packages\/extractors\/sdk-java\/scripts\/release-asset\.mjs release\n/u)
  assert.match(pack, /node packages\/extractors\/sdk-java\/scripts\/check-maven\.mjs --zip "release\/\$asset"/u)
  const upload = steps.at(-1)
  assert.equal(upload.with.name, 'artifacts-maven-package', 'announce publishes every artifacts-* artifact')
  assert.deepEqual(upload.with.path.trim().split('\n'), ['release/${{ env.ASSET }}', 'release/${{ env.ASSET }}.sha256'])
})

test('every release attaches the Swift SDK as a source archive, proved by an extractor built on it', async () => {
  const {steps, permissions} = (await workflow('release-proof.yml')).jobs['swift-package']
  assert.deepEqual(permissions, {contents: 'read'})
  assert.match(steps.find(step => step.name === 'Swift').run, /node tools\/scripts\/swift-toolchain\.mjs install/u)
  const check = steps.find(step => step.name === 'Check the version')
  assert.match(check.env.TAG, /fromJson\(inputs\.plan\)\.announcement_tag/u)
  assert.match(check.run, /tools -- version \$\{tag:\+--tag "\$tag"\}/u)
  const pack = steps.find(step => step.name === 'Pack and prove the source archive').run
  assert.match(pack, /node packages\/extractors\/sdk-swift\/scripts\/release-asset\.mjs release\n/u)
  assert.match(pack, /node packages\/extractors\/sdk-swift\/scripts\/check-package\.mjs --archive "release\/\$asset"/u)
  const upload = steps.at(-1)
  assert.equal(upload.with.name, 'artifacts-swift-package', 'announce publishes every artifacts-* artifact')
  assert.deepEqual(upload.with.path.trim().split('\n'), ['release/${{ env.ASSET }}', 'release/${{ env.ASSET }}.sha256'])
})

test("the Swift archive is the same bytes every time, one directory tar reads, its README's links at the release's tag", async () => {
  const swift = await import('../../extractors/sdk-swift/scripts/release-asset.mjs')
  const {packageName, releaseReadme, tarGz} = swift
  assert.equal(swift.assetName('0.13.0'), 'githubnext-projections-swift-0.13.0.tar.gz')
  const files = [
    {path: 'Package.swift', bytes: Buffer.from('// swift-tools-version: 6.4\n')},
    {path: 'Sources/ProjectionsExtractor/Empty.swift', bytes: Buffer.alloc(0)},
  ]
  const archive = tarGz(packageName, files)
  assert.deepEqual(archive, tarGz(packageName, files))
  const directory = await mkdtemp(path.join(tmpdir(), 'projections-swift-archive-'))
  try {
    await writeFile(path.join(directory, 'a.tar.gz'), archive)
    const listed = spawnSync('tar', ['-tzf', 'a.tar.gz'], {cwd: directory, encoding: 'utf8'})
    assert.equal(listed.status, 0, listed.stderr)
    assert.deepEqual(
      listed.stdout.trim().split(/\r?\n/u),
      files.map(file => `projections-swift/${file.path}`),
    )
  } finally {
    await rm(directory, {recursive: true, force: true})
  }
  const readme =
    '---\ndescription: x\n---\n\n# SDK\n\n[plan](../../../docs/a.md#b), [gaps](../../schemas/g.json), [x](https://x.test), [y](#y)\n'
  assert.equal(
    releaseReadme(readme, 'v0.13.0'),
    '# SDK\n\n[plan](https://github.com/githubnext/projections/blob/v0.13.0/docs/a.md#b), ' +
      '[gaps](https://github.com/githubnext/projections/blob/v0.13.0/packages/schemas/g.json), [x](https://x.test), [y](#y)\n',
  )
  assert.throws(() => releaseReadme('[out](../../../../elsewhere.md)', 'v0.13.0'), /outside the repository/u)
})

test('the Swift mirror is synced only once configured, from the attested release archive, and never moves a tag', async () => {
  const mirror = await workflow('sync-swift-mirror.yml')
  assert.deepEqual(mirror.permissions, {})
  assert.deepEqual(Object.keys(mirror.on).toSorted(), ['workflow_call', 'workflow_dispatch'])
  const {configured, sync} = mirror.jobs
  assert.equal(configured.steps[0].env.MIRROR, '${{ vars.SWIFT_MIRROR }}')
  assert.match(configured.steps[0].run, /::notice title=Swift mirror not synced::/u)
  assert.equal(sync.if, 'needs.configured.outputs.mirror')
  assert.equal(sync.environment, 'swift-mirror')
  assert.deepEqual(sync.concurrency, {group: 'sync-swift-mirror', 'cancel-in-progress': false, queue: 'max'}, 'no release loses its sync')
  assert.deepEqual(sync.permissions, {attestations: 'read', contents: 'read'})
  for (const step of sync.steps) {
    if (step.uses) assertLocked('sync-swift-mirror.yml', step.uses)
    if (step.run) assert.equal(step.run.includes('${{'), false, 'Expressions must enter through environment, not shell text')
  }
  assert.equal(
    sync.steps.some(step => step.uses?.startsWith('actions/checkout@')),
    false,
    'it syncs what the release attached, never a repack',
  )
  const verify = sync.steps.find(step => step.name === "Download and verify the release's archive").run
  assert.match(verify, /sha256sum --check --strict/u)
  assert.match(
    verify,
    /gh attestation verify "assets\/\$asset" --repo "\$REPOSITORY" \\\n\s+--signer-workflow "\$REPOSITORY\/\.github\/workflows\/release-approval\.yml"/u,
  )
  const push = sync.steps.find(step => step.name === 'Commit, tag and push')
  assert.equal(push.env.DEPLOY_KEY, '${{ secrets.SWIFT_MIRROR_DEPLOY_KEY }}')
  assert.match(push.run, /refspecs=\("\$commit:refs\/tags\/\$VERSION"\)/u, 'tagged with the version without its v')
  assert.match(push.run, /git push -q --atomic "\$remote" "\$\{refspecs\[@\]\}"/u)
  assert.doesNotMatch(push.run, /--force|\+refs/u, 'a version never moves')
})

test('every release attaches the PHP SDK as a Composer package archive, proved on PHP 8.3 with Composer', async () => {
  const {steps, permissions} = (await workflow('release-proof.yml')).jobs['php-package']
  assert.deepEqual(permissions, {contents: 'read'})
  const check = steps.find(step => step.name === 'Check the version')
  assert.match(check.env.TAG, /fromJson\(inputs\.plan\)\.announcement_tag/u)
  assert.match(check.run, /tools -- version \$\{tag:\+--tag "\$tag"\}/u)
  const pack = steps.find(step => step.name === 'Pack and prove the Composer package')
  assert.equal(pack.env.PROJECTIONS_REQUIRE_COMPOSER, '1', 'the proof installs it with Composer, never skipping that')
  assert.match(pack.run, /node packages\/extractors\/sdk-php\/scripts\/release-asset\.mjs release\n/u)
  assert.match(pack.run, /node packages\/extractors\/sdk-php\/scripts\/check-package\.mjs --zip "release\/\$asset"/u)
  const upload = steps.at(-1)
  assert.equal(upload.with.name, 'artifacts-php-package', 'announce publishes every artifacts-* artifact')
  assert.deepEqual(upload.with.path.trim().split('\n'), ['release/${{ env.ASSET }}', 'release/${{ env.ASSET }}.sha256'])
})

test('the Composer package proof refuses an archive whose entries could unpack elsewhere or be read wrong', async () => {
  const {entries} = await import('../../extractors/sdk-php/scripts/check-package.mjs')
  const {zip} = await import('../../extractors/sdk-php/scripts/release-asset.mjs')
  const archive = name => zip([[name, Buffer.from('<?php\n')]])
  assert.deepEqual([...entries(archive('src/A.php')).keys()], ['src/A.php'])
  for (const name of ['../outside.php', '/etc/passwd', 'src\\A.php', 'C:A.php', 'src//A.php', './A.php']) {
    assert.throws(() => entries(archive(name)), /isn't a path within the package/u, name)
  }
  const renamed = archive('src/A.php')
  renamed[30] = 'x'.charCodeAt(0)
  assert.throws(() => entries(renamed), /src\/A\.php's local header names xrc\/A\.php/u)
  const corrupted = archive('src/A.php')
  corrupted[30 + 'src/A.php'.length] ^= 1
  assert.throws(() => entries(corrupted), /src\/A\.php's bytes don't match its checksum/u)
  const shortened = archive('src/A.php')
  shortened.writeUInt32LE(0, shortened.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])) + 20)
  assert.throws(() => entries(shortened), /src\/A\.php is stored in 0 bytes, not its 6/u)
})

test('every release attaches the Elixir SDK as a Hex package, proved on Elixir 1.16 with Hex', async () => {
  const {steps, permissions} = (await workflow('release-proof.yml')).jobs['hex-package']
  assert.deepEqual(permissions, {contents: 'read'})
  const beam = steps.find(step => step.uses?.startsWith('erlef/setup-beam@'))
  assertLocked('release-proof.yml', beam.uses)
  assert.deepEqual(beam.with, {'otp-version': '25', 'elixir-version': '1.16'}, "the SDK's floor")
  assert.notEqual(beam.with['install-hex'], false, 'Hex unpacks the tarball')
  const check = steps.find(step => step.name === 'Check the version')
  assert.match(check.run, /tools -- version \$\{tag:\+--tag "\$tag"\}/u)
  const pack = steps.find(step => step.name === 'Pack and prove the Hex package')
  assert.equal(pack.env.CI, 'true', 'the proof requires Hex')
  assert.match(pack.run, /node packages\/extractors\/sdk-elixir\/scripts\/release-asset\.mjs release\n/u)
  assert.match(pack.run, /node packages\/extractors\/sdk-elixir\/scripts\/check-hex\.mjs --tar "release\/\$asset"/u)
  const upload = steps.at(-1)
  assert.equal(upload.with.name, 'artifacts-hex-package', 'announce publishes every artifacts-* artifact')
  assert.deepEqual(upload.with.path.trim().split('\n'), ['release/${{ env.ASSET }}', 'release/${{ env.ASSET }}.sha256'])
})

test("the Hex package is the same bytes every time, in Hex's format, with mix.exs's files", async () => {
  const {packageFiles, packageTarball, sdkVersion} = await import('../../extractors/sdk-elixir/scripts/release-asset.mjs')
  const {metadataProblems} = await import('../../extractors/sdk-elixir/scripts/check-hex.mjs')
  const tarball = packageTarball('1.2.3')
  assert.deepEqual(packageTarball('1.2.3'), tarball)
  const entries = []
  for (let at = 0; tarball[at];) {
    const name = tarball.toString('utf8', at, at + 100).replace(/\0.*$/su, '')
    const size = Number.parseInt(tarball.toString('ascii', at + 124, at + 135), 8)
    assert.equal(tarball.toString('ascii', at + 136, at + 147), '07033241600', `${name}: 2000-01-01`)
    entries.push([name, tarball.subarray(at + 512, at + 512 + size)])
    at += 512 + Math.ceil(size / 512) * 512
  }
  assert.deepEqual(
    entries.map(([name]) => name),
    ['VERSION', 'CHECKSUM', 'metadata.config', 'contents.tar.gz'],
  )
  const [version, checksum, config, contents] = entries.map(([, bytes]) => bytes)
  assert.equal(String(version), '3')
  assert.equal(
    String(checksum),
    createHash('sha256')
      .update(Buffer.concat([version, config, contents]))
      .digest('hex')
      .toUpperCase(),
  )
  assert.deepEqual([...contents.subarray(4, 10)], [0, 0, 0, 0, 2, 0], 'no gzip time, and OS 0')
  assert.match(String(config), /^\{<<"version">>,<<"1\.2\.3">>\}\.$/mu)
  assert.match(String(config), /^\{<<"requirements">>,\[\]\}\.$/mu, 'it depends on nothing')
  const files = packageFiles()
  assert.ok(files.includes('lib/projections/extractor.ex') && files.includes('LICENSE') && files.includes('mix.exs'))
  assert.ok(!files.some(file => /^(?:test|conformance|scripts)\//u.test(file)), 'the tests, driver and scripts never ship')
  const said = (lines, held = files) => [...lines, ...held.map(file => `file ${file}`), 'hex yes'].join('\n')
  const good = ['name githubnext_projections', 'app githubnext_projections', `version ${sdkVersion()}`, 'requirements 0']
  assert.deepEqual(metadataProblems(said(good), sdkVersion()), [])
  assert.deepEqual(metadataProblems(said(good), '9.9.9'), [`The package's version is ${sdkVersion()}, not 9.9.9`])
  assert.match(metadataProblems(said(good, files.slice(1)), sdkVersion())[0], /^The package holds /u)
  assert.match(metadataProblems(said([...good.slice(0, 3), 'requirements 1']), sdkVersion())[0], /requirements is 1, not 0/u)
})

test('Hex publishing is inert until configured, needs a protected environment, and publishes only the attested release asset', async t => {
  const hex = await workflow('publish-hex.yml')
  assert.deepEqual(hex.permissions, {})
  assert.deepEqual(Object.keys(hex.on).toSorted(), ['workflow_call', 'workflow_dispatch'])
  const {configured, dispatch, publish} = hex.jobs
  assert.equal(configured.steps[0].env.METHOD, '${{ vars.HEX_PUBLISHING }}')
  assert.deepEqual(configured.permissions, {actions: 'read'})
  const protection = configured.steps[1]
  assert.equal(protection.if, "steps.check.outputs.ready == 'true'")
  assert.deepEqual(protection.env, {GH_TOKEN: '${{ github.token }}', ENVIRONMENT: 'hex', TAGS: 'v*.*.*'})
  await assertEnvironmentCheck(t, protection.run, 'hex')
  assert.match(configured.steps[0].run, /^\s+trusted \| key\) echo ready=true/mu, 'workload identity, or a key for the first release')
  // hex.pm's workload identity names one workflow file, so the release dispatches this one rather than calling it.
  assert.match(dispatch.if, /needs\.configured\.outputs\.ready == 'true' && inputs\.plan != ''/u)
  assert.match(dispatch.steps[0].run, /gh workflow run publish-hex\.yml --repo "\$REPOSITORY" --ref "\$TAG" -f tag="\$TAG"/u)
  assert.match(publish.if, /needs\.configured\.outputs\.ready == 'true' && inputs\.tag != ''/u)
  assert.equal(publish.environment, 'hex')
  assert.deepEqual(publish.permissions, {contents: 'read', attestations: 'read', 'id-token': 'write'})
  for (const step of publish.steps) {
    assert.equal(step.uses, undefined, 'no action runs where the job can mint a Hex token')
    if (step.run) assert.equal(step.run.includes('${{'), false, 'Expressions must enter through environment, not shell text')
  }
  const names = publish.steps.map(step => step.name ?? step.id)
  assert.ok(names.indexOf("Download and verify the release's package") < names.indexOf('Publish'))
  assert.equal(
    publish.steps.findIndex(step => step.env?.HEX_API_KEY),
    names.indexOf('Publish'),
    'only the publish step sees the key',
  )
})

test("Hex publishing verifies the attestation exactly, and publishes a version once, with the release's bytes", async t => {
  const steps = (await workflow('publish-hex.yml')).jobs.publish.steps
  const verify = steps.find(step => step.name === "Download and verify the release's package").run
  const publish = steps.find(step => step.name === 'Publish').run
  const directory = await mkdtemp(path.join(tmpdir(), 'projections-publish-hex-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const bin = path.join(directory, 'bin')
  await mkdir(bin)
  // A fake gh: `release download` writes the tarball with its .sha256; `attestation verify` reports CERTIFICATE.
  await writeFile(
    path.join(bin, 'gh'),
    `#!/usr/bin/env node
const {createHash} = require('node:crypto')
const {mkdirSync, writeFileSync} = require('node:fs')
const args = process.argv.slice(2)
if (args[0] === 'release') {
  const dir = args[args.indexOf('--dir') + 1]
  const name = 'githubnext_projections-1.2.3.tar'
  mkdirSync(dir, {recursive: true})
  writeFileSync(dir + '/' + name, 'package')
  writeFileSync(dir + '/' + name + '.sha256', createHash('sha256').update('package').digest('hex') + '  ' + name + '\\n')
} else {
  process.stdout.write(JSON.stringify([{verificationResult: {signature: {certificate: JSON.parse(process.env.CERTIFICATE)}}}]))
}
`,
  )
  // A fake curl for GitHub's OIDC endpoint and hex.pm, which logs each request to ./calls: a release's GET answers
  // EXISTING (a status and checksum), the audience AUDIENCE, the token exchange EXCHANGE, and a publish PUBLISHED.
  await writeFile(
    path.join(bin, 'curl'),
    `#!/usr/bin/env node
const {appendFileSync, writeFileSync} = require('node:fs')
const args = process.argv.slice(2)
const url = args.find(arg => /^https:/.test(arg))
const output = args.includes('-o') ? args[args.indexOf('-o') + 1] : undefined
const header = name => args.find(arg => arg.toLowerCase().startsWith(name + ': '))
const data = args.flatMap((arg, at) => (args[at - 1] === '--data-urlencode' ? [arg] : []))
appendFileSync('calls', JSON.stringify({url, authorization: header('authorization'), data, file: args.find(arg => arg.startsWith('@'))}) + '\\n')
const write = body => (output ? writeFileSync(output, body) : process.stdout.write(body))
if (url.includes('/releases/')) {
  const [status, checksum] = process.env.EXISTING.split(' ')
  write(JSON.stringify(checksum ? {checksum} : {}))
  process.stdout.write(status)
} else if (url.endsWith('/oidc/audience')) write(JSON.stringify({audience: process.env.AUDIENCE}))
else if (url.startsWith('https://oidc.example/')) write(JSON.stringify({value: 'oidc-jwt'}))
else if (url.endsWith('/oauth/token')) write(process.env.EXCHANGE)
else if (url.endsWith('/oauth/revoke')) write('')
else {
  write(process.env.PUBLISHED)
  process.stdout.write(process.env.PUBLISH_STATUS)
}
`,
  )
  await chmod(path.join(bin, 'gh'), 0o755)
  await chmod(path.join(bin, 'curl'), 0o755)
  const approved = {
    issuer: 'https://token.actions.githubusercontent.com',
    subjectAlternativeName: 'https://github.com/githubnext/projections/.github/workflows/release-approval.yml@refs/tags/v1.2.3',
    sourceRepositoryRef: 'refs/tags/v1.2.3',
    sourceRepositoryIdentifier: 1457238537,
  }
  const published = JSON.stringify({html_url: 'https://hex.pm/packages/githubnext_projections/1.2.3'})
  const run = async (name, options = {}) => {
    const cwd = path.join(directory, name)
    await mkdir(cwd)
    const env = {
      ...process.env,
      PATH: `${bin}${path.delimiter}${process.env.PATH}`,
      GH_TOKEN: 'token',
      TAG: 'v1.2.3',
      VERSION: '1.2.3',
      REPOSITORY: 'githubnext/projections',
      REPOSITORY_ID: '1457238537',
      CERTIFICATE: JSON.stringify(options.certificate ?? approved),
      GITHUB_ENV: path.join(cwd, 'github-env'),
      ACTIONS_ID_TOKEN_REQUEST_URL: 'https://oidc.example/token?for=job',
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'request-token',
      METHOD: 'trusted',
      HEX_API_KEY: '',
      EXISTING: '404',
      AUDIENCE: 'hexpm',
      EXCHANGE: JSON.stringify({access_token: 'hex-token', token_type: 'bearer'}),
      PUBLISHED: published,
      PUBLISH_STATUS: '201',
      ...options.env,
    }
    const verified = spawnSync('bash', ['-c', verify], {cwd, encoding: 'utf8', env})
    const result =
      verified.status === 0
        ? spawnSync('bash', ['-c', publish], {cwd, encoding: 'utf8', env: {...env, PACKAGE: 'package/githubnext_projections-1.2.3.tar'}})
        : verified
    const calls = (await readFile(path.join(cwd, 'calls'), 'utf8').catch(() => ''))
      .split('\n')
      .filter(Boolean)
      .map(line => JSON.parse(line))
    const posts = calls.filter(call => call.url?.includes('/publish'))
    return {code: result.status, output: verified.stdout + verified.stderr + result.stdout + result.stderr, calls, posts}
  }
  const checksum = createHash('sha256').update('package').digest('hex')
  const publishUrl = 'https://hex.pm/api/publish?replace=false'

  const trusted = await run('trusted')
  assert.equal(trusted.code, 0, trusted.output)
  assert.match(trusted.output, /Published githubnext_projections 1\.2\.3 to hex\.pm/u)
  const exchange = trusted.calls.find(call => call.url === 'https://hex.pm/api/oauth/token')
  assert.deepEqual(exchange.data, [
    'grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer',
    'assertion=oidc-jwt',
    'scope=package:hexpm/githubnext_projections',
  ])
  assert.ok(
    trusted.calls.some(call => call.url === 'https://oidc.example/token?for=job&audience=hexpm'),
    'its own audience',
  )
  assert.deepEqual(trusted.posts, [
    {url: publishUrl, authorization: 'Authorization: Bearer hex-token', data: [], file: '@package/githubnext_projections-1.2.3.tar'},
  ])
  assert.ok(
    trusted.calls.some(call => call.url === 'https://hex.pm/api/oauth/revoke'),
    'the token is revoked once used',
  )

  const key = await run('key', {env: {METHOD: 'key', HEX_API_KEY: 'hex-key'}})
  assert.equal(key.code, 0, key.output)
  assert.deepEqual(
    key.posts.map(call => call.authorization),
    ['Authorization: hex-key'],
  )
  assert.equal(
    key.calls.some(call => call.url.includes('oauth') || call.url.includes('oidc')),
    false,
    'a key needs no token',
  )

  const staged = await run('staged', {
    env: {
      PUBLISHED: JSON.stringify({status: 'staged', expires_at: '2026-12-31T00:00:00Z', html_url: 'https://hex.pm/dashboard/staged/1'}),
    },
  })
  assert.equal(staged.code, 0, staged.output)
  assert.match(staged.output, /awaits an owner's approval on hex\.pm until 2026-12-31T00:00:00Z: https:\/\/hex\.pm\/dashboard\/staged\/1/u)
  assert.doesNotMatch(staged.output, /Published/u, 'a staged release is not published yet')

  const again = await run('again', {env: {EXISTING: `200 ${checksum}`}})
  assert.equal(again.code, 0, again.output)
  assert.deepEqual(again.posts, [], 'a version already on hex.pm is left as it is')
  assert.equal(
    again.calls.some(call => call.url.includes('oauth')),
    false,
    'and no token is minted for it',
  )

  for (const [why, options] of [
    ['other bytes on hex.pm', {env: {EXISTING: `200 ${'0'.repeat(64)}`}}],
    ['hex.pm unreachable', {env: {EXISTING: '503'}}],
    ['another audience', {env: {AUDIENCE: 'registry.example'}}],
    ['no workload identity', {env: {EXCHANGE: JSON.stringify({error: 'access_denied'})}}],
    ['no key', {env: {METHOD: 'key'}}],
    ['refused', {env: {PUBLISH_STATUS: '422', PUBLISHED: JSON.stringify({errors: {version: 'invalid'}})}}],
    ['another tag', {certificate: {...approved, sourceRepositoryRef: 'refs/tags/v1.2.2'}}],
    [
      'another workflow',
      {certificate: {...approved, subjectAlternativeName: approved.subjectAlternativeName.replace('approval', 'proof')}},
    ],
  ]) {
    const failed = await run(why.replaceAll(' ', '-'), options)
    assert.equal(failed.code, 1, `${why}: ${failed.output}`)
    assert.match(failed.output, /Nothing was published/u, why)
    if (why !== 'refused') assert.deepEqual(failed.posts, [], why)
  }
  const audience = await run('audience-checked', {env: {AUDIENCE: 'registry.example'}})
  assert.equal(
    audience.calls.some(call => call.url.startsWith('https://oidc.example/')),
    false,
    'no OIDC token for an audience the server chose',
  )
})

test('every release attaches the Python distributions, built twice alike and proved on Python 3.9 by extractors installed from the wheels', async () => {
  const {steps, permissions} = (await workflow('release-proof.yml')).jobs['python-dists']
  assert.deepEqual(permissions, {contents: 'read'})
  const python = steps.find(step => step.uses?.startsWith('actions/setup-python@'))
  assertLocked('release-proof.yml', python.uses)
  assert.deepEqual(python.with, {'python-version': '3.9'}, "the SDK's floor")
  const check = steps.find(step => step.name === 'Check the version')
  assert.match(check.run, /tools -- version \$\{tag:\+--tag "\$tag"\}/u)
  const build = steps.find(step => step.name === 'Build and prove the Python distributions')
  assert.equal(build.env.PYTHON, 'python', "setup-python's Python builds")
  assert.match(build.run, /node packages\/extractors\/sdk-python\/scripts\/release-asset\.mjs release\n/u)
  assert.match(build.run, /node packages\/extractors\/sdk-python\/scripts\/check-dists\.mjs --dir release/u)
  const upload = steps.at(-1)
  assert.equal(upload.with.name, 'artifacts-python-dists', 'announce publishes every artifact-* artifact')
  assert.deepEqual(upload.with.path.trim().split('\n'), [
    'release/*.whl',
    'release/*.whl.sha256',
    'release/*.tar.gz',
    'release/*.tar.gz.sha256',
  ])
  const proof = await workflow('release-proof.yml')
  assert.equal(proof.env.PIP_INDEX_URL, 'https://packagefeedproxy.microsoft.io/pypi/simple/', 'build and setuptools come through the proxy')
})

test('the Python distributions are named as PEP 440 spells the release, and the proof refuses one that drifts', async () => {
  const {assetNames, distributions, pep440} = await import('../../extractors/sdk-python/scripts/release-asset.mjs')
  const {distributionProblems} = await import('../../extractors/sdk-python/scripts/check-dists.mjs')
  assert.deepEqual(
    distributions.map(({name}) => name),
    ['githubnext-projections', 'githubnext-projections-django', 'githubnext-projections-python'],
    'the SDK first: the libraries depend on it',
  )
  assert.equal(pep440('1.2.3'), '1.2.3')
  assert.equal(pep440('0.7.0-rc.4'), '0.7.0rc4')
  assert.equal(pep440('0.2.0-beta.1'), '0.2.0b1')
  assert.equal(pep440('0.2.0-alpha.2'), '0.2.0a2')
  assert.throws(() => pep440('0.2.0-nightly.1'), /no PEP 440 spelling/u)
  assert.throws(() => pep440('0.2.0-rc'), /no PEP 440 spelling/u)
  assert.deepEqual(assetNames(distributions[1], '0.7.0-rc.4'), {
    wheel: 'githubnext_projections_django-0.7.0rc4-py3-none-any.whl',
    sdist: 'githubnext_projections_django-0.7.0rc4.tar.gz',
  })

  const [, django] = distributions
  const files = ['projections_django/__init__.py', 'projections_django/schema/helper/requirements.txt']
  const stem = 'githubnext_projections_django-1.2.3'
  const fact = names => ({
    names,
    name: 'githubnext-projections-django',
    version: '1.2.3',
    requiresPython: '>=3.9',
    license: 'MIT',
    requires: ['githubnext-projections==1.2.3'],
  })
  const good = {
    [`${stem}-py3-none-any.whl`]: fact([...files, `${stem}.dist-info/METADATA`, `${stem}.dist-info/licenses/LICENSE`]),
    [`${stem}.tar.gz`]: fact([...files, 'LICENSE', 'pyproject.toml', 'PKG-INFO'].map(file => `${stem}/${file}`)),
  }
  assert.deepEqual(distributionProblems(django, good, '1.2.3', files), [])
  const drift = (file, change) => ({...good, [file]: {...good[file], ...change}})
  const wheel = `${stem}-py3-none-any.whl`
  const sdist = `${stem}.tar.gz`
  assert.deepEqual(distributionProblems(django, drift(wheel, {version: '1.2.2'}), '1.2.3', files), [
    `${wheel}: version is "1.2.2", not "1.2.3"`,
  ])
  assert.deepEqual(distributionProblems(django, drift(wheel, {requires: ['githubnext-projections']}), '1.2.3', files), [
    `${wheel}: it requires ["githubnext-projections"], not ["githubnext-projections==1.2.3"]`,
  ])
  assert.deepEqual(distributionProblems(django, drift(wheel, {names: [...good[wheel].names, 'tests/test_schema.py']}), '1.2.3', files), [
    `${wheel} holds tests/test_schema.py, which isn't projections_django's`,
  ])
  assert.deepEqual(distributionProblems(django, drift(wheel, {names: good[wheel].names.slice(1)}), '1.2.3', files), [
    `${wheel} lacks projections_django/__init__.py`,
  ])
  assert.deepEqual(
    distributionProblems(django, drift(wheel, {names: good[wheel].names.filter(name => !name.endsWith('LICENSE'))}), '1.2.3', files),
    [`${wheel} lacks its license`],
  )
  assert.deepEqual(
    distributionProblems(
      django,
      drift(sdist, {names: [...good[sdist].names, `${stem}/projections_django/__pycache__/__init__.cpython-39.pyc`]}),
      '1.2.3',
      files,
    ),
    [`${sdist} holds ${stem}/projections_django/__pycache__/__init__.cpython-39.pyc, which no checkout has`],
  )
  assert.deepEqual(distributionProblems(django, {[wheel]: good[wheel]}, '1.2.3', files), [`${sdist} is missing`])
  assert.deepEqual(
    distributionProblems(distributions[0], {}, '1.2.3', []).length,
    2,
    'the SDK requires nothing, but its files must be there',
  )
})

test('the Python distributions are built from the files Git tracks, less any deleted but not yet staged', async t => {
  const {trackedFiles} = await import('../../extractors/sdk-python/scripts/release-asset.mjs')
  const repository = await mkdtemp(path.join(tmpdir(), 'projections-python-tracked-'))
  t.after(() => rm(repository, {recursive: true, force: true}))
  await mkdir(path.join(repository, 'dist/pkg'), {recursive: true})
  for (const file of ['pyproject.toml', 'pkg/__init__.py', 'pkg/unused.py', 'untracked.py']) {
    await writeFile(path.join(repository, 'dist', file), '')
  }
  const git = (...args) => spawnSync('git', args, {cwd: repository, encoding: 'utf8'})
  git('init', '-q')
  git('add', 'dist/pyproject.toml', 'dist/pkg')
  await rm(path.join(repository, 'dist/pkg/unused.py'))
  assert.deepEqual(trackedFiles('dist', repository), ['pkg/__init__.py', 'pyproject.toml'])
})

test('PyPI publishing is inert until configured, needs a protected environment, and publishes only the attested release assets', async t => {
  const pypi = await workflow('publish-pypi.yml')
  assert.deepEqual(pypi.permissions, {})
  assert.deepEqual(Object.keys(pypi.on).toSorted(), ['workflow_call', 'workflow_dispatch'])
  const {configured, dispatch, publish} = pypi.jobs
  assert.equal(configured.steps[0].env.METHOD, '${{ vars.PYPI_PUBLISHING }}')
  assert.deepEqual(configured.permissions, {actions: 'read'})
  assert.match(configured.steps[0].run, /^\s+trusted\) echo ready=true/mu, 'trusted publishing alone')
  const protection = configured.steps[1]
  assert.equal(protection.if, "steps.check.outputs.ready == 'true'")
  assert.deepEqual(protection.env, {GH_TOKEN: '${{ github.token }}', ENVIRONMENT: 'pypi', TAGS: 'v*.*.*'})
  await assertEnvironmentCheck(t, protection.run, 'pypi')
  // PyPI's trusted publishers name one workflow file, so the release dispatches this one rather than calling it.
  assert.match(dispatch.if, /needs\.configured\.outputs\.ready == 'true' && inputs\.plan != ''/u)
  assert.match(dispatch.steps[0].run, /gh workflow run publish-pypi\.yml --repo "\$REPOSITORY" --ref "\$TAG" -f tag="\$TAG"/u)
  assert.match(publish.if, /needs\.configured\.outputs\.ready == 'true' && inputs\.tag != ''/u)
  assert.equal(publish.environment, 'pypi')
  assert.deepEqual(publish.permissions, {contents: 'read', attestations: 'read', 'id-token': 'write'})
  assert.equal(publish.env.PIP_INDEX_URL, 'https://packagefeedproxy.microsoft.io/pypi/simple/', 'twine comes through the proxy')
  for (const step of publish.steps) {
    assert.equal(step.uses, undefined, 'no action runs where the job can mint a PyPI token')
    if (step.run) assert.equal(step.run.includes('${{'), false, 'Expressions must enter through environment, not shell text')
  }
  const names = publish.steps.map(step => step.name ?? step.id)
  assert.deepEqual(names, [
    'release',
    "Download and verify the release's distributions",
    'Install twine',
    'Publish with trusted publishing',
  ])

  const release = publish.steps[0].run
  const directory = await mkdtemp(path.join(tmpdir(), 'projections-pypi-release-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const spell = tag => {
    const output = path.join(directory, `${tag}.out`)
    const result = spawnSync('bash', ['-c', release], {encoding: 'utf8', env: {...process.env, TAG: tag, GITHUB_OUTPUT: output}})
    return result.status === 0 ? readFileSync(output, 'utf8') : `failed: ${result.stdout}`
  }
  assert.equal(spell('v1.2.3'), 'tag=v1.2.3\nversion=1.2.3\n')
  assert.equal(spell('v0.7.0-rc.4'), 'tag=v0.7.0-rc.4\nversion=0.7.0rc4\n', "as PEP 440 spells it, as release-asset.mjs's pep440 does")
  assert.equal(spell('v0.2.0-beta.1'), 'tag=v0.2.0-beta.1\nversion=0.2.0b1\n')
  assert.match(spell('v0.2.0-nightly.1'), /^failed: .*No PEP 440 version/u)
  assert.match(spell('main'), /^failed: .*Not a release tag/u)
})

test("PyPI publishing verifies every attestation exactly, and uploads each file once, with the release's bytes", async t => {
  const steps = (await workflow('publish-pypi.yml')).jobs.publish.steps
  const verify = steps.find(step => step.name === "Download and verify the release's distributions").run
  const publish = steps.find(step => step.name === 'Publish with trusted publishing').run
  const directory = await mkdtemp(path.join(tmpdir(), 'projections-publish-pypi-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const bin = path.join(directory, 'bin')
  await mkdir(bin)
  const files = ['githubnext_projections', 'githubnext_projections_django', 'githubnext_projections_python'].flatMap(stem => [
    `${stem}-1.2.3-py3-none-any.whl`,
    `${stem}-1.2.3.tar.gz`,
  ])
  const digest = name => createHash('sha256').update(name).digest('hex')
  // A fake gh: `release download` writes each distribution (its name its bytes) with its .sha256, but MISSING;
  // `attestation verify` reports CERTIFICATE.
  await writeFile(
    path.join(bin, 'gh'),
    `#!/usr/bin/env node
const {createHash} = require('node:crypto')
const {mkdirSync, writeFileSync} = require('node:fs')
const args = process.argv.slice(2)
if (args[0] === 'release') {
  const dir = args[args.indexOf('--dir') + 1]
  mkdirSync(dir, {recursive: true})
  const names = args.flatMap((arg, at) => (args[at - 1] === '--pattern' && !arg.endsWith('.sha256') ? [arg] : []))
  for (const name of names.filter(name => name !== process.env.MISSING)) {
    writeFileSync(dir + '/' + name, name)
    writeFileSync(dir + '/' + name + '.sha256', createHash('sha256').update(name).digest('hex') + '  ' + name + '\\n')
  }
} else {
  process.stdout.write(JSON.stringify([{verificationResult: {signature: {certificate: JSON.parse(process.env.CERTIFICATE)}}}]))
}
`,
  )
  // A fake curl for PyPI and GitHub's OIDC endpoint, which logs each request to ./calls: a release's JSON answers
  // EXISTING[project] (a status and its files' digests), the audience AUDIENCE, an OIDC request a token numbered by the
  // count of calls, and the token exchange MINTED, or a token named after the OIDC token it was given.
  await writeFile(
    path.join(bin, 'curl'),
    `#!/usr/bin/env node
const {appendFileSync, readFileSync, writeFileSync} = require('node:fs')
const args = process.argv.slice(2)
const url = args.find(arg => /^https:/.test(arg))
const output = args.includes('-o') ? args[args.indexOf('-o') + 1] : undefined
const data = args.includes('--data') ? readFileSync(0, 'utf8') : undefined
const calls = (() => { try { return readFileSync('calls', 'utf8').split('\\n').length } catch { return 1 } })()
appendFileSync('calls', JSON.stringify({url, data}) + '\\n')
const write = body => (output ? writeFileSync(output, body) : process.stdout.write(body))
const project = /pypi\\.org\\/pypi\\/([^/]+)\\//.exec(url)?.[1]
if (project) {
  const [status, digests] = JSON.parse(process.env.EXISTING)[project] ?? [404, {}]
  write(JSON.stringify({urls: Object.entries(digests).map(([filename, sha256]) => ({filename, digests: {sha256}}))}))
  process.stdout.write(String(status))
} else if (url.endsWith('/_/oidc/audience')) write(JSON.stringify({audience: process.env.AUDIENCE}))
else if (url.startsWith('https://oidc.example/')) write(JSON.stringify({value: 'oidc-' + calls}))
else if (url.endsWith('/_/oidc/mint-token')) write(process.env.MINTED || JSON.stringify({success: true, token: 'pypi-for-' + JSON.parse(data).token}))
`,
  )
  // A fake twine, run as "$TWINE" -m twine upload …: logs the file and the token it was given, and exits TWINE_STATUS.
  await writeFile(
    path.join(bin, 'twine-python'),
    `#!/usr/bin/env node
const {appendFileSync} = require('node:fs')
appendFileSync('uploads', JSON.stringify({args: process.argv.slice(2), user: process.env.TWINE_USERNAME, token: process.env.TWINE_PASSWORD}) + '\\n')
process.exit(Number(process.env.TWINE_STATUS || 0))
`,
  )
  for (const name of ['gh', 'curl', 'twine-python']) await chmod(path.join(bin, name), 0o755)
  const approved = {
    issuer: 'https://token.actions.githubusercontent.com',
    subjectAlternativeName: 'https://github.com/githubnext/projections/.github/workflows/release-approval.yml@refs/tags/v1.2.3',
    sourceRepositoryRef: 'refs/tags/v1.2.3',
    sourceRepositoryIdentifier: 1457238537,
  }
  const lines = async (file, cwd) =>
    (await readFile(path.join(cwd, file), 'utf8').catch(() => ''))
      .split('\n')
      .filter(Boolean)
      .map(line => JSON.parse(line))
  const run = async (name, options = {}) => {
    const cwd = path.join(directory, name)
    await mkdir(cwd)
    const env = {
      ...process.env,
      PATH: `${bin}${path.delimiter}${process.env.PATH}`,
      GH_TOKEN: 'token',
      TAG: 'v1.2.3',
      VERSION: '1.2.3',
      REPOSITORY: 'githubnext/projections',
      REPOSITORY_ID: '1457238537',
      CERTIFICATE: JSON.stringify(options.certificate ?? approved),
      TWINE: path.join(bin, 'twine-python'),
      ACTIONS_ID_TOKEN_REQUEST_URL: 'https://oidc.example/token?for=job',
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'request-token',
      EXISTING: '{}',
      AUDIENCE: 'pypi',
      MISSING: '',
      MINTED: '',
      TWINE_STATUS: '0',
      ...options.env,
    }
    const verified = spawnSync('bash', ['-c', verify], {cwd, encoding: 'utf8', env})
    const result = verified.status === 0 ? spawnSync('bash', ['-c', publish], {cwd, encoding: 'utf8', env}) : verified
    const calls = await lines('calls', cwd)
    return {
      code: result.status,
      output: verified.stdout + verified.stderr + (result === verified ? '' : result.stdout + result.stderr),
      calls,
      mints: calls.filter(call => call.url.endsWith('/mint-token')).map(call => JSON.parse(call.data).token),
      uploads: await lines('uploads', cwd),
    }
  }

  const fresh = await run('fresh')
  assert.equal(fresh.code, 0, fresh.output)
  assert.ok(
    fresh.calls.some(call => call.url === 'https://oidc.example/token?for=job&audience=pypi'),
    'its own audience',
  )
  assert.equal(fresh.mints.length, 3, 'a token for each project, each from an OIDC token of its own')
  assert.equal(new Set(fresh.mints).size, 3)
  assert.deepEqual(
    fresh.uploads.map(upload => upload.args.at(-1)),
    files.map(file => `dist/${file}`),
    'every file, the SDK first',
  )
  for (const [at, upload] of fresh.uploads.entries()) {
    assert.deepEqual(upload.args.slice(0, 3), ['-m', 'twine', 'upload'])
    assert.equal(upload.args[upload.args.indexOf('--repository-url') + 1], 'https://upload.pypi.org/legacy/')
    assert.equal(upload.user, '__token__')
    assert.equal(upload.token, `pypi-for-${fresh.mints[Math.floor(at / 2)]}`, "its project's token, minted before its upload")
  }

  const everything = Object.fromEntries(
    ['githubnext-projections', 'githubnext-projections-django', 'githubnext-projections-python'].map((project, at) => [
      project,
      [200, Object.fromEntries(files.slice(at * 2, at * 2 + 2).map(file => [file, digest(file)]))],
    ]),
  )
  const again = await run('again', {env: {EXISTING: JSON.stringify(everything)}})
  assert.equal(again.code, 0, again.output)
  assert.deepEqual(again.uploads, [], 'files already on PyPI are left as they are')
  assert.deepEqual(again.mints, [], 'and no token is minted for them')

  const partial = await run('partial', {
    env: {EXISTING: JSON.stringify({'githubnext-projections': [200, {[files[0]]: digest(files[0])}]})},
  })
  assert.equal(partial.code, 0, partial.output)
  assert.deepEqual(
    partial.uploads.map(upload => upload.args.at(-1)),
    files.slice(1).map(file => `dist/${file}`),
    "only what PyPI hasn't",
  )
  assert.equal(partial.mints.length, 3, "a token for each project with a file PyPI hasn't")

  for (const [why, options] of [
    ['other bytes on PyPI', {env: {EXISTING: JSON.stringify({'githubnext-projections': [200, {[files[0]]: '0'.repeat(64)}]})}}],
    ['PyPI unreachable', {env: {EXISTING: JSON.stringify({'githubnext-projections': [503, {}]})}}],
    ['another audience', {env: {AUDIENCE: 'registry.example'}}],
    ['no trusted publisher', {env: {MINTED: JSON.stringify({message: 'Token request failed', errors: [{code: 'invalid-publisher'}]})}}],
    ['refused', {env: {TWINE_STATUS: '1'}}],
    ['a missing distribution', {env: {MISSING: files[3]}}],
    ['another tag', {certificate: {...approved, sourceRepositoryRef: 'refs/tags/v1.2.2'}}],
    [
      'another workflow',
      {certificate: {...approved, subjectAlternativeName: approved.subjectAlternativeName.replace('approval', 'proof')}},
    ],
  ]) {
    const failed = await run(why.replaceAll(' ', '-'), options)
    assert.equal(failed.code, 1, `${why}: ${failed.output}`)
    assert.match(failed.output, /Nothing (?:more )?was published/u, why)
    if (why === 'refused') {
      assert.equal(failed.uploads.length, 1, 'it stops at the first file PyPI refuses')
      assert.match(failed.output, /add its pending trusted publisher/u, 'saying how the first release creates the projects')
    } else assert.deepEqual(failed.uploads, [], why)
  }
  const audience = await run('audience-checked', {env: {AUDIENCE: 'registry.example'}})
  assert.equal(
    audience.calls.some(call => call.url.startsWith('https://oidc.example/')),
    false,
    'no OIDC token for an audience the server chose',
  )
})

test('every release attaches the Ruby SDK as a gem, built and proved on Ruby 3.3, its floor', async () => {
  const {steps, permissions} = (await workflow('release-proof.yml')).jobs['gem-package']
  assert.deepEqual(permissions, {contents: 'read'})
  assert.equal(steps.find(step => step.uses?.startsWith('ruby/setup-ruby@')).with['ruby-version'], '3.3', "the SDK's floor")
  const check = steps.find(step => step.name === 'Check the version')
  assert.match(check.env.TAG, /fromJson\(inputs\.plan\)\.announcement_tag/u)
  assert.match(check.run, /tools -- version \$\{tag:\+--tag "\$tag"\}/u)
  const build = steps.find(step => step.name === 'Build and prove the gem').run
  assert.match(build, /node packages\/extractors\/sdk-ruby\/scripts\/release-asset\.mjs release\n/u)
  assert.match(build, /node packages\/extractors\/sdk-ruby\/scripts\/check-gem\.mjs --gem "release\/\$asset"/u)
  const upload = steps.at(-1)
  assert.equal(upload.with.name, 'artifacts-gem-package', 'announce publishes every artifacts-* artifact')
  assert.deepEqual(upload.with.path.trim().split('\n'), ['release/${{ env.ASSET }}', 'release/${{ env.ASSET }}.sha256'])
})

test('rubygems.org publishing is inert until configured, needs a protected environment, and publishes only the attested gem', async t => {
  const rubygems = await workflow('publish-rubygems.yml')
  assert.deepEqual(rubygems.permissions, {})
  assert.deepEqual(Object.keys(rubygems.on).toSorted(), ['workflow_call', 'workflow_dispatch'])
  const {configured, dispatch, publish} = rubygems.jobs
  assert.equal(configured.steps[0].env.METHOD, '${{ vars.RUBYGEMS_PUBLISHING }}')
  assert.match(configured.steps[0].run, /^\s+trusted\)$/mu, 'trusted publishing is the only method')
  assert.equal(configured.steps[0].env.OWNER, '${{ vars.RUBYGEMS_OWNER }}')
  assert.match(configured.steps[0].run, /if \[ -z "\$OWNER" \]; then\n.*\n\s+exit 1/u, 'no owner, no publish')
  assert.deepEqual(configured.permissions, {actions: 'read'})
  const protection = configured.steps[1]
  assert.equal(protection.if, "steps.check.outputs.ready == 'true'")
  assert.deepEqual(protection.env, {GH_TOKEN: '${{ github.token }}', ENVIRONMENT: 'rubygems', TAGS: 'v*.*.*'})
  await assertEnvironmentCheck(t, protection.run, 'rubygems')
  assert.match(dispatch.if, /needs\.configured\.outputs\.ready == 'true'/u)
  assert.match(dispatch.steps[0].run, /gh workflow run publish-rubygems\.yml --repo "\$REPOSITORY" --ref "\$TAG" -f tag="\$TAG"/u)
  assert.match(publish.if, /needs\.configured\.outputs\.ready == 'true' && inputs\.tag != ''/u)
  assert.equal(publish.environment, 'rubygems')
  assert.deepEqual(publish.permissions, {contents: 'read', attestations: 'read', 'id-token': 'write'})
  for (const step of publish.steps) {
    assert.equal(step.uses, undefined, 'it uses no action, so no action sees the key')
    if (step.run) assert.equal(step.run.includes('${{'), false, 'Expressions must enter through environment, not shell text')
  }
  const names = publish.steps.map(step => step.name ?? step.id)
  assert.ok(
    names.indexOf("Download and verify the release's gem") < names.indexOf('Publish with trusted publishing'),
    'verified before a key exists',
  )
  const verify = publish.steps.find(step => step.name === "Download and verify the release's gem").run
  assert.match(verify, /sha256sum --check --strict/u)
  assert.match(verify, /githubnext-projections-"\$VERSION"\.gem\)/u, "only this release's version")
  assert.match(verify, /gh attestation verify "\$package" --repo "\$REPOSITORY"/u)
  const push = publish.steps.at(-1).run
  assert.match(push, /audience=rubygems\.org/u)
  assert.match(push, /\/api\/v1\/oidc\/trusted_publisher\/exchange_token/u)
  assert.equal(publish.steps.at(-1).env.OWNER, '${{ vars.RUBYGEMS_OWNER }}')
  assert.match(push, /--arg owner "\$OWNER" '\{jwt: \$jwt, owner: \$owner\}'/u, "a first push needs the pending publisher's owner")
  assert.match(push, /GEM_HOST_API_KEY="\$key" gem push "\$package"/u)
  assert.match(push, /any\(\.\[\]\?; \.number == \$version\)/u, 'a version already published is left as it is')
})

test('the gem proof expects the files Git tracks, less any deleted but not yet staged', async t => {
  const {trackedFiles} = await import('../../extractors/sdk-ruby/scripts/check-gem.mjs')
  const repository = await mkdtemp(path.join(tmpdir(), 'projections-ruby-tracked-'))
  t.after(() => rm(repository, {recursive: true, force: true}))
  await mkdir(path.join(repository, 'lib/x'), {recursive: true})
  for (const file of ['README.md', 'LICENSE', 'lib/x.rb', 'lib/x/unused.rb', 'lib/x/untracked.rb']) {
    await writeFile(path.join(repository, file), '')
  }
  const git = (...args) => spawnSync('git', args, {cwd: repository, encoding: 'utf8'})
  git('init', '-q')
  git('add', 'README.md', 'LICENSE', 'lib/x.rb', 'lib/x/unused.rb')
  await rm(path.join(repository, 'lib/x/unused.rb'))
  assert.deepEqual(trackedFiles(repository), ['LICENSE', 'README.md', 'lib/x.rb'])
})

test("the gem proof refuses a gem whose version, Ruby, dependencies or files aren't the release's", async () => {
  const {expected, gemProblems} = await import('../../extractors/sdk-ruby/scripts/check-gem.mjs')
  const files = ['LICENSE', 'README.md', 'lib/githubnext/projections.rb', 'lib/githubnext/projections/version.rb']
  const facts = {...expected, version: '1.2.3', files}
  assert.deepEqual(gemProblems(facts, '1.2.3', files), [])
  assert.deepEqual(
    gemProblems(
      {
        ...facts,
        version: '1.2.2',
        requiredRuby: '>= 3.2',
        dependencies: [...expected.dependencies, ['json', '>= 0']],
        files: [...files.slice(0, 3), 'test/run_test.rb'],
      },
      '1.2.3',
      files,
    ),
    [
      'requiredRuby is ">= 3.2", not ">= 3.3"',
      'dependencies is [["fiddle","~> 1.1, >= 1.1.1"],["json",">= 0"]], not [["fiddle","~> 1.1, >= 1.1.1"]]',
      'version is "1.2.2", not "1.2.3"',
      "the gem holds test/run_test.rb, which isn't the SDK's library, README or license",
      'the gem lacks lib/githubnext/projections/version.rb',
    ],
  )
})

test("the .NET pack check refuses packages that drift from packages.json, the release's version or commit, or the helper", async t => {
  const {contentProblems, describe} = await import('../../extractors/sdk-dotnet/scripts/packages.mjs')
  const {helperFiles} = await import('../../extractors/dotnet-support/scripts/publish.mjs')
  const helper = await mkdtemp(path.join(tmpdir(), 'projections-dotnet-helper-'))
  t.after(() => rm(helper, {recursive: true, force: true}))
  for (const name of helperFiles) await writeFile(path.join(helper, name), `published ${name}`)
  const commit = 'a'.repeat(40)
  const helperPath = 'buildTransitive/projections-dotnet-helper/'
  /** A package as readPackage reads one: its file, ID, version, nuspec and files. */
  const synthetic = ({
    id = 'GitHubNext.Projections.Extractors.EfCore',
    version = '1.2.3',
    packed = commit,
    description = 'The library',
    files,
  } = {}) => ({
    file: `/packages/${id}.${version}.nupkg`,
    id,
    version,
    nuspec: [
      '<?xml version="1.0" encoding="utf-8"?>',
      `<package><metadata><id>${id}</id><version>${version}</version><description>${description}</description>`,
      `<repository type="git" url="https://github.com/githubnext/projections" commit="${packed}" />`,
      `<dependency id="GitHubNext.Projections.Extractor" version="${version}" /></metadata></package>`,
    ].join('\n'),
    files:
      files ??
      new Map([
        [`${id}.nuspec`, Buffer.from('')],
        [`lib/net10.0/${id}.dll`, Buffer.from('assembly')],
        ...helperFiles.map(name => [`${helperPath}${name}`, Buffer.from(`published ${name}`)]),
      ]),
  })
  const good = synthetic()
  const expected = {[good.id]: describe(good, '1.2.3')}
  const problems = (packages, options = {}) => contentProblems(packages, expected, '1.2.3', {commit, helper, ...options})
  assert.deepEqual(problems([good]), [])
  assert.ok(expected[good.id].nuspec.some(line => line.includes('<version>{version}</version>') && !line.includes('1.2.3')))

  const withFile = (found, file, bytes) => ({...found, files: new Map([...found.files, [file, bytes]])})
  const without = (found, file) => ({...found, files: new Map([...found.files].filter(([name]) => name !== file))})
  for (const [why, packages, message] of [
    ['a package missing', [], /GitHubNext\.Projections\.Extractors\.EfCore wasn't packed/u],
    [
      'a package not recorded',
      [good, synthetic({id: 'GitHubNext.Projections.Extra'})],
      /GitHubNext\.Projections\.Extra is a package packages\.json doesn't list/u,
    ],
    [
      'a file added',
      [withFile(good, 'tools/install.ps1', Buffer.from(''))],
      /holds tools\/install\.ps1, which packages\.json doesn't list/u,
    ],
    [
      'a file missing',
      [without(good, `lib/net10.0/${good.id}.dll`)],
      /lacks lib\/net10\.0\/GitHubNext\.Projections\.Extractors\.EfCore\.dll/u,
    ],
    ['another version', [synthetic({version: '1.2.4'})], /is 1\.2\.4, not the release version 1\.2\.3/u],
    ['another commit', [synthetic({packed: 'b'.repeat(40)})], /was packed from b{40}, not HEAD/u],
    ['no commit', [synthetic({packed: 'unknown'})], /repository metadata names no commit/u],
    ['a changed nuspec', [synthetic({description: 'Another library'})], /nuspec line 2 is .*Another library/u],
    [
      'corrupted helper bytes',
      [withFile(good, `${helperPath}Projections.Dotnet.dll`, Buffer.from('tampered'))],
      /Projections\.Dotnet\.dll isn't the published helper's/u,
    ],
    ['a helper file missing', [without(good, `${helperPath}Projections.Dotnet.dll`)], /as the helper, not/u],
  ]) {
    const found = problems(packages)
    assert.ok(
      found.some(problem => message.test(problem)),
      `${why}: ${JSON.stringify(found)}`,
    )
  }
})

test("the Maven proof refuses a testing POM that doesn't give its resolver the SDK", async () => {
  const {pomProblems} = await import('../../extractors/sdk-java/scripts/check-maven.mjs')
  const {artifacts} = await import('../../extractors/sdk-java/scripts/release-asset.mjs')
  const testing = artifacts.find(artifact => artifact.artifactId === 'projections-extractor-testing')
  const pom = await read('packages/extractors/sdk-java/extractor-testing/pom.xml')
  const version = /<artifactId>projections-extractor-testing<\/artifactId>\s*<version>([^<]+)</u.exec(pom)[1]
  assert.deepEqual(pomProblems(pom, testing, version), [])
  const missing = "projections-extractor-testing: its POM doesn't depend on projections-extractor"
  const without = pom.replace(/<dependency>[\s\S]*?<\/dependency>/u, '')
  assert.ok(
    pomProblems(without, testing, version).some(problem => problem.startsWith(missing)),
    'the dependency removed',
  )
  for (const marked of ['<optional>true</optional>', '<scope>test</scope>', '<scope> provided </scope>']) {
    const weakened = pom.replace('</dependency>', `${marked}</dependency>`)
    assert.ok(
      pomProblems(weakened, testing, version).some(problem => problem.startsWith(missing)),
      marked,
    )
  }
  assert.deepEqual(pomProblems(pom.replace('</dependency>', '<scope>compile</scope></dependency>'), testing, version), [])
})

test("the Maven proof finds Java 17 by setup-java's x64 and Arm names", async () => {
  const {floorJdk} = await import('../../extractors/sdk-java/scripts/check-maven.mjs')
  assert.equal(floorJdk({JAVA_HOME_17_X64: '/x64'}), '/x64')
  assert.equal(floorJdk({JAVA_HOME_17_AARCH64: '/aarch64'}), '/aarch64')
  assert.equal(floorJdk({JAVA_HOME_17_ARM64: '/arm64'}), '/arm64')
  assert.equal(floorJdk({}), undefined)
})

/**
 * Holds an environment check (release-approval.yml's, publish-npm.yml's, publish-nuget.yml's, publish-hex.yml's, publish-pypi.yml's) to failing closed: it passes only when the
 * environment `name` exists, requires a reviewer and lets only v*.*.* tags deploy.
 */
async function assertEnvironmentCheck(t, run, name) {
  const environment = `/repos/githubnext/projections/environments/${name}`
  const policies = `${environment}/deployment-branch-policies?per_page=100`
  const protectedEnvironment = {
    protection_rules: [{type: 'required_reviewers', reviewers: [{type: 'Team', reviewer: {slug: 'next'}}]}],
    deployment_branch_policy: {protected_branches: false, custom_branch_policies: true},
  }
  const tagsOnly = {total_count: 1, branch_policies: [{name: 'v*.*.*', type: 'tag'}]}
  const passed = await checkEnvironment(
    t,
    {[environment]: [200, protectedEnvironment], [policies]: [200, tagsOnly]},
    {run, environment: name},
  )
  assert.equal(passed.code, 0, passed.output)
  assert.match(passed.output, new RegExp(`${name} requires a reviewer, and only v\\*\\.\\*\\.\\* tags may deploy to it`, 'u'))

  // Fails closed on anything else.
  for (const [why, replies, message] of [
    ['missing', {}, /doesn't exist/u],
    ['unreadable', {[environment]: [403, {}]}, new RegExp(`Couldn't read the ${name} environment \\(HTTP 403\\)`, 'u')],
    [
      'no reviewers',
      {[environment]: [200, {...protectedEnvironment, protection_rules: []}], [policies]: [200, tagsOnly]},
      /no required reviewers/u,
    ],
    [
      'any branch',
      {[environment]: [200, {...protectedEnvironment, deployment_branch_policy: null}], [policies]: [200, tagsOnly]},
      /doesn't limit deployments to selected tags/u,
    ],
    [
      'a branch too',
      {
        [environment]: [200, protectedEnvironment],
        [policies]: [200, {total_count: 2, branch_policies: [...tagsOnly.branch_policies, {name: 'main', type: 'branch'}]}],
      },
      /but its deployment policies are/u,
    ],
    [
      'another tag',
      {[environment]: [200, protectedEnvironment], [policies]: [200, {total_count: 1, branch_policies: [{name: 'v*', type: 'tag'}]}]},
      /but its deployment policies are/u,
    ],
    [
      'no policies',
      {[environment]: [200, protectedEnvironment], [policies]: [200, {total_count: 0, branch_policies: []}]},
      /but its deployment policies are/u,
    ],
    ['unreadable policies', {[environment]: [200, protectedEnvironment]}, /deployment policies \(HTTP 404\)/u],
  ]) {
    const failed = await checkEnvironment(t, replies, {run, environment: name})
    assert.equal(failed.code, 1, `${why}: ${failed.output}`)
    assert.match(failed.output, message, why)
    assert.match(failed.output, /Nothing was published/u, why)
  }
}

/** Runs an environment check (`run`) against canned API replies: `{path: [status, body]}`. */
async function checkEnvironment(t, replies, {run, environment = 'release'}) {
  const directory = await mkdtemp(path.join(tmpdir(), 'projections-release-approval-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  await writeFile(path.join(directory, 'replies.json'), JSON.stringify(replies))
  // curl -sS --retry 3 -o FILE -w '%{http_code}' -H ... URL: writes the reply's body to FILE and prints its status.
  const curl = path.join(directory, 'curl')
  await writeFile(
    curl,
    `#!/usr/bin/env node
const {readFileSync, writeFileSync} = require('node:fs')
const args = process.argv.slice(2)
const url = new URL(args.at(-1))
const replies = JSON.parse(readFileSync(${JSON.stringify(path.join(directory, 'replies.json'))}, 'utf8'))
const [status, body] = replies[url.pathname + url.search] ?? [404, {message: 'Not Found'}]
writeFileSync(args[args.indexOf('-o') + 1], JSON.stringify(body))
process.stdout.write(String(status))
`,
  )
  await chmod(curl, 0o755)
  const result = spawnSync('bash', ['-c', run], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${directory}${path.delimiter}${process.env.PATH}`,
      GH_TOKEN: 'token',
      ENVIRONMENT: environment,
      TAGS: 'v*.*.*',
      GITHUB_API_URL: 'https://api.github.com',
      GITHUB_SERVER_URL: 'https://github.com',
      GITHUB_REPOSITORY: 'githubnext/projections',
    },
  })
  return {code: result.status, output: result.stdout + result.stderr}
}

test('a release waits for a person to approve the release environment, which must be protected, and only then is attested', async t => {
  const {check, approve} = (await workflow('release-approval.yml')).jobs
  assert.deepEqual(check.permissions, {actions: 'read'})
  assert.deepEqual(check.steps[0].env, {GH_TOKEN: '${{ github.token }}', ENVIRONMENT: 'release', TAGS: 'v*.*.*'})
  assert.deepEqual(approve.needs, ['check', 'local-checksums', 'global-checksums'], "dist's checksum files are rewritten first")
  assert.equal(approve.environment, 'release')
  assert.deepEqual(approve.permissions, {attestations: 'write', 'id-token': 'write'})
  for (const step of [...check.steps, ...approve.steps]) {
    if (step.uses) assertLocked('release-approval.yml', step.uses)
    if (step.run) assert.equal(step.run.includes('${{'), false, 'Expressions must enter through environment, not shell text')
  }
  // Every file announce attaches: every artifacts-* artifact but the granular manifests.
  assert.deepEqual(approve.steps[0].with, {pattern: 'artifacts-*', path: 'artifacts', 'merge-multiple': true})
  assert.match(approve.steps[1].run, /rm -f artifacts\/\*-dist-manifest\.json/u)
  assert.ok(approve.steps[2].uses.startsWith('actions/attest@'))
  assert.equal(approve.steps[2].with['subject-path'], 'artifacts/*')

  await assertEnvironmentCheck(t, check.steps[0].run, 'release')
})

test("dist's checksum files are rewritten in sha256sum's format in their artifacts before they are attested", async t => {
  const jobs = (await workflow('release-approval.yml')).jobs
  const local = jobs['local-checksums']
  const global = jobs['global-checksums']
  // Each build's artifact, as dist names it, and the global one that holds sha256.sum.
  assert.equal(local.strategy.matrix.include, '${{ fromJson(inputs.plan).ci.github.artifacts_matrix.include }}')
  assert.equal(local.env.ARTIFACT, "artifacts-build-local-${{ join(matrix.targets, '_') }}")
  assert.equal(global.env.ARTIFACT, 'artifacts-build-global')
  for (const job of [local, global]) {
    assert.equal(job.needs, 'check')
    assert.deepEqual(job.permissions, {contents: 'read'})
    for (const step of job.steps) {
      if (step.uses) assertLocked('release-approval.yml', step.uses)
      if (step.run) assert.equal(step.run.includes('${{'), false, 'Expressions must enter through environment, not shell text')
    }
    const download = job.steps.find(step => step.uses?.startsWith('actions/download-artifact@'))
    const upload = job.steps.find(step => step.uses?.startsWith('actions/upload-artifact@'))
    assert.deepEqual(download.with, {name: '${{ env.ARTIFACT }}', path: 'artifact'})
    // The same artifact, in its place, so announce attaches the rewritten files.
    assert.deepEqual(upload.with, {name: '${{ env.ARTIFACT }}', path: 'artifact/', 'if-no-files-found': 'error', overwrite: true})
  }

  // As dist 0.34.0 writes them: marked binary, with a blank line after the last.
  const directory = await mkdtemp(path.join(tmpdir(), 'projections-release-checksums-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const [a, b] = ['a'.repeat(64), 'b'.repeat(64)]
  await mkdir(path.join(directory, 'artifact'))
  await writeFile(
    path.join(directory, 'artifact/projections-cli-aarch64-apple-darwin.tar.xz.sha256'),
    `${a} *projections-cli-aarch64-apple-darwin.tar.xz\n\n`,
  )
  await writeFile(
    path.join(directory, 'artifact/sha256.sum'),
    `${a} *projections-cli-aarch64-apple-darwin.tar.xz\n${b} *projections-cli-installer.sh\n\n`,
  )
  await writeFile(path.join(directory, 'artifact/projections-cli-aarch64-apple-darwin.tar.xz'), 'archive')
  await mkdir(path.join(directory, 'tools/scripts'), {recursive: true})
  await writeFile(path.join(directory, 'tools/scripts/release-checksums.mjs'), await read('tools/scripts/release-checksums.mjs'))
  const step = local.steps.find(candidate => candidate.name === "Rewrite the checksum files in sha256sum's format")
  const run = () => spawnSync('bash', ['-c', step.run], {cwd: directory, encoding: 'utf8'})
  const rewritten = run()
  assert.equal(rewritten.status, 0, rewritten.stdout + rewritten.stderr)
  assert.match(rewritten.stdout, /Normalized projections-cli-aarch64-apple-darwin\.tar\.xz\.sha256, sha256\.sum\./u)
  assert.equal(
    await readFile(path.join(directory, 'artifact/projections-cli-aarch64-apple-darwin.tar.xz.sha256'), 'utf8'),
    `${a}  projections-cli-aarch64-apple-darwin.tar.xz\n`,
  )
  assert.equal(
    await readFile(path.join(directory, 'artifact/sha256.sum'), 'utf8'),
    `${a}  projections-cli-aarch64-apple-darwin.tar.xz\n${b}  projections-cli-installer.sh\n`,
  )
  assert.equal(await readFile(path.join(directory, 'artifact/projections-cli-aarch64-apple-darwin.tar.xz'), 'utf8'), 'archive')
  // A rerun finds them done; anything that isn't a checksum fails the release rather than being attached.
  assert.match(run().stdout, /already normalized/u)
  assert.equal(normalizedChecksums(`${a}  x\r\n`), `${a}  x\n`)
  assert.throws(() => normalizedChecksums('not a checksum\n'), /Not a checksum line/u)
  assert.throws(() => normalizedChecksums('\n\n'), /No checksums/u)
  await writeFile(path.join(directory, 'artifact/broken.sha256'), 'nope\n')
  const broken = run()
  assert.notEqual(broken.status, 0)
  assert.match(broken.stderr, /broken\.sha256: Not a checksum line/u)
})

/** Runs the release approval's draft step with a fake gh, the release being `state` (none, draft or published). */
async function draftRelease(t, state, body, prerelease = false) {
  const directory = await mkdtemp(path.join(tmpdir(), 'projections-release-draft-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const files = {
    'tools/scripts/release-notes.mjs': await read('tools/scripts/release-notes.mjs'),
    'CHANGELOG.md': '# Changelog\n\n## v1.0.0\n\n### Fixes\n\n- **A fix** (#1).\n',
    'manifest/dist-manifest.json': JSON.stringify({
      announcement_tag: 'v1.0.0',
      announcement_title: 'v1.0.0',
      announcement_is_prerelease: prerelease,
      announcement_github_body: body,
    }),
    'bin/gh': `#!/usr/bin/env node
const {appendFileSync, readFileSync} = require('node:fs')
const args = process.argv.slice(2)
const notes = args.includes('--notes-file') ? readFileSync(args[args.indexOf('--notes-file') + 1], 'utf8') : undefined
appendFileSync(${JSON.stringify(path.join(directory, 'calls.jsonl'))}, JSON.stringify({args, notes}) + '\\n')
if (args[1] === 'view') {
  if (${JSON.stringify(state)} === 'none') process.exit(1)
  process.stdout.write(${JSON.stringify(state)} === 'draft' ? 'true\\n' : 'false\\n')
}
`,
  }
  for (const [file, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(directory, file)), {recursive: true})
    await writeFile(path.join(directory, file), text)
  }
  await chmod(path.join(directory, 'bin/gh'), 0o755)
  await mkdir(path.join(directory, 'temp'))
  const step = (await workflow('release-approval.yml')).jobs.draft.steps.find(
    candidate => candidate.name === 'Draft the release with its notes',
  )
  const result = spawnSync('bash', ['-c', step.run], {
    cwd: directory,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${path.join(directory, 'bin')}${path.delimiter}${process.env.PATH}`,
      GH_TOKEN: 'token',
      TAG: 'v1.0.0',
      RUNNER_TEMP: path.join(directory, 'temp'),
      GITHUB_SERVER_URL: 'https://github.com',
      GITHUB_REPOSITORY: 'githubnext/projections',
    },
  })
  const calls = (await readFile(path.join(directory, 'calls.jsonl'), 'utf8').catch(() => ''))
    .split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line))
  return {code: result.status, output: result.stdout + result.stderr, calls}
}

test('once approved, the release is drafted with notes read from dist-manifest.json, shortened to fit, for announce to publish', async t => {
  const {draft} = (await workflow('release-approval.yml')).jobs
  assert.equal(draft.needs, 'approve', 'nothing is drafted before a person approves')
  assert.deepEqual(draft.permissions, {contents: 'write'})
  for (const step of draft.steps) {
    if (step.uses) assertLocked('release-approval.yml', step.uses)
    if (step.run) assert.equal(step.run.includes('${{'), false, 'Expressions must enter through environment, not shell text')
    if (step.uses?.startsWith('actions/checkout@')) assert.equal(step.with['persist-credentials'], false)
  }
  assert.ok(draft.steps.some(step => step.with?.name === 'artifacts-dist-manifest' && step.with.path === 'manifest'))

  // Longer than GitHub allows a release, and than Linux allows one environment variable or argument (v0.3.5's were).
  const body = `## Release Notes\n\nAn intro.\n\n### Fixes\n\n${'- **A fix** (#1).\n'.repeat(8000)}\n## Install projections-cli 1.0.0\n\nThe installers.\n`
  assert.ok(Buffer.byteLength(body) > 131_072 && body.length > releaseBodyLimit)
  const created = await draftRelease(t, 'none', body)
  assert.equal(created.code, 0, created.output)
  assert.match(created.output, /::warning title=Release notes shortened::v1\.0\.0's notes are [\d,]+ characters/u)
  const create = created.calls.at(-1)
  assert.deepEqual(create.args.slice(0, 8), [
    'release',
    'create',
    'v1.0.0',
    '--repo',
    'githubnext/projections',
    '--draft',
    '--verify-tag',
    '--title',
  ])
  assert.ok(create.notes.length <= releaseBodyLimit)
  assert.match(
    create.notes,
    /fixes are in \[CHANGELOG\.md\]\(https:\/\/github\.com\/githubnext\/projections\/blob\/v1\.0\.0\/CHANGELOG\.md#fixes\)/u,
  )
  assert.match(create.notes, /## Install projections-cli 1\.0\.0\n\nThe installers\.\n$/u)

  // A rerun replaces its own draft, so announce uploads to one without assets; a published release is never changed.
  const redrafted = await draftRelease(t, 'draft', '## Release Notes\n\nShort.\n')
  assert.equal(redrafted.code, 0, redrafted.output)
  assert.deepEqual(
    redrafted.calls.map(call => call.args.slice(0, 3)),
    [
      ['release', 'view', 'v1.0.0'],
      ['release', 'delete', 'v1.0.0'],
      ['release', 'create', 'v1.0.0'],
    ],
  )
  assert.ok(!redrafted.calls[1].args.includes('--cleanup-tag'), 'the tag stays')
  assert.equal(redrafted.calls.at(-1).notes, '## Release Notes\n\nShort.\n')
  assert.ok(!create.args.includes('--prerelease'))
  // A prerelease is drafted as one, so publishing its draft by hand keeps it a prerelease.
  const beta = await draftRelease(t, 'none', '## Release Notes\n\nShort.\n', true)
  assert.equal(beta.code, 0, beta.output)
  assert.ok(beta.calls.at(-1).args.includes('--prerelease'))
  const published = await draftRelease(t, 'published', '## Release Notes\n\nShort.\n')
  assert.equal(published.code, 1)
  assert.match(published.output, /v1\.0\.0 is already published/u)
  assert.equal(published.calls.length, 1, 'only looked')
})
