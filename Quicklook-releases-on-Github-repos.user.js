// ==UserScript==
// @name         Quicklook releases on Github Repos
// @name:en      Quicklook releases on Github Repos
// @namespace    https://github.com/
// @icon         https://github.githubassets.com/favicons/favicon.png
// @icon64       https://github.githubassets.com/assets/pinned-octocat-093da3e6fa40.svg
// @updateURL    https://raw.githubusercontent.com/cilxe/JavaScriptProjects/main/Quicklook-releases-on-Github-repos.user.js
// @downloadURL  https://raw.githubusercontent.com/cilxe/JavaScriptProjects/main/Quicklook-releases-on-Github-repos.user.js
// @version      1.2.3
// @description  在 GitHub 仓库主页 Public 标签右侧增加 Releases 按钮，点击居中弹窗显示 Release 页内容（随主页预加载）
// @description:en Add a Releases button next to the Public label on a GitHub repository home page; clicking it opens a centered modal showing the Releases page (preloaded with the home page)
// @author       cilxe
// @match        https://github.com/*/*
// @run-at       document-idle
// @license      MIT
// @noframes
// ==/UserScript==

/*
 * 功能说明
 * - 在仓库主页（/owner/repo 及 /owner/repo/tree/* 代码树页）注入按钮，位置在 Public / Private 标签右侧。
 * - 页面加载后（空闲时）预拉取该仓库的 /releases 页并缓存，点击时立即弹窗。
 * - 弹窗效果对齐 GitHub 右上角「Appearance settings」对话框：居中、标题栏、右上关闭按钮。
 * - 弹窗内有 Releases 页同款工具栏（侧边栏开关 + 标题），点开左侧抽屉导航：
 *   Releases / Tags 切换（弹窗内换页）与「On this page」目录（点击滚动定位）。
 * - 支持 GitHub Turbo 单页跳转：导航后自动在新仓库主页重新注入并预加载。
 */
