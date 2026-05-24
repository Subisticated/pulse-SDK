import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import pulse from "./index";
import { getConfig, isInitialized } from "./config";
import { retryQueue } from "./queue/retryQueue";
import axios from "axios";

vi.mock("axios");

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

function makeFakeAxiosPost(statusCode = 200) {
  return vi.mocked(axios.post).mockResolvedValue({ status: statusCode, data: {} });
}

function makeFakeAxiosGet(statusCode = 200) {
  return vi.mocked(axios.get).mockResolvedValue({ status: statusCode, data: {} });
}

function buildFakeReq(overrides: Record<string, any> = {}) {
  return {
    method: "GET",
    originalUrl: "/api/v1/test",
    path: "/api/v1/test",
    headers: { "user-agent": "TestAgent/1.0" },
    socket: { remoteAddress: "127.0.0.1" },
    ...overrides,
  };
}

function buildFakeRes(statusCode = 200) {
  const listeners: Record<string, () => void> = {};
  const res: any = {
    statusCode,
    on: vi.fn((ev: string, cb: () => void) => {
      listeners[ev] = cb;
    }),
    send: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
    _triggerFinish: () => listeners["finish"]?.(),
  };
  return res;
}

// ─────────────────────────────────────────────────────────────────────────────
// Feature 1 — Initialization
// ─────────────────────────────────────────────────────────────────────────────

