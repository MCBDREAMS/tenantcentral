import type { ToolConfig } from "../config/types.js";

/** Shared connection / hosted-mailbox defaults (CodeTwo Common.dll.config analogue). */
export class CommonRuntime {
  constructor(private readonly cfg: ToolConfig["common"]) {}

  get connectionLimit(): number {
    return this.cfg.defaultConnectionLimit;
  }

  get hostedMailboxSupport(): boolean {
    return this.cfg.hostedMailboxSettingsSupport;
  }

  get hostedMailboxThreads(): number {
    return this.cfg.hostedMailboxSettingsThreadCount;
  }

  get tlsValidationEnabled(): boolean {
    return !this.cfg.serverCertificateValidationDisabled;
  }

  get maxMessageSizeBytes(): number {
    return this.cfg.recommendedMaximumMessageSizeMB * 1024 * 1024;
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export type RetryHook = (info: {
  label: string;
  attempt: number;
  waitMs: number;
  error: unknown;
}) => void;

export async function withRetry<T>(
  label: string,
  policySeconds: number[],
  fn: () => Promise<T>,
  onRetry?: RetryHook,
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= policySeconds.length; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      if (attempt >= policySeconds.length) break;
      const wait = policySeconds[attempt]! * 1000;
      console.warn(`[retry] ${label} attempt ${attempt + 1} failed; waiting ${wait}ms`);
      onRetry?.({ label, attempt: attempt + 1, waitMs: wait, error: err });
      await sleep(wait);
    }
  }
  throw lastError;
}
