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

type RenderStatus = 'idle' | 'rendering' | 'ready' | 'error';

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
}

export interface WebContainerRenderMeta {
  title: string;
  renderedAt: number;
  scriptsExecuted: number;
  sanitized: boolean;
  sourceLength: number;
}

export interface WebContainerProps {
  html: string;
  title?: string;
  baseUrl?: string;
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

const DEFAULT_EMPTY_STATE = '传入 LLM 返回的 HTML 后会在这里渲染。';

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
  ADD_TAGS: ['style'],
  ADD_ATTR: [
    'aria-label',
    'aria-labelledby',
    'aria-describedby',
    'target',
    'rel',
    'loading',
    'decoding',
    'fetchpriority',
  ],
  FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'base'],
  FORBID_ATTR: ['srcdoc'],
} satisfies Config;

const RESOURCE_ATTRIBUTES = ['src', 'href', 'poster'] as const;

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

export function parseLlmHtml(input: string, baseUrl?: string): ParsedLlmHtml {
  const sourceHtml = extractHtmlFromLlmResponse(input);

  if (typeof DOMParser === 'undefined') {
    return {
      bodyHtml: sourceHtml,
      headHtml: '',
      scripts: [],
      sourceHtml,
      title: '',
    };
  }

  const parser = new DOMParser();
  const parsedDocument = parser.parseFromString(sourceHtml, 'text/html');

  if (baseUrl) {
    rewriteRelativeUrls(parsedDocument, baseUrl);
  }

  const scripts = Array.from(parsedDocument.querySelectorAll('script')).map((script) => ({
    content: script.textContent ?? '',
    src: script.getAttribute('src'),
    type: script.getAttribute('type'),
    async: script.async,
    defer: script.defer,
  }));

  parsedDocument.querySelectorAll('script').forEach((script) => script.remove());

  const title = parsedDocument.querySelector('title')?.textContent?.trim() ?? '';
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
  };
}

export function WebContainer({
  html,
  title,
  baseUrl,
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

    const source = html.trim();
    const shadowRoot = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
    clearShadowRoot(shadowRoot);

    if (!source) {
      setStatus('idle');
      setErrorMessage('');
      setRenderTitle(title ?? 'LLM HTML');
      return;
    }

    let disposed = false;

    const render = async () => {
      try {
        setStatus('rendering');
        setErrorMessage('');

        const parsed = parseLlmHtml(source, baseUrl);
        const resolvedTitle = (title ?? parsed.title) || 'LLM HTML';
        const headHtml = sanitize ? sanitizeHtml(parsed.headHtml) : parsed.headHtml;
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

        const shouldRunScripts = allowScripts && !sanitize;
        const scriptsExecuted = shouldRunScripts
          ? await executeScripts(parsed.scripts, shadowRoot)
          : 0;

        if (disposed) {
          return;
        }

        setRenderTitle(resolvedTitle);
        setStatus('ready');
        onReady?.({
          title: resolvedTitle,
          renderedAt: Date.now(),
          scriptsExecuted,
          sanitized: sanitize,
          sourceLength: parsed.sourceHtml.length,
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
  }, [allowScripts, baseUrl, html, onError, onReady, sanitize, title]);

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

      {!html.trim() ? <div className="web-container__empty">{emptyState}</div> : null}
      {status === 'error' ? <div className="web-container__error">{errorMessage}</div> : null}
      <div
        ref={hostRef}
        className="web-container__host"
        aria-live="polite"
        hidden={!html.trim() || status === 'error'}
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

function clearShadowRoot(shadowRoot: ShadowRoot) {
  while (shadowRoot.firstChild) {
    shadowRoot.firstChild.remove();
  }
}

async function executeScripts(scripts: ScriptDescriptor[], shadowRoot: ShadowRoot) {
  let executed = 0;

  for (const scriptDescriptor of scripts) {
    if (!isExecutableScriptType(scriptDescriptor.type)) {
      continue;
    }

    const code = scriptDescriptor.src
      ? await fetchScript(scriptDescriptor.src)
      : scriptDescriptor.content;

    if (!code.trim()) {
      continue;
    }

    runScopedScript(code, shadowRoot);
    executed += 1;
  }

  return executed;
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

function rewriteRelativeUrls(parsedDocument: Document, baseUrl: string) {
  const base = new URL(baseUrl, window.location.href);

  parsedDocument.querySelectorAll<HTMLElement>('*').forEach((element) => {
    RESOURCE_ATTRIBUTES.forEach((attribute) => {
      const value = element.getAttribute(attribute);
      if (!value || shouldSkipUrl(value)) {
        return;
      }

      element.setAttribute(attribute, new URL(value, base).toString());
    });

    const srcset = element.getAttribute('srcset');
    if (srcset) {
      element.setAttribute('srcset', rewriteSrcset(srcset, base));
    }

    const inlineStyle = element.getAttribute('style');
    if (inlineStyle) {
      element.setAttribute('style', rewriteCssUrls(inlineStyle, base));
    }
  });

  parsedDocument.querySelectorAll('style').forEach((style) => {
    style.textContent = rewriteCssUrls(style.textContent ?? '', base);
  });
}

function rewriteSrcset(srcset: string, base: URL) {
  return srcset
    .split(',')
    .map((candidate) => {
      const trimmed = candidate.trim();
      const [url, ...descriptor] = trimmed.split(/\s+/);
      if (!url || shouldSkipUrl(url)) {
        return candidate;
      }

      return [new URL(url, base).toString(), ...descriptor].join(' ');
    })
    .join(', ');
}

function rewriteCssUrls(cssText: string, base: URL) {
  return cssText.replace(/url\((['"]?)(.*?)\1\)/g, (match, quote: string, rawUrl: string) => {
    const url = rawUrl.trim();
    if (!url || shouldSkipUrl(url)) {
      return match;
    }

    return `url(${quote}${new URL(url, base).toString()}${quote})`;
  });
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
    case 'rendering':
      return '解析中';
    case 'ready':
      return '已渲染';
    case 'error':
      return '渲染失败';
  }
}
