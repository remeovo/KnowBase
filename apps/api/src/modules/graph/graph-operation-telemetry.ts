import { HttpException, Injectable, Logger } from '@nestjs/common';
import { RecallUnavailable } from '../rag/recall-unavailable';

type GraphOperation = 'search' | 'route';

function failure(error: unknown) {
  if (error instanceof RecallUnavailable) return 'RECALL_UNAVAILABLE';
  if (error instanceof HttpException) {
    if (error.getStatus() === 400) return 'INVALID_INPUT';
    if (error.getStatus() === 404) return 'NOT_AVAILABLE';
  }
  return 'INTERNAL_ERROR';
}

@Injectable()
export class GraphOperationTelemetry {
  private readonly logger = new Logger(GraphOperationTelemetry.name);

  async observe<Item, Result extends { items: Item[] } | { hops: Item[] }>(
    operation: GraphOperation,
    requestId: string,
    run: () => Promise<Result>,
  ): Promise<Result> {
    const started = performance.now();
    const emit = (detail: { returned: number } | { errorCode: string }) => {
      const failed = 'errorCode' in detail;
      try {
        const record = JSON.stringify({
          event: failed
            ? 'graph.operation.failed'
            : 'graph.operation.completed',
          schemaVersion: 1,
          operation,
          requestId,
          latencyMs: performance.now() - started,
          ...detail,
        });
        if (failed) this.logger.warn(record);
        else this.logger.log(record);
      } catch {
        return;
      }
    };

    try {
      const result = await run();
      emit({
        returned: ('items' in result ? result.items : result.hops).length,
      });
      return result;
    } catch (error) {
      emit({ errorCode: failure(error) });
      throw error;
    }
  }
}
