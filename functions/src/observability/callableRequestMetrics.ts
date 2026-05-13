import { logger } from 'firebase-functions/v1';

export interface CallableRequestMetrics {
  incrementReads: (count?: number) => void;
  incrementWrites: (count?: number) => void;
  setResultSize: (bytes: number) => void;
}

function estimateResultSize(payload: unknown): number {
  if (payload == null) return 0;
  if (Buffer.isBuffer(payload)) return payload.length;
  if (typeof payload === 'string') return Buffer.byteLength(payload, 'utf8');

  try {
    return Buffer.byteLength(JSON.stringify(payload), 'utf8');
  } catch {
    return 0;
  }
}

export async function withCallableRequestMetrics<T>(
  endpoint: string,
  handler: (metrics: CallableRequestMetrics) => Promise<T>
): Promise<T> {
  const startedAt = Date.now();
  let reads = 0;
  let writes = 0;
  let resultSize = 0;

  const metrics: CallableRequestMetrics = {
    incrementReads: (count = 1) => {
      reads += Math.max(0, count);
    },
    incrementWrites: (count = 1) => {
      writes += Math.max(0, count);
    },
    setResultSize: (bytes: number) => {
      resultSize = Math.max(0, bytes);
    },
  };

  try {
    const result = await handler(metrics);
    if (resultSize === 0) {
      resultSize = estimateResultSize(result);
    }

    logger.info('request_metrics', {
      endpoint,
      reads,
      writes,
      durationMs: Date.now() - startedAt,
      resultSize,
      statusCode: 200,
    });

    return result;
  } catch (error) {
    logger.info('request_metrics', {
      endpoint,
      reads,
      writes,
      durationMs: Date.now() - startedAt,
      resultSize,
      statusCode: 500,
    });

    throw error;
  }
}
