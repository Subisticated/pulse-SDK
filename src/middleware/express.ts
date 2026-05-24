import { Request, Response, NextFunction } from "express";
import { getConfig, isInitialized } from "../config";
import { sendTelemetry } from "../tracker/tracker";
import { TelemetryEvent } from "../types";
import { logger } from "../utils/logger";

/**
 * Pulse Express Middleware
 * Captures request details, measures latency using res.on('finish'),
 * intercepts server errors (>= 500), and transmits telemetry asynchronously.
 */
export function expressMiddleware() {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!isInitialized()) {
      logger.warn("SDK is not initialized. Telemetry tracking skipped.");
      return next();
    }

    const config = getConfig();
    const startTime = Date.now();
    
    // Capture user details early before request state mutations
    const userAgent = req.headers["user-agent"] || undefined;
    const ip = (req.headers["x-forwarded-for"] as string) || req.socket.remoteAddress || undefined;
    const method = req.method;
    
    let caughtErrorMessage: string | undefined;

    // Capture error responses if the status code goes to >= 500
    const originalSend = res.send;
    res.send = function (body?: any) {
      if (res.statusCode >= 500 && body) {
        try {
          if (typeof body === "string") {
            caughtErrorMessage = body;
          } else if (typeof body === "object") {
            caughtErrorMessage = JSON.stringify(body);
          } else {
            caughtErrorMessage = String(body);
          }
        } catch (_) {
          caughtErrorMessage = "[Unparsable Error Payload]";
        }
      }
      return originalSend.apply(this, arguments as any);
    };

    const originalJson = res.json;
    res.json = function (body?: any) {
      if (res.statusCode >= 500 && body) {
        try {
          caughtErrorMessage = JSON.stringify(body);
        } catch (_) {
          caughtErrorMessage = "[Unparsable Error JSON]";
        }
      }
      return originalJson.apply(this, arguments as any);
    };

    res.on("finish", () => {
      const latency = Math.max(1, Date.now() - startTime);
      const status = res.statusCode;
      
      // Select the matched route template if available to keep route-cardinality low,
      // fallback to actual request path (useful for wildcards, unregistered paths, and 404s)
      let endpoint = req.originalUrl || req.path;
      if (req.route && req.route.path) {
        const basePath = req.baseUrl || "";
        endpoint = `${basePath}${req.route.path}`;
      }
      
      // Fallback for errors if not captured by body interception
      if (status >= 500 && !caughtErrorMessage) {
        caughtErrorMessage = "Internal Server Error";
      }

      const event: TelemetryEvent = {
        endpoint,
        method,
        status,
        latency,
        timestamp: new Date().toISOString(),
        environment: config.environment || "development",
        service: config.serviceName || "node-service",
        userAgent,
        ip,
        error: caughtErrorMessage,
      };

      sendTelemetry(event);
    });

    next();
  };
}
