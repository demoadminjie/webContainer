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
  return getLocalRequestUrl(req).pathname === PROXY_PATH;
}

async function handleProxyRequest(req: IncomingMessage, res: ServerResponse) {
  if (req.method === 'OPTIONS') {
    writeCorsHeaders(res);
    res.statusCode = 204;
    res.end();
    return;
  }

  try {
    const localUrl = getLocalRequestUrl(req);
    const target = localUrl.searchParams.get('url');

    if (!target) {
      sendText(res, 400, 'Missing url query parameter');
      return;
    }

    const targetUrl = new URL(target);
    if (!['http:', 'https:'].includes(targetUrl.protocol)) {
      sendText(res, 400, 'Only http and https URLs are supported');
      return;
    }

    const upstream = await fetch(targetUrl, {
      redirect: 'follow',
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
    const isCss = contentType.includes('text/css') || /\.css(?:[?#]|$)/i.test(finalUrl);

    writeCorsHeaders(res);
    res.statusCode = upstream.status;
    res.setHeader('x-web-container-final-url', finalUrl);
    res.setHeader('cache-control', 'public, max-age=300');

    if (isCss) {
      const css = await upstream.text();
      const rewrittenCss = rewriteCssForProxy(css, finalUrl);
      res.setHeader('content-type', contentType || 'text/css; charset=utf-8');
      res.setHeader('content-length', Buffer.byteLength(rewrittenCss));
      res.end(rewrittenCss);
      return;
    }

    const body = Buffer.from(await upstream.arrayBuffer());
    res.setHeader('content-type', contentType);
    res.setHeader('content-length', body.length);
    res.end(body);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Proxy request failed';
    sendText(res, 502, message);
  }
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
}

function guessContentType(url: string) {
  if (/\.js(?:[?#]|$)/i.test(url)) {
    return 'text/javascript; charset=utf-8';
  }

  if (/\.css(?:[?#]|$)/i.test(url)) {
    return 'text/css; charset=utf-8';
  }

  if (/\.(png|jpe?g|gif|webp|svg|ico)(?:[?#]|$)/i.test(url)) {
    return 'image/*';
  }

  return 'application/octet-stream';
}

function rewriteCssForProxy(cssText: string, baseUrl: string) {
  const base = new URL(baseUrl);

  return cssText
    .replace(
      /@import\s+(?:url\(\s*)?(['"]?)([^'")\s;]+)\1\s*\)?/g,
      (match, quote: string, rawUrl: string) => {
        const url = rawUrl.trim();
        if (shouldSkipUrl(url)) {
          return match;
        }

        return match.replace(rawUrl, toProxyUrl(url, base));
      },
    )
    .replace(/url\((['"]?)(.*?)\1\)/g, (match, quote: string, rawUrl: string) => {
      const url = rawUrl.trim();
      if (shouldSkipUrl(url)) {
        return match;
      }

      return `url(${quote}${toProxyUrl(url, base)}${quote})`;
    });
}

function toProxyUrl(rawUrl: string, base: URL) {
  return `${PROXY_PATH}?url=${encodeURIComponent(new URL(rawUrl, base).toString())}`;
}

function shouldSkipUrl(value: string) {
  const normalized = value.trim().toLowerCase();
  return (
    !normalized ||
    normalized.startsWith('#') ||
    normalized.startsWith('data:') ||
    normalized.startsWith('blob:') ||
    normalized.startsWith('mailto:') ||
    normalized.startsWith('tel:') ||
    normalized.startsWith('javascript:')
  );
}
