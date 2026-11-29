import { isOnLike } from './format.js';

/** state://deviceId/field */
export function parseStateAddress(address) {
  if (typeof address !== 'string' || !address.startsWith('state://')) return null;
  const rest = address.slice('state://'.length);
  const slash = rest.indexOf('/');
  const deviceId = (slash >= 0 ? rest.slice(0, slash) : rest).trim();
  const field = (slash >= 0 ? rest.slice(slash + 1) : 'state').trim() || 'state';
  if (!deviceId) return null;
  return { deviceId, field };
}

/** history://deviceId?field=temp&range=24h&agg=avg */
export function parseHistoryAddress(address) {
  if (typeof address !== 'string' || !address.startsWith('history://')) return null;
  const rest = address.slice('history://'.length);
  const mark = rest.indexOf('?');
  const path = mark >= 0 ? rest.slice(0, mark) : rest;
  const query = mark >= 0 ? rest.slice(mark + 1) : '';
  const params = {};
  for (const pair of query.split('&')) {
    if (!pair) continue;
    const [rawKey, rawValue = ''] = pair.split('=');
    try {
      params[decodeURIComponent(rawKey)] = decodeURIComponent(rawValue);
    } catch {
      params[rawKey] = rawValue;
    }
  }
  return { deviceId: path.replace(/\/+$/, ''), ...params };
}

/** visibleWhen：`state://id/field == "on"`，仅支持 == != > <。 */
export const VISIBLE_PATTERN = /^\s*(state:\/\/[^\s]+?)\s*(==|!=|>=|<=|>|<)\s*(.+?)\s*$/;

export function parseVisibleWhen(expression) {
  if (typeof expression !== 'string') return null;
  const match = VISIBLE_PATTERN.exec(expression);
  if (!match) return null;
  let expected = match[3];
  if ((expected.startsWith('"') && expected.endsWith('"')) || (expected.startsWith("'") && expected.endsWith("'"))) {
    expected = expected.slice(1, -1);
  } else if (/^-?[0-9]+(?:\.[0-9]+)?$/.test(expected)) {
    expected = Number(expected);
  } else if (expected === 'true' || expected === 'false') {
    expected = expected === 'true';
  }
  return { address: match[1], op: match[2], value: expected };
}

export function compareBinding(actual, op, expected) {
  if (actual === undefined) return false;
  if (op === '==' || op === '!=') {
    let equal;
    if (typeof expected === 'boolean') equal = isOnLike(actual) === expected;
    else if (typeof expected === 'number') equal = Number(actual) === expected;
    else equal = String(actual) === String(expected);
    return op === '==' ? equal : !equal;
  }
  const left = Number(actual);
  const right = Number(expected);
  if (!Number.isFinite(left) || !Number.isFinite(right)) return false;
  if (op === '>') return left > right;
  if (op === '<') return left < right;
  if (op === '>=') return left >= right;
  if (op === '<=') return left <= right;
  return false;
}
