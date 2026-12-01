/* @local/dsh-env-manager — Client half (web platform, static module).
 * 环境管理 GUI：
 *   - 整页主面板（main slot，id = env-manager）+ 左侧导航入口（sidebar.panellist）
 *   - 右侧栏标签页（kind = env-manager）+ 会话标题栏「环境」按钮
 * 账号模型：业务面 / 管理面必填，租户面可选；每个面都有「Web 登录」与「后端账号」。
 *   Web 账号默认 admin、后端账号默认 sopuser（可在「默认账号」中修改）；
 *   管理面 Web 密码必填，其余密码留空时：Web 密码同管理面，后端密码 = 默认后端密码 / 管理面 Web 密码。
 * 服务器类型（kind = server）：没有业务面 / 管理面的单机（如 DNS、跳板机），只填主机地址（IP / 域名，可带端口），
 *   可选登录方式（SSH / 远程桌面 / Web 控制台）与服务说明；只有一个「系统账号」，默认 root（可配置），密码可选。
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
    const PLANE_ORDER = ['business', 'admin', 'tenant'];
    const PLANE_LABEL = { business: '业务面', admin: '管理面', tenant: '租户面' };
    const ACCOUNT_KINDS = ['web', 'backend'];
    const KIND_LABEL = { web: 'Web 登录', backend: '后端账号' };
    const KIND_SHORT = { web: 'Web', backend: '后端' };
    // 密码来源：custom 自定义；admin 同管理面 Web 密码；config 默认后端密码；none 未设置
    const SOURCE_LABEL = { admin: '同管理面', config: '默认', none: '未设置' };
    const DEFAULT_SETTINGS = { webUsername: 'admin', backendUsername: 'sopuser', serverUsername: 'root' };
    const ENV_KINDS = ['web', 'server'];
    const ENV_KIND_LABELS = { web: '应用/系统', server: '服务器' };
    const SERVER_ACCESS_LABELS = { ssh: 'SSH', rdp: '远程桌面', web: 'Web 控制台', other: '其他' };
    const isServer = (env) => !!env && env.kind === 'server';
    /** 服务器登录命令（与 Host 端 serverLoginCommand 一致）：SSH → ssh user@host -p port；远程桌面 → mstsc */
    function serverLoginCommand(env) {
      const s = (env && env.server) || {};
      let host = String(s.host || '').replace(/^\[|\]$/g, '');
      let port = s.port;
      // 兼容未经 Host 规范化、端口写在地址里的数据（如 backup.internal:2222）
      const inline = !port && /^([^:]+):(\d+)$/.exec(host);
      if (inline) { host = inline[1]; port = Number(inline[2]); }
      if (!host) return '';
      const user = (s.account && s.account.username) || DEFAULT_SETTINGS.serverUsername;
      if (s.access === 'rdp') return 'mstsc /v:' + host + (port && port !== 3389 ? ':' + port : '');
      if (s.access === 'ssh') return 'ssh ' + user + '@' + host + (port && port !== 22 ? ' -p ' + port : '');
      return s.access === 'web' ? s.consoleUrl || '' : '';
    }
    // 租户面是可选的：没有配置地址时整行不展示
    function visiblePlanes(planes) {
      const p = planes || {};
      const kinds = ['business', 'admin'];
      if (p.tenant && p.tenant.url) kinds.push('tenant');
      return kinds;
    }
    const planeOf = (env, kind) => (env && env.planes && env.planes[kind]) || {};
    const MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace';

    // ---------------------------------------------------------------------------
    // 样式：所有颜色都映射到 DSH 主题 token（带回退值），明/暗主题自动切换。
    // 注意：--dsw-alias-brand-primary 在浅色主题下是黑色、深色主题下是白色（单色主按钮），
    //       按钮文字必须用 --dsw-alias-label-primary-foreground，链接用 --dsw-alias-link。
    // ---------------------------------------------------------------------------
    // 主题变量挂在所有顶层容器上（.dem-page 整页 / .dem-panel 右侧栏 / .dem-header-btn 标题栏按钮 / .dem-dialog 弹窗），
    // 全部映射到 DSH 的 --dsw-* 设计令牌，浅色与深色主题自动跟随；兜底值仅在宿主缺少令牌时使用。
    const SCOPES = ['.dem-page', '.dem-panel', '.dem-header-btn', '.dem-dialog'];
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
  /* 警示文字用 amber-600 并向主文字色混合，保证浅色主题下对比度 ≥ 4.5:1 */
  --dem-warn-text:color-mix(in srgb,var(--dsw-alias-state-warn-label,#d97706) 70%,var(--dsw-alias-label-primary,#0f1115));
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
.dem-btn:focus-visible,.dem-iconbtn:focus-visible,.dem-chip:focus-visible,.dem-input:focus-visible,.dem-envcard-name:focus-visible,.dem-back:focus-visible{outline:2px solid var(--dem-focus);outline-offset:1px}

/* 标签 / 徽章 */
.dem-badge{display:inline-flex;align-items:center;height:20px;padding:0 8px;border-radius:999px;font-size:12px;font-weight:500;line-height:1;white-space:nowrap;flex:none}
.dem-badge-ver{background:var(--dem-accent-soft);color:var(--dem-accent)}
.dem-badge-tag{background:var(--dem-tag);color:var(--dem-text-2);font-weight:400}
.dem-badge-muted{background:var(--dem-tag);color:var(--dem-text-3);font-weight:400}
.dem-badge-warn{background:var(--dem-warn-soft);color:var(--dem-warn-text)}
.dem-src{display:inline-flex;align-items:center;height:16px;padding:0 5px;border-radius:999px;font-size:11px;line-height:1;white-space:nowrap;background:var(--dem-tag);color:var(--dem-text-3);vertical-align:middle}
.dem-dot{width:6px;height:6px;border-radius:50%;flex:none;background:var(--dem-text-3)}
.dem-dot-business{background:var(--dem-success)}
.dem-dot-admin{background:var(--dem-accent)}
.dem-dot-tenant{background:var(--dem-warn)}
.dem-dot-server{background:var(--dem-text-2)}
.dem-badge-kind{background:var(--dem-tag);color:var(--dem-text-2);font-weight:500}

/* 服务器 */
.dem-host{font-family:${MONO};font-weight:500;color:var(--dem-text);word-break:break-all;min-width:0}
.dem-cmd{display:flex;align-items:center;gap:8px;padding:8px 10px;border-radius:8px;border:1px solid var(--dem-border-soft);background:var(--dem-card);font-family:${MONO};font-size:12px;min-width:0}
.dem-cmd code{flex:1;min-width:0;white-space:pre-wrap;word-break:break-all;color:var(--dem-text)}
.dem-seg{display:inline-flex;padding:2px;border-radius:9px;border:1px solid var(--dem-border);background:var(--dem-card);gap:2px}
.dem-seg button{height:26px;padding:0 12px;border:0;border-radius:7px;background:transparent;color:var(--dem-text-2);font-size:12px;font-weight:500;cursor:pointer;transition:background .15s,color .15s}
.dem-seg button:hover{color:var(--dem-text)}
.dem-seg button.dem-seg-on{background:var(--dem-surface);color:var(--dem-text);box-shadow:0 1px 2px rgba(0,0,0,.08)}

/* 布局 */
.dem-row{display:flex;align-items:center;gap:8px;min-width:0}
.dem-grow{flex:1;min-width:0}
.dem-muted{color:var(--dem-text-3)}
.dem-mono{font-family:${MONO}}
.dem-mask{font-family:${MONO};letter-spacing:1.5px;color:var(--dem-text-3)}
.dem-page{height:100%;overflow:auto;background:var(--dem-bg)}
.dem-page-inner{max-width:1200px;margin:0 auto;padding:20px 24px 48px}
.dem-page-head{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;margin-bottom:16px}
.dem-page-title{font-size:20px;font-weight:600;line-height:1.3;margin:0;letter-spacing:-.01em}
.dem-page-sub{color:var(--dem-text-2);margin-top:2px;display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.dem-page-actions{display:flex;gap:8px;align-items:center;flex-shrink:0}
.dem-toolbar{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:14px}
.dem-search{position:relative;flex:1 1 260px;max-width:360px}
.dem-search-icon{position:absolute;left:10px;top:50%;transform:translateY(-50%);color:var(--dem-text-3);pointer-events:none;display:flex}
.dem-search .dem-input{padding-left:30px}
.dem-search .dem-input:not(:placeholder-shown){padding-right:32px}
.dem-search-clear{position:absolute;right:4px;top:50%;transform:translateY(-50%);width:22px;height:22px;color:var(--dem-text-3)}
.dem-chips{display:flex;gap:6px;flex-wrap:wrap}
.dem-chip{height:28px;padding:0 11px;border-radius:999px;border:1px solid var(--dem-border);background:var(--dem-surface);color:var(--dem-text-2);font-size:12px;line-height:1;cursor:pointer;transition:background .15s,color .15s,border-color .15s}
.dem-chip:hover{background:var(--dem-hover);color:var(--dem-text)}
.dem-chip-on,.dem-chip-on:hover{background:var(--dem-primary);border-color:var(--dem-primary);color:var(--dem-on-primary)}
.dem-stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin-bottom:14px}
.dem-stat{padding:10px 14px;border:1px solid var(--dem-border);border-radius:10px;background:var(--dem-surface)}
.dem-stat-num{font-size:18px;font-weight:600;line-height:1.2;font-variant-numeric:tabular-nums}
.dem-stat-num.dem-stat-warn{color:var(--dem-warn-text)}
.dem-stat-label{color:var(--dem-text-3);font-size:12px;margin-top:2px}
.dem-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(360px,100%),1fr));gap:14px}
.dem-grid-1{grid-template-columns:1fr}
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
.dem-envcard-name{font-size:15px;font-weight:600;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;cursor:pointer;border-radius:4px}
.dem-envcard-name:hover{color:var(--dem-link)}
.dem-envcard-meta{display:flex;gap:10px;flex-wrap:wrap;color:var(--dem-text-3);font-size:12px;align-items:center}
.dem-id{font-family:${MONO};color:var(--dem-text-2)}
.dem-planes{display:flex;flex-direction:column;gap:6px;min-width:0}
.dem-plane-row{display:flex;flex-direction:column;gap:4px;min-width:0;padding:6px 6px 6px 10px;border-radius:8px;background:var(--dem-card);border:1px solid var(--dem-border-soft)}
.dem-plane-main{display:grid;grid-template-columns:60px minmax(0,1fr) auto;align-items:center;gap:8px;min-width:0}
.dem-plane-label{display:flex;align-items:center;gap:6px;font-size:12px;color:var(--dem-text-2);white-space:nowrap}
.dem-plane-url{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:${MONO};font-size:12px}
.dem-plane-url.dem-link{color:var(--dem-link);cursor:pointer;text-decoration:none}
.dem-plane-url.dem-link:hover{text-decoration:underline}
.dem-plane-missing{color:var(--dem-caption);font-family:inherit}
.dem-plane-actions{display:flex;gap:1px}
.dem-accts{display:flex;gap:4px 14px;flex-wrap:wrap;font-size:12px;color:var(--dem-text-3);padding-left:68px;min-width:0}
.dem-acct{display:inline-flex;align-items:center;gap:5px;min-width:0;white-space:nowrap}
.dem-acct b{font-weight:500;color:var(--dem-text);font-family:${MONO}}
.dem-confirm{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:8px 10px;border-radius:8px;border:1px solid color-mix(in srgb,var(--dem-danger) 35%,transparent);background:var(--dem-danger-hover);font-size:12px}
.dem-confirm-text{color:var(--dem-danger);flex:1;min-width:120px}
.dem-envcard-foot{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:auto;padding-top:8px;border-top:1px solid var(--dem-border-soft)}
.dem-envcard-compact{padding:12px;gap:8px}
.dem-envcard-compact .dem-envcard-name{font-size:14px}
.dem-envcard-compact .dem-accts{padding-left:0}

