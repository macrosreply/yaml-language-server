---
name: ebuilder-yaml-sync
description: Preview or perform the coordinated Red Hat upstream sync for both eBuilder YAML forks. Use for mirror drift, updating forked/main, merging upstream changes into ebuilder-yaml through integration PRs, or resuming after the server PR.
---

# Sync both eBuilder YAML forks

**Default to a read-only preview.** A comparison, plan or preview never authorizes a fetch, checkout, merge, commit, push or PR. Execute only the stages the user requests. Never force-push, push to `origin`, merge a PR or publish a release.

Read [server rules](../../../AGENTS.md) and `AGENTS.md` in the extension. Require both roots; verify GitHub owner/repo for all fetch and push URLs, allowing SSH or HTTPS. Use explicit working directories throughout. Do not expose credentials in reports.

| Root | `origin` (read only) | `forked` (only push destination) |
| --- | --- | --- |
| `yaml-language-server` | `redhat-developer/yaml-language-server` | `macrosreply/yaml-language-server` |
| `vscode-yaml` | `redhat-developer/vscode-yaml` | `macrosreply/vscode-yaml` |

## 1. Preview both repos before any writes

Run in **each** verified root:

```sh
git --no-optional-locks status --short --branch
git branch -vv
git ls-remote --heads origin main
git ls-remote --heads forked main ebuilder-yaml 'sync/ebuilder-yaml-*'
```

Check for untracked changes, unfinished Git operations, existing topic branches and open integration PRs. Check GitHub CLI authentication and repository permissions before proposing writes. Use `gh pr list --repo macrosreply/<repo> --base ebuilder-yaml --state open` with the actual repo name. If access is unavailable, identify unverified facts; do not treat missing results as an empty list.

Record full live SHAs: **U** = `origin/main`, **M** = `forked/main`, **C** = `forked/ebuilder-yaml`. Compare with local and remote-tracking refs. Do not substitute stale refs. Where objects are available, substitute those SHAs in these checks:

- `git rev-list --left-right --count M...U`: left must be zero. `0 0` means mirror current; `0 N` permits a fast-forward. Any fork-only history blocks the sync.
- `git merge-base U C` gives **B**, the last common base. Compare `git diff --name-status B U` with `git diff --name-status B C` for incoming versus custom paths, including renames/deletions. The intersection is a review list, **not** confirmed conflicts. Use `B`, not necessarily `M`, so an already updated mirror cannot hide pending integration.
- If objects are missing, use read-only GitHub comparisons in the appropriate repository or mark the comparison unknown. Never send private fork content to upstream. Check extension lock drift and changed copied paths using `vscode-yaml/.agents/skills/ebuilder-server-parity/SKILL.md`.

- Formatter drift: in the server, list incoming upstream changes with `git diff B U -- src/languageservice/services/yamlFormatter.ts test/formatter.test.ts`, plus changes to the `prettier` version or formatter settings in `src/yamlSettings.ts`, `settingsHandlers.ts` and `server.ts`. The fork's formatter delegates to `@macros-reply/prettier-plugin-ebuilder-yaml`, so each upstream formatting change must also be ported to the plugin. Classify each change as adapter-only (settings, config precedence or LSP) or formatting behavior.

Return one row per repo: `U | M | C | cached drift | mirror eligibility | incoming/custom overlap | formatter drift | existing PR | blockers`. Include the dependency and copy findings, the formatter changes to port to the plugin, proposed branches and order. **Stop here for preview.**

## 2. Advance the mirrors only when authorized

1. Before either push, require both roots clean, no merge/rebase in progress, correct remotes and permissions, and no unexplained local divergence. Fetch `origin` and `forked` in each repo, recompute the checks and verify the live SHAs still match the reviewed plan. Stop for missing refs, changed tips, unrelated histories, unexpected branch protection or ambiguous state.
2. For each eligible, behind mirror, recheck the live tips and run `git push forked <reviewed-U-sha>:refs/heads/main` with the full SHA, **without force**. Skip equal mirrors. Never merge custom code into `main` or use a generic pull. A local `main` is not the source of the push; if requested, update it only by fast-forward.
3. Re-read both upstream and fork heads and refresh `forked` refs. Require `M == U` for **each** repo before integration. If one push fails, report both resulting states and stop. Never rewind the successful mirror. On resume, start at preflight and skip completed work.

