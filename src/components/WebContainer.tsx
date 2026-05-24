import DOMPurify, { type Config } from 'dompurify';
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import './WebContainer.css';

type RenderStatus = 'idle' | 'loading' | 'rendering' | 'ready' | 'error';

export type WebContainerResourceKind =
  | 'document'
  | 'stylesheet'
  | 'script'
  | 'image'
  | 'media'
  | 'font'
  | 'anchor'
  | 'form'
  | 'other';

export type WebContainerResourceUrlTransformer = (
  absoluteUrl: string,
  kind: WebContainerResourceKind,
) => string;

interface ScriptDescriptor {
  content: string;
  src: string | null;
  type: string | null;
  async: boolean;
  defer: boolean;
}

export interface ParsedLlmHtml {
  bodyHtml: string;
  headHtml: string;
  scripts: ScriptDescriptor[];
  title: string;
  sourceHtml: string;
  stylesheetsParsed: number;
  externalStylesheets: number;
}

export interface WebContainerRenderMeta {
  title: string;
  renderedAt: number;
  scriptsExecuted: number;
  scriptErrors: number;
  scriptsParsed: number;
  externalScripts: number;
  stylesheetsParsed: number;
  externalStylesheets: number;
  sanitized: boolean;
  sourceLength: number;
  sourceUrl?: string;
}

export interface WebContainerProps {
  html?: string;
  src?: string;
  title?: string;
  baseUrl?: string;
  proxyEndpoint?: string;
  transformResourceUrl?: WebContainerResourceUrlTransformer;
  inlineExternalStylesheets?: boolean;
  className?: string;
  style?: CSSProperties;
  minHeight?: number | string;
  sanitize?: boolean;
  allowScripts?: boolean;
  showChrome?: boolean;
  emptyState?: ReactNode;
  onReady?: (meta: WebContainerRenderMeta) => void;
  onError?: (error: Error) => void;
}

const DEFAULT_EMPTY_STATE = '传入 LLM 返回的 HTML 或远程 URL 后会在这里渲染。';
const DEFAULT_PROXY_ENDPOINT = '/__webcontainer_proxy';

const SHADOW_BASE_STYLES = `
  :host {
    all: initial;
    color-scheme: light;
  }

  *,
  *::before,
  *::after {
    box-sizing: border-box;
  }

  .web-container-shadow-root {
    width: 100%;
    min-height: inherit;
    font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    color: #1f2937;
    background: #ffffff;
  }

  .web-container-document {
    min-height: inherit;
    overflow: auto;
  }

  .web-container-document img,
  .web-container-document video,
  .web-container-document canvas,
  .web-container-document svg {
    max-width: 100%;
  }
`;

const SANITIZE_CONFIG = {
  USE_PROFILES: { html: true, svg: true, svgFilters: true, mathMl: true },
  ADD_TAGS: ['style', 'link'],
  ADD_ATTR: [
    'aria-label',
    'aria-labelledby',
    'aria-describedby',
    'as',
    'href',
    'media',
    'target',
    'rel',
    'type',
    'loading',
    'decoding',
    'fetchpriority',
  ],
  FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'base'],
  FORBID_ATTR: ['srcdoc'],
} satisfies Config;

const RESOURCE_ATTRIBUTES = ['src', 'href', 'poster', 'action'] as const;

export function extractHtmlFromLlmResponse(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) {
    return '';
  }

  const htmlFence = trimmed.match(/```(?:html|xhtml|xml)\s*([\s\S]*?)```/i);
  if (htmlFence?.[1]) {
    return htmlFence[1].trim();
  }

  const anyFence = trimmed.match(/```\s*([\s\S]*?)```/);
  if (anyFence?.[1]) {
    return anyFence[1].trim();
  }

  const firstHtmlIndex = findFirstHtmlStart(trimmed);
  if (firstHtmlIndex > 0) {
    return trimmed.slice(firstHtmlIndex).trim();
  }

  return trimmed;
}

