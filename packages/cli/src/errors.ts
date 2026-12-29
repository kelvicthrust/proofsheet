// One error shape for usage, IPC and host failures, plus the documented exit codes.

export type ErrorEnvelope = {
  code: string;
  message: string;
  status: number;
  retryable: boolean;
  [detail: string]: unknown;
};

const DETAILS = ['at', 'issues', 'current', 'blockers', 'retryAfterMs', 'operationId'] as const;

export class CliError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.code = code;
    Object.assign(this, details);
  }
}

export function usage(message: string): CliError {
  return new CliError(400, 'usage', message);
}

export function statusOf(error: unknown): number | undefined {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === 'number' ? status : undefined;
}

const SYSTEM_ERRORS: Record<string, [number, string]> = {
  ENOENT: [404, 'not_found'],
  EACCES: [403, 'denied'],
  EPERM: [403, 'denied'],
  EADDRINUSE: [409, 'port_in_use'],
};

export function envelope(error: unknown): ErrorEnvelope {
  const source = (typeof error === 'object' && error !== null ? error : {}) as Record<string, unknown>;
  let status = statusOf(error) ?? 500;
  let code = typeof source.code === 'string' ? source.code : 'internal';
  const system = statusOf(error) === undefined ? SYSTEM_ERRORS[code] : undefined;
  if (system) [status, code] = system;
  const result: ErrorEnvelope = {
    code,
    status,
    message: error instanceof Error ? error.message : String(source.message ?? error),
    retryable: status === 429 || status === 503 || status === 507,
  };
  for (const key of DETAILS) if (source[key] !== undefined) result[key] = source[key];
  return result;
}

export function fromEnvelope(value: ErrorEnvelope): CliError {
  const { status, code, message, ...details } = value;
  return new CliError(status, code, message, details);
}

export function exitCode(status: number): number {
  if ([400, 404, 413, 422].includes(status)) return 2;
  if (status === 401 || status === 403) return 3;
  if (status === 409 || status === 410) return 4;
  if (status === 426) return 6;
  return 5;
}
