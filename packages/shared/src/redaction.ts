const SENSITIVE_KEY_PATTERN =
  /token|secret|password|authorization|cookie|api_?key|private_?key|refresh|client_secret|signing_secret|passcode/i;

const TOKEN_VALUE_PATTERNS: RegExp[] = [
  /\bgh[pousr]_[A-Za-z0-9_]{10,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{10,}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  /\bya29\.[A-Za-z0-9\-_]{10,}\b/g,
  /\b1\/\/[A-Za-z0-9\-_]{10,}\b/g,
  /\bntn_[A-Za-z0-9]{10,}\b/g,
  /\bsecret_[A-Za-z0-9]{10,}\b/g,
  /\bab_mcp_[A-Za-z0-9\-_]{10,}\b/g,
  /\bAIza[0-9A-Za-z\-_]{20,}\b/g,
  /Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi,
];

export function redactString(value: string): string {
  let out = value;
  for (const pattern of TOKEN_VALUE_PATTERNS) {
    out = out.replace(pattern, '[REDACTED]');
  }
  return out;
}

export function redactSecrets<T>(input: T, depth = 0): T {
  if (depth > 12 || input === null || input === undefined) {
    return input;
  }

  if (typeof input === 'string') {
    return redactString(input) as unknown as T;
  }

  if (typeof input !== 'object') {
    return input;
  }

  if (Array.isArray(input)) {
    return input.map((item) => redactSecrets(item, depth + 1)) as unknown as T;
  }

  if (input instanceof Date) {
    return input;
  }

  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(input as Record<string, unknown>)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      out[key] = '[REDACTED]';
    } else {
      out[key] = redactSecrets(val, depth + 1);
    }
  }
  return out as T;
}
