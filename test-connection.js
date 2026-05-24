const pulse = require("./dist/index.js").default;
const { sendTelemetryDirect } = require("./dist/index.js");

console.log("=========================================");
console.log("🔌 Pulse Telemetry SDK Connection Test");
console.log("=========================================\n");

console.log("⚙️  Step 1: Initializing Pulse SDK...");
pulse.init({
  endpoint: "https://pulse-backend-production-817f.up.railway.app",
  apiKey: "pk_live_sdk_test", // Test key
  environment: "production",
  serviceName: "sdk-test-connection",
  debug: true
});

// Construct a test telemetry payload matching the exact backend spec
const testEvent = {
  endpoint: "/api/v1/checkout",
  method: "POST",
  status: 500, // Status code >= 500 triggers the mandatory error field
  latency: 1250,
  error: "DB connection timeout", // Conform to the mandatory 'error' field schema
  service: "checkout-validator",
  environment: "production",
  userAgent: "PulseNodeConnectionTester/1.0",
  ip: "127.0.0.1",
  timestamp: new Date().toISOString()
};

console.log("\n📡 Step 2: Transmitting live telemetry log to deployed Pulse backend...");
console.log(`📍 Endpoint: https://pulse-backend-production-817f.up.railway.app/api/v1/logs`);
console.log("📦 Payload:", JSON.stringify(testEvent, null, 2));

sendTelemetryDirect(testEvent)
  .then((success) => {
    console.log("\n=========================================");
    if (success) {
      console.log("✅ CONNECTION TEST PASSED!");
      console.log("🎉 Successfully integrated! The production backend returned HTTP 202 Accepted.");
      console.log("   The log has been queued instantly by the backend rules engine.");
    } else {
      console.log("❌ CONNECTION TEST FAILED!");
      console.log("   The production backend rejected the payload or was unreachable.");
      console.log("   Please check your network status and config options.");
    }
    console.log("=========================================\n");
  })
  .catch((err) => {
    console.log("\n=========================================");
    console.log("❌ CONNECTION TEST ERROR!");
    console.error("   An unexpected exception occurred:", err.message);
    console.log("=========================================\n");
  });
