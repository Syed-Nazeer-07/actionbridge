import { AppError, HTTP_STEP_URL } from '@actionbridge/shared';

const blockedKeys = new Set(['__proto__', 'constructor', 'prototype']);

export function getByPath(root: unknown, rawPath: string): unknown {
  if (!rawPath) return undefined;
  const normalized = rawPath.replace(/\[(\d+)\]/g, '.$1');
  const parts = normalized.split('.').filter(Boolean);

  let current: unknown = root;
  for (const part of parts) {
    if (blockedKeys.has(part) || current === null || current === undefined) return undefined;
    if (Array.isArray(current)) {
      const idx = Number(part);
      if (!Number.isInteger(idx) || idx < 0 || idx >= current.length) return undefined;
      current = current[idx];
    } else if (typeof current === 'object') {
      if (!Object.hasOwn(current, part)) return undefined;
      current = (current as Record<string, unknown>)[part];
    } else {
      return undefined;
    }
  }
  return current;
}

const EXACT_PLACEHOLDER_RE = /^\{\{\s*([A-Za-z0-9_.\[\]-]+)\s*\}\}$/;
const INLINE_PLACEHOLDER_RE = /\{\{\s*([A-Za-z0-9_.\[\]-]+)\s*\}\}/g;

/**
 * Variables may fill in the path and query of a URL, never the host, and each value
 * is encoded so event data cannot change which endpoint is called.
 */
export function resolveUrlTemplate(template: string, context: Record<string, unknown>): string {
  const invalid = (safeMessage: string) => new AppError({ code: 'VALIDATION_ERROR', statusCode: 400, safeMessage });
  if (!HTTP_STEP_URL.test(template)) throw invalid('An HTTP step needs a fixed https:// host before any variables.');
  return template.replace(INLINE_PLACEHOLDER_RE, (_full, expr: string) => {
    const value = getByPath(context, expr);
    const text = value === null || value === undefined ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
    if (text === '.' || text === '..') throw invalid('A value in the URL would change its path.');
    return encodeURIComponent(text);
  });
}

export function resolveTemplateValue(
  template: unknown,
  context: Record<string, unknown>
): unknown {
  if (typeof template === 'string') {
    const exactMatch = template.match(EXACT_PLACEHOLDER_RE);
    if (exactMatch) {
      return getByPath(context, exactMatch[1]!);
    }
    return template.replace(INLINE_PLACEHOLDER_RE, (_full, expr: string) => {
      const val = getByPath(context, expr);
      if (val === null || val === undefined) return '';
      if (typeof val === 'object') return JSON.stringify(val);
      return String(val);
    });
  }

  if (Array.isArray(template)) {
    return template.map((item) => resolveTemplateValue(item, context));
  }

  if (template !== null && typeof template === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(template as Record<string, unknown>)) {
      if (blockedKeys.has(k)) {
        throw new AppError({ code: 'VALIDATION_ERROR', statusCode: 400, safeMessage: 'Unsafe key in workflow template.' });
      }
      out[k] = resolveTemplateValue(v, context);
    }
    return out;
  }

  return template;
}
