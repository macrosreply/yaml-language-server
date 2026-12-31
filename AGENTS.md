# eBuilder YAML language server

This fork owns YAML language intelligence. The companion `vscode-yaml` fork owns editor integration. Use this repository alone for server work; locate the other workspace root by its Git remotes before doing paired work.

## Choose the workflow

- For schemas, embedded JavaScript, LSP behavior or formatting, read [ebuilder-server-feature](.agents/skills/ebuilder-server-feature/SKILL.md).
- For an upstream comparison or sync of **both** forks, read [ebuilder-yaml-sync](.agents/skills/ebuilder-yaml-sync/SKILL.md). Preview is read-only by default. This is the only sync coordinator.
- For the extension's installed server or copied parser files, use `vscode-yaml/.agents/skills/ebuilder-server-parity/SKILL.md`. A server change does not automatically update either one.

## Git boundaries

- `origin` = `redhat-developer/yaml-language-server` (read only). `forked` = `macrosreply/yaml-language-server`. Check both fetch and push URLs and the current worktree before making changes.
- `forked/main` mirrors `origin/main` by fast-forward only. Never put custom code, instructions or conflict resolutions on `main`. Do not run `npm run pull-remote` from a custom branch.
- Start new custom work on a topic branch from `forked/ebuilder-yaml`. Preserve existing work. Never force-push or push directly to `ebuilder-yaml`. Keep feature work separate from upstream syncs.
- Only commit, push or open PRs when requested. Follow [CONTRIBUTING.md](CONTRIBUTING.md) and the [PR template](.github/pull_request_template.md). Target `macrosreply/yaml-language-server`, base `ebuilder-yaml`, not Red Hat. Do not merge or publish as part of setup or sync.

## Where changes belong

- **Schemas:** `src/languageserver/handlers/notificationHandlers.ts` selects a schema after consulting the client. `src/schemas/index.ts` registers bundled files; `src/languageservice/services/schemaRequestHandler.ts` serves them.
- **Embedded JavaScript:** `src/embeddedlanguage/modes/` detects expressions and supplies TypeScript-backed features. Keep `src/yamlServerInit.ts` capabilities and `src/languageserver/handlers/languageHandlers.ts` dispatch consistent.
- **Formatting:** `src/languageservice/services/yamlFormatter.ts` is an adapter around `formatEbuilderYaml` from `@macros-reply/prettier-plugin-ebuilder-yaml`. The formatting rules (YAML, quotes, inline expressions, blocks and SQL placeholders) live in the plugin (`ebuilder-js-sdk/packages/PrettierPluginYaml`) so editor and CI output match. Check `src/yamlSettings.ts`, formatter registration in `settingsHandlers.ts` and `test/formatter.test.ts`. The plugin is installed from the GitLab registry configured in `.npmrc`.

Preserve ordinary YAML behavior. Reproduce with a minimal document and URI, make a focused change, and test the affected behavior and a control. Read [package.json](package.json) for the current runner. Use `npm run compile` for a type/build check; `npm run build` and `npm test` for integration. Report commands, results, skipped checks and any extension follow-up.