/* 详情 */
.dem-back{display:inline-flex;align-items:center;gap:4px;height:28px;padding:0 8px 0 4px;margin-left:-4px;border:0;border-radius:6px;background:transparent;color:var(--dem-text-2);font-size:12px;cursor:pointer}
.dem-back:hover{background:var(--dem-hover);color:var(--dem-text)}
.dem-detail-head{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:6px 0 4px;flex-wrap:wrap}
.dem-detail-title{display:flex;align-items:center;gap:10px;min-width:0;flex-wrap:wrap}
.dem-detail-title h2{font-size:18px;font-weight:600;margin:0;line-height:1.3}
.dem-detail-actions{display:flex;gap:8px;align-items:center;flex-shrink:0}
.dem-detail-sub{color:var(--dem-text-3);font-size:12px;display:flex;gap:12px;flex-wrap:wrap;margin-bottom:16px}
.dem-detail-sub .dem-id{color:var(--dem-text-2)}
.dem-plane{padding:12px 14px;border-radius:10px;border:1px solid var(--dem-border-soft);background:var(--dem-card);min-width:0}
.dem-plane + .dem-plane{margin-top:10px}
.dem-plane-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:6px}
.dem-plane-name{font-size:13px;font-weight:600;display:flex;align-items:center;gap:6px}
.dem-plane-url-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px}
.dem-url{font-family:${MONO};font-size:12px;color:var(--dem-link);word-break:break-all;min-width:0;flex:1}
.dem-plane-actions-lg{display:flex;gap:4px;align-items:center;flex:none}
.dem-account-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px}
.dem-account{padding:10px 12px;border-radius:8px;border:1px solid var(--dem-border-soft);background:var(--dem-surface);display:flex;flex-direction:column;gap:6px;min-width:0}
.dem-account-title{font-size:12px;font-weight:600;color:var(--dem-text-2);display:flex;align-items:center;gap:6px}
.dem-account-row{display:grid;grid-template-columns:36px minmax(0,1fr);align-items:center;gap:8px;font-size:13px;min-height:22px}
.dem-account-label{color:var(--dem-text-3);font-size:12px}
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
.dem-check{display:flex;align-items:center;gap:6px;font-size:12px;color:var(--dem-text-2);cursor:pointer;margin-top:2px}
.dem-check input{margin:0;accent-color:var(--dem-accent)}
.dem-form-section{grid-column:1 / -1;display:flex;align-items:center;gap:8px;font-size:12px;font-weight:600;color:var(--dem-text-2);margin-top:6px;padding-top:12px;border-top:1px solid var(--dem-border-soft)}
.dem-form-section:first-child{margin-top:0;padding-top:0;border-top:0}
.dem-form-section .dem-badge{font-weight:500}
.dem-form-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:8px}
.dem-panel .dem-form-grid{grid-template-columns:1fr}
.dem-panel .dem-field-span2,.dem-panel .dem-form-section{grid-column:auto}
@media (max-width:820px){.dem-grid{grid-template-columns:1fr}.dem-page-head{flex-direction:column}.dem-page-actions{align-self:stretch}.dem-form-grid{grid-template-columns:1fr}.dem-field-span2{grid-column:auto}.dem-account-grid{grid-template-columns:1fr}.dem-accts{padding-left:0}}
@media (max-width:640px){.dem-page-inner{padding:16px 14px 40px}}

