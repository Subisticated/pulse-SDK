# Pulse Node.js SDK (`pulse-node-sdk`)

[![npm version](https://img.shields.io/npm/v/pulse-node-sdk.svg?style=flat-square)](https://www.npmjs.com/package/pulse-node-sdk)
[![license](https://img.shields.io/npm/l/pulse-node-sdk.svg?style=flat-square)](https://github.com/pulse/pulse-node-sdk/blob/main/LICENSE)
[![build](https://img.shields.io/github/actions/workflow/status/pulse/pulse-node-sdk/ci.yml?style=flat-square)](https://github.com/pulse/pulse-node-sdk/actions)

The **Pulse Node.js SDK** is a lightweight, zero-dependency, production-ready library that enables automatic API monitoring for Node.js backends. Simply install the package, initialize it with your credentials, and automatically stream telemetry—such as request latency, endpoints, status codes, user agents, server errors, and IPs—directly to the Pulse backend dashboard.

---

## Features

- **⚡ Zero Overhead / Non-Blocking**: Telemetry events are gathered asynchronously using Node's native HTTP lifecycle hooks (`res.on("finish")`), ensuring zero impact on your customer-facing response latency.
- **🛡️ Resilience & Smart In-Memory Queue**: If your Pulse backend goes offline or is unreachable, the SDK stores telemetry in memory and retries delivery exactly 3 times before safely discarding, keeping your application safe from memory leaks. No local files are written.
- **🚨 Automated Critical Error Capturing**:
  - Intercepts and parses response bodies for all status codes `>= 500` to extract complete error messages.
  - Automatically captures process-wide unhandled exceptions and promise rejections as critical exceptions and logs them before crash exit.
- **📦 Bundled for ESM & CommonJS**: Full compatibility with both `require` syntax and ES modules out of the box, compiled using `tsup` with robust TypeScript definitions.

---

## Installation

```bash
npm install pulse-node-sdk
```

---

## Quick Start (Express Integration)

To monitor all incoming API requests on your Express server, initialize the Pulse SDK and register the middleware at the top of your middleware stack.

### Using ESM (Import)

```typescript
import express from "express";
import pulse from "pulse-node-sdk";

const app = express();

// 1. Initialize Pulse globally
pulse.init({
  endpoint: "https://pulse-backend.up.railway.app",
  apiKey: "pk_live_xxxxxx", // Optional API Key
  environment: "production", // Optional (defaults to process.env.NODE_ENV)
  serviceName: "checkout-api" // Optional (defaults to your package.json name)
});

// 2. Register Pulse middleware at the top of the chain
app.use(pulse.middleware());

app.use(express.json());

// A sample route
app.post("/payment", (req, res) => {
  res.status(201).json({ success: true, transactionId: "tx_12345" });
});

// Simulate error tracking (status >= 500 automatically parsed)
app.get("/error-route", (req, res) => {
  res.status(500).json({ error: "Failed to process database query." });
});

app.listen(3000, () => {
  console.log("Server running on port 3000");
});
```

### Using CommonJS (Require)

```javascript
const express = require("express");
const pulse = require("pulse-node-sdk").default; // Access default export

const app = express();

pulse.init({
  endpoint: "https://pulse-backend.up.railway.app",
  apiKey: "pk_live_xxxxxx",
  environment: "production",
  serviceName: "billing-service"
});

app.use(pulse.middleware());

// Rest of your Express app ...
```

---

## Configuration Reference

```typescript
pulse.init(options: SDKConfig)
```

| Option | Type | Required | Default | Description |
| :--- | :--- | :--- | :--- | :--- |
| `endpoint` | `string` | **Yes** | — | The base HTTP URL of your deployed Pulse backend instance. |
| `apiKey` | `string` | No | — | Your Pulse environment API Key, injected via the `x-api-key` header. |
| `environment` | `string` | No | `process.env.NODE_ENV` \|\| `"development"` | The environment tag for telemetry classification (e.g. `staging`, `production`). |
| `serviceName` | `string` | No | `process.env.npm_package_name` \|\| `"node-service"` | The name representing this microservice or codebase. |
| `debug` | `boolean` | No | `false` | Enables rich terminal printing of network level errors for rapid debugging. |

---

## How It Works

### Non-blocking Telemetry Sending
```
Client Request -> [Express App] 
                      │
                      ├─► Start Timer (Date.now())
                      │
                   [Route handler processes request]
                      │
                      ├─► res.send() / res.json()
                      │
                      ▼
[Client Response Sent] -> [res.on("finish") listener]
                              │
                              ├─► Latency = Date.now() - Start
                              ├─► Extract Status, IP, User Agent, Route
                              ├─► Catch Error Msg if status >= 500
                              │
                              ▼
                      [Async Axios POST to Pulse Backend]
                              │
                              ├─► Succeeded: OK!
                              └─► Failed: Put in Memory Queue
                                     │
                                     └─► Attempt 3 retries (5s intervals)
```

---

## Scripts & Development

If you are contributing or modifying the SDK codebase:

- **Build Output**: Compiles the source files to CommonJS and ESM in `/dist`
  ```bash
  npm run build
  ```
- **Dev mode**: Watch source changes and live compile
  ```bash
  npm run dev
  ```
- **Test execution**: Run complete Vitest suite
  ```bash
  npm run test
  ```

---

## License

[MIT](LICENSE) © Pulse Team
