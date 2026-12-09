import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { extname } from 'node:path';
import { FileParserContext, FormatParser } from '../file-parser.types';
import { mineruOptions } from './mineru-options';
import { MineruHttp } from './mineru-http';
import { MineruTasks } from './mineru-tasks';
import { MineruPdfRouting } from './mineru-pdf-routing';
import { mineruArchive } from './mineru-archive';
import { mineruResult } from './mineru-result';
import { MINERU_FLASH_EXTENSIONS } from './mineru-formats';
import { restoreDocxFootnotes } from '../docx/restore-docx-footnotes';
import { restoreHtmlSourceStructure } from '../html/html-source-structure';
import { restoreHtmlTables } from '../html/html-table-restorer';

@Injectable()
export class MineruParser implements FormatParser {
  private readonly options;
  private readonly tasks: MineruTasks;
  constructor(config: ConfigService) {
    this.options = mineruOptions(config);
    this.tasks = new MineruTasks(new MineruHttp(this.options));
  }

  cancel(taskId: string) {
    return this.tasks.cancel(taskId);
  }

  async parse(
    buffer: Buffer,
    fileName: string,
    context: FileParserContext,
  ) {
    if (!this.options.base) throw new Error('MINERU_BASE_URL is required');
    const signal = AbortSignal.any([
      AbortSignal.timeout(this.options.timeout),
      ...(context.execution?.signal ? [context.execution.signal] : []),
    ]);
    const extension = extname(fileName).toLowerCase();
    const pdfRouting =
      extension === '.pdf' ? this.options.pdfPageRouting : 'off';
    const tier =
      pdfRouting !== 'off' || MINERU_FLASH_EXTENSIONS.has(extension)
        ? 'flash'
        : this.options.tier;
    const archive = await this.tasks.parse(
      buffer,
      fileName,
      tier,
      'auto',
      signal,
      context.execution,
    );
    const files = await mineruArchive(archive, this.options.maxBytes);
    await context.execution?.onStage?.('normalizing');
    if (pdfRouting !== 'off') {
      const route = new MineruPdfRouting(
        this.options.maxPages,
        this.options.maxBytes,
      );
      return route.parse(
        files,
        buffer,
        fileName,
        context,
        pdfRouting,
        signal,
        async (pages, mode, tier) =>
          this.tasks.parse(
            buffer,
            fileName,
            tier,
            mode,
            signal,
            undefined,
            pages,
          ),
      );
    }
    const result = await mineruResult(
      files,
      fileName,
      context,
      this.options.maxPages,
    );
    if (
      ['.html', '.htm'].includes(extname(fileName).toLowerCase()) &&
      !restoreHtmlSourceStructure(result, buffer)
    )
      restoreHtmlTables(result, buffer);
    if (extname(fileName).toLowerCase() === '.docx')
      await restoreDocxFootnotes(result, buffer);
    return result;
  }
}