export function parseLlmHtml(
  input: string,
  baseUrl?: string,
  transformResourceUrl?: WebContainerResourceUrlTransformer,
): ParsedLlmHtml {
  const sourceHtml = extractHtmlFromLlmResponse(input);

  if (typeof DOMParser === 'undefined') {
    return {
      bodyHtml: sourceHtml,
      headHtml: '',
      scripts: [],
      sourceHtml,
      title: '',
      stylesheetsParsed: 0,
      externalStylesheets: 0,
    };
  }

  const parser = new DOMParser();
  const parsedDocument = parser.parseFromString(sourceHtml, 'text/html');

  if (baseUrl) {
    rewriteRelativeUrls(parsedDocument, baseUrl, transformResourceUrl);
  }

  parsedDocument
    .querySelectorAll('[integrity]')
    .forEach((element) => element.removeAttribute('integrity'));

  const scripts = Array.from(parsedDocument.querySelectorAll('script')).map((script) => ({
    content: script.textContent ?? '',
    src: script.getAttribute('src'),
    type: script.getAttribute('type'),
    async: script.async,
    defer: script.defer,
  }));

  parsedDocument.querySelectorAll('script').forEach((script) => script.remove());

  const title = parsedDocument.querySelector('title')?.textContent?.trim() ?? '';
  const stylesheetNodes = Array.from(
    parsedDocument.querySelectorAll('style, link[rel~="stylesheet"]'),
  );
  const externalStylesheets = stylesheetNodes.filter(
    (node) => node instanceof HTMLLinkElement && Boolean(node.href),
  ).length;
  const headHtml = Array.from(
    parsedDocument.head.querySelectorAll('style, link[rel~="stylesheet"]'),
  )
    .map((node) => node.outerHTML)
    .join('\n');

  return {
    bodyHtml: parsedDocument.body.innerHTML,
    headHtml,
    scripts,
    sourceHtml,
    title,
    stylesheetsParsed: stylesheetNodes.length,
    externalStylesheets,
  };
}

