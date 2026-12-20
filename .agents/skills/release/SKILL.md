---
name: release
description: Open a version bump PR, draft release notes and preview targeted fix emails.
disable-model-invocation: true
---

# Release

For a published release, go straight to [Fix emails](fix-emails.md) to preview the audience, prepare a draft or verify a human launch. Use the requested tag and its preceding stable tag.

For a new release, find the previous stable version with `gh release list --exclude-pre-releases --exclude-drafts -L 1` before editing files.

Proceed if the requested version is the next patch, minor, or major release. Otherwise, show the latest stable version, suggest the next patch, and wait for confirmation.

## 1. Version bump PR

1. Replace the previous version everywhere it names Sprocket's own version. In `Cargo.lock`, change only the `sprocket-*` packages. Other crates can share the version number.
2. Remove every `<Snippet file="unreleased.mdx" />` mark from `docs/` for features that ship in this release. Keep the snippet file for later features.
3. Open the PR with the title format and body of the last bump PR.

## 2. Release notes

Collect every commit in `v<previous>..origin/main`. Read PR bodies when a title doesn't say what users see, or when a PR might break older clients.

Write for users. Merge related PRs into one bullet that describes the change, followed by its PR links. Leave out refactors, dependency updates, CI, docs, tests, and internal chores unless users notice them. Use this layout and follow the previous release's bullet style:

```markdown
## Use it now

(Copy README.md's Get started section up to the first subheading.)

## What's changed

### Features added

### Performance improvements

### Fixes

### Upgrade notes

**Full Changelog**: https://github.com/spikonado/sprocket/compare/v<previous>...v<version>
```

Put every `perf` commit and other speed or cost improvements under Performance improvements. List breaking changes, such as a higher minimum client version, under Upgrade notes. Drop empty sections.

Save the notes as a Markdown artifact so the user can paste the raw text into the GitHub release. Then list any PRs you left out or could only describe by their title.

## 3. Fix email preview

Follow [Fix emails](fix-emails.md) for the same commit range. Keep the read-only preview out of the PR and release notes.
