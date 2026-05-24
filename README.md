# WebContainer

一个 React + TypeScript 组件，用来加载、解析并显示 LLM 返回的 HTML 内容。

## 功能

- 支持 LLM 常见回复格式：完整 HTML、HTML 片段、Markdown ` ```html ` 代码块。
- 支持通过 `src` 加载远程页面，例如 `https://www.baidu.com/`。
- 使用 `DOMParser` 解析 HTML，并自动提取 `<head>` 中的 `<style>` 与样式表链接。
- 使用 Shadow DOM 渲染，避免 LLM 生成的 CSS 污染宿主 React 页面。
- 默认使用 DOMPurify 清洗 HTML，移除脚本、iframe、object、embed 等高风险内容。
- 支持 `baseUrl`，可把相对 `src` / `href` / `srcset` / CSS `url(...)` / `@import` 资源改写为绝对地址。
- 内置 Vite 本地代理 `/__webcontainer_proxy`，用于开发和预览时抓取跨域 HTML、CSS、JS 和图片资源。
- 脚本默认不执行；只有 `sanitize={false}` 且 `allowScripts={true}` 时才会重放脚本。

## 运行

```bash
npm install
npm run dev
```

构建验证：

```bash
npm run build
```

## 使用

```tsx
import { WebContainer } from './components/WebContainer';

const llmHtml = `
\`\`\`html
<html>
  <head>
    <style>
      .card { padding: 24px; background: #fffaf0; }
    </style>
  </head>
  <body>
    <section class="card">Hello from LLM HTML</section>
  </body>
</html>
\`\`\`
`;

export function Preview() {
  return (
    <WebContainer
      html={llmHtml}
      showChrome
      minHeight={420}
      onReady={(meta) => console.log(meta)}
    />
  );
}
```

加载百度：

```tsx
import { WebContainer } from './components/WebContainer';

export function BaiduPreview() {
  return (
    <WebContainer
      src="https://www.baidu.com/"
      showChrome
      minHeight={640}
      onReady={(meta) => console.log(meta)}
    />
  );
}
```

## Props

| Prop | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `html` | `string` | 无 | LLM 返回的 HTML 内容或 Markdown 代码块 |
| `src` | `string` | 无 | 要加载的远程页面 URL |
| `title` | `string` | `LLM HTML` | 容器标题，未传时会读取 HTML `<title>` |
| `baseUrl` | `string` | 无 | 改写相对资源路径时使用的基准 URL |
| `proxyEndpoint` | `string` | `/__webcontainer_proxy` | 远程 HTML 和外部资源使用的代理地址 |
| `transformResourceUrl` | `(url, kind) => string` | 内置代理转换 | 自定义资源 URL 改写逻辑 |
| `sanitize` | `boolean` | `true` | 是否清洗 HTML |
| `allowScripts` | `boolean` | `false` | 是否允许脚本重放，仅在 `sanitize={false}` 时生效 |
| `showChrome` | `boolean` | `false` | 是否显示组件标题栏和渲染状态 |
| `minHeight` | `number \| string` | `360` | 容器最小高度 |
| `emptyState` | `ReactNode` | 内置文案 | 没有 HTML 时显示的内容 |
| `onReady` | `(meta) => void` | 无 | 渲染完成回调 |
| `onError` | `(error) => void` | 无 | 渲染失败回调 |

## 安全边界

LLM 返回的 HTML 应按不可信输入处理。默认配置会清洗危险内容并阻止脚本执行；如果要展示外部或用户生成内容，保持 `sanitize={true}` 和 `allowScripts={false}`。

远程站点加载通过 Vite 插件代理实现，适合本地开发和演示。正式部署时，需要在服务端提供等价代理能力，否则浏览器会因为 CORS 无法直接读取 `www.baidu.com` 这类跨域页面。复杂站点的 JavaScript 通常依赖完整浏览器全局环境、Cookie、CSP 和页面级导航，本组件默认只解析和加载脚本文件；脚本执行是显式调试能力，不建议对外部页面默认开启。
