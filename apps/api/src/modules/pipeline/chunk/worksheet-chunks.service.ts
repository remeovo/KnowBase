import { Injectable } from '@nestjs/common';
import { DocumentEvidenceStore } from '../../documents/evidence/document-evidence.store';
import { MarkdownChunkerService } from './markdown-chunker.service';
import { worksheetChunks } from './worksheet-chunks';

@Injectable()
export class WorksheetChunksService {
  constructor(
    private readonly evidence: DocumentEvidenceStore,
    private readonly chunker: MarkdownChunkerService,
  ) {}

  async forContent(
    documentId: string,
    contentId: string,
    fileName: string,
  ) {
    if (!/\.xlsx?$/i.test(fileName)) return [];
    const rows = await this.evidence.worksheetRows(documentId, contentId);
    return worksheetChunks(rows, this.chunker.options.size);
  }
}
