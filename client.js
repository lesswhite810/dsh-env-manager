/* @local/dsh-env-manager — Client half (web platform, static module).
 * 环境管理 GUI：
 *   - 整页主面板（main slot，id = env-manager）+ 左侧导航入口（sidebar.panellist）
 *   - 右侧栏标签页（kind = env-manager）+ 会话标题栏「环境」按钮
 *   - DSH 设置窗口 → 环境管理：侧边栏入口 / 会话顶部按钮的显示开关，密码是否直接显示明文
 * 数据模型：一个环境 = 基本信息（名称 / 版本 / 标签 / 备注 / 版本历史）+ 若干「环境内容」组件，
 *   组件类型来自可扩展的类型表（内置：管理面 admin、业务面 business、租户面 tenant、Web 控制台 console、主机 server）。
 *   web 类组件：地址（IP:端口 / 域名自动补 http://）+ Web 登录账号 + 后端账号，可关联同环境的主机；
 *   server 类组件：主机地址 / 端口 / 服务说明 + 系统账号，提供 SSH 登录命令。
 *   内置类型只有「主机」（可删除、可恢复）；Web 应用 / 系统类型（管理面、业务面、租户面…）由用户在「类型管理」中按需添加。
 *   新建环境默认带一个「主机」内容（主机类型不存在时为空），可改为其他类型或继续添加；每个类型的必填项在「类型管理」中配置。
 * 账号规则：Web 账号默认 admin、后端账号默认 sopuser、主机系统账号默认 root（可在「默认账号」中修改）；
 *   Web 密码各应用单独设置、互不继承；后端密码留空 = 默认后端密码；主机密码留空 = 默认主机密码。
 * 颜色全部取自 DSH 主题 token（--dsw-alias-*），自动跟随明/暗主题；界面文案统一为中文。 */