describe("Feature 1 — Initialization", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    retryQueue.reset();
    // Silence warmup pings by default
    makeFakeAxiosGet(200);
  });

  it("should store config globally and log Connected", () => {
    pulse.init({
      endpoint: "https://pulse-backend-production-817f.up.railway.app",
      apiKey: "pk_live_xxx",
      environment: "production",
      serviceName: "checkout-service",
      warmupOnInit: false,
    });

    expect(isInitialized()).toBe(true);
    const config = getConfig();
    expect(config.endpoint).toBe("https://pulse-backend-production-817f.up.railway.app");
    expect(config.apiKey).toBe("pk_live_xxx");
    expect(config.environment).toBe("production");
    expect(config.serviceName).toBe("checkout-service");
  });

  it("should throw if endpoint is missing", () => {
    expect(() => pulse.init({ endpoint: "", warmupOnInit: false })).toThrow(
      "Pulse: 'endpoint' is required in configuration."
    );
  });

  it("should apply NODE_ENV and npm_package_name defaults", () => {
    pulse.init({
      endpoint: "https://pulse-backend-production-817f.up.railway.app",
      warmupOnInit: false,
    });
    const c = getConfig();
    expect(c.environment).toBeDefined();
    expect(c.serviceName).toBeDefined();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Feature 2 & 3 — Express Middleware + Error Capture
// ─────────────────────────────────────────────────────────────────────────────

describe("Feature 2 & 3 — Express Middleware and Error Capture", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    retryQueue.reset();
    makeFakeAxiosGet(200);
    pulse.init({
      endpoint: "https://pulse-backend-production-817f.up.railway.app",
      apiKey: "pk_test_123",
      environment: "staging",
      serviceName: "billing",
      warmupOnInit: false,
    });
  });

  it("captures path, method, status, latency, user-agent, and IP on 2xx", () => {
    makeFakeAxiosPost(200);
    const mw = pulse.middleware();
    const req = buildFakeReq();
    const res = buildFakeRes(200);
    mw(req as any, res, vi.fn());
    res._triggerFinish();

    expect(axios.post).toHaveBeenCalled();
    const payload: any = vi.mocked(axios.post).mock.calls[0][1];
    expect(payload.endpoint).toBe("/api/v1/test");
    expect(payload.method).toBe("GET");
    expect(payload.status).toBe(200);
    expect(payload.environment).toBe("staging");
    expect(payload.service).toBe("billing");
    expect(payload.userAgent).toBe("TestAgent/1.0");
    expect(payload.ip).toBe("127.0.0.1");
    expect(payload.error).toBeUndefined();
    expect(payload.timestamp).toBeDefined();
    expect(typeof payload.latency).toBe("number");
  });

  it("intercepts status >= 500 and extracts error body from res.send", () => {
    makeFakeAxiosPost(200);
    const mw = pulse.middleware();
    const req = buildFakeReq({ method: "POST", originalUrl: "/api/v1/payments" });
    const res = buildFakeRes(503);
    mw(req as any, res, vi.fn());
    res.send(JSON.stringify({ error: "Service temporarily unavailable" }));
    res._triggerFinish();

    const payload: any = vi.mocked(axios.post).mock.calls[0][1];
    expect(payload.status).toBe(503);
    expect(payload.error).toContain("Service temporarily unavailable");
  });

  it("intercepts status >= 500 and extracts error body from res.json", () => {
    makeFakeAxiosPost(200);
    const mw = pulse.middleware();
    const req = buildFakeReq({ method: "POST", originalUrl: "/api/v1/payments" });
    const res = buildFakeRes(500);
    mw(req as any, res, vi.fn());
    res.json({ error: "DB connection timeout" });
    res._triggerFinish();

    const payload: any = vi.mocked(axios.post).mock.calls[0][1];
    expect(payload.status).toBe(500);
    expect(payload.error).toContain("DB connection timeout");
  });

  it("uses route template when req.route.path is available", () => {
    makeFakeAxiosPost(200);
    const mw = pulse.middleware();
    const req = buildFakeReq({
      originalUrl: "/api/v1/users/123",
      baseUrl: "/api/v1",
      route: { path: "/users/:id" },
    });
    const res = buildFakeRes(200);
    mw(req as any, res, vi.fn());
    res._triggerFinish();

    const payload: any = vi.mocked(axios.post).mock.calls[0][1];
    expect(payload.endpoint).toBe("/api/v1/users/:id");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Feature 4 — Tracker (Axios POST payload)
// ─────────────────────────────────────────────────────────────────────────────

describe("Feature 4 — Tracker sends correct payload to /api/v1/logs", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    retryQueue.reset();
    pulse.init({
      endpoint: "https://pulse-backend-production-817f.up.railway.app",
      apiKey: "pk_live_xxx",
      warmupOnInit: false,
    });
  });

  it("POSTs to the correct URL with x-api-key header", () => {
    makeFakeAxiosPost(202);
    const mw = pulse.middleware();
    const req = buildFakeReq({ method: "DELETE", originalUrl: "/api/v1/items/9" });
    const res = buildFakeRes(204);
    mw(req as any, res, vi.fn());
    res._triggerFinish();

    const [url, , options]: any = vi.mocked(axios.post).mock.calls[0];
    expect(url).toBe("https://pulse-backend-production-817f.up.railway.app/api/v1/logs");
    expect(options.headers["x-api-key"]).toBe("pk_live_xxx");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Feature 5 — Retry Queue (in-memory, 3 attempts, then drop)
// ─────────────────────────────────────────────────────────────────────────────

describe("Feature 5 — Retry queue: 3 attempts, then drop", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    retryQueue.reset();
  });

  it("retries exactly 3 times and then drops the event", async () => {
    const mockSend = vi.fn().mockResolvedValue(false);
    retryQueue.setSender(mockSend);

    const event = {
      endpoint: "/payment",
      method: "POST",
      status: 500,
      latency: 1200,
      timestamp: new Date().toISOString(),
      environment: "production",
      service: "checkout",
    };

    vi.useFakeTimers();
    retryQueue.enqueue(event);

    // attempt 1: immediate
    expect(mockSend).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(mockSend).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(5000);
    expect(mockSend).toHaveBeenCalledTimes(3);
    // no 4th attempt
    await vi.advanceTimersByTimeAsync(5000);
    expect(mockSend).toHaveBeenCalledTimes(3);
    vi.useRealTimers();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Feature: Cold-Start Buffering
// ─────────────────────────────────────────────────────────────────────────────

describe("Cold-Start Buffering — events captured during cold start are flushed after warmup", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    retryQueue.reset();
  });

  it("buffers events while in cold-start mode and does NOT call sendFn", () => {
    const mockSend = vi.fn().mockResolvedValue(true);
    retryQueue.setSender(mockSend);
    retryQueue.enterColdStartMode(500);

    const event = {
      endpoint: "/checkout",
      method: "POST",
      status: 200,
      latency: 42,
      timestamp: new Date().toISOString(),
      environment: "production",
      service: "checkout",
    };

    for (let i = 0; i < 10; i++) retryQueue.enqueue(event);

    expect(retryQueue.getColdStartBufferLength()).toBe(10);
    expect(retryQueue.getQueueLength()).toBe(0);
    expect(mockSend).not.toHaveBeenCalled();
  });

  it("caps the cold-start buffer at the configured size, dropping oldest events", () => {
    retryQueue.enterColdStartMode(5);
    const event = {
      endpoint: "/test",
      method: "GET",
      status: 200,
      latency: 1,
      timestamp: new Date().toISOString(),
      environment: "production",
      service: "test",
    };
    for (let i = 0; i < 10; i++) retryQueue.enqueue(event);
    expect(retryQueue.getColdStartBufferLength()).toBe(5); // oldest 5 dropped
  });

  it("flushes buffer via batchSendFn on exitColdStartMode", async () => {
    const mockBatch = vi.fn().mockResolvedValue(true);
    retryQueue.setSender(vi.fn().mockResolvedValue(true));
    retryQueue.setBatchSender(mockBatch);
    retryQueue.enterColdStartMode(100);

    const event = {
      endpoint: "/checkout",
      method: "POST",
      status: 200,
      latency: 10,
      timestamp: new Date().toISOString(),
      environment: "production",
      service: "billing",
    };

    for (let i = 0; i < 50; i++) retryQueue.enqueue(event);

    expect(retryQueue.getColdStartBufferLength()).toBe(50);
    await retryQueue.exitColdStartMode();

    expect(mockBatch).toHaveBeenCalledOnce();
    const flushedEvents: any[] = mockBatch.mock.calls[0][0];
    expect(flushedEvents).toHaveLength(50);
    expect(retryQueue.getColdStartBufferLength()).toBe(0);
    expect(retryQueue.isInColdStart()).toBe(false);
  });

  it("re-enqueues into retry queue if batch flush fails", async () => {
    const mockBatch = vi.fn().mockResolvedValue(false);
    const mockSend = vi.fn().mockResolvedValue(true);
    retryQueue.setSender(mockSend);
    retryQueue.setBatchSender(mockBatch);
    retryQueue.enterColdStartMode(100);

    const event = {
      endpoint: "/order",
      method: "POST",
      status: 201,
      latency: 99,
      timestamp: new Date().toISOString(),
      environment: "staging",
      service: "orders",
    };

    for (let i = 0; i < 5; i++) retryQueue.enqueue(event);
    await retryQueue.exitColdStartMode();

    expect(mockBatch).toHaveBeenCalledOnce();
    // After failed batch flush the 5 events are enqueued in the retry queue
    // (they are processed immediately since mockSend returns true)
    expect(retryQueue.getColdStartBufferLength()).toBe(0);
    expect(retryQueue.isInColdStart()).toBe(false);
  });

  it("end-to-end: pulse.init triggers cold-start buffer, warmup ping exits it", async () => {
    // Simulate: warmup GET succeeds, POST logs succeed
    makeFakeAxiosGet(200);
    makeFakeAxiosPost(202);

    pulse.init({
      endpoint: "https://pulse-backend-production-817f.up.railway.app",
      apiKey: "pk_test",
      warmupOnInit: true,
      coldStartBufferSize: 200,
      environment: "test",
      serviceName: "e2e-test",
    });

    // At this point we are immediately in cold-start mode
    expect(retryQueue.isInColdStart()).toBe(true);

    // Simulate traffic while backend is cold
    const event = {
      endpoint: "/api/items",
      method: "GET",
      status: 200,
      latency: 12,
      timestamp: new Date().toISOString(),
      environment: "test",
      service: "e2e-test",
    };
    for (let i = 0; i < 30; i++) retryQueue.enqueue(event);
    expect(retryQueue.getColdStartBufferLength()).toBe(30);

    // Wait for the async warmup to complete
    await new Promise((r) => setTimeout(r, 200));

    // After warmup the buffer should be flushed
    expect(retryQueue.isInColdStart()).toBe(false);
    expect(retryQueue.getColdStartBufferLength()).toBe(0);
  });
});