(function () {
  'use strict';

  var BUTTON_ID = 'gh-rel-btn';
  var MODAL_ID = 'gh-rel-modal';
  var STYLE_ID = 'gh-rel-style';
  var LOCK_CLASS = 'gh-rel-lock';

  var RESERVED_OWNERS = new Set([
    'about', 'account', 'admin', 'apps', 'blog', 'business', 'careers',
    'collections', 'compare', 'dashboard', 'developer', 'enterprise',
    'explore', 'features', 'github', 'home', 'issues', 'login', 'logout',
    'marketplace', 'new', 'notifications', 'orgs', 'pricing', 'pulls',
    'search', 'security', 'settings', 'signup', 'solutions', 'team',
    'terms', 'topics', 'trending', 'user', 'users', 'watch'
  ]);

  // key: owner/repo（小写） -> { repo, kind, status, data, error, promise }
  var repoCache = new Map();
  var tagsCache = new Map();
  // expanded_assets 片段 URL -> Promise<string>
  var assetCache = new Map();
  var scheduledPreloads = new Set();
  var scheduledTagsPreloads = new Set();

  var modalEl = null;
  var modalPanelEl = null;
  var modalTitleEl = null;
  var modalBodyEl = null;
  var modalExtLinkEl = null;
  var modalCloseBtnEl = null;
  var modalRefreshBtnEl = null;
  var modalToggleBtnEl = null;
  var modalToolbarTitleEl = null;
  var modalDrawerEl = null;
  var modalDrawerScrimEl = null;
  var modalDrawerCloseBtnEl = null;
  var modalNavReleasesBtnEl = null;
  var modalNavTagsBtnEl = null;
  var modalTocEl = null;
  var modalOpen = false;
  var drawerOpen = false;
  var modalSeq = 0;
  var modalCurrentEntry = null;
  var modalCurrentKind = 'releases';
  var modalTargets = [];
  var modalToc = [];
  var lastTriggerEl = null;
  var observerStarted = false;
  var ensureTimer = null;

  /* ---------------- 仓库路径解析 ---------------- */

  function parseRepoPath(pathname) {
    var parts = (pathname || location.pathname).split('/').filter(Boolean).map(function (s) {
      try { return decodeURIComponent(s); } catch (e) { return s; }
    });
    var isRepoRoot = parts.length === 2;
    // /tree/<branch> 也是仓库主页（如 /tree/master），分支名带 / 时段数更多，一并匹配
    var isTreePage = parts.length >= 4 && parts[2] === 'tree';
    if (!isRepoRoot && !isTreePage) return null;
    var owner = parts[0];
    var repo = parts[1].replace(/\.git$/i, '');
    if (!owner || !repo) return null;
    if (RESERVED_OWNERS.has(owner.toLowerCase())) return null;
    if (owner.indexOf('.') !== -1) return null;
    return {
      owner: owner,
      repo: repo,
      full: owner + '/' + repo,
      key: (owner + '/' + repo).toLowerCase()
    };
  }

  function releasesUrlOf(repo) {
    return location.origin + '/' + encodeURIComponent(repo.owner) + '/' +
      encodeURIComponent(repo.repo) + '/releases';
  }

  function tagsUrlOf(repo) {
    return location.origin + '/' + encodeURIComponent(repo.owner) + '/' +
      encodeURIComponent(repo.repo) + '/tags';
  }

  function cacheFor(kind) {
    return kind === 'tags' ? tagsCache : repoCache;
  }

  /* ---------------- 样式 ---------------- */

  var CSS_TEXT = [
    'html.' + LOCK_CLASS + '{overflow:hidden !important}',
    '#' + BUTTON_ID + '{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 12px;margin-left:4px;vertical-align:middle;white-space:nowrap;font:inherit;font-size:14px;font-weight:500;line-height:1;color:var(--fgColor-muted,#59636e);background:transparent;border:1px solid var(--borderColor-default,#d1d9e0);border-radius:999px;cursor:pointer;transition:color .15s ease,border-color .15s ease,background-color .15s ease}',
    '#' + BUTTON_ID + ':hover{color:var(--fgColor-default,#1f2328);border-color:var(--borderColor-neutral-emphasis-plus,#59636e);background:var(--bgColor-muted,#f6f8fa)}',
    '#' + BUTTON_ID + ':focus-visible{outline:2px solid var(--borderColor-accent-emphasis,#0969da);outline-offset:1px}',
    '#' + BUTTON_ID + ' svg{flex:none}',
    '.' + MODAL_ID + '-overlay{position:fixed;inset:0;z-index:10000;display:flex;align-items:center;justify-content:center;background:rgba(31,35,40,.5);animation:gh-rel-fade .18s ease both}',
    '.' + MODAL_ID + '-overlay[hidden]{display:none !important}',
    '@keyframes gh-rel-fade{from{opacity:0}to{opacity:1}}',
    '@keyframes gh-rel-pop{from{opacity:0;transform:translateY(8px) scale(.98)}to{opacity:1;transform:translateY(0) scale(1)}}',
    '.gh-rel-panel{position:relative;display:flex;flex-direction:column;width:min(940px,calc(100vw - 32px));height:min(86vh,920px);color:var(--fgColor-default,#1f2328);background:var(--bgColor-default,#ffffff);border:1px solid var(--borderColor-default,#d1d9e0);border-radius:12px;box-shadow:0 16px 70px rgba(31,35,40,.35),0 4px 16px rgba(31,35,40,.2);overflow:hidden;animation:gh-rel-pop .18s ease both}',
    '.gh-rel-header{display:flex;align-items:center;gap:8px;padding:14px 12px 14px 20px;border-bottom:1px solid var(--borderColor-muted,rgba(31,35,40,.12));flex:none}',
    '.gh-rel-title{flex:1;min-width:0;margin:0;font-size:16px;font-weight:600;line-height:1.4;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.gh-rel-icon-btn{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;flex:none;padding:0;font:inherit;font-size:15px;line-height:1;color:var(--fgColor-muted,#59636e);background:transparent;border:0;border-radius:6px;cursor:pointer;text-decoration:none}',
    '.gh-rel-icon-btn:hover{color:var(--fgColor-default,#1f2328);background:var(--bgColor-muted,#f6f8fa)}',
    '.gh-rel-icon-btn:focus-visible{outline:2px solid var(--borderColor-accent-emphasis,#0969da);outline-offset:1px}',
    '.gh-rel-body{flex:1;overflow-y:auto;padding:20px 24px 28px;font-size:14px;line-height:1.5;color:var(--fgColor-default,#1f2328);overscroll-behavior:contain}',
    '.gh-rel-body section section{margin-bottom:24px}',
    '.gh-rel-body .include-fragment,.gh-rel-assets{font-size:14px}',
    '.gh-rel-assets-fallback{margin:8px 0 0;font-size:13px}',
    '.gh-rel-state{display:flex;flex-direction:column;align-items:center;gap:14px;padding:64px 16px;text-align:center;color:var(--fgColor-muted,#59636e)}',
    '.gh-rel-state p{margin:0}',
    '.gh-rel-state .gh-rel-state-title{font-size:15px;font-weight:600;color:var(--fgColor-default,#1f2328)}',
    '.gh-rel-spinner{width:32px;height:32px;border-radius:50%;border:3px solid var(--borderColor-default,#d1d9e0);border-top-color:var(--fgColor-muted,#59636e);animation:gh-rel-spin .7s linear infinite}',
    '@keyframes gh-rel-spin{to{transform:rotate(360deg)}}',
    '.gh-rel-retry{padding:5px 14px;font:inherit;font-size:13px;font-weight:500;color:var(--fgColor-default,#1f2328);background:var(--bgColor-muted,#f6f8fa);border:1px solid var(--borderColor-default,#d1d9e0);border-radius:6px;cursor:pointer}',
    '.gh-rel-retry:hover{border-color:var(--borderColor-neutral-emphasis-plus,#59636e)}',
    '.gh-rel-state a{color:var(--fgColor-accent,#0969da)}',
    '.gh-rel-toolbar{display:flex;align-items:center;gap:10px;padding:10px 16px 10px 14px;border-bottom:1px solid var(--borderColor-muted,rgba(31,35,40,.12));flex:none}',
    '.gh-rel-toolbar-title{margin:0;font-size:20px;font-weight:600;line-height:1.3;color:var(--fgColor-default,#1f2328)}',
    '.gh-rel-toggle-btn{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;flex:none;padding:0;color:var(--fgColor-muted,#59636e);background:transparent;border:1px solid var(--borderColor-default,#d1d9e0);border-radius:6px;cursor:pointer}',
    '.gh-rel-toggle-btn:hover{color:var(--fgColor-default,#1f2328);background:var(--bgColor-muted,#f6f8fa)}',
    '.gh-rel-toggle-btn:focus-visible{outline:2px solid var(--borderColor-accent-emphasis,#0969da);outline-offset:1px}',
    '.gh-rel-drawer-scrim{position:absolute;inset:0;z-index:20;background:rgba(31,35,40,.35)}',
    '.gh-rel-drawer-scrim[hidden]{display:none !important}',
    '.gh-rel-drawer{position:absolute;top:0;left:0;bottom:0;z-index:21;width:min(320px,86%);display:flex;flex-direction:column;color:var(--fgColor-default,#1f2328);background:var(--bgColor-default,#ffffff);border-right:1px solid var(--borderColor-default,#d1d9e0);box-shadow:12px 0 32px rgba(31,35,40,.18);transform:translateX(-105%);visibility:hidden;transition:transform .2s ease,visibility 0s linear .2s}',
    '.gh-rel-drawer.is-open{transform:translateX(0);visibility:visible;transition:transform .2s ease}',
    '.gh-rel-nav-scroll{flex:1;overflow-y:auto;padding-bottom:16px;overscroll-behavior:contain}',
    '.gh-rel-nav-head{display:flex;align-items:center;gap:8px;padding:16px 12px 12px 20px;flex:none}',
    '.gh-rel-nav-head-title{flex:1;min-width:0;font-size:16px;font-weight:600;line-height:1.4;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.gh-rel-nav-list{display:flex;flex-direction:column;gap:2px;padding:4px 12px;flex:none}',
    '.gh-rel-nav-item{position:relative;display:flex;align-items:center;gap:10px;width:100%;padding:7px 10px 7px 12px;font:inherit;font-size:14px;text-align:left;color:var(--fgColor-default,#1f2328);background:transparent;border:0;border-radius:6px;cursor:pointer}',
    '.gh-rel-nav-item:hover{background:var(--bgColor-muted,#f6f8fa)}',
    '.gh-rel-nav-item:focus-visible{outline:2px solid var(--borderColor-accent-emphasis,#0969da);outline-offset:1px}',
    '.gh-rel-nav-item.is-current{background:var(--bgColor-muted,#f6f8fa);font-weight:600}',
    '.gh-rel-nav-item.is-current::before{content:"";position:absolute;left:-12px;top:6px;bottom:6px;width:3px;border-radius:0 3px 3px 0;background:var(--borderColor-accent-emphasis,#0969da)}',
    '.gh-rel-nav-divider{margin:12px 20px;border:0;border-top:1px solid var(--borderColor-muted,rgba(31,35,40,.12))}',
    '.gh-rel-toc-head{display:flex;align-items:center;gap:8px;padding:2px 20px 8px;font-size:14px;font-weight:600;color:var(--fgColor-muted,#59636e)}',
    '.gh-rel-toc-list{list-style:none;margin:0;padding:0 12px}',
    '.gh-rel-toc-item{display:block;width:100%;padding:9px 10px 9px 12px;font:inherit;font-size:14px;line-height:1.4;text-align:left;color:var(--fgColor-default,#1f2328);background:transparent;border:0;border-radius:6px;cursor:pointer}',
    '.gh-rel-toc-item:hover{background:var(--bgColor-muted,#f6f8fa)}',
    '.gh-rel-toc-item:focus-visible{outline:2px solid var(--borderColor-accent-emphasis,#0969da);outline-offset:1px}',
    '.gh-rel-toc-empty{padding:6px 12px;font-size:13px;color:var(--fgColor-muted,#59636e)}',
    '@media (max-width:640px){.gh-rel-panel{width:calc(100vw - 16px);height:min(92vh,920px)}.gh-rel-body{padding:16px 14px 24px}}'
  ].join('\n');

  function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    var style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = CSS_TEXT;
    (document.head || document.documentElement).appendChild(style);
  }

  /* ---------------- 找到 Public 标签 ---------------- */

  function findVisibilityLabel() {
    var direct = document.querySelector('[data-testid="repo-visibility-label"]');
    if (direct) return direct;

    var nameLink = document.querySelector('[data-testid="repo-name-link"]');
    if (nameLink) {
      var wrapper = nameLink.closest('[data-testid="repo-name-wrapper"]');
      var scope = (wrapper && wrapper.parentElement) ||
        (nameLink.parentElement && nameLink.parentElement.parentElement) || document;
      var hit = Array.prototype.find.call(scope.querySelectorAll('span'), function (s) {
        return /^(Public|Private|Internal)$/.test(s.textContent.trim());
      });
      if (hit) return hit;
    }

    // 旧版布局兜底：仓库头部的 Label，且位于页面顶部区域
    var spans = document.querySelectorAll('span.Label, [data-component="Label"]');
    for (var i = 0; i < spans.length; i++) {
      if (/^(Public|Private|Internal)$/.test(spans[i].textContent.trim())) {
        var r = spans[i].getBoundingClientRect();
        if (r.top >= 0 && r.top < 240) return spans[i];
      }
    }
    return null;
  }

  /* ---------------- 按钮 ---------------- */

  var TAG_PATH = 'M1 7.775V2.75C1 1.784 1.784 1 2.75 1h5.025c.464 0 .91.184 1.238.513l6.25 6.25a1.75 1.75 0 0 1 0 2.474l-5.026 5.026a1.75 1.75 0 0 1-2.474 0l-6.25-6.25A1.752 1.752 0 0 1 1 7.775Zm1.5 0c0 .066.026.13.073.177l6.25 6.25a.25.25 0 0 0 .354 0l5.025-5.025a.25.25 0 0 0 0-.354l-6.25-6.25a.25.25 0 0 0-.177-.073H2.75a.25.25 0 0 0-.25.25ZM6 5a1 1 0 1 1 0 2 1 1 0 0 1 0-2Z';
  var TAG_ICON_SVG = '<svg aria-hidden="true" focusable="false" viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="' + TAG_PATH + '"></path></svg>';
  var RELEASE_ICON_SVG = '<svg aria-hidden="true" focusable="false" viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M5 4a1 1 0 1 1 0 2 1 1 0 0 1 0-2"></path><path d="M0 6.775V1.75C0 .784.784 0 1.75 0h5.025c.464 0 .91.184 1.238.513l7.76 7.76a.75.75 0 0 1-1.061 1.06l-7.76-7.76a.25.25 0 0 0-.177-.073H1.75a.25.25 0 0 0-.25.25v5.025c0 .066.026.13.073.177l3.768 3.768a.75.75 0 0 1-1.061 1.06L.513 8.013A1.75 1.75 0 0 1 0 6.775m7 5.475a.75.75 0 0 1 .75-.75h7.5a.75.75 0 1 1 0 1.5h-7.5a.75.75 0 0 1-.75-.75m.75 2.25h4.5a.75.75 0 1 1 0 1.5h-4.5a.75.75 0 1 1 0-1.5"></path></svg>';
  var NAV_TAG_ICON_SVG = '<svg aria-hidden="true" focusable="false" viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="' + TAG_PATH + '"></path></svg>';
  var SIDEBAR_ICON_SVG = '<svg aria-hidden="true" focusable="false" viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="m4.177 7.823 2.396-2.396A.25.25 0 0 1 7 5.604v4.792a.25.25 0 0 1-.427.177L4.177 8.177a.25.25 0 0 1 0-.354Z"></path><path d="M0 1.75C0 .784.784 0 1.75 0h12.5C15.216 0 16 .784 16 1.75v12.5A1.75 1.75 0 0 1 14.25 16H1.75A1.75 1.75 0 0 1 0 14.25Zm1.75-.25a.25.25 0 0 0-.25.25v12.5c0 .138.112.25.25.25H9.5v-13Zm12.5 13a.25.25 0 0 0 .25-.25V1.75a.25.25 0 0 0-.25-.25H11v13Z"></path></svg>';
  var LIST_ICON_SVG = '<svg aria-hidden="true" focusable="false" viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M6 4h8M6 8h8M6 12h8"/><circle cx="2.5" cy="4" r="0.6" fill="currentColor" stroke="none"/><circle cx="2.5" cy="8" r="0.6" fill="currentColor" stroke="none"/><circle cx="2.5" cy="12" r="0.6" fill="currentColor" stroke="none"/></svg>';
  var CLOSE_ICON_SVG = '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false"><path d="M3 3l10 10M13 3L3 13" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" fill="none"/></svg>';

  function applyButtonMeta(btn, data) {
    var latest = data && data.latestTitle;
    var title = 'Releases · ' + btn.dataset.repo + (latest ? '（最新 ' + latest + '）' : '') + '，点击弹窗查看';
    btn.title = title;
    btn.setAttribute('aria-label', title);
  }

  function createButton(repo) {
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.id = BUTTON_ID;
    btn.className = 'gh-rel-btn';
    btn.dataset.repo = repo.key;
    btn.setAttribute('aria-haspopup', 'dialog');
    btn.innerHTML = TAG_ICON_SVG + '<span>Releases</span>';
    btn.title = 'Releases · ' + repo.full + '，点击弹窗查看';
    btn.setAttribute('aria-label', btn.title);
    btn.addEventListener('click', function () {
      openModal(btn);
    });
    var entry = repoCache.get(repo.key);
    if (entry && entry.status === 'ready') applyButtonMeta(btn, entry.data);
    return btn;
  }

  function ensureButton() {
    var repo = parseRepoPath();
    if (!repo) {
      var stray = document.getElementById(BUTTON_ID);
      if (stray) stray.remove();
      return;
    }
    ensureStyle();
    var vis = findVisibilityLabel();
    if (!vis) return;

    var btn = document.getElementById(BUTTON_ID);
    if (btn && btn.isConnected) {
      if (btn.dataset.repo !== repo.key) btn.dataset.repo = repo.key;
      if (btn.previousElementSibling !== vis) vis.after(btn);
      var entry = repoCache.get(repo.key);
      if (entry && entry.status === 'ready') applyButtonMeta(btn, entry.data);
      schedulePreload(repo);
      return;
    }

    btn = createButton(repo);
    vis.after(btn);
    schedulePreload(repo);
  }

  /* ---------------- 预加载 Releases 页 ---------------- */

  function schedulePreload(repo) {
    if (repoCache.has(repo.key) || scheduledPreloads.has(repo.key)) return;
    scheduledPreloads.add(repo.key);
    var run = function () {
      scheduledPreloads.delete(repo.key);
      getEntry(repo);
    };
    if ('requestIdleCallback' in window) {
      window.requestIdleCallback(run, { timeout: 2000 });
    } else {
      setTimeout(run, 600);
    }
  }

  function scheduleTagsPreload(repo) {
    if (tagsCache.has(repo.key) || scheduledTagsPreloads.has(repo.key)) return;
    scheduledTagsPreloads.add(repo.key);
    var run = function () {
      scheduledTagsPreloads.delete(repo.key);
      getEntry(repo, null, 'tags');
    };
    if ('requestIdleCallback' in window) {
      window.requestIdleCallback(run, { timeout: 2500 });
    } else {
      setTimeout(run, 800);
    }
  }

  function getEntry(repo, options, kind) {
    kind = kind === 'tags' ? 'tags' : 'releases';
    var cache = cacheFor(kind);
    var force = options && options.force;
    if (!force && cache.has(repo.key)) return cache.get(repo.key);

    var entry = { repo: repo, kind: kind, status: 'loading', data: null, error: null, promise: null };
    entry.promise = loadPage(repo, kind).then(function (data) {
      entry.status = 'ready';
      entry.data = data;
      if (kind === 'releases') {
        var btn = document.getElementById(BUTTON_ID);
        if (btn && btn.dataset.repo === repo.key) applyButtonMeta(btn, data);
        scheduleAssetPreload(entry);
        scheduleTagsPreload(repo);
      }
      return data;
    }).catch(function (err) {
      entry.status = 'error';
      entry.error = err;
      throw err;
    });
    // 预加载无人等待时避免 unhandled rejection；点击等待时仍会拿到拒绝
    entry.promise.catch(function () {});
    cache.set(repo.key, entry);
    return entry;
  }

  async function loadPage(repo, kind) {
    var label = kind === 'tags' ? 'Tags' : 'Releases';
    var url = kind === 'tags' ? tagsUrlOf(repo) : releasesUrlOf(repo);
    var res = await fetch(url, {
      credentials: 'same-origin',
      headers: { 'Accept': 'text/html,application/xhtml+xml' }
    });
    if (!res.ok) throw new Error('请求 ' + label + ' 页失败（HTTP ' + res.status + '）');
    var html = await res.text();
    var data = extractTemplate(html, url, kind);
    if (!data) {
      throw new Error('未能在 ' + label + ' 页面中找到内容：该仓库可能没有 Release/Tag，或页面结构已变更。');
    }
    return data;
  }

  function prepareAnchor(a, releasesUrl) {
    var href = a.getAttribute('href');
    if (!href) return;
    if (href.charAt(0) === '#') a.setAttribute('href', releasesUrl + href);
    a.setAttribute('target', '_blank');
    a.setAttribute('rel', 'noopener noreferrer');
    a.setAttribute('data-turbo', 'false');
  }

  function cleanClone(root, releasesUrl) {
    root.querySelectorAll(
      'script,style,link,meta,iframe,object,embed,form,input,textarea,select,select-panel,dialog-helper'
    ).forEach(function (el) { el.remove(); });
    // Compare / 复制等按钮在弹窗里没有意义且可能依赖未加载的组件
    root.querySelectorAll('button').forEach(function (el) { el.remove(); });
    root.querySelectorAll('#release_page_title, h2.sr-only').forEach(function (el) { el.remove(); });

    // Assets 是懒加载片段：先摘掉 src，等弹窗打开/预加载时手动拉取填充
    root.querySelectorAll('include-fragment[src]').forEach(function (el) {
      el.setAttribute('data-gh-src', el.getAttribute('src'));
      el.removeAttribute('src');
      el.removeAttribute('data-nonce');
      el.removeAttribute('loading');
      el.textContent = '';
    });

    [root].concat(Array.prototype.slice.call(root.querySelectorAll('*'))).forEach(function (el) {
      el.removeAttribute('id');
      el.removeAttribute('data-pjax');
      el.removeAttribute('data-turbo-frame');
      if (el.tagName === 'A') prepareAnchor(el, releasesUrl);
    });
  }

  function extractTemplate(html, pageUrl, kind) {
    kind = kind === 'tags' ? 'tags' : 'releases';
    var doc = new DOMParser().parseFromString(html, 'text/html');

    // 「On this page」目录必须在清洗（会删 sr-only 标题等）之前取文本
    var toc = [];
    var latestTitle = '';
    if (kind === 'tags') {
      var tagsBox = doc.querySelector('section[aria-label="Tags results"]');
      var tagRows = tagsBox
        ? Array.prototype.slice.call(tagsBox.querySelectorAll('.Box-row'))
        : [];
      toc = tagRows.map(function (row) {
        var a = row.querySelector('h2 a');
        return a ? a.textContent.trim() : '';
      }).filter(Boolean);
    } else {
      toc = Array.prototype.slice.call(doc.querySelectorAll('section[data-release-anchor]')).map(function (sec) {
        var h = sec.querySelector('h2.sr-only');
        var a = sec.querySelector('a[href*="/releases/tag/"]');
        return ((h && h.textContent) || (a && a.textContent) || '').trim();
      }).filter(Boolean);
      latestTitle = toc.length ? toc[0] : '';
    }

    var source = null;
    if (kind === 'tags') {
      source = doc.querySelector('section[aria-label="Tags results"]');
      if (!source) {
        var container = doc.querySelector('#repo-content-pjax-container');
        if (container) {
          container.querySelectorAll('nav,aside,header,footer,form,script,style').forEach(function (n) { n.remove(); });
          source = container;
        }
      }
    } else {
      // 新版 Releases 页正文容器
      source = doc.querySelector('section[aria-label="Releases results"]');
      if (!source) {
        var secs = Array.prototype.slice.call(doc.querySelectorAll('section[data-release-anchor]'));
        if (secs.length) {
          source = doc.createElement('div');
          secs.forEach(function (s) { source.appendChild(s); });
        }
      }
      if (!source) {
        // 最后兜底：仓库内容区，并去掉导航类元素
        source = doc.querySelector('#repo-content-pjax-container');
        if (source) {
          source.querySelectorAll('nav,aside,header,footer,form,script,style').forEach(function (n) { n.remove(); });
        }
      }
    }

    if (!source) return null;

    // 导入到当前文档：自定义元素（relative-time 等）才能正常升级渲染
    var imported = document.importNode(source, true);
    cleanClone(imported, pageUrl);

    var assetSrcs = Array.prototype.slice.call(
      imported.querySelectorAll('include-fragment[data-gh-src]')
    ).map(function (el) { return el.getAttribute('data-gh-src'); }).filter(Boolean);

    return { template: imported, latestTitle: latestTitle, assetSrcs: assetSrcs, toc: toc };
  }

  /* ---------------- Assets 片段 ---------------- */

  function scheduleAssetPreload(entry) {
    var srcs = (entry.data && entry.data.assetSrcs) || [];
    if (!srcs.length) return;
    var run = function () {
      srcs.forEach(function (src) {
        fetchAssetHtml(src).catch(function () {});
      });
    };
    if ('requestIdleCallback' in window) {
      window.requestIdleCallback(run, { timeout: 2500 });
    } else {
      setTimeout(run, 1200);
    }
  }

  function fetchAssetHtml(src) {
    if (assetCache.has(src)) return assetCache.get(src);
    var abs;
    try { abs = new URL(src, location.origin).href; } catch (e) { abs = src; }

    var p = (async function () {
      var res = await fetch(abs, {
        credentials: 'same-origin',
        headers: { 'Accept': 'text/html' }
      });
      if (!res.ok) throw new Error('Assets 请求失败（HTTP ' + res.status + '）');
      var text = await res.text();
      // 若被重定向成整页（如登录页），不要把整页塞进弹窗
      if (/^\s*<!doctype/i.test(text)) throw new Error('Assets 返回了整页内容');
      return text;
    })();

    assetCache.set(src, p);
    // 失败时清缓存，下次打开可重试
    p.then(function () {}, function () {
      if (assetCache.get(src) === p) assetCache.delete(src);
    });
    return p;
  }

  async function loadAssetsInto(root, repo) {
    var frags = Array.prototype.slice.call(root.querySelectorAll('include-fragment[data-gh-src]'));
    var releasesUrl = releasesUrlOf(repo);

    await Promise.all(frags.map(async function (frag) {
      var src = frag.getAttribute('data-gh-src');
      var holder = document.createElement('div');
      holder.className = 'gh-rel-assets';
      frag.replaceWith(holder);

      try {
        var html = await fetchAssetHtml(src);
        var doc = new DOMParser().parseFromString(html, 'text/html');
        Array.prototype.slice.call(doc.body.childNodes).forEach(function (n) {
          if (n.nodeType !== 8) holder.appendChild(document.importNode(n, true));
        });
        holder.querySelectorAll('script,style,link,meta,iframe,form,button,input,select,textarea')
          .forEach(function (n) { n.remove(); });
        holder.querySelectorAll('[id]').forEach(function (n) { n.removeAttribute('id'); });
        holder.querySelectorAll('a').forEach(function (a) { prepareAnchor(a, releasesUrl); });
        if (!holder.querySelector('a') && !holder.textContent.trim()) holder.remove();
      } catch (e) {
        var m = src.match(/\/expanded_assets\/([^/?#]+)/);
        var href = m
          ? location.origin + '/' + encodeURIComponent(repo.owner) + '/' +
            encodeURIComponent(repo.repo) + '/releases/tag/' + m[1]
          : (function () { try { return new URL(src, location.origin).href; } catch (err) { return releasesUrl; } })();
        var p = document.createElement('p');
        p.className = 'gh-rel-assets-fallback';
        var a = document.createElement('a');
        a.href = href;
        a.textContent = '在 GitHub 查看该版本 Assets';
        prepareAnchor(a, releasesUrl);
        p.appendChild(a);
        holder.replaceWith(p);
      }
    }));
  }

  /* ---------------- 弹窗 ---------------- */

  /* ---------------- 抽屉导航（Releases / Tags + On this page） ---------------- */

  function buildDrawer() {
    var drawer = document.createElement('div');
    drawer.id = 'gh-rel-drawer';
    drawer.className = 'gh-rel-drawer';
    drawer.setAttribute('aria-label', 'Releases and tags navigation');

    var head = document.createElement('div');
    head.className = 'gh-rel-nav-head';
    var headTitle = document.createElement('span');
    headTitle.className = 'gh-rel-nav-head-title';
    headTitle.textContent = 'Releases and tags navigation';
    modalDrawerCloseBtnEl = document.createElement('button');
    modalDrawerCloseBtnEl.type = 'button';
    modalDrawerCloseBtnEl.className = 'gh-rel-icon-btn';
    modalDrawerCloseBtnEl.title = '关闭导航';
    modalDrawerCloseBtnEl.setAttribute('aria-label', '关闭导航');
    modalDrawerCloseBtnEl.innerHTML = CLOSE_ICON_SVG;
    modalDrawerCloseBtnEl.addEventListener('click', function () { closeDrawer(true); });
    head.appendChild(headTitle);
    head.appendChild(modalDrawerCloseBtnEl);

    var scroll = document.createElement('div');
    scroll.className = 'gh-rel-nav-scroll';

    var navList = document.createElement('div');
    navList.className = 'gh-rel-nav-list';
    navList.setAttribute('role', 'navigation');
    navList.setAttribute('aria-label', 'Releases and tags');

    function makeNavItem(label, iconSvg, kind) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'gh-rel-nav-item';
      btn.innerHTML = iconSvg + '<span></span>';
      btn.querySelector('span').textContent = label;
      btn.addEventListener('click', function () { switchView(kind); });
      return btn;
    }

    modalNavReleasesBtnEl = makeNavItem('Releases', RELEASE_ICON_SVG, 'releases');
    modalNavTagsBtnEl = makeNavItem('Tags', NAV_TAG_ICON_SVG, 'tags');
    navList.appendChild(modalNavReleasesBtnEl);
    navList.appendChild(modalNavTagsBtnEl);

    var divider = document.createElement('hr');
    divider.className = 'gh-rel-nav-divider';

    var tocHead = document.createElement('div');
    tocHead.className = 'gh-rel-toc-head';
    tocHead.innerHTML = LIST_ICON_SVG + '<span>On this page</span>';

    modalTocEl = document.createElement('ul');
    modalTocEl.className = 'gh-rel-toc-list';

    scroll.appendChild(navList);
    scroll.appendChild(divider);
    scroll.appendChild(tocHead);
    scroll.appendChild(modalTocEl);

    drawer.appendChild(head);
    drawer.appendChild(scroll);
    return drawer;
  }

  function rebuildToc() {
    if (!modalTocEl) return;
    modalTocEl.replaceChildren();
    if (!modalToc.length) {
      var empty = document.createElement('li');
      empty.className = 'gh-rel-toc-empty';
      empty.textContent = '暂无目录';
      modalTocEl.appendChild(empty);
      return;
    }
    modalToc.forEach(function (label, idx) {
      var li = document.createElement('li');
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'gh-rel-toc-item';
      btn.textContent = label;
      btn.title = label;
      btn.addEventListener('click', function () {
        closeDrawer(false);
        scrollToTarget(idx);
      });
      li.appendChild(btn);
      modalTocEl.appendChild(li);
    });
  }

  function openDrawer() {
    if (!modalDrawerEl) return;
    rebuildToc();
    drawerOpen = true;
    modalDrawerEl.classList.add('is-open');
    if (modalDrawerScrimEl) modalDrawerScrimEl.hidden = false;
    if (modalToggleBtnEl) modalToggleBtnEl.setAttribute('aria-expanded', 'true');
    if (modalDrawerCloseBtnEl) modalDrawerCloseBtnEl.focus({ preventScroll: true });
  }

  function closeDrawer(restoreFocus) {
    if (!drawerOpen) return;
    drawerOpen = false;
    if (modalDrawerEl) modalDrawerEl.classList.remove('is-open');
    if (modalDrawerScrimEl) modalDrawerScrimEl.hidden = true;
    if (modalToggleBtnEl) modalToggleBtnEl.setAttribute('aria-expanded', 'false');
    if (restoreFocus && modalToggleBtnEl) modalToggleBtnEl.focus({ preventScroll: true });
  }

  function scrollToTarget(idx) {
    if (!modalBodyEl) return;
    var target = modalTargets[idx];
    if (!target) return;
    var bodyRect = modalBodyEl.getBoundingClientRect();
    var tRect = target.getBoundingClientRect();
    var top = modalBodyEl.scrollTop + (tRect.top - bodyRect.top) - 12;
    modalBodyEl.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
  }

  function getScrollTargets(clone, kind) {
    if (kind === 'tags') {
      return Array.prototype.slice.call(clone.querySelectorAll('.Box-row'));
    }
    return Array.prototype.slice.call(clone.querySelectorAll('section[data-release-anchor]'));
  }

  function updateViewChrome(repo, kind) {
    var label = kind === 'tags' ? 'Tags' : 'Releases';
    if (modalTitleEl) modalTitleEl.textContent = label + ' · ' + repo.full;
    if (modalExtLinkEl) {
      modalExtLinkEl.href = kind === 'tags' ? tagsUrlOf(repo) : releasesUrlOf(repo);
      modalExtLinkEl.title = '在新标签页打开 ' + label + ' 页面';
      modalExtLinkEl.setAttribute('aria-label', modalExtLinkEl.title);
    }
    if (modalRefreshBtnEl) {
      modalRefreshBtnEl.title = '刷新 ' + label;
      modalRefreshBtnEl.setAttribute('aria-label', '刷新 ' + label);
    }
    if (modalToolbarTitleEl) modalToolbarTitleEl.textContent = label;
    if (modalNavReleasesBtnEl) {
      var curRel = kind !== 'tags';
      modalNavReleasesBtnEl.classList.toggle('is-current', curRel);
      if (curRel) modalNavReleasesBtnEl.setAttribute('aria-current', 'page');
      else modalNavReleasesBtnEl.removeAttribute('aria-current');
    }
    if (modalNavTagsBtnEl) {
      var curTag = kind === 'tags';
      modalNavTagsBtnEl.classList.toggle('is-current', curTag);
      if (curTag) modalNavTagsBtnEl.setAttribute('aria-current', 'page');
      else modalNavTagsBtnEl.removeAttribute('aria-current');
    }
  }

  async function switchView(kind) {
    var repo = parseRepoPath();
    if (!repo || !modalOpen) return;
    kind = kind === 'tags' ? 'tags' : 'releases';

    if (kind === modalCurrentKind && modalCurrentEntry && modalCurrentEntry.status === 'ready') {
      closeDrawer(true);
      return;
    }

    var seq = ++modalSeq;
    modalCurrentKind = kind;
    modalTargets = [];
    modalToc = [];
    rebuildToc();
    updateViewChrome(repo, kind);
    closeDrawer(false);

    var cache = cacheFor(kind);
    var existing = cache.get(repo.key);
    var entry = (existing && existing.status === 'error')
      ? getEntry(repo, { force: true }, kind)
      : getEntry(repo, null, kind);
    modalCurrentEntry = entry;

    if (entry.status === 'ready') {
      renderEntry(entry, repo, kind);
      return entry.data;
    }

    showLoading(kind === 'tags' ? '正在加载 Tags…' : '正在加载 Releases…');
    try {
      var data = await entry.promise;
      if (seq !== modalSeq || !modalOpen || modalCurrentEntry !== entry) return data;
      renderEntry(entry, repo, kind);
      return data;
    } catch (err) {
      if (seq === modalSeq && modalOpen) showError(err, repo, kind);
      return null;
    }
  }

  function ensureModal() {
    if (modalEl && modalEl.isConnected) return modalEl;
    ensureStyle();

    var overlayCls = MODAL_ID + '-overlay';
    modalEl = document.createElement('div');
    modalEl.id = MODAL_ID;
    modalEl.className = overlayCls;
    modalEl.hidden = true;

    modalPanelEl = document.createElement('section');
    modalPanelEl.className = 'gh-rel-panel';
    modalPanelEl.setAttribute('role', 'dialog');
    modalPanelEl.setAttribute('aria-modal', 'true');
    modalPanelEl.setAttribute('aria-labelledby', 'gh-rel-title');

    var header = document.createElement('div');
    header.className = 'gh-rel-header';

    modalTitleEl = document.createElement('h2');
    modalTitleEl.id = 'gh-rel-title';
    modalTitleEl.className = 'gh-rel-title';
    modalTitleEl.textContent = 'Releases';

    modalExtLinkEl = document.createElement('a');
    modalExtLinkEl.className = 'gh-rel-icon-btn';
    modalExtLinkEl.href = 'https://github.com/';
    modalExtLinkEl.target = '_blank';
    modalExtLinkEl.rel = 'noopener noreferrer';
    modalExtLinkEl.setAttribute('data-turbo', 'false');
    modalExtLinkEl.title = '在新标签页打开 Releases 页面';
    modalExtLinkEl.setAttribute('aria-label', '在新标签页打开 Releases 页面');
    modalExtLinkEl.textContent = '↗';

    modalRefreshBtnEl = document.createElement('button');
    modalRefreshBtnEl.type = 'button';
    modalRefreshBtnEl.className = 'gh-rel-icon-btn';
    modalRefreshBtnEl.title = '刷新 Releases';
    modalRefreshBtnEl.setAttribute('aria-label', '刷新 Releases');
    modalRefreshBtnEl.textContent = '↻';
    modalRefreshBtnEl.addEventListener('click', function () { refreshCurrent(); });

    modalCloseBtnEl = document.createElement('button');
    modalCloseBtnEl.type = 'button';
    modalCloseBtnEl.className = 'gh-rel-icon-btn';
    modalCloseBtnEl.title = '关闭';
    modalCloseBtnEl.setAttribute('aria-label', '关闭');
    modalCloseBtnEl.innerHTML = CLOSE_ICON_SVG;
    modalCloseBtnEl.addEventListener('click', function () { closeModal(true); });

    header.appendChild(modalTitleEl);
    header.appendChild(modalExtLinkEl);
    header.appendChild(modalRefreshBtnEl);
    header.appendChild(modalCloseBtnEl);

    // 工具栏：对齐 Releases 页 PageHeader 的「展开导航按钮 + 标题」
    var toolbar = document.createElement('div');
    toolbar.className = 'gh-rel-toolbar';

    modalToggleBtnEl = document.createElement('button');
    modalToggleBtnEl.type = 'button';
    modalToggleBtnEl.className = 'gh-rel-toggle-btn';
    modalToggleBtnEl.title = '显示 Releases 和 Tags 导航';
    modalToggleBtnEl.setAttribute('aria-label', '显示 Releases 和 Tags 导航');
    modalToggleBtnEl.setAttribute('aria-expanded', 'false');
    modalToggleBtnEl.setAttribute('aria-controls', 'gh-rel-drawer');
    modalToggleBtnEl.innerHTML = SIDEBAR_ICON_SVG;
    modalToggleBtnEl.addEventListener('click', function () {
      if (drawerOpen) closeDrawer(true); else openDrawer();
    });

    modalToolbarTitleEl = document.createElement('span');
    modalToolbarTitleEl.className = 'gh-rel-toolbar-title';
    modalToolbarTitleEl.textContent = 'Releases';

    toolbar.appendChild(modalToggleBtnEl);
    toolbar.appendChild(modalToolbarTitleEl);

    modalBodyEl = document.createElement('div');
    modalBodyEl.className = 'gh-rel-body';

    // 抽屉遮罩 + 左侧导航抽屉（Releases / Tags + On this page）
    modalDrawerScrimEl = document.createElement('div');
    modalDrawerScrimEl.className = 'gh-rel-drawer-scrim';
    modalDrawerScrimEl.hidden = true;
    modalDrawerScrimEl.addEventListener('mousedown', function () { closeDrawer(true); });

    modalDrawerEl = buildDrawer();

    modalPanelEl.appendChild(header);
    modalPanelEl.appendChild(toolbar);
    modalPanelEl.appendChild(modalBodyEl);
    modalPanelEl.appendChild(modalDrawerScrimEl);
    modalPanelEl.appendChild(modalDrawerEl);
    modalEl.appendChild(modalPanelEl);

    modalEl.addEventListener('mousedown', function (e) {
      if (e.target === modalEl) closeModal(true);
    });

    document.body.appendChild(modalEl);
    return modalEl;
  }

  function showLoading(text) {
    ensureModal();
    modalBodyEl.replaceChildren();
    var wrap = document.createElement('div');
    wrap.className = 'gh-rel-state';
    var spinner = document.createElement('div');
    spinner.className = 'gh-rel-spinner';
    spinner.setAttribute('aria-hidden', 'true');
    var p = document.createElement('p');
    p.textContent = text || '正在加载 Releases…';
    wrap.appendChild(spinner);
    wrap.appendChild(p);
    modalBodyEl.appendChild(wrap);
  }

  function showError(err, repo, kind) {
    kind = kind === 'tags' ? 'tags' : 'releases';
    var label = kind === 'tags' ? 'Tags' : 'Releases';
    ensureModal();
    modalBodyEl.replaceChildren();
    var wrap = document.createElement('div');
    wrap.className = 'gh-rel-state';

    var title = document.createElement('p');
    title.className = 'gh-rel-state-title';
    title.textContent = '加载 ' + label + ' 失败';

    var msg = document.createElement('p');
    msg.textContent = (err && err.message) || '未知错误';

    var retryBtn = document.createElement('button');
    retryBtn.type = 'button';
    retryBtn.className = 'gh-rel-retry';
    retryBtn.textContent = '重试';
    retryBtn.addEventListener('click', function () { refreshCurrent(); });

    var link = document.createElement('a');
    link.href = kind === 'tags' ? tagsUrlOf(repo) : releasesUrlOf(repo);
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.setAttribute('data-turbo', 'false');
    link.textContent = '打开 ' + label + ' 页面';

    wrap.appendChild(title);
    wrap.appendChild(msg);
    wrap.appendChild(retryBtn);
    wrap.appendChild(link);
    modalBodyEl.appendChild(wrap);
  }

  function renderEntry(entry, repo, kind) {
    kind = kind || entry.kind || 'releases';
    modalCurrentEntry = entry;
    modalCurrentKind = kind;
    modalBodyEl.replaceChildren();
    var clone = entry.data.template.cloneNode(true);
    modalBodyEl.appendChild(clone);
    modalBodyEl.scrollTop = 0;
    modalTargets = getScrollTargets(clone, kind);
    modalToc = (entry.data && entry.data.toc) || [];
    updateViewChrome(repo, kind);
    rebuildToc();
    if (kind !== 'tags') {
      loadAssetsInto(clone, repo).catch(function (e) {
        console.warn('[gh-releases-modal] Assets 加载失败', e);
      });
    }
  }

  async function openModal(trigger) {
    var repo = parseRepoPath();
    if (!repo) return;
    ensureModal();
    lastTriggerEl = trigger || document.getElementById(BUTTON_ID);
    modalOpen = true;
    var seq = ++modalSeq;

    modalCurrentKind = 'releases';
    modalTargets = [];
    modalToc = [];
    updateViewChrome(repo, 'releases');
    closeDrawer(false);
    modalEl.hidden = false;
    document.documentElement.classList.add(LOCK_CLASS);
    if (modalCloseBtnEl) modalCloseBtnEl.focus({ preventScroll: true });

    var entry = getEntry(repo, null, 'releases');
    modalCurrentEntry = entry;
    if (entry.status === 'ready') {
      renderEntry(entry, repo, 'releases');
      return entry.data;
    }

    showLoading();
    try {
      var data = await entry.promise;
      if (seq !== modalSeq || !modalOpen || modalCurrentEntry !== entry) return data;
      renderEntry(entry, repo, 'releases');
      return data;
    } catch (err) {
      if (seq === modalSeq && modalOpen) showError(err, repo, 'releases');
      return null;
    }
  }

  async function refreshCurrent() {
    var repo = parseRepoPath();
    if (!repo || !modalOpen) return;
    ensureModal();
    var kind = modalCurrentKind === 'tags' ? 'tags' : 'releases';
    var label = kind === 'tags' ? 'Tags' : 'Releases';
    var seq = ++modalSeq;
    var entry = getEntry(repo, { force: true }, kind);
    modalCurrentEntry = entry;
    updateViewChrome(repo, kind);
    showLoading('正在刷新 ' + label + '…');
    try {
      var data = await entry.promise;
      if (seq !== modalSeq || !modalOpen || modalCurrentEntry !== entry) return data;
      renderEntry(entry, repo, kind);
      return data;
    } catch (err) {
      if (seq === modalSeq && modalOpen) showError(err, repo, kind);
      return null;
    }
  }

  function closeModal(restoreFocus) {
    modalSeq++;
    modalOpen = false;
    modalCurrentEntry = null;
    drawerOpen = false;
    if (modalDrawerEl) modalDrawerEl.classList.remove('is-open');
    if (modalDrawerScrimEl) modalDrawerScrimEl.hidden = true;
    if (modalToggleBtnEl) modalToggleBtnEl.setAttribute('aria-expanded', 'false');
    if (modalEl) modalEl.hidden = true;
    document.documentElement.classList.remove(LOCK_CLASS);
    if (restoreFocus && lastTriggerEl && lastTriggerEl.isConnected) {
      lastTriggerEl.focus({ preventScroll: true });
    }
  }

  /* ---------------- Turbo / 路由变化 ---------------- */

  function scheduleEnsure() {
    if (ensureTimer !== null) return;
    ensureTimer = setTimeout(function () {
      ensureTimer = null;
      try { ensureButton(); } catch (e) { console.warn('[gh-releases-modal]', e); }
    }, 120);
  }

  function startObserver() {
    if (observerStarted || !document.body) return;
    observerStarted = true;
    var observer = new MutationObserver(function () { scheduleEnsure(); });
    observer.observe(document.body, { childList: true, subtree: true });
  }

  document.addEventListener('keydown', function (e) {
    if (!modalOpen || e.key !== 'Escape') return;
    if (drawerOpen) closeDrawer(true);
    else closeModal(true);
  });

  ['turbo:load', 'turbo:render', 'turbo:frame-render'].forEach(function (name) {
    document.addEventListener(name, function () {
      // Turbo 换 body 后弹窗节点可能已被移除，状态归零并重新注入按钮
      modalOpen = false;
      drawerOpen = false;
      modalCurrentEntry = null;
      modalTargets = [];
      modalToc = [];
      if (modalEl && !modalEl.isConnected) modalEl = null;
      document.documentElement.classList.remove(LOCK_CLASS);
      ensureStyle();
      scheduleEnsure();
    });
  });

  document.addEventListener('turbo:before-cache', function () {
    closeModal(false);
    var btn = document.getElementById(BUTTON_ID);
    if (btn) btn.remove();
    if (modalEl) modalEl.remove();
    modalEl = null;
  });

  window.addEventListener('popstate', scheduleEnsure);

  /* ---------------- 初始化 ---------------- */

  function init() {
    ensureStyle();
    startObserver();
    ensureButton();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
