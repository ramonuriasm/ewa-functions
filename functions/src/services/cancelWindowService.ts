import * as admin from 'firebase-admin';
import { logger } from 'firebase-functions/v1';

const CANCEL_WINDOW_MINUTES_KEY = 'cancel_window_minutes';
const DEFAULT_CANCEL_WINDOW_MINUTES = 1;
const CANCEL_WINDOW_CACHE_TTL_MS = 60 * 1000;
const CANCEL_WINDOW_ERROR_RETRY_TTL_MS = 15 * 1000;

let cachedCancelWindowMinutes = DEFAULT_CANCEL_WINDOW_MINUTES;
let cancelWindowCacheExpiresAt = 0;

function parsePositiveInt(value: unknown): number | null {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return null;
  }
  return Math.floor(parsed);
}

export async function getCancelWindowMinutes(): Promise<number> {
  const now = Date.now();
  if (cancelWindowCacheExpiresAt > now) {
    return cachedCancelWindowMinutes;
  }

  try {
    const template = await admin.remoteConfig().getTemplate();
    const parameter = template.parameters[CANCEL_WINDOW_MINUTES_KEY] as
      | { defaultValue?: { value?: string } }
      | undefined;

    const resolvedMinutes = parsePositiveInt(parameter?.defaultValue?.value);
    cachedCancelWindowMinutes = resolvedMinutes ?? DEFAULT_CANCEL_WINDOW_MINUTES;
    cancelWindowCacheExpiresAt = now + CANCEL_WINDOW_CACHE_TTL_MS;

    return cachedCancelWindowMinutes;
  } catch (error) {
    logger.error('Error fetching cancel_window_minutes from Firebase Remote Config', { error });
    cancelWindowCacheExpiresAt = now + CANCEL_WINDOW_ERROR_RETRY_TTL_MS;
    return cachedCancelWindowMinutes;
  }
}