/* 弹窗 */
.dem-dialog-backdrop{position:fixed;inset:0;z-index:1000;display:flex;align-items:center;justify-content:center;padding:16px;background:rgba(0,0,0,.45)}
.dem-dialog{width:min(460px,100%);max-height:90vh;overflow:auto;border-radius:12px;border:1px solid var(--dem-border-strong);background:var(--dem-surface);box-shadow:0 16px 40px rgba(0,0,0,.28);padding:16px}
.dem-dialog-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:12px}
.dem-dialog-title{font-size:15px;font-weight:600}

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
      return root;
    }
    /** 列表 + 默认账号设置 */
    const fetchEnvs = (signal) => api('/envs', { signal }).then((r) => ({ envs: r.envs || [], settings: { ...DEFAULT_SETTINGS, ...(r.settings || {}) } }));
    const listEnvs = (signal) => fetchEnvs(signal).then((r) => r.envs);
    /** 生效密码（含来源）：{ web: { plane: { username, password, source } }, backend: {...} }；服务器类型为 { server: { username, password, source } } */
    const getAccounts = (id) => api('/envs/' + encodeURIComponent(id) + '/secrets').then((r) => r.accounts || {});
    const saveEnv = (input, update) => api('/envs' + (update ? '/' + encodeURIComponent(input.id) : ''), { body: input });
    const deleteEnv = (id) => api('/envs/' + encodeURIComponent(id), { method: 'DELETE' });
    const getSettings = () => api('/settings').then((r) => ({ ...DEFAULT_SETTINGS, ...(r.settings || {}) }));
    const saveSettings = (input) => api('/settings', { body: input }).then((r) => ({ ...DEFAULT_SETTINGS, ...(r.settings || {}) }));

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
    /** 在应用内浏览器打开，并切回会话面板以便看到标签页；失败时回退到系统浏览器 */
    function jumpInAppFromPage(ctx, url) {
      try {
        if (openInBrowserTab(ctx, url)) {
          if (activePanel(ctx) !== 'conversation') selectPanel(ctx, 'conversation');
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
      env: ['M2.5 3h11', 'M2.5 8h11', 'M2.5 13h11', 'M5 1.5v3', 'M11 6.5v3', 'M7 11.5v3'],
      gear: ['M8 10a2 2 0 1 0 0-4 2 2 0 0 0 0 4z', 'M6.8 1.8h2.4l.3 1.5a4.8 4.8 0 0 1 1.3.8l1.5-.5 1.2 2.1-1.1 1a4.9 4.9 0 0 1 0 1.6l1.1 1-1.2 2.1-1.5-.5a4.8 4.8 0 0 1-1.3.8l-.3 1.5H6.8l-.3-1.5a4.8 4.8 0 0 1-1.3-.8l-1.5.5-1.2-2.1 1.1-1a4.9 4.9 0 0 1 0-1.6l-1.1-1 1.2-2.1 1.5.5a4.8 4.8 0 0 1 1.3-.8z'],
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
    function CopyButton({ text, onCopy, title = '复制' }) {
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
      return h('button', { type: 'button', className: 'dem-iconbtn', title: state === 'ok' ? '已复制' : state === 'fail' ? '复制失败' : title, 'aria-label': title, onClick: run },
        h(Icon, { name: state === 'ok' ? 'check' : state === 'fail' ? 'close' : 'copy' }));
    }
    /** 来源徽章：仅继承 / 默认来源显示 */
    function SourceBadge({ source }) {
      const label = SOURCE_LABEL[source];
      return label ? h('span', { className: 'dem-src', title: '密码来源：' + label }, label) : null;
    }
    function SecretValue({ account, kind, plane, accounts, revealed, loading, onToggle, onCopy }) {
      if (!account || !account.hasPassword) return h('span', { className: 'dem-secret' }, h('span', { className: 'dem-muted dem-secret-value' }, '未设置'));
      const entry = (accounts && accounts[kind] && accounts[kind][plane]) || {};
      const inherited = account.passwordSource && account.passwordSource !== 'custom';
      return h('span', { className: 'dem-secret' },
        h('span', { className: 'dem-secret-value ' + (revealed ? '' : 'dem-masked') }, revealed ? (entry.password || '—') : '••••••••'),
        h('button', { type: 'button', className: 'dem-iconbtn', title: revealed ? '隐藏密码' : '显示密码', 'aria-label': revealed ? '隐藏密码' : '显示密码', disabled: loading, onClick: onToggle }, h(Icon, { name: revealed ? 'eyeOff' : 'eye' })),
        h(CopyButton, { title: '复制密码', onCopy: () => onCopy(kind, plane) }),
        inherited ? h(SourceBadge, { source: account.passwordSource }) : null);
    }
    /** 懒加载生效密码；仅在用户点击「显示 / 复制」时请求 */
    function useAccounts(env) {
      const [accounts, setAccounts] = useState({});
      const [revealed, setRevealed] = useState(false);
      const [loading, setLoading] = useState(false);
      const [error, setError] = useState('');
      const id = env && env.id;
      useEffect(() => { setAccounts({}); setRevealed(false); setError(''); }, [id]);
      // 服务器类型把 { server: {...} } 整理成 { server: { server: {...} } }，与「类型 / 面」两级结构统一
      const normalize = useCallback((all) => (all && all.server && all.server.username !== undefined ? { server: { server: all.server } } : all), []);
      const ensure = useCallback(async () => {
        if (Object.keys(accounts).length) return accounts;
        setLoading(true); setError('');
        try { const all = normalize(await getAccounts(id)); setAccounts(all); return all; }
        catch (e) { setError(e.message || String(e)); return null; }
        finally { setLoading(false); }
      }, [id, accounts, normalize]);
      const toggle = useCallback(async () => {
        if (revealed) { setRevealed(false); return; }
        if (await ensure()) setRevealed(true);
      }, [revealed, ensure]);
      const copy = useCallback(async (kind, plane) => {
        const all = await ensure();
        if (!all) return false;
        const value = all[kind] && all[kind][plane] && all[kind][plane].password;
        if (!value) { setError('该环境未保存此密码'); return false; }
        return copyText(value);
      }, [ensure]);
      return { accounts, revealed, error, setError, toggle, copy, loading };
    }
    /** 单个账号块（Web 登录 / 后端账号）：账号 + 来源徽章，密码 + 显示/复制 */
    function AccountBlock({ title, kind, plane, data, accounts, revealed, loading, onToggle, onCopy }) {
      const acc = data || {};
      return h('div', { className: 'dem-account' },
        h('div', { className: 'dem-account-title' }, title),
        h('div', { className: 'dem-account-row' }, h('span', { className: 'dem-account-label' }, '账号'),
          acc.username
            ? h('span', { className: 'dem-secret' }, h('span', { className: 'dem-secret-value' }, acc.username), acc.usernameSource === 'default' ? h(SourceBadge, { source: 'config' }) : null)
            : h('span', { className: 'dem-muted' }, '未设置')),
        h('div', { className: 'dem-account-row' }, h('span', { className: 'dem-account-label' }, '密码'),
          h(SecretValue, { account: acc, kind, plane, accounts, revealed, loading, onToggle, onCopy })));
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
    // 环境卡片 / 面行
    // ---------------------------------------------------------------------------
    /** 卡片内的账号摘要：Web admin •••• ｜ 后端 sopuser ••••（继承来源带徽章）；kind = server 时为系统账号 */
    const SUMMARY_LABEL = { ...KIND_SHORT, server: '系统账号' };
    const SUMMARY_TITLE = { ...KIND_LABEL, server: '系统账号' };
    function AccountSummary({ plane, kind }) {
      const acc = (plane && (kind === 'server' ? plane.account : plane[kind])) || {};
      return h('span', { className: 'dem-acct', title: SUMMARY_TITLE[kind] + '：' + (acc.username || '未设置') + (acc.hasPassword ? '，密码已保存' : '，未设置密码') },
        SUMMARY_LABEL[kind], ' ',
        acc.username ? h('b', null, acc.username) : h('span', { className: 'dem-muted' }, '未设置'),
        acc.hasPassword
          ? h('span', { className: 'dem-mask' }, '••••••')
          : h('span', { className: 'dem-muted' }, '无密码'),
        acc.hasPassword && acc.passwordSource !== 'custom' ? h(SourceBadge, { source: acc.passwordSource }) : null);
    }
    /** 服务器卡片主体：主机地址 + 登录方式 + 系统账号摘要 + 操作 */
    function ServerRow({ env, onOpen, onOpenInApp }) {
      const s = env.server || {};
      const host = s.host + (s.port ? ':' + s.port : '');
      const cmd = serverLoginCommand(env);
      const consoleUrl = s.consoleUrl || '';
      return h('div', { className: 'dem-plane-row dem-server-row' },
        h('div', { className: 'dem-plane-main' },
          h('span', { className: 'dem-plane-label' }, h('span', { className: 'dem-dot dem-dot-server' }), '主机'),
          h('span', { className: 'dem-host', title: host }, host),
          h('span', { className: 'dem-plane-actions' },
            cmd && cmd !== consoleUrl ? h(CopyButton, { text: cmd, title: '复制登录命令：' + cmd }) : null,
            h(CopyButton, { text: host, title: '复制主机地址' }))),
        consoleUrl
          ? h('div', { className: 'dem-plane-main' },
            h('span', { className: 'dem-plane-label' }, '控制台'),
            h('a', { className: 'dem-plane-url dem-link', href: consoleUrl, target: '_blank', rel: 'noopener noreferrer', title: consoleUrl, onClick: (event) => { event.preventDefault(); onOpen(consoleUrl); } }, displayUrl(consoleUrl)),
            h('span', { className: 'dem-plane-actions' },
              h('button', { type: 'button', className: 'dem-iconbtn', title: '在应用内打开控制台', 'aria-label': '在应用内打开控制台', onClick: () => onOpenInApp(consoleUrl) }, h(Icon, { name: 'inapp' })),
              h(CopyButton, { text: consoleUrl, title: '复制控制台地址' })))
          : null,
        h('div', { className: 'dem-accts' },
          h('span', { className: 'dem-acct' }, '登录方式 ', h('b', null, s.accessLabel || SERVER_ACCESS_LABELS[s.access] || '—')),
          s.service ? h('span', { className: 'dem-acct' }, '服务 ', h('b', { style: { fontFamily: 'inherit' } }, s.service)) : null,
          h(AccountSummary, { plane: s, kind: 'server' })));
    }
    function PlaneRow({ kind, plane, onOpen, onOpenInApp }) {
      const label = PLANE_LABEL[kind];
      const head = h('span', { className: 'dem-plane-label' }, h('span', { className: 'dem-dot dem-dot-' + kind }), label);
      const body = h('span', { className: 'dem-plane-url' }, plane && plane.url ? displayUrl(plane.url) : '未配置');
      if (!plane || !plane.url) return h('div', { className: 'dem-plane-row' }, h('div', { className: 'dem-plane-main' }, head, h('span', { className: 'dem-plane-url dem-plane-missing' }, '未配置')));
      return h('div', { className: 'dem-plane-row' },
        h('div', { className: 'dem-plane-main' }, head,
          h('a', { className: 'dem-plane-url dem-link', href: plane.url, target: '_blank', rel: 'noopener noreferrer', title: plane.url, onClick: (event) => { event.preventDefault(); onOpen(plane.url); } }, displayUrl(plane.url)),
          h('span', { className: 'dem-plane-actions' },
            h('button', { type: 'button', className: 'dem-iconbtn', title: '在应用内打开', 'aria-label': '在应用内打开', onClick: () => onOpenInApp(plane.url) }, h(Icon, { name: 'inapp' })),
            h('button', { type: 'button', className: 'dem-iconbtn', title: '在浏览器中打开', 'aria-label': '在浏览器中打开', onClick: () => onOpen(plane.url) }, h(Icon, { name: 'external' })),
            h(CopyButton, { text: plane.url, title: '复制地址' }))),
        h('div', { className: 'dem-accts' },
          h(AccountSummary, { plane, kind: 'web' }),
          h(AccountSummary, { plane, kind: 'backend' })));
    }
    function EnvCard({ env, onOpen, onOpenInApp, onOpenDetail, onEdit, onDeleted, compact: compactMode }) {
      const [confirm, setConfirm] = useState(false);
      const [error, setError] = useState('');
      const planes = (env && env.planes) || {};
      const remove = async () => {
        try { await deleteEnv(env.id); setError(''); setConfirm(false); if (onDeleted) onDeleted(env.id); }
        catch (e) { setError(e.message || String(e)); setConfirm(false); }
      };
      return h('div', { className: 'dem-envcard' + (compactMode ? ' dem-envcard-compact' : '') },
        h('div', { className: 'dem-envcard-head' },
          h('span', { className: 'dem-envcard-name', title: env.name, role: 'link', tabIndex: 0, onClick: onOpenDetail, onKeyDown: (e) => { if (e.key === 'Enter') onOpenDetail(); } }, env.name),
          h('span', { className: 'dem-badge dem-badge-ver' }, env.version || '—'),
          isServer(env) ? h('span', { className: 'dem-badge dem-badge-kind' }, '服务器') : null,
          env.missingAdminPassword ? h('span', { className: 'dem-badge dem-badge-warn', title: '缺少管理面 Web 密码，请编辑补填' }, '缺密码') : null,
          h('span', { className: 'dem-grow' }),
          (env.tags || []).map((tag) => h('span', { key: tag, className: 'dem-badge dem-badge-tag' }, tag))),
        h('div', { className: 'dem-envcard-meta' },
          h('span', { className: 'dem-id' }, env.id),
          env.updatedAt ? h('span', null, '更新于 ', formatTime(env.updatedAt)) : null,
          (env.versionHistory || []).length ? h('span', null, env.versionHistory.length + ' 个历史版本') : null),
        h('div', { className: 'dem-planes' },
          isServer(env)
            ? h(ServerRow, { env, onOpen, onOpenInApp })
            : visiblePlanes(planes).map((kind) => h(PlaneRow, { key: kind, kind, plane: planes[kind], onOpen, onOpenInApp }))),
        confirm ? h(ConfirmRow, { text: '确认删除环境「' + env.name + '」？密码将一并删除。', onConfirm: remove, onCancel: () => setConfirm(false) }) : null,
        h('div', { className: 'dem-envcard-foot' },
          h('div', { className: 'dem-row' },
            h('button', { type: 'button', className: 'dem-btn dem-btn-sm', onClick: onOpenDetail }, h(Icon, { name: 'info' }), '详情'),
            h('button', { type: 'button', className: 'dem-btn dem-btn-sm', onClick: onEdit }, h(Icon, { name: 'edit' }), '编辑')),
          h('div', { className: 'dem-row' },
            error ? h('span', { className: 'dem-inline-error', title: error }, error) : null,
            h('button', { type: 'button', className: 'dem-iconbtn dem-iconbtn-danger', title: '删除环境', 'aria-label': '删除环境', onClick: () => { setError(''); setConfirm(true); } }, h(Icon, { name: 'trash' })))));
    }

    // ---------------------------------------------------------------------------
    // 详情
    // ---------------------------------------------------------------------------
    /** 详情里的一个面：地址 + 操作按钮 + Web 登录 / 后端账号两块 */
    function PlaneDetail({ kind, plane, sec, onOpen, onOpenInApp }) {
      const name = h('span', { className: 'dem-plane-name' }, h('span', { className: 'dem-dot dem-dot-' + kind }), PLANE_LABEL[kind]);
      if (!plane || !plane.url) {
        return h('div', { className: 'dem-plane' },
          h('div', { className: 'dem-plane-head' }, name),
          h('div', { className: 'dem-plane-url-row' },
            h('span', { className: 'dem-plane-missing' }, '未配置'),
            h('span', { className: 'dem-muted' }, '请点击「编辑」补填' + PLANE_LABEL[kind] + '地址')));
      }
      return h('div', { className: 'dem-plane' },
        h('div', { className: 'dem-plane-head' },
          name,
          plane.web && plane.web.usernameSource === 'default' && plane.backend && plane.backend.usernameSource === 'default'
            ? h('span', { className: 'dem-muted', style: { fontSize: 12 } }, '账号使用默认值') : null),
        h('div', { className: 'dem-plane-url-row' },
          h('span', { className: 'dem-url', title: plane.url }, hostOf(plane.url), ' ', h('span', { className: 'dem-muted' }, displayUrl(plane.url).replace(hostOf(plane.url), '') || '')),
          h('span', { className: 'dem-plane-actions-lg' },
            h('button', { type: 'button', className: 'dem-btn dem-btn-sm dem-btn-primary', onClick: () => onOpen(plane.url) }, h(Icon, { name: 'external' }), '打开'),
            h('button', { type: 'button', className: 'dem-btn dem-btn-sm', onClick: () => onOpenInApp(plane.url) }, h(Icon, { name: 'inapp' }), '应用内打开'),
            h(CopyButton, { text: plane.url, title: '复制地址' }))),
        h('div', { className: 'dem-account-grid' },
          ACCOUNT_KINDS.map((ak) => h(AccountBlock, { key: ak, title: KIND_LABEL[ak], kind: ak, plane: kind, data: plane[ak], accounts: sec.accounts, revealed: sec.revealed, loading: sec.loading, onToggle: sec.toggle, onCopy: sec.copy }))));
    }
    /** 服务器详情：主机 / 登录方式 / 服务 + Web 控制台 + 系统账号 + 登录命令 */
    function ServerDetail({ env, sec, onOpen, onOpenInApp }) {
      const s = env.server || {};
      const host = s.host + (s.port ? ':' + s.port : '');
      const cmd = serverLoginCommand(env);
      const row = (label, value, extra) => h('div', { className: 'dem-account-row' }, h('span', { className: 'dem-account-label' }, label), value ? h('span', { className: 'dem-secret dem-secret-value' }, value) : h('span', { className: 'dem-muted' }, '—'), extra || null);
      return h('section', { className: 'dem-card' },
        h('h3', { className: 'dem-section-title' }, h('span', { className: 'dem-dot dem-dot-server' }), '服务器'),
        h('div', { className: 'dem-account-grid' },
          h('div', { className: 'dem-account' },
            row('主机', h('span', { className: 'dem-host' }, host), h(CopyButton, { text: host, title: '复制主机地址' })),
            row('登录方式', s.accessLabel || '—'),
            row('服务', s.service || '')),
          h(AccountBlock, { title: '系统账号', kind: 'server', plane: 'server', data: s.account, accounts: sec.accounts, revealed: sec.revealed, loading: sec.loading, onToggle: sec.toggle, onCopy: sec.copy })),
        s.consoleUrl ? h('div', { className: 'dem-plane-url-row', style: { marginTop: 12 } },
          h('span', { className: 'dem-account-label' }, 'Web 控制台'),
          h('span', { className: 'dem-url', title: s.consoleUrl }, s.consoleUrl),
          h('span', { className: 'dem-plane-actions-lg' },
            h('button', { type: 'button', className: 'dem-btn dem-btn-sm dem-btn-primary', onClick: () => onOpen(s.consoleUrl) }, h(Icon, { name: 'external' }), '打开控制台'),
            h('button', { type: 'button', className: 'dem-btn dem-btn-sm', onClick: () => onOpenInApp(s.consoleUrl) }, h(Icon, { name: 'inapp' }), '应用内打开'),
            h(CopyButton, { text: s.consoleUrl, title: '复制地址' }))) : null,
        cmd ? h('div', { className: 'dem-plane-url-row', style: { marginTop: 12 } },
          h('span', { className: 'dem-account-label' }, '登录命令'),
          h('div', { className: 'dem-cmd dem-grow' }, h('code', null, cmd)),
          h(CopyButton, { text: cmd, title: '复制登录命令' })) : null);
    }
    function EnvDetail({ env, onBack, onEdit, onDeleted, onOpen, onOpenInApp }) {
      const sec = useAccounts(env);
      const [confirm, setConfirm] = useState(false);
      const [error, setError] = useState('');
      const planes = env.planes || {};
      const remove = async () => {
        try { await deleteEnv(env.id); if (onDeleted) onDeleted(env.id); }
        catch (e) { setError(e.message || String(e)); setConfirm(false); }
      };
      return h('div', { className: 'dem-detail' },
        h('button', { type: 'button', className: 'dem-back', onClick: onBack }, h(Icon, { name: 'back' }), '返回环境列表'),
        h('div', { className: 'dem-detail-head' },
          h('div', { className: 'dem-detail-title' }, h('h2', null, env.name), h('span', { className: 'dem-badge dem-badge-ver' }, env.version || '—'),
            isServer(env) ? h('span', { className: 'dem-badge dem-badge-kind' }, '服务器') : null,
            (env.tags || []).map((tag) => h('span', { key: tag, className: 'dem-badge dem-badge-tag' }, tag))),
          h('div', { className: 'dem-detail-actions' },
            confirm ? null : h('button', { type: 'button', className: 'dem-btn', onClick: onEdit }, h(Icon, { name: 'edit' }), '编辑'),
            confirm ? null : h('button', { type: 'button', className: 'dem-btn dem-btn-danger', onClick: () => setConfirm(true) }, h(Icon, { name: 'trash' }), '删除'))),
        confirm ? h('div', { style: { marginTop: 8 } }, h(ConfirmRow, { text: '确认删除环境「' + env.name + '」？密码将一并删除。', onConfirm: remove, onCancel: () => setConfirm(false) })) : null,
        h('div', { className: 'dem-detail-sub' },
          h('span', { className: 'dem-id' }, env.id),
          env.createdAt ? h('span', null, '创建于 ', formatTime(env.createdAt)) : null,
          env.updatedAt ? h('span', null, '更新于 ', formatTime(env.updatedAt)) : null),
        env.missingAdminPassword ? h('div', { className: 'dem-error', role: 'alert' }, '缺少管理面 Web 密码：业务面 / 租户面 Web 密码与后端密码默认继承它，请点击「编辑」补填。') : null,
        error ? h('div', { className: 'dem-error', role: 'alert' }, error) : null,
        sec.error ? h('div', { className: 'dem-error', role: 'alert' }, sec.error) : null,
        isServer(env)
          ? h(ServerDetail, { env, sec, onOpen, onOpenInApp })
          : h('section', { className: 'dem-card' },
            h('h3', { className: 'dem-section-title' }, '访问地址与账号'),
            visiblePlanes(planes).map((kind) => h(PlaneDetail, { key: kind, kind, plane: planes[kind], sec, onOpen, onOpenInApp }))),
        h('section', { className: 'dem-card' },
          h('h3', { className: 'dem-section-title' }, '版本历史'),
          h(VersionTimeline, { env })),
        env.note ? h('section', { className: 'dem-card' }, h('h3', { className: 'dem-section-title' }, '备注'), h('p', { className: 'dem-note' }, env.note)) : null);
    }

    // ---------------------------------------------------------------------------
    // 表单
    // ---------------------------------------------------------------------------
    const PASSWORD_FIELDS = PLANE_ORDER.flatMap((p) => ACCOUNT_KINDS.map((k) => p + k[0].toUpperCase() + k.slice(1) + 'Password'));
    const OPTIONAL_PASSWORDS = PASSWORD_FIELDS.filter((k) => k !== 'adminWebPassword');
    const usernameKey = (plane, kind) => plane + kind[0].toUpperCase() + kind.slice(1) + 'Username';
    const EMPTY_FORM = { id: '', name: '', version: '', changeNote: '', kind: 'web', host: '', port: '', access: 'ssh', consoleUrl: '', service: '', serverUsername: '', serverPassword: '', businessUrl: '', adminUrl: '', tenantUrl: '', tags: '', note: '', clear: {} };
    for (const key of PASSWORD_FIELDS) EMPTY_FORM[key] = '';
    for (const plane of PLANE_ORDER) for (const kind of ACCOUNT_KINDS) EMPTY_FORM[usernameKey(plane, kind)] = '';
    function formFromEnv(env, settings) {
      const form = { ...EMPTY_FORM, clear: {},
        id: env.id, name: env.name || '', version: env.version || '', note: env.note || '', tags: (env.tags || []).join(', '),
        kind: isServer(env) ? 'server' : 'web' };
      const s = env.server || {};
      if (isServer(env)) {
        form.host = s.host || '';
        form.port = s.port || '';
        form.access = s.access || 'ssh';
        form.consoleUrl = s.consoleUrl || '';
        form.service = s.service || '';
        form.serverUsername = s.account && s.account.usernameSource === 'custom' ? s.account.username || '' : '';
      }
      for (const plane of PLANE_ORDER) {
        const data = planeOf(env, plane);
        form[plane + 'Url'] = data.url || '';
        for (const kind of ACCOUNT_KINDS) {
          const acc = data[kind] || {};
          form[usernameKey(plane, kind)] = acc.usernameSource === 'custom' ? acc.username || '' : '';
        }
      }
      form.settings = settings || DEFAULT_SETTINGS;
      return form;
    }
    /** 表单 → 保存输入。用户名：空 = 使用默认；密码：填写 = 设置，留空 = 保持，勾选「恢复默认」= 清除自设值 */
    function buildInput(form, isNew) {
      const opt = (v) => (isNew ? v || undefined : v);
      const server = form.kind === 'server';
      const input = {
        id: form.id.trim().toLowerCase(), name: form.name.trim(), version: form.version.trim(), kind: server ? 'server' : 'web',
        note: opt(form.note.trim()),
        tags: form.tags.split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean),
      };
      if (server) {
        input.host = (form.host || '').trim();
        const port = (form.port || '').trim();
        input.port = port ? Number(port) : isNew ? undefined : '';
        input.access = form.access || undefined;
        input.consoleUrl = opt((form.consoleUrl || '').trim());
        input.service = opt((form.service || '').trim());
        input.serverUsername = opt((form.serverUsername || '').trim());
        if (form.serverPassword) input.serverPassword = form.serverPassword;
        else if (!isNew && form.clear.serverPassword) input.serverPassword = '';
      } else {
        input.businessUrl = form.businessUrl.trim(); input.adminUrl = form.adminUrl.trim(); input.tenantUrl = opt(form.tenantUrl.trim());
        for (const plane of PLANE_ORDER) {
          if (plane === 'tenant' && !input.tenantUrl) continue;
          for (const kind of ACCOUNT_KINDS) {
            const key = usernameKey(plane, kind);
            input[key] = opt((form[key] || '').trim());
          }
        }
        for (const key of PASSWORD_FIELDS) {
          if (key.startsWith('tenant') && !input.tenantUrl) continue;
          const value = form[key];
          if (value) input[key] = value;
          else if (!isNew && form.clear[key]) input[key] = '';
        }
      }
      if (!isNew) input.changeNote = form.changeNote.trim();
      return input;
    }
    /** 一个面的账号字段组 */
    function PlaneAccountFields({ form, set, plane, isNew, adminMissing }) {
      const settings = form.settings || DEFAULT_SETTINGS;
      const isAdmin = plane === 'admin';
      const rows = [];
      const k = (suffix) => plane + '-' + suffix;
      rows.push(h(Field, { key: k('wu'), label: 'Web 账号', hint: '默认 ' + settings.webUsername },
        h('input', { className: 'dem-input', value: form[usernameKey(plane, 'web')], onChange: set(usernameKey(plane, 'web')), placeholder: settings.webUsername, autoComplete: 'off', spellCheck: false })));
      rows.push(h(Field, { key: k('wp'), label: 'Web 密码', required: isAdmin && (isNew || adminMissing), hint: isNew ? undefined : (isAdmin ? (adminMissing ? '尚未设置，必填' : '已设置，留空保持不变') : '留空则同管理面 Web 密码') },
        h('input', { className: 'dem-input', type: 'password', value: form[plane + 'WebPassword'], onChange: set(plane + 'WebPassword'), placeholder: isNew ? (isAdmin ? '必填' : '留空则同管理面') : (isAdmin ? (adminMissing ? '请填写' : '留空保持不变') : '留空保持不变'), autoComplete: 'new-password', required: isAdmin && (isNew || adminMissing) }),
        !isNew && !isAdmin ? h('label', { className: 'dem-check' }, h('input', { type: 'checkbox', checked: !!form.clear[plane + 'WebPassword'], disabled: !!form[plane + 'WebPassword'], onChange: set('clear.' + plane + 'WebPassword') }), '清除自设密码，恢复为同管理面') : null));
      rows.push(h(Field, { key: k('bu'), label: '后端账号', hint: '默认 ' + settings.backendUsername },
        h('input', { className: 'dem-input', value: form[usernameKey(plane, 'backend')], onChange: set(usernameKey(plane, 'backend')), placeholder: settings.backendUsername, autoComplete: 'off', spellCheck: false })));
      rows.push(h(Field, { key: k('bp'), label: '后端密码', hint: isNew ? undefined : '留空：默认后端密码，否则同管理面 Web 密码' },
        h('input', { className: 'dem-input', type: 'password', value: form[plane + 'BackendPassword'], onChange: set(plane + 'BackendPassword'), placeholder: isNew ? '留空则同管理面 Web 密码' : '留空保持不变', autoComplete: 'new-password' }),
        !isNew ? h('label', { className: 'dem-check' }, h('input', { type: 'checkbox', checked: !!form.clear[plane + 'BackendPassword'], disabled: !!form[plane + 'BackendPassword'], onChange: set('clear.' + plane + 'BackendPassword') }), '清除自设密码，恢复默认') : null));
      return rows;
    }
    function EnvForm({ initial, settings, onSaved, onCancel }) {
      const isNew = !initial;
      const [form, setForm] = useState(() => (initial ? formFromEnv(initial, settings) : { ...EMPTY_FORM, settings: settings || DEFAULT_SETTINGS }));
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState('');
      const set = (key, map) => (event) => {
        const target = event.target;
        const value = target.type === 'checkbox' ? target.checked : target.value;
        setForm((cur) => {
          if (key.startsWith('clear.')) { const name = key.slice(6); return { ...cur, clear: { ...cur.clear, [name]: value } }; }
          return { ...cur, [key]: map ? map(value) : value };
        });
      };
      const submit = async (event) => {
        event.preventDefault();
        if (busy) return;
        setBusy(true); setError('');
        try {
          const result = await saveEnv(buildInput(form, isNew), !isNew);
          if (onSaved) await onSaved(result.env, result.created);
        } catch (e) {
          setError(e.message || String(e));
        } finally { setBusy(false); }
      };
      const adminMissing = !isNew && !!initial.missingAdminPassword;
      const tenantOn = !!form.tenantUrl.trim();
      const serverOn = form.kind === 'server';
      const kindChanged = !isNew && serverOn !== isServer(initial);
      const kindControl = h(Field, { label: '环境类型', hint: '应用/系统：有业务面与管理面；服务器：单独的主机（如 DNS、跳板机）' },
        h('div', { className: 'dem-seg', role: 'radiogroup', 'aria-label': '环境类型' },
          ENV_KINDS.map((k) => h('button', { key: k, type: 'button', role: 'radio', 'aria-checked': form.kind === k, className: form.kind === k ? 'dem-seg-on' : '', onClick: () => setForm((cur) => ({ ...cur, kind: k })) }, ENV_KIND_LABELS[k]))),
        kindChanged ? h('span', { className: 'dem-hint', style: { marginTop: 4, color: 'var(--dem-warn-text)' } }, serverOn ? '切换为服务器后，原业务面 / 管理面的地址与密码将被清除。' : '切换为应用/系统后需重新填写管理面 Web 密码，原服务器密码将被清除。') : null);
      const serverFields = [
        h('div', { className: 'dem-form-section' }, h('span', { className: 'dem-dot dem-dot-server' }), '服务器', h('span', { className: 'dem-badge dem-badge-muted' }, '只需主机地址')),
        h(Field, { key: 'sv-host', label: '主机地址', required: true, hint: 'IP 或域名，可带端口；IPv6 用方括号' },
          h('input', { className: 'dem-input', value: form.host, onChange: set('host'), placeholder: '192.168.1.53 / dns.internal.example.com / [::1]', required: true, spellCheck: false })),
        h(Field, { key: 'sv-port', label: '端口', hint: 'SSH 22 / 远程桌面 3389 可省略' },
          h('input', { className: 'dem-input', value: form.port, onChange: set('port', (v) => v.replace(/[^\d]/g, '')), placeholder: '例如 22', inputMode: 'numeric' })),
        h(Field, { key: 'sv-access', label: '登录方式', hint: '决定「登录命令」的格式' },
          h('select', { className: 'dem-input', value: form.access, onChange: set('access') },
            Object.entries(SERVER_ACCESS_LABELS).map(([value, label]) => h('option', { key: value, value }, label)))),
        h(Field, { key: 'sv-console', label: 'Web 控制台地址', hint: '可选；填写后可一键打开' },
          h('input', { className: 'dem-input', type: 'url', value: form.consoleUrl, onChange: set('consoleUrl'), placeholder: 'https://host:8443', spellCheck: false })),
        h(Field, { key: 'sv-service', label: '服务说明', hint: '例如 DNS / DHCP、跳板机、备份' },
          h('input', { className: 'dem-input', value: form.service, onChange: set('service'), placeholder: '例如 DNS / DHCP' })),
        h(Field, { key: 'sv-user', label: '系统账号', hint: '默认 ' + settings.serverUsername },
          h('input', { className: 'dem-input', value: form.serverUsername, onChange: set('serverUsername'), placeholder: settings.serverUsername, autoComplete: 'off', spellCheck: false })),
        h(Field, { key: 'sv-pass', label: '密码', hint: isNew ? '可选；留空则使用默认服务器密码' : '留空保持不变' },
          h('input', { className: 'dem-input', type: 'password', value: form.serverPassword, onChange: set('serverPassword'), placeholder: isNew ? '可选' : '留空保持不变', autoComplete: 'new-password' }),
          !isNew ? h('label', { className: 'dem-check' }, h('input', { type: 'checkbox', checked: !!form.clear.serverPassword, disabled: !!form.serverPassword, onChange: set('clear.serverPassword') }), '清除自设密码，恢复默认') : null),
      ];
      const planeFields = [
        h('div', { className: 'dem-form-section' }, h('span', { className: 'dem-dot dem-dot-admin' }), '管理面', h('span', { className: 'dem-badge dem-badge-warn' }, 'Web 密码必填'), h('span', { className: 'dem-muted', style: { fontWeight: 400 } }, '其他密码默认继承管理面 Web 密码')),
        h(Field, { key: 'admin-url', label: '管理面地址', required: true },
          h('input', { className: 'dem-input', type: 'url', value: form.adminUrl, onChange: set('adminUrl'), placeholder: 'https://admin.example.com', required: true, spellCheck: false })),
        ...PlaneAccountFields({ form, set, plane: 'admin', isNew, adminMissing }),

        h('div', { className: 'dem-form-section' }, h('span', { className: 'dem-dot dem-dot-business' }), '业务面'),
        h(Field, { key: 'biz-url', label: '业务面地址', required: true },
          h('input', { className: 'dem-input', type: 'url', value: form.businessUrl, onChange: set('businessUrl'), placeholder: 'https://app.example.com', required: true, spellCheck: false })),
        ...PlaneAccountFields({ form, set, plane: 'business', isNew, adminMissing }),

        h('div', { className: 'dem-form-section' }, h('span', { className: 'dem-dot dem-dot-tenant' }), '租户面', h('span', { className: 'dem-badge dem-badge-muted' }, '可选')),
        h(Field, { key: 'tenant-url', label: '租户面地址', hint: tenantOn ? undefined : '填写地址后可配置租户面账号' },
          h('input', { className: 'dem-input', type: 'url', value: form.tenantUrl, onChange: set('tenantUrl'), placeholder: 'https://tenant.example.com', spellCheck: false })),
        ...(tenantOn ? PlaneAccountFields({ form, set, plane: 'tenant', isNew, adminMissing }) : []),
      ];
      return h('form', { className: 'dem-card', onSubmit: submit, autoComplete: 'off' },
        h('h3', { className: 'dem-section-title' }, isNew ? '新建环境' : '编辑环境'),
        error ? h('div', { className: 'dem-error', role: 'alert' }, error) : null,
        h('div', { className: 'dem-form-grid' },
          h('div', { className: 'dem-form-section' }, '基本信息'),
          kindControl,
          h(Field, { label: '环境标识', hint: isNew ? '小写字母、数字、连字符，保存后不可修改' : undefined, required: isNew },
            h('input', { className: 'dem-input', value: form.id, onChange: set('id', (v) => v.toLowerCase()), placeholder: isNew ? (serverOn ? '例如 dns、jump、backup' : '例如 dev、test、uat、prod') : '', required: isNew, disabled: !isNew, spellCheck: false })),
          h(Field, { label: '环境名称', required: true },
            h('input', { className: 'dem-input', value: form.name, onChange: set('name'), placeholder: serverOn ? '例如 DNS 服务器、跳板机' : '例如 开发环境', required: true })),
          h(Field, { label: '当前版本', hint: isNew ? undefined : '修改版本号需填写变更说明' },
            h('input', { className: 'dem-input', value: form.version, onChange: set('version'), placeholder: '例如 v1.2.0' })),
          isNew ? null : h(Field, { label: '版本变更说明', hint: form.version !== (initial.version || '') ? '版本号已变化，将记入历史' : '仅在版本号变化时记录' },
            h('input', { className: 'dem-input', value: form.changeNote, onChange: set('changeNote'), placeholder: '例如 升级到 2.3 发行版' })),
          h(Field, { label: '标签', hint: '逗号分隔' },
            h('input', { className: 'dem-input', value: form.tags, onChange: set('tags'), placeholder: serverOn ? '例如 基础设施, 机房A' : '例如 生产, 华东' })),
          h(Field, { label: '备注', span: true },
            h('textarea', { className: 'dem-input', value: form.note, onChange: set('note'), placeholder: '部署信息、联系人、注意事项等', rows: 2 })),
          ...(serverOn ? serverFields : planeFields)),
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
            h('div', { className: 'dem-form-section' }, '应用 / 系统'),
            h(Field, { label: '默认 Web 账号', hint: '留空恢复 admin' },
              h('input', { className: 'dem-input', value: form.webUsername, onChange: set('webUsername'), placeholder: DEFAULT_SETTINGS.webUsername, autoComplete: 'off', spellCheck: false })),
            h(Field, { label: '默认后端账号', hint: '留空恢复 sopuser' },
              h('input', { className: 'dem-input', value: form.backendUsername, onChange: set('backendUsername'), placeholder: DEFAULT_SETTINGS.backendUsername, autoComplete: 'off', spellCheck: false })),
            h(Field, { label: '默认后端密码', hint: settings.hasDefaultBackendPassword ? '已设置；留空保持不变' : '未设置；后端密码默认同管理面 Web 密码', span: true },
              h('input', { className: 'dem-input', type: 'password', value: form.backendPassword, onChange: set('backendPassword'), placeholder: settings.hasDefaultBackendPassword ? '留空保持不变' : '可选', autoComplete: 'new-password' }),
              settings.hasDefaultBackendPassword ? h('label', { className: 'dem-check' }, h('input', { type: 'checkbox', checked: form.clearDefault, disabled: !!form.backendPassword, onChange: set('clearDefault') }), '清除默认后端密码（恢复为同管理面 Web 密码）') : null),
            h('div', { className: 'dem-form-section' }, '服务器'),
            h(Field, { label: '默认服务器账号', hint: '留空恢复 root' },
              h('input', { className: 'dem-input', value: form.serverUsername, onChange: set('serverUsername'), placeholder: DEFAULT_SETTINGS.serverUsername, autoComplete: 'off', spellCheck: false })),
            h(Field, { label: '默认服务器密码', hint: settings.hasDefaultServerPassword ? '已设置；留空保持不变' : '未设置；服务器密码默认不继承', span: true },
              h('input', { className: 'dem-input', type: 'password', value: form.serverPassword, onChange: set('serverPassword'), placeholder: settings.hasDefaultServerPassword ? '留空保持不变' : '可选', autoComplete: 'new-password' }),
              settings.hasDefaultServerPassword ? h('label', { className: 'dem-check' }, h('input', { type: 'checkbox', checked: form.clearServerDefault, disabled: !!form.serverPassword, onChange: set('clearServerDefault') }), '清除默认服务器密码') : null)),
          h('div', { className: 'dem-hint' }, '未单独设置账号的环境使用以上默认值；各环境仍可在编辑时覆盖。'),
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
    function matches(env, query) {
      if (!query) return true;
      const planes = env.planes || {};
      const s = env.server || {};
      const haystack = [env.id, env.name, env.version, env.note, env.kindLabel, s.host, s.port, s.service, s.accessLabel, s.account && s.account.username]
        .concat(env.tags || [])
        .concat(PLANE_ORDER.flatMap((p) => [(planes[p] && planes[p].url) || '', (planes[p] && planes[p].web && planes[p].web.username) || '', (planes[p] && planes[p].backend && planes[p].backend.username) || '']))
        .filter(Boolean).join('\n').toLowerCase();
      return query.toLowerCase().split(/\s+/).filter(Boolean).every((word) => haystack.includes(word));
    }
    function Stats({ envs }) {
      const items = [
        ['环境总数', envs.length, false],
        ['服务器', envs.filter((e) => isServer(e)).length, false],
        ['含租户面', envs.filter((e) => e.planes && e.planes.tenant).length, false],
        ['缺少管理面密码', envs.filter((e) => e.missingAdminPassword).length, true],
      ];
      return h('div', { className: 'dem-stats' }, items.map(([label, n, warn]) => h('div', { key: label, className: 'dem-stat' },
        h('div', { className: 'dem-stat-num' + (warn && n ? ' dem-stat-warn' : '') }, n), h('div', { className: 'dem-stat-label' }, label))));
    }
    function EnvPage({ ctx }) {
      const [envs, setEnvs] = useState([]);
      const [settings, setSettings] = useState(DEFAULT_SETTINGS);
      const [loading, setLoading] = useState(true);
      const [error, setError] = useState('');
      const [query, setQuery] = useState('');
      const [tag, setTag] = useState('');
      const [view, setView] = useState({ kind: 'list' });
      const [showSettings, setShowSettings] = useState(false);
      const applyList = useCallback((result) => { setEnvs(result.envs); setSettings(result.settings); }, []);
      const reload = useCallback(async () => {
        setLoading(true);
        try { applyList(await fetchEnvs()); setError(''); }
        catch (e) { setError(e.message || String(e)); }
        finally { setLoading(false); }
      }, [applyList]);
      useEffect(() => {
        let alive = true;
        fetchEnvs().then((result) => { if (alive) { applyList(result); setError(''); } }, (e) => { if (alive) setError(e.message || String(e)); }).finally(() => { if (alive) setLoading(false); });
        const onVisible = () => { if (document.visibilityState === 'visible') reload(); };
        document.addEventListener('visibilitychange', onVisible);
        const info = ctx && ctx.layout && ctx.layout.panelInfo;
        let unsub;
        if (info && typeof info.subscribe === 'function') {
          // 仅在「切回本面板」时刷新，避免订阅建立时的首次通知与挂载加载重复请求
          let prev = activePanel(ctx);
          unsub = info.subscribe(() => { const now = activePanel(ctx); if (now !== prev && now === PANEL_ID) reload(); prev = now; });
        }
        return () => { alive = false; document.removeEventListener('visibilitychange', onVisible); if (typeof unsub === 'function') unsub(); };
      }, []); // eslint-disable-line react-hooks/exhaustive-deps
      const allTags = useMemo(() => Array.from(new Set(envs.flatMap((e) => e.tags || []))).sort(), [envs]);
      const filtered = useMemo(() => envs.filter((e) => (!tag || (e.tags || []).includes(tag)) && matches(e, query)), [envs, tag, query]);
      const openInApp = (url) => jumpInAppFromPage(ctx, url);
      const openExternal = (url) => jump(ctx, url, true);
      const current = view.id ? envs.find((e) => e.id === view.id) : undefined;
      const dialog = showSettings ? h(SettingsDialog, { settings, onClose: () => setShowSettings(false), onSaved: async () => { await reload(); } }) : null;
      if (view.kind === 'new') {
        return h('div', { className: 'dem-page' }, h('div', { className: 'dem-page-inner' },
          h('button', { type: 'button', className: 'dem-back', onClick: () => setView({ kind: 'list' }) }, h(Icon, { name: 'back' }), '返回环境列表'),
          h(EnvForm, { settings, onSaved: async (env) => { await reload(); setView({ kind: 'detail', id: env.id }); }, onCancel: () => setView({ kind: 'list' }) })), dialog);
      }
      if (view.kind === 'edit' || view.kind === 'detail') {
        if (current) {
          return h('div', { className: 'dem-page' }, h('div', { className: 'dem-page-inner' },
            view.kind === 'detail'
              ? h(EnvDetail, { env: current, onBack: () => setView({ kind: 'list' }), onEdit: () => setView({ kind: 'edit', id: current.id }), onDeleted: () => { setView({ kind: 'list' }); reload(); }, onOpen: openExternal, onOpenInApp: openInApp })
              : h(EnvForm, { initial: current, settings, onSaved: async (env) => { await reload(); setView({ kind: 'detail', id: env.id }); }, onCancel: () => setView({ kind: 'detail', id: current.id }) })), dialog);
        }
        if (loading) return h('div', { className: 'dem-page' }, h('div', { className: 'dem-page-inner' }, h('div', { className: 'dem-loading' }, h('div', { className: 'dem-skeleton', style: { width: 160 } }), h('div', { className: 'dem-skeleton dem-skeleton-card' }))));
        return h('div', { className: 'dem-page' }, h('div', { className: 'dem-page-inner' },
          h('button', { type: 'button', className: 'dem-back', onClick: () => setView({ kind: 'list' }) }, h(Icon, { name: 'back' }), '返回环境列表'),
          h('div', { className: 'dem-empty' }, h('div', { className: 'dem-empty-title' }, '环境不存在或已被删除'))));
      }
      return h('div', { className: 'dem-page' }, h('div', { className: 'dem-page-inner' },
        h('div', { className: 'dem-page-head' },
          h('div', { className: 'dem-grow' },
            h('h1', { className: 'dem-page-title' }, '环境管理'),
            h('div', { className: 'dem-page-sub' },
              loading && !envs.length ? '正在加载…' : '共 ' + envs.length + ' 个环境' + (filtered.length !== envs.length ? '，筛选出 ' + filtered.length + ' 个' : ''),
              h('span', { className: 'dem-muted' }, '· 默认账号 Web ' + settings.webUsername + ' / 后端 ' + settings.backendUsername + ' / 服务器 ' + settings.serverUsername))),
          h('div', { className: 'dem-page-actions' },
            h('button', { type: 'button', className: 'dem-btn', title: '默认账号', onClick: () => setShowSettings(true) }, h(Icon, { name: 'gear' }), '默认账号'),
            h('button', { type: 'button', className: 'dem-btn', disabled: loading, onClick: reload }, h(Icon, { name: 'refresh' }), '刷新'),
            h('button', { type: 'button', className: 'dem-btn dem-btn-primary', onClick: () => setView({ kind: 'new' }) }, h(Icon, { name: 'plus' }), '新建环境'))),
        h('div', { className: 'dem-toolbar' },
          h(SearchBox, { value: query, onChange: setQuery, placeholder: '搜索名称、地址、账号或标签' }),
          allTags.length ? h('div', { className: 'dem-chips' },
            h('button', { type: 'button', className: 'dem-chip' + (tag ? '' : ' dem-chip-on'), onClick: () => setTag('') }, '全部'),
            allTags.map((t) => h('button', { key: t, type: 'button', className: 'dem-chip' + (tag === t ? ' dem-chip-on' : ''), onClick: () => setTag(tag === t ? '' : t) }, t))) : null),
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
              ? h('div', { className: 'dem-empty' }, h('div', { className: 'dem-empty-title' }, '没有匹配的环境'), h('div', null, '换个关键词或标签试试'))
              : h('div', null,
                h(Stats, { envs: filtered }),
                h('div', { className: 'dem-grid' }, filtered.map((env) => h(EnvCard, { key: env.id, env, onOpen: openExternal, onOpenInApp: openInApp, onOpenDetail: () => setView({ kind: 'detail', id: env.id }), onEdit: () => setView({ kind: 'edit', id: env.id }), onDeleted: reload })))),
        h('div', { className: 'dem-hint' }, '账号规则：Web 账号默认 ' + settings.webUsername + '，后端账号默认 ' + settings.backendUsername + '，服务器系统账号默认 ' + settings.serverUsername + '；管理面 Web 密码必填，业务面 / 租户面 Web 密码留空时同管理面，后端密码留空时取默认后端密码、否则同管理面 Web 密码；服务器密码留空时取默认服务器密码。地址栏：↗ 系统浏览器打开，⊡ 应用内打开，⧉ 复制；服务器类型 ⧉ 复制登录命令。密码保存在 DSH 凭据库中，仅点击「显示」或「复制」时读取。对话中可用 /env 或 env_* 工具查询与修改。')), dialog);
    }
    function EnvPanel({ ctx }) {
      const [envs, setEnvs] = useState([]);
      const [settings, setSettings] = useState(DEFAULT_SETTINGS);
      const [loading, setLoading] = useState(true);
      const [error, setError] = useState('');
      const [query, setQuery] = useState('');
      const [editing, setEditing] = useState(null); // 'new' | env
      const reload = useCallback(async () => {
        try { const r = await fetchEnvs(); setEnvs(r.envs); setSettings(r.settings); setError(''); }
        catch (e) { setError(e.message || String(e)); }
        finally { setLoading(false); }
      }, []);
      useEffect(() => { let alive = true; fetchEnvs().then((r) => { if (alive) { setEnvs(r.envs); setSettings(r.settings); } }, (e) => { if (alive) setError(e.message || String(e)); }).finally(() => { if (alive) setLoading(false); }); return () => { alive = false; }; }, []);
      const filtered = envs.filter((e) => matches(e, query));
      if (editing === 'new') {
        return h('div', { className: 'dem-panel dem-panel-form' },
          h('button', { type: 'button', className: 'dem-back', onClick: () => setEditing(null) }, h(Icon, { name: 'back' }), '返回'),
          h(EnvForm, { settings, onSaved: async () => { await reload(); setEditing(null); }, onCancel: () => setEditing(null) }));
      }
      if (editing && typeof editing === 'object') {
        const current = envs.find((e) => e.id === editing.id) || editing;
        return h('div', { className: 'dem-panel dem-panel-form' },
          h('button', { type: 'button', className: 'dem-back', onClick: () => setEditing(null) }, h(Icon, { name: 'back' }), '返回'),
          h(EnvForm, { initial: current, settings, onSaved: async () => { await reload(); setEditing(null); }, onCancel: () => setEditing(null) }));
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
        h('div', { className: 'dem-grid dem-grid-1' }, filtered.map((env) => h(EnvCard, { key: env.id, env, compact: true, onOpen: (url) => jump(ctx, url, true), onOpenInApp: (url) => jump(ctx, url, false), onOpenDetail: () => openMainPage(ctx), onEdit: () => setEditing(env), onDeleted: reload }))),
        h('div', { className: 'dem-hint', style: { marginTop: 12 } }, '默认账号 Web ' + settings.webUsername + ' / 后端 ' + settings.backendUsername + ' / 服务器 ' + settings.serverUsername + '。点击「完整页面」查看详情、账号密码与版本历史。'));
    }
    function OpenButton({ ctx }) {
      return h('button', { type: 'button', className: 'dem-btn dem-header-btn', title: '环境管理', onClick: () => openMainPage(ctx) }, h(PanelIcon, { size: 14 }), '环境');
    }

    // ---------------------------------------------------------------------------
    // 注册
    // ---------------------------------------------------------------------------
    return {
      inject: ['slots', 'layout'],
      __internals: { EnvPage, EnvDetail, EnvCard, EnvForm, EnvPanel, OpenButton, PanelIcon, PlaneDetail, PlaneRow, ServerDetail, ServerRow, VersionTimeline, SettingsDialog, AccountSummary, Stats, buildInput, formFromEnv, serverLoginCommand, isServer, jump, jumpInAppFromPage, openMainPage, openPanel, api, fetchEnvs, getAccounts, saveSettings, formatTime, matches, PANEL_ID, KIND, ICONS, CSS, DEFAULT_SETTINGS, ENV_KINDS, SERVER_ACCESS_LABELS },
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
        // 整页主面板 + 左侧导航入口
        effect('env-manager: 主面板', () => ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID, inject: () => ({ ctx }) }, EnvPage)));
        effect('env-manager: 导航入口', () => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id: PANEL_ID, order: 20, label: () => '环境管理' }, PanelIcon)));
        // 右侧栏标签页 + 会话标题栏按钮（服务存在时才注册）
        const withSidebar = (scoped) => {
          effect('env-manager: 右侧栏标签', () => scoped.sidebarRightTabs.register({
            id: PKG, kind: KIND, priority: 'extension', title: () => '环境管理',
            guide: [{ id: PKG + ':open', order: 10, title: () => '环境管理', description: () => '查看环境地址、账号密码与版本历史，一键跳转业务面 / 管理面 / 租户面。' }],
          }));
          effect('env-manager: 右侧栏面板', () => scoped.slots.inject('sidebar.right.pane.tab', () => scoped.slots.register({ name: 'sidebar.right.pane.tab', key: PKG, inject: () => ({ ctx: scoped }) }, EnvPanel)));
          effect('env-manager: 标题栏按钮', () => scoped.slots.inject('conversation.session.header.actions', () => scoped.slots.register({ name: 'conversation.session.header.actions', id: 'env-manager-open', order: 50, inject: (sessionId) => ({ ctx: scoped, sessionId }) }, OpenButton)));
        };
        if (typeof ctx.inject === 'function') ctx.inject(['sidebarRight', 'sidebarRightTabs'], withSidebar);
        else if (ctx.sidebarRight && ctx.sidebarRightTabs) withSidebar(ctx);
      },
    };
  },
});
