export interface GraphExtractionEntity {
  name: string;
  type: string;
}

export interface GraphExtractionRelation {
  source: string;
  target: string;
  type: string;
}

export interface RawGraphExtraction {
  entities: GraphExtractionEntity[];
  relations: GraphExtractionRelation[];
}

export interface GraphExtractionResult {
  entities: Array<GraphExtractionEntity & { key: string }>;
  mentions: Array<{ chunkId: string; entityKey: string }>;
  relations: Array<
    GraphExtractionRelation & {
      key: string;
      sourceKey: string;
      targetKey: string;
      chunkId: string;
    }
  >;
}

export interface GraphExtractionProvider {
  extract(markdownChunk: string): Promise<RawGraphExtraction>;
}

export interface KnowledgeDocumentInput {
  id: string;
  version: number;
}

export interface KnowledgeChunkInput {
  id: string;
  documentId: string;
  version: number;
  chunkIndex: number;
  content: string;
}

export interface KnowledgeEntityInput {
  key: string;
  name: string;
  type: string;
}

export class GraphExtractionParseError extends Error {
  constructor(message = 'graph extraction model returned invalid JSON') {
    super(message);
    this.name = 'GraphExtractionParseError';
  }
}

export class GraphExtractionOutputLimitError extends GraphExtractionParseError {
  constructor() {
    super('graph extraction response ended at the output limit');
    this.name = 'GraphExtractionOutputLimitError';
  }
}

export class GraphExtractionTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`graph extraction exceeded the ${timeoutMs} ms request deadline`);
    this.name = 'GraphExtractionTimeoutError';
  }
}
