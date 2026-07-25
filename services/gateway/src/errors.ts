export interface ErrorEnvelope {
  error: {
    code: string;
    message: string;
    retryable: boolean;
    runId?: string;
  };
}

export class GatewayHttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryable: boolean;
  readonly runId: string | undefined;
  readonly allow: string | undefined;

  constructor(
    status: number,
    code: string,
    message: string,
    options: {
      retryable?: boolean | undefined;
      runId?: string | undefined;
      allow?: string | undefined;
    } = {}
  ) {
    super(message);
    this.name = "GatewayHttpError";
    this.status = status;
    this.code = code;
    this.retryable = options.retryable ?? false;
    this.runId = options.runId;
    this.allow = options.allow;
  }
}

function externalCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
  return typeof error.code === "string" ? error.code : undefined;
}

export function normalizeError(error: unknown, runId?: string): GatewayHttpError {
  if (error instanceof GatewayHttpError) return error;

  switch (externalCode(error)) {
    case "INPUT_INVALID":
      return new GatewayHttpError(400, "INPUT_INVALID", "Request input is invalid", { runId });
    case "RUN_ALREADY_ACTIVE":
      return new GatewayHttpError(409, "RUN_ALREADY_ACTIVE", "A run is already active", { runId });
    case "RUN_NOT_FOUND":
      return new GatewayHttpError(404, "RUN_NOT_FOUND", "Run was not found", { runId });
    case "PROOF_NOT_FOUND":
      return new GatewayHttpError(404, "PROOF_NOT_FOUND", "Proof was not found", { runId });
    case "MANIFEST_INVALID":
      return new GatewayHttpError(422, "MANIFEST_INVALID", "Evidence validation failed", { runId });
    case "RECORDED_EVIDENCE_INVALID":
      return new GatewayHttpError(422, "RECORDED_EVIDENCE_INVALID", "Recorded evidence validation failed", {
        runId
      });
    case "LIVE_SOURCE_BLOCKED":
    case "LIVE_SOURCE_NOT_IMPLEMENTED":
    case "EVO_UNAVAILABLE":
      return new GatewayHttpError(503, "EVO_UNAVAILABLE", "Run source is unavailable", {
        retryable: true,
        runId
      });
    case "BPP_UNAVAILABLE":
    case "PROJECTION_UNAVAILABLE":
      return new GatewayHttpError(503, "PROOF_SYNC_FAILED", "Proof service is unavailable", {
        retryable: true,
        runId
      });
    default:
      return new GatewayHttpError(500, "INTERNAL_ERROR", "The request could not be completed", {
        runId
      });
  }
}

export function toErrorEnvelope(error: GatewayHttpError): ErrorEnvelope {
  return {
    error: {
      code: error.code,
      message: error.message,
      retryable: error.retryable,
      ...(error.runId ? { runId: error.runId } : {})
    }
  };
}
