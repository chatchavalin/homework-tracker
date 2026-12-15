// Shared fail-closed authentication and bounded input helpers for private APIs.
export function authorized(req, secret) {
  if (typeof secret !== 'string' || secret.length < 1) return false;
  const headers = req?.headers || {};
  const value = headers.authorization || headers.Authorization || '';
  const match = /^Bearer ([^\s]+)$/.exec(String(value));
  return !!match && match[1] === secret;
}

export function boundedString(value, max) {
  if (typeof value !== 'string') return null;
  const result = value.trim();
  return result && result.length <= max ? result : null;
}

export function boundedQuery(req, limits) {
  const query = req?.query || {};
  const result = {};
  for (const [key, max] of Object.entries(limits)) {
    const value = query[key];
    if (value == null) { result[key] = ''; continue; }
    if (typeof value !== 'string' || value.length > max) return null;
    result[key] = value;
  }
  return result;
}