export function WebContainer({
  html = '',
  src,
  title,
  baseUrl,
  proxyEndpoint = DEFAULT_PROXY_ENDPOINT,
  transformResourceUrl,
  inlineExternalStylesheets = true,
  className,
  style,
  minHeight = 360,
  sanitize = true,
  allowScripts = false,
  showChrome = false,
  emptyState = DEFAULT_EMPTY_STATE,
  onReady,
  onError,
}: WebContainerProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [status, setStatus] = useState<RenderStatus>('idle');
  const [renderTitle, setRenderTitle] = useState(title ?? 'LLM HTML');
  const [errorMessage, setErrorMessage] = useState('');

  const rootClassName = useMemo(
    () => ['web-container', className].filter(Boolean).join(' '),
    [className],
  );

  const containerStyle = useMemo<CSSProperties>(
    () => ({
      ...style,
      minHeight,
    }),
    [minHeight, style],
  );

  useEffect(() => {
    const host = hostRef.current;
    if (!host) {
      return;
    }

    const inlineSource = html.trim();
    const sourceUrl = src ? normalizeHttpUrl(src) : undefined;
    const shadowRoot = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
    clearShadowRoot(shadowRoot);

    if (!inlineSource && !sourceUrl) {
      setStatus('idle');
      setErrorMessage('');
      setRenderTitle(title ?? 'LLM HTML');
      return;
    }

    let disposed = false;

    const render = async () => {
      try {
        setStatus(sourceUrl ? 'loading' : 'rendering');
        setErrorMessage('');

        const loaded = sourceUrl
          ? await loadRemoteHtml(sourceUrl, proxyEndpoint)
          : { html: inlineSource, finalUrl: baseUrl };

        if (disposed) {
          return;
        }

        setStatus('rendering');

        const resourceUrlTransformer =
          transformResourceUrl ??
          (proxyEndpoint
            ? createProxyResourceTransformer(proxyEndpoint)
            : undefined);
        const resolvedBaseUrl = loaded.finalUrl ?? baseUrl;
        const parsed = parseLlmHtml(loaded.html, resolvedBaseUrl, resourceUrlTransformer);
        const resolvedTitle = (title ?? parsed.title) || 'LLM HTML';
        const resolvedHeadHtml = inlineExternalStylesheets
          ? await inlineStylesheets(parsed.headHtml, resourceUrlTransformer)
          : parsed.headHtml;
        const headHtml = sanitize ? sanitizeHtml(resolvedHeadHtml) : resolvedHeadHtml;
        const bodyHtml = sanitize ? sanitizeHtml(parsed.bodyHtml) : parsed.bodyHtml;

        if (disposed) {
          return;
        }

        clearShadowRoot(shadowRoot);
        appendBaseStyles(shadowRoot);
        appendHtmlFragment(shadowRoot, headHtml);

        const documentRoot = document.createElement('div');
        documentRoot.className = 'web-container-shadow-root';

        const documentContent = document.createElement('div');
        documentContent.className = 'web-container-document';
        documentContent.innerHTML = bodyHtml;
        documentRoot.appendChild(documentContent);
        shadowRoot.appendChild(documentRoot);

        if (inlineExternalStylesheets) {
          await inlineStylesheetElements(shadowRoot, resourceUrlTransformer);
        }

        const shouldRunScripts = allowScripts && !sanitize;
        const scriptResult = shouldRunScripts
          ? await executeScripts(parsed.scripts, shadowRoot)
          : { executed: 0, errors: 0 };

        if (disposed) {
          return;
        }

        setRenderTitle(resolvedTitle);
        setStatus('ready');
        onReady?.({
          title: resolvedTitle,
          renderedAt: Date.now(),
          scriptsExecuted: scriptResult.executed,
          scriptErrors: scriptResult.errors,
          scriptsParsed: parsed.scripts.length,
          externalScripts: parsed.scripts.filter((script) => script.src).length,
          stylesheetsParsed: parsed.stylesheetsParsed,
          externalStylesheets: parsed.externalStylesheets,
          sanitized: sanitize,
          sourceLength: parsed.sourceHtml.length,
          sourceUrl: loaded.finalUrl,
        });
      } catch (error) {
        if (disposed) {
          return;
        }

        const normalizedError =
          error instanceof Error ? error : new Error('WebContainer render failed');
        setStatus('error');
        setErrorMessage(normalizedError.message);
        onError?.(normalizedError);
      }
    };

    void render();

    return () => {
      disposed = true;
    };
  }, [
    allowScripts,
    baseUrl,
    html,
    onError,
    onReady,
    proxyEndpoint,
    sanitize,
    src,
    title,
    transformResourceUrl,
    inlineExternalStylesheets,
  ]);

  return (
    <section className={rootClassName} style={containerStyle}>
      {showChrome ? (
        <header className="web-container__chrome">
          <div>
            <span className="web-container__eyebrow">WebContainer</span>
            <strong>{renderTitle}</strong>
          </div>
          <span className={`web-container__status web-container__status--${status}`}>
            {statusLabel(status)}
          </span>
        </header>
      ) : null}

      {!html.trim() && !src?.trim() ? <div className="web-container__empty">{emptyState}</div> : null}
      {status === 'error' ? <div className="web-container__error">{errorMessage}</div> : null}
      <div
        ref={hostRef}
        className="web-container__host"
        aria-live="polite"
        hidden={(!html.trim() && !src?.trim()) || status === 'error'}
      />
    </section>
  );
}

function sanitizeHtml(markup: string) {
  if (!markup.trim()) {
    return '';
  }

  return DOMPurify.sanitize(markup, SANITIZE_CONFIG) as string;
}

async function loadRemoteHtml(sourceUrl: string, proxyEndpoint: string) {
  const requestUrl = proxyEndpoint
    ? createProxyUrl(sourceUrl, proxyEndpoint)
    : sourceUrl;

  const response = await fetch(requestUrl, {
    headers: {
      Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
    },
  });

  if (!response.ok) {
    throw new Error(`Remote HTML load failed: ${response.status} ${response.statusText}`);
  }

  return {
    html: await response.text(),
    finalUrl: response.headers.get('x-web-container-final-url') ?? sourceUrl,
  };
}

export function createProxyUrl(targetUrl: string, proxyEndpoint = DEFAULT_PROXY_ENDPOINT) {
  const endpoint = proxyEndpoint.replace(/\/$/, '');
  const url = new URL(targetUrl, window.location.href);
  const scheme = url.protocol.replace(':', '');

  return `${endpoint}/${scheme}/${url.host}${url.pathname}${url.search}${url.hash}`;
}