window.__ModuleLoader__.load({
  id: '@local/dsh-env-manager',
  factory: (require) => {
    const React = require('react');
    const h = React.createElement;
    const { useState, useEffect, useMemo, useCallback, useRef } = React;

    const PKG = '@local/dsh-env-manager';
    const KIND = 'env-manager';
    const PANEL_ID = 'env-manager';
    const API = '/api/env-manager';
    const STYLE_ATTR = 'data-dsh-env-manager';
    const BUILTIN_TYPES = [{ key: 'server', label: '主机', category: 'server' }];
    const ACCOUNT_KINDS = ['web', 'backend'];
    const KIND_LABEL = { web: 'Web 登录', backend: '后端账号', server: '系统账号' };
    const KIND_SHORT = { web: 'Web', backend: '后端', server: '系统账号' };
    // 密码来源：custom 自定义；config 默认密码；none 未设置（Web 密码不在应用之间继承）
    const SOURCE_LABEL = { config: '默认', none: '未设置' };
    const DEFAULT_SETTINGS = { webUsername: 'admin', backendUsername: 'sopuser', serverUsername: 'root', showSidebar: true, showHeaderButton: true, revealPasswords: false };
    // 类型的必填项（与 Host 端 DEFAULT_REQUIRED 一致；实际以 Host 返回的 types[].required 为准）
    // 账号类开关 = 要求显式填写（默认账号不算）；密码类开关 = 必须有生效密码（默认密码也算）
    const DEFAULT_REQUIRED = { web: { url: true, webPassword: true }, server: { host: true } };
    const TYPE_FIELDS = {
      web: ['url', 'webUsername', 'webPassword', 'backendUsername', 'backendPassword'],
      server: ['host', 'port', 'service', 'serverUsername', 'serverPassword'],
    };
    const FIELD_LABELS = { url: '地址', webUsername: 'Web 账号', webPassword: 'Web 密码', backendUsername: '后端账号', backendPassword: '后端密码', host: '主机地址', port: '端口', service: '服务说明', serverUsername: '系统账号', serverPassword: '密码' };
    const CATEGORY_LABELS = { web: 'Web 应用 / 系统', server: '主机' };
    const DEFAULT_COMPONENT_TYPE = 'server';
    const DOT_CLASS = { business: 'dem-dot-business', admin: 'dem-dot-admin', tenant: 'dem-dot-tenant', console: 'dem-dot-console', server: 'dem-dot-server' };
    const MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace';

    const typeDef = (types, key) => (types || BUILTIN_TYPES).find((t) => t.key === key) || null;
    const categoryOf = (types, c) => (typeDef(types, c && c.type) || {}).category || ((c && (c.host !== undefined || c.port !== undefined)) ? 'server' : 'web');
    const typeLabel = (types, c) => (typeDef(types, c && c.type) || {}).label || (c && c.type) || '';
    const dotClass = (types, c) => DOT_CLASS[c && c.type] || (categoryOf(types, c) === 'server' ? 'dem-dot-server' : 'dem-dot-business');
    const defaultType = (types) => { const list = types && types.length ? types : BUILTIN_TYPES; const t = list.find((x) => x.key === DEFAULT_COMPONENT_TYPE) || list[0]; return t ? t.key : ''; };

    /** 主机登录命令（与 Host 端 serverLoginCommand 一致）：ssh user@host -p port */
    function serverLoginCommand(c) {
      const s = c || {};
      let host = String(s.host || '').replace(/^\[|\]$/g, '');
      let port = s.port;
      const inline = !port && /^([^:]+):(\d+)$/.exec(host);
      if (inline) { host = inline[1]; port = Number(inline[2]); }
      if (!host) return '';
      const user = (s.account && s.account.username) || DEFAULT_SETTINGS.serverUsername;
      return 'ssh ' + user + '@' + host + (port && port !== 22 ? ' -p ' + port : '');
    }

    const SCHEME_RE = /^[a-z][a-z0-9+.-]*:\/\//i;
    /** Web 地址归一化（与 Host 端 normalizeWebUrl 一致）：带协议的保持不变；裸 IP:端口 / 域名 / [IPv6]:端口 自动补 http:// */
    function normalizeWebUrl(raw) {
      const value = String(raw ?? '').trim();
      if (!value) return '';
      if (SCHEME_RE.test(value)) return value;
      return /^[^\s/?#:]+(:\d{1,5})?([/?#]\S*)?$/.test(value) || /^\[[0-9A-Fa-f:.]+\](:\d{1,5})?([/?#]\S*)?$/.test(value) ? 'http://' + value : value;
    }
    /** 表单地址 = 协议下拉 + 输入框；输入框已带协议时以下拉为准之外的部分保持原样 */
    function webUrlOf(item) {
      const raw = String((item && item.url) || '').trim();
      if (!raw) return '';
      return SCHEME_RE.test(raw) ? raw : (item.scheme || 'http') + '://' + raw;
    }
    const schemeOf = (url) => (/^https:\/\//i.test(url || '') ? 'https' : 'http');
    const stripScheme = (url) => String(url || '').replace(SCHEME_RE, '');
    const hostSummary = (c) => hostText(c);

    // ---------------------------------------------------------------------------
    // 样式：所有颜色都映射到 DSH 主题 token（带回退值），明/暗主题自动切换。
    // 注意：--dsw-alias-brand-primary 在浅色主题下是黑色、深色主题下是白色（单色主按钮），
    //       按钮文字必须用 --dsw-alias-label-primary-foreground，链接用 --dsw-alias-link。
    // ---------------------------------------------------------------------------
    const SCOPES = ['.dem-page', '.dem-panel', '.dem-header-btn', '.dem-dialog', '.dem-settings'];
    const SCOPE = SCOPES.join(',');
    const under = (suffix) => SCOPES.map((s) => s + ' ' + suffix).join(',');
    const CSS = `
${SCOPE}{
  --dem-bg:var(--dsw-alias-bg-base,#fff);
  --dem-surface:var(--dsw-alias-bg-layer-1,#fff);
  --dem-card:var(--dsw-alias-card-fill,#fafafa);
  --dem-card-hover:var(--dsw-alias-card-fill-hover,#f5f5f5);
  --dem-border:var(--dsw-alias-border-l2,rgba(0,0,0,.1));
  --dem-border-soft:var(--dsw-alias-border-l1,rgba(0,0,0,.04));
  --dem-border-strong:var(--dsw-alias-border-l4,rgba(0,0,0,.16));
  --dem-text:var(--dsw-alias-label-primary,#0f1115);
  --dem-text-2:var(--dsw-alias-label-secondary,#61666b);
  /* DSH 的 tertiary / caption / link 令牌在浅色主题下对比度不足 4.5:1，这里向 label-primary 方向混合，
     浅色主题变深、深色主题变浅，两种主题都能满足 WCAG AA，同时保留主题原本的色相。 */
  --dem-text-3:color-mix(in srgb,var(--dsw-alias-label-tertiary,#81858c) 80%,var(--dsw-alias-label-primary,#0f1115));
  --dem-caption:color-mix(in srgb,var(--dsw-alias-label-caption,#adb2b8) 55%,var(--dsw-alias-label-primary,#0f1115));
  --dem-link:color-mix(in srgb,var(--dsw-alias-link,#4176e6) 85%,var(--dsw-alias-label-primary,#0f1115));
  --dem-accent:color-mix(in srgb,var(--dsw-alias-state-business-primary,#4176e6) 78%,var(--dsw-alias-label-primary,#0f1115));
  --dem-accent-soft:var(--dsw-alias-state-business-tertiary,#e4edfd);
  --dem-primary:var(--dsw-alias-button-primary-fill,#0f1115);
  --dem-primary-hover:var(--dsw-alias-button-primary-hover,#43454a);
  --dem-on-primary:var(--dsw-alias-label-primary-foreground,#fff);
  --dem-hover:var(--dsw-alias-interactive-bg-hover,rgba(38,49,72,.06));
  --dem-active:var(--dsw-alias-interactive-bg-active,rgba(38,49,72,.1));
  --dem-hover-solid:var(--dsw-alias-interactive-bg-hover-solid,#f1f3f5);
  --dem-danger:color-mix(in srgb,var(--dsw-alias-state-error-primary,#ec1313) 85%,var(--dsw-alias-label-primary,#0f1115));
  --dem-danger-hover:var(--dsw-alias-interactive-bg-hover-danger,rgba(236,19,19,.05));
  --dem-success:var(--dsw-alias-state-success-primary,#22c55e);
  --dem-warn:var(--dsw-alias-state-warn-primary,#f59e0b);
  --dem-warn-soft:var(--dsw-alias-state-warn-tertiary,#fef3c7);
  --dem-warn-text:color-mix(in srgb,var(--dsw-alias-state-warn-label,#d97706) 70%,var(--dsw-alias-label-primary,#0f1115));
  --dem-ok-text:color-mix(in srgb,var(--dsw-alias-state-success-primary,#16a34a) 60%,var(--dsw-alias-label-primary,#0f1115));
  --dem-input:var(--dsw-specific-input-major,#fff);
  --dem-tag:var(--dsw-alias-markdown-tag,#f1f3f5);
  --dem-skeleton:var(--dsw-alias-bg-skeleton,rgba(0,0,0,.04));
  --dem-scrollbar:var(--dsw-alias-scrollbar-bg-l1,#e5e5e5);
  --dem-scrollbar-hover:var(--dsw-alias-scrollbar-hover-l1,#d4d4d4);
  --dem-focus:var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary,#4176e6));
  font-size:13px;line-height:1.5;color:var(--dem-text);font-family:inherit;
  -webkit-font-smoothing:antialiased;
  scrollbar-width:thin;scrollbar-color:var(--dem-scrollbar) transparent;
}
${under('*')},${under('*::before')},${under('*::after')}{box-sizing:border-box}
${under('::-webkit-scrollbar')}{width:8px;height:8px}
${under('::-webkit-scrollbar-thumb')}{background:var(--dem-scrollbar);border-radius:8px}
${under('::-webkit-scrollbar-thumb:hover')}{background:var(--dem-scrollbar-hover)}
${under('button')},${under('input')},${under('textarea')},${under('select')}{font-family:inherit}
${under('input[type=checkbox]')}{accent-color:var(--dem-primary)}
.dem-icon{width:1em;height:1em;flex:none;display:inline-block;vertical-align:-.125em}

/* 按钮 */
.dem-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:30px;padding:0 12px;border-radius:8px;border:1px solid var(--dem-border);background:var(--dem-surface);color:var(--dem-text);font-size:13px;font-weight:500;line-height:1;white-space:nowrap;cursor:pointer;user-select:none;transition:background .15s,border-color .15s,color .15s}
.dem-btn:hover{background:var(--dem-hover)}
.dem-btn:active{background:var(--dem-active)}
.dem-btn:disabled{opacity:.5;cursor:not-allowed}
.dem-btn-primary{background:var(--dem-primary);border-color:var(--dem-primary);color:var(--dem-on-primary)}
.dem-btn-primary:hover,.dem-btn-primary:active{background:var(--dem-primary-hover);border-color:var(--dem-primary-hover);color:var(--dem-on-primary)}
.dem-btn-danger{color:var(--dem-danger);border-color:color-mix(in srgb,var(--dem-danger) 40%,transparent)}
.dem-btn-danger:hover{background:var(--dem-danger-hover);border-color:var(--dem-danger)}
.dem-btn-sm{height:26px;padding:0 10px;font-size:12px;border-radius:7px}
.dem-iconbtn{width:26px;height:26px;padding:0;border-radius:7px;border:1px solid transparent;background:transparent;color:var(--dem-text-2);font-size:14px;line-height:1;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;transition:background .15s,color .15s}
.dem-iconbtn:hover{background:var(--dem-hover);color:var(--dem-text)}
.dem-iconbtn-danger:hover{background:var(--dem-danger-hover);color:var(--dem-danger)}
.dem-btn:focus-visible,.dem-iconbtn:focus-visible,.dem-chip:focus-visible,.dem-input:focus-visible,.dem-envcard-name:focus-visible,.dem-back:focus-visible,.dem-filter-more:focus-visible,.dem-filter-clear:focus-visible{outline:2px solid var(--dem-focus);outline-offset:1px}

/* 标签 / 徽章 */
.dem-badge{display:inline-flex;align-items:center;height:20px;padding:0 8px;border-radius:999px;font-size:12px;font-weight:500;line-height:1;white-space:nowrap;flex:none}
.dem-badge-ver{background:var(--dem-accent-soft);color:var(--dem-accent)}
.dem-badge-tag{background:var(--dem-tag);color:var(--dem-text-2);font-weight:400}
.dem-badge-muted{background:var(--dem-tag);color:var(--dem-text-3);font-weight:400}
.dem-badge-kind{background:var(--dem-tag);color:var(--dem-text-2);font-weight:500}
.dem-src{display:inline-flex;align-items:center;height:16px;padding:0 5px;border-radius:999px;font-size:11px;line-height:1;white-space:nowrap;background:var(--dem-tag);color:var(--dem-text-3);vertical-align:middle}
.dem-dot{width:6px;height:6px;border-radius:50%;flex:none;background:var(--dem-text-2)}
.dem-dot-business{background:var(--dem-success)}
.dem-dot-admin{background:var(--dem-accent)}
.dem-dot-tenant{background:var(--dem-warn)}
.dem-dot-server{background:var(--dem-text-2)}
.dem-dot-console{background:var(--dem-accent);box-shadow:inset 0 0 0 1.5px var(--dem-bg)}
.dem-host-chip{display:inline-flex;align-items:center;gap:4px;padding:1px 7px;border-radius:999px;background:var(--dem-tag);color:var(--dem-text-2);font-size:11px;line-height:16px;white-space:nowrap;max-width:100%;overflow:hidden;text-overflow:ellipsis}
.dem-host-chip b{font-weight:500;color:var(--dem-text);font-family:${MONO}}
.dem-url-field{display:flex;gap:6px;min-width:0}
.dem-url-field .dem-scheme{flex:none;width:104px;padding:0 8px}
.dem-url-field .dem-url-text{flex:1;min-width:0}

/* 主机 */
.dem-host{font-family:${MONO};font-weight:500;color:var(--dem-text);word-break:break-all;min-width:0}
.dem-cmd{display:flex;align-items:center;gap:8px;padding:8px 10px;border-radius:8px;border:1px solid var(--dem-border-soft);background:var(--dem-card);font-family:${MONO};font-size:12px;min-width:0}
.dem-cmd code{flex:1;min-width:0;white-space:pre-wrap;word-break:break-all;color:var(--dem-text)}

/* 布局 */
.dem-row{display:flex;align-items:center;gap:8px;min-width:0}
.dem-grow{flex:1;min-width:0}
.dem-muted{color:var(--dem-text-3)}
.dem-mono{font-family:${MONO}}
.dem-mask{font-family:${MONO};letter-spacing:1.5px;color:var(--dem-text-3)}
.dem-page{height:100%;overflow:auto;background:var(--dem-bg)}
.dem-view{flex:1 1 auto;min-height:0;display:flex;flex-direction:column;isolation:isolate}
.dem-view>.dem-page{flex:1 1 auto;min-height:0;height:auto}
.dem-view .dem-page-head{flex-wrap:wrap}
.dem-page-inner{max-width:1200px;margin:0 auto;padding:20px 24px 48px}
.dem-page-head{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;margin-bottom:16px}
.dem-page-title{font-size:20px;font-weight:600;line-height:1.3;margin:0;letter-spacing:-.01em}
.dem-page-lead{display:flex;align-items:flex-start;gap:6px;min-width:0}
.dem-page-back{flex:0 0 auto;color:var(--dem-text-2)}
.dem-page-sub{color:var(--dem-text-2);margin-top:2px;display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.dem-page-actions{display:flex;gap:8px;align-items:center;flex-shrink:0}
.dem-toolbar{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:14px}
.dem-search{position:relative;flex:1 1 260px;max-width:360px}
.dem-search-icon{position:absolute;left:10px;top:50%;transform:translateY(-50%);color:var(--dem-text-3);pointer-events:none;display:flex}
.dem-search .dem-input{padding-left:30px}
.dem-search .dem-input:not(:placeholder-shown){padding-right:32px}
.dem-search-clear{position:absolute;right:4px;top:50%;transform:translateY(-50%);width:22px;height:22px;color:var(--dem-text-3)}
.dem-chip{display:inline-flex;align-items:center;flex:0 0 auto;height:28px;padding:0 11px;border-radius:999px;border:1px solid var(--dem-border);background:var(--dem-surface);color:var(--dem-text-2);font-size:12px;line-height:1;white-space:nowrap;cursor:pointer;transition:background .15s,color .15s,border-color .15s}
.dem-chip:hover{background:var(--dem-hover);color:var(--dem-text)}
.dem-chip-on,.dem-chip-on:hover{background:var(--dem-primary);border-color:var(--dem-primary);color:var(--dem-on-primary)}
/* 标签筛选：每个筛选条件（标签名）占一行，列出该条件的全部取值，点一下即筛选；按取值数量从多到少排列，默认只显示前三个，其余点「展开」 */
.dem-filters{margin:-2px 0 10px;min-width:0}
.dem-filter-row{display:flex;align-items:flex-start;gap:10px;min-width:0}
.dem-filter-row + .dem-filter-row{margin-top:8px}
.dem-filter-label{flex:none;min-width:56px;max-width:132px;height:28px;line-height:28px;font-size:12px;color:var(--dem-text-3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dem-filter-values{display:flex;flex-wrap:wrap;gap:6px;min-width:0}
.dem-filter-foot{display:flex;justify-content:flex-end;align-items:center;gap:12px;margin-top:4px}
.dem-filter-more,.dem-filter-clear{display:inline-flex;align-items:center;gap:2px;height:24px;padding:0 6px;border:0;border-radius:6px;background:none;color:var(--dem-link);font-size:12px;line-height:1;cursor:pointer}
.dem-filter-more:hover,.dem-filter-clear:hover{background:var(--dem-hover);color:var(--dem-text)}
.dem-filter-more .dem-chevron{transition:transform .15s}
.dem-filter-more .dem-chevron-open{transform:rotate(180deg)}
/* 瀑布流：多列布局，卡片从上到下依次排列，不会被同一行最高的卡片撑出空白 */
.dem-grid{columns:360px;column-gap:14px}
.dem-grid-1{columns:1}
.dem-grid .dem-envcard{break-inside:avoid;margin:0 0 14px}
.dem-grid .dem-envcard:last-child{margin-bottom:0}
.dem-card{background:var(--dem-surface);border:1px solid var(--dem-border);border-radius:12px;padding:16px}
.dem-card + .dem-card{margin-top:14px}
.dem-section-title{font-size:13px;font-weight:600;margin:0 0 12px;display:flex;align-items:center;gap:8px}
.dem-hint{color:var(--dem-caption);font-size:12px;margin-top:18px;line-height:1.7}
.dem-error{padding:10px 12px;border-radius:8px;border:1px solid color-mix(in srgb,var(--dem-danger) 35%,transparent);background:var(--dem-danger-hover);color:var(--dem-danger);font-size:12px;margin-bottom:12px;word-break:break-all}
.dem-inline-error{color:var(--dem-danger);font-size:12px;margin-right:4px;max-width:160px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dem-empty{text-align:center;padding:56px 16px;color:var(--dem-text-3)}
.dem-empty-title{font-size:15px;font-weight:500;color:var(--dem-text-2);margin-bottom:4px}
.dem-empty-icon{display:inline-flex;width:44px;height:44px;border-radius:12px;background:var(--dem-tag);color:var(--dem-text-3);align-items:center;justify-content:center;margin-bottom:12px;font-size:22px}
.dem-loading{display:flex;flex-direction:column;gap:12px}
.dem-skeleton{height:14px;border-radius:6px;background:var(--dem-skeleton)}
.dem-skeleton-card{height:220px;border-radius:12px}

/* 环境卡片 */
.dem-envcard{display:flex;flex-direction:column;gap:10px;min-width:0;padding:16px;background:var(--dem-surface);border:1px solid var(--dem-border);border-radius:12px;transition:border-color .15s,background .15s}
.dem-envcard:hover{border-color:var(--dem-border-strong)}
.dem-envcard-head{display:flex;align-items:center;gap:8px;min-width:0}
.dem-envcard-name{font-size:15px;font-weight:600;flex:1 1 auto;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;cursor:pointer;border-radius:4px}
.dem-envcard-name:hover{color:var(--dem-link)}
.dem-envcard-tags{display:flex;gap:4px;flex-wrap:wrap;min-width:0}
.dem-envcard-meta{display:flex;gap:10px;flex-wrap:wrap;color:var(--dem-text-3);font-size:12px;align-items:center}
.dem-id{font-family:${MONO};color:var(--dem-text-2)}
.dem-comps{display:flex;flex-direction:column;gap:6px;min-width:0}
.dem-comp-row{display:flex;flex-direction:column;gap:4px;min-width:0;padding:6px 6px 6px 10px;border-radius:8px;background:var(--dem-card);border:1px solid var(--dem-border-soft)}
.dem-comp-main{display:grid;grid-template-columns:minmax(60px,max-content) minmax(0,1fr) auto;align-items:center;gap:8px;min-width:0}
.dem-comp-label{display:flex;align-items:center;gap:6px;font-size:12px;color:var(--dem-text-2);white-space:nowrap}
.dem-comp-alias{color:var(--dem-text-3);max-width:140px;overflow:hidden;text-overflow:ellipsis}
.dem-comp-url{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:${MONO};font-size:12px}
.dem-comp-url.dem-link{color:var(--dem-link);cursor:pointer;text-decoration:none}
.dem-comp-url.dem-link:hover{text-decoration:underline}
.dem-comp-missing{color:var(--dem-caption);font-family:inherit}
.dem-comp-actions{display:flex;gap:1px}
.dem-accts{display:flex;gap:4px 14px;flex-wrap:wrap;font-size:12px;color:var(--dem-text-3);min-width:0}
.dem-acct{display:inline-flex;align-items:center;gap:5px;min-width:0;white-space:nowrap}
.dem-acct-actions{display:inline-flex;align-items:center;gap:1px;margin-left:-2px}
.dem-iconbtn-sm{width:22px;height:22px;font-size:13px}
.dem-acct b{font-weight:500;color:var(--dem-text);font-family:${MONO}}
.dem-confirm{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:8px 10px;border-radius:8px;border:1px solid color-mix(in srgb,var(--dem-danger) 35%,transparent);background:var(--dem-danger-hover);font-size:12px}
.dem-confirm-text{color:var(--dem-danger);flex:1;min-width:120px}
.dem-envcard-foot{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:auto;padding-top:8px;border-top:1px solid var(--dem-border-soft)}
.dem-envcard-compact{padding:12px;gap:8px}
.dem-envcard-compact .dem-envcard-name{font-size:14px}

/* 详情 */
.dem-back{display:inline-flex;align-items:center;gap:4px;height:28px;padding:0 8px 0 4px;margin-left:-4px;border:0;border-radius:6px;background:transparent;color:var(--dem-text-2);font-size:12px;cursor:pointer}
.dem-back:hover{background:var(--dem-hover);color:var(--dem-text)}
.dem-detail-head{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:6px 0 4px;flex-wrap:wrap}
.dem-detail-title{display:flex;align-items:center;gap:10px;min-width:0;flex-wrap:wrap}
.dem-detail-title h2{font-size:18px;font-weight:600;margin:0;line-height:1.3}
.dem-detail-actions{display:flex;gap:8px;align-items:center;flex-shrink:0}
.dem-detail-sub{color:var(--dem-text-3);font-size:12px;display:flex;gap:12px;flex-wrap:wrap;margin-bottom:16px}
.dem-detail-sub .dem-id{color:var(--dem-text-2)}
.dem-comp{padding:12px 14px;border-radius:10px;border:1px solid var(--dem-border-soft);background:var(--dem-card);min-width:0}
.dem-comp + .dem-comp{margin-top:10px}
.dem-comp-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:6px}
.dem-comp-name{font-size:13px;font-weight:600;display:flex;align-items:center;gap:6px}
.dem-comp-key{font-family:${MONO};font-size:11px;color:var(--dem-caption)}
.dem-comp-url-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px}
.dem-url{font-family:${MONO};font-size:12px;color:var(--dem-link);word-break:break-all;min-width:0;flex:1}
.dem-comp-actions-lg{display:flex;gap:4px;align-items:center;flex:none}
.dem-account-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px}
.dem-account{padding:10px 12px;border-radius:8px;border:1px solid var(--dem-border-soft);background:var(--dem-surface);display:flex;flex-direction:column;gap:6px;min-width:0}
.dem-account-title{font-size:12px;font-weight:600;color:var(--dem-text-2);display:flex;align-items:center;gap:6px}
.dem-account-row{display:grid;grid-template-columns:36px minmax(0,1fr);align-items:center;gap:8px;font-size:13px;min-height:22px}
.dem-account-label{color:var(--dem-text-3);font-size:12px}
.dem-check{display:inline-flex;align-items:center;gap:5px;font-size:12px;white-space:nowrap}
.dem-check-dot{width:8px;height:8px;border-radius:50%;flex:0 0 auto;background:currentColor;display:inline-block}
.dem-check-ok,.dem-check-dot-ok{color:var(--dem-ok-text)}.dem-check-dot-ok{background:var(--dem-ok-text)}
.dem-check-warn,.dem-check-dot-warn{color:var(--dem-warn-text)}.dem-check-dot-warn{background:var(--dem-warn-text)}
.dem-check-fail,.dem-check-dot-fail{color:var(--dem-danger)}.dem-check-dot-fail{background:var(--dem-danger)}
.dem-check-line{display:flex;align-items:center;gap:8px;min-width:0;font-size:12px;margin-top:6px;flex-wrap:wrap}
.dem-check-detail{font-family:${MONO};color:var(--dem-text)}
.dem-secret{display:inline-flex;align-items:center;gap:4px;min-width:0;flex-wrap:wrap}
.dem-secret-value{font-family:${MONO};word-break:break-all}
.dem-secret-value.dem-masked{letter-spacing:2px;color:var(--dem-text-3)}
.dem-note{white-space:pre-wrap;word-break:break-word;color:var(--dem-text);margin:0;font-size:13px}
.dem-tl{list-style:none;margin:0;padding:0 0 0 4px}
.dem-tl-item{position:relative;padding:0 0 12px 18px}
.dem-tl-item:last-child{padding-bottom:0}
.dem-tl-item::before{content:'';position:absolute;left:3px;top:14px;bottom:-2px;width:1px;background:var(--dem-border)}
.dem-tl-item:last-child::before{display:none}
.dem-tl-item::after{content:'';position:absolute;left:0;top:7px;width:7px;height:7px;border-radius:50%;background:var(--dem-surface);border:1.5px solid var(--dem-text-3)}
.dem-tl-item.dem-tl-current::after{background:var(--dem-accent);border-color:var(--dem-accent)}
.dem-tl-head{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.dem-tl-note{color:var(--dem-text-2);margin-top:2px;font-size:12px}
.dem-tl-time{color:var(--dem-caption);font-size:12px;font-variant-numeric:tabular-nums}

/* DSH 设置窗口 → 环境管理（开关行与 DSH 设置页的行样式一致） */
.dem-settings{width:100%;min-width:0;color:var(--dem-text);font-size:14px;line-height:20px}
.dem-setting-row{display:flex;justify-content:space-between;align-items:center;gap:24px;padding:16px 0;border-bottom:.5px solid var(--dem-border)}
.dem-setting-row:last-child{border-bottom:none}
.dem-setting-name{min-width:0;overflow-wrap:anywhere}
.dem-settings .dem-error{margin:0 0 12px}
.dem-switch{appearance:none;-webkit-appearance:none;flex:0 0 auto;width:36px;height:20px;margin:0;border-radius:10px;border:1px solid var(--dem-border-strong);background:var(--dem-hover-solid);position:relative;cursor:pointer;transition:background .15s,border-color .15s}
.dem-switch::after{content:'';position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:var(--dem-text);transition:transform .15s}
.dem-switch:checked{background:var(--dem-primary);border-color:var(--dem-primary)}
.dem-switch:checked::after{transform:translateX(16px);background:var(--dem-on-primary)}
.dem-switch:disabled{opacity:.5;cursor:default}

/* 表单 */
.dem-form-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px 16px}
.dem-field{display:flex;flex-direction:column;gap:6px;min-width:0}
.dem-field-span2{grid-column:1 / -1}
.dem-field-label{font-size:12px;color:var(--dem-text-2);display:flex;gap:6px;align-items:baseline}
.dem-required{color:var(--dem-danger);line-height:1}
.dem-field-hint{color:var(--dem-caption);font-weight:400}
.dem-input{height:32px;padding:0 10px;border-radius:8px;border:1px solid var(--dem-border);background:var(--dem-input);color:var(--dem-text);font-size:13px;width:100%;outline:none;transition:border-color .15s,box-shadow .15s}
.dem-input::placeholder{color:var(--dem-caption)}
.dem-input:focus{border-color:var(--dem-accent);box-shadow:0 0 0 2px color-mix(in srgb,var(--dem-accent) 22%,transparent)}
.dem-input:disabled{color:var(--dem-text-3);background:var(--dem-tag);cursor:not-allowed}
textarea.dem-input{height:auto;min-height:72px;padding:8px 10px;resize:vertical;line-height:1.5}
.dem-check-option{display:flex;align-items:center;gap:6px;font-size:12px;color:var(--dem-text-2);cursor:pointer;margin-top:2px}
.dem-check-option input{margin:0;accent-color:var(--dem-accent)}
.dem-form-section{grid-column:1 / -1;display:flex;align-items:center;gap:8px;font-size:12px;font-weight:600;color:var(--dem-text-2);margin-top:6px;padding-top:12px;border-top:1px solid var(--dem-border-soft)}
.dem-form-section:first-child{margin-top:0;padding-top:0;border-top:0}
.dem-form-section .dem-badge{font-weight:500}
.dem-form-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:8px}
.dem-panel .dem-form-grid{grid-template-columns:1fr}
.dem-panel .dem-field-span2,.dem-panel .dem-form-section{grid-column:auto}
/* 环境内容编辑器 */
.dem-comp-editor{grid-column:1 / -1;display:flex;flex-direction:column;gap:10px;min-width:0;padding:12px 14px;border:1px solid var(--dem-border);border-radius:10px;background:var(--dem-card)}
.dem-comp-editor + .dem-comp-editor{margin-top:4px}
.dem-comp-editor-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.dem-comp-editor-head .dem-input{height:28px;font-size:12px;width:auto;min-width:120px}
.dem-comp-editor-alias{flex:1;min-width:140px}
.dem-comp-editor .dem-form-grid{grid-template-columns:repeat(2,minmax(0,1fr))}
.dem-panel .dem-comp-editor .dem-form-grid{grid-template-columns:1fr}
.dem-add{grid-column:1 / -1;display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.dem-add .dem-input{width:auto;min-width:150px}
@media (max-width:820px){.dem-page-head{flex-direction:column}.dem-page-actions{align-self:stretch}.dem-form-grid,.dem-comp-editor .dem-form-grid{grid-template-columns:1fr}.dem-field-span2{grid-column:auto}.dem-account-grid{grid-template-columns:1fr}}
@media (max-width:640px){.dem-page-inner{padding:16px 14px 40px}}

/* 弹窗 */
.dem-dialog-backdrop{position:fixed;inset:0;z-index:1000;display:flex;align-items:center;justify-content:center;padding:16px;background:rgba(0,0,0,.45)}
.dem-dialog{width:min(460px,100%);max-height:90vh;overflow:auto;border-radius:12px;border:1px solid var(--dem-border-strong);background:var(--dem-surface);box-shadow:0 16px 40px rgba(0,0,0,.28);padding:16px}
.dem-dialog-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:12px}
.dem-dialog-title{font-size:15px;font-weight:600}
/* 类型管理弹窗 */
${under('.dem-dialog.dem-dialog-types')}{width:min(680px,100%)}
${under('.dem-type-list')}{display:flex;flex-direction:column;gap:8px;margin:4px 0 12px}
${under('.dem-type-list-deleted')}{margin-top:4px}
${under('.dem-type-row-deleted')}{border-style:dashed;background:transparent}
${under('.dem-type-row')}{display:flex;align-items:center;gap:12px;padding:10px 12px;border:1px solid var(--dem-border-soft);border-radius:10px;background:var(--dem-card)}
${under('.dem-type-main')}{display:flex;flex-direction:column;gap:4px;min-width:0;flex:1}
${under('.dem-type-name')}{display:flex;align-items:center;gap:8px;font-size:13px;font-weight:600;color:var(--dem-text);min-width:0}
${under('.dem-type-name .dem-id')}{font-weight:400}
${under('.dem-type-flags')}{display:flex;flex-wrap:wrap;gap:4px;align-items:center;font-size:11.5px;color:var(--dem-text-3)}
${under('.dem-type-actions')}{display:flex;gap:4px;flex-shrink:0}
${under('.dem-type-editor')}{border-top:1px solid var(--dem-border-soft);padding-top:12px;margin-top:4px}
${under('.dem-checks')}{display:flex;flex-wrap:wrap;gap:6px 14px;padding:6px 0}
${under('.dem-checks .dem-check-option')}{margin:0}

/* 右侧栏面板 / 标题栏按钮 */
.dem-panel{height:100%;overflow:auto;padding:12px;background:var(--dem-bg)}
.dem-panel-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px}
.dem-panel-title{font-weight:600;font-size:13px}
.dem-panel-title .dem-muted{font-weight:400;margin-left:6px}
.dem-header-btn{height:28px;padding:0 10px;gap:6px;font-size:12px}
@media (prefers-reduced-motion:reduce){${under('*')}{transition:none !important}}
`;
    // ---------------------------------------------------------------------------
    // HTTP
    // ---------------------------------------------------------------------------
    async function api(path, options = {}) {
      const init = { method: options.method || 'GET', cache: 'no-store', headers: { accept: 'application/json' } };
      if (options.body !== undefined) {
        init.method = 'POST';
        init.headers['content-type'] = 'application/json';
        init.body = JSON.stringify(options.body);
      }
      if (options.signal) init.signal = options.signal;
      const response = await fetch(API + path, init);
      let root = null;
      try { root = await response.json(); } catch { root = null; }
      if (!response.ok || !root || root.ok === false) {
        const err = new Error((root && root.error) || `请求失败（HTTP ${response.status}）`);
        err.code = root && root.code;
        err.status = response.status;
        throw err;
      }
      // Host 统一包装为 { ok: true, result }
      return root && root.result !== undefined ? root.result : root;
    }
    /** 列表 + 默认账号设置 + 类型表 */
    const fetchEnvs = (signal) => api('/envs', { signal }).then((r) => ({ envs: r.envs || [], settings: { ...DEFAULT_SETTINGS, ...(r.settings || {}) }, types: r.types || BUILTIN_TYPES }));
    const listEnvs = (signal) => fetchEnvs(signal).then((r) => r.envs);
    /** 生效密码（含来源）：{ [组件 key]: { web: { username, password, source }, backend: {...} } | { server: {...} } } */
    const getAccounts = (id) => api('/envs/' + encodeURIComponent(id) + '/secrets').then((r) => r.accounts || {});
    const saveEnv = (input, update) => api('/envs' + (update ? '/' + encodeURIComponent(input.id) : ''), { body: input });
    const deleteEnv = (id) => api('/envs/' + encodeURIComponent(id), { method: 'DELETE' });
    const getSettings = () => api('/settings').then((r) => ({ ...DEFAULT_SETTINGS, ...(r.settings || {}) }));
    const saveSettings = (input) => api('/settings', { body: input }).then((r) => ({ ...DEFAULT_SETTINGS, ...(r.settings || {}) }));
    // 类型管理：GET /types → { types, deleted }；新增 / 修改 → POST /types/:key；删除 → DELETE /types/:key；恢复内置 → POST /types/:key/restore（均返回最新 { types, deleted }）
    const normalizeTypeState = (r) => ({ types: r.types || [], deleted: r.deleted || [] });
    const getTypes = () => api('/types').then(normalizeTypeState);
    const saveType = (key, input) => api('/types/' + encodeURIComponent(key), { body: input }).then(normalizeTypeState);
    const deleteType = (key) => api('/types/' + encodeURIComponent(key), { method: 'DELETE' }).then(normalizeTypeState);
    const restoreType = (key) => api('/types/' + encodeURIComponent(key) + '/restore', { body: {} }).then(normalizeTypeState);
    const checkEnv = (id) => api('/envs/' + encodeURIComponent(id) + '/check', { body: {} });
    const checkAll = () => api('/check', { body: {} }).then((r) => (r && r.checks) || []);

    // ---------------------------------------------------------------------------
    // 导航 / 工具
    // ---------------------------------------------------------------------------
    function openInBrowserTab(ctx, url) {
      const right = ctx && ctx.sidebarRight;
      if (right && typeof right.openTab === 'function') {
        right.openTab('browser', { params: { url } });
        return true;
      }
      return false;
    }
    function jump(ctx, url, external) {
      if (!url) return false;
      if (!external) {
        try { if (openInBrowserTab(ctx, url)) return true; } catch { /* 回退到系统浏览器 */ }
      }
      window.open(url, '_blank', 'noopener,noreferrer');
      return false;
    }
    function activePanel(ctx) {
      const layout = ctx && ctx.layout;
      const info = layout && layout.panelInfo && typeof layout.panelInfo.getSnapshot === 'function' ? layout.panelInfo.getSnapshot() : null;
      return info ? info.activePanelId : undefined;
    }
    function selectPanel(ctx, panelId) {
      const layout = ctx && ctx.layout;
      if (layout && typeof layout.selectPanel === 'function') { layout.selectPanel(panelId); return true; }
      return false;
    }
    /** 回到会话面板：DSH 约定 activePanelId 为 null 时显示当前会话（会话不是独立的面板 id） */
    function backToConversation(ctx) { return selectPanel(ctx, null); }
    /** 在应用内浏览器打开，并切回会话面板以便看到标签页；失败时回退到系统浏览器 */
    function jumpInAppFromPage(ctx, url) {
      try {
        if (openInBrowserTab(ctx, url)) {
          if (activePanel(ctx) !== null) backToConversation(ctx);
          return true;
        }
      } catch { /* 回退 */ }
      window.open(url, '_blank', 'noopener,noreferrer');
      return false;
    }
    function openMainPage(ctx) { return selectPanel(ctx, PANEL_ID); }
    function openPanel(ctx, sessionId) {
      const right = ctx && ctx.sidebarRight;
      if (right && typeof right.openTab === 'function') {
        try {
          if (sessionId !== undefined && typeof right.openTabIn === 'function') { right.openTabIn(sessionId, KIND); return true; }
          right.openTab(KIND);
          return true;
        } catch { /* 回退 */ }
      }
      return openMainPage(ctx);
    }
    async function copyText(text) {
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) { await navigator.clipboard.writeText(text); return true; }
      } catch { /* 回退 */ }
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        document.body.removeChild(ta);
        return ok;
      } catch { return false; }
    }
    function formatTime(iso) {
      if (!iso) return '—';
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return String(iso);
      const pad = (n) => String(n).padStart(2, '0');
      const hm = pad(d.getHours()) + ':' + pad(d.getMinutes());
      if (d.getFullYear() === new Date().getFullYear()) return pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + hm;
      return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + hm;
    }
    const compact = (obj) => Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined));
    function hostOf(url) { try { return new URL(url).host; } catch { return url; } }
    function displayUrl(url) { return String(url || '').replace(/^https?:\/\//, '').replace(/\/$/, ''); }
    const hostText = (c) => (c.host || '') + (c.port ? ':' + c.port : '');

    // ---------------------------------------------------------------------------
    // 图标（线性，currentColor）
    // ---------------------------------------------------------------------------
    const ICONS = {
      external: ['M6.5 3.5H3.5v9h9V9.5', 'M9.5 3.5h3v3', 'M12.5 3.5L7 9'],
      inapp: ['M2.5 4.5a1.5 1.5 0 0 1 1.5-1.5h8a1.5 1.5 0 0 1 1.5 1.5v7a1.5 1.5 0 0 1-1.5 1.5H4a1.5 1.5 0 0 1-1.5-1.5z', 'M2.5 6h11', 'M4.5 4.75h.01'],
      copy: ['M9.5 5.5V4a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 4v4A1.5 1.5 0 0 0 4 9.5h1.5', 'M6.5 7A1.5 1.5 0 0 1 8 5.5h4A1.5 1.5 0 0 1 13.5 7v4a1.5 1.5 0 0 1-1.5 1.5H8A1.5 1.5 0 0 1 6.5 11z'],
      check: ['M3 8.5l3.2 3.2L13 4.8'],
      close: ['M4 4l8 8', 'M12 4l-8 8'],
      refresh: ['M13.5 8a5.5 5.5 0 1 1-1.6-3.9', 'M13.5 2.5V5h-2.5'],
      plus: ['M8 3v10', 'M3 8h10'],
      search: ['M10.8 10.8L14 14', 'M7 11.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9z'],
      eye: ['M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8s-2.4 4.5-6.5 4.5S1.5 8 1.5 8z', 'M8 10a2 2 0 1 0 0-4 2 2 0 0 0 0 4z'],
      eyeOff: ['M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8s-2.4 4.5-6.5 4.5S1.5 8 1.5 8z', 'M8 10a2 2 0 1 0 0-4 2 2 0 0 0 0 4z', 'M3 13L13 3'],
      trash: ['M3 4.5h10', 'M6.5 4.5V3.2a.7.7 0 0 1 .7-.7h1.6a.7.7 0 0 1 .7.7v1.3', 'M4.5 4.5l.6 8.3a1 1 0 0 0 1 .9h3.8a1 1 0 0 0 1-.9l.6-8.3', 'M6.8 7v4', 'M9.2 7v4'],
      edit: ['M11.3 2.7l2 2L5.5 12.5l-2.7.7.7-2.7z', 'M10 4l2 2'],
      info: ['M8 11.5V7.5', 'M8 5h.01', 'M8 14.5A6.5 6.5 0 1 0 8 1.5a6.5 6.5 0 0 0 0 13z'],
      back: ['M9.5 3.5L5 8l4.5 4.5'],
      chevron: ['M5.5 6.5L8 9l2.5-2.5'],
      pulse: ['M2 8h2.5l1.5-4 3 8 1.5-4H14'],
      env: ['M2.5 3h11', 'M2.5 8h11', 'M2.5 13h11', 'M5 1.5v3', 'M11 6.5v3', 'M7 11.5v3'],
      types: ['M2.5 4h11', 'M2.5 8h11', 'M2.5 12h5', 'M10 12l1.5 1.5L14.5 10'],
      gear: ['M8 10a2 2 0 1 0 0-4 2 2 0 0 0 0 4z', 'M6.8 1.8h2.4l.3 1.5a4.8 4.8 0 0 1 1.3.8l1.5-.5 1.2 2.1-1.1 1a4.9 4.9 0 0 1 0 1.6l1.1 1-1.2 2.1-1.5-.5a4.8 4.8 0 0 1-1.3.8l-.3 1.5H6.8l-.3-1.5a4.8 4.8 0 0 1-1.3-.8l-1.5.5-1.2-2.1 1.1-1a4.9 4.9 0 0 1 0-1.6l-1.1-1 1.2-2.1 1.5.5a4.8 4.8 0 0 1 1.3-.8z'],
      // 账号 / 密码：用于区分「复制账号」与「复制密码」
      user: ['M8 7.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z', 'M2.8 13.8a5.2 5.2 0 0 1 10.4 0'],
      key: ['M5.5 9.5a3 3 0 1 0 0-6 3 3 0 0 0 0 6z', 'M7.7 7.7L13.5 13.5', 'M11 11l1.6-1.6', 'M9 9l1.4-1.4'],
    };
    function Icon({ name, size = 14, className }) {
      const paths = ICONS[name] || [];
      return h('svg', { className: 'dem-icon' + (className ? ' ' + className : ''), width: size, height: size, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
        paths.map((d, i) => h('path', { key: i, d })));
    }
    function PanelIcon({ size = 16 }) {
      return h('svg', { width: size, height: size, viewBox: '0 0 16 16', fill: 'currentColor', 'aria-hidden': true },
        h('rect', { x: 2, y: 2.5, width: 12, height: 3, rx: 1 }),
        h('rect', { x: 2, y: 6.5, width: 12, height: 3, rx: 1, opacity: 0.75 }),
        h('rect', { x: 2, y: 10.5, width: 12, height: 3, rx: 1, opacity: 0.5 }));
    }

    // ---------------------------------------------------------------------------
    // 基础控件
    // ---------------------------------------------------------------------------
    function Field({ label, hint, required, span, children }) {
      return h('label', { className: 'dem-field' + (span ? ' dem-field-span2' : '') },
        h('span', { className: 'dem-field-label' }, label,
          required ? h('span', { className: 'dem-required', title: '必填' }, '*') : null,
          hint ? h('span', { className: 'dem-field-hint' }, hint) : null),
        children);
    }
    /** 复制按钮：默认仅图标；传入 label 时为「图标 + 文字」按钮。icon 区分复制内容（账号 = user，密码 = key，其他 = copy） */
    function CopyButton({ text, onCopy, title = '复制', icon = 'copy', label }) {
      const [state, setState] = useState('idle');
      const timer = useRef(null);
      useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
      const run = async (event) => {
        if (event) event.stopPropagation();
        const ok = typeof onCopy === 'function' ? await onCopy() : await copyText(text);
        setState(ok ? 'ok' : 'fail');
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => setState('idle'), 1200);
      };
      const name = state === 'ok' ? 'check' : state === 'fail' ? 'close' : icon;
      const tip = state === 'ok' ? '已复制' : state === 'fail' ? '复制失败' : title;
      if (label) return h('button', { type: 'button', className: 'dem-btn dem-btn-sm dem-copy-btn', title: tip, 'aria-label': title, onClick: run }, h(Icon, { name }), label);
      return h('button', { type: 'button', className: 'dem-iconbtn', title: tip, 'aria-label': title, onClick: run }, h(Icon, { name }));
    }
    /** 来源徽章：仅继承 / 默认来源显示 */
    function SourceBadge({ source }) {
      const label = SOURCE_LABEL[source];
      return label ? h('span', { className: 'dem-src', title: '密码来源：' + label }, label) : null;
    }
    /** 密码值：掩码 / 显示 / 复制；accounts 形状 { [组件 key]: { web|backend|server: {...} } }
     *  revealAll（设置中开启「密码直接显示明文」）：不显示「显示 / 隐藏」按钮；labelled：按钮带文字（详情页） */
    function SecretValue({ account, kind, plane, accounts, revealed, loading, onToggle, onCopy, revealAll, labelled }) {
      if (!account || !account.hasPassword) return h('span', { className: 'dem-secret' }, h('span', { className: 'dem-muted dem-secret-value' }, '未设置'));
      const entry = (accounts && accounts[plane] && accounts[plane][kind]) || {};
      const inherited = account.passwordSource && account.passwordSource !== 'custom';
      const eyeTitle = revealed ? '隐藏密码' : '显示密码';
      return h('span', { className: 'dem-secret' },
        h('span', { className: 'dem-secret-value ' + (revealed ? '' : 'dem-masked') }, revealed ? (entry.password || (loading ? '••••••••' : '—')) : '••••••••'),
        revealAll ? null : labelled
          ? h('button', { type: 'button', className: 'dem-btn dem-btn-sm', title: eyeTitle, 'aria-label': eyeTitle, disabled: loading, onClick: onToggle }, h(Icon, { name: revealed ? 'eyeOff' : 'eye' }), eyeTitle)
          : h('button', { type: 'button', className: 'dem-iconbtn', title: eyeTitle, 'aria-label': eyeTitle, disabled: loading, onClick: onToggle }, h(Icon, { name: revealed ? 'eyeOff' : 'eye' })),
        h(CopyButton, { title: '复制密码', icon: 'key', label: labelled ? '复制密码' : undefined, onCopy: () => onCopy(kind, plane) }),
        inherited ? h(SourceBadge, { source: account.passwordSource }) : null);
    }
    /** 生效密码：默认懒加载（点击「显示 / 复制」时才请求）；revealAll = true（设置中开启「密码直接显示明文」）时进入即加载并全部显示。
     *  revealed = { [组件 key]: { [账号类型]: true } } */
    function useAccounts(env, revealAll) {
      const [accounts, setAccounts] = useState({});
      const [revealed, setRevealed] = useState({});
      const [loading, setLoading] = useState(false);
      const [error, setError] = useState('');
      const [loadedFor, setLoadedFor] = useState(null);
      const id = env && env.id;
      // 切换环境：同步清空上一个环境已加载的密码
      if (loadedFor !== null && loadedFor !== id) { setAccounts({}); setRevealed({}); setError(''); setLoadedFor(null); }
      const ensure = useCallback(async () => {
        if (loadedFor === id) return accounts;
        setLoading(true); setError('');
        try { const all = await getAccounts(id); setAccounts(all || {}); setLoadedFor(id); return all || {}; }
        catch (e) { setError(e.message || String(e)); return null; }
        finally { setLoading(false); }
      }, [id, accounts, loadedFor]);
      useEffect(() => { if (revealAll) ensure(); }, [revealAll, ensure]);
      const isRevealed = useCallback((kind, plane) => (revealAll ? true : !!(revealed[plane] && revealed[plane][kind])), [revealed, revealAll]);
      const toggle = useCallback(async (kind, plane) => {
        const on = !!(revealed[plane] && revealed[plane][kind]);
        if (on) { setRevealed((prev) => ({ ...prev, [plane]: { ...(prev[plane] || {}), [kind]: false } })); return; }
        if (await ensure()) setRevealed((prev) => ({ ...prev, [plane]: { ...(prev[plane] || {}), [kind]: true } }));
      }, [revealed, ensure]);
      const copy = useCallback(async (kind, plane) => {
        const all = await ensure();
        if (!all) return false;
        const value = all[plane] && all[plane][kind] && all[plane][kind].password;
        if (!value) { setError('该环境未保存此密码'); return false; }
        return copyText(value);
      }, [ensure]);
      return { accounts, error, setError, isRevealed, toggle, copy, loading, revealAll: !!revealAll };
    }
    /** 单个账号块（Web 登录 / 后端账号 / 系统账号）：账号 + 复制 + 来源徽章，密码 + 显示/复制；labelled = 按钮带文字（详情页） */
    function AccountBlock({ title, kind, plane, data, accounts, revealed, loading, onToggle, onCopy, onCopyUsername, revealAll, labelled }) {
      const acc = data || {};
      return h('div', { className: 'dem-account' },
        h('div', { className: 'dem-account-title' }, title),
        h('div', { className: 'dem-account-row' }, h('span', { className: 'dem-account-label' }, '账号'),
          acc.username
            ? h('span', { className: 'dem-secret' }, h('span', { className: 'dem-secret-value' }, acc.username), acc.usernameSource === 'default' ? h(SourceBadge, { source: 'config' }) : null, onCopyUsername ? h(CopyButton, { title: '复制账号', icon: 'user', label: labelled ? '复制账号' : undefined, onCopy: () => onCopyUsername(acc.username) }) : null)
            : h('span', { className: 'dem-muted' }, '未设置')),
        h('div', { className: 'dem-account-row' }, h('span', { className: 'dem-account-label' }, '密码'),
          h(SecretValue, { account: acc, kind, plane, accounts, revealed, loading, onToggle, onCopy, revealAll, labelled })));
    }
    function VersionTimeline({ env }) {
      const history = (env && env.versionHistory) || [];
      return h('ul', { className: 'dem-tl' },
        h('li', { className: 'dem-tl-item dem-tl-current' },
          h('div', { className: 'dem-tl-head' }, h('span', { className: 'dem-badge dem-badge-ver' }, env.version || '—'), h('span', { className: 'dem-muted', style: { fontSize: 12 } }, '当前版本'), env.updatedAt ? h('span', { className: 'dem-tl-time' }, formatTime(env.updatedAt)) : null)),
        history.map((item, i) => h('li', { key: i, className: 'dem-tl-item' },
          h('div', { className: 'dem-tl-head' }, h('span', { className: 'dem-badge dem-badge-muted' }, item.version || '—'), h('span', { className: 'dem-tl-time' }, item.at ? formatTime(item.at) : '')),
          item.note ? h('div', { className: 'dem-tl-note' }, item.note) : null)));
    }
    function ConfirmRow({ text, confirmLabel = '确认删除', onConfirm, onCancel }) {
      const [busy, setBusy] = useState(false);
      const run = async () => { setBusy(true); try { await onConfirm(); } finally { setBusy(false); } };
      return h('div', { className: 'dem-confirm' },
        h('span', { className: 'dem-confirm-text' }, text),
        h('button', { type: 'button', className: 'dem-btn dem-btn-danger dem-btn-sm', disabled: busy, onClick: run }, busy ? '删除中…' : confirmLabel),
        h('button', { type: 'button', className: 'dem-btn dem-btn-sm', disabled: busy, onClick: onCancel }, '取消'));
    }

    // ---------------------------------------------------------------------------
    // 环境卡片 / 组件行
    // ---------------------------------------------------------------------------
    /** 卡片内的账号摘要：Web admin •••• ｜ 后端 sopuser •••• ｜ 系统账号 root ••••（继承来源带徽章） */
    /** 卡片内的账号摘要：Web admin •••• ｜ 后端 sopuser •••• ｜ 系统账号 root ••••（继承来源带徽章）；传入 sec 时提供 复制账号 / 显示 / 复制密码 */
    function AccountSummary({ data, kind, plane, sec }) {
      const acc = data || {};
      const revealed = !!(sec && sec.isRevealed(kind, plane));
      const entry = (sec && sec.accounts[plane] && sec.accounts[plane][kind]) || {};
      const username = acc.username || '';
      return h('span', { className: 'dem-acct', title: KIND_LABEL[kind] + '：' + (username || '未设置') + (acc.hasPassword ? '，密码已保存' : '，未设置密码') },
        KIND_SHORT[kind], ' ',
        username ? h('b', null, username) : h('span', { className: 'dem-muted' }, '未设置'),
        acc.hasPassword
          ? h('span', { className: revealed ? 'dem-secret-value' : 'dem-mask', style: revealed ? { fontFamily: MONO } : undefined }, revealed ? (entry.password || '—') : '••••••')
          : h('span', { className: 'dem-muted' }, '无密码'),
        acc.hasPassword && acc.passwordSource !== 'custom' ? h(SourceBadge, { source: acc.passwordSource }) : null,
        sec ? h('span', { className: 'dem-acct-actions' },
          username ? h(CopyButton, { title: '复制账号', icon: 'user', onCopy: () => copyText(username) }) : null,
          acc.hasPassword && !sec.revealAll ? h('button', { key: 'eye', type: 'button', className: 'dem-iconbtn dem-iconbtn-sm', title: revealed ? '隐藏密码' : '显示密码', 'aria-label': revealed ? '隐藏密码' : '显示密码', disabled: sec.loading, onClick: () => sec.toggle(kind, plane) }, h(Icon, { name: revealed ? 'eyeOff' : 'eye' })) : null,
          acc.hasPassword ? h(CopyButton, { key: 'pw', title: '复制密码', icon: 'key', onCopy: () => sec.copy(kind, plane) }) : null) : null);
    }
    function HostChip({ host }) {
      if (!host) return null;
      const cmd = host.loginCommand || '';
      return h('span', { className: 'dem-host-chip', title: '所在主机：' + host.summary + (cmd ? '　登录命令：' + cmd : '') + (host.service ? '　' + host.service : '') },
        '主机 ', h('b', null, hostSummary(host)),
        cmd ? h(CopyButton, { text: cmd, title: '复制登录命令：' + cmd }) : null);
    }
    // ---------------------------------------------------------------------------
    // 连通性（结果由页面内存保存；测试从本机发起，仅表示网络可达）
    // ---------------------------------------------------------------------------
    /** 环境整体状态：null = 未测试；{ state: ok | warn | fail | none, label } */
    function overallOf(check) {
      if (!check || !Array.isArray(check.results)) return null;
      const s = check.summary || {};
      const tested = (s.ok || 0) + (s.warn || 0) + (s.error || 0) + (s.fail || 0);
      if (!tested) return { state: 'none', label: '无可测内容' };
      if (s.fail) return s.ok || s.warn || s.error ? { state: 'warn', label: '部分不可达' } : { state: 'fail', label: '全部不可达' };
      if (s.error) return { state: 'warn', label: '可达，有服务报错' };
      if (s.warn) return { state: 'warn', label: '可达，证书有提醒' };
      return { state: 'ok', label: '全部可达' };
    }
    const checkTime = (iso) => new Date(iso).toLocaleTimeString('zh-CN', { hour12: false });
    function checkDetail(result) {
      if (!result) return '';
      if (result.state === 'ok') return result.category === 'server' ? 'SSH 端口可连 · ' + result.ms + ' ms' : 'HTTP ' + result.status + ' · ' + result.ms + ' ms';
      if (result.state === 'warn') return result.status ? 'HTTP ' + result.status + ' · ' + result.ms + ' ms（' + (result.message || result.tlsError) + '）' : '' + (result.message || '有提醒') + (result.tlsError ? '（' + result.tlsError + '）' : '');
      if (result.state === 'error') return 'HTTP ' + result.status + ' · ' + result.ms + ' ms（服务返回错误）';
      return result.message || '未测试';
    }
    const checkClass = (state) => (state === 'ok' ? 'dem-check-ok' : state === 'fail' ? 'dem-check-fail' : 'dem-check-warn');
    const checkDotClass = (state) => 'dem-check-dot dem-check-dot-' + (state === 'ok' ? 'ok' : state === 'fail' ? 'fail' : 'warn');
    function CheckBadge({ check, checking }) {
      if (checking) return h('span', { className: 'dem-check dem-muted', role: 'status' }, '测试中…');
      const overall = overallOf(check);
      if (!overall) return null;
      return h('span', { className: 'dem-check ' + (overall.state === 'none' ? 'dem-muted' : 'dem-check-' + overall.state), title: '最近测试：' + checkTime(check.checkedAt) + '（从本机测试，仅表示网络可达，不验证账号密码）' },
        overall.state === 'none' ? null : h('span', { className: 'dem-check-dot' }), overall.label);
    }
    function CheckLine({ result }) {
      if (!result || result.state === 'skip') return null;
      return h('div', { className: 'dem-check-line' },
        h('span', { className: 'dem-account-label' }, '连通性'),
        h('span', { className: 'dem-check ' + checkClass(result.state) },
          h('span', { className: 'dem-check-dot' }), checkDetail(result)));
    }
    /** 卡片行标签后的连通性小圆点 */
    function checkDot(check, key) {
      const result = check && Array.isArray(check.results) ? check.results.find((r) => r.key === key) : undefined;
      if (!result || result.state === 'skip') return null;
      return h('span', { className: checkDotClass(result.state), title: '连通性：' + checkDetail(result), 'aria-label': '连通性：' + checkDetail(result) });
    }
    /** 卡片内的一个组件：类型 + 别名 + 地址 / 主机 + 操作 + 账号摘要 */
    function ComponentRow({ types, c, sec, onOpen, onOpenInApp, check }) {
      const server = categoryOf(types, c) === 'server';
      const label = h('span', { className: 'dem-comp-label' }, h('span', { className: 'dem-dot ' + dotClass(types, c) }), typeLabel(types, c), checkDot(check, c.key));
      const rows = [];
      if (!server) {
        rows.push(h('div', { key: 'url', className: 'dem-comp-main' }, label,
          c.url
            ? h('a', { className: 'dem-comp-url dem-link', href: c.url, target: '_blank', rel: 'noopener noreferrer', title: c.url, onClick: (event) => { event.preventDefault(); onOpen(c.url); } }, displayUrl(c.url))
            : h('span', { className: 'dem-comp-url dem-comp-missing' }, '未配置地址'),
          c.url ? h('span', { className: 'dem-comp-actions' },
            h('button', { type: 'button', className: 'dem-iconbtn', title: '在应用内打开', 'aria-label': '在应用内打开', onClick: () => onOpenInApp(c.url) }, h(Icon, { name: 'inapp' })),
            h('button', { type: 'button', className: 'dem-iconbtn', title: '在浏览器中打开', 'aria-label': '在浏览器中打开', onClick: () => onOpen(c.url) }, h(Icon, { name: 'external' })),
            h(CopyButton, { text: c.url, title: '复制地址' })) : null));
        rows.push(h('div', { key: 'accts', className: 'dem-accts' },
          c.host ? h(HostChip, { host: c.host }) : null,
          h(AccountSummary, { data: c.web, kind: 'web', plane: c.key, sec }), h(AccountSummary, { data: c.backend, kind: 'backend', plane: c.key, sec })));
        return h('div', { className: 'dem-comp-row' }, c.name ? h('span', { className: 'dem-comp-alias dem-muted' }, '「' + c.name + '」') : null, rows);
      }
      const host = hostText(c);
      const cmd = serverLoginCommand(c);
      rows.push(h('div', { key: 'host', className: 'dem-comp-main' }, label,
        h('span', { className: 'dem-host', title: host }, host),
        h('span', { className: 'dem-comp-actions' },
          cmd ? h(CopyButton, { text: cmd, title: '复制登录命令：' + cmd }) : null,
          host ? h(CopyButton, { text: host, title: '复制主机地址' }) : null)));
      rows.push(h('div', { key: 'accts', className: 'dem-accts' },
        c.service ? h('span', { className: 'dem-acct' }, '服务 ', h('b', { style: { fontFamily: 'inherit' } }, c.service)) : null,
        h(AccountSummary, { data: c.account, kind: 'server', plane: c.key, sec }),
        (c.links || []).length ? h('span', { className: 'dem-acct' }, '运行 ', c.links.map((l) => h('span', { key: l.key, className: 'dem-badge dem-badge-tag', title: l.key }, l.typeLabel + (l.name ? '「' + l.name + '」' : '')))) : null));
      return h('div', { className: 'dem-comp-row' }, c.name ? h('span', { className: 'dem-comp-alias dem-muted' }, '「' + c.name + '」') : null, rows);
    }
    function EnvCard({ env, types, onOpen, onOpenInApp, onOpenDetail, onEdit, onDeleted, compact: compactMode, check, checking, onCheck, revealPasswords }) {
      const [confirm, setConfirm] = useState(false);
      const [error, setError] = useState('');
      const sec = useAccounts(env, revealPasswords);
      const components = (env && env.components) || [];
      const remove = async () => {
        try { await deleteEnv(env.id); setError(''); setConfirm(false); if (onDeleted) onDeleted(env.id); }
        catch (e) { setError(e.message || String(e)); setConfirm(false); }
      };
      return h('div', { className: 'dem-envcard' + (compactMode ? ' dem-envcard-compact' : '') },
        h('div', { className: 'dem-envcard-head' },
          h('span', { className: 'dem-envcard-name', title: env.name, role: 'link', tabIndex: 0, onClick: onOpenDetail, onKeyDown: (e) => { if (e.key === 'Enter') onOpenDetail(); } }, env.name),
          h('span', { className: 'dem-badge dem-badge-ver' }, env.version || '—'),
          check || checking ? h(CheckBadge, { check, checking }) : null,
          h('span', { className: 'dem-grow' })),
        (env.tags || []).length ? h('div', { className: 'dem-envcard-tags' }, env.tags.map((tag) => h('span', { key: tag, className: 'dem-badge dem-badge-tag', title: '标签：' + tag }, tag))) : null,
        h('div', { className: 'dem-envcard-meta' },
          h('span', { className: 'dem-id' }, env.id),
          env.updatedAt ? h('span', null, '更新于 ', formatTime(env.updatedAt)) : null,
          (env.versionHistory || []).length ? h('span', null, env.versionHistory.length + ' 个历史版本') : null),
        h('div', { className: 'dem-comps' },
          components.length
            ? components.map((c) => h(ComponentRow, { key: c.key, types, c, sec, onOpen, onOpenInApp, check }))
            : h('div', { className: 'dem-comp-row' }, h('span', { className: 'dem-muted' }, '尚无内容，点击「编辑」添加'))),
        confirm ? h(ConfirmRow, { text: '确认删除环境「' + env.name + '」？密码将一并删除。', onConfirm: remove, onCancel: () => setConfirm(false) }) : null,
        h('div', { className: 'dem-envcard-foot' },
          h('div', { className: 'dem-row' },
            h('button', { type: 'button', className: 'dem-btn dem-btn-sm', onClick: onOpenDetail }, h(Icon, { name: 'info' }), '详情'),
            h('button', { type: 'button', className: 'dem-btn dem-btn-sm', onClick: onEdit }, h(Icon, { name: 'edit' }), '编辑'),
            onCheck ? h('button', { type: 'button', className: 'dem-btn dem-btn-sm', disabled: !!checking, title: '测试连通性（从本机发起，仅测网络可达）', onClick: onCheck }, h(Icon, { name: 'pulse' }), checking ? '测试中…' : '测试') : null),
          h('div', { className: 'dem-row' },
            error || sec.error ? h('span', { className: 'dem-inline-error', title: error || sec.error }, error || sec.error) : null,
            h('button', { type: 'button', className: 'dem-iconbtn dem-iconbtn-danger', title: '删除环境', 'aria-label': '删除环境', onClick: () => { setError(''); setConfirm(true); } }, h(Icon, { name: 'trash' })))));
    }

    // ---------------------------------------------------------------------------
    // 详情
    // ---------------------------------------------------------------------------
    /** 详情里的一个组件：web 类 = 地址 + Web 登录 / 后端账号；server 类 = 主机 / 控制台 / 登录命令 + 系统账号 */
    function ComponentDetail({ types, c, sec, onOpen, onOpenInApp, check }) {
      const server = categoryOf(types, c) === 'server';
      const result = check && Array.isArray(check.results) ? check.results.find((r) => r.key === c.key) : undefined;
      const name = h('span', { className: 'dem-comp-name' }, h('span', { className: 'dem-dot ' + dotClass(types, c) }), typeLabel(types, c), c.name ? h('span', { className: 'dem-muted' }, '「' + c.name + '」') : null);
      const keyTag = h('span', { className: 'dem-comp-key' }, c.key);
      const accountProps = (kind) => ({ accounts: sec.accounts, revealed: sec.isRevealed(kind, c.key), loading: sec.loading, onToggle: () => sec.toggle(kind, c.key), onCopy: sec.copy, onCopyUsername: (text) => copyText(text), revealAll: sec.revealAll, labelled: true });
      const urlRow = (url, label, openLabel) => h('div', { className: 'dem-comp-url-row' },
        h('span', { className: 'dem-account-label' }, label || '地址'),
        h('a', { className: 'dem-url', href: url, target: '_blank', rel: 'noopener noreferrer', title: url, onClick: (event) => { event.preventDefault(); onOpen(url); } }, url),
        h('span', { className: 'dem-comp-actions-lg' },
          h('button', { type: 'button', className: 'dem-btn dem-btn-sm dem-btn-primary', onClick: () => onOpen(url) }, h(Icon, { name: 'external' }), openLabel || '打开'),
          h('button', { type: 'button', className: 'dem-btn dem-btn-sm', onClick: () => onOpenInApp(url) }, h(Icon, { name: 'inapp' }), '应用内打开'),
          h(CopyButton, { text: url, title: '复制地址' })));
      const hostRow = (host) => h('div', { className: 'dem-comp-url-row' },
        h('span', { className: 'dem-account-label' }, '所在主机'),
        h('span', { className: 'dem-secret dem-secret-value dem-host', title: host.summary }, host.summary),
        host.service ? h('span', { className: 'dem-muted' }, host.service) : null,
        host.loginCommand ? h('span', { className: 'dem-comp-actions-lg' }, h(CopyButton, { text: host.loginCommand, title: '复制登录命令：' + host.loginCommand })) : null);
      if (!server) {
        return h('div', { className: 'dem-comp' },
          h('div', { className: 'dem-comp-head' }, name, keyTag),
          c.url
            ? urlRow(c.url, '地址')
            : h('div', { className: 'dem-comp-url-row' }, h('span', { className: 'dem-account-label' }, '地址'), h('span', { className: 'dem-comp-missing' }, '未配置地址')),
          h(CheckLine, { result }),
          c.host ? hostRow(c.host) : null,
          h('div', { className: 'dem-account-grid' },
            h(AccountBlock, { key: 'web', title: 'Web 登录', kind: 'web', plane: c.key, data: c.web, ...accountProps('web') }),
            h(AccountBlock, { key: 'backend', title: '后端账号', kind: 'backend', plane: c.key, data: c.backend, ...accountProps('backend') })));
      }
      const host = hostText(c);
      const cmd = serverLoginCommand(c);
      const row = (label, value, extra) => h('div', { className: 'dem-account-row' }, h('span', { className: 'dem-account-label' }, label), value ? h('span', { className: 'dem-secret dem-secret-value' }, value) : h('span', { className: 'dem-muted' }, '—'), extra || null);
      const links = c.links || [];
      return h('div', { className: 'dem-comp' },
        h('div', { className: 'dem-comp-head' }, name, keyTag),
        h('div', { className: 'dem-account-grid' },
          h('div', { className: 'dem-account' },
            row('主机', h('span', { className: 'dem-host' }, host), h(CopyButton, { text: host, title: '复制主机地址' })),
            row('服务', c.service || '')),
          h(AccountBlock, { key: 'server', title: '系统账号', kind: 'server', plane: c.key, data: c.account, ...accountProps('server') })),
        h(CheckLine, { result }),
        cmd ? h('div', { className: 'dem-comp-url-row', style: { marginTop: 12 } },
          h('span', { className: 'dem-account-label' }, '登录命令'),
          h('div', { className: 'dem-cmd dem-grow' }, h('code', null, cmd)),
          h(CopyButton, { text: cmd, title: '复制登录命令' })) : null,
        links.length ? h('div', { className: 'dem-comp-url-row', style: { marginTop: 12 } },
          h('span', { className: 'dem-account-label' }, '运行内容'),
          h('span', { className: 'dem-row dem-grow', style: { flexWrap: 'wrap', gap: 6 } }, links.map((l) => h('span', { key: l.key, className: 'dem-badge dem-badge-tag', title: l.key }, l.typeLabel + (l.name ? '「' + l.name + '」' : ''), h('span', { className: 'dem-id', style: { marginLeft: 6 } }, l.key))))) : null);
    }
    function EnvDetail({ env, types, onBack, onEdit, onDeleted, onOpen, onOpenInApp, check, checking, onCheck, revealPasswords }) {
      const sec = useAccounts(env, revealPasswords);
      const [confirm, setConfirm] = useState(false);
      const [error, setError] = useState('');
      const components = env.components || [];
      const remove = async () => {
        try { await deleteEnv(env.id); if (onDeleted) onDeleted(env.id); }
        catch (e) { setError(e.message || String(e)); setConfirm(false); }
      };
      return h('div', { className: 'dem-detail' },
        h('button', { type: 'button', className: 'dem-back', onClick: onBack }, h(Icon, { name: 'back' }), '返回环境列表'),
        h('div', { className: 'dem-detail-head' },
          h('div', { className: 'dem-detail-title' }, h('h2', null, env.name), h('span', { className: 'dem-badge dem-badge-ver' }, env.version || '—'),
            check || checking ? h(CheckBadge, { check, checking }) : null,
            (env.tags || []).map((tag) => h('span', { key: tag, className: 'dem-badge dem-badge-tag' }, tag))),
          h('div', { className: 'dem-detail-actions' },
            onCheck ? h('button', { type: 'button', className: 'dem-btn', disabled: !!checking, title: '从本机发起测试，仅表示网络可达，不验证账号密码', onClick: onCheck }, h(Icon, { name: 'pulse' }), checking ? '测试中…' : '测试连通性') : null,
            confirm ? null : h('button', { type: 'button', className: 'dem-btn', onClick: onEdit }, h(Icon, { name: 'edit' }), '编辑'),
            confirm ? null : h('button', { type: 'button', className: 'dem-btn dem-btn-danger', onClick: () => setConfirm(true) }, h(Icon, { name: 'trash' }), '删除'))),
        confirm ? h('div', { style: { marginTop: 8 } }, h(ConfirmRow, { text: '确认删除环境「' + env.name + '」？密码将一并删除。', onConfirm: remove, onCancel: () => setConfirm(false) })) : null,
        h('div', { className: 'dem-detail-sub' },
          h('span', { className: 'dem-id' }, env.id),
          env.createdAt ? h('span', null, '创建于 ', formatTime(env.createdAt)) : null,
          env.updatedAt ? h('span', null, '更新于 ', formatTime(env.updatedAt)) : null),
        error ? h('div', { className: 'dem-error', role: 'alert' }, error) : null,
        sec.error ? h('div', { className: 'dem-error', role: 'alert' }, sec.error) : null,
        h('section', { className: 'dem-card' },
          h('h3', { className: 'dem-section-title' }, '环境内容'),
          components.length
            ? components.map((c) => h(ComponentDetail, { key: c.key, types, c, sec, onOpen, onOpenInApp, check }))
            : h('div', { className: 'dem-muted' }, '尚无内容，点击「编辑」添加')),
        h('section', { className: 'dem-card' },
          h('h3', { className: 'dem-section-title' }, '版本历史'),
          h(VersionTimeline, { env })),
        env.note ? h('section', { className: 'dem-card' }, h('h3', { className: 'dem-section-title' }, '备注'), h('p', { className: 'dem-note' }, env.note)) : null);
    }

    // ---------------------------------------------------------------------------
    // 表单
    // ---------------------------------------------------------------------------
    const WEB_FIELDS = ['url', 'webUsername', 'webPassword', 'backendUsername', 'backendPassword', 'hostKey'];
    const SERVER_FIELDS = ['host', 'port', 'service', 'serverUsername', 'serverPassword'];
    const EMPTY_ITEM = { key: '', type: DEFAULT_COMPONENT_TYPE, name: '', url: '', scheme: 'http', hostKey: '', webUsername: '', webPassword: '', backendUsername: '', backendPassword: '', host: '', port: '', service: '', serverUsername: '', serverPassword: '', clearWeb: false, clearBackend: false, clearServer: false, hasWeb: false, hasBackend: false, hasServer: false };
    const EMPTY_FORM = { id: '', name: '', version: '', changeNote: '', tags: '', note: '', components: [] };
    /** 新建一个内容编辑项（key 为临时值，提交时省略 → 由 Host 自动编号） */
    let itemSeq = 0;
    function newItem(type, key) {
      itemSeq += 1;
      return { ...EMPTY_ITEM, key: key || 'new-' + itemSeq, type: type || DEFAULT_COMPONENT_TYPE };
    }
    function componentItem(c, types) {
      const server = categoryOf(types, c) === 'server';
      const item = { ...EMPTY_ITEM, key: c.key, type: c.type, name: c.name || '' };
      if (server) {
        item.host = c.host || '';
        item.port = c.port === undefined || c.port === null ? '' : String(c.port);
        item.service = c.service || '';
        item.serverUsername = c.account && c.account.usernameSource === 'custom' ? c.account.username || '' : '';
        item.hasServer = !!(c.account && c.account.passwordSource === 'custom');
      } else {
        item.url = stripScheme(c.url);
        item.scheme = schemeOf(c.url);
        item.hostKey = c.hostKey || '';
        item.webUsername = c.web && c.web.usernameSource === 'custom' ? c.web.username || '' : '';
        item.backendUsername = c.backend && c.backend.usernameSource === 'custom' ? c.backend.username || '' : '';
        item.hasWeb = !!(c.web && c.web.passwordSource === 'custom');
        item.hasBackend = !!(c.backend && c.backend.passwordSource === 'custom');
      }
      return item;
    }
    function formFromEnv(env, types) {
      return { ...EMPTY_FORM, id: env.id, name: env.name || '', version: env.version || '', changeNote: '', note: env.note || '', tags: (env.tags || []).join(', '), components: (env.components || []).map((c) => componentItem(c, types)) };
    }
    /** 新建环境：默认只带一个「主机」内容（主机类别类型不存在 / 没有任何类型时为空），可改为其他类型或继续添加 */
    function newForm(types) {
      const list = types === undefined || types === null ? BUILTIN_TYPES : types;
      const hostType = list.find((t) => t.key === DEFAULT_COMPONENT_TYPE) || list.find((t) => t.category === 'server');
      return { ...EMPTY_FORM, components: hostType ? [newItem(hostType.key)] : [] };
    }
    /** 表单 → 保存输入。用户名：空 = 使用默认；密码：填写 = 设置，留空 = 保持，勾选「恢复默认」= 清除自设值 */
    function buildInput(form, types, isNew) {
      const opt = (v) => (isNew ? v || undefined : v);
      const input = {
        id: form.id.trim().toLowerCase(), name: form.name.trim(), version: form.version.trim(),
        note: opt(form.note.trim()),
        tags: form.tags.split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean),
      };
      input.components = (form.components || []).map((item) => {
        const server = categoryOf(types, item) === 'server';
        const c = compact({ key: isNew || item.key.startsWith('new-') ? undefined : item.key, type: item.type, name: opt((item.name || '').trim()) });
        if (server) {
          c.host = (item.host || '').trim();
          const port = (item.port || '').trim();
          c.port = port ? Number(port) : isNew ? undefined : '';
          c.service = opt((item.service || '').trim());
          c.serverUsername = opt((item.serverUsername || '').trim());
          if (item.serverPassword) c.serverPassword = item.serverPassword;
          else if (!isNew && item.clearServer) c.serverPassword = '';
        } else {
          c.url = opt(webUrlOf(item));
          c.hostKey = isNew ? (item.hostKey || undefined) : (item.hostKey || '');
          c.webUsername = opt((item.webUsername || '').trim());
          c.backendUsername = opt((item.backendUsername || '').trim());
          if (item.webPassword) c.webPassword = item.webPassword;
          else if (!isNew && item.clearWeb) c.webPassword = '';
          if (item.backendPassword) c.backendPassword = item.backendPassword;
          else if (!isNew && item.clearBackend) c.backendPassword = '';
        }
        return compact(c);
      });
      if (!isNew) input.changeNote = form.changeNote.trim();
      return input;
    }
    /** 类型的必填配置（缺少配置时按内置默认值） */
    function requiredOf(types, typeKey, category) {
      const def = typeDef(types, typeKey);
      if (def && def.required && typeof def.required === 'object') return def.required;
      return DEFAULT_REQUIRED[category || (def ? def.category : 'web')] || {};
    }
    /** 一个内容的字段组（按类型类别渲染；必填标记来自类型配置） */
    function ComponentFields({ types, item, setItem, isNew, placeholder, hosts }) {
      const settings = placeholder || DEFAULT_SETTINGS;
      const server = categoryOf(types, item) === 'server';
      const req = requiredOf(types, item.type, server ? 'server' : 'web');
      const backendFallback = !!settings.hasDefaultBackendPassword;
      const need = (flag) => !!flag;
      const rows = [];
      const k = (suffix) => item.key + '-' + suffix;
      if (!server) {
        rows.push(h(Field, { key: k('url'), label: '地址', required: need(req.url), hint: req.url ? 'IP:端口 / 域名自动按所选协议打开；SSH 连接请用「主机」' : '可选' },
          h('div', { className: 'dem-url-field' },
            h('select', { className: 'dem-input dem-scheme', value: item.scheme || 'http', onChange: setItem('scheme'), 'aria-label': '协议' },
              h('option', { value: 'http' }, 'http://'),
              h('option', { value: 'https' }, 'https://')),
            h('input', { className: 'dem-input dem-url-text', type: 'text', value: item.url, onChange: setItem('url'), placeholder: '1.1.1.1:31943 或 app.example.com', required: need(req.url), spellCheck: false }))));
        rows.push(h(Field, { key: k('host'), label: '所在主机', hint: '该 Web 应用的后端所在机器（本环境中的主机内容）' },
          h('select', { className: 'dem-input', value: item.hostKey || '', onChange: setItem('hostKey'), 'aria-label': '所在主机' },
            h('option', { value: '' }, '不关联'),
            (hosts || []).map((option) => h('option', { key: option.value, value: option.value }, option.label)))));
        rows.push(h(Field, { key: k('wu'), label: 'Web 账号', hint: '默认 ' + settings.webUsername },
          h('input', { className: 'dem-input', value: item.webUsername, onChange: setItem('webUsername'), placeholder: settings.webUsername, autoComplete: 'off', spellCheck: false })));
        rows.push(h(Field, { key: k('wp'), label: 'Web 密码', required: need(req.webPassword) && !(item.hasWeb && !isNew), hint: isNew ? (req.webPassword ? undefined : '可选') : (item.hasWeb ? '已设置，留空保持不变' : (req.webPassword ? undefined : '可选')) },
          h('input', { className: 'dem-input', type: 'password', value: item.webPassword, onChange: setItem('webPassword'), placeholder: isNew ? (req.webPassword ? '必填' : '可选') : '留空保持不变', required: need(req.webPassword) && !(item.hasWeb && !isNew), autoComplete: 'new-password' }),
          !isNew && item.hasWeb ? h('label', { className: 'dem-check-option' }, h('input', { type: 'checkbox', checked: !!item.clearWeb, disabled: !!item.webPassword, onChange: setItem('clearWeb') }), '清除自设密码') : null));
        rows.push(h(Field, { key: k('bu'), label: '后端账号', hint: '默认 ' + settings.backendUsername },
          h('input', { className: 'dem-input', value: item.backendUsername, onChange: setItem('backendUsername'), placeholder: settings.backendUsername, autoComplete: 'off', spellCheck: false })));
        rows.push(h(Field, { key: k('bp'), label: '后端密码', required: need(req.backendPassword) && !backendFallback && !(item.hasBackend && !isNew), hint: isNew ? (backendFallback ? '留空则使用默认后端密码' : undefined) : '留空保持不变' },
          h('input', { className: 'dem-input', type: 'password', value: item.backendPassword, onChange: setItem('backendPassword'), placeholder: isNew ? (backendFallback ? '留空则使用默认后端密码' : '必填') : '留空保持不变', required: need(req.backendPassword) && !backendFallback && !(item.hasBackend && !isNew), autoComplete: 'new-password' }),
          !isNew && item.hasBackend ? h('label', { className: 'dem-check-option' }, h('input', { type: 'checkbox', checked: !!item.clearBackend, disabled: !!item.backendPassword, onChange: setItem('clearBackend') }), '清除自设密码，恢复默认') : null));
      } else {
        rows.push(h(Field, { key: k('host'), label: '主机地址', required: true, hint: 'IP 或域名，可带端口' },
          h('input', { className: 'dem-input', value: item.host, onChange: setItem('host'), placeholder: '192.168.1.53 / dns.internal.example.com', required: true, spellCheck: false })));
        rows.push(h(Field, { key: k('port'), label: '端口', required: need(req.port), hint: req.port ? undefined : 'SSH 默认 22，可省略' },
          h('input', { className: 'dem-input', value: item.port, onChange: setItem('port', (v) => v.replace(/[^\d]/g, '')), placeholder: '例如 22', inputMode: 'numeric', required: need(req.port) })));
        rows.push(h(Field, { key: k('user'), label: '系统账号', hint: '默认 ' + settings.serverUsername },
          h('input', { className: 'dem-input', value: item.serverUsername, onChange: setItem('serverUsername'), placeholder: settings.serverUsername, autoComplete: 'off', spellCheck: false })));
        rows.push(h(Field, { key: k('pass'), label: '密码', required: need(req.serverPassword) && !settings.hasDefaultServerPassword && !(item.hasServer && !isNew), hint: isNew ? (settings.hasDefaultServerPassword ? '留空则使用默认主机密码' : (req.serverPassword ? undefined : '可选')) : '留空保持不变' },
          h('input', { className: 'dem-input', type: 'password', value: item.serverPassword, onChange: setItem('serverPassword'), placeholder: isNew ? (settings.hasDefaultServerPassword ? '留空则使用默认主机密码' : (req.serverPassword ? '必填' : '可选')) : '留空保持不变', required: need(req.serverPassword) && !settings.hasDefaultServerPassword && !(item.hasServer && !isNew), autoComplete: 'new-password' }),
          !isNew && item.hasServer ? h('label', { className: 'dem-check-option' }, h('input', { type: 'checkbox', checked: !!item.clearServer, disabled: !!item.serverPassword, onChange: setItem('clearServer') }), '清除自设密码，恢复默认') : null));
        rows.push(h(Field, { key: k('service'), label: '服务说明', required: need(req.service), span: 2 },
          h('input', { className: 'dem-input', value: item.service, onChange: setItem('service'), placeholder: '例如 DNS / DHCP', required: need(req.service) })));
      }
      return rows;
    }
    function EnvForm({ initial, settings, types: typeList, onSaved, onCancel }) {
      const types = typeList === undefined || typeList === null ? BUILTIN_TYPES : typeList;
      const noTypes = !types.length;
      const isNew = !initial;
      const [form, setForm] = useState(() => (initial ? formFromEnv(initial, types) : newForm(types)));
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState('');
      const [addType, setAddType] = useState(defaultType(types));
      const set = (key, map) => (event) => {
        const target = event.target;
        const value = target.type === 'checkbox' ? target.checked : target.value;
        setForm((cur) => ({ ...cur, [key]: map ? map(value) : value }));
      };
      const updateItem = (index, patch) => setForm((cur) => ({ ...cur, components: cur.components.map((item, i) => (i === index ? { ...item, ...patch } : item)) }));
      const setItem = (index) => (key, map) => (event) => {
        const target = event.target;
        const value = target.type === 'checkbox' ? target.checked : target.value;
        updateItem(index, { [key]: map ? map(value) : value });
      };
      const changeType = (index) => (event) => {
        const type = event.target.value;
        const server = categoryOf(types, { type }) === 'server';
        const patch = { type };
        // 跨类别切换时清空另一类别的字段（Host 端也会这样做）；同类别切换（如管理面 → 业务面）保留已填内容
        if (server !== categoryOf(types, form.components[index])) {
          for (const f of server ? WEB_FIELDS : SERVER_FIELDS) patch[f] = '';
          if (!server) patch.scheme = 'http';
          patch.clearWeb = false; patch.clearBackend = false; patch.clearServer = false;
        }
        updateItem(index, patch);
      };
      const removeItem = (index) => () => setForm((cur) => ({ ...cur, components: cur.components.filter((_, i) => i !== index) }));
      const addItem = () => setForm((cur) => ({ ...cur, components: [...cur.components, newItem(addType)] }));
      const submit = async (event) => {
        event.preventDefault();
        if (busy) return;
        setBusy(true); setError('');
        try {
          const result = await saveEnv(buildInput(form, types, isNew), !isNew);
          if (onSaved) await onSaved(result.env, result.created);
        } catch (e) {
          setError(e.message || String(e));
        } finally { setBusy(false); }
      };
      const placeholder = { ...DEFAULT_SETTINGS, ...(settings || {}) };
      const editors = (form.components || []).map((item, index) => {
        const server = categoryOf(types, item) === 'server';
        const setItemProps = setItem(index);
        // 可关联的主机 = 本环境中 server 类别的内容；已保存的用 key，新建的用提交序号（#n，Host 端按序号解析）
        const hostOptions = form.components
          .map((other, j) => ({ other, j }))
          .filter(({ other, j }) => j !== index && categoryOf(types, other) === 'server')
          .map(({ other, j }) => ({ value: other.key.startsWith('new-') ? '#' + (j + 1) : other.key, label: typeLabel(types, other) + (other.name ? '「' + other.name + '」' : '') + '  ' + (hostText(other) || '（未填主机）') }));
        return h('div', { key: item.key, className: 'dem-comp-editor' },
          h('div', { className: 'dem-comp-editor-head' },
            h('span', { className: 'dem-dot ' + (DOT_CLASS[item.type] || (server ? 'dem-dot-server' : 'dem-dot-business')) }),
            h('select', { className: 'dem-input', value: item.type, onChange: changeType(index), 'aria-label': '内容类型' }, types.map((t) => h('option', { key: t.key, value: t.key }, t.label))),
            h('input', { className: 'dem-input dem-comp-editor-alias', value: item.name, onChange: setItemProps('name'), placeholder: '别名（可选），例如 华东业务面', autoComplete: 'off', spellCheck: false }),
            h('button', { type: 'button', className: 'dem-iconbtn dem-iconbtn-danger', title: '删除此内容', 'aria-label': '删除此内容', onClick: removeItem(index) }, h(Icon, { name: 'trash' }))),
          h('div', { className: 'dem-form-grid' }, ComponentFields({ types, item, setItem: setItemProps, isNew, placeholder, hosts: hostOptions })));
      });
      return h('form', { className: 'dem-card', onSubmit: submit, autoComplete: 'off' },
        h('h3', { className: 'dem-section-title' }, isNew ? '新建环境' : '编辑环境'),
        error ? h('div', { className: 'dem-error', role: 'alert' }, error) : null,
        h('div', { className: 'dem-form-grid' },
          h('div', { className: 'dem-form-section' }, '基本信息'),
          h(Field, { label: '环境标识', hint: isNew ? '小写字母、数字、连字符，保存后不可修改' : undefined, required: isNew },
            h('input', { className: 'dem-input', value: form.id, onChange: set('id', (v) => v.toLowerCase()), placeholder: isNew ? '例如 dev、test、prod、dns' : '', required: isNew, disabled: !isNew, spellCheck: false })),
          h(Field, { label: '环境名称', required: true },
            h('input', { className: 'dem-input', value: form.name, onChange: set('name'), placeholder: '例如 开发环境 / DNS 服务器', required: true })),
          h(Field, { label: '当前版本', hint: isNew ? undefined : '修改版本号可填写变更说明' },
            h('input', { className: 'dem-input', value: form.version, onChange: set('version'), placeholder: '例如 v1.2.0' })),
          isNew ? null : h(Field, { label: '版本变更说明', hint: form.version !== (initial.version || '') ? '版本号已变化，将记入历史' : '仅在版本号变化时记录' },
            h('input', { className: 'dem-input', value: form.changeNote, onChange: set('changeNote'), placeholder: '例如 升级到 2.3 发行版' })),
          h(Field, { label: '标签', hint: '逗号分隔；「名:值」形式的标签可用于筛选' },
            h('input', { className: 'dem-input', value: form.tags, onChange: set('tags'), placeholder: '例如 生产, 华东, 环境:开发, 项目:A' })),
          h(Field, { label: '备注' },
            h('textarea', { className: 'dem-input', value: form.note, onChange: set('note'), placeholder: '部署信息、联系人、注意事项等', rows: 2 })),
          h('div', { className: 'dem-form-section' }, '环境内容'),
          ...editors,
          noTypes
            ? h('div', { className: 'dem-hint' }, '暂无可用类型：请先在「类型管理」中添加类型（内置的「主机」被删除后可在此恢复）。')
            : h('div', { className: 'dem-add' },
              h('select', { className: 'dem-input', value: addType, onChange: (e) => setAddType(e.target.value), 'aria-label': '要添加的内容类型' }, types.map((t) => h('option', { key: t.key, value: t.key }, t.label))),
              h('button', { type: 'button', className: 'dem-btn', onClick: addItem }, h(Icon, { name: 'plus' }), '添加内容'))),
        h('div', { className: 'dem-form-actions' },
          h('button', { type: 'button', className: 'dem-btn', disabled: busy, onClick: onCancel }, '取消'),
          h('button', { type: 'submit', className: 'dem-btn dem-btn-primary', disabled: busy }, busy ? '保存中…' : isNew ? '创建环境' : '保存修改')));
    }

    // ---------------------------------------------------------------------------
    // 默认账号设置弹窗
    // ---------------------------------------------------------------------------
    function SettingsDialog({ settings, onClose, onSaved }) {
      const [form, setForm] = useState({ webUsername: settings.webUsername, backendUsername: settings.backendUsername, backendPassword: '', serverUsername: settings.serverUsername || DEFAULT_SETTINGS.serverUsername, serverPassword: '', clearDefault: false, clearServerDefault: false });
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState('');
      useEffect(() => {
        const onKey = (e) => { if (e.key === 'Escape' && !busy) onClose(); };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
      }, [busy, onClose]);
      const set = (key) => (event) => setForm((cur) => ({ ...cur, [key]: event.target.type === 'checkbox' ? event.target.checked : event.target.value }));
      const submit = async (event) => {
        event.preventDefault();
        if (busy) return;
        setBusy(true); setError('');
        try {
          const input = { webUsername: form.webUsername.trim(), backendUsername: form.backendUsername.trim(), serverUsername: form.serverUsername.trim() };
          if (form.backendPassword) input.backendPassword = form.backendPassword;
          else if (form.clearDefault) input.backendPassword = '';
          if (form.serverPassword) input.serverPassword = form.serverPassword;
          else if (form.clearServerDefault) input.serverPassword = '';
          const next = await saveSettings(input);
          if (onSaved) await onSaved(next);
          onClose();
        } catch (e) { setError(e.message || String(e)); }
        finally { setBusy(false); }
      };
      return h('div', { className: 'dem-dialog-backdrop', onClick: (e) => { if (e.target === e.currentTarget && !busy) onClose(); } },
        h('form', { className: 'dem-dialog', onSubmit: submit, autoComplete: 'off', role: 'dialog', 'aria-label': '默认账号' },
          h('div', { className: 'dem-dialog-head' },
            h('span', { className: 'dem-dialog-title' }, '默认账号'),
            h('button', { type: 'button', className: 'dem-iconbtn', title: '关闭', 'aria-label': '关闭', disabled: busy, onClick: onClose }, h(Icon, { name: 'close' }))),
          error ? h('div', { className: 'dem-error', role: 'alert' }, error) : null,
          h('div', { className: 'dem-form-grid' },
            h('div', { className: 'dem-form-section' }, '管理面 / 业务面 / 租户面'),
            h(Field, { label: '默认 Web 账号', hint: '留空恢复 admin' },
              h('input', { className: 'dem-input', value: form.webUsername, onChange: set('webUsername'), placeholder: DEFAULT_SETTINGS.webUsername, autoComplete: 'off', spellCheck: false })),
            h(Field, { label: '默认后端账号', hint: '留空恢复 sopuser' },
              h('input', { className: 'dem-input', value: form.backendUsername, onChange: set('backendUsername'), placeholder: DEFAULT_SETTINGS.backendUsername, autoComplete: 'off', spellCheck: false })),
            h(Field, { label: '默认后端密码', hint: settings.hasDefaultBackendPassword ? '已设置；留空保持不变' : '未设置；后端密码需在各个 Web 应用中单独填写', span: true },
              h('input', { className: 'dem-input', type: 'password', value: form.backendPassword, onChange: set('backendPassword'), placeholder: settings.hasDefaultBackendPassword ? '留空保持不变' : '可选', autoComplete: 'new-password' }),
              settings.hasDefaultBackendPassword ? h('label', { className: 'dem-check-option' }, h('input', { type: 'checkbox', checked: form.clearDefault, disabled: !!form.backendPassword, onChange: set('clearDefault') }), '清除默认后端密码') : null),
            h('div', { className: 'dem-form-section' }, '主机'),
            h(Field, { label: '默认主机账号', hint: '留空恢复 root' },
              h('input', { className: 'dem-input', value: form.serverUsername, onChange: set('serverUsername'), placeholder: DEFAULT_SETTINGS.serverUsername, autoComplete: 'off', spellCheck: false })),
            h(Field, { label: '默认主机密码', hint: settings.hasDefaultServerPassword ? '已设置；留空保持不变' : '未设置；主机密码留空即为未设置', span: true },
              h('input', { className: 'dem-input', type: 'password', value: form.serverPassword, onChange: set('serverPassword'), placeholder: settings.hasDefaultServerPassword ? '留空保持不变' : '可选', autoComplete: 'new-password' }),
              settings.hasDefaultServerPassword ? h('label', { className: 'dem-check-option' }, h('input', { type: 'checkbox', checked: form.clearServerDefault, disabled: !!form.serverPassword, onChange: set('clearServerDefault') }), '清除默认主机密码') : null)),
          h('div', { className: 'dem-hint' }, '未单独设置账号的环境内容使用以上默认值；各内容仍可在编辑时覆盖。'),
          h('div', { className: 'dem-form-actions' },
            h('button', { type: 'button', className: 'dem-btn', disabled: busy, onClick: onClose }, '取消'),
            h('button', { type: 'submit', className: 'dem-btn dem-btn-primary', disabled: busy }, busy ? '保存中…' : '保存'))));
    }

    // ---------------------------------------------------------------------------
    // 整页 / 右侧栏面板 / 标题栏按钮
    // ---------------------------------------------------------------------------
    function SearchBox({ value, onChange, placeholder }) {
      return h('div', { className: 'dem-search' },
        h('span', { className: 'dem-search-icon' }, h(Icon, { name: 'search' })),
        h('input', { className: 'dem-input', value, onChange: (e) => onChange(e.target.value), placeholder, 'aria-label': placeholder }),
        value
          ? h('button', { type: 'button', className: 'dem-iconbtn dem-search-clear', title: '清空搜索', 'aria-label': '清空搜索', onClick: () => onChange('') }, h(Icon, { name: 'close', size: 12 }))
          : null);
    }
    function matches(env, query, types) {
      if (!query) return true;
      const parts = [env.id, env.name, env.version, env.note].concat(env.tags || []);
      for (const c of env.components || []) {
        parts.push(c.name, c.typeLabel, c.url, c.hostKey,
          c.category === 'server' ? [c.host, c.port, c.service] : [c.host && c.host.summary, c.host && c.host.service],
          c.web && c.web.username, c.backend && c.backend.username, c.account && c.account.username);
      }
      const haystack = parts.filter(Boolean).join('\n').toLowerCase();
      return query.toLowerCase().split(/\s+/).filter(Boolean).every((word) => haystack.includes(word));
    }
    // ---------------------------------------------------------------------------
    // 类型管理弹窗：新增 / 修改 / 删除环境内容类型，配置每个类型的必填项
    // ---------------------------------------------------------------------------
    const emptyTypeForm = () => ({ key: '', label: '', category: 'web', required: { ...DEFAULT_REQUIRED.web } });
    const requiredLabels = (t) => (TYPE_FIELDS[t.category] || [])
      .filter((field) => (t.required || DEFAULT_REQUIRED[t.category] || {})[field])
      .map((field) => FIELD_LABELS[field]).join('、') || '无';
    function TypesDialog({ types, deleted, onClose, onSaved }) {
      const [editing, setEditing] = useState(null); // null | 'new' | 已有类型 key
      const [form, setForm] = useState(emptyTypeForm);
      const [confirmKey, setConfirmKey] = useState(null);
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState('');
      useEffect(() => {
        const onKey = (event) => { if (event.key === 'Escape') onClose(); };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
      }, [onClose]);
      const startNew = () => { setForm(emptyTypeForm()); setEditing('new'); setError(''); };
      const startEdit = (t) => () => { setForm({ key: t.key, label: t.label, category: t.category, required: { ...DEFAULT_REQUIRED[t.category], ...(t.required || {}) } }); setEditing(t.key); setError(''); };
      const set = (key) => (event) => setForm((cur) => ({ ...cur, [key]: event.target.value }));
      const setCategory = (event) => { const category = event.target.value; setForm((cur) => ({ ...cur, category, required: { ...DEFAULT_REQUIRED[category] } })); };
      const toggle = (field) => (event) => setForm((cur) => ({ ...cur, required: { ...cur.required, [field]: event.target.checked } }));
      const submit = async (event) => {
        event.preventDefault();
        if (busy) return;
        setBusy(true); setError('');
        try {
          const body = { label: form.label.trim(), required: form.required };
          if (editing === 'new') body.category = form.category;
          const next = await saveType(form.key.trim(), body);
          if (onSaved) await onSaved(next);
          setEditing(null);
        } catch (e) { setError(e.message || String(e)); } finally { setBusy(false); }
      };
      const remove = (t) => async () => {
        if (confirmKey !== t.key) { setConfirmKey(t.key); return; }
        setBusy(true); setError('');
        try { const next = await deleteType(t.key); if (onSaved) await onSaved(next); setConfirmKey(null); }
        catch (e) { setError(e.message || String(e)); setConfirmKey(null); } finally { setBusy(false); }
      };
      const list = types || BUILTIN_TYPES;
      const restore = (t) => async () => {
        setBusy(true); setError('');
        try { const next = await restoreType(t.key); if (onSaved) await onSaved(next); }
        catch (e) { setError(e.message || String(e)); } finally { setBusy(false); }
      };
      const backdrop = (children) => h('div', { className: 'dem-dialog-backdrop', onClick: (e) => { if (e.target === e.currentTarget) onClose(); } },
        h('div', { className: 'dem-dialog dem-dialog-types', role: 'dialog', 'aria-label': '类型管理' }, children));
      if (editing) {
        const isNewType = editing === 'new';
        return backdrop([
          h('div', { key: 'head', className: 'dem-dialog-head' }, h('div', { className: 'dem-dialog-title' }, isNewType ? '新增类型' : '修改类型'),
            h('button', { type: 'button', className: 'dem-iconbtn', title: '返回列表', 'aria-label': '返回列表', onClick: () => setEditing(null) }, h(Icon, { name: 'close' }))),
          error ? h('div', { key: 'error', className: 'dem-error', role: 'alert' }, error) : null,
          h('form', { key: 'form', className: 'dem-type-editor', onSubmit: submit },
            h('div', { className: 'dem-form-grid' },
              h(Field, { label: '类型名称', required: true }, h('input', { className: 'dem-input', value: form.label, onChange: set('label'), placeholder: '例如 堡垒机、数据库', required: true })),
              h(Field, { label: '标识', required: true, hint: isNewType ? '小写字母、数字、连字符，创建后不可修改' : '创建后不可修改' },
                h('input', { className: 'dem-input', value: form.key, onChange: isNewType ? set('key') : () => {}, placeholder: '例如 bastion', required: true, disabled: !isNewType, spellCheck: false })),
              h(Field, { label: '类别', required: true, hint: isNewType ? 'Web 应用 / 系统：地址 + Web / 后端账号；主机：IP / 域名 + 系统账号' : '创建后不可修改' },
                h('select', { className: 'dem-input', value: form.category, onChange: setCategory, disabled: !isNewType }, h('option', { value: 'web' }, 'Web 应用 / 系统'), h('option', { value: 'server' }, '主机'))),
              h(Field, { label: '必填项', span: true, hint: '密码：必须设置（默认密码也算）；账号：必须显式填写（默认账号不算）' },
                h('div', { className: 'dem-checks' }, TYPE_FIELDS[form.category].map((field) => h('label', { key: field, className: 'dem-check-option' },
                  h('input', { type: 'checkbox', checked: field === 'host' ? true : !!form.required[field], disabled: field === 'host', onChange: toggle(field) }),
                  FIELD_LABELS[field], field === 'host' ? '（固定）' : null))))),
            h('div', { className: 'dem-form-actions' },
              h('button', { type: 'button', className: 'dem-btn', disabled: busy, onClick: () => setEditing(null) }, '返回列表'),
              h('button', { type: 'submit', className: 'dem-btn dem-btn-primary', disabled: busy }, busy ? '保存中…' : isNewType ? '创建类型' : '保存修改'))),
        ]);
      }
      return backdrop([
        h('div', { key: 'head', className: 'dem-dialog-head' }, h('div', { className: 'dem-dialog-title' }, '环境内容类型'),
          h('button', { type: 'button', className: 'dem-iconbtn', title: '关闭', 'aria-label': '关闭', onClick: onClose }, h(Icon, { name: 'close' }))),
        h('div', { key: 'sub', className: 'dem-muted', style: { fontSize: 12, marginBottom: 10 } }, '类型决定环境内容有哪些字段以及哪些必填。内置类型只有「主机」；任何类型都可以删除（仍被环境使用时不能删除），删除的内置类型可在下方恢复。'),
        error ? h('div', { key: 'error', className: 'dem-error', role: 'alert' }, error) : null,
        h('div', { key: 'list', className: 'dem-type-list' }, list.map((t) => h('div', { key: t.key, className: 'dem-type-row' },
          h('span', { className: 'dem-dot ' + (DOT_CLASS[t.key] || (t.category === 'server' ? 'dem-dot-server' : 'dem-dot-business')) }),
          h('div', { className: 'dem-type-main' },
            h('div', { className: 'dem-type-name' }, t.label, t.builtin ? h('span', { className: 'dem-badge dem-badge-muted' }, '内置') : null, h('span', { className: 'dem-id' }, t.key)),
            h('div', { className: 'dem-type-flags' }, CATEGORY_LABELS[t.category] || t.category, ' · 必填：', requiredLabels(t))),
          h('div', { className: 'dem-type-actions' },
            h('button', { type: 'button', className: 'dem-btn dem-btn-sm', onClick: startEdit(t) }, '编辑'),
            confirmKey === t.key
              ? [h('button', { key: 'yes', type: 'button', className: 'dem-btn dem-btn-sm dem-btn-danger', disabled: busy, onClick: remove(t) }, '确认删除'),
                h('button', { key: 'no', type: 'button', className: 'dem-btn dem-btn-sm', onClick: () => setConfirmKey(null) }, '取消')]
              : h('button', { type: 'button', className: 'dem-iconbtn dem-iconbtn-danger', title: '删除此类型', 'aria-label': '删除此类型', onClick: remove(t) }, h(Icon, { name: 'trash' })))))),
        deleted && deleted.length
          ? [h('div', { key: 'del-title', className: 'dem-section-title' }, '已删除的内置类型'),
            h('div', { key: 'deleted', className: 'dem-type-list dem-type-list-deleted' }, deleted.map((t) => h('div', { key: t.key, className: 'dem-type-row dem-type-row-deleted' },
              h('span', { className: 'dem-dot dem-dot-server' }),
              h('div', { className: 'dem-type-main' },
                h('div', { className: 'dem-type-name' }, t.label, h('span', { className: 'dem-badge dem-badge-muted' }, '内置'), h('span', { className: 'dem-id' }, t.key)),
                h('div', { className: 'dem-type-flags' }, CATEGORY_LABELS[t.category] || t.category)),
              h('div', { className: 'dem-type-actions' },
                h('button', { type: 'button', className: 'dem-btn dem-btn-sm', disabled: busy, onClick: restore(t) }, '恢复')))))]
          : null,
        h('div', { key: 'foot', className: 'dem-form-actions' }, h('button', { type: 'button', className: 'dem-btn dem-btn-primary', onClick: startNew }, h(Icon, { name: 'plus' }), '新增类型')),
      ]);
    }
    /** 写成「名:值」的标签（冒号可全角）是筛选维度，例如 环境:开发、项目:A；其他标签只展示 */
    function parseTag(tag) {
      const m = typeof tag === 'string' ? tag.match(/^([^:：]+)[:：](.+)$/) : null;
      if (!m) return null;
      const name = m[1].trim();
      const value = m[2].trim();
      return name && value ? { name, value } : null;
    }
    function hasTag(env, name, value) {
      return (env.tags || []).some((raw) => { const d = parseTag(raw); return !!d && d.name === name && d.value === value; });
    }
    /** 所有环境的筛选维度：[{ name, values: [{ value, count }] }]，按名称 / 取值排序（中文） */
    function tagDimensions(envs) {
      const by = new Map();
      for (const env of envs) {
        const seen = new Set();
        for (const raw of env.tags || []) {
          const d = parseTag(raw);
          if (!d) continue;
          const id = d.name + '\u0000' + d.value;
          if (seen.has(id)) continue;
          seen.add(id);
          const values = by.get(d.name) || new Map();
          values.set(d.value, (values.get(d.value) || 0) + 1);
          by.set(d.name, values);
        }
      }
      const zh = (a, b) => a.localeCompare(b, 'zh-CN');
      return Array.from(by, ([name, values]) => ({ name, values: Array.from(values, ([value, count]) => ({ value, count })).sort((a, b) => zh(a.value, b.value)) })).sort((a, b) => zh(a.name, b.name));
    }
    /** 逐级筛选：path 是按选择顺序记录的步骤 [{ name, value }]（每个名称最多一步），各步骤同时生效 */
    const matchPath = (env, path) => (path || []).every((step) => hasTag(env, step.name, step.value));
    /** 筛选的选项：每个条件（维度）都列出；取值与数量只在「其他已选条件」筛出的环境范围内统计，因此可以直接切换取值；total 是该条件在全部环境中的取值数量，用来决定排列顺序 */
    function facetOptions(envs, path) {
      const steps = path || [];
      const facets = [];
      for (const dim of tagDimensions(envs)) {
        const others = steps.filter((step) => step.name !== dim.name);
        const own = steps.filter((step) => step.name === dim.name);
        // 其他条件筛不出环境时，退回只按本条件统计，保证已选中的取值仍然显示
        let scoped = tagDimensions(envs.filter((env) => matchPath(env, others))).find((d) => d.name === dim.name);
        if (!scoped && own.length) scoped = tagDimensions(envs.filter((env) => matchPath(env, own))).find((d) => d.name === dim.name);
        if (scoped && scoped.values.length) facets.push({ ...scoped, total: dim.values.length });
      }
      return facets;
    }
    const stepActive = (path, name, value) => (path || []).some((step) => step.name === name && step.value === value);
    /** 追加一步；同名维度已在路径中时原地替换取值 */
    function applyStep(path, name, value) {
      const steps = (path || []).map((step) => ({ name: step.name, value: step.value }));
      const index = steps.findIndex((step) => step.name === name);
      if (index === -1) steps.push({ name, value }); else steps[index] = { name, value };
      return steps;
    }
    const removeStep = (path, name) => (path || []).filter((step) => step.name !== name);
    /** 收起时直接显示的筛选条件数量 */
    const MAX_FILTER_ROWS = 3;
    /** 标签筛选：每个条件一行（名称 + 取值按钮），按取值数量从多到少排列；默认只显示前 MAX_FILTER_ROWS 个条件，其余点「展开」；已选中的条件始终显示 */
    function FilterBar({ options, path, onPick, onClear, expanded, onToggle }) {
      const zh = (a, b) => a.localeCompare(b, 'zh-CN');
      const ordered = options.slice().sort((a, b) => (b.total || 0) - (a.total || 0) || zh(a.name, b.name));
      const isActive = (dim) => (path || []).some((step) => step.name === dim.name);
      // 收起时显示取值最多的前 MAX_FILTER_ROWS 个条件；排在前三之外但已选中的条件顶替末位，保证生效中的筛选始终可见
      const extra = ordered.filter((dim, index) => index >= MAX_FILTER_ROWS && isActive(dim));
      const visible = expanded ? ordered : ordered.filter((dim, index) => index < MAX_FILTER_ROWS - extra.length || isActive(dim));
      const hidden = ordered.length - visible.length;
      const filtered = (path || []).length > 0;
      const collapsible = ordered.length > MAX_FILTER_ROWS;
      return h('div', { className: 'dem-filters', role: 'group', 'aria-label': '按标签筛选' },
        visible.map((dim) => h('div', { key: dim.name, className: 'dem-filter-row', role: 'group', 'aria-label': dim.name },
          h('span', { className: 'dem-filter-label', title: dim.name }, dim.name),
          h('div', { className: 'dem-filter-values' }, dim.values.map((v) => {
            const on = stepActive(path, dim.name, v.value);
            return h('button', { key: v.value, type: 'button', className: 'dem-chip' + (on ? ' dem-chip-on' : ''), 'aria-pressed': on ? 'true' : 'false', title: v.count + ' 个环境', onClick: () => onPick(dim.name, v.value) }, v.value);
          })))),
        filtered || collapsible ? h('div', { className: 'dem-filter-foot' },
          filtered ? h('button', { type: 'button', className: 'dem-filter-clear', onClick: onClear }, '清除筛选') : null,
          collapsible ? h('button', { type: 'button', className: 'dem-filter-more', 'aria-expanded': expanded ? 'true' : 'false', onClick: onToggle },
            expanded ? '收起' : hidden > 0 ? '展开 ' + hidden + ' 个条件' : '展开', h(Icon, { name: 'chevron', size: 14, className: 'dem-chevron' + (expanded ? ' dem-chevron-open' : '') })) : null)
          : null);
    }
    function EnvPageBody({ ctx, embedded }) {
      const [envs, setEnvs] = useState([]);
      const [settings, setSettings] = useState(DEFAULT_SETTINGS);
      const [types, setTypes] = useState(BUILTIN_TYPES);
      const [loading, setLoading] = useState(true);
      const [error, setError] = useState('');
      const [query, setQuery] = useState('');
      const [path, setPath] = useState([]); // 标签筛选：[{ name, value }]，每个名称最多一步
      const [filtersExpanded, setFiltersExpanded] = useState(false); // 取值最多的三个条件之外的筛选条件是否展开
      const [view, setView] = useState({ kind: 'list' });
      const [showSettings, setShowSettings] = useState(false);
      const [showTypes, setShowTypes] = useState(false);
      const [deletedTypes, setDeletedTypes] = useState([]);
      const [checks, setChecks] = useState({}); // 环境 id → 最近一次连通性结果（仅保存在页面内存中）
      const [checking, setChecking] = useState({}); // 环境 id → 正在测试；__all = 正在测试全部
      const applyList = useCallback((result) => { setEnvs(result.envs); setSettings(result.settings); if (result.types) setTypes(result.types); if (result.deleted) setDeletedTypes(result.deleted); }, []);
      const reload = useCallback(async () => {
        setLoading(true);
        try { applyList(await fetchEnvs()); setError(''); }
        catch (e) { setError(e.message || String(e)); }
        finally { setLoading(false); }
      }, [applyList]);
      const runCheck = useCallback(async (id) => {
        const targets = id ? [id] : envs.map((e) => e.id);
        if (!targets.length) return;
        setChecking((prev) => { const next = { ...prev }; targets.forEach((key) => { next[key] = true; }); if (!id) next.__all = true; return next; });
        try {
          const list = id ? [await checkEnv(id)] : await checkAll();
          setChecks((prev) => { const next = { ...prev }; list.forEach((item) => { if (item && item.id) next[item.id] = item; }); return next; });
        } catch (e) { setError('连通性测试失败：' + (e.message || String(e))); }
        finally { setChecking((prev) => { const next = { ...prev }; targets.forEach((key) => { delete next[key]; }); delete next.__all; return next; }); }
      }, [envs]);
      useEffect(() => {
        let alive = true;
        fetchEnvs().then((result) => { if (alive) { applyList(result); setError(''); } }, (e) => { if (alive) setError(e.message || String(e)); }).finally(() => { if (alive) setLoading(false); });
        const onVisible = () => { if (document.visibilityState === 'visible') reload(); };
        document.addEventListener('visibilitychange', onVisible);
        const info = ctx && ctx.layout && ctx.layout.panelInfo;
        let unsub;
        if (info && typeof info.subscribe === 'function') {
          let prev = activePanel(ctx);
          unsub = info.subscribe(() => { const now = activePanel(ctx); if (now !== prev && now === PANEL_ID) reload(); prev = now; });
        }
        return () => { alive = false; document.removeEventListener('visibilitychange', onVisible); if (typeof unsub === 'function') unsub(); };
      }, []); // eslint-disable-line react-hooks/exhaustive-deps
      const filtered = useMemo(() => envs.filter((e) => matchPath(e, path) && matches(e, query, types)), [envs, path, query, types]);
      const facets = useMemo(() => facetOptions(envs, path), [envs, path]); // 筛选条的选项；为空说明没有「名:值」标签
      const openInApp = (url) => jumpInAppFromPage(ctx, url);
      const openExternal = (url) => jump(ctx, url, true);
      const current = view.id ? envs.find((e) => e.id === view.id) : undefined;
      const dialog = [
        showSettings ? h(SettingsDialog, { key: 'settings', settings, onClose: () => setShowSettings(false), onSaved: async () => { await reload(); } }) : null,
        showTypes ? h(TypesDialog, { key: 'types', types, deleted: deletedTypes, onClose: () => setShowTypes(false), onSaved: async (next) => { setTypes(next.types || []); setDeletedTypes(next.deleted || []); } }) : null,
      ];
      if (view.kind === 'new') {
        return h('div', { className: 'dem-page' }, h('div', { className: 'dem-page-inner' },
          h('button', { type: 'button', className: 'dem-back', onClick: () => setView({ kind: 'list' }) }, h(Icon, { name: 'back' }), '返回环境列表'),
          h(EnvForm, { settings, types, onSaved: async (env) => { await reload(); setView({ kind: 'detail', id: env.id }); }, onCancel: () => setView({ kind: 'list' }) })), dialog);
      }
      if (view.kind === 'edit' || view.kind === 'detail') {
        if (current) {
          return h('div', { className: 'dem-page' }, h('div', { className: 'dem-page-inner' },
            view.kind === 'detail'
              ? h(EnvDetail, { env: current, types, onBack: () => setView({ kind: 'list' }), onEdit: () => setView({ kind: 'edit', id: current.id }), onDeleted: () => { setView({ kind: 'list' }); reload(); }, onOpen: openExternal, onOpenInApp: openInApp, check: checks[current.id], checking: !!checking[current.id], onCheck: () => runCheck(current.id), revealPasswords: !!settings.revealPasswords })
              : h(EnvForm, { initial: current, settings, types, onSaved: async (env) => { await reload(); setView({ kind: 'detail', id: env.id }); }, onCancel: () => setView({ kind: 'detail', id: current.id }) })), dialog);
        }
        if (loading) return h('div', { className: 'dem-page' }, h('div', { className: 'dem-page-inner' }, h('div', { className: 'dem-loading' }, h('div', { className: 'dem-skeleton', style: { width: 160 } }), h('div', { className: 'dem-skeleton dem-skeleton-card' }))));
        return h('div', { className: 'dem-page' }, h('div', { className: 'dem-page-inner' },
          h('button', { type: 'button', className: 'dem-back', onClick: () => setView({ kind: 'list' }) }, h(Icon, { name: 'back' }), '返回环境列表'),
          h('div', { className: 'dem-empty' }, h('div', { className: 'dem-empty-title' }, '环境不存在或已被删除'))));
      }
      return h('div', { className: 'dem-page' }, h('div', { className: 'dem-page-inner' },
        h('div', { className: 'dem-page-head' },
          h('div', { className: 'dem-page-lead' },
            embedded ? null : h('button', { type: 'button', className: 'dem-iconbtn dem-page-back', title: '返回会话', 'aria-label': '返回会话', onClick: () => backToConversation(ctx) }, h(Icon, { name: 'back' })),
            h('div', { className: 'dem-grow' },
            h('h1', { className: 'dem-page-title' }, '环境管理'),
            h('div', { className: 'dem-page-sub' },
              loading && !envs.length ? '正在加载…' : '共 ' + envs.length + ' 个环境' + (filtered.length !== envs.length ? '，筛选出 ' + filtered.length + ' 个' : ''),
              h('span', { className: 'dem-muted' }, '· 默认账号 Web ' + settings.webUsername + ' / 后端 ' + settings.backendUsername + ' / 主机 ' + settings.serverUsername)))),
          h('div', { className: 'dem-page-actions' },
            h('button', { type: 'button', className: 'dem-btn', title: '环境内容类型', onClick: () => setShowTypes(true) }, h(Icon, { name: 'types' }), '类型管理'),
            h('button', { type: 'button', className: 'dem-btn', title: '默认账号', onClick: () => setShowSettings(true) }, h(Icon, { name: 'gear' }), '默认账号'),
            h('button', { type: 'button', className: 'dem-btn', disabled: loading, onClick: reload }, h(Icon, { name: 'refresh' }), '刷新'),
            h('button', { type: 'button', className: 'dem-btn dem-btn-primary', onClick: () => setView({ kind: 'new' }) }, h(Icon, { name: 'plus' }), '新建环境'))),
        h('div', { className: 'dem-toolbar' },
          h(SearchBox, { value: query, onChange: setQuery, placeholder: '搜索名称、地址、主机、账号或标签' }),
          h('button', { type: 'button', className: 'dem-btn', disabled: !!checking.__all || !envs.length, title: '从本机测试全部环境的网络连通性（不验证账号密码）', onClick: () => runCheck() }, h(Icon, { name: 'pulse' }), checking.__all ? '测试中…' : '测试全部')),
        facets.length ? h(FilterBar, { options: facets, path, onPick: (name, value) => setPath((prev) => (stepActive(prev, name, value) ? removeStep(prev, name) : applyStep(prev, name, value))), onClear: () => setPath([]), expanded: filtersExpanded, onToggle: () => setFiltersExpanded((value) => !value) }) : null,
        error ? h('div', { className: 'dem-error', role: 'alert' }, '加载失败：', error, ' ', h('button', { type: 'button', className: 'dem-btn dem-btn-sm', onClick: reload }, '重试')) : null,
        loading && !envs.length
          ? h('div', { className: 'dem-loading' }, h('div', { className: 'dem-skeleton', style: { width: 200 } }), h('div', { className: 'dem-skeleton dem-skeleton-card' }), h('div', { className: 'dem-skeleton dem-skeleton-card' }))
          : envs.length === 0
            ? h('div', { className: 'dem-empty' },
              h('div', { className: 'dem-empty-icon' }, h(Icon, { name: 'env', size: 22 })),
              h('div', { className: 'dem-empty-title' }, '还没有环境'),
              h('div', null, '点击「新建环境」添加第一个环境，或在对话中告诉助手：新建一个开发环境'),
              h('div', { style: { marginTop: 16 } }, h('button', { type: 'button', className: 'dem-btn dem-btn-primary', onClick: () => setView({ kind: 'new' }) }, h(Icon, { name: 'plus' }), '新建环境')))
            : filtered.length === 0
              ? h('div', { className: 'dem-empty' }, h('div', { className: 'dem-empty-title' }, '没有匹配的环境'), h('div', null, '换个关键词或分类试试'))
              : h('div', { className: 'dem-grid' }, filtered.map((env) => h(EnvCard, { key: env.id, env, types, onOpen: openExternal, onOpenInApp: openInApp, onOpenDetail: () => setView({ kind: 'detail', id: env.id }), onEdit: () => setView({ kind: 'edit', id: env.id }), onDeleted: reload, check: checks[env.id], checking: !!checking[env.id], onCheck: () => runCheck(env.id), revealPasswords: !!settings.revealPasswords }))),
        h('div', { className: 'dem-hint' }, '环境由若干「内容」组成：Web 应用 / 系统（管理面、业务面等，类型可在「类型管理」中增删）填地址与账号密码，地址可直接输入 IP:端口；主机填 IP / 域名与系统账号，可复制登录命令，Web 应用可关联「所在主机」。账号规则：Web 账号默认 ' + settings.webUsername + '，后端账号默认 ' + settings.backendUsername + '，主机系统账号默认 ' + settings.serverUsername + '；Web 密码各应用单独设置、互不继承，后端密码 / 主机密码留空时使用「默认账号」中的默认密码。密码保存在 DSH 凭据库中，' + (settings.revealPasswords ? '已按 DSH 设置中的「密码直接显示明文」直接显示。' : '仅点击「显示」或「复制」时读取。') + '对话中可用 /env 或 env_* 工具查询与修改。')), dialog);
    }
    /** 左侧导航「环境管理」对应的整页（可返回会话） */
    function EnvPage({ ctx }) { return h(EnvPageBody, { ctx }); }
    /** 会话顶部的「环境」页签：与「对话」页签并列，在会话区域内管理环境，切换页签即可回到对话 */
    function EnvView({ ctx }) { return h('div', { className: 'dem-view' }, h(EnvPageBody, { ctx, embedded: true })); }
    function EnvPanel({ ctx }) {
      const [envs, setEnvs] = useState([]);
      const [settings, setSettings] = useState(DEFAULT_SETTINGS);
      const [types, setTypes] = useState(BUILTIN_TYPES);
      const [loading, setLoading] = useState(true);
      const [error, setError] = useState('');
      const [query, setQuery] = useState('');
      const [editing, setEditing] = useState(null); // 'new' | env
      const reload = useCallback(async () => {
        try { const r = await fetchEnvs(); setEnvs(r.envs); setSettings(r.settings); if (r.types) setTypes(r.types); setError(''); }
        catch (e) { setError(e.message || String(e)); }
        finally { setLoading(false); }
      }, []);
      useEffect(() => { let alive = true; fetchEnvs().then((r) => { if (alive) { setEnvs(r.envs); setSettings(r.settings); if (r.types) setTypes(r.types); } }, (e) => { if (alive) setError(e.message || String(e)); }).finally(() => { if (alive) setLoading(false); }); return () => { alive = false; }; }, []);
      const filtered = envs.filter((e) => matches(e, query, types));
      if (editing === 'new') {
        return h('div', { className: 'dem-panel dem-panel-form' },
          h('button', { type: 'button', className: 'dem-back', onClick: () => setEditing(null) }, h(Icon, { name: 'back' }), '返回'),
          h(EnvForm, { settings, types, onSaved: async () => { await reload(); setEditing(null); }, onCancel: () => setEditing(null) }));
      }
      if (editing && typeof editing === 'object') {
        const current = envs.find((e) => e.id === editing.id) || editing;
        return h('div', { className: 'dem-panel dem-panel-form' },
          h('button', { type: 'button', className: 'dem-back', onClick: () => setEditing(null) }, h(Icon, { name: 'back' }), '返回'),
          h(EnvForm, { initial: current, settings, types, onSaved: async () => { await reload(); setEditing(null); }, onCancel: () => setEditing(null) }));
      }
      return h('div', { className: 'dem-panel' },
        h('div', { className: 'dem-panel-head' },
          h('span', { className: 'dem-panel-title' }, '环境管理', h('span', { className: 'dem-muted' }, loading ? '' : envs.length + ' 个')),
          h('div', { className: 'dem-row' },
            h('button', { type: 'button', className: 'dem-iconbtn', title: '打开完整页面', 'aria-label': '打开完整页面', onClick: () => openMainPage(ctx) }, h(Icon, { name: 'inapp' })),
            h('button', { type: 'button', className: 'dem-iconbtn', title: '刷新', 'aria-label': '刷新', onClick: reload }, h(Icon, { name: 'refresh' })),
            h('button', { type: 'button', className: 'dem-iconbtn', title: '新建环境', 'aria-label': '新建环境', onClick: () => setEditing('new') }, h(Icon, { name: 'plus' })))),
        envs.length > 3 ? h(SearchBox, { value: query, onChange: setQuery, placeholder: '搜索环境' }) : null,
        error ? h('div', { className: 'dem-error', role: 'alert' }, '加载失败：', error) : null,
        loading ? h('div', { className: 'dem-loading' }, h('div', { className: 'dem-skeleton', style: { height: 120 } }), h('div', { className: 'dem-skeleton', style: { height: 120 } })) : null,
        !loading && !envs.length ? h('div', { className: 'dem-empty' }, h('div', { className: 'dem-empty-title' }, '还没有环境'), h('div', { style: { marginTop: 12 } }, h('button', { type: 'button', className: 'dem-btn dem-btn-primary', onClick: () => setEditing('new') }, h(Icon, { name: 'plus' }), '新建环境'))) : null,
        h('div', { className: 'dem-grid dem-grid-1' }, filtered.map((env) => h(EnvCard, { key: env.id, env, types, compact: true, onOpen: (url) => jump(ctx, url, true), onOpenInApp: (url) => jump(ctx, url, false), onOpenDetail: () => openMainPage(ctx), onEdit: () => setEditing(env), onDeleted: reload, revealPasswords: !!settings.revealPasswords }))),
        h('div', { className: 'dem-hint', style: { marginTop: 12 } }, '默认账号 Web ' + settings.webUsername + ' / 后端 ' + settings.backendUsername + ' / 主机 ' + settings.serverUsername + '。点击「完整页面」查看详情、账号密码与版本历史。'));
    }
    // ---------------------------------------------------------------------------
    // 界面开关（DSH 设置窗口 → 环境管理）：侧边栏入口 / 会话顶部按钮 / 密码直接显示明文
    // ---------------------------------------------------------------------------
    const UI_KEYS = ['showSidebar', 'showHeaderButton', 'revealPasswords'];
    const UI_LABELS = { showSidebar: '显示侧边栏入口', showHeaderButton: '显示会话顶部页签', revealPasswords: '密码直接显示明文' };
    let uiSettings = null; // 读取到设置前为 null：入口是否显示以已保存的设置为准
    const uiListeners = new Set();
    const getUi = () => uiSettings || DEFAULT_SETTINGS;
    const setUi = (settings) => {
      uiSettings = { ...DEFAULT_SETTINGS, ...(settings || {}) };
      uiListeners.forEach((fn) => { try { fn(); } catch (error) { /* 单个监听器出错不影响其他 */ } });
    };
    const subscribeUi = (fn) => { uiListeners.add(fn); return () => { uiListeners.delete(fn); }; };
    const useUi = React.useSyncExternalStore ? () => React.useSyncExternalStore(subscribeUi, getUi, getUi) : () => getUi();
    /** DSH 设置页使用的开关控件（跟随 DSH 主题）；取不到时回退为内置样式的开关 */
    const getSwitch = () => {
      try { const mod = require('@deepseek-ai/dsh-client-ui-primitives'); return (mod && mod.Switch) || null; } catch (error) { return null; }
    };
    /** DSH 设置窗口中的「环境管理」页 */
    function SettingsSection() {
      const ui = useUi();
      const [loaded, setLoaded] = useState(uiSettings !== null);
      const [busy, setBusy] = useState('');
      const [error, setError] = useState('');
      useEffect(() => {
        let alive = true;
        getSettings().then((settings) => { if (alive) { setUi(settings); setLoaded(true); } }, (e) => { if (alive) { setError(e.message || String(e)); setLoaded(true); } });
        return () => { alive = false; };
      }, []);
      const setFlag = (key) => async (value) => {
        setBusy(key); setError('');
        try { setUi(await saveSettings({ [key]: value })); }
        catch (e) { setError(e.message || String(e)); }
        finally { setBusy(''); }
      };
      const Switch = getSwitch();
      return h('div', { className: 'dem-settings' },
        error ? h('div', { className: 'dem-error', role: 'alert' }, error) : null,
        UI_KEYS.map((key) => {
          const props = { checked: !!ui[key], disabled: !loaded || busy === key, label: UI_LABELS[key], onChange: (value) => setFlag(key)(typeof value === 'boolean' ? value : !!(value && value.target && value.target.checked)) };
          return h('div', { key, className: 'dem-setting-row' },
            h('span', { className: 'dem-setting-name' }, UI_LABELS[key]),
            Switch ? h(Switch, props) : h('input', { ...props, type: 'checkbox', className: 'dem-switch' }));
        }));
    }
    /** 设置窗口左侧导航中「环境管理」的图标 */
    function SectionIcon({ size = 16 }) {
      return h(PanelIcon, { size });
    }
    // ---------------------------------------------------------------------------
    // 注册
    // ---------------------------------------------------------------------------
    return {
      inject: ['slots', 'layout'],
      __internals: { EnvPage, EnvPageBody, EnvView, EnvDetail, EnvCard, EnvForm, EnvPanel, PanelIcon, ComponentRow, ComponentDetail, HostChip, VersionTimeline, SettingsDialog, TypesDialog, SettingsSection, SectionIcon, CopyButton, SecretValue, AccountSummary, useUi, setUi, getUi, UI_KEYS, UI_LABELS, matchPath, applyStep, removeStep, stepActive, facetOptions, FilterBar, buildInput, formFromEnv, componentItem, newItem, newForm, serverLoginCommand, normalizeWebUrl, webUrlOf, requiredOf, parseTag, tagDimensions, hasTag, jump, jumpInAppFromPage, backToConversation, openMainPage, openPanel, api, fetchEnvs, getAccounts, saveSettings, getSettings, getTypes, saveType, deleteType, restoreType, checkEnv, checkAll, overallOf, checkDetail, CheckBadge, CheckLine, checkDot, formatTime, matches, PANEL_ID, KIND, ICONS, CSS, DEFAULT_SETTINGS, DEFAULT_REQUIRED, TYPE_FIELDS, FIELD_LABELS, BUILTIN_TYPES },
      apply(ctx) {
        const effect = (label, fn) => ctx.effect(() => { const dispose = fn(); return typeof dispose === 'function' ? dispose : () => {}; }, label);
        effect('env-manager: 样式', () => {
          if (document.querySelector('style[' + STYLE_ATTR + ']')) return () => {};
          const style = document.createElement('style');
          style.setAttribute(STYLE_ATTR, 'style');
          style.textContent = CSS;
          document.head.appendChild(style);
          return () => style.remove();
        });
        effect('env-manager: 主面板', () => ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID, inject: () => ({ ctx }) }, EnvPage)));
        // 导航入口按「显示侧边栏入口」开关动态注册 / 注销
        let offNav = null;
        let navOn = null;
        const mountNav = () => {
          const want = uiSettings !== null && getUi().showSidebar !== false;
          if (want === navOn) return;
          navOn = want;
          if (offNav) { offNav(); offNav = null; }
          if (!want) return;
          offNav = ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id: PANEL_ID, order: 20, label: () => '环境管理' }, PanelIcon));
        };
        effect('env-manager: 导航入口', () => {
          mountNav();
          const unsubscribe = subscribeUi(mountNav);
          return () => { unsubscribe(); if (offNav) { offNav(); offNav = null; } };
        });
        // 会话顶部「环境」页签（DSH 的会话视图页签，与「对话」并列）按「显示会话顶部页签」开关动态注册 / 注销
        let offView = null;
        let viewOn = null;
        const mountView = () => {
          const want = uiSettings !== null && getUi().showHeaderButton !== false;
          if (want === viewOn) return;
          viewOn = want;
          if (offView) { offView(); offView = null; }
          if (!want) return;
          try { offView = ctx.slots.inject('conversation.view', () => ctx.slots.register({ name: 'conversation.view', id: PANEL_ID, order: 50, label: () => '环境', inject: () => ({ ctx }) }, EnvView)); } catch (error) { offView = null; viewOn = false; }
        };
        effect('env-manager: 会话页签', () => {
          mountView();
          const unsubscribe = subscribeUi(mountView);
          return () => { unsubscribe(); if (offView) { offView(); offView = null; } };
        });
        effect('env-manager: 界面开关', () => { getSettings().then(setUi, () => setUi(DEFAULT_SETTINGS)); });
        // DSH 设置窗口 → 环境管理（旧版 DSH 没有这两个插槽时跳过）
        effect('env-manager: 设置页', () => {
          const offs = [
            ['settings.section', () => ctx.slots.register({ name: 'settings.section', id: PANEL_ID, order: 100, label: () => '环境管理' }, SettingsSection)],
            ['settings.section.icon', () => ctx.slots.register({ name: 'settings.section.icon', id: PANEL_ID }, SectionIcon)],
          ].map(([slot, register]) => { try { return ctx.slots.inject(slot, register); } catch (error) { return null; } }).filter((off) => typeof off === 'function');
          return () => offs.forEach((off) => off());
        });
        const withSidebar = (scoped) => {
          effect('env-manager: 右侧栏标签', () => scoped.sidebarRightTabs.register({
            id: PKG, kind: KIND, priority: 'extension', title: () => '环境管理',
            guide: [{ id: PKG + ':open', order: 10, title: () => '环境管理', description: () => '查看环境地址、账号密码与版本历史，一键打开各 Web 应用，复制主机登录命令。' }],
          }));
          effect('env-manager: 右侧栏面板', () => scoped.slots.inject('sidebar.right.pane.tab', () => scoped.slots.register({ name: 'sidebar.right.pane.tab', key: PKG, inject: () => ({ ctx: scoped }) }, EnvPanel)));
        };
        if (typeof ctx.inject === 'function') ctx.inject(['sidebarRight', 'sidebarRightTabs'], withSidebar);
        else if (ctx.sidebarRight && ctx.sidebarRightTabs) withSidebar(ctx);
      },
    };
  },
});
