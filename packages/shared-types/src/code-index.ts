/**
 * Code index for coding agents: a repo map (files and the symbols they
 * define, most-used first) and ranked code search by description. Built
 * locally from the source, no embeddings.
 */

export type CodeSymbolKind =
  | 'class'
  | 'function'
  | 'method'
  | 'interface'
  | 'type'
  | 'enum'
  | 'const'
  | 'module';

export interface CodeSymbol {
  name: string;
  kind: CodeSymbolKind;
  /** 1-based line of the definition. */
  line: number;
  exported: boolean;
}

/** A slice of a file searched as one unit. */
export interface CodeChunk {
  startLine: number;
  endLine: number;
  /** Symbol defined at the start of the chunk, if any. */
  symbol?: string;
  /** Term frequencies of the chunk's words. */
  terms: Record<string, number>;
  length: number;
}

export interface IndexedFile {
  /** Path relative to the indexed folder, forward slashes. */
  path: string;
  mtimeMs: number;
  size: number;
  symbols: CodeSymbol[];
  chunks: CodeChunk[];
  /** Distinct identifiers used in the file, for reference counting. */
  identifiers: string[];
}

export interface CodeFindHit {
  path: string;
  startLine: number;
  endLine: number;
  symbol?: string;
  score: number;
  /** A few lines around the best-matching line, numbered. */
  snippet: string;
}

export const CODE_INDEX_LIMITS = {
  maxFiles: 5000,
  maxFileBytes: 300_000,
  chunkLines: 40,
  mapChars: 12_000,
  findResults: 8,
  snippetLines: 8,
} as const;

/** How one language's definitions are spotted, a line at a time. */
export interface CodeSymbolRule {
  re: RegExp;
  kind: CodeSymbolKind | ((m: RegExpExecArray) => CodeSymbolKind);
  /** Capture group holding the name. */
  name: number;
  exported: (m: RegExpExecArray, name: string) => boolean;
}
