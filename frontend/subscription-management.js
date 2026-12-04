(() => {
  'use strict';

  const A = window.IDDesignAPI, D = window.IDLocalData;
  const { $, esc, button, textAction } = A;
  const labels = { all: 'all', gpt: 'GPT', claude: 'Claude', gemini: 'Gemini', grok: 'Grok' };
  const { subscriptionStateLabels: states, subscriptionTime: parseTime, subscriptionDuration } = window.IDOrderOpening;
  const codeStates = { active: '有效', missing: '未登记', expired: '已过期', disabled: '已停用',
    auth_failed: '授权失败', conflict: '资料冲突', not_applicable: '不适用' };
  const scopes = ['inventory', 'commerce', 'tools/mailbox-pool', 'subscription-management'];
  const tableId = 'subscription-accounts';
  const reviewNotice = '资料在填写期间已更新。当前输入已保留，请重新核对后提交。';
  const reviewButton = () => `<button class="button" type="button" data-action="subscriptions-review" hidden>重新读取并核对</button>`;
  const scopeLabels = { all: '全部订阅', customer: '客户订阅', owned: '自有订阅',
    upcoming: '即将到期', expired: '已到期', dead: '死号', unlinked: '无邮箱' };
  const recentSortLabels = { dead: '最新死号优先', unlinked: '最新订单优先' };
  const archiveScopes = new Set(['expired', 'dead']);
  const hour = 3_600_000, day = 24 * hour;
  let snapshot, error, requestNumber = 0, clearCopy, ownerContext, expiryTimer, frameObserver;
  const frameHeights = new Map();
  const product = () => {
    const [section, name] = A.state.route.split('/');
    return section === 'subscriptions' ? labels[name] || '' : '';
  };
  const active = () => Boolean(product() && D?.subscriptions &&
    (!D.authRequired || ['admin', 'super'].includes(D.actor()?.role)));
  const filterKey = () => 'subscription-filters:' + product();
  const filters = () => {
    const key = filterKey();
    if (!A.state.drafts.has(key)) {
      A.state.drafts.set(key, { scope: 'all', product: 'all', input: '', query: '', status: '', sorts: {}, page: 1,
        pageSize: window.IDPagination.defaultPageSize });
    }
    return A.state.drafts.get(key);
  };
  const selectedScope = () => filters().scope || 'all';
  const selectedSort = () => filters().sorts?.[selectedScope()] || window.IDListOrder.defaultSubscriptionSort(selectedScope());
  const scopeOptions = () => Object.keys(scopeLabels).filter(scope => scope !== 'owned' || ['all', 'Claude'].includes(product()));
  const currentSnapshot = () => snapshot?.product === product() && snapshot.scope === selectedScope() ? snapshot : null;
  const currentRow = id => currentSnapshot()?.items.find(row => row.id === id);
  const confirmationRevision = (row, id) =>
    row.history.find(item => item.source === 'order' && item.sourceId === id)?.confirmationRevision || snapshot?.revision;
  const filterProduct = () => product() === 'all' ? filters().product || 'all' : product();
  const editorOpen = form => form.isConnected && form.closest('dialog')?.open;
  function scopeCountText(scope) {
    const count = snapshot?.filterProduct === filterProduct() ? snapshot.scopeCounts?.[scope] : undefined;
    return Number.isSafeInteger(count) && count >= 0 ? count.toLocaleString('zh-CN') : '—';
  }
  function requestFilters() {
    const f = filters();
    return { product: filterProduct(), scope: selectedScope(), query: f.query.trim(), status: f.status,
      sort: selectedSort(), page: f.page, pageSize: f.pageSize };
  }
  const timeFormatter = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'short' });
  const displayDate = value => Number.isFinite(parseTime(value)) ? timeFormatter.format(parseTime(value)) : '未登记';
  const displayDays = value => Number.isInteger(value) ? `${value} 天` : '—';
  const estimatedNow = data => data.serverTime + performance.now() - data.receivedAt;
  function countdown(series) {
    if (series.status === 'ended' || series.periodStatus === 'ended')
      return Number.isFinite(parseTime(series.endedAt)) ? '已终止 · ' + esc(displayDate(series.endedAt)) : '已终止 · 未登记终止时间';
    const expiry = parseTime(series.expiry), data = currentSnapshot();
    if (series.status === 'dead') return '账号死号';
    if (!Number.isFinite(expiry)) return '未登记到期时间';
    if (!Number.isFinite(data?.serverTime)) return esc(displayDate(series.expiry));
    return `<span data-subscription-countdown="${expiry}">${subscriptionDuration(expiry, estimatedNow(data))}</span>`;
  }
  const lineValues = (row, render) => row.series.map(series => `<div>${render(series)}</div>`).join('');
  const stateTag = status => A.tag(states[status] || '待核对', status === 'active' ? 'green' : status === 'pending' ? 'warning' : '');
  const emailAccount = row => row.registrationEmail || row.account || '未登记';
  const canCopy = row => !row.conflict && !row.missingAssociation && row.credentialStatus !== 'conflict';

  function columns() {
    return [
      { id: 'customer', label: '客户', render: row => esc(row.conflict ? '归属待核对' : row.customerName || (row.scope === 'owned' ? '自用' : '未登记')) },
      { id: 'contact', label: '客户联系方式', render: row => {
        const labels = A.modules.commerce?.subscriptionContacts?.(row.contacts, true);
        return labels ? textAction(labels, 'subscriptions-contacts', `data-id="${esc(row.id)}"`) : '—';
      } },
      { id: 'email', label: '邮箱账号', class: 'email-cell',
        render: row => esc(row.account || '未登记 · ' + (row.history[0]?.orderNo || '—')) },
      ...(product() === 'all' ? [{ id: 'product', label: '产品' }] : []),
      { id: 'plan', label: '订阅套餐', render: row => lineValues(row, series => esc(series.plan || '待核对')) },
      { id: 'start', label: '订阅时间', render: row => lineValues(row, series => esc(displayDate(series.start))) },
      { id: 'expiry', label: '到期时间', render: row => lineValues(row, series =>
        series.renewalExpiryPending ? '未登记到期时间' : esc(displayDate(series.expiry))) },
      { id: 'days', label: '到期倒计时', mobileSummary: true, render: row => lineValues(row, countdown) },
      { id: 'status', label: '订阅状态', render: row => row.status === 'dead' ? stateTag('dead') :
        lineValues(row, series => stateTag(series.status)) +
        (row.conflict ? A.tag('归属待核对', 'warning') : '') + (!row.account ? A.tag('邮箱未登记', '') : '') },
      { id: 'ownerName', label: '归属人',
        render: row => esc(row.ownerName || (row.ownerEligible ? '未设置' : '—')) },
      { id: 'operatorName', label: '操作人', render: row => esc(row.operatorName || '历史未记录') },
      ...(product() === 'Claude' ? [{ id: 'code', label: '查询码状态／剩余', render: row =>
        row.queryCode?.status === 'not_applicable' ? '不适用' : row.queryCode?.status === 'expired'
          ? countdown({ expiry: row.queryCode.expiresAt, status: 'expired' }) :
          esc(codeStates[row.queryCode?.status] || '待核对') + ' · ' + esc(displayDays(row.queryCode?.remainingDays)) }] : []),
      { id: 'payment', label: '续费方式', render: row => lineValues(row, series =>
        esc(series.payment === '银行卡' ? '银行卡 · ' + (series.cardNumber || (series.hasCard ? '完整卡号待核对' : '未绑定'))
          : series.payment === '苹果内购' ? series.appleIdId ? '苹果内购' : '苹果内购 · 系统外'
          : '未登记')) },
      { id: 'actions', label: '操作', action: true, render: row => {
        const attrs = `data-id="${esc(row.id)}"`;
        const work = !row.conflict ? row.series.filter(series => series.source === 'order' && series.confirmed &&
          !['ended', 'dead', 'pending', 'failed'].includes(series.status)) : [];
        return '<div class="action-links">' + textAction('详情', 'subscriptions-detail', attrs) +
          (work.length === 1 ? A.modules.commerce?.renewalActions?.(work[0], row.id) || '' : '') +
          (row.ownerEligible || canCopy(row)
            ? textAction('更多操作', 'subscriptions-more', attrs, '', 'chevron') : '') + '</div>';
      } }
    ];
  }

  function listMarkup() {
    const data = currentSnapshot();
    const scope = selectedScope();
    const state = data ? { title: { unlinked: '暂无待补邮箱的订单', expired: '暂无已过期订阅', dead: '暂无死号订阅' }[scope] ||
      '暂无符合条件的订阅账号',
      description: '可调整搜索或订阅状态。' }
      : error ? { title: error, description: '请点击刷新重试。' } : { title: '正在读取订阅账号', description: '' };
    return A.table(columns(), data?.items || [], '', tableId, state) + (data
      ? window.IDPagination.render({ id: tableId, page: data.page, pageSize: data.pageSize, total: data.total }) : '');
  }

  function overviewMarkup() {
    const data = currentSnapshot();
    if (selectedScope() === 'unlinked') return A.summary([['无邮箱订阅', data?.scopeCounts?.unlinked ?? '—', '笔', true]]);
    const c = data?.counts;
    return A.summary([
      ['订阅笔数', c ? data.scopeCounts?.[selectedScope()] ?? data.total : '—', '笔', true],
      ['未到期', c?.active ?? '—', '个'], ['已到期', c?.expired ?? '—', '个'],
      ['待确认', c?.pending ?? '—', '个'], ['已终止', c?.ended ?? '—', '个']
    ]);
  }

  function stabilizeListFrame() {
    const list = $('#subscription-list'), viewport = list?.querySelector('.table-viewport');
    if (!active() || !viewport) return;
    const key = `${product()}:${selectedScope()}:${filters().pageSize}:${Math.round(viewport.getBoundingClientRect().width)}`;
    let frame = frameHeights.get(key);
    if (currentSnapshot()) {
      const style = getComputedStyle(viewport);
      const contentHeight = viewport.querySelector('table').getBoundingClientRect().height +
        parseFloat(style.paddingTop) + parseFloat(style.paddingBottom) + viewport.offsetHeight - viewport.clientHeight;
      const table = Math.max(frame?.table || 0, contentHeight);
      const pager = Math.max(frame?.pager || 0, list.querySelector('.pagination').getBoundingClientRect().height);
      frame = { table, pager };
      frameHeights.set(key, frame);
    }
    viewport.style.setProperty('--pagination-content-min-height', frame ? `${frame.table}px` : '');
    list.style.setProperty('--pagination-frame-height', frame ? `${frame.table + frame.pager}px` : '');
  }

  function scheduleExpiry() {
    clearTimeout(expiryTimer);
    const data = currentSnapshot();
    if (!data || !Number.isFinite(data.serverTime)) return;
    const now = estimatedNow(data);
    let nextRead = Infinity, nextHour = Infinity;
    for (const row of data.items) {
      for (const series of row.series) {
        const startsIn = parseTime(series.start) - now;
        if (series.status === 'scheduled' && Number.isFinite(startsIn)) nextRead = Math.min(nextRead, Math.max(0, startsIn));
        const remaining = parseTime(series.expiry) - now;
        if (series.status === 'active' && Number.isFinite(remaining)) nextRead = Math.min(nextRead, Math.max(0, remaining));
      }
      const codeRemaining = parseTime(row.queryCode?.expiresAt) - now;
      if (codeRemaining > 0) nextRead = Math.min(nextRead, codeRemaining - (Math.ceil(codeRemaining / day) - 1) * day);
    }
    if (error) nextRead = Infinity;
    for (const counter of document.querySelectorAll('#subscription-list [data-subscription-countdown]')) {
      const expiry = Number(counter.dataset.subscriptionCountdown), remaining = expiry - now;
      counter.textContent = subscriptionDuration(expiry, now);
      nextHour = Math.min(nextHour, remaining > 0
        ? remaining % hour : hour - (-remaining % hour));
    }
    const next = Math.min(nextRead, nextHour);
    if (Number.isFinite(next)) expiryTimer = setTimeout(() => {
      if (!active() || currentSnapshot() !== data) return;
      if (estimatedNow(data) >= now + nextRead) void load();
      else scheduleExpiry();
    }, Math.min(2_147_000_000, Math.max(50, next + 50)));
  }

  function render() {
    const name = product();
    const title = name === 'all' ? '订阅管理' : name + ' 订阅管理';
    if (!active()) return A.header(title, '') +
      `<section class="panel">${A.empty('当前无法读取订阅资料', '请使用有权限的账号访问。')}</section>`;
    const f = filters();
    const tabs = scopeOptions().map(scope => {
      const label = scopeLabels[scope], countId = 'subscription-scope-count-' + scope;
      return `<button type="button" role="tab" class="tab${scope === selectedScope() ? ' active' : ''}"
        aria-label="${label}" aria-describedby="${countId}" aria-selected="${scope === selectedScope()}"
        data-action="subscriptions-scope" data-scope="${scope}">${label}<span id="${countId}" class="tab-count">${scopeCountText(scope)}</span></button>`;
    }).join('');
    const actions = (name === 'Claude'
      ? button('订阅历史入库', 'inventory-claude-history', '', 'upload') +
        button('账号资料后缀', 'subscriptions-settings', '', 'settings') : '') +
      button('续费提醒话术', 'commerce-renewal-suffix', '', 'settings') +
      button('列设置', 'column-settings', '', 'columns', `data-table-id="${tableId}"`);
    const overview = `<div id="subscription-overview">${overviewMarkup()}</div>`;
    return A.header(title, '查看每笔订阅的到期时间与续费方式。页签数字是当前产品各分类的总数。', actions) +
      (A.modules.commerce?.subscriptionCenterNav?.('subscriptions', overview) || overview) +
      `<section class="panel" id="subscriptions-panel">
        <div class="list-controls subscription-controls">
          <div class="tabs" role="tablist" aria-label="订阅列表">${tabs}</div>
          <form class="toolbar list-filter-toolbar" data-list-query id="subscription-filter" aria-label="筛选订阅" novalidate>
            <div class="toolbar-left"><div class="search-field">${A.icon('search')}${A.input('subscription-query', f.input,
              'data-auto-search type="search" maxlength="254" aria-label="搜索客户、邮箱、订单或银行卡号" placeholder="客户、邮箱、单号或卡号"')}</div>
              <div class="list-filter-fields">${name === 'all' ? `<select id="subscription-product" aria-label="产品">${A.options(
                [['all', '全部产品'], ...Object.values(labels).filter(value => value !== 'all')], f.product || 'all')}</select>` : ''}
              ${archiveScopes.has(selectedScope()) ? '' : `<select id="subscription-status" aria-label="订阅状态">${A.options(
                [['', '全部状态'], ...Object.entries(states).map(([status, label]) =>
                  [status, status === 'active' ? '未到期' : status === 'expired' ? '已到期' : label])], f.status)}</select>`}
              <select id="subscription-sort" aria-label="排序">${A.options([
                ['recent', recentSortLabels[selectedScope()] || '最新订阅优先'],
                ['expiry_asc', '到期时间升序'], ['expiry_desc', '到期时间降序'], ['account_asc', '账号排序']
              ], selectedSort())}</select></div></div>
            <div class="toolbar-right" data-page-actions>${button('刷新', 'subscriptions-refresh', '', '', 'data-mobile-visible')}</div>
          </form>
        </div><div class="design-async-region"><div id="subscription-read-status" role="status" hidden></div>
          <div id="subscription-read-error" role="status" hidden></div><div id="subscription-list" data-pagination-table>${listMarkup()}</div>
        </div></section>`;
  }

  async function load() {
    const panel = $('#subscriptions-panel');
    if (!active() || !panel) return false;
    clearTimeout(expiryTimer);
    const sequence = ++requestNumber, name = product(), actor = D.actor?.()?.id || '';
    const f = filters();
    const params = requestFilters();
    const list = $('#subscription-list', panel), status = $('#subscription-read-status', panel);
    const focused = document.activeElement;
    const focusSelector = list.contains(focused) && focused.closest('.pagination') && (
      focused.matches('[data-pagination-size]') ? '[data-pagination-size]' :
      focused.dataset.paginationNav ? `[data-pagination-nav="${focused.dataset.paginationNav}"]` : '[aria-current="page"]');
    const read = A.beginRegionRead(status.parentElement, status, {
      loadingText: snapshot ? '正在更新订阅资料…' : '正在读取订阅资料…',
      refreshButton: panel.querySelector('[data-action="subscriptions-refresh"]')
    });
    const current = () => sequence === requestNumber && read.current() && active() && product() === name &&
      selectedScope() === params.scope && (D.actor?.()?.id || '') === actor;
    try {
      const result = await D.subscriptions(params);
      if (!current()) return false;
      if (!Array.isArray(result?.items) || !Number.isSafeInteger(result.total) || !result.counts ||
          typeof result.revision !== 'string' || !Number.isSafeInteger(result.page) || !Number.isSafeInteger(result.pageSize))
        throw new Error('invalid subscription response');
      Object.assign(f, { page: result.page, pageSize: result.pageSize });
      snapshot = { ...result, product: name, filterProduct: params.product, scope: params.scope,
        serverTime: Date.parse(result.now), receivedAt: performance.now(),
        key: JSON.stringify({ ...params, page: result.page, pageSize: result.pageSize }) };
      error = '';
    } catch (issue) {
      if (!current()) return false;
      if ([401, 403].includes(issue?.status)) snapshot = undefined;
      error = [401, 403].includes(issue?.status) ? '当前账号无权读取订阅资料' : '读取订阅资料失败，请刷新重试';
    } finally {
      if (current()) {
        const scrollLeft = list.querySelector('.table-viewport')?.scrollLeft || 0;
        list.innerHTML = listMarkup();
        stabilizeListFrame();
        scheduleExpiry();
        const viewport = list.querySelector('.table-viewport');
        if (viewport) viewport.scrollLeft = scrollLeft;
        if (focusSelector && [document.body, focused].includes(document.activeElement)) {
          const target = list.querySelector(focusSelector);
          (target && !target.disabled ? target : list.querySelector('[data-pagination-size]'))?.focus({ preventScroll: true });
        }
        $('#subscription-overview').innerHTML = overviewMarkup();
        const tabs = $('.subscription-controls > .tabs', panel);
        let countsChanged = false;
        for (const tab of tabs.querySelectorAll('[data-action="subscriptions-scope"]')) {
          const badge = tab.querySelector('.tab-count');
          const count = scopeCountText(tab.dataset.scope);
          if (badge.textContent === count) continue;
          badge.textContent = count;
          countsChanged = true;
        }
        if (countsChanged) A.revealActiveTab(tabs);
        const notice = $('#subscription-read-error', panel);
        notice.hidden = !error || !currentSnapshot();
        notice.innerHTML = error && currentSnapshot() ? `<p class="inline-notice warning">${esc(error)}，已保留上次读取的资料。</p>` : '';
      }
      read.finish();
    }
    return !error;
  }

  async function copy(node, mode = 'full') {
    const row = currentRow(node.dataset.id), saved = snapshot;
    if (!row || !saved) return;
    await A.withActionFeedback(node, async () => {
      const result = await D.subscriptionCopy({ id: row.id, mode, revision: saved.revision });
      const current = () => active() && snapshot === saved;
      if (!current()) return;
      const missing = row.status === 'ended' || row.status === 'dead' ? '，仅提供账号标识' :
        Array.isArray(result.omitted) && result.omitted.length ? `，未登记：${result.omitted.join('、')}` : '';
      const copied = await A.copyText(result.text, '已复制现有资料' + missing, { current });
      if (!copied) {
        const area = $('#drawer[open] textarea.copy-block');
        if (!area) return;
        clearCopy?.();
        const drawer = area.closest('dialog');
        const cleanup = () => { area.value = ''; area.textContent = ''; };
        drawer.addEventListener('close', cleanup, { once: true });
        drawer.addEventListener('id-view-deactivate', cleanup, { once: true });
        clearCopy = cleanup;
      }
    }, { pending: '正在读取资料…', failure: '资料已变化或关联冲突，请刷新核对' });
  }

  function detail(row) {
    const contacts = A.modules.commerce?.subscriptionContacts?.(row.contacts);
    const xAccount = row.product === 'Grok' && row.registrationEmail && row.account !== row.registrationEmail ? row.account : '';
    const history = row.history.map(item => `<tr><td data-mobile-field="identity">${esc(item.orderNo || '历史入库')}</td><td data-mobile-field="summary" data-label="套餐">${esc(item.plan || '待核对')}</td>` +
      `<td data-mobile-field="summary" data-label="订阅时间">${esc(displayDate(item.start))}</td><td data-mobile-field="summary" data-label="到期时间">${esc(displayDate(item.expiry))}</td><td data-mobile-field="summary" data-label="状态"><div>${stateTag(item.status)}${item.missingAssociation
        ? A.tag('资料待补', 'warning') : ''}</div></td>` +
      `<td class="table-actions" data-mobile-field="actions"><div class="action-links">${!row.conflict && row.series.some(series => series.sourceId === item.sourceId) &&
        item.source === 'order' && item.confirmed && !['ended', 'dead'].includes(item.status)
        ? A.modules.commerce?.renewalActions?.(item, row.id) || '' : ''}${item.source === 'order' ? textAction(!item.confirmed && ['Gemini', 'Grok'].includes(row.product) ? '前往订单核对' : '查看订单',
        'subscriptions-order', `data-order-id="${esc(item.sourceId)}"`) : '历史资料'}` +
      `${row.status !== 'dead' && item.source === 'order' && !item.confirmed && !item.missingAssociation && !row.conflict && ['GPT', 'Claude'].includes(row.product) ? textAction('确认开通', 'subscriptions-confirm',
        `data-id="${esc(row.id)}" data-order-id="${esc(item.sourceId)}" data-revision="${esc(item.confirmationRevision || snapshot.revision)}"`) : ''}</div></td></tr>`).join('');
    A.openDrawer('订阅账号详情', '每次订单独立保留，历史入库不会生成虚构订单。',
      `<div class="property-list"><div class="property-row"><span>邮箱账号</span><strong>${esc(emailAccount(row))}</strong></div>
       ${xAccount ? `<div class="property-row"><span>X 账号</span><strong>${esc(xAccount)}</strong></div>` : ''}
       ${row.status === 'dead' ? '<div class="property-row"><span>账号状态</span><strong>死号</strong></div>' : ''}
       <div class="property-row"><span>归属人</span><strong>${esc(row.ownerName || (row.ownerEligible ? '未设置' : '—'))}</strong></div>
       <div class="property-row"><span>操作人</span><strong>${esc(row.operatorName)}</strong></div></div>
       ${contacts ? `<section class="property-list subscription-contact-list" aria-label="客户联系方式">${contacts}</section>` : ''}
       ${row.conflict ? '<p class="inline-notice warning">账号、客户或邮箱关联存在冲突，请先核对原资料。</p>' : ''}
       <div class="table-viewport mobile-records" tabindex="0" role="region" aria-label="订阅历史"><table><thead><tr><th>订单／来源</th><th>套餐</th><th>订阅时间</th><th>到期时间</th><th>状态</th><th class="table-actions">操作</th></tr></thead><tbody>${history}</tbody></table></div>`,
      button('关闭', 'drawer-close'));
  }

  async function ownerDrawer(row, revision = row.ownerRevision || snapshot?.revision) {
    if (!row.ownerEligible || !revision) return;
    const key = 'subscription-owner:' + row.id;
    const draft = A.state.drafts.get(key);
    const context = ownerContext = { row, route: A.state.route, actor: D.actor?.()?.id || '' };
    const current = () => ownerContext === context && A.state.route === context.route &&
      (D.actor?.()?.id || '') === context.actor;
    A.openDrawer('账号归属人', '归属人与订单录入人分别记录，历史订单保持原值。',
      `<dl class="compact-form-context">
        <div class="field"><dt class="field-label">当前账号</dt><dd class="field-label compact-form-value" id="subscription-owner-account">${esc(row.account || '未登记')}</dd></div>
        <div class="field"><dt class="field-label">当前归属</dt><dd class="field-label compact-form-value" id="subscription-current-owner">${esc(row.ownerName || (row.ownerId ? '姓名待读取' : '未设置'))}</dd></div>
       </dl><form id="subscription-owner-form" data-subscription-draft="${esc(key)}"><input type="hidden" name="revision" value="${esc(draft?.revision || revision)}"><input type="hidden" name="commandId" value="${esc(draft?.commandId || crypto.randomUUID())}">${A.field('归属人',
        'subscription-owner', '<select id="subscription-owner" name="ownerId" required disabled><option value="">正在读取员工…</option></select>', true)}
        <p id="subscription-owner-error" class="inline-notice warning" role="alert" hidden></p><div class="form-footer">${button('取消', 'drawer-close')}
        ${reviewButton()}<button class="button primary" type="submit" disabled>保存归属</button></div></form>`, '', key, { kind: 'compact-form' });
    const form = $('#subscription-owner-form'), select = $('#subscription-owner', form);
    try {
      const response = await D.orderOwners();
      if (!editorOpen(form) || !current()) return;
      const people = Array.isArray(response.items) ? response.items : [];
      $('#subscription-current-owner').textContent = row.ownerName || people.find(person => person.id === row.ownerId)?.name || (row.ownerId ? '未找到对应员工' : '未设置');
      select.innerHTML = A.options([['', people.length ? '请选择员工' : '暂无可选员工'], ...people.map(person => [person.id, person.name])], draft?.ownerId ?? row.ownerId);
      select.disabled = !people.length;
      form.querySelector('[type="submit"]').disabled = !people.length;
      if (draft?.revision && draft.revision !== revision) showReview(form);
    } catch {
      if (editorOpen(form) && current()) {
        if (!row.ownerName && row.ownerId) $('#subscription-current-owner').textContent = '暂时无法读取';
        select.innerHTML = '<option value="">员工列表读取失败</option>';
        $('#subscription-owner-error', form).hidden = false;
        $('#subscription-owner-error', form).textContent = '员工列表读取失败，请关闭后重试。';
      }
    }
  }

  function confirmDrawer(row, orderId, revision = confirmationRevision(row, orderId)) {
    const order = row.history.find(item => item.source === 'order' && item.sourceId === orderId);
    if (!revision || !order || order.confirmed || order.missingAssociation || row.conflict ||
        row.status === 'dead' || !['GPT', 'Claude'].includes(row.product)) return false;
    const key = `subscription-confirm:${row.id}:${orderId}`;
    const saved = A.state.drafts.get(key) || {};
    A.openDrawer('登记订阅开通', '',
      `<div class="property-list"><div class="property-row"><span>订单及套餐</span><strong>${esc(order.orderNo || orderId)} · ${esc(order.plan || '待核对')}</strong></div>
       <div class="property-row"><span>订阅时间</span><strong>${esc(displayDate(order.start))} 至 ${esc(displayDate(order.expiry))}</strong></div></div>
       <form id="subscription-confirm-form" data-subscription-draft="${esc(key)}" data-id="${esc(row.id)}" data-order-id="${esc(orderId)}">
       <input type="hidden" name="revision" value="${esc(saved.revision || revision)}"><input type="hidden" name="commandId" value="${esc(saved.commandId || crypto.randomUUID())}">
       <div class="form-grid">${A.field('备注', 'subscription-reason', `<textarea id="subscription-reason" name="reason" maxlength="300">${esc(saved.reason || '')}</textarea>`)}</div>
       <p id="subscription-confirm-error" class="inline-notice warning" role="alert" hidden></p><div class="form-footer">${button('取消', 'drawer-close')}
       ${reviewButton()}<button class="button primary" type="submit">保存开通记录</button></div></form>`, '', key);
    if (saved.revision && saved.revision !== revision) showReview($('#subscription-confirm-form'));
    return true;
  }

  async function settingsDrawer(latest) {
    const key = 'subscription-claude-settings';
    const saved = A.state.drafts.get(key);
    const draft = /^\d+$/.test(saved?.version || '') ? saved : null;
    A.openDrawer('复制后缀设置', '分别设置邮箱和查询码、完整资料的个人复制后缀。',
      `<form id="subscription-settings-form" data-subscription-draft="${key}"><input type="hidden" name="version" value="${esc(draft?.version ?? '')}">
       <div id="subscription-settings-status" role="status" hidden></div>
       <div class="form-grid">${A.field('邮箱和查询码后缀', 'subscription-copy1', `<textarea id="subscription-copy1" name="copy1" maxlength="2000" readonly>${esc(draft?.copy1 ?? '')}</textarea>`)}
       ${A.field('完整资料后缀', 'subscription-copy2', `<textarea id="subscription-copy2" name="copy2" maxlength="2000" readonly>${esc(draft?.copy2 ?? '')}</textarea>`)}</div>
       <p id="subscription-settings-error" class="inline-notice warning" role="alert" hidden></p><div class="form-footer">${button('取消', 'drawer-close')}
       ${reviewButton()}<button class="button primary" type="submit" disabled>保存设置</button></div></form>`, '', key);
    const form = $('#subscription-settings-form');
    const read = A.beginRegionRead(form, $('#subscription-settings-status', form), { loadingText: '正在读取复制设置…' });
    try {
      const result = latest ?? await D.claudeGoogleCopySettings();
      if (!read.current() || !active()) return;
      if (!Number.isSafeInteger(result?.version)) throw new Error('invalid settings response');
      form.elements.version.value = draft?.version ?? result.version;
      form.elements.copy1.value = draft?.copy1 ?? result.copy1;
      form.elements.copy2.value = draft?.copy2 ?? result.copy2;
      form.elements.copy1.readOnly = form.elements.copy2.readOnly = false;
      form.querySelector('[type="submit"]').disabled = false;
      if (draft && Number(draft.version) !== result.version) showReview(form);
    } catch {
      if (editorOpen(form)) showReview(form, '读取设置失败，请重新读取。');
    } finally { read.finish(); }
  }

  function showReview(form, message = reviewNotice) {
    const notice = form.querySelector('.inline-notice');
    notice.hidden = !message;
    notice.textContent = message;
    form.querySelector('[data-action="subscriptions-review"]').hidden = !message;
  }

  async function reviewLatest(form, trigger) {
    try {
      await A.withActionFeedback(trigger, async () => {
        const settings = form.id === 'subscription-settings-form';
        const route = A.state.route, id = form.dataset.id || ownerContext?.row.id;
        const latest = settings ? await D.claudeGoogleCopySettings() : await load();
        if (!editorOpen(form) || A.state.route !== route) return;
        if (settings ? !Number.isSafeInteger(latest?.version) : !latest) throw new Error('读取最新资料失败，请重试');
        const key = form.dataset.subscriptionDraft;
        A.closeDrawer();
        A.state.drafts.delete(key);
        if (settings) return settingsDrawer(latest);
        const row = currentRow(id);
        if (row && form.id === 'subscription-owner-form' && row.ownerEligible) return ownerDrawer(row);
        if (row && form.id === 'subscription-confirm-form') {
          if (!confirmDrawer(row, form.dataset.orderId)) detail(row);
        } else A.notify('该账号当前不在列表中，请调整筛选后查看。');
      }, { pending: '正在读取最新资料…' });
    } catch {
      if (editorOpen(form)) showReview(form, '读取最新资料失败，已保留当前输入。');
    }
  }

  async function submit(form) {
    const key = form.dataset.subscriptionDraft, values = A.readDraft(form);
    const submit = form.querySelector('[type="submit"]');
    if (submit.disabled) return;
    let nextReview;
    const notice = form.querySelector('.inline-notice');
    showReview(form, '');
    try {
      await A.withActionFeedback(submit, async () => {
        let result;
        if (form.id === 'subscription-owner-form') {
          const context = ownerContext, row = context?.row;
          if (!row || context.route !== A.state.route || context.actor !== (D.actor?.()?.id || '') || !values.ownerId)
            throw new Error('请选择归属人并重新核对账号');
          result = await D.subscriptionOwner({ id: row.id, accountId: row.accountId || '', ownerId: values.ownerId,
            revision: values.revision, commandId: values.commandId });
        } else if (form.id === 'subscription-confirm-form') {
          result = await D.subscriptionConfirm({ id: form.dataset.id, orderId: form.dataset.orderId,
            reason: values.reason, revision: values.revision, commandId: values.commandId });
        } else {
          result = await D.saveClaudeGoogleCopySettings({ version: Number(values.version), copy1: values.copy1, copy2: values.copy2 });
        }
        const stillCurrent = form.id === 'subscription-owner-form'
          ? ownerContext?.route === A.state.route && ownerContext.actor === (D.actor?.()?.id || '') : active();
        if (!stillCurrent) return;
        const open = editorOpen(form);
        const current = open ? A.readDraft(form) : A.state.drafts.get(key);
        const unchanged = current && JSON.stringify(current) === JSON.stringify(values);
        if (unchanged) {
          if (open) A.closeDrawer();
          A.state.drafts.delete(key);
        } else if (open) {
          if (form.elements.commandId) {
            form.elements.commandId.value = crypto.randomUUID();
            nextReview = '本次已保存，后续输入已保留。请重新核对后提交。';
          }
          if (form.id === 'subscription-settings-form' && Number.isSafeInteger(result?.version))
            form.elements.version.value = result.version;
          A.state.drafts.set(key, A.readDraft(form));
        }
        A.notify(unchanged ? '已保存' : '本次已保存，后续输入已保留', { kind: 'success' });
        if (form.id !== 'subscription-settings-form' && active()) void load();
      }, { pending: '正在保存…' });
    } catch (issue) {
      if (editorOpen(form)) {
        if (issue.status === 409) nextReview = issue.code === 'DATA_SOURCE_CHANGED' ? issue.message : reviewNotice;
        else {
          notice.hidden = false;
          notice.textContent = issue.message || '保存失败，请重试';
        }
      }
    }
    if (editorOpen(form) && nextReview) {
      submit.disabled = true;
      showReview(form, nextReview);
    }
  }

  document.addEventListener('id-pagination-change', event => {
    if (!active() || event.detail.id !== tableId || !event.target.closest('#subscription-list')) return;
    Object.assign(filters(), { page: event.detail.page, pageSize: event.detail.pageSize });
    void load();
  });

  window.IDDesignModules.push({
    id: 'subscription-management', matches: route => /^subscriptions\/(all|gpt|claude|gemini|grok)$/.test(route), render,
    afterRender() {
      if (!active()) return;
      frameObserver?.disconnect();
      stabilizeListFrame();
      frameObserver = new ResizeObserver(stabilizeListFrame);
      frameObserver.observe($('#subscription-list'));
      if (snapshot?.key !== JSON.stringify(requestFilters())) void load();
    },
    deactivate(region) {
      const status = $('#subscription-read-status', region);
      if (status) { A.finishRegionRead(status.parentElement); status.parentElement.replaceChildren(status); }
      requestNumber++; clearTimeout(expiryTimer); frameObserver?.disconnect(); clearCopy?.(); clearCopy = undefined; snapshot = undefined; error = '';
    },
    clearPageState() { requestNumber++; clearTimeout(expiryTimer); frameObserver?.disconnect(); frameHeights.clear(); ownerContext = undefined; clearCopy?.(); clearCopy = undefined; snapshot = undefined; error = ''; },
    onDataChanges(changed) { if (active() && changed.some(scope => scopes.includes(scope))) return load(); },
    preserveDraft() {
      const form = $('#drawer[open] form[data-subscription-draft]');
      if (form) A.state.drafts.set(form.dataset.subscriptionDraft, A.readDraft(form));
    },
    onClick(action, node) {
      if (!active()) return false;
      if (action === 'subscriptions-refresh') {
        const queryInput = $('#subscription-query');
        if (queryInput) {
          window.IDSearchInput?.discardPage(A.state.route, 'subscription-query');
          filters().input = queryInput.value;
          filters().query = queryInput.value;
        }
        void load();
      }
      else if (action === 'subscriptions-scope' && scopeOptions().includes(node.dataset.scope)) {
        if (selectedScope() !== node.dataset.scope) {
          Object.assign(filters(), { scope: node.dataset.scope, status: '', page: 1 });
          error = '';
          A.render();
        }
      }
      else if (action === 'subscriptions-copy') void copy(node);
      else if (action === 'subscriptions-copy-short') void copy(node, 'short');
      else if (action === 'subscriptions-settings') void settingsDrawer();
      else if (action === 'subscriptions-review') {
        const form = node.closest('form');
        if (form) A.confirmAction('读取最新资料', '继续会用最新资料打开表单，并清除这份草稿。', () => {
          if (editorOpen(form)) void reviewLatest(form, node);
        }, '读取最新资料');
      }
      else if (action === 'subscriptions-contacts') {
        const row = currentRow(node.dataset.id), contacts = A.modules.commerce?.subscriptionContacts?.(row?.contacts);
        if (contacts) A.openDrawer('客户联系方式', '', `<div class="property-list">${contacts}</div>`, button('关闭', 'drawer-close'));
      }
      else if (action === 'subscriptions-detail') { const row = currentRow(node.dataset.id); if (row) detail(row); }
      else if (action === 'subscriptions-owner') { const row = currentRow(node.dataset.id); if (row) void ownerDrawer(row); }
      else if (action === 'subscriptions-confirm') {
        const row = currentRow(node.dataset.id);
        if (!row || node.dataset.revision !== confirmationRevision(row, node.dataset.orderId)) {
          if (row) detail(row); else A.closeDrawer();
          A.notify('订单资料已更新，请重新核对。');
        } else confirmDrawer(row, node.dataset.orderId, node.dataset.revision);
      }
      else if (action === 'subscriptions-order') { A.closeDrawer(); A.go('orders/detail/' + encodeURIComponent(node.dataset.orderId)); }
      else if (action === 'subscriptions-more') {
        const row = currentRow(node.dataset.id);
        if (row) A.openActionMenu(node,
          (row.ownerEligible ? button('设置归属人', 'subscriptions-owner', '', '', `data-id="${esc(row.id)}"`) : '') +
          (canCopy(row) ? button('复制账号资料', 'subscriptions-copy', '', '', `data-id="${esc(row.id)}"`) : '') +
          (row.product === 'Claude' && canCopy(row) ? button(['dead', 'ended'].includes(row.status) ? '复制邮箱账号' : '复制邮箱和查询码',
            'subscriptions-copy-short', '', '', `data-id="${esc(row.id)}"`) : ''));
      } else return false;
      return true;
    },
    onSubmit(form) {
      if (form.id === 'subscription-owner-form' && ownerContext?.route === A.state.route) { void submit(form); return true; }
      if (!active()) return false;
      if (form.id === 'subscription-filter') {
        const value = $('#subscription-query', form)?.value ?? filters().input;
        window.IDSearchInput?.discardPage(A.state.route, 'subscription-query');
        filters().input = value;
        filters().query = value;
        filters().page = 1;
        void load();
      }
      else if (['subscription-owner-form', 'subscription-confirm-form', 'subscription-settings-form'].includes(form.id)) void submit(form);
      else return false;
      return true;
    },
    onChange(node) {
      if (!active()) return false;
      if (node.id === 'subscription-product') {
        Object.assign(filters(), { product: node.value, page: 1 });
        A.render();
        $('#subscription-product')?.focus({ preventScroll: true });
        return true;
      }
      if (node.id === 'subscription-status' || node.id === 'subscription-sort') {
        const queryInput = $('#subscription-query');
        if (queryInput) {
          window.IDSearchInput?.discardPage(A.state.route, 'subscription-query');
          filters().input = queryInput.value;
          filters().query = queryInput.value;
        }
        if (node.id === 'subscription-status') { filters().status = node.value; filters().page = 1; void load(); return true; }
        const f = filters();
        (f.sorts ||= {})[selectedScope()] = node.value;
        f.page = 1;
        void load();
        return true;
      }
      return false;
    },
    onInput(node) {
      if (!active()) return false;
      if (node.id === 'subscription-query') {
        filters().input = node.value;
        filters().query = node.value;
        filters().page = 1;
        void load();
        return true;
      }
      return false;
    }
  });
})();
