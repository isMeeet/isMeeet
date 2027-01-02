<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./dist/overview-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="./dist/overview-light.svg" />
  <img alt="Open to build — Pull request overview" src="./dist/overview-light.svg" />
</picture>

<!--
Setup in your <username>/<username> GitHub profile repository:
1. Copy `scripts/generate-overview.mjs` and `.github/workflows/update-overview.yml` into your profile repo.
2. Add the <picture> block above to your profile `README.md`.
3. Push to GitHub and run the "Update GitHub Overview SVG" workflow manually once from the Actions tab (it will also refresh every 6 hours).

Optional environment variables in `.github/workflows/update-overview.yml`:
- HEADER_TEXT: Defaults to "Open to build"
- GROUP_BY: "owner" (default, groups by org/user like Microsoft, LangChain) or "repo" (groups by repository name)
- EXCLUDE_OWN: "false" (default) or "true" to exclude PRs on your own repositories
- MAX_ITEMS: Maximum chips shown before "+N more" (default 45)
- MAX_PIPS: Maximum dots shown per chip before "+N" (default 12)
- HIDE_BADGE: "true" to hide the top-right pill badge
-->
