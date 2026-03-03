/**
 * Simple logger service for better console output.
 */

export class Logger {
  static info(message: string, ...optionalParams: any[]) {
    console.log(`[INFO] ${message}`, ...optionalParams);
  }

  static warn(message: string, ...optionalParams: any[]) {
    console.warn(`\x1b[33m[WARN]\x1b[0m ${message}`, ...optionalParams);
  }

  static error(message: string, ...optionalParams: any[]) {
    console.error(`\x1b[31m[ERROR]\x1b[0m ${message}`, ...optionalParams);
  }

  static success(message: string, ...optionalParams: any[]) {
    console.log(`\x1b[32m[SUCCESS]\x1b[0m ${message}`, ...optionalParams);
  }
}