## 3. Integrate on the server first

Apply the following recipe to `yaml-language-server` first, then to `vscode-yaml` only after the handoff below.

1. If `git merge-base --is-ancestor <U> <C>` succeeds, upstream is already integrated; skip the merge. Otherwise use `sync/ebuilder-yaml-<short-U>` in that fork. Check for existing work locally and remotely before creating anything. Reuse a matching branch/PR only after verifying its base, contents and requested scope; never overwrite it.
2. For a new integration, create the topic with `git switch --no-track -c <topic> forked/ebuilder-yaml` and run `git merge --no-ff --no-commit <reviewed-U-sha>` there. Never resolve conflicts on either base branch. Compare both sides with the common ancestor; do not accept an entire side wholesale. Pause and report unresolved semantic choices.
3. Re-read the merged manifests, runtime requirements, test runner, compiler and webpack configs. Preserve eBuilder behavior, not obsolete build paths. Check Git dependency preparation, module format, JSON imports, runtime dependencies and desktop/web output paths. Reconcile manifests before regenerating lockfiles with the package manager.
4. Server: use the [server behavior checklist](../ebuilder-server-feature/SKILL.md) for schema precedence and registration, JS position mapping and LSP capabilities, formatting and SQL placeholders.
   - Upstream `yamlFormatter.ts` conflicts: keep the fork's thin adapter around `formatEbuilderYaml`. Merge only adapter concerns into it; never restore upstream's inline Prettier calls.
   - Port upstream formatting behavior, such as new Prettier options, YAML printing fixes or a `prettier` major bump, to `@macros-reply/prettier-plugin-ebuilder-yaml` in `ebuilder-js-sdk/packages/PrettierPluginYaml`. Use a separate eBuilder monorepo MR with plugin tests and golden fixtures. After it is published, bump the exact plugin version here.
   - Carry over upstream formatter tests where they still apply. Keep `prettier` within the plugin's peer range.
   - Until the plugin is ported, published and bumped, list the integration as **blocked on the plugin** in the report and the PR. Never mark it ready with formatter behavior that differs from `prettier --check`.

   Extension: use its `ebuilder-vscode-feature` and `ebuilder-server-parity` skills for language ID, grammar, root LESS forwarding, installed server and copies.
5. Review the entire staged delta against `C`, including clean merges. Check for unresolved paths and run `git diff --cached --check`, focused regressions, `npm run build` and `npm test` per the merged scripts. Check extension desktop/web smoke tests when applicable. Record failures and unavailable checks; do not publish a failed integration as ready.
6. With authorization, commit the merge, verify both `C` and `U` are ancestors of `HEAD`, recheck the live bases, then push **only** the topic to `forked`. Inspect the repo's `.github/pull_request_template.md` and any template directory. Preserve the template and comments. Include SHAs, important resolutions, exact checks/outcomes, outstanding risks and related PRs. Use `gh pr create --repo macrosreply/<repo> --base ebuilder-yaml --head <topic>` with the prepared body. Verify the returned repository, base and head. Request a merge commit to retain upstream ancestry. Report the PR and stop without polling CI.

## 4. Resume the extension after server acceptance

After review, verify the server PR is merged and the intended changes are present on live `forked/ebuilder-yaml`. Use the **accepted server SHA**, not the temporary branch tip, local build or upstream `main`. If the merge did not preserve ancestry, reconcile the evidence before attempting another sync.

Recheck both repos. Apply the recipe to the extension using its own `U` and `C`. Run parity review before finalizing its PR and link the server PR. If only a dependency or copy change is needed, use a normal topic from `forked/ebuilder-yaml` without an empty merge. If nothing needs changing, report that and create no PR.
