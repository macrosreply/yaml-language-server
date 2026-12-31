/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Red Hat. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { describe, it, before, after, afterEach, mock } from 'node:test';
import assert from 'assert';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { URI } from 'vscode-uri';
import type { FormattingOptions, TextEdit } from 'vscode-languageserver-types';
import type { CustomFormatterOptions } from '../src/index.js';
import type { LanguageHandlers } from '../src/languageserver/handlers/languageHandlers.js';
import type { SettingsState } from '../src/yamlSettings.js';
import { TextDocumentTestManager } from '../src/yamlSettings.js';
import { ServiceSetup } from './utils/serviceSetup.js';
import { setupLanguageService, setupTextDocument } from './utils/testHelper.js';

type LanguageHandlerWithConnection = {
  connection: {
    workspace: {
      getConfiguration: (
        item?: { section?: string; scopeUri?: string } | Array<{ section?: string; scopeUri?: string }>
      ) => Promise<unknown>;
    };
  };
};

describe('Formatter Tests', () => {
  let languageHandler: LanguageHandlers;
  let yamlSettings: SettingsState;

  afterEach(() => {
    mock.reset();
  });

  before(() => {
    const languageSettingsSetup = new ServiceSetup().withFormat();
    const { languageHandler: langHandler, yamlSettings: settings } = setupLanguageService(languageSettingsSetup.languageSettings);
    languageHandler = langHandler;
    yamlSettings = settings;
  });

  // Tests for formatter
  describe('Formatter', function () {
    describe('Test that formatter works with custom tags', function () {
      let prettierConfigDir: string;

      before(() => {
        prettierConfigDir = mkdtempSync(path.join(tmpdir(), 'yaml-formatter-'));
        writeFileSync(path.join(prettierConfigDir, '.prettierrc.json'), JSON.stringify({ printWidth: 130 }));
      });

      after(() => {
        rmSync(prettierConfigDir, { recursive: true, force: true });
      });

      function parseSetup(
        content: string,
        options: Partial<FormattingOptions | CustomFormatterOptions> = {},
        uri?: string
      ): Promise<TextEdit[]> {
        const testTextDocument = setupTextDocument(content, uri);
        yamlSettings.documents = new TextDocumentTestManager();
        (yamlSettings.documents as TextDocumentTestManager).set(testTextDocument);
        yamlSettings.yamlFormatterSettings = options as CustomFormatterOptions;
        return languageHandler.formatterHandler({
          options: options as FormattingOptions,
          textDocument: testTextDocument,
        });
      }

      function applyEdits(content: string, edits: TextEdit[]): string {
        return TextDocument.applyEdits(setupTextDocument(content), edits);
      }

      it('Ignores parser and plugins selected for YAML files by the Prettier config', async () => {
        const configDir = mkdtempSync(path.join(tmpdir(), 'yaml-formatter-parser-'));
        try {
          writeFileSync(
            path.join(configDir, '.prettierrc.json'),
            JSON.stringify({
              singleQuote: true,
              plugins: ['@macros-reply/prettier-plugin-ebuilder-yaml'],
              overrides: [{ files: ['*.yml'], options: { parser: 'ebuilder-yaml' } }],
            })
          );
          const content = `text: |
  \${{ $rootVars.showingRaw ? 'show_markdown' : 'show_raw' }}
title: \${{ format(  a,'x' ) }}
`;
          const edits = await parseSetup(content, { tabSize: 2 }, URI.file(path.join(configDir, 'test.yml')).toString());

          assert.equal(
            applyEdits(content, edits),
            `text: |
  \${{ $rootVars.showingRaw ? 'show_markdown' : 'show_raw' }}
title: \${{ format(a, 'x') }}
`
          );
        } finally {
          rmSync(configDir, { recursive: true, force: true });
        }
      });

      it('Formatting works without custom tags', async () => {
        const content = 'cwd: test';
        const edits = await parseSetup(content);
        console.dir({ edits });
        assert.notEqual(edits.length, 0);
        assert.equal(edits[0].newText, 'cwd: test\n');
      });

      it('Formatting can be disabled via language-overridable yaml.format.enable setting', async () => {
        const content = 'cwd: test\n    test: 2';
        const testTextDocument = setupTextDocument(content);
        yamlSettings.documents = new TextDocumentTestManager();
        (yamlSettings.documents as TextDocumentTestManager).set(testTextDocument);
        const connection = (languageHandler as unknown as LanguageHandlerWithConnection).connection;
        mock.method(connection.workspace, 'getConfiguration', () => Promise.resolve([{}, { 'yaml.format.enable': false }]));
        yamlSettings.hasConfigurationCapability = true;
        const edits = await languageHandler.formatterHandler({
          options: { tabSize: 2, insertSpaces: true },
          textDocument: testTextDocument,
        });
        assert.equal(edits.length, 0);
      });

      it('Formatting uses resource-scoped settings for each document', async () => {
        const content = 'root:\n  - child: "text"\n';
        const singleQuoteDocument = TextDocument.create('file:///workspace/single/test.yaml', 'yaml', 0, content);
        const doubleQuoteDocument = TextDocument.create('file:///workspace/double/test.yaml', 'yaml', 0, content);
        yamlSettings.documents = new TextDocumentTestManager();
        (yamlSettings.documents as TextDocumentTestManager).set(singleQuoteDocument);
        (yamlSettings.documents as TextDocumentTestManager).set(doubleQuoteDocument);
        yamlSettings.yamlFormatterSettings = { singleQuote: false, enable: true };
        yamlSettings.hasConfigurationCapability = true;

        const connection = (languageHandler as unknown as LanguageHandlerWithConnection).connection;
        const getConfiguration = mock.method(connection.workspace, 'getConfiguration', async (items) => {
          assert.ok(Array.isArray(items));
          assert.equal(items[0].section, 'yaml.format');
          assert.equal(items[1].section, '[yaml]');
          assert.equal(items[0].scopeUri, items[1].scopeUri);
          return [{ singleQuote: items[0].scopeUri?.includes('/single/') }, {}];
        });

        const singleQuoteEdits = await languageHandler.formatterHandler({
          options: { tabSize: 2, insertSpaces: true },
          textDocument: singleQuoteDocument,
        });
        const doubleQuoteEdits = await languageHandler.formatterHandler({
          options: { tabSize: 2, insertSpaces: true },
          textDocument: doubleQuoteDocument,
        });

        assert.equal(singleQuoteEdits[0].newText, "root:\n  - child: 'text'\n");
        assert.equal(doubleQuoteEdits.length, 0);
        assert.equal(getConfiguration.mock.callCount(), 2);
      });

      it('Formatting works with custom tags', async () => {
        const content = 'cwd:       !Test test';
        const edits = await parseSetup(content);
        assert.notEqual(edits.length, 0);
        assert.equal(edits[0].newText, 'cwd: !Test test\n');
      });

      it('Formatting wraps text', async () => {
        const content = `comments: >
                test test test test test test test test test test test test`;
        const edits = await parseSetup(content, {
          printWidth: 20,
          proseWrap: 'always',
        });
        assert.equal(edits[0].newText, 'comments: >\n  test test test\n  test test test\n  test test test\n  test test test\n');
      });

      it('Formatting handles trailing commas (enabled)', async () => {
        const content = `{
  key: 'value',
  food: 'raisins',
  airport: 'YYZ',
  lightened_bulb: 'illuminating',
}
`;
        const edits = await parseSetup(content, { singleQuote: true });
        assert.equal(edits.length, 0);
      });

      it('Formatting handles trailing commas (disabled)', async () => {
        const content = `{
  key: 'value',
  food: 'raisins',
  airport: 'YYZ',
  lightened_bulb: 'illuminating',
}
`;
        const edits = await parseSetup(content, {
          singleQuote: true,
          printWidth: 20,
          trailingComma: false,
        });
        assert.equal(
          edits[0].newText,
          `{
  key: 'value',
  food: 'raisins',
  airport: 'YYZ',
  lightened_bulb: 'illuminating'
}
`
        );
      });

      it('Formatting uses tabSize', async () => {
        const content = `map:
  k1: v1
  k2: v2
list:
  - item1
  - item2
`;

        const edits = await parseSetup(content, {
          tabSize: 5,
        });

        const expected = `map:
     k1: v1
     k2: v2
list:
     - item1
     - item2
`;
        assert.equal(edits[0].newText, expected);
      });

      it('Formatting uses tabWidth', async () => {
        const content = `map:
  k1: v1
  k2: v2
list:
  - item1
  - item2
`;

        const edits = await parseSetup(content, {
          tabWidth: 5,
        });

        const expected = `map:
     k1: v1
     k2: v2
list:
     - item1
     - item2
`;
        assert.equal(edits[0].newText, expected);
      });

      it('Formatting uses tabWidth over tabSize', async () => {
        const content = `map:
  k1: v1
  k2: v2
list:
  - item1
  - item2
`;

        const edits = await parseSetup(content, {
          tabSize: 3,
          tabWidth: 5,
        });

        const expected = `map:
     k1: v1
     k2: v2
list:
     - item1
     - item2
`;
        assert.equal(edits[0].newText, expected);
      });

      it('Formatting formats embedded JavaScript in block scalar expressions', async () => {
        const content = `- name: eb-error
  handler: |
    \${{
      $rootVars.error=$error.response?.data?.errorMessage??"error_unknown"
    }}
`;

        const edits = await parseSetup(content, {
          tabSize: 2,
          singleQuote: true,
          trailingComma: false,
        });

        const expected = `- name: eb-error
  handler: |
    \${{
      $rootVars.error = $error.response?.data?.errorMessage ?? 'error_unknown'
    }}
`;

        assert.equal(edits[0].newText, expected);
      });

      it('Formatting formats embedded JavaScript in inline expressions', async () => {
        const content = `handler: \${{$rootVars.error=$error.response?.data?.errorMessage??"error_unknown"}}\n`;

        const edits = await parseSetup(content, {
          tabSize: 2,
          singleQuote: true,
          trailingComma: false,
        });

        const expected = `handler: \${{ $rootVars.error = $error.response?.data?.errorMessage ?? 'error_unknown' }}\n`;

        assert.equal(edits[0].newText, expected);
      });

      it('Formatting puts standalone quoted expressions on one line beneath | regardless of JavaScript quotes', async () => {
        const content = [
          'a:',
          `  label: '\${{ $x ? "Yes" : "No" }}' # note`,
          '  items:',
          `    - '\${{ $y ? "a" : b }}'`,
          `    - key: "\${{ $z+1 }}"`,
          `  title: 'Hello \${{ $x ? "a" : b }}'`,
          '',
        ].join('\n');

        for (const tabSize of [2, 4]) {
          const options = { tabSize, singleQuote: true };
          const i = (n: number): string => ' '.repeat(n * tabSize);
          const expected = [
            'a:',
            `${i(1)}label: | # note`,
            `${i(2)}\${{ $x ? 'Yes' : 'No' }}`,
            `${i(1)}items:`,
            `${i(2)}- |`,
            `${i(3)}\${{ $y ? 'a' : b }}`,
            `${i(2)}- key: |`,
            `  ${i(3)}\${{ $z + 1 }}`,
            `${i(1)}title: 'Hello \${{ $x ? "a" : b }}'`,
            '',
          ].join('\n');

          const edits = await parseSetup(content, options);
          assert.equal(edits[0].newText, expected, `tabSize ${tabSize}`);
          assert.deepEqual(await parseSetup(expected, options), [], `stable with tabSize ${tabSize}`);
        }
      });

      it('Formatting decodes both YAML quote styles before converting expressions, but keeps flow values quoted', async () => {
        const content = [
          '"quoted key": "${{ user.name ?? \\"unknown\\" }}"',
          `test: '\${{ value ?? ''fallback'' }}'`,
          'handler: "${{ ()=>{return \\"two  spaces\\"}}}"',
          'flow: ["${{ user.name }}"]',
          'template: "${{ first }} and ${{ last }}"',
          'ordinary: "ordinary text"',
          '',
        ].join('\n');
        const expected = [
          '"quoted key": |',
          '  ${{ user.name ?? "unknown" }}',
          'test: |',
          '  ${{ value ?? "fallback" }}',
          'handler: |',
          '  ${{ ()=>{return "two  spaces"} }}',
          'flow: ["${{ user.name }}"]',
          'template: "${{ first }} and ${{ last }}"',
          'ordinary: "ordinary text"',
          '',
        ].join('\n');
        const options = { tabSize: 2, quoteStyle: 'preserve' } as const;

        assert.equal(applyEdits(content, await parseSetup(content, options)), expected);
        assert.deepEqual(await parseSetup(expected, options), []);
      });

      it('Formatting keeps inline SQL JavaScript on one line without dropping statement separators', async () => {
        const content = 'value: "${{ const x = ${myVar}; return x * 2 }}"\n';
        const expected = 'value: |\n  ${{ const x = ${myVar}; return x * 2 }}\n';
        const options = { tabSize: 2 };
        const uri = 'file:///workspace/configs/sql.yml';

        assert.equal(applyEdits(content, await parseSetup(content, options, uri)), expected);
        assert.deepEqual(await parseSetup(expected, options, uri), []);
      });

      it('Formatting keeps a quoted expression on one line beneath | even with prose wrapping enabled', async () => {
        const content = 'value: "${{ firstOption ?? secondOption ?? thirdOption ?? fourthOption }}" # note\n';
        const expected = 'value: | # note\n  ${{ firstOption ?? secondOption ?? thirdOption ?? fourthOption }}\n';
        const options = { tabSize: 2, printWidth: 24, proseWrap: 'always' };

        assert.equal(applyEdits(content, await parseSetup(content, options)), expected);
        assert.deepEqual(await parseSetup(expected, options), []);
      });

      it('Formatting does not add defensive leading semicolon for embedded arrow function expression', async () => {
        const content = `- path: ""
  redirect: |
    \${{
      from => {
        return { path: \`/inbox/\${from.params.inboxId}/tasks\` }
      }
    }}
`;

        const edits = await parseSetup(content, {
          tabSize: 2,
          singleQuote: true,
          trailingComma: false,
        });

        const expected = `- path: ''
  redirect: |
    \${{
      (from) => {
        return { path: \`/inbox/\${from.params.inboxId}/tasks\` }
      }
    }}
`;

        assert.equal(edits[0].newText, expected);
      });

      it('Formatting does not add defensive leading semicolon for embedded async arrow function', async () => {
        const content = `ebFormControl: |
  \${{
    async ({ $dependencies }) => {}
  }}
`;

        const edits = await parseSetup(content, {
          tabSize: 2,
          singleQuote: true,
          trailingComma: false,
        });

        const expected = `ebFormControl: |
  \${{
    async ({ $dependencies }) => {}
  }}
`;

        assert.equal(applyEdits(content, edits), expected);
      });

      it('Formatting does not add defensive leading semicolon for embedded template literal', async () => {
        const content = `emit:
  - name: eb-router-push
    params:
      path: \${{ \`/search/\${EB.utils.uuid()}\` }}
`;

        const edits = await parseSetup(content, {
          tabSize: 2,
          singleQuote: true,
          trailingComma: false,
        });

        const expected = `emit:
  - name: eb-router-push
    params:
      path: \${{ \`/search/\${EB.utils.uuid()}\` }}
`;

        assert.equal(applyEdits(content, edits), expected);
      });

      it('Formatting does not add defensive leading semicolon for embedded regex literal', async () => {
        const content = `rules:
  - required: true
  - max: 256
  - pattern: \${{ /^[a-zA-Z0-9_]+$/ }}
`;

        const edits = await parseSetup(content, {
          tabSize: 2,
          singleQuote: true,
          trailingComma: false,
        });

        const expected = `rules:
  - required: true
  - max: 256
  - pattern: \${{ /^[a-zA-Z0-9_]+$/ }}
`;

        assert.equal(applyEdits(content, edits), expected);
      });

      it('Formatting does not add defensive leading semicolon for embedded unary operator', async () => {
        const content = `initialState:
  businessNrTypeIdx: \${{ +$route.params.businessNrTypeIdx ?? null }}\n`;

        const edits = await parseSetup(content, {
          tabSize: 2,
          singleQuote: true,
          trailingComma: false,
        });

        const expected = `initialState:
  businessNrTypeIdx: \${{ +$route.params.businessNrTypeIdx ?? null }}\n`;

        assert.equal(applyEdits(content, edits), expected);
      });

      it('Formatting removes all semicolons from multi-line embedded statements', async () => {
        const content = `on:
  emit:
    - name: eb-logged-out
      handler: |
        \${{
          $rootVars.isLoggedIn = false
          $rootVars.viewingAllOf = null;
          $rootVars.currentSearchTerm = null;
        }}
`;

        const edits = await parseSetup(content, {
          tabSize: 2,
          singleQuote: true,
          trailingComma: false,
        });

        const expected = `on:
  emit:
    - name: eb-logged-out
      handler: |
        \${{
          $rootVars.isLoggedIn = false
          $rootVars.viewingAllOf = null
          $rootVars.currentSearchTerm = null
        }}
`;

        assert.equal(edits[0].newText, expected);
      });

      it('Formatting handles complex multi-statement embedded blocks with control flow', async () => {
        const content = `on:
  emit:
    - name: evt-init-current-user-storage
      handler: |
        \${{
          if (a) return;
          $rootVars.isLoggedIn = true;

          $rootStore.currentUser.id = +EB.auth.userContextPolicies.eClient.id;
          $rootStore.currentUser.username = EB.auth.userContextPolicies.eClient.username;
          $rootStore.currentUser.firstName = EB.auth.userContextPolicies.eClient.firstName;
          $rootStore.currentUser.lastName = EB.auth.userContextPolicies.eClient.lastName;
          $rootStore.currentUser.divisions = EB.auth.userContextPolicies.eClient.additions?.divisions ?? [];
          $rootStore.currentUser.inboxesCanBeAccessed = EB.auth.userContextPolicies.eClient.additions?.inboxesCanBeAccessed ?? [];

          EB.emitter.emit('eb-signal-subscribe', { channel: ['tab-infos'] });
          EB.emitter.emit('evt-load-current-user-rights');
        }}
`;

        const edits = await parseSetup(
          content,
          {
            tabSize: 2,
            singleQuote: true,
            trailingComma: false,
          },
          URI.file(path.join(prettierConfigDir, 'test.yaml')).toString()
        );

        const expected = `on:
  emit:
    - name: evt-init-current-user-storage
      handler: |
        \${{
          if (a) return
          $rootVars.isLoggedIn = true

          $rootStore.currentUser.id = +EB.auth.userContextPolicies.eClient.id
          $rootStore.currentUser.username = EB.auth.userContextPolicies.eClient.username
          $rootStore.currentUser.firstName = EB.auth.userContextPolicies.eClient.firstName
          $rootStore.currentUser.lastName = EB.auth.userContextPolicies.eClient.lastName
          $rootStore.currentUser.divisions = EB.auth.userContextPolicies.eClient.additions?.divisions ?? []
          $rootStore.currentUser.inboxesCanBeAccessed = EB.auth.userContextPolicies.eClient.additions?.inboxesCanBeAccessed ?? []

          EB.emitter.emit('eb-signal-subscribe', { channel: ['tab-infos'] })
          EB.emitter.emit('evt-load-current-user-rights')
        }}
`;

        assert.equal(edits[0].newText, expected);
      });

      it('Formatting handles large embedded blocks with comments and multiple blank lines', async () => {
        const content = `on:
  emit:
    - name: eb-logged-out
      handler: |
        \${{
          $rootVars.isLoggedIn = false;
          $rootVars.viewingAllOf = null;
          $rootVars.currentSearchTerm = null;

          $rootStore.currentUser.id = null;
          $rootStore.currentUser.username = null;
          $rootStore.currentUser.firstName = null;
          $rootStore.currentUser.lastName = null;
          $rootStore.currentUser.divisions = null;
          $rootStore.currentUser.inboxesCanBeAccessed = null;
          $rootStore.currentUser.rights = null;
          // reset user preferences
          $rootStore.currentUser.inboxViewConfigs.archive = null;
          $rootStore.currentUser.inboxViewConfigs.open = null;
          $rootStore.currentUser.inboxViewConfigs.reminder = null;
          $rootStore.currentUser.inboxViewConfigs.done = null;
          $rootStore.currentUser.inboxViewConfigs.set = null;
          $rootStore.currentUser.inboxViewConfigs.case = null;
          $rootStore.currentUser.inboxViewConfigs.searchDocument = null;
          $rootStore.currentUser.inboxViewConfigs.searchCase = null;
          $rootStore.currentUser.inboxViewConfigs.searchFile = null;

          $rootStore.currentUser.fileViewConfigs.open = null;
          $rootStore.currentUser.fileViewConfigs.reminder = null;
          $rootStore.currentUser.fileViewConfigs.done = null;
          $rootStore.currentUser.fileViewConfigs.all = null;
          $rootStore.currentUser.fileViewConfigs.hidden = null;


          EB.emitter.emit('eb-cache-invalid', { tags: ['*'] });
          EB.emitter.emit('eb-state-store-remove', { key: ['*', '!current-user', '!right-view', '!global-document-viewer'] });

          EB.storage.app().delete('local', '__eb_layout_sidebar_root-sidebar-menu_collapsed');
        }}
`;

        const edits = await parseSetup(
          content,
          {
            tabSize: 2,
            singleQuote: true,
            trailingComma: false,
          },
          URI.file(path.join(prettierConfigDir, 'test.yaml')).toString()
        );

        const expected = `on:
  emit:
    - name: eb-logged-out
      handler: |
        \${{
          $rootVars.isLoggedIn = false
          $rootVars.viewingAllOf = null
          $rootVars.currentSearchTerm = null

          $rootStore.currentUser.id = null
          $rootStore.currentUser.username = null
          $rootStore.currentUser.firstName = null
          $rootStore.currentUser.lastName = null
          $rootStore.currentUser.divisions = null
          $rootStore.currentUser.inboxesCanBeAccessed = null
          $rootStore.currentUser.rights = null
          // reset user preferences
          $rootStore.currentUser.inboxViewConfigs.archive = null
          $rootStore.currentUser.inboxViewConfigs.open = null
          $rootStore.currentUser.inboxViewConfigs.reminder = null
          $rootStore.currentUser.inboxViewConfigs.done = null
          $rootStore.currentUser.inboxViewConfigs.set = null
          $rootStore.currentUser.inboxViewConfigs.case = null
          $rootStore.currentUser.inboxViewConfigs.searchDocument = null
          $rootStore.currentUser.inboxViewConfigs.searchCase = null
          $rootStore.currentUser.inboxViewConfigs.searchFile = null

          $rootStore.currentUser.fileViewConfigs.open = null
          $rootStore.currentUser.fileViewConfigs.reminder = null
          $rootStore.currentUser.fileViewConfigs.done = null
          $rootStore.currentUser.fileViewConfigs.all = null
          $rootStore.currentUser.fileViewConfigs.hidden = null

          EB.emitter.emit('eb-cache-invalid', { tags: ['*'] })
          EB.emitter.emit('eb-state-store-remove', { key: ['*', '!current-user', '!right-view', '!global-document-viewer'] })

          EB.storage.app().delete('local', '__eb_layout_sidebar_root-sidebar-menu_collapsed')
        }}
`;

        assert.equal(edits[0].newText, expected);
      });

      it('Formatting corrects indent of closing delimiter to match opening', async () => {
        const content = `handler: |
  \${{
    $rootVars.isLoggedIn = false;
    $rootVars.viewingAllOf = null;
    }}
`;

        const edits = await parseSetup(content, {
          tabSize: 2,
          singleQuote: true,
          trailingComma: false,
        });

        const expected = `handler: |
  \${{
    $rootVars.isLoggedIn = false
    $rootVars.viewingAllOf = null
  }}
`;

        assert.equal(edits[0].newText, expected);
      });

      it('Formatting removes trailing spaces after closing delimiter', async () => {
        const content = `handler: |
  \${{
    $rootVars.test = 1;
    }}   
`;

        const edits = await parseSetup(content, {
          tabSize: 2,
          singleQuote: true,
          trailingComma: false,
        });

        const expected = `handler: |
  \${{
    $rootVars.test = 1
  }}
`;

        assert.equal(edits[0].newText, expected);
      });

      it('Formatting collapses multi-line formatted inline expressions to single line', async () => {
        const content = `rootMemo:
  itemIds: \${{ ($route.query.itemIds ?? '').split(',')    .map((x) => parseInt(x)).filter((x) => !isNaN(x)) }}\n`;

        const edits = await parseSetup(content, {
          tabSize: 2,
          singleQuote: true,
          trailingComma: false,
        });

        const output = edits[0].newText;

        // Verify extra spaces are removed
        assert.ok(!output.includes("split(',')    .map"), 'Should remove extra spaces');

        // Verify it stays on a single line (inline)
        const lines = output.split('\n');
        const itemIdLine = lines.find((line) => line.includes('itemIds:'));
        assert.ok(itemIdLine, 'Should have itemIds line');

        // Should contain formatted expression on same line
        assert.ok(itemIdLine.includes('${{ '), 'Should have opening delimiter');
        assert.ok(itemIdLine.includes(' }}'), 'Should have closing delimiter');

        // Verify method chain is properly formatted
        assert.ok(itemIdLine.includes('.split'), 'Should have split method');
        assert.ok(itemIdLine.includes('.map'), 'Should have map method');
        assert.ok(itemIdLine.includes('.filter'), 'Should have filter method');
      });

      it('Formatting does not add spaces when collapsing multi-line function arguments', async () => {
        const content = `name: eb-if
props:
  checks:
    - \${{ [EB.constant.REVIEWED_PAID_IDX.REVIEWED, EB.constant.REVIEWED_PAID_IDX.REVIEWED_AND_PAID].includes($ctx.$parent.record.reviewedAndPaidIdx) }}\n`;

        const edits = await parseSetup(content, {
          tabSize: 2,
          singleQuote: true,
          trailingComma: false,
        });

        const output = applyEdits(content, edits);

        // Verify no extra spaces were added around function arguments
        assert.ok(!output.includes('includes( '), 'Should not add space after opening paren');
        assert.ok(!output.includes(' )'), 'Should not add space before closing paren');

        // Verify the expression stayed on one line
        const lines = output.split('\n');
        const checkLine = lines.find((line) => line.includes('checks:'));
        if (checkLine) {
          const nextLine = lines[lines.indexOf(checkLine) + 1];
          assert.ok(nextLine.includes('.includes'), 'Should have includes method call');
          assert.ok(nextLine.includes('$ctx.$parent.record.reviewedAndPaidIdx'), 'Should maintain argument');
        }
      });

      it('Formatting preserves spaces around ternary operators in inline embedded expressions', async () => {
        const content = `name: |
  \${{ $dependencies.targetLanguages.length && $dependencies.targetLanguages.includes('fr') ? 'eb-text' : 'eb-hidden' }}
`;

        const testTextDocument = setupTextDocument(content, 'file:///workspace/sample.yml');
        yamlSettings.documents = new TextDocumentTestManager();
        (yamlSettings.documents as TextDocumentTestManager).set(testTextDocument);
        yamlSettings.yamlFormatterSettings = { singleQuote: true, trailingComma: false };

        const edits = await languageHandler.formatterHandler({
          options: { tabSize: 2, insertSpaces: true, singleQuote: true, trailingComma: false },
          textDocument: testTextDocument,
        });

        const output = applyEdits(content, edits);
        assert.ok(output.includes(" ? 'eb-text' : 'eb-hidden'"), 'Should preserve spaces around ternary operators');
      });

      it('Formatting does not add spaces before chained method calls in template literals', async () => {
        const content = `params:
  url: \${{ \`\${location.origin}\${location.pathname}#/documents/\${$event.documents.map((doc) => doc.documentId).join(',')}\` }}
`;

        const testTextDocument = setupTextDocument(content, 'file:///workspace/sample.yml');
        yamlSettings.documents = new TextDocumentTestManager();
        (yamlSettings.documents as TextDocumentTestManager).set(testTextDocument);
        yamlSettings.yamlFormatterSettings = { singleQuote: true, trailingComma: false };

        const edits = await languageHandler.formatterHandler({
          options: { tabSize: 2, insertSpaces: true, singleQuote: true, trailingComma: false },
          textDocument: testTextDocument,
        });

        const output = applyEdits(content, edits);
        assert.ok(!output.includes('documents .map'), 'Should not add space before .map');
        assert.ok(!output.includes(') .join'), 'Should not add space before .join');
        assert.ok(output.includes('documents.map((doc) => doc.documentId).join'), 'Should keep chained calls compact');
      });

      it('Formatting handles ${variable} syntax in SQL config files (multi-line)', async () => {
        const content = `key: bestandIdxs
jsExpression: |
  \${{
      const bestandIdxs = \${allRowsBestandIdx}?.map(({ bestandIdx }) => bestandIdx) ?? [];
      return {
        arr: bestandIdxs.length > 0 ? bestandIdxs : null,
        count: bestandIdxs.length
      };
  }}
`;

        const testTextDocument = setupTextDocument(content, 'file:///workspace/configs/sql.test.yml');
        yamlSettings.documents = new TextDocumentTestManager();
        (yamlSettings.documents as TextDocumentTestManager).set(testTextDocument);
        yamlSettings.yamlFormatterSettings = { singleQuote: true, trailingComma: false };

        const edits = await languageHandler.formatterHandler({
          options: { tabSize: 2, insertSpaces: true, singleQuote: true, trailingComma: false },
          textDocument: testTextDocument,
        });

        const expected = `key: bestandIdxs
jsExpression: |
  \${{
    const bestandIdxs =
      \${allRowsBestandIdx}?.map(({ bestandIdx }) => bestandIdx) ?? []
    return {
      arr: bestandIdxs.length > 0 ? bestandIdxs : null,
      count: bestandIdxs.length
    }
  }}
`;

        assert.equal(edits[0].newText, expected);
      });

      it('Formatting treats configs/sql.yml and configs/sql.yaml as SQL config files', async () => {
        const content = `key: divisionIdxCondition
jsExpression: |
  \${{
      return !!\${divisionIdx} ? 'yes' : 'no';
  }}
`;
        const expected = `key: divisionIdxCondition
jsExpression: |
  \${{
    return !!\${divisionIdx} ? 'yes' : 'no'
  }}
`;

        const formatAt = async (uri: string): Promise<string> => {
          const testTextDocument = setupTextDocument(content, uri);
          yamlSettings.documents = new TextDocumentTestManager();
          (yamlSettings.documents as TextDocumentTestManager).set(testTextDocument);
          yamlSettings.yamlFormatterSettings = { singleQuote: true, trailingComma: false };
          const edits = await languageHandler.formatterHandler({
            options: { tabSize: 2, insertSpaces: true, singleQuote: true, trailingComma: false },
            textDocument: testTextDocument,
          });
          return edits.length ? edits[0].newText : content;
        };

        assert.equal(await formatAt('file:///workspace/configs/sql.yml'), expected);
        assert.equal(await formatAt('file:///workspace/configs/sql.yaml'), expected);
        // Control: not an SQL config, so the eBuilder placeholder stays invalid JS and the block is untouched.
        assert.equal(await formatAt('file:///workspace/configs/sqlx.yml'), content);
      });

      it('Formatting handles ${variable} syntax in SQL config files (inline)', async () => {
        const content = `key: test
value: \${{ const x = \${myVar} + 1; return x * 2 }}
`;

        const testTextDocument = setupTextDocument(content, 'file:///workspace/configs/sql.example.yml');
        yamlSettings.documents = new TextDocumentTestManager();
        (yamlSettings.documents as TextDocumentTestManager).set(testTextDocument);
        yamlSettings.yamlFormatterSettings = { singleQuote: true, trailingComma: false };

        const edits = await languageHandler.formatterHandler({
          options: { tabSize: 2, insertSpaces: true, singleQuote: true, trailingComma: false },
          textDocument: testTextDocument,
        });

        const expected = `key: test
value: \${{ const x = \${myVar} + 1
return x * 2 }}
`;

        assert.equal(edits[0].newText, expected);
      });

      it('Formatting preserves escaped ${variable} syntax in SQL string literals', async () => {
        const content = `key: registerIdxFilter
jsExpression: |
  \${{
    if (\${registerIdx} != null) {
      return 'AND EC_DOKTYP.REGISTER_IDX = \\\${registerIdx}'
    }
    return ''
  }}
`;

        const testTextDocument = setupTextDocument(content, 'file:///workspace/configs/sql.filters.yml');
        yamlSettings.documents = new TextDocumentTestManager();
        (yamlSettings.documents as TextDocumentTestManager).set(testTextDocument);
        yamlSettings.yamlFormatterSettings = { singleQuote: true, trailingComma: false };

        const edits = await languageHandler.formatterHandler({
          options: { tabSize: 2, insertSpaces: true, singleQuote: true, trailingComma: false },
          textDocument: testTextDocument,
        });

        const expected = `key: registerIdxFilter
jsExpression: |
  \${{
    if (\${registerIdx} != null) {
      return 'AND EC_DOKTYP.REGISTER_IDX = \\\${registerIdx}'
    }
    return ''
  }}
`;

        assert.equal(applyEdits(content, edits), expected);
      });

      it('Formatting preserves ${} in template literals in SQL config files', async () => {
        const content = `key: test
value: |
  \${{
      const url = \`/api/\${endpoint}/\${id}\`;
      const result = \${data}?.value ?? null;
      return url + result;
  }}
`;

        const testTextDocument = setupTextDocument(content, 'file:///workspace/configs/sql.data.yml');
        yamlSettings.documents = new TextDocumentTestManager();
        (yamlSettings.documents as TextDocumentTestManager).set(testTextDocument);
        yamlSettings.yamlFormatterSettings = { singleQuote: true, trailingComma: false };

        const edits = await languageHandler.formatterHandler({
          options: { tabSize: 2, insertSpaces: true, singleQuote: true, trailingComma: false },
          textDocument: testTextDocument,
        });

        const expected = `key: test
value: |
  \${{
    const url = \`/api/\${endpoint}/\${id}\`
    const result = \${data}?.value ?? null
    return url + result
  }}
`;

        assert.equal(edits[0].newText, expected);
      });

      it('Formatting handles nested ${variable} inside template expressions in SQL config files', async () => {
        const content = `jsExpression: |
  \${{
    switch (\${functionId}) {
      case 'showChecklist':
        return $EB_CONSTANT(ACTION_IDX.WF_SHOW);
      case 'editChecklist':
        return $EB_CONSTANT(ACTION_IDX.WF_EDIT);
      case 'showChecklistList':
        return $EB_CONSTANT(ACTION_IDX.WF_SHOW_ASSIGNED_CHK);
      case 'showToDo':
        return $EB_CONSTANT(ACTION_IDX.WF_SHOW);
      case 'editToDo':
        return $EB_CONSTANT(ACTION_IDX.WF_EDIT);
      case 'showWorkflowList':
        return $EB_CONSTANT(ACTION_IDX.WF_SHOW_ASSIGNED_WF);
      default:
        throw new Error(\`Invalid functionId: \${\${functionId}}\`);
    }
  }}
`;

        const testTextDocument = setupTextDocument(content, 'file:///workspace/configs/sql.workflow.yml');
        yamlSettings.documents = new TextDocumentTestManager();
        (yamlSettings.documents as TextDocumentTestManager).set(testTextDocument);
        yamlSettings.yamlFormatterSettings = { singleQuote: true, trailingComma: false };

        const edits = await languageHandler.formatterHandler({
          options: { tabSize: 2, insertSpaces: true, singleQuote: true, trailingComma: false },
          textDocument: testTextDocument,
        });

        const expected = `jsExpression: |
  \${{
    switch (\${functionId}) {
      case 'showChecklist':
        return $EB_CONSTANT(ACTION_IDX.WF_SHOW)
      case 'editChecklist':
        return $EB_CONSTANT(ACTION_IDX.WF_EDIT)
      case 'showChecklistList':
        return $EB_CONSTANT(ACTION_IDX.WF_SHOW_ASSIGNED_CHK)
      case 'showToDo':
        return $EB_CONSTANT(ACTION_IDX.WF_SHOW)
      case 'editToDo':
        return $EB_CONSTANT(ACTION_IDX.WF_EDIT)
      case 'showWorkflowList':
        return $EB_CONSTANT(ACTION_IDX.WF_SHOW_ASSIGNED_WF)
      default:
        throw new Error(\`Invalid functionId: \${\${functionId}}\`)
    }
  }}
`;

        assert.equal(edits[0].newText, expected);
      });

      it('Formatting preserves $EB_CONSTANT/$EB_CONTEXT placeholders on one line in SQL config files', async () => {
        const content = `jsExpression: |
  \${{
    if (\${userView} === $EB_CONSTANT(USER_VIEW.PEKA)) {
      return \`AND eca.geschnotyp_idx IN (\${$EB_CONSTANT(GESCHNOTYP.PEKA_VERSNR)}, \${$EB_CONSTANT(GESCHNOTYP.PEKA_KASSENNR)})\`;
    }
    if (\${ctxValue} === $EB_CONTEXT(USER_ID)) {
      return 'ok';
    }
  }}
`;

        const testTextDocument = setupTextDocument(content, 'file:///workspace/configs/sql.placeholders.yml');
        yamlSettings.documents = new TextDocumentTestManager();
        (yamlSettings.documents as TextDocumentTestManager).set(testTextDocument);
        yamlSettings.yamlFormatterSettings = { singleQuote: true, trailingComma: false };

        const edits = await languageHandler.formatterHandler({
          options: { tabSize: 2, insertSpaces: true, singleQuote: true, trailingComma: false },
          textDocument: testTextDocument,
        });

        const output = edits[0].newText;
        assert.ok(output.includes('$EB_CONSTANT(GESCHNOTYP.PEKA_VERSNR)'), 'Should preserve first $EB_CONSTANT placeholder');
        assert.ok(output.includes('$EB_CONSTANT(GESCHNOTYP.PEKA_KASSENNR)'), 'Should preserve second $EB_CONSTANT placeholder');
        assert.ok(output.includes('$EB_CONTEXT(USER_ID)'), 'Should preserve $EB_CONTEXT placeholder');
        assert.ok(!output.includes('$EB_CONSTANT(\n'), 'Should not break $EB_CONSTANT across lines');
        assert.ok(!output.includes('$EB_CONTEXT(\n'), 'Should not break $EB_CONTEXT across lines');
      });

      it('Formatting does not corrupt SQL placeholders when many $EB_CONSTANT tokens exist', async () => {
        const content = `jsExpression: |
  \${{
    if (\${userView} === $EB_CONSTANT(USER_VIEW.EDOSSIER)) {
      return \`AND eca.geschnotyp_idx = \${$EB_CONSTANT(GESCHNOTYP.PERSNO)}\`;
    }

    if (\${userView} === $EB_CONSTANT(USER_VIEW.EDOSSIER_SOBA)) {
      return \`AND eca.geschnotyp_idx = \${$EB_CONSTANT(GESCHNOTYP.PERSNO_SOBA)}\`;
    }

    if (\${userView} === $EB_CONSTANT(USER_VIEW.PEKA)) {
      return \`AND eca.geschnotyp_idx IN (\${$EB_CONSTANT(GESCHNOTYP.PEKA_VERSNR)}, \${$EB_CONSTANT(GESCHNOTYP.PEKA_KASSENNR)})\`;
    }

    if (\${userView} === $EB_CONSTANT(USER_VIEW.BROKER)) {
      return \`AND eca.geschnotyp_idx IN (\${$EB_CONSTANT(GESCHNOTYP.BRO_HBM)}, \${$EB_CONSTANT(GESCHNOTYP.BRO_PERS)})\`;
    }

    if (\${userView} === $EB_CONSTANT(USER_VIEW.SAP)) {
      return \`AND eca.geschnotyp_idx = \${$EB_CONSTANT(GESCHNOTYP.SAP_BK)}\`;
    }

    if (\${userView} === $EB_CONSTANT(USER_VIEW.KLMGT)) {
      return \`AND eca.geschnotyp_idx = \${$EB_CONSTANT(GESCHNOTYP.KLMGT)}\`;
    }

    if (\${userView} === $EB_CONSTANT(USER_VIEW.HYPO)) {
      return \`AND eca.geschnotyp_idx = \${$EB_CONSTANT(GESCHNOTYP.HYPO_DOSSIER)}\`;
    }

    if (\${userView} === $EB_CONSTANT(USER_VIEW.BAM)) {
      return \`AND eca.geschnotyp_idx = \${$EB_CONSTANT(GESCHNOTYP.BAM)}\`;
    }

    return \`AND eca.geschnotyp_idx NOT IN (\${$EB_CONSTANT(GESCHNOTYP.PERSNO)}, \${$EB_CONSTANT(GESCHNOTYP.PERSNO_SOBA)}, \${$EB_CONSTANT(GESCHNOTYP.PEKA_VERSNR)}, \${$EB_CONSTANT(GESCHNOTYP.PEKA_KASSENNR)}, \${$EB_CONSTANT(GESCHNOTYP.BRO_HBM)}, \${$EB_CONSTANT(GESCHNOTYP.SAP_BK)}, \${$EB_CONSTANT(GESCHNOTYP.KLMGT)}, \${$EB_CONSTANT(GESCHNOTYP.HYPO_DOSSIER)}, \${$EB_CONSTANT(GESCHNOTYP.BRO_PERS)}, \${$EB_CONSTANT(GESCHNOTYP.BAM)})\`;
  }}
`;

        const testTextDocument = setupTextDocument(content, 'file:///workspace/configs/sql.large-placeholders.yml');
        yamlSettings.documents = new TextDocumentTestManager();
        (yamlSettings.documents as TextDocumentTestManager).set(testTextDocument);
        yamlSettings.yamlFormatterSettings = { singleQuote: true, trailingComma: false, printWidth: 80 };

        const edits = await languageHandler.formatterHandler({
          options: { tabSize: 2, insertSpaces: true, singleQuote: true, trailingComma: false, printWidth: 80 },
          textDocument: testTextDocument,
        });

        const output = edits[0].newText;
        assert.ok(!output.includes(')000'), 'Should not append numeric suffixes like 000');
        assert.ok(!output.includes(')111'), 'Should not append numeric suffixes like 111');
        assert.ok(output.includes('$EB_CONSTANT(USER_VIEW.SAP)'), 'Should preserve USER_VIEW.SAP placeholder');
        assert.ok(output.includes('$EB_CONSTANT(GESCHNOTYP.SAP_BK)'), 'Should preserve GESCHNOTYP.SAP_BK placeholder');
      });

      it('Formatting does NOT handle ${variable} syntax in non-SQL config files', async () => {
        const content = `key: test
value: \${{ const x = \${myVar} + 1 }}
`;

        const testTextDocument = setupTextDocument(content, 'file:///workspace/test.yml');
        yamlSettings.documents = new TextDocumentTestManager();
        (yamlSettings.documents as TextDocumentTestManager).set(testTextDocument);
        yamlSettings.yamlFormatterSettings = { singleQuote: true, trailingComma: false };

        const edits = await languageHandler.formatterHandler({
          options: { tabSize: 2, insertSpaces: true, singleQuote: true, trailingComma: false },
          textDocument: testTextDocument,
        });

        // For non-SQL config files, ${myVar} is invalid syntax, so formatting should fail gracefully
        // and the original content should be preserved
        const expected = `key: test
value: \${{ const x = \${myVar} + 1 }}
`;

        assert.equal(applyEdits(content, edits), expected);
      });

      it('Formatting handles ${variable} with typeof operator in SQL config files (block scalar)', async () => {
        const content = `pre:
  - key: bpNrFromLabel
    checksBefore:
      - if: \${{ typeof \${bpLabel} !== 'undefined'   }}
    jsExpression: |
      \${{
        const bpNrPart = \${bpLabel}.split('-')[0]?.trim() || '';
        
        if (!bpNrPart) {
          throwEBResponseException("");   
          return;
        }
      }}
`;

        const testTextDocument = setupTextDocument(content, 'file:///workspace/configs/sql.ebuilder.yml');
        yamlSettings.documents = new TextDocumentTestManager();
        (yamlSettings.documents as TextDocumentTestManager).set(testTextDocument);
        yamlSettings.yamlFormatterSettings = { singleQuote: true, trailingComma: false };

        const edits = await languageHandler.formatterHandler({
          options: { tabSize: 2, insertSpaces: true, singleQuote: true, trailingComma: false },
          textDocument: testTextDocument,
        });

        const expected = `pre:
  - key: bpNrFromLabel
    checksBefore:
      - if: \${{ typeof \${bpLabel} !== 'undefined' }}
    jsExpression: |
      \${{
        const bpNrPart = \${bpLabel}.split('-')[0]?.trim() || ''

        if (!bpNrPart) {
          throwEBResponseException('')
          return
        }
      }}
`;

        assert.equal(edits[0].newText, expected);
      });

      it("Formatting doesn't replace escaped newlines with real ones", async () => {
        const content = `- name: Example task
  set_fact:
    my_var: "{{ content | regex_replace('\\\\\\\\n', '\\n') }}"
`;

        const edits = await parseSetup(content, {
          tabSize: 1,
          tabWidth: 2,
        });

        assert.equal(edits.length, 0, `Edits: ${JSON.stringify(edits)}`);
      });
      it("Formatting doesn't strip trailing zeros of floats", async () => {
        const content = `value: 1.0e+4
`;

        const edits = await parseSetup(content, {
          tabSize: 1,
          tabWidth: 2,
        });

        assert.equal(edits.length, 0, `Edits: ${JSON.stringify(edits)}`);
      });
      it("Formatting doesn't convert long integers to floats", async () => {
        const content = `value: 12345678901234567890
`;

        const edits = await parseSetup(content, {
          tabSize: 1,
          tabWidth: 2,
        });

        assert.equal(edits.length, 0, `Edits: ${JSON.stringify(edits)}`);
      });
      it("Formatting respects 'no prose wrap' setting", async () => {
        const content = `value: aaaa aaaa aaaa aaaa aaaa aaaa aaaa aaaa aaaa aaaa aaaa aaaa aaaa aaaa aaaa aaaa aaaa aaaa aaaa aaaa aaaa aaaa aaaa
`;

        const edits = await parseSetup(content, {
          tabSize: 1,
          tabWidth: 2,
          proseWrap: 'never',
        });

        assert.equal(edits.length, 0, `Edits: ${JSON.stringify(edits)}`);

        const edits2 = await parseSetup(content, {
          tabSize: 1,
          tabWidth: 2,
          proseWrap: 'preserve',
        });

        assert.equal(edits2.length, 0, `Edits: ${JSON.stringify(edits)}`);
      });
      it('Formatting keeps comments on the same line', async () => {
        const content = `0002-https-from-avdpool-to-server: # Allow HTTPS access from AVD Pool 2 to Qlik server
  name: 0002-https-from-avdpool-to-server
  source_addresses:
    - 1.2.3.4/32
  protocols:
    - TCP
  destination_ports:
    - "443"
  destination_addresses:
    - 4.5.6.7/32
`;

        const edits = await parseSetup(content, {
          tabSize: 1,
          tabWidth: 2,
        });

        assert.equal(edits.length, 0, `Edits: ${JSON.stringify(edits)}`);
      });
      it('Formatting converts quotations', async () => {
        const content = `root:
  - it: "should include default selector"
`;
        const expected = `root:
  - it: 'should include default selector'
`;

        const edits = await parseSetup(content, {
          tabSize: 1,
          tabWidth: 2,
          singleQuote: true,
        });

        assert.equal(edits[0].newText, expected);
      });

      it('preserves mixed quote styles and escapes in keys and values while formatting', async () => {
        const content = String.raw`root:
    'single key':   "say \"hi\""
    "double key":   'don''t'
    shared:   !tag &item 'keep' # comment
    alias:    *item
    flow: [ 'one', "two",plain ]
`;
        const expected = String.raw`root:
  'single key': "say \"hi\""
  "double key": 'don''t'
  shared: !tag &item 'keep' # comment
  alias: *item
  flow: ['one', "two", plain]
`;

        for (const singleQuote of [false, true]) {
          const options = { tabSize: 2, quoteStyle: 'preserve' as const, singleQuote };
          assert.equal((await parseSetup(content, options))[0]?.newText, expected);
          assert.deepEqual(await parseSetup(expected, options), []);
        }
      });

      it('consistently uses the preferred quote even when the string contains quotes', async () => {
        const content = String.raw`a: "say \"hi\""
b: 'don''t'
c: 'C:\path "x"'
d: "tab\t'q'"
e: "plain"
`;
        const single = String.raw`a: 'say "hi"'
b: 'don''t'
c: 'C:\path "x"'
d: "tab\t'q'"
e: 'plain'
`;
        const double = String.raw`a: "say \"hi\""
b: "don't"
c: "C:\\path \"x\""
d: "tab\t'q'"
e: "plain"
`;

        assert.equal((await parseSetup(content, { quoteStyle: 'consistent', singleQuote: true }))[0]?.newText, single);
        assert.equal((await parseSetup(content, { quoteStyle: 'consistent', singleQuote: false }))[0]?.newText, double);
      });

      it('converts escaped backslashes and quotes to single quotes, keeping other escapes double-quoted', async () => {
        const content = String.raw`path: "C:\\Path\\to\\Documents\\myFile.txt"
mixed: "C:\\it's \"here\""
newline: "first line\nsecond line"
`;
        const expected = String.raw`path: 'C:\Path\to\Documents\myFile.txt'
mixed: 'C:\it''s "here"'
newline: "first line\nsecond line"
`;

        const options = { quoteStyle: 'consistent' as const, singleQuote: true };
        assert.equal((await parseSetup(content, options))[0]?.newText, expected);
        assert.deepEqual(await parseSetup(expected, options), []);
      });

      it('avoids escapes by default, preferring the singleQuote setting otherwise', async () => {
        const content = String.raw`a: "say \"hi\""
b: 'don''t'
c: "plain"
`;

        const preferDouble = String.raw`a: 'say "hi"'
b: "don't"
c: "plain"
`;
        const preferSingle = String.raw`a: 'say "hi"'
b: "don't"
c: 'plain'
`;

        // Prettier picks whichever quote needs fewer escapes; singleQuote only applies to the rest.
        assert.equal((await parseSetup(content, { quoteStyle: 'avoidEscapes' }))[0]?.newText, preferDouble);
        assert.equal((await parseSetup(content, { quoteStyle: 'avoidEscapes', singleQuote: true }))[0]?.newText, preferSingle);
        // Unset or invalid quoteStyle behaves like avoidEscapes.
        assert.equal((await parseSetup(content, {}))[0]?.newText, preferDouble);
        assert.equal((await parseSetup(content, { quoteStyle: null, singleQuote: true }))[0]?.newText, preferSingle);
      });

      it('keeps line wrapping when changing the quote style of long strings', async () => {
        const content = String.raw`single: 'don''t wrap this sentence it''s far too long for the width'
double: "say \"hi\" to everyone in this sentence that is far too long"
`;
        const options = { tabSize: 2, proseWrap: 'always', printWidth: 30 };

        assert.equal(
          (await parseSetup(content, { ...options, quoteStyle: 'consistent', singleQuote: true }))[0]?.newText,
          String.raw`single:
  'don''t wrap this sentence
  it''s far too long for the
  width'
double:
  'say "hi" to everyone in
  this sentence that is far
  too long'
`
        );
        assert.equal(
          (await parseSetup(content, { ...options, quoteStyle: 'consistent' }))[0]?.newText,
          String.raw`single:
  "don't wrap this sentence
  it's far too long for the
  width"
double:
  "say \"hi\" to everyone in
  this sentence that is far
  too long"
`
        );
      });

      it('preserves quote styles when reflowing multiline scalars', async () => {
        const content = String.raw`root:
    single: 'it''s a long
             example'
    double: "one\
             two"
`;
        const expected = String.raw`root:
  single: 'it''s a long example'
  double: "one\
    two"
`;

        const edits = await parseSetup(content, { tabSize: 2, quoteStyle: 'preserve', proseWrap: 'never' });
        assert.equal(edits[0]?.newText, expected);
      });

      it("Formatting empty doc doesn't do anything", async () => {
        const content = `
`;
        const expected = ``;

        const edits = await parseSetup(content, {
          tabSize: 1,
          tabWidth: 2,
          singleQuote: true,
        });

        assert.equal(edits[0].newText, expected);
      });

      it('Comments separated by blank lines do not inherit indentation of previous lines', async () => {
        const content = `# Section 1

variables:
  - "C"
  - 1
  - false
  # four: true

# Section 2

more_variables:
  - "A"
  - 2
`;

        const edits = await parseSetup(content, {
          tabSize: 1,
          tabWidth: 2,
        });

        assert.equal(edits.length, 0, `Edits: ${JSON.stringify(edits)}`);
      });
    });
  });
});
