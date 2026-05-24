import { initConfig, getConfig } from "./config";
import { expressMiddleware } from "./middleware/express";
import { SDKConfig, TelemetryEvent } from "./types";
import { logger } from "./utils/logger";
import { sendTelemetryDirect, pingBackend } from "./tracker/tracker";
import { retryQueue } from "./queue/retryQueue";

let unhandledListenersRegistered = false;

// ── Global exception capture ──────────────────────────────────────────────────

function setupUnhandledExceptionCapture() {
  if (unhandledListenersRegistered) return;
  unhandledListenersRegistered = true;

  process.on("uncaughtException", (error: Error) => {
    logger.error(`Uncaught Exception: ${error.message}`);

    let config;
    try {
      config = getConfig();
    } catch (_) {
      process.exit(1);
    }

    const event: TelemetryEvent = {
      endpoint: "uncaughtException",
      method: "EXCEPTION",
      status: 500,
      latency: 0,
      timestamp: new Date().toISOString(),
      environment: config.environment || "development",
      service: config.serviceName || "node-service",
      error: error.stack || error.message,
    };

    sendTelemetryDirect(event)
      .catch(() => {})
      .finally(() => process.exit(1));
  });

  process.on("unhandledRejection", (reason: any) => {
    const message = reason instanceof Error ? reason.stack || reason.message : String(reason);
    logger.error(`Unhandled Rejection: ${message}`);

    let config;
    try {
      config = getConfig();
    } catch (_) {
      return;
    }

    const event: TelemetryEvent = {
      endpoint: "unhandledRejection",
      method: "EXCEPTION",
      status: 500,
      latency: 0,
      timestamp: new Date().toISOString(),
      environment: config.environment || "development",
      service: config.serviceName || "node-service",
      error: message,
    };

    sendTelemetryDirect(event).catch(() => {});
  });
}

// ── Warm-up flow (runs in background, non-blocking) ───────────────────────────

async function performWarmup(bufferCap: number): Promise<void> {
  // Enter cold-start mode: all enqueue() calls are held in the buffer
  retryQueue.enterColdStartMode(bufferCap);

  const backendAlive = await pingBackend();

  if (backendAlive) {
    // Flush buffered events via batch send, then resume normal operation
    await retryQueue.exitColdStartMode();
  } else {
    // Backend never responded — still exit cold-start mode so the SDK is
    // operational; buffered events are re-enqueued into the retry queue.
    logger.warn("Warm-up failed — buffered events moved to retry queue");
    await retryQueue.exitColdStartMode();
  }
}

// ── Public SDK object ─────────────────────────────────────────────────────────

const pulse = {
  /**
   * Initializes the Pulse SDK.
   *
   * When `warmupOnInit` is true (the default), the SDK immediately fires a
   * background ping to the configured endpoint so that serverless platforms
   * (Railway, Render, Fly.io …) wake their container.  Any telemetry events
   * captured while the backend is still booting are held in an in-memory
   * cold-start buffer and flushed automatically once the ping succeeds.
   */
  init(config: SDKConfig): void {
    initConfig(config);
    logger.info("Connected");
    setupUnhandledExceptionCapture();

    const warmup = config.warmupOnInit !== false; // default: true
    if (warmup) {
      const bufferCap = config.coldStartBufferSize ?? 2000;
      // Fire-and-forget: does NOT block the caller
      performWarmup(bufferCap).catch(() => {});
    }
  },

  /**
   * Returns the Express middleware for automatic telemetry tracking.
   */
  middleware() {
    return expressMiddleware();
  },
};

export default pulse;
export * from "./types";
export { getConfig, isInitialized } from "./config";
export { sendTelemetry, sendTelemetryDirect, batchSendTelemetry, batchSendTelemetryDetailed, pingBackend } from "./tracker/tracker";
export { retryQueue } from "./queue/retryQueue";
export { logger } from "./utils/logger";
