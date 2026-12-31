---
name: ebuilder-server-feature
description: Implement or review eBuilder YAML language server features and fixes for bundled schemas, embedded JavaScript IntelliSense, LSP handlers, SQL placeholders or formatting. Use for server behavior, not TextMate or LESS editor changes.
---

# Change server behavior

Read [AGENTS.md](../../../AGENTS.md). For a plan or review, stop before editing. For implementation, work on a feature branch, not a sync branch.

## Establish the contract

Start with the smallest YAML document, workspace-relative path, cursor or request options, expected output and a non-eBuilder control. For app semantics, consult `macros-reply-ebuilder-next-v4` and `macros-reply-ebuilder-skill` as read-only references if available and authorized. If the contract is unclear, ask for an example rather than inventing syntax.

Reproduce the behavior and add a focused regression case in the existing suite. Follow only the relevant path:

### Schema or configuration property

1. Check `src/languageserver/handlers/notificationHandlers.ts`. A nonempty client schema takes precedence over the workspace fallback for `components/`, `configs/` or `locale/`.
2. Match the returned URL's filename to `src/schemas/index.ts` and the JSON in `src/schemas/`. Check `src/languageservice/services/schemaRequestHandler.ts` actually returns the bundled content. A JSON file alone does not register a schema.
3. For a new SQL property, for example, inspect `ebuilder.configs.sql.schema.json` and its existing definitions, required fields and anchor patterns. Test a valid and invalid value, a matching config path and an unrelated document. Check completion or hover if the property is exposed there. Do not change editor grammar just to add a schema property.

### Embedded JavaScript and LSP

Trace `${{ ... }}` in plain and literal block scalars through `embeddedSupport.ts`, `languageModes.ts` and `javascriptMode.ts` under `src/embeddedlanguage/modes/`. Check component declarations such as `$rootVars`, library loading and mapping between TypeScript spans and YAML offsets. Never evaluate user expressions to infer types.

Check capability advertisement in `src/yamlServerInit.ts` against `languageHandlers.ts` registration and fallback. Exercise the affected completion/resolve, hover, signature help or definition request inside and outside an expression. For cache changes, check edits, document close and shutdown.

### Formatting

The formatting rules live in `@macros-reply/prettier-plugin-ebuilder-yaml` (`ebuilder-js-sdk/packages/PrettierPluginYaml` in the eBuilder monorepo). eBuilder apps use the same package for `prettier --check` in the CLI and CI, so the editor and CI must produce identical output. `src/languageservice/services/yamlFormatter.ts` is only an adapter. It handles disabled formatting, Prettier config resolution, mapping editor settings to style options and `yamlQuoteStyle`, and the document path. It then calls `formatEbuilderYaml`.

- Change the adapter only for settings, config precedence or LSP concerns.
- Make changes to Prettier YAML, quotes, inline or block `${{ }}` JavaScript, or SQL placeholders in the plugin. Add plugin tests and golden fixtures there, publish it, then bump the exact pinned version here. Never reintroduce formatting logic in the server.
- The plugin's SQL check (`isSqlConfigFile` in `src/sqlPlaceholders.ts`) must keep matching the SQL schema selection in `notificationHandlers.ts`: `configs/sql.yml`, `configs/sql.<name>.yml` and their `.yaml` variants.

In `test/formatter.test.ts` assert the edited text for adapter behavior, such as options, config precedence, disabled formatting and URIs. These tests also act as a smoke test of the pinned plugin version. For SQL, cover `${variable}`, escaped and nested placeholders, `typeof`, `$EB_CONSTANT(...)` and `$EB_CONTEXT(...)` as relevant. Compare with a non-SQL URI and format twice to catch unstable output. After bumping the plugin, run the plugin's parity script against this server and a real app (`yarn parity --language-server <server root> <app root>`).

## Verify and hand off

- Check `package.json` before selecting commands. With the current Mocha scripts use `npm test -- --grep "Formatter Tests"` or `npm test -- --grep "Schema Request Handler Tests"` as appropriate. For other changes inspect `test/autoCompletion.test.ts`, `test/hover.test.ts`, `test/yamlDefinition.test.ts` or `test/integration.test.ts`. Do not pass Mocha flags to a different runner.
- Run the focused checks and `npm run compile`; for broad or build-affecting changes run `npm run build` and `npm test`. Check that the Git dependency's preparation step produces the desktop and web outputs consumed by the extension.
- Report the example, checks and any client contract change. For paired work, hand off the accepted server SHA to the extension's `ebuilder-server-parity` skill after merge. Never silently copy files or change the client lockfile as part of a server-only task.
