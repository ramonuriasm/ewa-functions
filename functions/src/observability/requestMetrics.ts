import type * as functions from 'firebase-functions/v1';
import { logger } from 'firebase-functions/v1';

type ResponseBody = unknown;

export interface RequestMetrics {
  incrementReads: (count?: number) => void;
  incrementWrites: (count?: number) => void;
  setResultSize: (bytes: number) => void;
}

function estimateBodySize(body: ResponseBody): number {
  if (body == null) return 0;
  if (Buffer.isBuffer(body)) return body.length;
  if (typeof body === 'string') return Buffer.byteLength(body, 'utf8');

  try {
    return Buffer.byteLength(JSON.stringify(body), 'utf8');
  } catch {
    return 0;
  }
}

export async function withRequestMetrics(
  req: functions.https.Request,
  res: functions.Response,
  handler: (metrics: RequestMetrics) => Promise<void>
): Promise<void> {
  const startedAt = Date.now();
  let reads = 0;
  let writes = 0;
  let resultSize = 0;

  const originalJson = res.json.bind(res);
  const originalSend = res.send.bind(res);

  (res.json as unknown) = ((body: unknown) => {
    resultSize = estimateBodySize(body);
    return originalJson(body);
  }) as typeof res.json;

  (res.send as unknown) = ((body?: unknown) => {
    resultSize = estimateBodySize(body);
    return originalSend(body);
  }) as typeof res.send;

  const metrics: RequestMetrics = {
    incrementReads: (count = 1) => {
      reads += Math.max(0, count);
    },
    incrementWrites: (count = 1) => {
      writes += Math.max(0, count);
    },
    setResultSize: (bytes) => {
      resultSize = Math.max(0, bytes);
    },
  };

  try {
    await handler(metrics);
  } finally {
    const durationMs = Date.now() - startedAt;
    const endpoint = `${req.method || 'UNKNOWN'} ${req.originalUrl || req.url || ''}`;

    logger.info('request_metrics', {
      endpoint,
      reads,
      writes,
      durationMs,
      resultSize,
      statusCode: res.statusCode,
    });
  }
}