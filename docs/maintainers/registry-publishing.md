# Turning on registry publishing

This checklist is for the day NuGet.org or PyPI publishing is turned on. Until
then the CLI bundles the .NET and Python built-ins, each through an interim
bridge ([0036](../../.decisions/0036-dotnet-extractors-bundled-until-nuget.md),
[0061](../../.decisions/0061-python-extractors-bundled-until-pypi.md)). For each
registry, a draft pull request with the `blocked: registry publishing` label
moves its built-ins out to the packages teams reference. Once the packages are
on the registry, it's ready to merge. Each registry is independent: turn on one
and flip its draft without waiting for the other.

```sh
gh pr list --draft --label "blocked: registry publishing"
```

## NuGet.org

1. **Configure.** Follow steps 1 to 5 of
   [NuGet publishing's set up](nuget-publishing.md#set-up): the owner, the
   `GitHubNext.Projections` prefix, the protected `nuget` environment, the
   trusted publishing policy and the two repository variables.
2. **Publish a release.** Run **Publish NuGet packages** from the Actions tab
   for the current release tag (step 6), and check that its run is green.
3. **Verify.** Each package in
   [the packages table](nuget-publishing.md#the-packages) lists the release's
   version on NuGet.org:

   ```sh
   version=0.15.0 # the release you published
   for package in Extractor Extractor.Testing Extractors.DotnetServices Extractors.EfCore Extractors.PublicApi; do
     id=$(echo "GitHubNext.Projections.$package" | tr '[:upper:]' '[:lower:]')
     curl -fsS "https://api.nuget.org/v3-flatcontainer/$id/index.json" | jq -e --arg v "$version" '.versions | index($v)' > /dev/null \
       && echo "ok $id" || echo "MISSING $id"
   done
   ```

   Then check that the committed registry
   ([0013](../../.decisions/0013-committed-registry.md)) serves them, since CI
   restores through it (`nuget.config`'s source):

   ```sh
   for package in Extractor Extractor.Testing Extractors.DotnetServices Extractors.EfCore Extractors.PublicApi; do
     dotnet package search "GitHubNext.Projections.$package" --exact-match --format json \
       --source https://packagefeedproxy.microsoft.io/nuget/v3/index.json |
       jq -e --arg v "$version" '[.. | objects | select(.version? == $v or .latestVersion? == $v)] | length > 0' > /dev/null \
       && echo "ok $package" || echo "MISSING $package"
   done
   ```

   If any is missing, wait for the registry to catch up.

4. **Flip.** On the .NET draft: merge `main` into it, mark it ready
   (`gh pr ready <number>`), remove the `blocked: registry publishing` label,
   let CI run, and merge once it's green.

## PyPI

PyPI publishing needs the workflow that publishes the Python distributions,
`.github/workflows/publish-pypi.yml`, and its setup guide in this directory.
They land in their own pull request; until then, PyPI can't be turned on, and
the Python draft stays blocked.

1. **Configure.** Set up trusted publishing for `publish-pypi.yml` as its guide
   says: the PyPI project names, the protected `pypi` environment, the trusted
   publisher and the repository variables that turn the workflow on.
2. **Publish a release.** Run the PyPI publishing workflow from the Actions tab
   for the current release tag, and check that its run is green.
3. **Verify.** Each distribution lists the release's version on PyPI:

   ```sh
   version=0.15.0 # the release you published
   for distribution in githubnext-projections githubnext-projections-django githubnext-projections-python; do
     curl -fsS "https://pypi.org/pypi/$distribution/$version/json" > /dev/null \
       && echo "ok $distribution" || echo "MISSING $distribution"
   done
   ```

   Then check that the committed registry serves them, since CI installs through
   it (`PIP_INDEX_URL` in the workflows):

   ```sh
   for distribution in githubnext-projections githubnext-projections-django githubnext-projections-python; do
     pip download --no-deps --dest "$(mktemp -d)" \
       --index-url https://packagefeedproxy.microsoft.io/pypi/simple/ "$distribution==$version" > /dev/null \
       && echo "ok $distribution" || echo "MISSING $distribution"
   done
   ```

   If any is missing, wait for the registry to catch up.

4. **Flip.** On the Python draft, as for .NET: merge `main` into it, mark it
   ready, remove the label, let CI run, and merge once it's green.

## After the flip

Each flip pull request keeps the moved built-ins' names for one minor release,
deprecated, and adds them to a removal ledger that `npm run tools -- version`
checks: it refuses the next minor until the names and their bridge are deleted.
Check that the flip you merge carries that ledger and its check, so the release
after it needs the deletion first.
