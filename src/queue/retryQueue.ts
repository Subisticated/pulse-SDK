import { TelemetryEvent } from "../types";
import { logger } from "../utils/logger";

interface QueueItem {
  event: TelemetryEvent;
  attempts: number;
}

/**
 * RetryQueue — in-memory resilience layer for the Pulse SDK.
 *
 * Cold-start behaviour
 * ────────────────────
 * When `enterColdStartMode()` is called (done automatically by pulse.init when
 * warmupOnInit is true), the queue enters a *holding* phase where every
 * incoming event is appended to a dedicated `coldStartBuffer` instead of being
 * fired immediately.  Once the warm-up ping confirms the backend is alive,
 * `exitColdStartMode()` flushes the buffer in a single batch and resumes
 * normal per-event sending.
 *
 * Normal retry behaviour
 * ──────────────────────
 * Each event is attempted up to `maxAttempts` (3) times with a 5-second gap.
 * After the third failure the event is silently dropped to prevent unbounded
 * memory growth. Queue length is hard-capped at 5000 items.
 */
class RetryQueue {
  private queue: QueueItem[] = [];
  private isProcessing = false;
  private readonly maxAttempts = 3;
  private readonly retryDelayMs = 5000;
  private readonly hardCap = 5000;
  private sendFn: ((event: TelemetryEvent) => Promise<boolean>) | null = null;
  private batchSendFn: ((events: TelemetryEvent[]) => Promise<boolean>) | null = null;

  // ── Cold-start state ────────────────────────────────────────────────────────
  private inColdStart = false;
  private coldStartBuffer: TelemetryEvent[] = [];
  private coldStartBufferCap = 2000;

  // ── Sender registration ─────────────────────────────────────────────────────

  public setSender(fn: (event: TelemetryEvent) => Promise<boolean>): void {
    this.sendFn = fn;
  }

  public setBatchSender(fn: (events: TelemetryEvent[]) => Promise<boolean>): void {
    this.batchSendFn = fn;
  }

  // ── Cold-start API ───────────────────────────────────────────────────────────

  /**
   * Called by pulse.init() when warmupOnInit is enabled.
   * All enqueue() calls from this point forward go to the cold-start buffer.
   */
  public enterColdStartMode(bufferCap: number = 2000): void {
    this.inColdStart = true;
    this.coldStartBufferCap = bufferCap;
    this.coldStartBuffer = [];
    logger.info("Cold-start mode active — buffering telemetry until backend is warm");
  }

  /**
   * Called once the warm-up ping succeeds.
   * Flushes the accumulated cold-start buffer as a batch and resumes normal
   * operation.
   */
  public async exitColdStartMode(): Promise<void> {
    this.inColdStart = false;

    if (this.coldStartBuffer.length === 0) {
      logger.info("Backend warm — no buffered events to flush");
      return;
    }

    const buffered = [...this.coldStartBuffer];
    this.coldStartBuffer = [];

    logger.info(`Backend warm — flushing ${buffered.length} buffered event(s)`);

    // Prefer batch flush if available (much more efficient at scale)
    if (this.batchSendFn) {
      const success = await this.batchSendFn(buffered);
      if (!success) {
        // Re-enqueue individually so they each get their own retry budget
        buffered.forEach((ev) => this.enqueue(ev));
      }
    } else {
      // Fallback: send serially
      for (const ev of buffered) {
        const success = this.sendFn ? await this.sendFn(ev) : false;
        if (!success) this.enqueue(ev);
      }
    }
  }

  // ── Normal enqueue ───────────────────────────────────────────────────────────

  public enqueue(event: TelemetryEvent): void {
    // While backend is cold, hold events in the dedicated buffer
    if (this.inColdStart) {
      if (this.coldStartBuffer.length >= this.coldStartBufferCap) {
        // Buffer is full — push oldest off the front to keep memory bounded
        this.coldStartBuffer.shift();
      }
      this.coldStartBuffer.push(event);
      return;
    }

    // Normal mode: cap queue and schedule processing
    if (this.queue.length >= this.hardCap) {
      this.queue.shift();
    }

    this.queue.push({ event, attempts: 1 });
    this.processQueue();
  }

  // ── Internal queue drainer ───────────────────────────────────────────────────

  private async processQueue(): Promise<void> {
    if (this.isProcessing || this.queue.length === 0 || !this.sendFn) {
      return;
    }

    this.isProcessing = true;

    while (this.queue.length > 0) {
      const item = this.queue[0];

      logger.warn("Retrying request");

      const success = await this.sendFn(item.event);

      if (success) {
        this.queue.shift();
      } else {
        item.attempts += 1;
        if (item.attempts > this.maxAttempts) {
          this.queue.shift();
          logger.error("Failed telemetry");
        } else {
          break; // Back-off: wait retryDelayMs before next pass
        }
      }
    }

    this.isProcessing = false;

    if (this.queue.length > 0) {
      setTimeout(() => this.processQueue(), this.retryDelayMs);
    }
  }

  // ── Helpers for testing ──────────────────────────────────────────────────────

  public getQueueLength(): number {
    return this.queue.length;
  }

  public getColdStartBufferLength(): number {
    return this.coldStartBuffer.length;
  }

  public isInColdStart(): boolean {
    return this.inColdStart;
  }

  /** Resets all state — useful in unit tests between test cases */
  public reset(): void {
    this.queue = [];
    this.coldStartBuffer = [];
    this.inColdStart = false;
    this.isProcessing = false;
  }
}

export const retryQueue = new RetryQueue();