function createProxyResourceTransformer(proxyEndpoint: string): WebContainerResourceUrlTransformer {
  return (absoluteUrl, kind) => {
    if (kind === 'anchor' || kind === 'form') {
      return absoluteUrl;
    }

    return createProxyUrl(absoluteUrl, proxyEndpoint);
  };
}

function normalizeHttpUrl(value: string) {
  const trimmed = value.trim();
  if (!trimmed) {
    return '';
  }

  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }

  return `https://${trimmed}`;
}

function appendBaseStyles(shadowRoot: ShadowRoot) {
  const style = document.createElement('style');
  style.textContent = SHADOW_BASE_STYLES;
  shadowRoot.appendChild(style);
}

function appendHtmlFragment(parent: ShadowRoot | HTMLElement, markup: string) {
  if (!markup.trim()) {
    return;
  }

  const template = document.createElement('template');
  template.innerHTML = markup;
  parent.appendChild(template.content.cloneNode(true));
}

async function inlineStylesheets(
  headHtml: string,
  transformResourceUrl?: WebContainerResourceUrlTransformer,
) {
  if (!headHtml.trim()) {
    return '';
  }

  const template = document.createElement('template');
  template.innerHTML = headHtml;
  const stylesheetLinks = Array.from(
    template.content.querySelectorAll<HTMLLinkElement>('link[rel~="stylesheet"][href]'),
  );

  await Promise.all(
    stylesheetLinks.map(async (link) => {
      const href = link.getAttribute('href');
      if (!href) {
        return;
      }

      const sourceHref = link.getAttribute('data-web-container-source-href') ?? href;

      try {
        const response = await fetch(href, {
          headers: { Accept: 'text/css,*/*;q=0.8' },
        });

        if (!response.ok) {
          throw new Error(`Stylesheet load failed: ${response.status} ${response.statusText}`);
        }

        const css = await response.text();
        const base = new URL(sourceHref, window.location.href);
        const style = document.createElement('style');
        style.setAttribute('data-web-container-source-href', sourceHref);
        style.textContent = rewriteCssUrls(css, base, transformResourceUrl);
        link.replaceWith(style);
      } catch (error) {
        console.warn('WebContainer stylesheet inline skipped:', error);
      }
    }),
  );

  const wrapper = document.createElement('div');
  wrapper.appendChild(template.content.cloneNode(true));
  return wrapper.innerHTML;
}

async function inlineStylesheetElements(
  root: ParentNode,
  transformResourceUrl?: WebContainerResourceUrlTransformer,
) {
  const links = Array.from(root.querySelectorAll<HTMLLinkElement>('link[rel~="stylesheet"][href]'));

  await Promise.all(
    links.map(async (link) => {
      const href = link.getAttribute('href');
      if (!href) {
        return;
      }

      const sourceHref = link.getAttribute('data-web-container-source-href') ?? href;

      try {
        const response = await fetch(href, {
          headers: { Accept: 'text/css,*/*;q=0.8' },
        });

        if (!response.ok) {
          throw new Error(`Stylesheet load failed: ${response.status} ${response.statusText}`);
        }

        const css = await response.text();
        const base = new URL(sourceHref, window.location.href);
        const style = document.createElement('style');
        style.setAttribute('data-web-container-source-href', sourceHref);
        style.textContent = rewriteCssUrls(css, base, transformResourceUrl);
        link.replaceWith(style);
      } catch (error) {
        console.warn('WebContainer stylesheet inline skipped:', error);
      }
    }),
  );
}

function clearShadowRoot(shadowRoot: ShadowRoot) {
  while (shadowRoot.firstChild) {
    shadowRoot.firstChild.remove();
  }
}

async function executeScripts(scripts: ScriptDescriptor[], shadowRoot: ShadowRoot) {
  let executed = 0;
  let errors = 0;

  for (const scriptDescriptor of scripts) {
    if (!isExecutableScriptType(scriptDescriptor.type)) {
      continue;
    }

    try {
      const code = scriptDescriptor.src
        ? await fetchScript(scriptDescriptor.src)
        : scriptDescriptor.content;

      if (!code.trim()) {
        continue;
      }

      runScopedScript(code, shadowRoot);
      executed += 1;
    } catch (error) {
      errors += 1;
      console.warn('WebContainer script execution skipped:', error);
    }
  }

  return { executed, errors };
}

