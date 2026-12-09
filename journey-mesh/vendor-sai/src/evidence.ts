export interface HttpEvidence {
  at: string
  method: string
  url: string
  status: number
  authenticated: boolean
}

/** Allow-list projection: credentials and payloads never enter evidence. */
export function normalizeHar(value: unknown): HttpEvidence[] {
  const har = value as { log?: { entries?: Array<{ startedDateTime: string;
    request: { method: string; url: string; headers?: Array<{ name: string; value: string }> };
    response: { status: number } }> } }
  if (!Array.isArray(har?.log?.entries)) throw new Error('Invalid HAR entries')
  return har.log.entries.map(entry => {
    const url = new URL(entry.request.url)
    if (!['http:', 'https:'].includes(url.protocol) || !Number.isFinite(Date.parse(entry.startedDateTime)) ||
      !Number.isInteger(entry.response.status) || typeof entry.request.method !== 'string') throw new Error('Invalid HAR request')
    return { at: entry.startedDateTime, method: entry.request.method, url: url.origin + url.pathname,
      status: entry.response.status,
      authenticated: !!entry.request.headers?.some(h => h.name.toLowerCase() === 'authorization' && h.value.trim().length > 0) }
  })
}
