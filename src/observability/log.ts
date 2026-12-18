import { pino } from "pino";

export type Logger = pino.Logger;

export function createLogger(level: string): Logger {
  return pino({
    level,
    redact: {
      paths: ['req.headers["x-twilio-signature"]', "req.headers.authorization", "*.authToken", "*.apiKey"],
      remove: true,
    },
  });
}

export function maskPhone(v: string | null | undefined): string {
  if (!v) return "";
  if (v.startsWith("client:")) return v;
  const digits = v.replace(/\D/g, "");
  return digits.length <= 4 ? "***" : `***${digits.slice(-4)}`;
}
