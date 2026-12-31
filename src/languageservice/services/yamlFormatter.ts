/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Red Hat, Inc. All rights reserved.
 *  Copyright (c) Adam Voss. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { FormattingOptions } from 'vscode-languageserver-types';
import { Range, Position, TextEdit } from 'vscode-languageserver-types';
import type { CustomFormatterOptions, LanguageSettings } from '../yamlLanguageService.js';
import type { Options } from 'prettier';
import { resolveConfig } from 'prettier';
import { formatEbuilderYaml, pickStyleOptions, quoteStyles } from '@macros-reply/prettier-plugin-ebuilder-yaml';
import type { EbuilderYamlFormatOptions } from '@macros-reply/prettier-plugin-ebuilder-yaml';
import type { TextDocument } from 'vscode-languageserver-textdocument';
import { URI } from 'vscode-uri';

/**
 * Formats eBuilder YAML with `@macros-reply/prettier-plugin-ebuilder-yaml`, so the editor and
 * `prettier --check` in the CLI/CI produce identical output.
 */
export class YAMLFormatter {
  private formatterEnabled = true;

  private static readonly INDENT_FALLBACK = 2;

  public configure(shouldFormat: LanguageSettings): void {
    if (shouldFormat) {
      this.formatterEnabled = shouldFormat.format;
    }
  }

  public async format(
    document: TextDocument,
    options: Partial<FormattingOptions> & CustomFormatterOptions = {}
  ): Promise<TextEdit[]> {
    if (!this.formatterEnabled) {
      return [];
    }

    try {
      const text = document.getText();
      const formatted = await formatEbuilderYaml(text, await this.getFormatOptions(document.uri, options));

      if (formatted === text) {
        return [];
      }

      return [TextEdit.replace(Range.create(Position.create(0, 0), document.positionAt(text.length)), formatted)];
    } catch (error) {
      console.error('Error formatting document:\n' + document.uri.toString() + '\nError message:\n' + error);
      return [];
    }
  }

  private async getFormatOptions(
    uri: string,
    options: Partial<FormattingOptions> & CustomFormatterOptions
  ): Promise<EbuilderYamlFormatOptions> {
    const documentUri = URI.parse(uri);
    // Resolve prettier config only for real file URIs.
    // Synthetic/test URIs should rely on explicit formatter options/defaults.
    // The plugin only reads style options, so a parser or plugins selected for YAML files are ignored.
    const resolvedConfig: Options = (documentUri.scheme === 'file' ? await resolveConfig(documentUri.fsPath) : null) ?? {};

    return {
      ...pickStyleOptions(resolvedConfig),
      filepath: documentUri.path,
      yamlQuoteStyle: quoteStyles.includes(options.quoteStyle) ? options.quoteStyle : 'avoidEscapes',
      // Prefer resolved Prettier config; use request options only as fallback.
      tabWidth: resolvedConfig.tabWidth ?? (options.tabWidth as number) ?? options.tabSize ?? YAMLFormatter.INDENT_FALLBACK,
      singleQuote: resolvedConfig.singleQuote ?? options.singleQuote,
      bracketSpacing: resolvedConfig.bracketSpacing ?? options.bracketSpacing,
      // 'preserve' is the default for Options.proseWrap. See also server.ts
      proseWrap:
        resolvedConfig.proseWrap ??
        (options.proseWrap === 'always' ? 'always' : options.proseWrap === 'never' ? 'never' : 'preserve'),
      printWidth: resolvedConfig.printWidth ?? options.printWidth,
      trailingComma: resolvedConfig.trailingComma ?? (options.trailingComma === false ? 'none' : 'all'),
    };
  }
}
