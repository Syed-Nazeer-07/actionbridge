import type { ConditionRule } from '@actionbridge/shared';
import { getByPath } from './template.js';

export function evaluateRule(rule: ConditionRule, context: Record<string, unknown>): boolean {
  const actual = getByPath(context, rule.path);

  switch (rule.operator) {
    case 'exists':
      return actual !== undefined && actual !== null && actual !== '';
    case 'equals':
      return actual === rule.value;
    case 'not_equals':
      return actual !== rule.value;
    case 'contains':
      if (typeof actual === 'string') {
        return actual.includes(String(rule.value ?? ''));
      }
      if (Array.isArray(actual)) {
        return actual.includes(rule.value);
      }
      return false;
    case 'gt':
      return Number(actual) > Number(rule.value);
    case 'lt':
      return Number(actual) < Number(rule.value);
    default:
      return false;
  }
}

export function evaluateConditions(
  rules: ConditionRule[],
  matchMode: 'all' | 'any',
  context: Record<string, unknown>
): boolean {
  if (rules.length === 0) return true;
  if (matchMode === 'any') {
    return rules.some((rule) => evaluateRule(rule, context));
  }
  return rules.every((rule) => evaluateRule(rule, context));
}
