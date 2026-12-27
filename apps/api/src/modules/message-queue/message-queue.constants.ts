export const MESSAGE_QUEUE_EXCHANGE = 'knowbase.pipeline';

export const MESSAGE_QUEUE_NAMES = {
  SEARCH: 'knowbase.pipeline.search',
  RAG: 'knowbase.pipeline.rag',
  KG: 'knowbase.pipeline.kg',
  PARSE: 'knowbase.document.parse',
  WIKI_RELEASE_DRAFT: 'knowbase.wiki.release-draft',
} as const;

export const MESSAGE_ROUTING_KEYS = {
  SEARCH_INDEX: 'document.index',
  RAG_REBUILD: 'document.rag.rebuild',
  KG_REBUILD: 'document.kg.rebuild',
  KG_DELETE: 'document.kg.delete',
  SEARCH_DELETE: 'document.search.delete',
  RAG_DELETE: 'document.rag.delete',
  SOURCE_DELETE: 'document.source.delete',
  ASSETS_DELETE: 'document.assets.delete',
  PARSE: 'document.parse',
  WIKI_RELEASE_DRAFT: 'wiki.release.draft',
} as const;

export const MESSAGE_QUEUE_BINDINGS = [
  [
    MESSAGE_QUEUE_NAMES.WIKI_RELEASE_DRAFT,
    [MESSAGE_ROUTING_KEYS.WIKI_RELEASE_DRAFT],
  ],
  [MESSAGE_QUEUE_NAMES.PARSE, [MESSAGE_ROUTING_KEYS.PARSE]],
  [
    MESSAGE_QUEUE_NAMES.SEARCH,
    [MESSAGE_ROUTING_KEYS.SEARCH_INDEX, MESSAGE_ROUTING_KEYS.SEARCH_DELETE],
  ],
  [
    MESSAGE_QUEUE_NAMES.RAG,
    [MESSAGE_ROUTING_KEYS.RAG_REBUILD, MESSAGE_ROUTING_KEYS.RAG_DELETE],
  ],
  [
    MESSAGE_QUEUE_NAMES.KG,
    [
      MESSAGE_ROUTING_KEYS.KG_REBUILD,
      MESSAGE_ROUTING_KEYS.KG_DELETE,
      MESSAGE_ROUTING_KEYS.SOURCE_DELETE,
      MESSAGE_ROUTING_KEYS.ASSETS_DELETE,
    ],
  ],
] as const;
