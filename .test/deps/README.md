# 测试依赖（不随仓库提交）

`client.mjs`（Client 冒烟测试）和 `preview/index.html`（界面预览页）需要以下两项，请在本目录自行准备：

## 1. React 18（UMD 构建）

```
cd .test/deps
npm install react@18 react-dom@18
```

安装后应存在 `node_modules/react/umd/react.development.js` 与 `node_modules/react-dom/umd/react-dom.development.js`。

## 2. DSH 主题样式 `design-platform.css`

Client 的颜色全部引用 DeepSeek Harness 的 `--dsw-*` 主题 token。测试会用真实的主题 CSS 校验「每个引用的 token 都存在或有回退值」，预览页用它渲染明 / 暗主题。

从 DSH 安装目录中复制（路径以实际安装位置为准）：

```
<DSH 安装目录>\resources\app.asar\dsh\node_modules\@deepseek-ai\dsh-client-ui-theme\src\styles\design-platform.css
```

复制到本目录并命名为 `design-platform.css`。该文件属于 DSH 发行包，因此不纳入仓库；缺少它时测试会自动跳过 token 定义校验，其余用例照常运行。

## 预览

```
file:///<仓库路径>/.test/preview/index.html?view=page&theme=light&fast=1
```

`view` 取值见仓库根目录 README「界面预览」一节。
