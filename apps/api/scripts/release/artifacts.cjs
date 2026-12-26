const { randomUUID } = require('node:crypto');
const { DomUtils, parseDocument } = require('htmlparser2');

const validRevision = (value) =>
  typeof value === 'string' && value.length === 40 && /^[0-9a-f]+$/.test(value);

function targetUrl(value) {
  const url = new URL(value);
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new Error('Invalid release target URL');
  return url;
}

async function readBody(response) {
  const maxBytes = 256 * 1024;
  if (!response.body) throw new Error('Missing response body');
  const reader = response.body.getReader();
  const chunks = [];
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks).toString('utf8');
      bytes += value.byteLength;
      if (bytes > maxBytes) throw new Error('Release response too large');
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

const extract = {
  api: (body) => JSON.parse(body)?.revision,
  web: (body) => {
    const heads = DomUtils.getElementsByTagName(
      'head',
      parseDocument(body).children,
    );
    if (heads.length !== 1) return undefined;
    const markers = heads[0].children.filter(
      (node) =>
        node.type === 'tag' &&
        node.name === 'meta' &&
        node.attribs.name === 'knowbase-release',
    );
    return markers.length === 1 ? markers[0].attribs.content : undefined;
  },
};

async function verifyArtifact(kind, target, expected, timeout) {
  const url = new URL(target);
  url.searchParams.set('_kb_release_check', randomUUID());
  const signal = AbortSignal.timeout(timeout);
  try {
    const response = await fetch(url, {
      cache: 'no-store',
      redirect: 'manual',
      signal,
    });
    const contentType = kind === 'api' ? 'application/json' : 'text/html';
    if (
      response.status !== 200 ||
      response.headers
        .get('content-type')
        ?.split(';')[0]
        .trim()
        .toLowerCase() !== contentType
    ) {
      await response.body?.cancel();
      return {
        status: 'failed',
        reason: 'unexpected_response',
        httpStatus: response.status,
      };
    }
    const body = await readBody(response);
    let revision;
    try {
      revision = extract[kind](body);
    } catch {
      return { status: 'failed', reason: 'invalid_revision' };
    }
    if (!validRevision(revision))
      return { status: 'failed', reason: 'invalid_revision' };
    return revision === expected
      ? { status: 'ok', revision }
      : { status: 'failed', reason: 'version_mismatch', revision };
  } catch {
    return {
      status: 'failed',
      reason: signal.aborted ? 'timeout' : 'unavailable',
    };
  }
}

module.exports = { validRevision, targetUrl, verifyArtifact };
