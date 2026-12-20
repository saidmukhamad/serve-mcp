# Releasing to npm and GitHub

Write the release notes once in [CHANGELOG.md](../CHANGELOG.md). On a stable tag, [release.yml](../.github/workflows/release.yml) publishes `@saidmukhamad/serve-mcp` to npm, then creates a [GitHub Release](https://github.com/saidmukhamad/serve-mcp/releases) with the matching changelog entry.

| Push | Version in `package.json` | Result |
| --- | --- | --- |
| Git tag `v0.0.16` | `0.0.16` | npm `latest` and a GitHub Release |
| Git tag `v0.0.16` | Anything else | Fails before publishing |
| `main` | `0.0.16-dev` | Publishes `0.0.16-dev.<short-sha>` to npm as `dev` only |
| `main` | `0.0.16` | Skips publishing |

## How authentication works

The `package` job installs from `bun.lock` with `bun ci`, runs the tests under Bun and Node, then compiles the CLI and creates a tarball with `npm pack`. The `publish` job downloads that tarball on a fresh runner. Only this job has `id-token: write`, so dependency installs and tests run without publishing credentials.

Only the final `github-release` job has `contents: write`. It uses the built-in GitHub token, requires the existing tag and leaves existing releases untouched.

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

1. Run `bun pm version patch --no-git-tag-version` for a patch release. Move the changes under a single matching heading in `CHANGELOG.md`, for example `## [0.0.16] - YYYY-MM-DD`. Describe what users can do and any upgrade steps. Preview the GitHub Release body with `node .github/release-notes.mjs`. Missing, duplicate or empty entries stop the release before npm publishing. Commit the changelog with `package.json`.
2. Once the release commit is on `main`, check out that commit with a clean working tree. Push just its version tag.

   ```sh
   tag=$(node -p "'v' + require('./package.json').version")
   git tag -a "$tag" -m "Release $tag"
   git push origin "$tag"
   ```

3. Check the [release run](https://github.com/saidmukhamad/serve-mcp/actions/workflows/release.yml), verify the GitHub Release text and run `npm view @saidmukhamad/serve-mcp dist-tags`. npm may take a few minutes to make the package available.

To publish development builds, commit a version ending in `-dev` and push to `main`. CI adds the commit suffix in its own checkout. Stable installs stay on `latest`.

## After the first publish

Review the package's publishing access. npm recommends requiring 2FA and disallowing token-based publishing. Remove any obsolete automation tokens once you've checked their other uses.

## Troubleshooting

- **GitHub Release failed after npm succeeded** — Rerun only the failed `github-release` job. Keep the existing tag and npm version.
- **Authentication fails** — Check the publisher fields, direct publish permission and expiry. A local dry run cannot validate GitHub's identity. If the version is still unpublished, fix the settings and rerun the failed publish job.
- **The tag predates this workflow** — [Rerunning its original build](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs) uses the old commit and workflow. Cut a fresh version from a commit that includes the new workflow. Keep existing tags in place.
