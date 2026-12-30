// ==UserScript==
// @name         Quicklook releases on Github Repos
// @name:en      Quicklook releases on Github Repos
// @name:zh-CN   在 GitHub 仓库上快速查看 Releases
// @namespace    https://github.com/cilxe/JavaScriptProjects
// @icon         https://github.githubassets.com/favicons/favicon.png
// @icon64       https://github.githubassets.com/assets/pinned-octocat-093da3e6fa40.svg
// @updateURL    https://raw.githubusercontent.com/cilxe/JavaScriptProjects/main/Quicklook-releases-on-Github-repos.user.js
// @downloadURL  https://raw.githubusercontent.com/cilxe/JavaScriptProjects/main/Quicklook-releases-on-Github-repos.user.js
// @version      1.2.12
// @description  Add a Releases button next to the Public label on a GitHub repository home page; clicking it opens a centered modal showing the Releases page (preloaded with the home page)
// @description:en Add a Releases button next to the Public label on a GitHub repository home page; clicking it opens a centered modal showing the Releases page (preloaded with the home page)
// @description:zh-CN 在 GitHub 仓库首页的 Public 标签旁添加一个 Releases 按钮；点击后会弹出一个居中显示的模态框，直接展示 Releases 页面（该页面已随首页一起预加载）。
// @author       cilxe
// @match        https://github.com/*/*
// @run-at       document-idle
// @license      MIT
// @noframes
// ==/UserScript==

