import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AuthUser } from '../auth/auth.types';
import { DocumentQueryService } from '../documents/document-query.service';
import { DocumentStatus } from '../documents/entities/document.entity';
import { IndexGenerationStore } from '../indexing/index-generation.store';
import { VectorIndexService } from '../pipeline/vector-index/vector-index.service';
import { ResolveSourceDto } from './dto/resolve-source.dto';
import { locateSource, type SourceLocation } from './source-location';
import {
  SourceImagesService,
  type SourceImage,
} from './source-images/source-images.service';

@Injectable()
export class SourceQueryService {
  constructor(
    private readonly documents: DocumentQueryService,
    private readonly generations: IndexGenerationStore,
    private readonly index: VectorIndexService,
    private readonly sourceImages: SourceImagesService,
  ) {}

  async resolve(id: string, query: ResolveSourceDto, user: AuthUser) {
    const { version, generation, chunkIndex, contentId } = query;
    const hasChunk =
      generation !== undefined &&
      contentId !== undefined &&
      chunkIndex !== undefined;
    if (
      !hasChunk &&
      (generation !== undefined ||
        contentId !== undefined ||
        chunkIndex !== undefined)
    )
      throw new BadRequestException('Incomplete source reference');

    const document = await this.current(id, version, user, contentId);
    let location: SourceLocation = { kind: 'original' };
    let excerpt: string | undefined;
    let images: SourceImage[] = [];
    if (hasChunk) {
      await this.assertActive(id, version, generation);
      const evidence = await this.index.sourceEvidence(
        id,
        version,
        generation,
        chunkIndex,
      );
      if (!evidence) throw new NotFoundException('Indexed source not found');
      images = await this.sourceImages.select(document, evidence);
      await this.current(id, version, user, contentId);
      await this.assertActive(id, version, generation);
      location = locateSource(
        document.mimeType,
        evidence.ranges,
        evidence.worksheet,
      );
      excerpt = evidence.content.slice(0, 4000);
    }
    return {
      title: document.title,
      version: document.version,
      storageKey: document.storageKey,
      mimeType: document.mimeType,
      location,
      ...(excerpt ? { excerpt } : {}),
      ...(images.length ? { images } : {}),
    };
  }

  private async current(
    id: string,
    version: number,
    user: AuthUser,
    contentId?: string,
  ) {
    const document = await this.documents.findAuthorizedEntity(id, user);
    if (
      document.status !== DocumentStatus.PUBLISHED ||
      document.version !== version ||
      (contentId !== undefined && document.contentId !== contentId)
    )
      throw new ConflictException('Source revision is no longer current');
    return document;
  }

  private async assertActive(id: string, version: number, generation: string) {
    const active = await this.generations.active(
      'rag',
      [id],
      [{ documentId: id, version }],
    );
    if (!active.includes(generation))
      throw new ConflictException(
        'Source index generation is no longer current',
      );
  }
}
