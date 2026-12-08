// Structural subsets of @opentelemetry/api, so a host passes its own tracer and meter
// and this public package takes no telemetry dependency or exporter choice.

export type TelemetryAttributes = Readonly<
  Record<string, string | number | boolean>
>;

export interface TelemetrySpan {
  setAttribute(key: string, value: string | number | boolean): unknown;
  setStatus(status: { code: number; message?: string }): unknown;
  recordException?(exception: Error | string): unknown;
  end(): void;
}

export interface TelemetryTracer {
  startActiveSpan<T>(name: string, fn: (span: TelemetrySpan) => T): T;
}

export interface TelemetryMeter {
  createCounter(
    name: string,
    options?: { description?: string; unit?: string },
  ): { add(value: number, attributes?: TelemetryAttributes): void };
  createHistogram(
    name: string,
    options?: { description?: string; unit?: string },
  ): { record(value: number, attributes?: TelemetryAttributes): void };
}

export interface PmcpTelemetry {
  readonly tracer?: TelemetryTracer;
  readonly meter?: TelemetryMeter;
}

// OpenTelemetry SpanStatusCode values; restated so no import is needed.
const STATUS_OK = 1;
const STATUS_ERROR = 2;

export interface Recorder {
  readonly http: <T extends Response>(run: () => Promise<T>) => Promise<T>;
  readonly tool: <T>(name: string, run: () => Promise<T>) => Promise<T>;
}

const seconds = (start: number): number => (performance.now() - start) / 1000;

const outcomeOf = (status: number): string => {
  if (status === 401) return "unauthorized";
  if (status === 403) return "refused";
  if (status === 413) return "too_large";
  if (status === 429) return "rate_limited";
  if (status >= 500) return "error";
  return status >= 400 ? "client_error" : "ok";
};

const isToolError = (result: unknown): boolean =>
  typeof result === "object" &&
  result !== null &&
  (result as { isError?: unknown }).isError === true;

async function inSpan<T>(
  tracer: TelemetryTracer | undefined,
  name: string,
  attributes: TelemetryAttributes,
  run: (span: TelemetrySpan | undefined) => Promise<T>,
): Promise<T> {
  if (!tracer) return run(undefined);
  return tracer.startActiveSpan(name, async (span) => {
    for (const [key, value] of Object.entries(attributes))
      span.setAttribute(key, value);
    try {
      return await run(span);
    } catch (error) {
      span.recordException?.(error instanceof Error ? error : String(error));
      span.setStatus({ code: STATUS_ERROR });
      throw error;
    } finally {
      span.end();
    }
  });
}

const PASSTHROUGH: Recorder = {
  http: (run) => run(),
  tool: (_name, run) => run(),
};

// Caller ids and skill names stay out of attributes: they are unbounded and may identify a user.
export function createRecorder(telemetry: PmcpTelemetry | undefined): Recorder {
  if (!telemetry?.tracer && !telemetry?.meter) return PASSTHROUGH;
  const { tracer, meter } = telemetry;
  const httpRequests = meter?.createCounter("pmcp.http.requests", {
    description: "HTTP requests to the skill handler, by outcome",
  });
  const httpDuration = meter?.createHistogram("pmcp.http.duration", {
    description: "Time to the response head of a skill handler request",
    unit: "s",
  });
  const toolCalls = meter?.createCounter("pmcp.tool.calls", {
    description: "MCP tool calls, by tool and outcome",
  });
  const toolDuration = meter?.createHistogram("pmcp.tool.duration", {
    description: "MCP tool call duration",
    unit: "s",
  });
  return {
    http: (run) =>
      inSpan(tracer, "pmcp.http.request", {}, async (span) => {
        const start = performance.now();
        let attributes: TelemetryAttributes = { outcome: "error" };
        try {
          const response = await run();
          attributes = {
            outcome: outcomeOf(response.status),
            "http.response.status_code": response.status,
          };
          span?.setAttribute("http.response.status_code", response.status);
          span?.setAttribute("pmcp.outcome", attributes["outcome"]!);
          if (response.status >= 500) span?.setStatus({ code: STATUS_ERROR });
          return response;
        } finally {
          httpRequests?.add(1, attributes);
          httpDuration?.record(seconds(start), attributes);
        }
      }),
    tool: (name, run) =>
      inSpan(
        tracer,
        `execute_tool ${name}`,
        { "gen_ai.tool.name": name },
        async (span) => {
          const start = performance.now();
          let outcome = "error";
          try {
            const result = await run();
            outcome = isToolError(result) ? "tool_error" : "ok";
            span?.setStatus({
              code: outcome === "ok" ? STATUS_OK : STATUS_ERROR,
            });
            return result;
          } finally {
            const attributes = { tool: name, outcome };
            toolCalls?.add(1, attributes);
            toolDuration?.record(seconds(start), attributes);
          }
        },
      ),
  };
}
