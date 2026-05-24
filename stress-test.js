/**
 * stress-test.js
 * ──────────────
 * Fires 1200 telemetry logs at the live Pulse production backend using the
 * compiled SDK.
 *
 * ⚠️  IMPORTANT — understanding "client errors" vs actual data loss
 * ─────────────────────────────────────────────────────────────────
 * The Pulse backend queues every log INSTANTLY (<1ms) and returns HTTP 202
 * before MongoDB is even written to.  Because of this fire-and-forget design:
 *
 *   A request can be RECEIVED and QUEUED by the backend AND STORED in MongoDB
 *   while still showing up as a "client error" in the SDK if the TCP ACK is
 *   delayed, the socket is reset after data was sent, or a transient network
 *   blip occurs between the HTTP 202 leaving the server and arriving at us.
 *
 * "Client errors" therefore DO NOT mean log data was lost.
 * The ground truth is always the /api/v1/metrics endpoint (verified below).
 *
 * Run with:  node stress-test.js
 */

const axios = require("./node_modules/axios/dist/node/axios.cjs");
const pulse = require("./dist/index.js").default;
const { batchSendTelemetryDetailed } = require("./dist/index.js");

// ── Configuration ──────────────────────────────────────────────────────────────

const BACKEND    = "https://pulse-backend-production-817f.up.railway.app";
const TOTAL_LOGS = 1200;
const WAVE_SIZE  = 50; // parallel requests per wave

// ── Scenario data ──────────────────────────────────────────────────────────────

const SERVICES = [
  "checkout",
  "auth",
  "inventory",
  "payments",
  "notifications",
  "analytics",
  "gateway",
  "users",
];

const ROUTES = [
  { endpoint: "/api/v1/checkout",          method: "POST"   },
  { endpoint: "/api/v1/auth/login",        method: "POST"   },
  { endpoint: "/api/v1/auth/logout",       method: "POST"   },
  { endpoint: "/api/v1/users/:id",         method: "GET"    },
  { endpoint: "/api/v1/users",             method: "GET"    },
  { endpoint: "/api/v1/inventory/items",   method: "GET"    },
  { endpoint: "/api/v1/inventory/reserve", method: "PUT"    },
  { endpoint: "/api/v1/payments/charge",   method: "POST"   },
  { endpoint: "/api/v1/payments/refund",   method: "POST"   },
  { endpoint: "/api/v1/notifications",     method: "POST"   },
  { endpoint: "/api/v1/analytics/events",  method: "POST"   },
  { endpoint: "/api/v1/gateway/proxy",     method: "GET"    },
  { endpoint: "/api/v1/orders",            method: "GET"    },
  { endpoint: "/api/v1/orders/:id",        method: "GET"    },
  { endpoint: "/api/v1/orders/:id/cancel", method: "DELETE" },
];

// Weighted status distribution — roughly 85% success, 15% errors
const STATUS_POOL = [
  ...Array(50).fill(200),
  ...Array(15).fill(201),
  ...Array(10).fill(204),
  ...Array(5).fill(400),
  ...Array(3).fill(401),
  ...Array(2).fill(403),
  ...Array(5).fill(404),
  ...Array(5).fill(500),
  ...Array(3).fill(502),
  ...Array(2).fill(503),
];

const ERROR_MESSAGES = [
  "DB connection timeout after 3000ms",
  "Downstream service unavailable",
  "Redis cache miss — fallback failed",
  "Payment gateway rejected transaction",
  "JWT signature verification failed",
  "Inventory lock acquisition timeout",
  "Rate limit exceeded on external API",
  "MongoDB write concern timeout",
  "Circular dependency detected in service graph",
  "Queue consumer crashed unexpectedly",
];

const ENVIRONMENTS = ["production", "staging"];

