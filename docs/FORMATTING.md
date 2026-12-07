# Formatting

The Prettier settings live in `.prettierrc.json`. This note explains why they are not enforced repository-wide.

> Why `.prettierrc.json` exists without a repo-wide `format:check` gate.
>
> The config is `trailingComma: "all"`, which is what the code already uses: run
> against the tree it changes fewer lines than any other setting. It is not
> enforced across the repository yet, because the code was hand-formatted before
> there was a config and the remaining differences are line wrapping at 80
> columns.
>
> Run `pnpm run format:check` on the files a change touches, and `pnpm format`
> on a file you are editing for another reason. Formatting a whole directory is
> a whitespace-only commit of its own — several guards here parse source text in
> ways re-wrapping breaks, e.g. `scripts/workspace-deletion-coverage.test.mjs`
> reads `pgTable("…"` on a single line.
