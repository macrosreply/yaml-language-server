/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Red Hat, Inc. All rights reserved.
 *  Copyright (c) Adam Voss. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { FormattingOptions } from 'vscode-languageserver-types';
import { Range, Position, TextEdit } from 'vscode-languageserver-types';
import type { CustomFormatterOptions, LanguageSettings, QuoteStyle } from '../yamlLanguageService.js';
import type { Options, Plugin } from 'prettier';
import { format, resolveConfig } from 'prettier';
import { utils as docUtils } from 'prettier/doc';
import * as yamlPlugin from 'prettier/plugins/yaml';
import * as babelPlugin from 'prettier/plugins/babel';
import * as estreePlugin from 'prettier/plugins/estree';
import type { TextDocument } from 'vscode-languageserver-textdocument';
import { URI } from 'vscode-uri';
import { isCollection, isSeq, LineCounter, parseAllDocuments, visit } from 'yaml';

const quoteStyles: readonly QuoteStyle[] = ['avoidEscapes', 'consistent', 'preserve'];

/**
 * Returns the configured quote style, defaulting to `avoidEscapes` when `quoteStyle` is unset or invalid.
 */
function getQuoteStyle(options: CustomFormatterOptions): QuoteStyle {
  return quoteStyles.includes(options.quoteStyle) ? options.quoteStyle : 'avoidEscapes';
}

const yamlPrinter = yamlPlugin.printers.yaml;

/**
 * Prettier picks whichever quote needs fewer escapes, ignoring `singleQuote` for strings containing quotes.
 * This printer forces each quoted string to use its original quote (`preserve`) or the preferred one (`consistent`).
 */
