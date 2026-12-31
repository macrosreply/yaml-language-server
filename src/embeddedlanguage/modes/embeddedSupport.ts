import { yamlDocumentsCache } from '../../languageservice/parser/yaml-documents.js';
import { matchOffsetToDocument } from '../../languageservice/utils/arrUtils.js';
import type { Position, TextDocument } from './languageModes.js';

export interface YamlEmbeddedNode {
  languageId: string | undefined;
  content?: string;
  start: number;
  end: number;
}

export interface YamlEmbeddedDocument {
  getLanguageAtPosition(position: Position): string | undefined;
}

export function getYamlEmbeddedDocument(document: TextDocument): YamlEmbeddedDocument {
  return {
    getLanguageAtPosition: (position: Position) => getLanguageAtPosition(document, position),
  };
}

function getLanguageAtPosition(document: TextDocument, position: Position): string | undefined {
  const offset = document.offsetAt(position);
  const doc = yamlDocumentsCache.getYamlDocument(document);
  const currentDoc = matchOffsetToDocument(offset, doc);
  const node = currentDoc.getNodeFromOffset(offset, true);

  if (
    node &&
    'type' in node.internalNode &&
    ['BLOCK_LITERAL', 'PLAIN'].includes(node.internalNode.type) &&
    typeof node.internalNode.value === 'string'
  ) {
    if (/^\s*\$\{\{\s+(?:.|\s)*\s+\}\}\s*$/.test(node.internalNode.value)) {
      return 'javascript';
    }
  }
}
