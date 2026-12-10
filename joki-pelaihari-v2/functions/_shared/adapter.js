export async function runVercelHandler(handler, request, env) {
  const url = new URL(request.url);
  const headers = Object.fromEntries(request.headers.entries());
  let body;
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    const raw = await request.text();
    if (raw) {
      const contentType = String(headers['content-type'] || '');
      if (/^application\/json(?:\s*;|\s*$)/i.test(contentType)) {
        try { body = JSON.parse(raw); } catch { body = raw; }
      } else {
        body = raw;
      }
    }
  }

  // Mirror Pages environment bindings for existing Vercel-compatible handlers.
  if (typeof process !== 'undefined' && process.env) {
    for (const [key, value] of Object.entries(env || {})) {
      if (typeof value === 'string') process.env[key] = value;
    }
  }

  const req = {
    method: request.method,
    headers,
    body,
    query: Object.fromEntries(url.searchParams.entries())
  };

  const responseHeaders = new Headers();
  let statusCode = 200;
  let responseBody = null;
  const res = {
    status(code) {
      statusCode = Number(code) || 200;
      return this;
    },
    setHeader(name, value) {
      if (String(name).toLowerCase() === 'set-cookie' && Array.isArray(value)) {
        for (const cookie of value) responseHeaders.append(name, String(cookie));
      } else {
        responseHeaders.set(name, Array.isArray(value) ? value.join(', ') : String(value));
      }
      return this;
    },
    json(value) {
      responseHeaders.set('Content-Type', 'application/json; charset=utf-8');
      responseBody = JSON.stringify(value);
      return this;
    },
    end(value) {
      responseBody = value === undefined ? null : value;
      return this;
    },
    send(value) {
      if (value && typeof value === 'object') return this.json(value);
      responseBody = value === undefined ? null : value;
      return this;
    }
  };

  try {
    await handler(req, res);
  } catch (error) {
    console.error('Vercel handler adapter error', error);
    return new Response('Internal Server Error', { status: 500 });
  }

  if (statusCode === 204 || statusCode === 304) responseBody = null;
  return new Response(responseBody, { status: statusCode, headers: responseHeaders });
}
