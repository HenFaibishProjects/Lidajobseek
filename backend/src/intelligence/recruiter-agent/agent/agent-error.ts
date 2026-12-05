const SAFE_CODES = new Set([
  'invalid_grant',
  'invalid_client',
  'invalid_scope',
  'unauthorized_client',
  'insufficient_quota',
  'model_not_found',
  'invalid_api_key',
  'rate_limit_exceeded',
  'ETIMEDOUT',
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'EAUTH',
  'EENVELOPE',
  'PROVIDER_NOT_CONFIGURED',
  'LLM_FAILURE',
  'TAVILY_FAILURE',
  'FIRECRAWL_FAILURE',
  'TIMEOUT',
  'STRUCTURED_OUTPUT_INVALID',
  'EVIDENCE_INVALID',
  'DATABASE_FAILURE',
  'CANDIDATE_PROFILE_INVALID',
]);

export function agentErrorDetails(error: unknown) {
  const failure = error as {
    name?: string;
    code?: unknown;
    status?: unknown;
    statusCode?: unknown;
    responseCode?: unknown;
    data?: { error?: { code?: unknown } };
    response?: { status?: unknown; data?: { error?: unknown } };
  } | null;
  const status =
    failure?.statusCode ??
    failure?.responseCode ??
    failure?.response?.status ??
    failure?.status;
  const oauthError = failure?.response?.data?.error;
  const code =
    (typeof oauthError === 'string' ? oauthError : undefined) ??
    failure?.data?.error?.code ??
    failure?.code;
  const errorType = failure?.name ?? '';
  return {
    errorType: /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(errorType)
      ? errorType
      : 'Error',
    ...(typeof status === 'number' ? { status } : {}),
    ...(typeof code === 'string' &&
    (SAFE_CODES.has(code) || /^[0-9A-Z]{5}$/.test(code))
      ? { code }
      : {}),
  };
}