/*
 * Feature summary
 * - Injects a button on repository home pages (including /owner/repo/tree/* code tree pages), to the right of the Public / Private label.
 * - Pre-fetches and caches the repository's /releases page during idle time after page load, so the modal opens instantly on click.
 * - The modal follows GitHub's "Appearance settings" dialog: centered, with a title bar and a close button at the top right.
 * - Inside the modal, a toolbar like the one on the Releases page (sidebar toggle + title) opens a left drawer navigation:
 *   Releases / Tags switching (in-modal page switch) and an "On this page" table of contents (click to scroll to an entry).
 * - Supports GitHub Turbo SPA navigation: after navigating, it re-injects the button and preloads on the new repository home page.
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

  // key: owner/repo (lowercase) -> { repo, kind, status, data, error, promise }
  var repoCache = new Map();
  var tagsCache = new Map();
  // expanded_assets fragment URL -> Promise<string>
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
  var modalLatestBtnEl = null;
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
  var modalStableOnly = false;
  var latestSingleCache = new Map();
  var stableScan = null;
  var lastTriggerEl = null;
  var observerStarted = false;
  var ensureTimer = null;

  /* ---------------- Repository path parsing ---------------- */

  function parseRepoPath(pathname) {
    var parts = (pathname || location.pathname).split('/').filter(Boolean).map(function (s) {
      try { return decodeURIComponent(s); } catch (e) { return s; }
    });
    var isRepoRoot = parts.length === 2;
    // /tree/<branch> is also a repository home page (e.g. /tree/master); branch names containing / have more segments, match them too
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

  function releasesLatestUrlOf(repo) {
    return location.origin + '/' + encodeURIComponent(repo.owner) + '/' +
      encodeURIComponent(repo.repo) + '/releases/latest';
  }

  function releaseTagUrlOf(repo, tag) {
    return location.origin + '/' + encodeURIComponent(repo.owner) + '/' +
      encodeURIComponent(repo.repo) + '/releases/tag/' + encodeURIComponent(tag);
  }

  function cacheFor(kind) {
    return kind === 'tags' ? tagsCache : repoCache;
  }

  /* ---------------- Styles ---------------- */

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
    '.gh-rel-panel{position:relative;box-sizing:border-box;display:flex;flex-direction:column;width:min(940px,calc(100vw - 32px));width:min(940px,calc(100dvw - 32px));width:min(940px,calc(100% - 32px));max-width:calc(100% - 16px);min-width:0;height:min(86vh,920px);height:min(86dvh,920px);height:min(86svh,920px);height:min(86%,920px);max-height:calc(100% - 16px);color:var(--fgColor-default,#1f2328);background:var(--bgColor-default,#ffffff);border:1px solid var(--borderColor-default,#d1d9e0);border-radius:12px;box-shadow:0 16px 70px rgba(31,35,40,.35),0 4px 16px rgba(31,35,40,.2);overflow:hidden;animation:gh-rel-pop .18s ease both}',
    '.gh-rel-header{display:flex;align-items:center;gap:8px;padding:14px 12px 14px 20px;border-bottom:1px solid var(--borderColor-muted,rgba(31,35,40,.12));flex:none}',
    '.gh-rel-title{flex:1;min-width:0;margin:0;font-size:16px;font-weight:600;line-height:1.4;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.gh-rel-icon-btn{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;flex:none;padding:0;font:inherit;font-size:15px;line-height:1;color:var(--fgColor-muted,#59636e);background:transparent;border:0;border-radius:6px;cursor:pointer;text-decoration:none}',
    '.gh-rel-icon-btn:hover{color:var(--fgColor-default,#1f2328);background:var(--bgColor-muted,#f6f8fa)}',
    '.gh-rel-icon-btn:focus-visible{outline:2px solid var(--borderColor-accent-emphasis,#0969da);outline-offset:1px}',
    '.gh-rel-body{flex:1;min-height:0;min-width:0;overflow-y:auto;overflow-x:auto;padding:20px 24px 28px;font-size:14px;line-height:1.5;color:var(--fgColor-default,#1f2328);overscroll-behavior:contain}',
    '.gh-rel-body section section{margin-bottom:24px}',
    '.gh-rel-body .include-fragment,.gh-rel-assets{font-size:14px}',
    '.gh-rel-assets-fallback{margin:8px 0 0;font-size:13px}',
    '.gh-rel-assets-details{position:relative}',
    '.gh-rel-assets-tools{position:absolute;top:5px;right:8px;z-index:2;display:inline-flex;align-items:center;gap:8px;height:28px}',
    '.gh-rel-assets-tools input[type="checkbox"],.gh-rel-asset-check{width:16px;height:16px;margin:0;vertical-align:middle;accent-color:var(--borderColor-accent-emphasis,#0969da);cursor:pointer}',
    '.gh-rel-asset-check{margin-right:6px;flex:none;align-self:center}',
    '.gh-rel-asset-name{display:inline-flex !important;align-items:center;min-width:0;max-width:100%}',
    '.gh-rel-body img,.gh-rel-body video,.gh-rel-body pre,.gh-rel-body table{max-width:100%}',
    '.gh-rel-asset-name > a{min-width:0}',
    '.gh-rel-asset-row{cursor:pointer}',
    'html.gh-rel-asset-dragging,html.gh-rel-asset-dragging *{user-select:none !important;-webkit-user-select:none !important}',
    '.gh-rel-assets-copy-btn{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;padding:0;color:var(--fgColor-muted,#59636e);background:transparent;border:1px solid var(--borderColor-default,#d1d9e0);border-radius:6px;cursor:pointer}',
    '.gh-rel-assets-copy-btn:hover{color:var(--fgColor-default,#1f2328);background:var(--bgColor-muted,#f6f8fa)}',
    '.gh-rel-assets-copy-btn:focus-visible,.gh-rel-assets-tools input[type="checkbox"]:focus-visible,.gh-rel-asset-check:focus-visible{outline:2px solid var(--borderColor-accent-emphasis,#0969da);outline-offset:1px}',
    '.gh-rel-assets-copied{color:var(--fgColor-success,#1a7f37) !important;border-color:var(--borderColor-success-muted,rgba(26,127,55,.45)) !important}',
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
    '.gh-rel-latest-btn{margin-left:auto;font-family:inherit;cursor:pointer;white-space:nowrap}',
    '.gh-rel-latest-btn:hover{filter:brightness(.96)}',
    '.gh-rel-latest-btn:focus-visible{outline:2px solid var(--borderColor-accent-emphasis,#0969da);outline-offset:1px}',
    '.gh-rel-assets-jump-btn{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;margin-right:6px;padding:0;vertical-align:middle;color:var(--fgColor-muted,#59636e);background:transparent;border:1px solid var(--borderColor-default,#d1d9e0);border-radius:6px;cursor:pointer;flex:none}',
    '.gh-rel-assets-jump-btn:hover{color:var(--fgColor-default,#1f2328);background:var(--bgColor-muted,#f6f8fa)}',
    '.gh-rel-assets-jump-btn:focus-visible{outline:2px solid var(--borderColor-accent-emphasis,#0969da);outline-offset:1px}',
    '@keyframes gh-rel-flash{0%{box-shadow:0 0 0 3px var(--borderColor-accent-emphasis,#0969da)}100%{box-shadow:0 0 0 3px transparent}}',
    '.gh-rel-flash{animation:gh-rel-flash .8s ease-out 2}',
    '.gh-rel-stable-status{padding:12px 16px;font-size:13px;color:var(--fgColor-muted,#59636e)}',
    '@media (max-width:640px){.gh-rel-panel{width:min(940px,calc(100% - 16px));height:min(92vh,920px);height:min(92dvh,920px);height:min(92svh,920px);height:min(92%,920px)}.gh-rel-body{padding:16px 14px 24px}}'
  ].join('\n');

  function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    var style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = CSS_TEXT;
    (document.head || document.documentElement).appendChild(style);
  }

  /* ---------------- Find the Public label ---------------- */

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

    // Legacy layout fallback: a Label in the repository header, in the top area of the page
    var spans = document.querySelectorAll('span.Label, [data-component="Label"]');
    for (var i = 0; i < spans.length; i++) {
      if (/^(Public|Private|Internal)$/.test(spans[i].textContent.trim())) {
        var r = spans[i].getBoundingClientRect();
        if (r.top >= 0 && r.top < 240) return spans[i];
      }
    }
    return null;
  }

  /* ---------------- Button ---------------- */

  var TAG_PATH = 'M1 7.775V2.75C1 1.784 1.784 1 2.75 1h5.025c.464 0 .91.184 1.238.513l6.25 6.25a1.75 1.75 0 0 1 0 2.474l-5.026 5.026a1.75 1.75 0 0 1-2.474 0l-6.25-6.25A1.752 1.752 0 0 1 1 7.775Zm1.5 0c0 .066.026.13.073.177l6.25 6.25a.25.25 0 0 0 .354 0l5.025-5.025a.25.25 0 0 0 0-.354l-6.25-6.25a.25.25 0 0 0-.177-.073H2.75a.25.25 0 0 0-.25.25ZM6 5a1 1 0 1 1 0 2 1 1 0 0 1 0-2Z';
  var TAG_ICON_SVG = '<svg aria-hidden="true" focusable="false" viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="' + TAG_PATH + '"></path></svg>';
  var RELEASE_ICON_SVG = '<svg aria-hidden="true" focusable="false" viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="M5 4a1 1 0 1 1 0 2 1 1 0 0 1 0-2"></path><path d="M0 6.775V1.75C0 .784.784 0 1.75 0h5.025c.464 0 .91.184 1.238.513l7.76 7.76a.75.75 0 0 1-1.061 1.06l-7.76-7.76a.25.25 0 0 0-.177-.073H1.75a.25.25 0 0 0-.25.25v5.025c0 .066.026.13.073.177l3.768 3.768a.75.75 0 0 1-1.061 1.06L.513 8.013A1.75 1.75 0 0 1 0 6.775m7 5.475a.75.75 0 0 1 .75-.75h7.5a.75.75 0 1 1 0 1.5h-7.5a.75.75 0 0 1-.75-.75m.75 2.25h4.5a.75.75 0 1 1 0 1.5h-4.5a.75.75 0 1 1 0-1.5"></path></svg>';
  var NAV_TAG_ICON_SVG = '<svg aria-hidden="true" focusable="false" viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="' + TAG_PATH + '"></path></svg>';
  var SIDEBAR_ICON_SVG = '<svg aria-hidden="true" focusable="false" viewBox="0 0 16 16" width="16" height="16" fill="currentColor"><path d="m4.177 7.823 2.396-2.396A.25.25 0 0 1 7 5.604v4.792a.25.25 0 0 1-.427.177L4.177 8.177a.25.25 0 0 1 0-.354Z"></path><path d="M0 1.75C0 .784.784 0 1.75 0h12.5C15.216 0 16 .784 16 1.75v12.5A1.75 1.75 0 0 1 14.25 16H1.75A1.75 1.75 0 0 1 0 14.25Zm1.75-.25a.25.25 0 0 0-.25.25v12.5c0 .138.112.25.25.25H9.5v-13Zm12.5 13a.25.25 0 0 0 .25-.25V1.75a.25.25 0 0 0-.25-.25H11v13Z"></path></svg>';
  var LIST_ICON_SVG = '<svg aria-hidden="true" focusable="false" viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M6 4h8M6 8h8M6 12h8"/><circle cx="2.5" cy="4" r="0.6" fill="currentColor" stroke="none"/><circle cx="2.5" cy="8" r="0.6" fill="currentColor" stroke="none"/><circle cx="2.5" cy="12" r="0.6" fill="currentColor" stroke="none"/></svg>';
  var CLOSE_ICON_SVG = '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false"><path d="M3 3l10 10M13 3L3 13" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" fill="none"/></svg>';

  function applyButtonMeta(btn, data) {
    var latest = data && data.latestTitle;
    var title = 'Releases · ' + btn.dataset.repo + (latest ? ' (latest ' + latest + ')' : '') + ', click to view';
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
    btn.title = 'Releases · ' + repo.full + ', click to view';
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

  /* ---------------- Preload the Releases page ---------------- */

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
    // Avoid an unhandled rejection when nobody is waiting on the preload; awaiting callers still see the rejection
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
    if (!res.ok) throw new Error('Failed to load the ' + label + ' page (HTTP ' + res.status + ')');
    var html = await res.text();
    var data = extractTemplate(html, url, kind);
    if (!data) {
      throw new Error('Could not find content on the ' + label + ' page: this repository may have no releases/tags, or the page structure has changed.');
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
    // Compare / copy buttons are meaningless inside the modal and may depend on components that are not loaded
    root.querySelectorAll('button').forEach(function (el) { el.remove(); });
    root.querySelectorAll('#release_page_title, h2.sr-only').forEach(function (el) { el.remove(); });

    // Assets are lazy-loaded fragments: strip src first and fill them manually when the modal opens / during preload.
    // The first (latest) release may instead carry a server-rendered truncated list (first 10 assets) with the
    // full fragment in data-deferred-src; treat that as the fetch source too, or it would stay truncated at 10.
    root.querySelectorAll('include-fragment[src], include-fragment[data-deferred-src]').forEach(function (el) {
      el.setAttribute('data-gh-src', el.getAttribute('src') || el.getAttribute('data-deferred-src'));
      el.removeAttribute('src');
      el.removeAttribute('data-deferred-src');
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

    // The "On this page" table of contents must be captured before cleaning (which removes sr-only headings, etc.)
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
      // Content container of the current Releases page
      source = doc.querySelector('section[aria-label="Releases results"]');
      if (!source) {
        var secs = Array.prototype.slice.call(doc.querySelectorAll('section[data-release-anchor]'));
        if (secs.length) {
          source = doc.createElement('div');
          secs.forEach(function (s) { source.appendChild(s); });
        }
      }
      if (!source) {
        // Last-resort fallback: the repository content area, minus navigation elements
        source = doc.querySelector('#repo-content-pjax-container');
        if (source) {
          source.querySelectorAll('nav,aside,header,footer,form,script,style').forEach(function (n) { n.remove(); });
        }
      }
    }

    if (!source) return null;

    // Import into the current document so custom elements (relative-time, etc.) upgrade and render properly
    var imported = document.importNode(source, true);
    cleanClone(imported, pageUrl);

    var assetSrcs = Array.prototype.slice.call(
      imported.querySelectorAll('include-fragment[data-gh-src]')
    ).map(function (el) { return el.getAttribute('data-gh-src'); }).filter(Boolean);

    return { template: imported, latestTitle: latestTitle, assetSrcs: assetSrcs, toc: toc };
  }

  /* ---------------- Assets fragments ---------------- */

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
      if (!res.ok) throw new Error('Assets request failed (HTTP ' + res.status + ')');
      var text = await res.text();
      // If redirected to a full page (e.g. the sign-in page), do not stuff the whole page into the modal
      if (/^\s*<!doctype/i.test(text)) throw new Error('Assets returned a full page');
      return text;
    })();

    assetCache.set(src, p);
    // Clear the cache on failure so the next open can retry
    p.then(function () {}, function () {
      if (assetCache.get(src) === p) assetCache.delete(src);
    });
    return p;
  }

  var COPY_ICON_SVG = '<svg aria-hidden="true" focusable="false" viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="5" y="5" width="9" height="9" rx="1.6"></rect><path d="M11 5V3.6A1.6 1.6 0 0 0 9.4 2H3.6A1.6 1.6 0 0 0 2 3.6v5.8A1.6 1.6 0 0 0 3.6 11H5"></path></svg>';

  function assetsSummaryOf(details) {
    if (!details) return null;
    var summaries = details.querySelectorAll('summary');
    for (var i = 0; i < summaries.length; i++) {
      if ((summaries[i].textContent || '').indexOf('Assets') !== -1) return summaries[i];
    }
    return null;
  }

  function assetLinksIn(details) {
    if (!details) return [];
    var links = [];
    Array.prototype.forEach.call(details.querySelectorAll('a[href*="/releases/download/"]'), function (a) {
      var href = a.href || a.getAttribute('href');
      if (href) links.push({ el: a, href: href });
    });
    return links;
  }

  function restoreAssetSpacing(holder) {
    holder.querySelectorAll('li').forEach(function (li) {
      li.style.display = '';
      li.removeAttribute('data-gh-asset-checking');
    });
  }

  function decorateAssetRows(holder) {
    var done = false;
    holder.querySelectorAll('li').forEach(function (li) {
      var link = li.querySelector('a[href*="/releases/download/"]');
      if (!link) return;
      li.setAttribute('data-gh-asset-checking', '');
      li.classList.add('gh-rel-asset-row');
      link.setAttribute('data-gh-asset-link', '');
      var checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.className = 'gh-rel-asset-check';
      checkbox.title = 'Select this asset';
      checkbox.setAttribute('aria-label', 'Select this asset');
      checkbox.dataset.ghAssetLink = link.href;
      checkbox.addEventListener('change', function () { syncAssetTools(li); });
      li.addEventListener('pointerdown', function (event) {
        if (isTouchPointer(event)) return;
        if (event.target.closest('a,button,input,select,textarea,label,[role="button"]')) return;
        startAssetDrag(li, checkbox, event);
      });
      li.addEventListener('click', function (event) {
        if (suppressNextAssetClick) return;
        // Ignore the click synthesized at the end of a scroll gesture on touch devices.
        if (assetScrollGuardUntil > Date.now()) return;
        var target = event.target;
        if (target.closest('a,button,input,select,textarea,label,[role="button"]')) return;
        if (event.detail > 0 && event.detail % 2 === 0) return;
        event.preventDefault();
        setAssetChecked(checkbox, !checkbox.checked);
      });
      var textWrap = link.closest('span') || link.parentElement;
      if (textWrap) {
        textWrap.classList.add('gh-rel-asset-name');
        textWrap.insertBefore(checkbox, textWrap.firstChild);
      } else {
        li.insertBefore(checkbox, li.firstChild);
      }
      done = true;
    });
    if (done) restoreAssetSpacing(holder);
    return done;
  }

  function assetCheckboxesIn(details) {
    return details ? Array.prototype.slice.call(details.querySelectorAll('.gh-rel-asset-check')) : [];
  }

  function checkedAssetLinks(details) {
    return assetCheckboxesIn(details).filter(function (box) { return box.checked; }).map(function (box) { return box.dataset.ghAssetLink; }).filter(Boolean);
  }

  var assetDragState = null;
  var suppressNextAssetClick = false;
  var assetTouchStart = null;
  var assetScrollGuardUntil = 0;
  var ASSET_TAP_SLOP_PX = 12;

  function noteAssetTouchStart(event) {
    if (!isTouchPointer(event)) return;
    assetTouchStart = { x: event.clientX, y: event.clientY, t: Date.now() };
  }

  function armAssetScrollGuard(event) {
    // Only a real swipe arms the guard: a tap with a few px of finger drift must
    // still register as a click, or blank-space taps on touch devices never toggle.
    if (!assetTouchStart) {
      if (event && isTouchPointer(event)) {
        assetTouchStart = { x: event.clientX, y: event.clientY, t: Date.now() };
      }
      return;
    }
    if (!event) return;
    var dx = event.clientX - assetTouchStart.x;
    var dy = event.clientY - assetTouchStart.y;
    if (Math.sqrt(dx * dx + dy * dy) > ASSET_TAP_SLOP_PX) {
      assetScrollGuardUntil = Date.now() + 400;
    }
  }

  function clearAssetTouchStart() {
    assetTouchStart = null;
  }

  function finishAssetDrag() {
    if (!assetDragState) return;
    assetDragState = null;
    document.documentElement.classList.remove('gh-rel-asset-dragging');
    document.removeEventListener('pointerup', finishAssetDrag);
    document.removeEventListener('pointercancel', finishAssetDrag);
    document.removeEventListener('pointermove', onAssetDragMove, true);
    document.removeEventListener('click', suppressDragClick, true);
  }

  function suppressDragClick(event) {
    if (!assetDragState && !suppressNextAssetClick) return;
    suppressNextAssetClick = false;
    event.preventDefault();
    event.stopPropagation();
    finishAssetDrag();
  }

  function setAssetChecked(checkbox, value) {
    if (checkbox.checked === value) return;
    checkbox.checked = value;
    checkbox.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function applyAssetDragTarget(target) {
    if (!assetDragState) return;
    if (target.closest('a,button,input,select,textarea,label,[role="button"]')) return;
    var row = target.closest('.gh-rel-asset-row');
    if (!row || !assetDragState.scope.contains(row)) return;
    if (assetDragState.applied.has(row)) return;
    assetDragState.applied.add(row);
    var checkbox = row.querySelector('.gh-rel-asset-check');
    if (!checkbox) return;
    setAssetChecked(checkbox, assetDragState.value);
  }

  function onAssetDragMove(event) {
    if (!assetDragState) return;
    var target = document.elementFromPoint(event.clientX, event.clientY);
    if (target) applyAssetDragTarget(target);
  }

  function isTouchPointer(event) {
    return !!event && (event.pointerType === 'touch' || event.pointerType === 'pen');
  }

  function startAssetDrag(li, checkbox, event) {
    // Touch/pen never starts a drag-select: on mobile a swipe is page scrolling,
    // and toggling only happens on a plain tap (the click handler below).
    if (isTouchPointer(event)) return;
    if (!event || (event.button !== undefined && event.button !== 0)) return;
    var value = !checkbox.checked;
    // Apply the starting row immediately. Previously it was only recorded and
    // relied on the trailing click, which a drag away from that row never delivers to it.
    setAssetChecked(checkbox, value);
    assetDragState = {
      scope: li.closest('details') || li,
      value: value,
      applied: new Set([li]),
      moved: false
    };
    // swallow the click that follows this pointerdown so the row is not toggled twice
    suppressNextAssetClick = true;
    document.documentElement.classList.add('gh-rel-asset-dragging');
    document.addEventListener('pointerup', finishAssetDrag);
    document.addEventListener('pointercancel', finishAssetDrag);
    document.addEventListener('pointermove', onAssetDragMove, true);
    document.addEventListener('click', suppressDragClick, true);
  }

  function syncAssetTools(fromElement) {
    var details = fromElement && fromElement.closest ? fromElement.closest('details') : null;
    if (!details) return;
    var tools = details.querySelector('.gh-rel-assets-tools');
    if (!tools) return;
    var boxes = assetCheckboxesIn(details);
    var master = tools.querySelector('input[type="checkbox"]');
    if (!master || !boxes.length) return;
    var checked = boxes.filter(function (box) { return box.checked; }).length;
    master.checked = checked === boxes.length;
    master.indeterminate = checked > 0 && checked < boxes.length;
    var copyBtn = tools.querySelector('.gh-rel-assets-copy-btn');
    if (copyBtn) {
      copyBtn.title = checked ? 'Copy checked asset links (' + checked + ')' : 'Copy all asset links';
      copyBtn.setAttribute('aria-label', copyBtn.title);
    }
  }

  async function copyText(text, btn) {
    var done = function () {
      if (!btn) return;
      var oldTitle = btn.title;
      btn.classList.add('gh-rel-assets-copied');
      btn.title = 'Copied';
      setTimeout(function () {
        btn.classList.remove('gh-rel-assets-copied');
        btn.title = oldTitle;
      }, 1200);
    };
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        throw new Error('Clipboard API unavailable');
      }
    } catch (e) {
      var textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.setAttribute('readonly', '');
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      textarea.setSelectionRange(0, textarea.value.length);
      document.execCommand('copy');
      textarea.remove();
    }
    done();
  }

  var JUMP_TO_ASSETS_ICON_SVG = '<svg aria-hidden="true" focusable="false" viewBox="0 0 16 16" width="14" height="14" fill="currentColor"><path d="M2.5 2.75a.75.75 0 0 1 .75-.75h9.5a.75.75 0 0 1 .75.75v2.19c0 .414-.336.75-.75.75H3.25a.75.75 0 0 1-.75-.75V2.75Zm0 4.5a.75.75 0 0 1 .75-.75h9.5a.75.75 0 0 1 .75.75v1.5a1.75 1.75 0 0 1-1.75 1.75H4.25A1.75 1.75 0 0 1 2.5 8.75v-1.5Zm4.19 3.97a.75.75 0 0 1 1.06 0l.94.94a.75.75 0 0 1-1.06 1.06l-.94-.94a.75.75 0 0 1 0-1.06Z"></path></svg>';

  function findAssetsDetails(section) {
    var detailsList = section.querySelectorAll('details');
    for (var i = 0; i < detailsList.length; i++) {
      if (assetsSummaryOf(detailsList[i])) return detailsList[i];
    }
    return null;
  }

  function scrollElementIntoModalBody(el) {
    if (!modalBodyEl || !el) return false;
    if (!modalBodyEl.contains(el)) return false;
    var bodyRect = modalBodyEl.getBoundingClientRect();
    var elRect = el.getBoundingClientRect();
    var top = modalBodyEl.scrollTop + (elRect.top - bodyRect.top) - 12;
    modalBodyEl.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
    return true;
  }

  function jumpToReleaseAssets(section) {
    if (!section || !modalBodyEl || !modalBodyEl.contains(section)) return;
    var details = findAssetsDetails(section);
    if (!details) return;
    if (!details.open) details.open = true;
    // Assets are filled asynchronously; keep retrying briefly so the jump
    // lands after the fragment has rendered and the section has grown.
    var attempts = 0;
    var tryScroll = function () {
      scrollElementIntoModalBody(details);
      if (attempts < 12) {
        attempts++;
        setTimeout(tryScroll, 120);
      }
    };
    requestAnimationFrame(tryScroll);
  }

  function isElementVisible(el) {
    if (!el || !el.isConnected) return false;
    if (el.getClientRects().length === 0) return false;
    var style = window.getComputedStyle(el);
    return style.visibility !== 'hidden' && style.display !== 'none';
  }

  function findReleaseTitleLink(section) {
    // Anchor on the release title (its tag link) rather than on the
    // "Latest" / "Pre-release" pills: only the newest stable and newest
    // prerelease releases carry those pills, every other release has neither.
    var link = section.querySelector('a[href*="/releases/tag/"]');
    if (link) return link;
    // Single-release view: no data-release-anchor wrapper and possibly no tag link.
    var body = section.querySelector('[data-test-selector="body-content"]');
    if (!body) return null;
    var box = body.closest('.Box') || body.closest('section') || section;
    var candidates = box.querySelectorAll('a[href*="/releases/tag/"], h1, h2, h3');
    for (var i = 0; i < candidates.length; i++) {
      if (box.contains(candidates[i])) return candidates[i];
    }
    return null;
  }

  function findVisibleReleaseLabel(section) {
    // GitHub renders the Latest / Pre-release pill twice (desktop and mobile
    // markup, one hidden by d-none / d-md-none), so pick the one actually shown.
    var labels = section.querySelectorAll('span.Label, span[class*="Label--"]');
    for (var i = 0; i < labels.length; i++) {
      var txt = (labels[i].textContent || '').trim();
      if (txt !== 'Latest' && txt !== 'Pre-release') continue;
      if (!isElementVisible(labels[i])) continue;
      return labels[i];
    }
    return null;
  }

  function addAssetsJumpButton(section) {
    if (!section || section.querySelector('.gh-rel-assets-jump-btn')) return;
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'gh-rel-assets-jump-btn';
    btn.innerHTML = JUMP_TO_ASSETS_ICON_SVG;
    btn.title = 'Jump to Assets';
    btn.setAttribute('aria-label', 'Jump to Assets');
    btn.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      jumpToReleaseAssets(section);
    });

    // Only the newest stable and newest prerelease carry a Latest / Pre-release
    // pill, so use it as the anchor when it is actually visible; otherwise fall
    // back to the release title so every release still gets the button.
    var label = findVisibleReleaseLabel(section);
    if (label) {
      var pillAnchor = label.closest('a');
      var before = pillAnchor && section.contains(pillAnchor) ? pillAnchor : label;
      var pillParent = before.parentElement;
      if (pillParent) {
        // put the button just before the pill (or its link wrapper)
        pillParent.insertBefore(btn, before);
        return;
      }
    }

    var anchor = findReleaseTitleLink(section);
    if (!anchor) return;
    var titleSpan = anchor.closest('span') || anchor;
    var titleRow = titleSpan.parentElement;
    if (!titleRow) return;
    // No visible pill: place the button right after the title (same slot the
    // pill would occupy), so all releases line up consistently.
    titleRow.insertBefore(btn, titleSpan.nextSibling);
  }

  function addAssetsJumpButtons(root) {
    if (!root) return;
    var sections = [];
    if (root.matches && root.matches('section[data-release-anchor]')) sections.push(root);
    Array.prototype.forEach.call(root.querySelectorAll('section[data-release-anchor]'), function (s) { sections.push(s); });
    sections.forEach(addAssetsJumpButton);
    // Single-release view: the Box itself is the section root.
    if (!sections.length && root.querySelector && root.querySelector('[data-test-selector="body-content"]')) {
      addAssetsJumpButton(root);
    }
  }

  function addAssetTools(details) {
    if (!details || details.querySelector('.gh-rel-assets-tools')) return;
    var summary = assetsSummaryOf(details);
    if (!summary) return;

    details.classList.add('gh-rel-assets-details');
    var tools = document.createElement('span');
    tools.className = 'gh-rel-assets-tools';

    var master = document.createElement('input');
    master.type = 'checkbox';
    master.className = 'gh-rel-assets-select-all';
    master.title = 'Select all assets';
    master.setAttribute('aria-label', 'Select all assets');
    master.addEventListener('change', function () {
      assetCheckboxesIn(details).forEach(function (box) { box.checked = master.checked; });
      syncAssetTools(details);
    });

    var copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'gh-rel-assets-copy-btn';
    copyBtn.innerHTML = COPY_ICON_SVG;
    copyBtn.title = 'Copy all asset links';
    copyBtn.setAttribute('aria-label', copyBtn.title);
    copyBtn.addEventListener('click', function () {
      var checked = checkedAssetLinks(details);
      var urls = checked.length ? checked : assetLinksIn(details).map(function (item) { return item.href; });
      var unique = [];
      urls.forEach(function (url) { if (unique.indexOf(url) === -1) unique.push(url); });
      if (unique.length) copyText(unique.join('\n'), copyBtn);
    });

    tools.appendChild(master);
    tools.appendChild(copyBtn);
    details.appendChild(tools);
    syncAssetTools(details);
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
        else {
          decorateAssetRows(holder);
          var details = holder.closest('details') || (frag.closest ? frag.closest('details') : null);
          addAssetTools(details);
        }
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
        a.textContent = "View this release's assets on GitHub";
        prepareAnchor(a, releasesUrl);
        p.appendChild(a);
        holder.replaceWith(p);
      }
    }));
  }

  /* ---------------- Modal ---------------- */

  /* ---------------- Drawer navigation (Releases / Tags + On this page) ---------------- */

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
    modalDrawerCloseBtnEl.title = 'Close navigation';
    modalDrawerCloseBtnEl.setAttribute('aria-label', 'Close navigation');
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
      empty.textContent = 'No entries';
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

  function findMarkedLatestIndex() {
    // The latest stable release is the section carrying GitHub's "Latest" label
    // (an anchor to /releases/latest); it is not always the first entry if newer
    // prereleases sit above it - and it may not be on this page at all (then -1).
    for (var i = 0; i < modalTargets.length; i++) {
      if (modalTargets[i].querySelector('a[href$="/releases/latest"]')) return i;
    }
    return -1;
  }

  function findTagIndex(tag) {
    if (!tag) return -1;
    var needle = '/releases/tag/' + tag;
    for (var i = 0; i < modalTargets.length; i++) {
      var anchors = modalTargets[i].querySelectorAll('a[href*="/releases/tag/"]');
      for (var j = 0; j < anchors.length; j++) {
        var href = anchors[j].getAttribute('href') || '';
        try { href = decodeURIComponent(href); } catch (e) {}
        var clean = href.split('#')[0].split('?')[0].replace(/\/+$/, '');
        if (clean.slice(-needle.length) === needle) return i;
      }
    }
    return -1;
  }

  function flashAndScroll(idx) {
    var target = modalTargets[idx];
    if (target) {
      target.classList.remove('gh-rel-flash');
      void target.offsetWidth;
      target.classList.add('gh-rel-flash');
    }
    scrollToTarget(idx);
  }

  function findHomepageLatestTag() {
    // The repository home page's About sidebar has a Releases section whose
    // latest-release link sits next to GitHub's "Latest" pill; reuse its tag.
    var links = document.querySelectorAll('a[href*="/releases/tag/"]');
    for (var i = 0; i < links.length; i++) {
      var a = links[i];
      if (a.closest('#' + MODAL_ID)) continue;
      if (a.closest('article, .markdown-body')) continue;
      var node = a;
      for (var depth = 0; depth < 5 && node; depth++) {
        node = node.parentElement;
        if (!node) break;
        var text = node.textContent || '';
        if (text.indexOf('Latest') !== -1 && text.trim().length < 300) {
          var m = (a.getAttribute('href') || '').match(/\/releases\/tag\/([^/?#]+)/);
          if (m) {
            try { return decodeURIComponent(m[1]); } catch (e) { return m[1]; }
          }
          break;
        }
      }
    }
    return null;
  }

  async function resolveLatestTag(repo) {
    var homeTag = findHomepageLatestTag();
    if (homeTag) return homeTag;
    var res = await fetch(releasesLatestUrlOf(repo), { credentials: 'same-origin' });
    if (!res.ok) throw new Error('No stable (Latest) release found for this repository.');
    var m = (res.url || '').match(/\/releases\/tag\/([^/?#]+)/);
    if (!m) throw new Error('No stable (Latest) release found for this repository.');
    try { return decodeURIComponent(m[1]); } catch (e) { return m[1]; }
  }

  function extractSingleRelease(html, pageUrl, tag) {
    var doc = new DOMParser().parseFromString(html, 'text/html');
    var bodyEl = doc.querySelector('[data-test-selector="body-content"]');
    var source = bodyEl && (bodyEl.closest('.Box') || bodyEl.closest('section') || bodyEl.parentElement);
    if (!source) {
      try { source = doc.querySelector('div.Box:has([data-test-selector="body-content"])'); } catch (e) {}
    }
    if (!source) {
      var results = doc.querySelector('section[aria-label="Releases results"]');
      source = results && results.querySelector('.Box');
    }
    if (!source) return null;
    var imported = document.importNode(source, true);
    cleanClone(imported, pageUrl);
    var assetSrcs = Array.prototype.slice.call(
      imported.querySelectorAll('include-fragment[data-gh-src]')
    ).map(function (el) { return el.getAttribute('data-gh-src'); }).filter(Boolean);
    return { template: imported, latestTitle: tag, assetSrcs: assetSrcs, toc: [tag] };
  }

  async function loadSingleLatest(repo, tag) {
    var cached = latestSingleCache.get(repo.key);
    if (cached && cached.tag === tag) return cached.data;
    var url = releaseTagUrlOf(repo, tag);
    var res = await fetch(url, {
      credentials: 'same-origin',
      headers: { 'Accept': 'text/html,application/xhtml+xml' }
    });
    if (!res.ok) throw new Error('Failed to load the ' + tag + ' release page (HTTP ' + res.status + ')');
    var data = extractSingleRelease(await res.text(), url, tag);
    if (!data) throw new Error('Could not find release content on the ' + tag + ' page.');
    latestSingleCache.set(repo.key, { tag: tag, data: data });
    return data;
  }

  function isStableSection(section) {
    // Stable = carries neither a "Pre-release" nor a "Draft" label. Label
    // spans are duplicated (desktop/mobile), so any match decides.
    var labels = section.querySelectorAll('span[class*="Label"]');
    for (var i = 0; i < labels.length; i++) {
      var text = (labels[i].textContent || '').trim();
      if (text === 'Pre-release' || text === 'Draft') return false;
    }
    return true;
  }

  function stableTagOf(section) {
    var a = section.querySelector('a[href*="/releases/tag/"]');
    if (!a) return null;
    var m = (a.getAttribute('href') || '').match(/\/releases\/tag\/([^/?#]+)/);
    if (!m) return null;
    try { return decodeURIComponent(m[1]); } catch (e) { return m[1]; }
  }

  function stableLabelOf(section) {
    var a = section.querySelector('a[href*="/releases/tag/"]');
    var text = a ? (a.textContent || '').trim() : '';
    return text || stableTagOf(section) || '';
  }

  var STABLE_BATCH_SIZE = 10;
  var STABLE_MAX_PAGES = 100;

  function appendStableSection(scan, repo, section) {
    scan.container.appendChild(section);
    var idx = modalTargets.length;
    modalTargets.push(section);
    modalToc.push(stableLabelOf(section));
    rebuildToc();
    loadAssetsInto(section, repo).catch(function (e) {
      console.warn('[gh-releases-modal] Failed to load assets', e);
    });
    addAssetsJumpButtons(section);
    if (!scan.firstShown) {
      scan.firstShown = true;
      if (scan.statusEl) scan.statusEl.remove();
      flashAndScroll(idx);
    }
    return idx;
  }

  async function fetchReleasesPageData(repo, page) {
    if (page === 1) {
      var cached = cacheFor('releases').get(repo.key);
      if (cached && cached.status === 'ready') return cached.data;
      var entry = getEntry(repo, null, 'releases');
      await entry.promise;
      return entry.data;
    }
    var url = releasesUrlOf(repo) + '?page=' + page;
    var res = await fetch(url, {
      credentials: 'same-origin',
      headers: { 'Accept': 'text/html,application/xhtml+xml' }
    });
    if (!res.ok) return null;
    return extractTemplate(await res.text(), url, 'releases');
  }

  async function collectStableBatch(repo, scan, want) {
    if (!scan || scan.loading || scan.done) return;
    scan.loading = true;
    var added = 0;
    try {
      while (added < want && !scan.done) {
        if (!modalOpen || scan !== stableScan || scan.seq !== modalSeq || !modalStableOnly) return;
        if (!scan.pending.length) {
          if (scan.lastPage) { scan.done = true; break; }
          if (scan.page > STABLE_MAX_PAGES) { scan.done = true; scan.capped = true; break; }
          if (scan.statusEl && scan.statusEl.isConnected) {
            scan.statusEl.textContent = 'Loading stable releases… (page ' + scan.page + ')';
          }
          var pageData = await fetchReleasesPageData(repo, scan.page);
          scan.page++;
          if (!modalOpen || scan !== stableScan || scan.seq !== modalSeq || !modalStableOnly) return;
          if (!pageData) { scan.done = true; break; }
          var pageClone = pageData.template.cloneNode(true);
          var sections = Array.prototype.slice.call(pageClone.querySelectorAll('section[data-release-anchor]'));
          if (!sections.length) { scan.done = true; break; }
          scan.pending = sections;
          if (sections.length < 10) scan.lastPage = true;
        }
        var section = scan.pending.shift();
        if (!isStableSection(section)) continue;
        var tag = stableTagOf(section);
        if (tag) {
          if (scan.seenTags.has(tag)) continue;
          scan.seenTags.add(tag);
        }
        appendStableSection(scan, repo, section);
        added++;
      }
    } finally {
      scan.loading = false;
    }
    if (scan.done && scan.capped && !scan.noteShown && modalTargets.length) {
      scan.noteShown = true;
      var note = document.createElement('div');
      note.className = 'gh-rel-stable-status';
      note.textContent = 'Showing stable releases from the first ' + STABLE_MAX_PAGES + ' pages only.';
      scan.container.appendChild(note);
    }
  }

  function onStableScroll() {
    if (!modalOpen || !modalStableOnly || !stableScan || stableScan.loading || stableScan.done) return;
    if (!modalBodyEl) return;
    if (modalBodyEl.scrollTop + modalBodyEl.clientHeight < modalBodyEl.scrollHeight - 300) return;
    var repo = parseRepoPath();
    if (!repo || repo.key !== stableScan.repoKey) return;
    collectStableBatch(repo, stableScan, STABLE_BATCH_SIZE).catch(function (e) {
      console.warn('[gh-releases-modal] Failed to load more stable releases', e);
      if (stableScan) stableScan.done = true;
    });
  }

  async function showStableReleases() {
    if (!modalOpen) return;
    closeDrawer(false);
    var repo = parseRepoPath();
    if (!repo) return;
    if (modalStableOnly && stableScan) { flashAndScroll(0); return; }

    var entry = getEntry(repo, null, 'releases');
    if (entry.status !== 'ready') {
      showLoading('Loading stable releases…');
      try { await entry.promise; } catch (err) {
        if (modalOpen) showError(err, repo, 'releases');
        return;
      }
      if (!modalOpen) return;
    }

    var seq = ++modalSeq;
    modalStableOnly = true;
    modalCurrentKind = 'releases';
    modalCurrentEntry = entry;
    updateViewChrome(repo, 'releases');
    modalBodyEl.replaceChildren();
    var container = document.createElement('div');
    container.className = 'gh-rel-stable-list';
    var statusEl = document.createElement('div');
    statusEl.className = 'gh-rel-stable-status';
    statusEl.textContent = 'Loading stable releases…';
    container.appendChild(statusEl);
    modalBodyEl.appendChild(container);
    modalBodyEl.scrollTop = 0;
    modalTargets = [];
    modalToc = [];
    rebuildToc();

    var scan = {
      seq: seq, repoKey: repo.key, page: 1, pending: [],
      seenTags: new Set(), done: false, lastPage: false, capped: false,
      loading: false, firstShown: false, noteShown: false,
      container: container, statusEl: statusEl
    };
    stableScan = scan;

    // Shortcut: show the latest stable release immediately when it is not on page 1.
    var latestTag = null;
    try { latestTag = await resolveLatestTag(repo); } catch (e) { latestTag = null; }
    if (!modalOpen || scan !== stableScan || scan.seq !== modalSeq) return;
    if (latestTag) {
      var onFirstPage = false;
      var peek = entry.data.template.cloneNode(true);
      var peekSections = peek.querySelectorAll('section[data-release-anchor]');
      for (var i = 0; i < peekSections.length; i++) {
        if (stableTagOf(peekSections[i]) === latestTag) { onFirstPage = true; break; }
      }
      if (!onFirstPage) {
        try {
          var single = await loadSingleLatest(repo, latestTag);
          if (!modalOpen || scan !== stableScan || scan.seq !== modalSeq) return;
          scan.seenTags.add(latestTag);
          appendStableSection(scan, repo, single.template.cloneNode(true));
        } catch (e) { /* fall through to the page scan below */ }
      }
    }

    try {
      await collectStableBatch(repo, scan, Math.max(0, STABLE_BATCH_SIZE - modalTargets.length));
    } catch (e) {
      console.warn('[gh-releases-modal] Failed to load stable releases', e);
      scan.done = true;
    }
    if (!modalOpen || scan !== stableScan) return;
    if (!modalTargets.length) {
      stableScan = null;
      modalStableOnly = false;
      showError(new Error('No stable (Latest) release found for this repository.'), repo, 'releases');
    }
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
      modalExtLinkEl.title = 'Open the ' + label + ' page in a new tab';
      modalExtLinkEl.setAttribute('aria-label', modalExtLinkEl.title);
    }
    if (modalRefreshBtnEl) {
      modalRefreshBtnEl.title = 'Refresh ' + label;
      modalRefreshBtnEl.setAttribute('aria-label', 'Refresh ' + label);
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

    if (kind === modalCurrentKind && modalCurrentEntry && modalCurrentEntry.status === 'ready' && !modalStableOnly) {
      closeDrawer(true);
      return;
    }

    var seq = ++modalSeq;
    modalCurrentKind = kind;
    stableScan = null;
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

    showLoading(kind === 'tags' ? 'Loading Tags…' : 'Loading Releases…');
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
    modalExtLinkEl.title = 'Open the Releases page in a new tab';
    modalExtLinkEl.setAttribute('aria-label', 'Open the Releases page in a new tab');
    modalExtLinkEl.textContent = '↗';

    modalRefreshBtnEl = document.createElement('button');
    modalRefreshBtnEl.type = 'button';
    modalRefreshBtnEl.className = 'gh-rel-icon-btn';
    modalRefreshBtnEl.title = 'Refresh Releases';
    modalRefreshBtnEl.setAttribute('aria-label', 'Refresh Releases');
    modalRefreshBtnEl.textContent = '↻';
    modalRefreshBtnEl.addEventListener('click', function () { refreshCurrent(); });

    modalCloseBtnEl = document.createElement('button');
    modalCloseBtnEl.type = 'button';
    modalCloseBtnEl.className = 'gh-rel-icon-btn';
    modalCloseBtnEl.title = 'Close';
    modalCloseBtnEl.setAttribute('aria-label', 'Close');
    modalCloseBtnEl.innerHTML = CLOSE_ICON_SVG;
    modalCloseBtnEl.addEventListener('click', function () { closeModal(true); });

    header.appendChild(modalTitleEl);
    header.appendChild(modalExtLinkEl);
    header.appendChild(modalRefreshBtnEl);
    header.appendChild(modalCloseBtnEl);

    // Toolbar: matches the Releases page PageHeader ("expand navigation button + title")
    var toolbar = document.createElement('div');
    toolbar.className = 'gh-rel-toolbar';

    modalToggleBtnEl = document.createElement('button');
    modalToggleBtnEl.type = 'button';
    modalToggleBtnEl.className = 'gh-rel-toggle-btn';
    modalToggleBtnEl.title = 'Show Releases and Tags navigation';
    modalToggleBtnEl.setAttribute('aria-label', 'Show Releases and Tags navigation');
    modalToggleBtnEl.setAttribute('aria-expanded', 'false');
    modalToggleBtnEl.setAttribute('aria-controls', 'gh-rel-drawer');
    modalToggleBtnEl.innerHTML = SIDEBAR_ICON_SVG;
    modalToggleBtnEl.addEventListener('click', function () {
      if (drawerOpen) closeDrawer(true); else openDrawer();
    });

    modalToolbarTitleEl = document.createElement('span');
    modalToolbarTitleEl.className = 'gh-rel-toolbar-title';
    modalToolbarTitleEl.textContent = 'Releases';

    modalLatestBtnEl = document.createElement('button');
    modalLatestBtnEl.type = 'button';
    modalLatestBtnEl.className = 'gh-rel-latest-btn Label Label--success Label--large';
    modalLatestBtnEl.textContent = 'Latest';
    modalLatestBtnEl.title = 'Show all stable releases';
    modalLatestBtnEl.setAttribute('aria-label', 'Show all stable releases');
    modalLatestBtnEl.addEventListener('click', function () { showStableReleases(); });

    toolbar.appendChild(modalToggleBtnEl);
    toolbar.appendChild(modalToolbarTitleEl);
    toolbar.appendChild(modalLatestBtnEl);

    modalBodyEl = document.createElement('div');
    modalBodyEl.className = 'gh-rel-body';
    modalBodyEl.addEventListener('scroll', onStableScroll, { passive: true });
    modalBodyEl.addEventListener('touchmove', armAssetScrollGuard, { passive: true });
    modalBodyEl.addEventListener('pointermove', function (e) { if (isTouchPointer(e)) armAssetScrollGuard(e); }, { passive: true });
    modalBodyEl.addEventListener('pointerdown', noteAssetTouchStart, { passive: true });
    modalBodyEl.addEventListener('touchstart', noteAssetTouchStart, { passive: true });
    modalBodyEl.addEventListener('pointerup', clearAssetTouchStart, { passive: true });
    modalBodyEl.addEventListener('pointercancel', clearAssetTouchStart, { passive: true });
    modalBodyEl.addEventListener('touchend', clearAssetTouchStart, { passive: true });
    modalBodyEl.addEventListener('touchcancel', clearAssetTouchStart, { passive: true });

    // Drawer scrim + left navigation drawer (Releases / Tags + On this page)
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
    p.textContent = text || 'Loading Releases…';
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
    title.textContent = 'Failed to load ' + label;

    var msg = document.createElement('p');
    msg.textContent = (err && err.message) || 'Unknown error';

    var retryBtn = document.createElement('button');
    retryBtn.type = 'button';
    retryBtn.className = 'gh-rel-retry';
    retryBtn.textContent = 'Retry';
    retryBtn.addEventListener('click', function () { refreshCurrent(); });

    var link = document.createElement('a');
    link.href = kind === 'tags' ? tagsUrlOf(repo) : releasesUrlOf(repo);
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.setAttribute('data-turbo', 'false');
    link.textContent = 'Open the ' + label + ' page';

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
    modalStableOnly = false;
    stableScan = null;
    modalBodyEl.replaceChildren();
    var clone = entry.data.template.cloneNode(true);
    modalBodyEl.appendChild(clone);
    modalBodyEl.scrollTop = 0;
    modalTargets = getScrollTargets(clone, kind);
    if (kind !== 'tags') addAssetsJumpButtons(clone);
    modalToc = (entry.data && entry.data.toc) || [];
    updateViewChrome(repo, kind);
    rebuildToc();
    if (kind !== 'tags') {
      loadAssetsInto(clone, repo).catch(function (e) {
        console.warn('[gh-releases-modal] Failed to load assets', e);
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
    modalStableOnly = false;
    stableScan = null;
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
    showLoading('Refreshing ' + label + '…');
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

  /* ---------------- Turbo / route changes ---------------- */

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
      // After Turbo swaps the body, the modal node may have been removed; reset state and re-inject the button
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

  /* ---------------- Initialization ---------------- */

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
