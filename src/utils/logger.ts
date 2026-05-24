export const logger = {
  info(message: string): void {
    console.log(`Pulse: ${message}`);
  },
  warn(message: string): void {
    console.warn(`Pulse: ${message}`);
  },
  error(message: string): void {
    console.error(`Pulse: ${message}`);
  }
};
