export interface SDKConfig {
  endpoint: string;
  apiKey?: string;
  environment?: string;
  serviceName?: string;
  debug?: boolean;
  /**
   * If true, the SDK will send a warm-up ping to the backend immediately on init
   * to trigger Railway (and similar serverless/cold-start platforms) to boot the
   * container. Any telemetry events generated during the cold-start window are
   * buffered and flushed automatically once the connection is confirmed.
   * Default: true
   */
  warmupOnInit?: boolean;
  /**
   * Maximum number of events to hold in the cold-start buffer before the
   * backend connection is confirmed. Events beyond this cap are enqueued in
   * the standard retry queue instead of being dropped.
   * Default: 2000
   */
  coldStartBufferSize?: number;
}

export interface TelemetryEvent {
  endpoint: string;
  method: string;
  status: number;
  latency: number;
  timestamp: string; // ISO 8601 representation of when the request was finished
  environment: string;
  service: string;
  userAgent?: string;
  ip?: string;
  error?: string;
}