function createQuotePlugin(preserveQuotes: boolean): Plugin {
  return {
    ...yamlPlugin,
    printers: {
      yaml: {
        ...yamlPrinter,
        print(path, options, print, args) {
          const printed = yamlPrinter.print(path, options, print, args);
          const { node } = path;
          if ((node.type !== 'quoteSingle' && node.type !== 'quoteDouble') || !Array.isArray(printed)) {
            return printed;
          }

          const quote = (preserveQuotes ? node.type === 'quoteSingle' : options.singleQuote) ? "'" : '"';
          // Apart from \\ and \", escape sequences in double quotes have no single-quoted equivalent.
          const raw = options.originalText.slice(node.position.start.offset, node.position.end.offset);
          if (quote === "'" && node.type === 'quoteDouble' && raw.replace(/\\[\\"]/g, '').includes('\\')) {
            return printed;
          }

          // Prettier wraps the scalar as group([quote, value, quote]) next to its comments, tag, and anchor.
          return printed.map((part) => {
            if (typeof part !== 'object' || Array.isArray(part) || part.type !== 'group') {
              return part;
            }
            const { contents } = part;
            if (!Array.isArray(contents) || contents.length !== 3 || contents[0] === quote) {
              return part;
            }

            // Convert Prettier's escaping to the target quote while keeping its line wrapping.
            const value = docUtils.mapDoc(contents[1], (chunk) => {
              if (typeof chunk !== 'string') {
                return chunk;
              }
              return quote === "'"
                ? chunk.replace(/\\([\\"])|'/g, (_, escaped) => escaped ?? "''")
                : chunk.replace(/\\/g, '\\\\').replace(/''/g, "'").replace(/"/g, '\\"');
            });
            return { ...part, contents: [quote, value, quote] };
          });
        },
      },
    },
  };
}

const consistentQuotesPlugin = createQuotePlugin(false);
const preserveQuotesPlugin = createQuotePlugin(true);

interface QuotedScalar {
  quote: "'" | '"';
  /** Index of the opening quote. */
  start: number;
  /** Index of the closing quote. */
  end: number;
}

interface StandaloneInlineExpression {
  code: string;
  indent: string;
  lastLine: number;
  blockHeader?: string;
}

export class YAMLFormatter {
  private formatterEnabled = true;

  private static readonly INDENT_FALLBACK = 2;
  private static readonly VARIABLE_PLACEHOLDER_PREFIX = '$PLH';
  private static readonly ESCAPED_VARIABLE_PLACEHOLDER_PREFIX = '$ESCPLH';
  private static readonly SQL_FUNCTION_PLACEHOLDER_PREFIX = 'SQLFPLH';

  public configure(shouldFormat: LanguageSettings): void {
    if (shouldFormat) {
      this.formatterEnabled = shouldFormat.format;
    }
  }

  /**
   * The project's Prettier config may select a parser or plugins for YAML files (for example
   * `@macros-reply/prettier-plugin-ebuilder-yaml`). The formatter picks its own parser for YAML and
   * for embedded JavaScript, so those settings must not override it.
   */
  private withoutParserOptions(config: Options | null): Options | null {
    if (!config) {
      return null;
    }
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { parser, plugins, ...rest } = config;
    return rest;
  }

  private isSqlConfigFile(uri: string): boolean {
    // Keep in sync with the SQL schema selection in notificationHandlers.ts:
    // configs/sql.yml, configs/sql.<name>.yml and their .yaml variants.
    return /\/configs\/sql(\.[^/]+)*\.ya?ml$/i.test(uri);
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

      // Resolve prettier config only for real file URIs.
      // Synthetic/test URIs should rely on explicit formatter options/defaults.
      const resolvedConfig = document.uri.startsWith('file://')
        ? this.withoutParserOptions(await resolveConfig(URI.parse(document.uri).fsPath))
        : null;

      const quoteStyle = getQuoteStyle(options);
      const prettierOptions: Options = {
        parser: 'yaml',
        plugins: [
          quoteStyle === 'avoidEscapes' ? yamlPlugin : quoteStyle === 'preserve' ? preserveQuotesPlugin : consistentQuotesPlugin,
          estreePlugin,
        ],
        ...(resolvedConfig || {}),
        // Prefer resolved Prettier config; use request options only as fallback.
        tabWidth:
          (resolvedConfig?.tabWidth as number) ??
          (options.tabWidth as number) ??
          options.tabSize ??
          YAMLFormatter.INDENT_FALLBACK,
        singleQuote: resolvedConfig?.singleQuote ?? options.singleQuote,
        bracketSpacing: resolvedConfig?.bracketSpacing ?? options.bracketSpacing,
        // 'preserve' is the default for Options.proseWrap. See also server.ts
        proseWrap:
          resolvedConfig?.proseWrap ??
          (options.proseWrap === 'always' ? 'always' : options.proseWrap === 'never' ? 'never' : 'preserve'),
        printWidth: (resolvedConfig?.printWidth as number) ?? options.printWidth,
        trailingComma:
          resolvedConfig?.trailingComma ??
          (options.trailingComma === false ? 'none' : options.trailingComma === true ? 'all' : 'all'),
      };

      const formatted = await format(text, prettierOptions);
      const formattedWithInlineEmbeddedJs = await this.formatInlineEmbeddedJavaScriptExpressions(
        formatted,
        options,
        resolvedConfig,
        document.uri,
        prettierOptions.tabWidth
      );
      const formattedWithEmbeddedJs = await this.formatEmbeddedJavaScriptBlocks(
        formattedWithInlineEmbeddedJs,
        options,
        resolvedConfig,
        document.uri,
        prettierOptions.tabWidth
      );

      if (formattedWithEmbeddedJs === text) {
        return [];
      }

      return [TextEdit.replace(Range.create(Position.create(0, 0), document.positionAt(text.length)), formattedWithEmbeddedJs)];
    } catch (error) {
      console.error('Error formatting document:\n' + document.uri.toString() + '\nError message:\n' + error);
      return [];
    }
  }

  private async formatInlineEmbeddedJavaScriptExpressions(
    text: string,
    options: Partial<FormattingOptions> & CustomFormatterOptions,
    resolvedConfig: Options | null,
    documentUri: string,
    yamlTabWidth: number
  ): Promise<string> {
    const lines = text.split(/\r?\n/);
    const output: string[] = [];
    const expressionPattern = /\$\{\{([\s\S]*?)\}\}/g;
    const standaloneExpressions = this.getStandaloneInlineExpressions(text, lines, yamlTabWidth);
    const isSqlConfig = this.isSqlConfigFile(documentUri);

    for (let index = 0; index < lines.length; index++) {
      const standalone = standaloneExpressions.get(index);
      if (standalone) {
        const { code, indent, lastLine, blockHeader } = standalone;
        const formattedCode = await this.formatEmbeddedJavaScript(code, options, resolvedConfig, documentUri, true);
        // Flattening formatted JavaScript could lose statement separators or change string contents.
        const inlineCode = formattedCode && !/[\r\n\u2028\u2029]/.test(formattedCode) ? formattedCode : code;
        if (blockHeader !== undefined) {
          output.push(blockHeader);
        }
        output.push(`${indent}\${{ ${inlineCode} }}`);
        index = lastLine;
        continue;
      }

      const line = lines[index];
      // Block scalar delimiters are handled by formatEmbeddedJavaScriptBlocks.
      if (!line.includes('${{') || line.trim() === '${{' || line.trim() === '}}') {
        output.push(line);
        continue;
      }

      const quotedScalars = this.findQuotedScalars(line);
      let rebuilt = '';
      let lastIndex = 0;
      let changed = false;
      let match: RegExpExecArray | null;

      while ((match = expressionPattern.exec(line)) !== null) {
        const original = match[0];
        const inner = match[1];
        let replacement = original;

        const formattedInner = await this.formatEmbeddedJavaScript(inner, options, resolvedConfig, documentUri, !isSqlConfig);
        if (formattedInner) {
          let inlineInner = formattedInner.trim();

          // Keep non-SQL inline expressions single-line even when Prettier breaks groups.
          // SQL config files intentionally preserve line breaks for readability/placeholders.
          if (!isSqlConfig && inlineInner.includes('\n')) {
            inlineInner = inlineInner
              .replace(/\s*\n\s*/g, ' ')
              .replace(/\s+/g, ' ')
              // Remove collapse-induced spaces just inside parentheses.
              .replace(/\(\s+/g, '(')
              .replace(/\s+\)/g, ')')
              // Remove collapse-induced spaces before method/property chains.
              .replace(/\s+\.(?=[A-Za-z_$])/g, '.')
              .trim();
          }

          replacement = `\${{ ${inlineInner} }}`;

          const start = match.index;
          const scalar = quotedScalars.find((s) => s.start < start && start + original.length <= s.end);
          if (scalar && inlineInner.includes(scalar.quote)) {
            replacement = original;
          }
        }

        if (replacement !== original) {
          changed = true;
        }

        rebuilt += line.slice(lastIndex, match.index) + replacement;
        lastIndex = match.index + original.length;
      }

      output.push(changed ? rebuilt + line.slice(lastIndex) : line);
    }

    return output.join('\n');
  }

  /** Finds YAML-quoted scalars on a line, treating unquoted `${{ ... }}` expressions as opaque. */
  private findQuotedScalars(line: string): QuotedScalar[] {
    const scalars: QuotedScalar[] = [];
    let i = 0;

    while (i < line.length) {
      const char = line[i];

      if (line.startsWith('${{', i)) {
        const close = line.indexOf('}}', i + 3);
        if (close === -1) {
          break;
        }
        i = close + 2;
        continue;
      }

      if (char === '#' && (i === 0 || /\s/.test(line[i - 1]))) {
        break;
      }

      if ((char === "'" || char === '"') && this.startsScalar(line, i)) {
        const end = this.findClosingQuote(line, i + 1, char);
        if (end === -1) {
          break;
        }
        scalars.push({ quote: char, start: i, end });
        i = end + 1;
        continue;
      }

      i++;
    }

    return scalars;
  }

  /** A quote opens a scalar only at a value position: line start or after `:`, `-`, `[`, `{` or `,`. */
  private startsScalar(line: string, index: number): boolean {
    const before = line.slice(0, index);
    if (before.length && !/\s$/.test(before) && !/[[{,]$/.test(before)) {
      return false;
    }
    const previous = before.trimEnd().slice(-1);
    return previous === '' || ':-[{,'.includes(previous);
  }

  private findClosingQuote(line: string, from: number, quote: string): number {
    for (let i = from; i < line.length; i++) {
      if (quote === '"' && line[i] === '\\') {
        i++;
      } else if (line[i] === quote) {
        if (quote === "'" && line[i + 1] === "'") {
          i++;
        } else {
          return i;
        }
      }
    }
    return -1;
  }

  private getStandaloneInlineExpressions(
    text: string,
    lines: string[],
    tabWidth: number
  ): Map<number, StandaloneInlineExpression> {
    const expressions = new Map<number, StandaloneInlineExpression>();
    if (!/['"]\s*\$\{\{|\|[^\n]*\n\s*\$\{\{/.test(text)) {
      return expressions;
    }

    const lineCounter = new LineCounter();
    for (const document of parseAllDocuments(text, { lineCounter })) {
      visit(document, {
        Node(key, node) {
          // Block scalars are not valid in flow collections or as implicit keys.
          if (key === 'key' || (isCollection(node) && node.flow)) {
            return visit.SKIP;
          }
        },
        Scalar(key, node, path) {
          const isLiteral = node.type === 'BLOCK_LITERAL';
          if (
            key === 'key' ||
            (!isLiteral && node.type !== 'QUOTE_SINGLE' && node.type !== 'QUOTE_DOUBLE') ||
            typeof node.value !== 'string'
          ) {
            return;
          }
          const expression = /^\$\{\{(.*)\}\}$/.exec(node.value.trim());
          if (!expression || /\}\}.*\$\{\{/.test(expression[1])) {
            return;
          }

          const code = expression[1].trim();
          const start = lineCounter.linePos(node.range[0]);
          if (isLiteral) {
            // Handle an existing one-line body too, so another format pass keeps it inline.
            let index = start.line;
            while (lines[index]?.trim() === '') {
              index++;
            }
            expressions.set(index, { code, indent: /^ */.exec(lines[index])[0], lastLine: index });
            return;
          }

          const end = lineCounter.linePos(node.range[1]);
          const prefix = lines[start.line - 1].slice(0, start.col - 1);
          const rest = lines[end.line - 1].slice(end.col - 1);
          const indent = /^ *(?:- +)*/.exec(prefix)[0];
          // A sequence value indents from its dash; a mapping value indents from past the dash.
          const anchorColumn = isSeq(path.at(-1)) && indent.includes('-') ? indent.lastIndexOf('-') : indent.length;
          const header = prefix.trimEnd();
          expressions.set(start.line - 1, {
            code,
            indent: ' '.repeat(anchorColumn + tabWidth),
            lastLine: end.line - 1,
            blockHeader: `${header ? `${header} ` : ''}|${rest}`,
          });
        },
      });
    }
    return expressions;
  }

  private async formatEmbeddedJavaScriptBlocks(
    text: string,
    options: Partial<FormattingOptions> & CustomFormatterOptions,
    resolvedConfig: Options | null,
    documentUri: string,
    indentSize: number
  ): Promise<string> {
    const lines = text.split(/\r?\n/);

    for (let i = 0; i < lines.length; i++) {
      if (lines[i].trim() !== '${{') {
        continue;
      }

      const openIndent = this.getLineIndent(lines[i]);
      let closeIndex = -1;

      for (let j = i + 1; j < lines.length; j++) {
        // Accept closing `}}` that is indented >= opening indent (required for YAML literal block)
        // Must be indented at least as much as opening, or it won't be part of the block content
        if (lines[j].trim() === '}}' && this.getLineIndent(lines[j]) >= openIndent) {
          closeIndex = j;
          break;
        }
      }

      if (closeIndex === -1) {
        continue;
      }

      const inner = lines.slice(i + 1, closeIndex).join('\n');
      const formattedInner = await this.formatEmbeddedJavaScript(inner, options, resolvedConfig, documentUri, false);

      if (!formattedInner) {
        continue;
      }

      const indentPrefix = ' '.repeat(openIndent + indentSize);
      const formattedLines = formattedInner.split('\n').map((line) => (line.length ? `${indentPrefix}${line}` : ''));

      // Re-indent closing delimiter to match opening delimiter
      const closeIndent = ' '.repeat(openIndent);

      lines.splice(i + 1, closeIndex - i - 1, ...formattedLines);
      lines[i + 1 + formattedLines.length] = `${closeIndent}}}`;
      i += formattedLines.length;
    }

    return lines.join('\n');
  }

  private async formatEmbeddedJavaScript(
    rawCode: string,
    options: Partial<FormattingOptions> & CustomFormatterOptions,
    resolvedConfig: Options | null,
    documentUri: string,
    preferSingleLine = false
  ): Promise<string | null> {
    const normalized = this.dedent(rawCode).trim();
    if (!normalized) {
      return null;
    }

    // For SQL config files, replace ${variable_name} with indexed placeholders before formatting
    const isSqlConfig = this.isSqlConfigFile(documentUri);
    let codeToFormat = normalized;
    let replacements: Map<string, string> = new Map();
    let escapedReplacements: Map<string, string> = new Map();
    let functionReplacements: Map<string, string> = new Map();

    if (isSqlConfig) {
      const escapedResult = this.replaceEscapedSqlVariablePlaceholders(normalized);
      const functionResult = this.replaceSqlSpecialFunctionPlaceholders(escapedResult.code);
      const result = this.replaceSqlVariablePlaceholders(functionResult.code);
      codeToFormat = result.code;
      replacements = result.replacements;
      escapedReplacements = escapedResult.replacements;
      functionReplacements = functionResult.replacements;
    }

    try {
      const formatted = await format(codeToFormat, {
        // Always set parser and plugins (required for formatting to work)
        parser: 'babel',
        plugins: [babelPlugin, estreePlugin],
        ...(resolvedConfig || {}),
        tabWidth:
          (resolvedConfig?.tabWidth as number) ??
          (options.tabWidth as number) ??
          options.tabSize ??
          YAMLFormatter.INDENT_FALLBACK,
        singleQuote: resolvedConfig?.singleQuote ?? options.singleQuote,
        trailingComma:
          resolvedConfig?.trailingComma ??
          (options.trailingComma === false ? 'none' : options.trailingComma === true ? 'all' : 'all'),
        // Prevent width-based breaks when the expression should stay inline.
        ...(preferSingleLine ? { printWidth: 9999 } : {}),
        semi: false,
      });
      let result = formatted.trimEnd();

      // Prettier can add a defensive leading ';' before certain expressions
      // (for example: parenthesized, arrays, template literals, regex, async/unary starts).
      // Embedded snippets are isolated, so that prefixed semicolon can break downstream composition.
      if (!normalized.trimStart().startsWith(';') && result.startsWith(';')) {
        result = result.slice(1);
      }

      // For SQL config files, revert indexed placeholders back to ${variable_name}
      if (isSqlConfig) {
        result = this.revertSqlVariablePlaceholders(result, replacements);
        result = this.revertSqlSpecialFunctionPlaceholders(result, functionReplacements);
        result = this.revertEscapedSqlVariablePlaceholders(result, escapedReplacements);
      }

      return result;
    } catch (error) {
      // Keep original block unchanged when embedded code is incomplete or invalid.
      console.error('Error formatting embedded JavaScript:\n' + codeToFormat + '\nError message:\n' + error);
      return null;
    }
  }

  /**
   * Replace escaped SQL placeholders (\${var}) with temporary placeholders so Prettier
   * doesn't normalize them to ${var}. Applies only to SQL config files.
   */
  private replaceEscapedSqlVariablePlaceholders(code: string): { code: string; replacements: Map<string, string> } {
    const replacements = new Map<string, string>();
    let counter = 0;

    const result = code.replace(/\\\$\{([^{}]+)\}/g, (match) => {
      const placeholder = `${YAMLFormatter.ESCAPED_VARIABLE_PLACEHOLDER_PREFIX}${counter}`;
      replacements.set(placeholder, match);
      counter++;
      return placeholder;
    });

    return { code: result, replacements };
  }

  /**
   * Replace SQL special function placeholders ($EB_CONSTANT(...), $EB_CONTEXT(...))
   * with temporary tokens so Prettier does not reflow/break them.
   */
  private replaceSqlSpecialFunctionPlaceholders(code: string): { code: string; replacements: Map<string, string> } {
    const replacements = new Map<string, string>();
    let counter = 0;
    let result = '';
    let i = 0;

    while (i < code.length) {
      const isConstant = code.startsWith('$EB_CONSTANT(', i);
      const isContext = code.startsWith('$EB_CONTEXT(', i);

      if (!isConstant && !isContext) {
        result += code[i];
        i++;
        continue;
      }

      const openParenIndex = code.indexOf('(', i);
      const closeParenIndex = this.findMatchingParenIndex(code, openParenIndex);

      if (closeParenIndex === -1) {
        // If placeholder is malformed/incomplete, keep original text unchanged.
        result += code[i];
        i++;
        continue;
      }

      const fullCall = code.slice(i, closeParenIndex + 1);
      const placeholder = `${YAMLFormatter.SQL_FUNCTION_PLACEHOLDER_PREFIX}${counter}`;
      replacements.set(placeholder, fullCall);
      result += placeholder;
      counter++;
      i = closeParenIndex + 1;
    }

    return { code: result, replacements };
  }

  private findMatchingParenIndex(code: string, openParenIndex: number): number {
    if (openParenIndex < 0 || openParenIndex >= code.length || code[openParenIndex] !== '(') {
      return -1;
    }

    let depth = 0;
    let inString = false;
    let stringChar = '';
    let escaped = false;

    for (let i = openParenIndex; i < code.length; i++) {
      const char = code[i];

      if (escaped) {
        escaped = false;
        continue;
      }

      if (char === '\\') {
        escaped = true;
        continue;
      }

      if (inString) {
        if (char === stringChar) {
          inString = false;
          stringChar = '';
        }
        continue;
      }

      if (char === '"' || char === "'") {
        inString = true;
        stringChar = char;
        continue;
      }

      if (char === '(') {
        depth++;
      } else if (char === ')') {
        depth--;
        if (depth === 0) {
          return i;
        }
      }
    }

    return -1;
  }

  private dedent(text: string): string {
    const lines = text.split('\n');
    const nonEmptyLines = lines.filter((line) => line.trim().length > 0);

    if (!nonEmptyLines.length) {
      return text;
    }

    const minIndent = Math.min(...nonEmptyLines.map((line) => this.getLineIndent(line)));
    return lines.map((line) => line.slice(Math.min(minIndent, line.length))).join('\n');
  }

  private getLineIndent(line: string): number {
    return line.length - line.trimStart().length;
  }

  /**
   * Replace ${variable_name} with indexed placeholders ($PLH0, $PLH1, etc.) for SQL config files.
   * This is used to temporarily transform invalid JS syntax to valid syntax before formatting.
   * Important: This replaces ${...} that are NOT template literal syntax, including:
   *   - ${var} outside template literals
   *   - ${var} inside template expressions like `text ${${var}}`
   * Returns the modified code and a map of placeholder -> original variable name.
   */
  private replaceSqlVariablePlaceholders(code: string): { code: string; replacements: Map<string, string> } {
    const replacements = new Map<string, string>();
    let counter = 0;
    let result = '';
    let inTemplateLiteral = false;
    let inString = false;
    let stringChar = '';
    let escaped = false;
    let templateExpressionDepth = 0; // Track depth inside template expressions ${...}

    for (let i = 0; i < code.length; i++) {
      const char = code[i];

      // Handle escape sequences
      if (escaped) {
        result += char;
        escaped = false;
        continue;
      }

      if (char === '\\') {
        escaped = true;
        result += char;
        continue;
      }

      // Track template literals
      if (char === '`' && !inString) {
        inTemplateLiteral = !inTemplateLiteral;
        if (!inTemplateLiteral) {
          // Exiting template literal, reset expression depth
          templateExpressionDepth = 0;
        }
        result += char;
        continue;
      }

      // Track regular strings (but not when inside template literals)
      if ((char === '"' || char === "'") && !inTemplateLiteral) {
        if (!inString) {
          inString = true;
          stringChar = char;
        } else if (char === stringChar) {
          inString = false;
          stringChar = '';
        }
        result += char;
        continue;
      }

      // Handle ${...} patterns
      if (char === '$' && i + 1 < code.length && code[i + 1] === '{') {
        // Check if this is the START of a template expression (not a custom variable to replace)
        if (inTemplateLiteral && templateExpressionDepth === 0) {
          // This is the opening of a template expression ${...}
          // Don't replace, but start tracking the expression depth
          templateExpressionDepth = 1;
          result += '${';
          i++; // Skip the '{'
          continue;
        }

        // Determine if we should replace this ${...}
        // - Replace if NOT in template literal and NOT in string
        // - Replace if INSIDE a template expression (depth > 0)
        const shouldReplace = (!inTemplateLiteral && !inString) || templateExpressionDepth > 0;

        if (shouldReplace) {
          // Find the closing brace
          let depth = 0;
          let j = i + 1;
          while (j < code.length) {
            if (code[j] === '{') depth++;
            if (code[j] === '}') {
              depth--;
              if (depth === 0) break;
            }
            j++;
          }

          if (j < code.length && depth === 0) {
            // Extract variable name
            const varName = code.substring(i + 2, j);
            const originalLength = j - i + 1; // Length of ${varName} including braces
            const placeholder = `${YAMLFormatter.VARIABLE_PLACEHOLDER_PREFIX}${counter}`;

            // Pad the placeholder to match original length so line-wrapping behavior is preserved
            const paddedPlaceholder = placeholder.padEnd(originalLength, '_');

            replacements.set(paddedPlaceholder, varName);
            result += paddedPlaceholder;
            counter++;
            i = j; // Skip past the closing brace
            continue;
          }
        }
      }

      // Track braces inside template expressions to know when we exit
      if (inTemplateLiteral && templateExpressionDepth > 0) {
        if (char === '{') {
          templateExpressionDepth++;
        } else if (char === '}') {
          templateExpressionDepth--;
        }
      }

      result += char;
    }

    return { code: result, replacements };
  }

  /**
   * Revert indexed placeholders ($PLH0, $PLH1, etc.) back to ${variable_name} for SQL config files.
   */
  private revertSqlVariablePlaceholders(code: string, replacements: Map<string, string>): string {
    const restoreMap = new Map<string, string>();
    for (const [placeholder, varName] of replacements) {
      restoreMap.set(placeholder, `\${${varName}}`);
    }
    return this.restorePlaceholders(code, restoreMap);
  }

  private revertEscapedSqlVariablePlaceholders(code: string, replacements: Map<string, string>): string {
    return this.restorePlaceholders(code, replacements);
  }

  private revertSqlSpecialFunctionPlaceholders(code: string, replacements: Map<string, string>): string {
    return this.restorePlaceholders(code, replacements);
  }

  /**
   * Restore placeholder tokens in a collision-safe way.
   * Keys are processed by descending length to avoid prefix collisions
   * (e.g. SQLFPLH1 accidentally matching SQLFPLH10).
   */
  private restorePlaceholders(code: string, replacements: Map<string, string>): string {
    let result = code;
    const sortedEntries = Array.from(replacements.entries()).sort((a, b) => b[0].length - a[0].length);
    for (const [placeholder, original] of sortedEntries) {
      result = result.split(placeholder).join(original);
    }
    return result;
  }
}