async function fetchScript(src: string) {
  const response = await fetch(src);
  if (!response.ok) {
    throw new Error(`Script load failed: ${src}`);
  }

  return response.text();
}

function runScopedScript(code: string, shadowRoot: ShadowRoot) {
  const currentScript = document.createElement('script');
  shadowRoot.appendChild(currentScript);

  try {
    const scopedDocument = createScopedDocument(shadowRoot, currentScript);
    const runner = new Function('window', 'document', 'shadowRoot', code);
    runner.call(window, window, scopedDocument, shadowRoot);
  } finally {
    currentScript.remove();
  }
}

function createScopedDocument(shadowRoot: ShadowRoot, currentScript: HTMLScriptElement) {
  return new Proxy(document, {
    get(target, property, receiver) {
      if (property === 'currentScript') {
        return currentScript;
      }

      if (property === 'querySelector') {
        return shadowRoot.querySelector.bind(shadowRoot);
      }

      if (property === 'querySelectorAll') {
        return shadowRoot.querySelectorAll.bind(shadowRoot);
      }

      if (property === 'getElementById') {
        return (id: string) => shadowRoot.querySelector(`#${CSS.escape(id)}`);
      }

      if (property === 'getElementsByTagName') {
        return (tagName: string) => {
          const normalizedTagName = tagName.toLowerCase();
          if (normalizedTagName === 'body') {
            return [shadowRoot.querySelector('.web-container-document')].filter(Boolean);
          }

          if (normalizedTagName === 'head') {
            return [shadowRoot];
          }

          return shadowRoot.querySelectorAll(tagName);
        };
      }

      if (property === 'body') {
        return shadowRoot.querySelector('.web-container-document');
      }

      if (property === 'head') {
        return shadowRoot;
      }

      if (property === 'documentElement') {
        return shadowRoot.querySelector('.web-container-shadow-root');
      }

      if (property === 'write' || property === 'writeln') {
        return (markup: string) => appendHtmlFragment(shadowRoot, markup);
      }

      const value = Reflect.get(target, property, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

function isExecutableScriptType(type: string | null) {
  if (!type) {
    return true;
  }

  return ['text/javascript', 'application/javascript', 'application/ecmascript'].includes(
    type.toLowerCase(),
  );
}

function rewriteRelativeUrls(
  parsedDocument: Document,
  baseUrl: string,
  transformResourceUrl?: WebContainerResourceUrlTransformer,
) {
  const base = new URL(baseUrl, window.location.href);

  parsedDocument.querySelectorAll<HTMLElement>('*').forEach((element) => {
    RESOURCE_ATTRIBUTES.forEach((attribute) => {
      const value = element.getAttribute(attribute);
      if (!value || shouldSkipUrl(value)) {
        return;
      }

      const kind = getResourceKind(element, attribute);
      const absoluteUrl = new URL(value, base).toString();
      if (kind === 'stylesheet') {
        element.setAttribute('data-web-container-source-href', absoluteUrl);
      }

      element.setAttribute(
        attribute,
        transformResourceUrl ? transformResourceUrl(absoluteUrl, kind) : absoluteUrl,
      );
    });

    const srcset = element.getAttribute('srcset');
    if (srcset) {
      element.setAttribute('srcset', rewriteSrcset(srcset, base, transformResourceUrl));
    }

    const inlineStyle = element.getAttribute('style');
    if (inlineStyle) {
      element.setAttribute('style', rewriteCssUrls(inlineStyle, base, transformResourceUrl));
    }
  });

  parsedDocument.querySelectorAll('style').forEach((style) => {
    style.textContent = rewriteCssUrls(style.textContent ?? '', base, transformResourceUrl);
  });
}

function rewriteSrcset(
  srcset: string,
  base: URL,
  transformResourceUrl?: WebContainerResourceUrlTransformer,
) {
  return srcset
    .split(',')
    .map((candidate) => {
      const trimmed = candidate.trim();
      const [url, ...descriptor] = trimmed.split(/\s+/);
      if (!url || shouldSkipUrl(url)) {
        return candidate;
      }

      return [resolveResourceUrl(url, base, 'image', transformResourceUrl), ...descriptor].join(' ');
    })
    .join(', ');
}

function rewriteCssUrls(
  cssText: string,
  base: URL,
  transformResourceUrl?: WebContainerResourceUrlTransformer,
) {
  return cssText
    .replace(
      /@import\s+(?:url\(\s*)?(['"]?)([^'")\s;]+)\1\s*\)?/g,
      (match, quote: string, rawUrl: string) => {
        const url = rawUrl.trim();
        if (!url || shouldSkipUrl(url)) {
          return match;
        }

        return match.replace(
          rawUrl,
          resolveResourceUrl(url, base, 'stylesheet', transformResourceUrl),
        );
      },
    )
    .replace(/url\((['"]?)(.*?)\1\)/g, (match, quote: string, rawUrl: string) => {
      const url = rawUrl.trim();
      if (!url || shouldSkipUrl(url)) {
        return match;
      }

      return `url(${quote}${resolveResourceUrl(
        url,
        base,
        getCssResourceKind(url),
        transformResourceUrl,
      )}${quote})`;
    });
}

function resolveResourceUrl(
  value: string,
  base: URL,
  kind: WebContainerResourceKind,
  transformResourceUrl?: WebContainerResourceUrlTransformer,
) {
  const absoluteUrl = new URL(value, base).toString();
  return transformResourceUrl ? transformResourceUrl(absoluteUrl, kind) : absoluteUrl;
}

function getResourceKind(
  element: HTMLElement,
  attribute: (typeof RESOURCE_ATTRIBUTES)[number],
): WebContainerResourceKind {
  const tagName = element.tagName.toLowerCase();
  const rel = element.getAttribute('rel')?.toLowerCase() ?? '';

  if (attribute === 'action') {
    return 'form';
  }

  if (attribute === 'poster') {
    return 'image';
  }

  if (attribute === 'src') {
    if (tagName === 'script') {
      return 'script';
    }

    if (tagName === 'img' || tagName === 'image') {
      return 'image';
    }

    if (tagName === 'video' || tagName === 'audio' || tagName === 'source') {
      return 'media';
    }

    return 'other';
  }

  if (tagName === 'a' || tagName === 'area') {
    return 'anchor';
  }

  if (tagName === 'link' && rel.includes('stylesheet')) {
    return 'stylesheet';
  }

  if (tagName === 'link' && /(icon|apple-touch-icon)/.test(rel)) {
    return 'image';
  }

  return 'other';
}

function getCssResourceKind(url: string): WebContainerResourceKind {
  const path = url.split(/[?#]/)[0]?.toLowerCase() ?? '';

  if (/\.(woff2?|ttf|otf|eot)$/.test(path)) {
    return 'font';
  }

  if (/\.css$/.test(path)) {
    return 'stylesheet';
  }

  return 'image';
}

function shouldSkipUrl(value: string) {
  const normalized = value.trim().toLowerCase();
  return (
    normalized.startsWith('#') ||
    normalized.startsWith('data:') ||
    normalized.startsWith('blob:') ||
    normalized.startsWith('mailto:') ||
    normalized.startsWith('tel:') ||
    normalized.startsWith('javascript:')
  );
}

function findFirstHtmlStart(value: string) {
  const starts = [
    value.search(/<!doctype\s+html/i),
    value.search(/<html[\s>]/i),
    value.search(/<(head|body|main|section|article|div|style|h[1-6]|p|ul|ol|table|form|svg)\b/i),
  ].filter((index) => index >= 0);

  return starts.length > 0 ? Math.min(...starts) : -1;
}

function statusLabel(status: RenderStatus) {
  switch (status) {
    case 'idle':
      return '待加载';
    case 'loading':
      return '加载中';
    case 'rendering':
      return '解析中';
    case 'ready':
      return '已渲染';
    case 'error':
      return '渲染失败';
  }
}
