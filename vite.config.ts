import type { IncomingMessage, ServerResponse } from 'node:http';
import { Buffer } from 'node:buffer';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const PROXY_PATH = '/__webcontainer_proxy';

export default defineConfig({
  plugins: [react(), webContainerProxyPlugin()],
});

function webContainerProxyPlugin(): Plugin {
  return {
    name: 'web-container-proxy',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (!isProxyRequest(req)) {
          next();
          return;
        }

        void handleProxyRequest(req, res);
      });
    },
    configurePreviewServer(server) {
      server.middlewares.use((req, res, next) => {
        if (!isProxyRequest(req)) {
          next();
          return;
        }

        void handleProxyRequest(req, res);
      });
    },
  };
}

function isProxyRequest(req: IncomingMessage) {
  return getLocalRequestUrl(req).pathname.startsWith(`${PROXY_PATH}/`)
    || getLocalRequestUrl(req).pathname === PROXY_PATH;
}

async function handleProxyRequest(req: IncomingMessage, res: ServerResponse) {
  if (req.method === 'OPTIONS') {
    writeCorsHeaders(res);
    res.statusCode = 204;
    res.end();
    return;
  }

  try {
    const target = parseProxyTarget(req);
    if (!target) {
      sendText(res, 400, 'Missing or invalid proxy target');
      return;
    }

    const targetUrl = new URL(target);
    if (!['http:', 'https:'].includes(targetUrl.protocol)) {
      sendText(res, 400, 'Only http and https URLs are supported');
      return;
    }

    const upstream = await fetch(targetUrl, {
      redirect: 'follow',
      method: req.method === 'HEAD' ? 'HEAD' : 'GET',
      headers: {
        Accept: req.headers.accept ?? '*/*',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
        Referer: `${targetUrl.origin}/`,
        'User-Agent':
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36',
      },
    });

    const finalUrl = upstream.url || targetUrl.toString();
    const contentType = upstream.headers.get('content-type') ?? guessContentType(finalUrl);

    writeCorsHeaders(res);
    res.statusCode = upstream.status;
    res.setHeader('x-web-container-final-url', finalUrl);
    res.setHeader('cache-control', 'public, max-age=300');
    res.setHeader('content-type', contentType);

    if (req.method === 'HEAD') {
      res.end();
      return;
    }

    const body = Buffer.from(await upstream.arrayBuffer());
    res.setHeader('content-length', body.length);
    res.end(body);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Proxy request failed';
    sendText(res, 502, message);
  }
}

function parseProxyTarget(req: IncomingMessage) {
  const localUrl = getLocalRequestUrl(req);

  if (localUrl.pathname === PROXY_PATH) {
    return localUrl.searchParams.get('url');
  }

  const rest = localUrl.pathname.slice(`${PROXY_PATH}/`.length);
  const [scheme, host, ...pathParts] = rest.split('/');
  if (!scheme || !host || !['http', 'https'].includes(scheme)) {
    return null;
  }

  const path = `/${pathParts.join('/')}`;
  return `${scheme}://${host}${path}${localUrl.search}`;
}

function getLocalRequestUrl(req: IncomingMessage) {
  const originalUrl = (req as IncomingMessage & { originalUrl?: string }).originalUrl ?? req.url ?? '';
  return new URL(originalUrl, 'http://127.0.0.1');
}

function sendText(res: ServerResponse, statusCode: number, message: string) {
  writeCorsHeaders(res);
  res.statusCode = statusCode;
  res.setHeader('content-type', 'text/plain; charset=utf-8');
  res.end(message);
}

function writeCorsHeaders(res: ServerResponse) {
  res.setHeader('access-control-allow-origin', '*');
  res.setHeader('access-control-allow-methods', 'GET,HEAD,OPTIONS');
  res.setHeader('access-control-allow-headers', 'content-type,accept');
  res.setHeader('access-control-expose-headers', 'x-web-container-final-url,content-type');
}

function guessContentType(url: string) {
  if (/\.js(?:[?#]|$)/i.test(url)) {
    return 'text/javascript; charset=utf-8';
  }

  if (/\.css(?:[?#]|$)/i.test(url)) {
    return 'text/css; charset=utf-8';
  }

  if (/\.svg(?:[?#]|$)/i.test(url)) {
    return 'image/svg+xml';
  }

  if (/\.(png|jpe?g|gif|webp|ico)(?:[?#]|$)/i.test(url)) {
    return 'image/*';
  }

  return 'application/octet-stream';
}
