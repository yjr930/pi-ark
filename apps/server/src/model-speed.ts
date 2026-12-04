import { estimateTokens } from "@earendil-works/pi-coding-agent";
import type { AssistantMessage } from "@earendil-works/pi-ai";

/** Model requests that take part in the displayed speed. */
export const MODEL_SPEED_WINDOW = 5;

/**
 * Response speed of one Session, measured per model request.
 *
 * The window holds the most recent completed requests plus the request that is still streaming, so both
 * numbers move while a response arrives. `ttftMs` is the median time to first token, which keeps a single
 * slow request (for example a cold prompt cache) from hiding the typical latency. `tokensPerSecond` divides
 * the summed output tokens by the summed generation time, so a short request cannot outweigh a long one.
 */
export interface ModelSpeed {
  /** Median milliseconds from request start to the first output token. */
  ttftMs?: number;
  /** Output tokens per second across the window. */
  tokensPerSecond?: number;
  /** Completed model requests currently in the window. */
  requests: number;
  /** The newest request is still streaming, so `tokensPerSecond` uses estimated tokens. */
  live: boolean;
  /** Milliseconds spent in model requests before the first output token, excluding tool execution, waiting and idle time. */
  inputMs: number;
  /** Milliseconds spent in model requests from the first output token to the end of the request. */
  outputMs: number;
}

interface Sample {
  ttftMs: number;
  generationMs: number;
  outputTokens: number;
}

interface CurrentRequest {
  /** Request start, taken from the assistant message timestamp. */
  timestamp: number;
  firstTokenAt?: number;
  lastOutputAt?: number;
  partial?: AssistantMessage;
}

function median(values: number[]): number {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
}

/** Samples model requests of one Session runtime. Measurements stay in memory and reset with the runtime. */
export class ModelSpeedTracker {
  private readonly samples: Sample[] = [];
  private current?: CurrentRequest;
  private inputMs = 0;
  private outputMs = 0;

  /** Starts a measurement when an assistant request begins. */
  start(message: AssistantMessage): void {
    this.current = { timestamp: message.timestamp };
  }

  /**
   * Records a streaming update. `outputStarted` is true for the update that carries the first output
   * fragment, which marks the end of the first-token wait.
   */
  update(message: AssistantMessage, outputStarted: boolean, at = Date.now()): void {
    const current = this.current;
    if (!current) return;
    current.partial = message;
    if (!outputStarted) return;
    current.firstTokenAt ??= at;
    current.lastOutputAt = at;
  }

  /** Closes the measurement with the authoritative output token count from the finished message. */
  finish(message: AssistantMessage, at = Date.now()): void {
    const current = this.current;
    this.current = undefined;
    if (!current) return;
    const durationMs = Math.max(0, typeof message.durationMs === "number" && Number.isFinite(message.durationMs) ? message.durationMs : at - current.timestamp);
    if (current.firstTokenAt === undefined) {
      this.inputMs += durationMs;
      return;
    }
    const inputMs = Math.min(Math.max(0, current.firstTokenAt - current.timestamp), durationMs);
    this.inputMs += inputMs;
    this.outputMs += durationMs - inputMs;
    const outputTokens = message.usage?.output ?? 0;
    if (outputTokens <= 0) return;
    this.samples.push({
      ttftMs: Math.max(0, current.firstTokenAt - current.timestamp),
      generationMs: Math.max(1, (current.lastOutputAt ?? at) - current.firstTokenAt),
      outputTokens,
    });
    if (this.samples.length > MODEL_SPEED_WINDOW) this.samples.splice(0, this.samples.length - MODEL_SPEED_WINDOW);
  }

  /** Current window values, including the streaming request when it already produced output. */
  view(now = Date.now()): ModelSpeed {
    const ttfts = this.samples.map((sample) => sample.ttftMs);
    let outputTokens = this.samples.reduce((total, sample) => total + sample.outputTokens, 0);
    let generationMs = this.samples.reduce((total, sample) => total + sample.generationMs, 0);
    const current = this.current;
    const streaming = current && current.firstTokenAt !== undefined && current.partial ? current : undefined;
    if (current && current.firstTokenAt !== undefined) ttfts.push(Math.max(0, current.firstTokenAt - current.timestamp));
    if (streaming) {
      outputTokens += estimateTokens(streaming.partial!);
      generationMs += Math.max(1, now - streaming.firstTokenAt!);
    }
    return {
      ...(ttfts.length > 0 ? { ttftMs: median(ttfts) } : {}),
      ...(outputTokens > 0 && generationMs > 0 ? { tokensPerSecond: outputTokens / (generationMs / 1000) } : {}),
      requests: this.samples.length,
      live: Boolean(streaming),
      inputMs: this.inputMs + (current ? (current.firstTokenAt === undefined ? Math.max(0, now - current.timestamp) : Math.max(0, current.firstTokenAt - current.timestamp)) : 0),
      outputMs: this.outputMs + (current && current.firstTokenAt !== undefined ? Math.max(0, now - current.firstTokenAt) : 0),
    };
  }
}
