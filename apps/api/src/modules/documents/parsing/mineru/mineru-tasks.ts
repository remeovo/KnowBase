import { ParseExecution } from '../file-parser.types';
import { MineruHttp } from './mineru-http';

/** Runs MinerU Tasks and preserves the primary task ID across worker retries. */
export class MineruTasks {
  constructor(private readonly http: MineruHttp) {}

  async cancel(taskId: string): Promise<void> {
    try {
      await this.http.json(
        `/v1/tasks/${encodeURIComponent(taskId)}/cancel`,
        { method: 'POST' },
        AbortSignal.timeout(10000),
      );
    } catch (error) {
      if (
        !(error instanceof Error) ||
        !/^MinerU HTTP (404|409)$/.test(error.message)
      )
        throw error;
    }
  }

  async parse(
    buffer: Buffer,
    fileName: string,
    tier: string,
    mode: 'auto' | 'txt' | 'ocr',
    signal: AbortSignal,
    execution?: ParseExecution,
    pages?: number[],
  ) {
    let taskId = execution?.remoteTaskId;
    let created: any;
    if (!taskId) {
      await execution?.onStage?.('submitting');
      created = await this.http.json(
        '/v1/tasks',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            files: [
              {
                file_name: fileName,
                bytes: buffer.length,
                ...(pages ? { page_range: pages.join(',') } : {}),
              },
            ],
            tier,
            ocr_mode: mode,
            output_formats: ['default'],
          }),
        },
        signal,
      );
      if (
        typeof created.task_id !== 'string' ||
        !created.task_id ||
        !Array.isArray(created.files) ||
        created.files.length !== 1
      )
        throw new Error('Invalid MinerU create response');
      taskId = created.task_id;
      // Persist before upload; a retry can resume an already accepted task.
      await execution?.onRemoteTask?.(taskId!);
    }
    try {
      const snapshot =
        created ??
        (await this.http.json(
          `/v1/tasks/${encodeURIComponent(taskId!)}`,
          {},
          signal,
        ));
      const file = snapshot.files?.[0];
      if (snapshot.files?.length !== 1)
        throw new Error('Invalid MinerU task file count');
      if (file?.status === 'waiting-file' && file.upload) {
        if (typeof file.upload.url !== 'string')
          throw new Error('Invalid MinerU upload URL');
        await execution?.onStage?.('uploading');
        await this.http.request(
          file.upload.url,
          {
            method: 'PUT',
            headers: file.upload.headers ?? {},
            body: new Uint8Array(buffer),
          },
          signal,
          2 * 1024 * 1024,
        );
      }
      return await this.http.result(taskId!, signal, execution?.onStage);
    } catch (error) {
      if (pages && taskId) await this.cancel(taskId).catch(() => undefined);
      throw error;
    }
  }
}
