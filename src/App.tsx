import { useMemo, useState } from 'react';
import { WebContainer, type WebContainerRenderMeta } from './components/WebContainer';

const BAIDU_URL = 'https://www.baidu.com/';

const SAMPLE_RESPONSE = `下面是一个可以直接渲染的 HTML 片段：

\`\`\`html
<!doctype html>
<html lang="zh-CN">
  <head>
    <title>订单履约看板</title>
    <style>
      body { margin: 0; background: #fffaf0; color: #1f2933; }
      .llm-card { min-height: 100%; padding: 32px; font-family: "Avenir Next", "Segoe UI", sans-serif; }
      .llm-card h1 { margin: 0 0 8px; font-size: 32px; letter-spacing: 0; }
      .llm-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; margin: 24px 0; }
      .llm-metric { border: 1px solid #1f2933; border-radius: 6px; padding: 16px; background: #ffffff; }
      .llm-metric strong { display: block; margin-top: 4px; font-size: 28px; }
      .llm-action { border: 0; border-radius: 6px; padding: 10px 14px; background: #0f766e; color: white; font-weight: 700; cursor: pointer; }
      @media (max-width: 720px) { .llm-grid { grid-template-columns: 1fr; } }
    </style>
  </head>
  <body>
    <main class="llm-card">
      <p>LLM 生成的页面</p>
      <h1>订单履约看板</h1>
      <section class="llm-grid">
        <article class="llm-metric">准时率<strong>96.8%</strong></article>
        <article class="llm-metric">异常单<strong>17</strong></article>
        <article class="llm-metric">平均耗时<strong>2.4h</strong></article>
      </section>
      <button class="llm-action" data-counter>脚本默认不会执行</button>
    </main>
    <script>
      const root = document.currentScript.getRootNode();
      const button = root.querySelector('[data-counter]');
      let count = 0;
      button.addEventListener('click', () => {
        count += 1;
        button.textContent = '脚本已执行：' + count;
      });
    </script>
  </body>
</html>
\`\`\``;

const FRAGMENT_RESPONSE = `<section style="padding: 28px; font-family: Georgia, serif;">
  <h1 style="margin-top: 0;">HTML 片段也可以渲染</h1>
  <p>没有完整 html/head/body 时，WebContainer 会按 fragment 解析。</p>
  <ul>
    <li>默认清洗危险标签和事件属性</li>
    <li>样式被限制在 Shadow DOM 内</li>
    <li>远程资源可通过本地代理修正路径和跨域限制</li>
  </ul>
</section>`;

type SourceMode = 'remote' | 'inline';

function App() {
  const [mode, setMode] = useState<SourceMode>('remote');
  const [html, setHtml] = useState(SAMPLE_RESPONSE);
  const [remoteUrl, setRemoteUrl] = useState(BAIDU_URL);
  const [activeRemoteUrl, setActiveRemoteUrl] = useState(BAIDU_URL);
  const [sanitize, setSanitize] = useState(true);
  const [allowScripts, setAllowScripts] = useState(false);
  const [showChrome, setShowChrome] = useState(true);
  const [meta, setMeta] = useState<WebContainerRenderMeta | null>(null);

  const sourceStats = useMemo(() => {
    if (mode === 'remote') {
      return activeRemoteUrl.replace(/^https?:\/\//, '');
    }

    return `${html.length.toLocaleString('zh-CN')} 字符`;
  }, [activeRemoteUrl, html.length, mode]);

  const loadRemotePage = () => {
    setMode('remote');
    setMeta(null);
    setActiveRemoteUrl(normalizeDisplayUrl(remoteUrl));
  };

  const loadInlineHtml = (nextHtml: string) => {
    setMode('inline');
    setMeta(null);
    setHtml(nextHtml);
  };

  return (
    <main className="app-shell">
      <section className="editor-panel">
        <header className="app-header">
          <div>
            <p className="app-kicker">Remote HTML Parser</p>
            <h1>WebContainer</h1>
          </div>
          <div className="app-header__meta">{sourceStats}</div>
        </header>

        <section className="remote-loader" aria-label="远程页面加载">
          <label htmlFor="remote-url">远程 URL</label>
          <div className="remote-loader__row">
            <input
              id="remote-url"
              value={remoteUrl}
              onChange={(event) => setRemoteUrl(event.target.value)}
              placeholder="https://www.baidu.com/"
            />
            <button type="button" onClick={loadRemotePage}>
              加载页面
            </button>
          </div>
          <p>
            HTML、CSS、JS 和图片资源会经过本地代理；CSS 内部的 `url()` 与 `@import`
            会继续改写到代理路径。
          </p>
        </section>

        <div className="button-row" aria-label="示例内容">
          <button type="button" onClick={() => setRemoteUrl(BAIDU_URL)}>
            填入百度
          </button>
          <button type="button" onClick={() => loadInlineHtml(SAMPLE_RESPONSE)}>
            完整 HTML
          </button>
          <button type="button" onClick={() => loadInlineHtml(FRAGMENT_RESPONSE)}>
            HTML 片段
          </button>
          <button type="button" onClick={() => loadInlineHtml('')}>
            清空
          </button>
        </div>

        <textarea
          value={html}
          onChange={(event) => {
            setMode('inline');
            setHtml(event.target.value);
          }}
          spellCheck={false}
          aria-label="LLM 返回的 HTML 内容"
        />

        <div className="switch-grid">
          <label>
            <input
              type="checkbox"
              checked={sanitize}
              onChange={(event) => setSanitize(event.target.checked)}
            />
            默认清洗 HTML
          </label>
          <label>
            <input
              type="checkbox"
              checked={allowScripts}
              onChange={(event) => setAllowScripts(event.target.checked)}
            />
            允许脚本执行
          </label>
          <label>
            <input
              type="checkbox"
              checked={showChrome}
              onChange={(event) => setShowChrome(event.target.checked)}
            />
            显示容器标题栏
          </label>
        </div>

        <p className="security-note">
          百度等真实站点会依赖大量全局脚本和安全策略；默认只解析并加载资源，脚本执行需要关闭清洗后显式开启。
        </p>
      </section>

      <section className="preview-panel" aria-label="WebContainer 渲染结果">
        <WebContainer
          key={`${mode}:${mode === 'remote' ? activeRemoteUrl : 'inline'}`}
          html={mode === 'inline' ? html : undefined}
          src={mode === 'remote' ? activeRemoteUrl : undefined}
          sanitize={sanitize}
          allowScripts={allowScripts}
          inlineExternalStylesheets
          showChrome={showChrome}
          minHeight="100%"
          onReady={setMeta}
        />
        <footer className="render-meta">
          {meta ? (
            <>
              <span>标题：{meta.title}</span>
              <span>CSS：{meta.stylesheetsParsed} / 外部 {meta.externalStylesheets}</span>
              <span>JS：{meta.scriptsParsed} / 外部 {meta.externalScripts}</span>
              <span>执行：{meta.scriptsExecuted}</span>
              <span>脚本错误：{meta.scriptErrors}</span>
              <span>{meta.sanitized ? '已清洗' : '未清洗'}</span>
            </>
          ) : (
            <span>等待渲染</span>
          )}
        </footer>
      </section>
    </main>
  );
}

function normalizeDisplayUrl(value: string) {
  const trimmed = value.trim();
  if (!trimmed) {
    return BAIDU_URL;
  }

  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }

  return `https://${trimmed}`;
}

export default App;
