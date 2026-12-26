/* 全局 Ctrl+K 命令搜索面板：支持导航直达与本机业务实库检索 */
(() => {
  'use strict';
  const A = window.IDDesignAPI;
  if (!A) return;
  const { esc, icon } = A;

  const NAV_SYNONYMS = {
    overview: '首页 总览 指挥台 战备 红绿灯 利润 今日',
    'workspace/recharge': '自动充值 兑换开通 直充 充卡 自助',
    'recharge/start': '手动充值 弹窗 浏览器 比特 chrome',
    'online-recharge/chatgpt': 'chatgpt 充值 卡池 免税地址 系统配置 挂起 选路',
    'online-recharge/proxies': '代理 ip 线路 ph eg 菲律宾 埃及 测速',
    'online-recharge/cdks': 'cdk 兑换码 卡密 发码',
    'staff/finance/cards': '银行卡 卡池 一卡几充 单卡账本',
    'staff/finance/reconciliation': '代充对账 扣款 账单 流水',
    'workspace/renewals': '续费 到期 催费 提醒',
    'workspace/finance-renewals': '财务续费 待续费',
    'orders/gpt': 'gpt 订单 账单',
    'orders/claude': 'claude 订单',
    'orders/gemini': 'gemini 订单',
    'orders/grok': 'grok 订单',
    'orders/statistics': '统计 利润 报表 财务 毛利',
    'customers/list': '客户 微信 tg 老客',
    'customers/tenants': '租户',
    'mailboxes/relay': '隐藏邮箱 苹果 relay icloud',
    'mailboxes/google': '谷歌邮箱 gmail',
    'mailboxes/microsoft': '微软邮箱 outlook hotmail',
    'plugins/mailboxes': '邮箱查询 查询码 验证码',
    'plugins/websites': '网站监控 告警 检测 访问',
    'settings/exchange-rates': '汇率 cny php egp usd myr',
    'settings/monitoring': '监控通知 telegram 备份 告警',
    data: '数据中心 谷歌表格 流量 ga4 cloudflare'
  };

  const QUICK_ACTIONS = [
    { title: '去代充工作台（自动 / 直充）', subtitle: '支持粘贴 JSON 识别老客、直充 Plus / Pro、失败一键转手动', badge: '高频', route: 'workspace/recharge' },
    { title: '去手动充值弹窗', subtitle: '直接弹出本机完整 Chrome 窗口执行手动开通', badge: '高频', route: 'recharge/start' },
    { title: '查看今日指挥台', subtitle: '战备红绿灯、3 天内到期续费快催、经营概况', badge: '首页', route: 'overview' },
    { title: '银行卡池与单卡账本', subtitle: '查看可用卡余量、批量导入、单卡扣款汇总', badge: '弹药', route: 'staff/finance/cards' },
    { title: '代理池与套餐选路', subtitle: '查看 PH / EG 线路存活与测速状态', badge: '弹药', route: 'online-recharge/proxies' },
    { title: '续费管理与催费', subtitle: '处理即将到期与待续费客户', badge: '复购', route: 'workspace/renewals' }
  ];

  let dialog, inputEl, resultsEl, statusEl;
  let flatItems = [];
  let activeIndex = 0;
  let debounceTimer = null;
  let activeController = null;
  let lastQuery = '';
  let lastRemoteGroups = [];
  let remoteLoading = false;
  let remoteError = '';

  function buildNavCatalog() {
    const seen = new Set();
    const items = [];
    for (const [groupName, , children] of A.navigation || []) {
      for (const [label, route] of children || []) {
        if (!route || seen.has(route) || !A.canVisit(route)) continue;
        seen.add(route);
        items.push({
          title: label,
          subtitle: `${groupName} · #/${route}`,
          badge: groupName,
          route,
          searchText: `${label} ${groupName} ${route} ${NAV_SYNONYMS[route] || ''}`.toLowerCase()
        });
      }
    }
    return items;
  }

  function matchNavigation(query) {
    const q = query.trim().toLowerCase();
    const catalog = buildNavCatalog();
    if (!q) {
      return QUICK_ACTIONS.filter(item => A.canVisit(item.route));
    }
    const tokens = q.split(/\s+/).filter(Boolean);
    return catalog.filter(item => tokens.every(token => item.searchText.includes(token))).slice(0, 6);
  }

  function renderResults() {
    if (!resultsEl) return;
    const query = (inputEl?.value || '').trim();
    const navItems = matchNavigation(query);
    const groups = [];
    if (navItems.length) {
      groups.push({
        key: 'nav',
        label: query ? '直达页面' : '常用快捷入口',
        items: navItems
      });
    }
    if (query && lastRemoteGroups.length) {
      for (const group of lastRemoteGroups) {
        if (Array.isArray(group.items) && group.items.length) groups.push(group);
      }
    }

    flatItems = [];
    if (!groups.length) {
      const msg = remoteLoading
        ? '正在检索订单、客户、账号与代充记录…'
        : remoteError
          ? remoteError
          : query
            ? `未找到与「${query}」匹配的页面或业务记录`
            : '输入邮箱、订单号、兑换码、客户名称、卡尾号或功能名即可跳转';
      resultsEl.innerHTML = `<div class="command-palette-status">${esc(msg)}</div>`;
      if (statusEl) statusEl.textContent = remoteLoading ? '检索中…' : '共 0 条结果';
      return;
    }

    const html = groups.map(group => {
      const rows = group.items.map(item => {
        const index = flatItems.length;
        flatItems.push(item);
        const selected = index === activeIndex;
        return `<li><button type="button" class="command-palette-item" role="option" data-palette-index="${index}" aria-selected="${selected}">
          <span class="command-palette-item-main">
            <span class="command-palette-item-title">${esc(item.title)}</span>
            ${item.subtitle ? `<span class="command-palette-item-sub">${esc(item.subtitle)}</span>` : ''}
          </span>
          ${item.badge ? `<span class="command-palette-badge">${esc(item.badge)}</span>` : ''}
        </button></li>`;
      }).join('');
      return `<section class="command-palette-group" aria-label="${esc(group.label)}">
        <div class="command-palette-group-title">${esc(group.label)}</div>
        <ul class="command-palette-list" role="listbox">${rows}</ul>
      </section>`;
    }).join('');
    resultsEl.innerHTML = html;
    if (activeIndex >= flatItems.length) activeIndex = 0;
    syncSelection(false);
    if (statusEl) {
      statusEl.textContent = remoteLoading
        ? `已匹配 ${flatItems.length} 项，正在补充实时数据…`
        : remoteError
          ? `已匹配 ${flatItems.length} 项（${remoteError}）`
          : `共 ${flatItems.length} 项`;
    }
  }

  function syncSelection(scroll = true) {
    if (!resultsEl) return;
    const buttons = resultsEl.querySelectorAll('[data-palette-index]');
    buttons.forEach((btn, idx) => {
      const selected = idx === activeIndex;
      btn.setAttribute('aria-selected', String(selected));
      if (selected && scroll) btn.scrollIntoView({ block: 'nearest' });
    });
  }

  function selectItem(index) {
    const item = flatItems[index];
    if (!item) return;
    closePalette();
    if (item.route) A.go(item.route);
  }

  async function fetchRemoteSearch(query) {
    if (!window.IDLocalData) return;
    activeController?.abort();
    const controller = new AbortController();
    activeController = controller;
    remoteLoading = true;
    remoteError = '';
    renderResults();
    try {
      const res = await fetch('/api/local/command-center/search?q=' + encodeURIComponent(query), {
        credentials: 'same-origin',
        cache: 'no-store',
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(6000)])
      });
      if (controller !== activeController) return;
      if (!res.ok) throw new Error(res.status === 401 ? '登录已失效' : '检索暂不可用');
      const data = await res.json();
      if (controller !== activeController) return;
      lastRemoteGroups = Array.isArray(data?.groups) ? data.groups : [];
      remoteLoading = false;
      activeIndex = 0;
      renderResults();
    } catch (error) {
      if (controller !== activeController || error?.name === 'AbortError') return;
      remoteLoading = false;
      remoteError = error?.message || '业务检索暂不可用';
      renderResults();
    }
  }

  function onInput() {
    const query = (inputEl?.value || '').trim();
    if (query === lastQuery) return;
    lastQuery = query;
    activeIndex = 0;
    clearTimeout(debounceTimer);
    activeController?.abort();
    activeController = null;
    remoteError = '';
    if (!query) {
      lastRemoteGroups = [];
      remoteLoading = false;
      renderResults();
      return;
    }
    renderResults();
    if (window.IDLocalData && query.length >= 2) {
      debounceTimer = setTimeout(() => { void fetchRemoteSearch(query); }, 180);
    }
  }

  function ensureDialog() {
    if (dialog) return dialog;
    dialog = document.getElementById('command-palette-dialog');
    if (!dialog) {
      dialog = document.createElement('dialog');
      dialog.id = 'command-palette-dialog';
      dialog.className = 'command-palette-dialog';
      document.body.append(dialog);
    }
    dialog.innerHTML = `
      <div class="command-palette-head">
        ${icon('search')}
        <label class="sr-only" id="command-palette-title" for="command-palette-input">全局搜索</label>
        <input id="command-palette-input" class="command-palette-input" type="search" autocomplete="off" spellcheck="false"
          placeholder="搜邮箱、订单号、客户、兑换码、卡尾号或功能页…" aria-label="全局搜索" />
        <button type="button" class="command-palette-close" id="command-palette-close" aria-label="关闭搜索">ESC</button>
      </div>
      <div class="command-palette-results" id="command-palette-results"></div>
      <footer class="command-palette-foot">
        <span class="command-palette-hints">
          <span><kbd>↑</kbd><kbd>↓</kbd> 选择</span>
          <span><kbd>Enter</kbd> 打开</span>
          <span><kbd>Esc</kbd> 关闭</span>
        </span>
        <span id="command-palette-status" role="status"></span>
      </footer>`;
    inputEl = dialog.querySelector('#command-palette-input');
    resultsEl = dialog.querySelector('#command-palette-results');
    statusEl = dialog.querySelector('#command-palette-status');

    inputEl.addEventListener('input', onInput);
    inputEl.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closePalette();
        return;
      }
      if (event.key === 'ArrowDown') {
        if (!flatItems.length) return;
        event.preventDefault();
        activeIndex = (activeIndex + 1) % flatItems.length;
        syncSelection(true);
      } else if (event.key === 'ArrowUp') {
        if (!flatItems.length) return;
        event.preventDefault();
        activeIndex = (activeIndex - 1 + flatItems.length) % flatItems.length;
        syncSelection(true);
      } else if (event.key === 'Enter' && !event.isComposing) {
        if (!flatItems.length) return;
        event.preventDefault();
        selectItem(activeIndex);
      }
    });
    resultsEl.addEventListener('click', (event) => {
      const btn = event.target.closest('[data-palette-index]');
      if (!btn) return;
      selectItem(Number(btn.dataset.paletteIndex));
    });
    dialog.querySelector('#command-palette-close').addEventListener('click', closePalette);
    if (A.dismissOnBackdrop) A.dismissOnBackdrop(dialog, closePalette);
    dialog.addEventListener('close', () => {
      clearTimeout(debounceTimer);
      activeController?.abort();
      activeController = null;
      remoteLoading = false;
    });
    return dialog;
  }

  function openPalette(initialQuery = '') {
    const dlg = ensureDialog();
    if (!dlg.open) dlg.showModal();
    if (typeof initialQuery === 'string' && initialQuery) {
      inputEl.value = initialQuery;
      lastQuery = '';
      onInput();
    } else {
      inputEl.value = '';
      lastQuery = '';
      lastRemoteGroups = [];
      remoteLoading = false;
      remoteError = '';
      activeIndex = 0;
      renderResults();
    }
    requestAnimationFrame(() => inputEl?.focus({ preventScroll: true }));
  }

  function closePalette() {
    if (dialog?.open) dialog.close();
  }

  function initTrigger() {
    const trigger = document.getElementById('command-palette-trigger');
    if (trigger && !trigger.dataset.bound) {
      trigger.dataset.bound = '1';
      const iconSlot = trigger.querySelector('[data-palette-icon]');
      if (iconSlot) iconSlot.innerHTML = icon('search');
      trigger.addEventListener('click', () => openPalette());
    }
  }

  document.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      if (dialog?.open) closePalette();
      else openPalette();
    }
  });

  window.addEventListener('message', (event) => {
    if (event.origin !== window.location.origin) return;
    if (event.data?.type === 'id-open-command-palette') {
      if (dialog?.open) closePalette();
      else openPalette();
    }
  });

  A.openCommandPalette = openPalette;
  A.closeCommandPalette = closePalette;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initTrigger, { once: true });
  } else {
    initTrigger();
  }
})();
