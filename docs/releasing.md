# Releasing to npm

[release.yml](../.github/workflows/release.yml) publishes `@saidmukhamad/serve-mcp` from GitHub Actions. A Git tag selects a commit. An npm dist-tag selects the version people install.

| Push | Version in `package.json` | Result |
| --- | --- | --- |
| Git tag `v0.0.14` | `0.0.14` | Publishes `0.0.14` as `latest` |
| Git tag `v0.0.14` | Anything else | Fails before publishing |
| `main` | `0.0.14-dev` | Publishes `0.0.14-dev.<short-sha>` as `dev` |
| `main` | `0.0.14` | Skips publishing |

## How authentication works

The `package` job installs from `bun.lock` with `bun ci`, runs the tests under Bun and Node, then compiles the CLI and creates a tarball with `npm pack`. The `publish` job downloads that tarball on a fresh runner. Only this job has `id-token: write`, so dependency installs and tests run without publishing credentials.

When `npm publish` runs, the npm CLI requests an OpenID Connect (OIDC) token from GitHub. npm checks the repository and workflow against the package's [trusted publisher](https://docs.npmjs.com/trusted-publishers/), then issues a short-lived credential. npm also records provenance linking the public package to the GitHub Actions run. No npm secret is needed in GitHub.

## One-time setup

Merge the workflow first. Set up trust when you're ready to release. **The first successful publish must happen within two days** or npm expires the configuration.

Open [the package on npm](https://www.npmjs.com/package/@saidmukhamad/serve-mcp) and choose **Settings → Trusted publishing → GitHub Actions**.

| Setting | Value |
| --- | --- |
| Organization or user | `saidmukhamad` |
| Repository | `serve-mcp` |
| Workflow filename | `release.yml` |
| Environment name | Leave blank |
| Allowed actions | Enable direct `npm publish`. Leave separate dist-tag management disabled. |

The filename is case-sensitive. Both channels use this one publisher. Restrict who can change the workflow and push release tags, since people with repository write access can otherwise publish packages.

You can also configure the same publisher with [`npm trust`](https://docs.npmjs.com/cli/v11/commands/npm-trust/) on npm 11.15 or newer. Preview the settings with this command. To apply them, sign in with a package maintainer account that has 2FA enabled and omit `--dry-run`.

```sh
npm trust github @saidmukhamad/serve-mcp --repository saidmukhamad/serve-mcp \
  --file release.yml --allow-publish --dry-run
```

## Publish a stable release

1. Run `bun pm version patch --no-git-tag-version` for a patch release. This also turns `0.0.14-dev` into `0.0.14`. Update `CHANGELOG.md` and commit it with `package.json`. A version bump alone leaves `bun.lock` unchanged.
2. Once the release commit is on `main`, check out that commit with a clean working tree. Push just its version tag.

   ```sh
   tag=$(node -p "'v' + require('./package.json').version")
   git tag -a "$tag" -m "Release $tag"
   git push origin "$tag"
   ```

3. Check the [release run](https://github.com/saidmukhamad/serve-mcp/actions/workflows/release.yml) and run `npm view @saidmukhamad/serve-mcp dist-tags`. The npm version page should link to the build through its provenance.

To publish development builds, commit a version ending in `-dev` and push to `main`. CI adds the commit suffix in its own checkout. Stable installs stay on `latest`.

## After the first publish

Review the package's publishing access. npm recommends requiring 2FA and disallowing token-based publishing. Remove any obsolete automation tokens once you've checked their other uses.

## Troubleshooting

- **Authentication fails** — Check the publisher fields, direct publish permission and expiry. A local dry run cannot validate GitHub's identity. If the version is still unpublished, fix the settings and rerun the failed publish job.
- **The tag predates this workflow** — [Rerunning its original build](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs) uses the old commit and workflow. Cut a fresh version from a commit that includes the new workflow. Keep existing tags in place.
