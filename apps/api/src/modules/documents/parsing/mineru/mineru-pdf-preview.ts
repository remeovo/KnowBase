import { FileParserContext } from '../file-parser.types';

export type RequestPages = (
  pages: number[],
  mode: 'txt' | 'ocr',
  tier: 'flash' | 'standard',
) => Promise<Buffer>;

export const previewContext: FileParserContext = {
  documentId: 'mineru-page-preview',
  uploadAsset: async ({ fileName, type }) => ({
    type: type ?? 'attachment',
    objectKey: fileName,
    url: `/asset/${encodeURIComponent(fileName)}`,
  }),
};