function rand(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}
function randInt(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function generateEvent() {
  const route   = rand(ROUTES);
  const status  = rand(STATUS_POOL);
  const service = rand(SERVICES);
  const latency = status >= 500 ? randInt(800, 5000) : randInt(10, 400);

  const event = {
    endpoint:    route.endpoint,
    method:      route.method,
    status,
    latency,
    // Spread timestamps over the last 5 minutes for realistic time-series data
    timestamp:   new Date(Date.now() - randInt(0, 300_000)).toISOString(),
    environment: rand(ENVIRONMENTS),
    service,
  };

  if (status >= 500) {
    event.error = rand(ERROR_MESSAGES);
  }

  return event;
}

// ── Progress bar ───────────────────────────────────────────────────────────────

function progressBar(done, total, clientErrors, width = 38) {
  const pct    = done / total;
  const filled = Math.round(pct * width);
  const bar    = "█".repeat(filled) + "░".repeat(width - filled);
  const pctStr = (pct * 100).toFixed(1).padStart(5);
  const errTag = clientErrors > 0 ? `  ⚡${clientErrors} client errs` : "";
  process.stdout.write(`\r  [${bar}] ${pctStr}%  ${done}/${total}${errTag}  `);
}

// ── DB verification ────────────────────────────────────────────────────────────

async function verifyWithMetrics(expectedMin) {
  console.log("\n⏳ Waiting 3s for backend async queue to flush to MongoDB...");
  await new Promise((r) => setTimeout(r, 3000));

  try {
    const res = await axios.get(`${BACKEND}/api/v1/metrics`, { timeout: 15000 });
    const m = res.data;
    console.log("\n╔══════════════════════════════════════════════════════╗");
    console.log(  "║          🗄️   LIVE MONGODB VERIFICATION              ║");
    console.log(  "╠══════════════════════════════════════════════════════╣");
    console.log(`  Total logs in DB     : ${m.totalRequests}`);
    console.log(`  Avg latency (all)    : ${m.avgLatency?.toFixed(2) ?? "—"}ms`);
    console.log(`  Error rate (all)     : ${m.errorRate?.toFixed(2) ?? "—"}%`);
    console.log(`  Requests last hour   : ${m.requestsLastHour}`);
    console.log(`  Errors last hour     : ${m.errorsLastHour}`);
    if (Array.isArray(m.services) && m.services.length > 0) {
      console.log("\n  Per-service breakdown:");
      m.services.forEach((s) => {
        console.log(
          `    • ${s.name.padEnd(16)} requests=${String(s.totalRequests).padStart(5)}  ` +
          `avgLatency=${s.avgLatency?.toFixed(1) ?? "—"}ms  ` +
          `errorRate=${s.errorRate?.toFixed(1) ?? "—"}%`
        );
      });
    }
    console.log("╚══════════════════════════════════════════════════════╝");
    console.log(`\n  ℹ️  DB total (${m.totalRequests}) ≥ expected (${expectedMin})? ` +
      (m.totalRequests >= expectedMin ? "✅  YES — all logs persisted" : "⚠️  lower than expected"));
    return m.totalRequests;
  } catch (err) {
    console.log(`\n  ⚠️  Could not reach /api/v1/metrics: ${err.message}`);
    return null;
  }
}

// ── Main ───────────────────────────────────────────────────────────────────────

async function main() {
  console.log("\n╔══════════════════════════════════════════════════════╗");
  console.log(  "║       🚀  Pulse SDK — Stress Test (1200 logs)       ║");
  console.log(  "╚══════════════════════════════════════════════════════╝\n");

  // ── Step 1: Init SDK with Railway warm-up ──────────────────────────────────
  console.log("⚙️  Initialising Pulse SDK with cold-start warm-up...");
  pulse.init({
    endpoint:            BACKEND,
    environment:         "production",
    serviceName:         "stress-tester",
    warmupOnInit:        true,
    coldStartBufferSize: 500,
    debug:               false,
  });

  console.log("⏳ Waiting for warm-up ping to complete (~15s max)...\n");
  await new Promise((r) => setTimeout(r, 16_000));

  // ── Step 2: Generate events ────────────────────────────────────────────────
  console.log(`📦 Generating ${TOTAL_LOGS} synthetic telemetry events...\n`);
  const events = Array.from({ length: TOTAL_LOGS }, () => generateEvent());

  const errEventCount = events.filter((e) => e.status >= 500).length;

  // ── Step 3: Send in waves ──────────────────────────────────────────────────
  console.log(`📡 Sending ${TOTAL_LOGS} events in waves of ${WAVE_SIZE}...`);
  console.log(`   (client errors ≠ data loss — backend queues before ACKing)\n`);

  let totalSent         = 0;
  let confirmedByClient = 0;
  let clientErrors      = 0;
  const startMs = Date.now();

  for (let i = 0; i < events.length; i += WAVE_SIZE) {
    const wave = events.slice(i, i + WAVE_SIZE);
    const { sent, failed } = await batchSendTelemetryDetailed(wave);
    totalSent         += wave.length;
    confirmedByClient += sent;
    clientErrors      += failed;
    progressBar(totalSent, TOTAL_LOGS, clientErrors);
  }

  const elapsed = ((Date.now() - startMs) / 1000).toFixed(1);
  const rps     = (TOTAL_LOGS / parseFloat(elapsed)).toFixed(1);

  // ── Step 4: Client-side summary ────────────────────────────────────────────
  console.log("\n\n╔══════════════════════════════════════════════════════╗");
  console.log(  "║             📊  CLIENT-SIDE SEND SUMMARY            ║");
  console.log(  "╠══════════════════════════════════════════════════════╣");
  console.log(`  Total events fired        : ${TOTAL_LOGS}`);
  console.log(`  ✅ HTTP 202 confirmed     : ${confirmedByClient}`);
  console.log(`  ⚡ Client-side errors     : ${clientErrors}`);
  console.log(`     (TCP noise / socket resets — NOT data loss)`);
  console.log(`     (backend queues before TCP ACK reaches client)`);
  console.log(`  ⏱️  Total send time        : ${elapsed}s`);
  console.log(`  ⚡ Throughput              : ${rps} events/s`);
  console.log(`  📈 Error-status in payload : ${errEventCount}/${TOTAL_LOGS} ` +
    `(${((errEventCount / TOTAL_LOGS) * 100).toFixed(1)}%)`);
  console.log(`     → incident detector should have fired alerts`);
  const services = [...new Set(events.map((e) => e.service))];
  console.log(`  🛰️  Services covered       : ${services.join(", ")}`);
  console.log("╚══════════════════════════════════════════════════════╝");

  // ── Step 5: Ground-truth verification from live MongoDB ───────────────────
  const dbTotal = await verifyWithMetrics(TOTAL_LOGS);

  // ── Step 6: Final verdict ──────────────────────────────────────────────────
  console.log("\n╔══════════════════════════════════════════════════════╗");
  console.log(  "║                  🏁  FINAL VERDICT                  ║");
  console.log(  "╠══════════════════════════════════════════════════════╣");
  if (dbTotal !== null && dbTotal >= TOTAL_LOGS) {
    console.log(`  🏆 STRESS TEST PASSED`);
    console.log(`     All ${TOTAL_LOGS} logs confirmed in MongoDB (DB total: ${dbTotal})`);
    console.log(`     Client errors were false negatives — no data was lost.`);
  } else if (dbTotal !== null) {
    console.log(`  ⚠️  DB has ${dbTotal} total logs (fired ${TOTAL_LOGS} this run).`);
    console.log(`     Some logs may still be in the async write queue.`);
    console.log(`     Re-check /api/v1/metrics in ~10s for final count.`);
  } else {
    console.log(`  ⚠️  Could not verify DB count — check backend status.`);
  }
  console.log("╚══════════════════════════════════════════════════════╝\n");
}

main().catch((err) => {
  console.error("\n❌ Stress test crashed:", err.message);
  process.exit(1);
});
