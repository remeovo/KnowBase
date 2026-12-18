import { ConflictException, Injectable } from '@nestjs/common';
import { DocumentContentStore } from '../../documents/document-content.store';
import { DocumentEvidenceStore } from '../../documents/evidence/document-evidence.store';
import { Document } from '../../documents/entities/document.entity';
import { ChunkRange } from '../../pipeline/chunk/chunk.types';
import {
  DISPLAY_IMAGE_TYPES,
  sourceImageScope,
} from './source-image-selection';

export interface SourceImage {
  evidenceId: string;
  objectKey: string;
  mimeType: string;
  caption: string;
  page?: number;
  slide?: number;
  representation: 'original_image';
}

@Injectable()
export class SourceImagesService {
  constructor(
    private readonly content: DocumentContentStore,
    private readonly evidence: DocumentEvidenceStore,
  ) {}

  // Caller resolves and revalidates authorization, revision and generation around
  // this lookup. Asset membership is bound to the same immutable adopted body.
  async select(
    document: Document,
    chunk: { content: string; ranges: ChunkRange[] },
  ): Promise<SourceImage[]> {
    if (DISPLAY_IMAGE_TYPES.has(document.mimeType))
      return [
        {
          evidenceId: 'original-file',
          objectKey: document.storageKey,
          mimeType: document.mimeType,
          caption: '上传原图',
          representation: 'original_image',
        },
      ];
    const body = await this.content.findByContentId(document.contentId);
    // A metadata-only revision can reuse the same immutable contentId.
    // Current document version is checked by the caller, not by body.version.
    if (!body) return [];
    if (body.documentId !== document.id)
      throw new ConflictException('Source body is no longer current');
    const assets = body.assets ?? [];
    const imageAssets = new Map(
      assets
        .filter((asset) => asset.type === 'image')
        .map((asset) => [asset.objectKey, asset]),
    );
    if (!imageAssets.size) return [];
    const scope = sourceImageScope(chunk.content, chunk.ranges, assets);
    const units = await this.evidence.sourceImages(
      document.id,
      document.contentId,
      scope,
    );
    const images = new Map<string, SourceImage>();
    for (const unit of units) {
      if (unit.data.representation === 'visual_description') continue;
      for (const key of unit.objectKeys) {
        const mimeType = imageAssets.get(key)?.contentType;
        if (!mimeType || !DISPLAY_IMAGE_TYPES.has(mimeType) || images.has(key))
          continue;
        images.set(key, {
          evidenceId: unit.id,
          objectKey: key,
          mimeType,
          caption: unit.text.slice(0, 400),
          representation: 'original_image',
          ...(Number.isSafeInteger(unit.source.page) && unit.source.page! > 0
            ? { page: unit.source.page }
            : {}),
          ...(unit.source.slideOrderVerified === true &&
          Number.isSafeInteger(unit.source.slide) &&
          unit.source.slide! > 0
            ? { slide: unit.source.slide }
            : {}),
        });
        if (images.size === 6) return [...images.values()];
      }
    }
    return [...images.values()];
  }
}
