import { SDKConfig } from "../types";

let globalConfig: SDKConfig | null = null;

export const DEFAULT_CONFIG: Partial<SDKConfig> = {
  environment: process.env.NODE_ENV || "development",
  serviceName: process.env.npm_package_name || "node-service",
};

export function initConfig(config: SDKConfig): void {
  if (!config.endpoint) {
    throw new Error("Pulse: 'endpoint' is required in configuration.");
  }
  
  globalConfig = {
    ...DEFAULT_CONFIG,
    ...config,
  };
}

export function getConfig(): SDKConfig {
  if (!globalConfig) {
    throw new Error("Pulse: SDK has not been initialized. Call pulse.init({ ... }) first.");
  }
  return globalConfig;
}

export function isInitialized(): boolean {
  return globalConfig !== null;
}
