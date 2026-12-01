import type { ModelRuntime } from "@earendil-works/pi-coding-agent";

/** Prompt cache retention Pi-Ark exposes. pi also accepts "none" per request; Pi-Ark keeps it out of the picker. */
export type CacheRetentionValue = "short" | "long";
export const CACHE_RETENTION_VALUES: readonly CacheRetentionValue[] = ["short", "long"];

export function parseCacheRetention(value: unknown): CacheRetentionValue | undefined {
  return value === "short" || value === "long" ? value : undefined;
}

export interface CacheRetentionStatus {
  value: CacheRetentionValue;
  /** "session" for a Session override, "default" when the global default applies. */
  source: "session" | "default";
}

/**
 * Retention requested per model request. The default comes from Pi-Ark preferences and a Session
 * override comes from its metadata; both reach the provider through the `cacheRetention` request
 * option, so changing either takes effect on the next request instead of needing a restart.
 */
class CacheRetentionSettings {
  private defaultValue: CacheRetentionValue = "short";
  private readonly overrides = new Map<string, CacheRetentionValue>();

  setDefault(value: CacheRetentionValue): void {
    this.defaultValue = value;
    // pi's cache warmer times its refresh from this variable, so the preference replaces it.
    process.env.PI_CACHE_RETENTION = value;
  }

  getDefault(): CacheRetentionValue {
    return this.defaultValue;
  }

  setOverride(sessionId: string, value: CacheRetentionValue | undefined): void {
    if (value) this.overrides.set(sessionId, value);
    else this.overrides.delete(sessionId);
  }

  status(sessionId?: string): CacheRetentionStatus {
    const override = sessionId ? this.overrides.get(sessionId) : undefined;
    return override ? { value: override, source: "session" } : { value: this.defaultValue, source: "default" };
  }

  resolve(sessionId?: string): CacheRetentionValue {
    return this.status(sessionId).value;
  }
}

export const cacheRetention = new CacheRetentionSettings();

/**
 * Adds the resolved retention to every model request, including the cache warmer's refreshes.
 * A request that already carries a value keeps it, which leaves compaction on "none".
 */
export function applyCacheRetention(runtime: ModelRuntime): void {
  const streamSimple = runtime.streamSimple.bind(runtime);
  runtime.streamSimple = ((model, context, options) => {
    const resolved = cacheRetention.resolve(options?.sessionId);
    return streamSimple(model, context, options?.cacheRetention ? options : { ...options, cacheRetention: resolved });
  }) as ModelRuntime["streamSimple"];
}
