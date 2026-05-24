import axios from "axios";
import { getConfig } from "../config";
import { TelemetryEvent } from "../types";
import { logger } from "../utils/logger";
import { retryQueue } from "../queue/retryQueue";

// ── Helpers ──────────────────────────────────────────────────────────────────

function buildHeaders(apiKey?: string): Record<string, string> {
  const h: Record<string, string> = { "Content-Type": "application/json" };
  if (apiKey) h["x-api-key"] = apiKey;
  return h;
}

function getBaseUrl(): string {
  return getConfig().endpoint.replace(/\/$/, "");
}

// ── Core send: single event ──────────────────────────────────────────────────

/**
 * Sends a single telemetry event directly to the Pulse backend.
 * Returns true on HTTP 2xx, false on any error (network or server-side).
 */
export async function sendTelemetryDirect(event: TelemetryEvent): Promise<boolean> {
  let config;
  try {
    config = getConfig();
  } catch {
    logger.error("SDK not initialized properly when trying to send telemetry.");
    return false;
  }

  const url = `${getBaseUrl()}/api/v1/logs`;
  const headers = buildHeaders(config.apiKey);

  try {
    const response = await axios.post(url, event, {
      headers,
      timeout: 15000, // generous for cold-start hosts
    });
    return response.status >= 200 && response.status < 300;
  } catch (err: any) {
    if (config.debug) {
      const msg = err.response
        ? `status ${err.response.status}: ${JSON.stringify(err.response.data)}`
        : err.message;
      logger.error(`Direct send error: ${msg}`);
    }
    return false;
  }
}

// ── Batch send: many events in parallel ─────────────────────────────────────

/**
 * Sends an array of telemetry events to the backend concurrently.
 * Uses a controlled concurrency window (BATCH_CONCURRENCY) so we don't
 * overwhelm the backend or the local event loop during a cold-start flush.
 *
 * Returns true only if ALL events were accepted.
 */
const BATCH_CONCURRENCY = 50; // parallel requests per wave

export async function batchSendTelemetry(events: TelemetryEvent[]): Promise<boolean> {
  if (events.length === 0) return true;

  let config;
  try {
    config = getConfig();
  } catch {
    logger.error("SDK not initialized properly when trying to batch-send telemetry.");
    return false;
  }

  const url = `${getBaseUrl()}/api/v1/logs`;
  const headers = buildHeaders(config.apiKey);

  let allOk = true;

  // Process in waves of BATCH_CONCURRENCY
  for (let i = 0; i < events.length; i += BATCH_CONCURRENCY) {
    const wave = events.slice(i, i + BATCH_CONCURRENCY);
    const results = await Promise.allSettled(
      wave.map((ev) =>
        axios
          .post(url, ev, { headers, timeout: 15000 })
          .then((r) => r.status >= 200 && r.status < 300)
          .catch(() => false)
      )
    );
    results.forEach((r) => {
      if (r.status === "rejected" || (r.status === "fulfilled" && !r.value)) {
        allOk = false;
      }
    });
  }

  return allOk;
}

/**
 * Like batchSendTelemetry but returns precise per-event success/failure counts.
 * Used by the stress test for accurate reporting.
 */
export async function batchSendTelemetryDetailed(
  events: TelemetryEvent[]
): Promise<{ sent: number; failed: number }> {
  if (events.length === 0) return { sent: 0, failed: 0 };

  let config;
  try {
    config = getConfig();
  } catch {
    return { sent: 0, failed: events.length };
  }

  const url = `${getBaseUrl()}/api/v1/logs`;
  const headers = buildHeaders(config.apiKey);

  let sent = 0;
  let failed = 0;

  for (let i = 0; i < events.length; i += BATCH_CONCURRENCY) {
    const wave = events.slice(i, i + BATCH_CONCURRENCY);
    const results = await Promise.allSettled(
      wave.map((ev) =>
        axios
          .post(url, ev, { headers, timeout: 15000 })
          .then((r) => r.status >= 200 && r.status < 300)
          .catch(() => false)
      )
    );
    results.forEach((r) => {
      if (r.status === "fulfilled" && r.value) sent++;
      else failed++;
    });
  }

  return { sent, failed };
}

// ── Warm-up ping ─────────────────────────────────────────────────────────────

/**
 * Sends a lightweight GET request to /api/v1/metrics to wake the backend
 * container out of its cold-start sleep.  Retries up to `maxPingAttempts`
 * times with a short delay between attempts.
 *
 * Resolves true when the backend responds with any HTTP status < 500,
 * false when all attempts are exhausted.
 */
const PING_RETRY_COUNT = 5;
const PING_RETRY_DELAY_MS = 3000; // 3 s between ping retries

export async function pingBackend(): Promise<boolean> {
  let config;
  try {
    config = getConfig();
  } catch {
    return false;
  }

  const url = `${getBaseUrl()}/api/v1/metrics`;
  const headers = buildHeaders(config.apiKey);

  for (let attempt = 1; attempt <= PING_RETRY_COUNT; attempt++) {
    try {
      logger.info(`Warming up backend (attempt ${attempt}/${PING_RETRY_COUNT})...`);
      const res = await axios.get(url, { headers, timeout: 15000 });
      if (res.status < 500) {
        logger.info("Backend warm — connection confirmed");
        return true;
      }
    } catch {
      // network error or 5xx — keep retrying
    }

    if (attempt < PING_RETRY_COUNT) {
      await delay(PING_RETRY_DELAY_MS);
    }
  }

  logger.warn(`Backend did not respond after ${PING_RETRY_COUNT} warm-up attempts`);
  return false;
}

// ── Normal queued send ────────────────────────────────────────────────────────

// Register senders with the retry queue immediately
retryQueue.setSender(sendTelemetryDirect);
retryQueue.setBatchSender(batchSendTelemetry);

/**
 * Public API: enqueues a single telemetry event.
 * Fires-and-forgets — tries a direct send first, falls back to the retry queue.
 */
export function sendTelemetry(event: TelemetryEvent): void {
  sendTelemetryDirect(event)
    .then((success) => {
      if (!success) retryQueue.enqueue(event);
    })
    .catch(() => retryQueue.enqueue(event));
}

// ── Utility ───────────────────────────────────────────────────────────────────

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
