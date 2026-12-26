(function () {
  const origin = window.location.origin;
  const standalone = window.parent === window;
  const root = document.documentElement;
  const search = new URLSearchParams(window.location.search);
  const cardTabs = window.frameElement?.closest('[data-recharge-module="cards"]');
  if (cardTabs) root.dataset.rechargeCardTabs = '';
  const taskLog = search.get('taskLog');
  const telegramSettings = !standalone && window.location.pathname.endsWith('/admin') &&
    search.get('section') === 'telegram' && !taskLog;
  if (telegramSettings) root.dataset.rechargeTelegram = 'loading';
  if (!standalone && window.location.pathname.endsWith('/admin') && /^[\w-]{1,128}$/.test(taskLog ?? '')) {
    root.dataset.rechargeTaskLog = '';
    window.idRechargeTaskLog = taskLog;
  }
  root.dataset.rechargeNavigationLocked = 'false';
  let reportType = '';
  let lastReportedHeight = 0;
  let prevReportedHeight = 0;
  let lastResizeAt = 0;
  let resizeLockUntil = 0;
  let resizeFrame;
  let updateTableLayout;
  let syncWorkspaceViewport;
  let telegramStatus;
  window.idRechargeVisible = standalone;
  let pendingCardTypes = false;
  let pendingCardPlanVersion;
  function applyPendingCardChanges() {
    if (!window.idRechargeVisible || document.hidden || reportType !== 'ready' ||
        !document.querySelector('#cards.active [data-switch-panel="local"]:not([hidden])')) return;
    if (pendingCardTypes) {
      pendingCardTypes = false;
      window.idRechargeCardTypesChanged?.();
    }
    if (pendingCardPlanVersion !== undefined && window.idRechargeCardPlansChanged?.(pendingCardPlanVersion))
      pendingCardPlanVersion = undefined;
  }
  if (cardTabs) {
    window.idRechargeApplyCardChanges = applyPendingCardChanges;
    document.addEventListener('visibilitychange', applyPendingCardChanges);
  }
  function setVisible(visible) {
    const changed = window.idRechargeVisible !== visible;
    window.idRechargeVisible = visible;
    if (!visible) window.idRechargeCancelQuery?.();
    if (!visible) window.idRechargeRenewalManagement?.clear();
    if (changed) window.idRechargeSyncAdminLogs?.();
    if (changed) window.idWorkspaceVisibilityChanged?.();
    if (!visible && !document.body?.hasAttribute('data-recharge-workspace') && root.dataset.rechargeNavigationLocked !== 'true') {
      window.idRechargeClearTransient?.();
      const transientInputs = 'input[type="password"], #checkout_session_input, #tokenInput, #cdkInput';
      const clearInputs = document.body?.hasAttribute('data-recharge-query')
        ? transientInputs : transientInputs + ', #queryInput, #batchQueryInput';
      for (const input of document.querySelectorAll(clearInputs)) {
        input.value = '';
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
    }
    if (visible && reportType === 'ready') {
      syncCardPoolSection();
      if (cardTabs) applyPendingCardChanges();
      report('view-context');
      report('resize');
    }
  }
  let restoreDrafts = () => {};
  if (!standalone) syncTheme();

  function setupWorkspaceViewport() {
    const workspace = document.body.hasAttribute('data-recharge-workspace');
    const frame = window.frameElement;
    const embedded = frame?.classList.contains('recharge-integration__frame');
    if (!embedded && !workspace) return;
    const host = frame?.ownerDocument.defaultView || window;
    const sync = () => {
      if (embedded && !frame.getClientRects().length) return;
      // The budget belongs to the host so reporting the iframe height cannot enlarge it.
      const available = embedded
        ? host.IDPagination?.workspaceViewportHeight?.(frame) : host.innerHeight;
      if (embedded && !Number.isFinite(available)) return;
      root.toggleAttribute('data-recharge-viewport', embedded === true);
      const value = (workspace ? Math.max(640, available) : available) + 'px';
      if (root.style.getPropertyValue('--workspace-available-height') !== value)
        root.style.setProperty('--workspace-available-height', value);
    };
    sync();
    host.addEventListener('resize', sync);
    const observer = new ResizeObserver(sync);
    if (embedded) {
      const toolbar = frame.closest('.recharge-integration')?.querySelector('.recharge-integration__toolbar');
      const footer = frame.closest('main')?.nextElementSibling;
      if (toolbar) observer.observe(toolbar);
      if (footer?.matches('.workspace-footer')) observer.observe(footer);
    }
    window.addEventListener('pagehide', event => {
      if (event.persisted) return;
      host.removeEventListener('resize', sync);
      observer.disconnect();
    });
    return sync;
  }

  function setupWorkspaceLog() {
    const viewport = document.getElementById('workspaceLogViewport');
    const entries = document.getElementById('workspaceLogEntries');
    const empty = document.getElementById('workspaceLogEmpty');
    const follow = document.getElementById('workspaceLogFollow');
    const latest = document.getElementById('workspaceLogLatest');
    const refresh = document.getElementById('workspaceLogRefresh');
    const status = document.getElementById('workspaceLogStatus');
    const phaseBar = document.getElementById('workspacePhaseBar');
    const phaseItems = phaseBar ? [...phaseBar.querySelectorAll('[data-phase]')] : [];
    const elapsedNode = document.getElementById('workspaceElapsed');
    const clock = new Intl.DateTimeFormat('zh-CN', {
      timeZone: 'Asia/Shanghai', hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit'
    });
    const phaseOrder = ['route', 'login', 'pricing', 'checkout', 'payment'];
    const stagePhase = {
      created_browser: 'route', created_provider: 'route', attempt_started: 'route', route_selected: 'route',
      started: 'route', browser_started: 'route', network_check: 'route', network_ready: 'route',
      account_prepare: 'login', session_login: 'login', session_login_ok: 'login',
      pricing_open: 'pricing', pricing_reload: 'pricing', pricing_ready: 'pricing',
      personal_switch: 'pricing', personal_ready: 'pricing', region_select: 'pricing', region_ready: 'pricing',
      plan_click: 'pricing', plan_clicked: 'pricing', checkout_wait: 'pricing',
      checkout_api_ready: 'checkout', checkout_page_ready: 'checkout', checkout_open: 'checkout',
      card_reserved: 'checkout', payment_form: 'checkout', payment_method: 'checkout',
      payment_method_selected: 'checkout', payment_details: 'checkout', card_number_entered: 'checkout',
      card_expiry_entered: 'checkout', card_security_entered: 'checkout', card_fields_entered: 'checkout',
      billing_form_wait: 'checkout', billing_details: 'checkout', tax_recalc: 'checkout',
      tax_ready: 'checkout', billing_entered: 'checkout', terms_check: 'checkout',
      terms_selected: 'checkout', amount_checked: 'checkout',
      payment_submit_attempt: 'payment', payment_submitted: 'payment', payment_check: 'payment',
      payment_decline_detected: 'payment', card_declined_marked: 'payment', card_retry: 'payment',
      verification_detected: 'payment', verification_passed: 'payment', subscription_check: 'payment'
    };
    let state = 'idle', terminalOutcome = '', busy = false, offline = false, lastEntry = '', updated = '', stepsAvailable;
    let followFrame, elapsedTimer;
    let startedAt = 0, lastStepAt = 0, activePhase = '';
    const recordedSteps = new Set();
    const sourceLabels = { page: '本页', receipt: '状态回执', execution: '执行事件' };
    let latestStep;
    const desk = document.getElementById('redeemSection');
    const accountHeading = document.getElementById('workspaceAccountHeadingText');
    const formatDuration = (ms) => {
      const sec = Math.max(0, Math.round(ms / 1000));
      if (sec < 60) return sec + 's';
      const m = Math.floor(sec / 60), s = sec % 60;
      return String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
    };
    const formatDelta = (ms) => {
      if (!Number.isFinite(ms) || ms < 500) return '';
      return ms >= 10000 ? '+' + Math.round(ms / 1000) + 's' : '+' + (ms / 1000).toFixed(1) + 's';
    };
    const renderPhases = () => {
      if (!phaseBar) return;
      const show = ['submitting', 'running', 'finished'].includes(state);
      phaseBar.hidden = !show;
      if (!show) return;
      const activeIdx = phaseOrder.indexOf(activePhase || 'route');
      for (let i = 0; i < phaseItems.length; i++) {
        const el = phaseItems[i];
        let phaseState = 'pending';
        if (state === 'finished' && terminalOutcome === 'success') phaseState = 'done';
        else if (i < activeIdx) phaseState = 'done';
        else if (i === activeIdx) phaseState = state === 'finished' ? (terminalOutcome === 'manual' ? 'review' : 'error') : 'active';
        el.dataset.state = phaseState;
      }
      if (elapsedNode && startedAt) {
        const now = Date.now();
        const totalMs = Math.max(0, (state === 'finished' && lastStepAt ? lastStepAt : now) - startedAt);
        const stepMs = state === 'running' && lastStepAt ? Math.max(0, now - lastStepAt) : 0;
        elapsedNode.textContent = state === 'running' && stepMs >= 1000
          ? '总耗时 ' + formatDuration(totalMs) + ' · 本步 ' + formatDuration(stepMs)
          : '总耗时 ' + formatDuration(totalMs);
        elapsedNode.dataset.slow = String(state === 'running' && stepMs >= 15000);
      }
    };
    const stopElapsedTimer = () => {
      if (elapsedTimer) { clearInterval(elapsedTimer); elapsedTimer = undefined; }
    };
    const ensureElapsedTimer = () => {
      if (state === 'submitting' || state === 'running') {
        if (!startedAt) startedAt = Date.now();
        if (!elapsedTimer) elapsedTimer = setInterval(renderPhases, 1000);
      } else {
        stopElapsedTimer();
      }
      renderPhases();
    };
    const renderStatus = () => {
      const submitted = ['submitting', 'running', 'uncertain', 'finished'].includes(state);
      desk.toggleAttribute('data-submitted', submitted);
      const showSummary = submitted && document.getElementById('tokenInput').readOnly;
      const title = showSummary ? '本次充值账号' : '账号资料（JSON）';
      if (accountHeading.textContent !== title) accountHeading.textContent = title;
      refresh.disabled = state !== 'running' || busy;
      refresh.textContent = busy ? '刷新中…' : '刷新';
      if (offline) status.textContent = '连接中断，正在重连';
      else if (state === 'running' || state === 'finished') {
        const statusText = state === 'running' ? '自动更新中' : '更新已结束';
        const stepsHint = stepsAvailable === false ? ' · 执行记录暂不可读' :
          state === 'running' && stepsAvailable === true && !recordedSteps.size ? ' · 等待执行事件' : '';
        status.textContent = statusText + (updated ? ' · ' + updated : '') + stepsHint;
      } else status.textContent = {
        idle: '等待验证兑换码', verifying: '正在验证兑换码', verified: '兑换码已验证，等待提交',
        submitting: '正在确认提交结果', uncertain: '提交结果待核对'
      }[state];
      ensureElapsedTimer();
    };
    const scrollLatest = () => {
      if (viewport.clientHeight) viewport.scrollTop = viewport.scrollHeight;
    };
    const followLatest = () => {
      if (!follow.checked) return;
      scrollLatest();
      if (followFrame !== undefined) return;
      followFrame = requestAnimationFrame(() => {
        followFrame = undefined;
        if (follow.checked) scrollLatest();
      });
    };
    const setFollow = (enabled) => {
      follow.checked = enabled;
      latest.hidden = enabled;
      if (enabled) followLatest();
    };
    follow.addEventListener('change', () => setFollow(follow.checked));
    latest.addEventListener('click', () => setFollow(true));
    viewport.addEventListener('scroll', () => {
      if (follow.checked && viewport.clientHeight && viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop > 24)
        setFollow(false);
    }, { passive: true });
    const resize = new ResizeObserver(followLatest);
    resize.observe(viewport);
    window.addEventListener('pagehide', event => { stopElapsedTimer(); if (!event.persisted) resize.disconnect(); });
    document.addEventListener('workspace-hidden', stopElapsedTimer);
    refresh.addEventListener('click', () => window.idRechargeRefreshTask?.());
    const validTime = at => Number.isSafeInteger(at) && at > 0 && at <= 8.64e15;
    const refreshStepDeltas = () => {
      let prevAt = 0;
      for (const li of entries.children) {
        if (li.dataset.eventSource !== 'execution') continue;
        const at = Number(li.dataset.at) || 0;
        let badge = li.querySelector('.workspace-log-delta');
        const diff = prevAt && at > prevAt ? at - prevAt : 0;
        const label = formatDelta(diff);
        if (label) {
          if (!badge) {
            badge = document.createElement('span');
            badge.className = 'workspace-log-delta';
            li.append(' ', badge);
          }
          badge.textContent = label;
          badge.dataset.slow = String(diff >= 10000);
        } else if (badge) {
          badge.remove();
        }
        if (at) prevAt = at;
      }
    };
    const append = (text, tone, at, source) => {
      empty.hidden = true;
      const entry = document.createElement('li');
      entry.dataset.tone = tone;
      entry.dataset.eventSource = source;
      const instant = validTime(at) ? at : Date.now();
      entry.dataset.at = String(instant);
      const time = document.createElement('time');
      const date = new Date(instant);
      time.dateTime = date.toISOString();
      time.textContent = clock.format(date);
      const origin = document.createElement('span');
      origin.className = 'workspace-log-origin';
      origin.textContent = sourceLabels[source];
      entry.append(time, document.createTextNode('  '), origin, document.createTextNode('  ' + text));
      const following = [...entries.children].find(child => Number(child.dataset.at) > instant);
      const top = following?.getBoundingClientRect().top;
      const preservePosition = !follow.checked && viewport.scrollTop > 0 && top < viewport.getBoundingClientRect().top;
      entries.insertBefore(entry, following || null);
      if (source === 'execution') {
        if (!startedAt || instant < startedAt) startedAt = instant;
        if (instant > lastStepAt) lastStepAt = instant;
        refreshStepDeltas();
      }
      if (preservePosition) viewport.scrollTop += following.getBoundingClientRect().top - top;
    };
    const record = (text, tone = 'running', at, source = 'page') => {
      const signature = source + ':' + tone + ':' + text;
      if (!text || signature === lastEntry) return;
      lastEntry = signature;
      append(text, tone, at, source);
      followLatest();
    };
    const workspaceLog = {
      record,
      receipt(text, tone, at) { record(text, tone, at, validTime(at) ? 'execution' : 'receipt'); },
      beginSubmission() {
        if (state === 'finished') {
          workspaceLog.reset();
          workspaceLog.receipt('本次提交使用已验证的兑换码。');
        }
        startedAt = Date.now();
        lastStepAt = startedAt;
        activePhase = 'route';
        terminalOutcome = '';
        workspaceLog.state('submitting');
        record('账号资料格式检查通过。');
        record('正在提交，等待服务确认。');
      },
      syncSteps(steps, labels) {
        let added = false;
        for (const step of Array.isArray(steps) ? steps.slice(-160) : []) {
          if (!step || !Object.hasOwn(labels, step.stage) || !validTime(step.at)) continue;
          const attempt = Number.isSafeInteger(step.attempt) && step.attempt > 0 && step.attempt <= 999 ? step.attempt : '';
          const query = Number.isSafeInteger(step.query) && step.query > 0 && step.query <= 999999 ? step.query : '';
          const id = Number.isSafeInteger(step.id) && step.id > 0 ? step.id : '';
          const key = [step.stage, step.at, attempt, query, id].join(':');
          if (recordedSteps.has(key)) continue;
          recordedSteps.add(key);
          const label = labels[step.stage];
          const detail = attempt ? '第 ' + attempt + ' 次尝试 · ' : query ? '第 ' + query + ' 次查询 · ' : '';
          const tone = ['worker_retry', 'card_retry', 'payment_decline_detected', 'card_declined_marked',
            'pricing_reload', 'provider_query_failed'].includes(step.stage)
            ? 'review' : step.stage === 'cdk_rolled_back' ? 'success' : 'running';
          append(detail + label, tone, step.at, 'execution');
          added = true;
          if (!latestStep || step.at >= latestStep.at) {
            latestStep = { label, at: step.at };
            const mapped = stagePhase[step.stage];
            if (mapped) activePhase = mapped;
          }
        }
        if (added) {
          followLatest();
          renderStatus();
        }
        return latestStep?.label;
      },
      reset() {
        stopElapsedTimer();
        entries.replaceChildren();
        empty.hidden = false;
        recordedSteps.clear();
        latestStep = undefined;
        startedAt = 0; lastStepAt = 0; activePhase = ''; terminalOutcome = '';
        state = 'idle'; busy = false; offline = false; lastEntry = ''; updated = ''; stepsAvailable = undefined;
        setFollow(true);
        renderStatus();
      },
      state(value, outcome = '') { state = value; if (outcome) terminalOutcome = outcome; renderStatus(); },
      refreshing(value) { busy = value; renderStatus(); },
      connected(available) {
        if (offline) record('连接已恢复，继续更新任务状态。', 'running', undefined, 'receipt');
        if (stepsAvailable === false && available === true)
          record('执行记录读取已恢复。', 'running', undefined, 'receipt');
        offline = false;
        stepsAvailable = available;
        updated = clock.format(new Date());
        renderStatus();
      },
      disconnected() {
        if (!offline) record('连接暂时中断，已保留记录，正在重新连接。', 'review');
        offline = true;
        renderStatus();
      }
    };
    window.idRechargeWorkspaceLog = workspaceLog;
    window.IDTitleHelp.attach(document.getElementById('workspace-progress-title'), document.getElementById('workspace-progress-help'));
    window.IDTitleHelp.attach(document.getElementById('workspace-log-title'), document.getElementById('workspace-log-help'));
  }

  function syncTheme(theme) {
    try {
      const host = window.parent.document.documentElement;
      root.dataset.idTheme = theme || (host.dataset.theme === 'dark' ? 'dark' : 'light');
      const style = window.parent.getComputedStyle(host);
      for (const name of [
        'bg',
        'surface',
        'surface-soft',
        'text',
        'secondary',
        'muted',
        'line',
        'primary',
        'primary-hover',
        'primary-soft',
        'danger',
        'danger-soft',
        'warning',
        'warning-soft',
        'blue',
        'blue-soft',
        'radius',
        'shadow'
      ]) {
        root.style.setProperty('--host-' + name, style.getPropertyValue('--' + name));
      }
    } catch {
      // Standalone and failed host reads retain the module theme.
    }
  }

  function report(type) {
    if (type === 'ready') restoreDrafts();
    if (type === 'ready' || type === 'view-context') {
      syncWorkspaceViewport?.();
      updateTableLayout?.();
    }
    if (type !== 'resize' && type !== 'view-context') {
      reportType = type;
      if (telegramSettings) {
        root.dataset.rechargeTelegram = type;
        updateTelegramStatus();
      }
    }
    if (standalone) return;
    const rawHeight = Math.ceil(document.body.getBoundingClientRect().height || document.body.offsetHeight);
    let height = rawHeight;
    if (type === 'resize') {
      const now = performance.now();
      if (height === lastReportedHeight) return;
      if (now < resizeLockUntil && height < lastReportedHeight) return;
      if (height === prevReportedHeight && now - lastResizeAt < 400) {
        // Break any A <-> B oscillation by locking to the larger height briefly.
        height = Math.max(height, lastReportedHeight);
        resizeLockUntil = now + 500;
        if (height === lastReportedHeight) return;
      }
      prevReportedHeight = lastReportedHeight;
      lastResizeAt = now;
    } else {
      prevReportedHeight = 0;
      resizeLockUntil = 0;
    }
    lastReportedHeight = height;
    const context = type === 'ready' || type === 'view-context';
    window.parent.postMessage(
      {
        source: 'id-codexdaichong',
        type,
        height,
        ...(context ? { description: viewDescription() } : {})
      },
      origin
    );
  }

  function viewDescription() {
    if (document.body.hasAttribute('data-recharge-query')) return '支持单个或批量查询兑换码。';
    return document.querySelector('.page-view.active > .page-header > p')?.textContent.trim() || '';
  }

  window.idRechargeReport = report;
  window.idRechargeOpenTaskLog = (jobKey) => {
    if (standalone || !jobKey || !/^[\w-]{1,128}$/.test(jobKey)) return false;
    window.parent.postMessage({ source: 'id-codexdaichong', type: 'open-task-log', jobKey }, origin);
    return true;
  };
  window.idRechargeSetNavigationLock = (locked) => {
    const next = String(locked === true);
    if (root.dataset.rechargeNavigationLocked === next) return;
    root.dataset.rechargeNavigationLocked = next;
    if (!standalone) {
      window.parent.postMessage(
        { source: 'id-codexdaichong', type: 'navigation-lock', locked: locked === true },
        origin
      );
    }
  };
  function syncCardPoolSection(initial = false) {
    const selected = cardTabs?.querySelector('[aria-pressed="true"]')?.dataset.cardSection || (cardTabs ? 'local' : '');
    if (!selected) return;
    const tab = [...document.querySelectorAll('#cards.active [data-switcher="card-assets"] [data-switcher-tab]')]
      .find(item => item.dataset.switcherTab === selected);
    if (!tab || (!initial && tab.getAttribute('aria-selected') === 'true')) return;
    tab.click();
    if (reportType === 'ready') report('view-context');
  }
  window.idRechargeSelect = (view) => {
    if (typeof view !== 'string' || !/^[a-z_]+$/.test(view)) return;
    if (document.body.dataset.rechargeView === 'admin') {
      const nav = [...document.querySelectorAll('.nav-item[onclick]')].find((item) =>
        item.getAttribute('onclick').startsWith("switchPage('" + view + "',")
      );
      nav?.click();
      if (view === 'cards') syncCardPoolSection(true);
      return;
    }
    if (['query', 'redeem'].includes(view) ||
        (['guide', 'renewal', 'invoice'].includes(view) && document.body.hasAttribute('data-recharge-workspace'))) {
      if (document.body.dataset.rechargeView === 'subscription') {
        window.location.replace('/integrations/codexdaichong/redeem?tab=' + view);
        return;
      }
      const tab = document.querySelector('[data-tab="' + view + '"]');
      if (tab && !tab.hidden && !tab.classList.contains('active')) tab.click();
    }
  };
  window.addEventListener('message', (event) => {
    if (event.origin !== origin || event.source !== window.parent) return;
    const message = event.data;
    if (message?.source !== 'id-recharge-shell') return;
    if (message.type === 'theme' && ['light', 'dark'].includes(message.theme)) {
      syncTheme(message.theme);
    } else if (message.type === 'visibility' && typeof message.visible === 'boolean') {
      setVisible(message.visible);
    } else if (message.type === 'select-view') {
      window.idRechargeSelect(message.view);
    } else if (message.type === 'select-card-section') {
      syncCardPoolSection();
    } else if (!standalone && message.type === 'data-change' && Array.isArray(message.scopes)) {
      window.idWorkspaceDataChanged?.(message.scopes);
      if (cardTabs) {
        if (message.scopes.includes('card-types')) pendingCardTypes = true;
        if (message.scopes.includes('recharge-card-plans')) pendingCardPlanVersion = message.cardPlanVersion;
        applyPendingCardChanges();
        return;
      }
      if (message.scopes.includes('card-types')) window.idRechargeCardTypesChanged?.();
      if (message.scopes.includes('recharge-card-plans'))
        window.idRechargeCardPlansChanged?.(message.cardPlanVersion);
    }
  });

  function prepareMobileRecordTables() {
    const bodies = document.querySelectorAll('#proxy_pool_body,#address_list_body,#card_pool_list_body,#orbitcard_usage_body,#cdk_body,#session_body,#log_body,#activation_manual_hold_body,#ip_ban_body,#admin_login_logs_body');
    for (const body of bodies) {
      const table = body.closest('table');
      const headers = table?.tHead?.rows[0]?.cells;
      if (!headers?.length) continue;
      table.classList.add('mobile-resource-records');
      const compact = ['card_pool_list_body', 'orbitcard_usage_body', 'cdk_body'].includes(body.id);
      const secondaryFields = new Set(['有效期','CVC','导入持卡人','支付姓名','绑定地址','最近使用','卡片资料','充值账号与订单','首充金额','Session 记录','使用时间']);
      const labelRows = rows => {
        for (const row of rows) {
          if (!row.cells || row.cells.length !== headers.length) continue;
          Array.from(row.cells).forEach((cell, index) => {
            const label = headers[index].textContent.trim();
            cell.dataset.fieldLabel = label;
            if (compact && secondaryFields.has(label)) cell.dataset.mobileExtra = '';
          });
          const actions = row.querySelector('td[data-field-label="操作"]');
          if (actions && row.querySelector('[data-mobile-extra]') && !actions.querySelector('.mobile-resource-toggle')) {
            const toggle = document.createElement('button');
            toggle.type = 'button';
            toggle.className = 'btn mobile-resource-toggle';
            toggle.textContent = '更多资料';
            toggle.setAttribute('aria-expanded', 'false');
            toggle.addEventListener('click', () => {
              const expanded = row.toggleAttribute('data-mobile-expanded');
              toggle.setAttribute('aria-expanded', String(expanded));
              toggle.textContent = expanded ? '收起资料' : '更多资料';
            });
            actions.append(toggle);
          }
        }
      };
      labelRows(body.rows);
      // Rows arrive after the initial paint and are replaced on refresh or pagination.
      new MutationObserver(changes => {
        for (const change of changes) labelRows(change.addedNodes);
      }).observe(body, { childList: true });
    }
  }

  function arrangeCdkTools() {
    const view = document.getElementById('cdks');
    const tools = view?.querySelector('.cdk-tools');
    if (!tools) return;
    for (const label of tools.querySelectorAll('label[for]')) {
      const control = label.control;
      label.after(control.closest('.filter-dropdown') || control);
    }
    tools.querySelector('.cdk-generate').append(view.querySelector('[onclick="generateCDKs(this)"]'));
    const importBox = view.querySelector('#cdk_import_box');
    window.IDTitleHelp.attach(importBox.querySelector('.import-box-title'), importBox.querySelector('.import-box-tip'));
  }

  function arrangeSystemConfig() {
    const config = document.getElementById('config');
    if (!config || telegramSettings) return;
    const concurrency = config.querySelector('#max_concurrent_activations');
    const general = concurrency.closest('.panel');
    const save = config.querySelector('[onclick="saveAllConfigs()"]');
    const saveRow = save.parentElement;
    const header = document.createElement('div');
    header.className = 'config-general-header';
    header.append(general.querySelector('h2'), save);
    general.prepend(header);
    saveRow.remove();
    general.classList.add('config-general');
    general.closest('.config-grid').replaceWith(general);
    concurrency.previousElementSibling.htmlFor = concurrency.id;
    const maintenance = config.querySelector('#maintenance_mode');
    maintenance.setAttribute('aria-describedby', 'maintenance_mode_hint');

    const service = config.querySelector('#hcaptcha_status_hint').closest('.panel');
    const payment = config.querySelector('#payment-approval-config');
    const routing = config.querySelector('#recharge-routing-panel');
    const region = config.querySelector('#region_selector').closest('.panel');
    const workspace = document.createElement('div');
    const policies = document.createElement('div');
    workspace.className = 'config-workspace';
    policies.className = 'config-policies';
    service.classList.add('config-service');
    region.classList.add('config-region');
    service.before(workspace);
    workspace.append(policies, service);
    policies.append(payment, routing, region);

    for (const group of service.querySelectorAll('.form-group')) {
      const label = group.querySelector('label');
      label.htmlFor = group.querySelector('input').id;
      window.IDTitleHelp.attach(label, group.querySelector(':scope > p:not([id])'), 'field-help');
    }
    for (const row of config.querySelectorAll('.toggle-field:has(.toggle-label > span):not(.payment-mode-field)')) {
      const input = row.querySelector('input');
      const label = row.querySelector('.toggle-label > span');
      label.id = input.id + '-label';
      input.setAttribute('aria-labelledby', label.id);
      window.IDTitleHelp.attach(label, row.querySelector('.toggle-label > p:not([id])'), 'field-help');
    }
  }

  function styleAdminLayout() {
    for (const table of document.querySelectorAll('table.data-table')) {
      const container = table.parentElement;
      if (container && !container.classList.contains('table-container'))
        container.classList.add('table-container');
    }
    for (const group of document.querySelectorAll('.form-group')) {
      const label = group.querySelector(':scope > label:first-child');
      if (!label) continue;
      group.classList.add('embedded-field');
      const fields = group.querySelectorAll('input:not([type="hidden"]), select, textarea');
      if (!label.htmlFor && fields.length === 1 && fields[0].id) label.htmlFor = fields[0].id;
    }
    for (const group of document.querySelectorAll('.panel-header > div:has(> button)'))
      group.classList.add('table-toolbar-actions');
    const viewChanges = new MutationObserver(() => {
      if (reportType === 'ready') report('view-context');
    });
    for (const view of document.querySelectorAll('.page-view'))
      viewChanges.observe(view, { attributes: true, attributeFilter: ['class'] });
  }

  function setupRechargeCellText() {
    let dialog;
    document.addEventListener('click', (event) => {
      const preview = event.target.closest('.recharge-cell-text');
      if (!preview) return;
      if (!dialog) {
        dialog = document.createElement('dialog');
        dialog.className = 'recharge-cell-dialog';
        dialog.setAttribute('aria-labelledby', 'recharge-cell-dialog-title');
        dialog.innerHTML = `
          <h2 id="recharge-cell-dialog-title">完整内容</h2>
          <div class="recharge-cell-full-text"></div>
          <form method="dialog"><button class="btn btn-secondary" autofocus>关闭</button></form>`;
        document.body.append(dialog);
      }
      dialog.querySelector('.recharge-cell-full-text').textContent = preview.textContent;
      dialog.showModal();
    });
  }

  function setupAdminDrafts() {
    if (standalone || document.body.dataset.rechargeView !== 'admin') return;
    let bridge;
    try {
      if (window.parent.location.origin === origin) bridge = window.parent.IDRechargeDrafts;
    } catch { return; }
    if (!bridge) return;
    // Only ordinary editable fields belong to a navigation draft. Authorization JSON,
    // redemption/query codes, passwords, card data and one-time confirmations never do.
    const groups = {
      orbitcard: ['orbitcard_live_management', 'orbitcard_base_url'],
      config: ['max_concurrent_activations'],
      maintenance: ['maintenance_mode'],
      telegram: ['telegram_admin_chat_id', 'telegram_group_chat_id', 'telegram_notify_admin',
        'telegram_notify_group', 'telegram_on_success', 'telegram_on_failure', 'telegram_on_card_pool_empty'],
      hcaptcha: ['hcaptcha_enabled', 'hcaptcha_no_vlm', 'hcaptcha_captcha_platform_api_url',
        'hcaptcha_captcha_platform_timeout', 'hcaptcha_vlm_base_url', 'hcaptcha_vlm_model',
        'hcaptcha_vlm_timeout', 'hcaptcha_solver_timeout', 'hcaptcha_cdp_port'],
      region: ['region_selector'],
      proxyImport: ['proxy_add_country', 'proxy_add_type'],
      checkout: ['checkout_plan_type', 'checkout_plan_name', 'checkout_region_selector', 'checkout_log_autoscroll'],
      usage: ['orbitcard_usage_keyword', 'orbitcard_usage_plan', 'orbitcard_usage_card_status', 'orbitcard_usage_recharge_status'],
      strategy: ['orbitcard_strategy_product_code', ...['plus', 'pro100', 'pro200', 'pro500']
        .flatMap(plan => ['orbitcard_reuse_limit_' + plan, 'orbitcard_safety_margin_' + plan])],
      cdk: ['cdk_plan_type', 'cdk_count'],
      session: ['session_search'],
      runtime: ['runtime_log_autoscroll', 'runtime_log_pause'],
      ban: ['ip_ban_cidr', 'ip_ban_reason', 'ip_ban_duration']
    };
    const addressFields = ['addr_line1', 'addr_city', 'addr_state', 'addr_postal_code', 'addr_country'];
    const ordinaryFields = new Set(Object.values(groups).flat());
    const addressKey = () => {
      const id = document.getElementById('address_edit_id')?.value || 'new';
      return /^(?:new|[1-9]\d{0,15})$/.test(id) ? id : null;
    };
    const fieldKey = element => ordinaryFields.has(element?.id) ? element.id :
      addressFields.includes(element?.id) && addressKey() ? `address/${addressKey()}/${element.id}` : null;
    const read = () => bridge.read('admin') || {};
    const write = values => bridge.write('admin', values);
    const valueOf = element => element.type === 'checkbox' ? element.checked : element.value;
    const capture = event => {
      const key = fieldKey(event.target);
      if (!key) return;
      const values = read();
      values[key] = valueOf(event.target);
      if (key === 'checkout_plan_type') delete values.checkout_plan_name;
      write(values);
    };
    document.addEventListener('input', capture, true);
    document.addEventListener('change', capture, true);
    restoreDrafts = () => {
      const values = read();
      for (const id of [...ordinaryFields, ...addressFields]) {
        if (id === 'checkout_plan_name') continue;
        const element = document.getElementById(id);
        const key = fieldKey(element);
        if (!element || !key || !Object.hasOwn(values, key)) continue;
        if (element.type === 'checkbox') element.checked = values[key] === true;
        else if (element.tagName !== 'SELECT' || [...element.options].some(option => option.value === values[key]))
          element.value = values[key];
      }
      // Update presentation without dispatching change events that could submit a setting.
      window.renderOrbitcardStrategyDetails?.();
      if (Object.hasOwn(values, 'checkout_plan_type') || Object.hasOwn(values, 'checkout_plan_name')) {
        window.syncCheckoutPlanName?.();
        if (Object.hasOwn(values, 'checkout_plan_name'))
          document.getElementById('checkout_plan_name').value = values.checkout_plan_name;
      }
      if (Object.hasOwn(values, 'checkout_region_selector')) window.onCheckoutRegionChange?.();
    };
    const wrapRestore = name => {
      const original = window[name];
      if (typeof original !== 'function') return;
      window[name] = function (...args) {
        const result = original.apply(this, args);
        if (result && typeof result.then === 'function') return result.finally(restoreDrafts);
        restoreDrafts();
        return result;
      };
    };
    for (const name of ['applySystemConfigFromData', 'loadOrbitcardConfig', 'loadRegionConfig', 'loadProxyPool',
      'loadCheckoutPlans', 'loadCheckoutDebugPage', 'loadOrbitcardProductStrategy', 'showAddressForm'])
      wrapRestore(name);

    const savedGroups = {
      '/api/admin/orbitcard/config': groups.orbitcard,
      '/api/admin/config': groups.config,
      '/api/admin/telegram': groups.telegram,
      '/api/admin/hcaptcha': groups.hcaptcha,
      '/api/admin/region': groups.region,
      '/api/admin/orbitcard/product-strategy': groups.strategy,
      '/api/admin/ip-bans': groups.ban
    };
    const originalFetch = window.authFetch;
    if (typeof originalFetch === 'function') window.authFetch = async function (url, options = {}) {
      const path = new URL(url, origin).pathname.replace(/^\/integrations\/codexdaichong/, '');
      let keys = ['POST', 'PUT'].includes(options.method) ? savedGroups[path] : null;
      if (keys && path === '/api/admin/config') {
        const payload = JSON.parse(options.body || '{}');
        keys = [...groups.config, ...groups.maintenance].filter(key => Object.hasOwn(payload, key));
      }
      if (['POST', 'PUT'].includes(options.method) && /^\/api\/admin\/addresses(?:\/[1-9]\d*)?$/.test(path))
        keys = addressFields.map(id => `address/${addressKey()}/${id}`);
      const current = read();
      const snapshot = Object.fromEntries((keys || []).filter(key => Object.hasOwn(current, key))
        .map(key => [key, current[key]]));
      const response = await originalFetch.call(this, url, options);
      if (keys && response.ok) {
        const result = await response.clone().json().catch(() => null);
        if (result?.success === true) {
          const latest = read();
          for (const [key, value] of Object.entries(snapshot))
            if (latest[key] === value) delete latest[key];
          write(latest);
        }
      }
      return response;
    };
    const resetUsage = window.resetOrbitcardUsageFilters;
    if (typeof resetUsage === 'function') window.resetOrbitcardUsageFilters = function (...args) {
      const values = read();
      for (const id of groups.usage) delete values[id];
      write(values);
      return resetUsage.apply(this, args);
    };
    restoreDrafts();
  }

  function setupWorkspaceClipboard() {
    for (const actions of document.querySelectorAll('[data-workspace-clipboard]')) {
      const input = document.getElementById(actions.dataset.workspaceClipboard);
      const status = document.getElementById(input.id + 'ClipboardStatus');
      const codeField = input.id === 'cdkInput';
      const paste = codeField ? document.getElementById('redeemBtn') : actions.querySelector('[data-paste]');
      const clear = actions.querySelector('[data-clear]');
      let revision = 0;
      const cancelPendingPaste = () => { revision++; };
      document.addEventListener('workspace-hidden', cancelPendingPaste);
      window.addEventListener('pagehide', cancelPendingPaste);
      function syncButtons() {
        paste.disabled = input.readOnly;
        if (codeField) paste.querySelector('.btn-text').textContent = input.value.trim() ? '验证兑换码' : '粘贴验证';
        clear.disabled = input.readOnly || !input.value;
      }
      function editable() {
        return window.idRechargeVisible && input.getClientRects().length > 0 &&
          !input.readOnly && !input.matches(':disabled');
      }
      function apply(value) {
        input.value = value;
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
      function verify() {
        if (codeField && editable() && input.value.trim())
          input.dispatchEvent(new Event('workspace-verify'));
      }
      function applyCode(value) {
        const code = value.trim();
        if (!code || code.length > input.maxLength || /[\r\n]/.test(code)) {
          status.textContent = '请复制一条完整的兑换码后再粘贴。';
          return;
        }
        apply(code);
        verify();
      }
      if (codeField) input.addEventListener('paste', event => {
        if (!editable() || !event.clipboardData) return;
        event.preventDefault();
        applyCode(event.clipboardData.getData('text/plain'));
      });
      input.addEventListener('input', event => {
        revision++;
        status.textContent = '';
        syncButtons();
        if (codeField && event.inputType === 'insertFromPaste') verify();
      });
      new MutationObserver(() => {
        revision++;
        syncButtons();
      }).observe(input, { attributes: true, attributeFilter: ['readonly'] });
      syncButtons();
      clear.addEventListener('click', () => {
        if (!editable()) return;
        apply('');
        input.focus();
      });
      paste.addEventListener('click', async () => {
        if (!editable()) return;
        if (codeField && input.value.trim()) { verify(); return; }
        const started = ++revision;
        const previous = input.value;
        const current = () => started === revision && previous === input.value && editable();
        status.textContent = '';
        let text;
        try {
          text = await navigator.clipboard.readText();
        } catch {
          if (current()) {
            input.focus();
            status.textContent = '无法读取剪贴板，请在输入框内手动粘贴。';
          }
          return;
        }
        if (!current()) return;
        if (!text.trim()) {
          status.textContent = '剪贴板没有可粘贴的文本。';
          return;
        }
        if (codeField) applyCode(text);
        else apply(text);
      });
    }
  }

  function setupWorkspaceGuide() {
    for (const control of document.querySelectorAll('[data-workspace-tab]')) {
      control.addEventListener('click', (event) => {
        event.preventDefault();
        const tab = document.querySelector(`[data-tab="${control.dataset.workspaceTab}"]`);
        window.idRechargeSelect(control.dataset.workspaceTab);
        tab.focus();
      });
    }
    const url = document.getElementById('workspace-session-url');
    const copy = document.getElementById('workspace-copy-session-url');
    const result = document.getElementById('workspace-copy-result');
    url.addEventListener('focus', () => url.select());
    copy.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(url.defaultValue);
        result.textContent = '已复制公开页面地址。打开后请复制自己的完整 JSON。';
      } catch {
        url.focus();
        result.textContent = '无法自动复制。请手动复制已选中的公开网址。';
      }
    });
    const title = document.getElementById('workspace-guide-title');
    if (title?.nextElementSibling) window.IDTitleHelp.attach(title, title.nextElementSibling);
  }

  function setupRenewalAccess() {
    const form = window.idRechargeRenewalManagement;
    if (!form) return;
    const tab = document.querySelector('[data-tab="renewal"]');
    const allowedRoles = new Set(['admin', 'super', 'superadmin', 'employee', 'supervisor', 'finance']);
    function applyRole(role) {
      const allowed = allowedRoles.has(role);
      if (tab) tab.hidden = !allowed;
      form.setAccess(allowed);
      if (tab?.hidden && tab.classList.contains('active')) window.idRechargeSelect('redeem');
    }
    if (standalone) {
      const readRole = async () => {
        const response = await fetch('/api/local/auth/session', {
          credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(8000)
        });
        applyRole(response.ok ? (await response.json())?.actor?.role : null);
      };
      readRole().then(() => {
        if (tab && !tab.hidden && search.get('tab') === 'renewal') window.idRechargeSelect('renewal');
      }).catch(() => applyRole(null));
      window.addEventListener('pageshow', event => {
        if (event.persisted) {
          applyRole(null);
          readRole().catch(() => applyRole(null));
        }
      });
    } else applyRole(window.frameElement?.dataset.renewalRole);
    const adminView = document.getElementById('cancel_renewal');
    if (adminView) {
      new MutationObserver(() => {
        if (!adminView.classList.contains('active')) form.clear();
      }).observe(adminView, { attributes: true, attributeFilter: ['class'] });
    }
  }

  function updateTelegramStatus() {
    if (!telegramStatus) return;
    const status = root.dataset.rechargeTelegram;
    telegramStatus.hidden = status === 'ready';
    telegramStatus.textContent = {
      loading: '正在读取原代充 Telegram 设置…',
      'telegram-locked': '代充通知已进入统一接管，请在监控与通知核对。',
      'session-expired': '统一登录已失效，请重新登录。',
      unavailable: '暂时无法读取原代充 Telegram 设置，请关闭后重新打开。'
    }[status] || '';
  }

  function placeTelegramSettings() {
    const panel = document.querySelector('[data-recharge-telegram-form]');
    if (!panel) return;
    if (!telegramSettings) {
      panel.remove();
      return;
    }
    const main = panel.closest('main');
    const title = panel.querySelector('.panel-title');
    title.nextElementSibling?.remove();
    title.remove();
    panel.style.removeProperty('margin-top');
    for (const row of panel.querySelectorAll('.toggle-field')) {
      const label = row.querySelector('.toggle-label');
      const input = row.querySelector('input');
      label.id = input.id + '-label';
      input.setAttribute('aria-labelledby', label.id);
    }
    telegramStatus = document.createElement('p');
    telegramStatus.setAttribute('role', 'status');
    main.append(telegramStatus, panel);
    updateTelegramStatus();
  }

  window.addEventListener('DOMContentLoaded', () => {
    if (window.idRechargeTaskLog) {
      const dialog = document.querySelector('#task_log_modal_overlay .task-log-modal');
      dialog.removeAttribute('role');
      dialog.removeAttribute('aria-modal');
      document.getElementById('task_log_modal_body').tabIndex = 0;
      document.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        window.parent.postMessage({ source: 'id-codexdaichong', type: 'close-task-log' }, origin);
      });
      return;
    }
    if (standalone) document.body.dataset.standalone = 'true';
    setupRenewalAccess();
    syncWorkspaceViewport = setupWorkspaceViewport();
    setupAdminDrafts();
    if (document.body.dataset.rechargeView === 'admin') {
      placeTelegramSettings();
      setupRechargeCellText();
      arrangeCdkTools();
      const subtitleSelector =
        'p:not([id]):not([role]), #orbitcard_usage_hint, .log-page-toolbar-hint';
      for (const title of document.querySelectorAll('h2.panel-title, .log-page-toolbar h2')) {
        const row = title.closest('.panel-header, .runtime-log-toolbar') || title;
        const subtitle = title.nextElementSibling?.matches(subtitleSelector)
          ? title.nextElementSibling
          : row.nextElementSibling;
        if (subtitle?.matches(subtitleSelector)) window.IDTitleHelp.attach(title, subtitle);
      }
      const runtimeHint = document.querySelector('#runtime_logs .runtime-log-hint');
      const runtimeDescription = document.querySelector('#runtime_logs .page-header > p');
      if (runtimeHint && runtimeDescription) {
        runtimeDescription.append(' ', ...runtimeHint.childNodes);
        runtimeHint.remove();
      }
      if (standalone) {
        for (const title of document.querySelectorAll('.page-header > h1'))
          window.IDTitleHelp.attach(title, title.nextElementSibling);
      } else styleAdminLayout();
      arrangeSystemConfig();
      prepareMobileRecordTables();
      updateTableLayout = window.IDPagination?.watchTableLayout?.(
        document.querySelector('.main-content'),
        { hostFrame: window.frameElement, rows: '.table-container' }
      );
    } else {
      const tab = new URLSearchParams(location.search).get('tab');
      const queryTitle = document.getElementById('recharge-query-title');
      if (queryTitle) window.IDTitleHelp.attach(queryTitle, queryTitle.nextElementSibling);
      const workspaceTitle = document.querySelector('.workspace-recharge-standalone-title');
      if (workspaceTitle) {
        setupWorkspaceLog();
        if (standalone)
          window.IDTitleHelp.attach(
            workspaceTitle.querySelector('h1'),
            workspaceTitle.querySelector('p')
          );
        else workspaceTitle.remove();
        setupWorkspaceGuide();
        setupWorkspaceClipboard();
      } else if (!standalone && tab === 'query') {
        document.body.dataset.rechargeQuery = '';
      } else {
        window.IDTitleHelp.attach(
          document.querySelector('.card-head h2'),
          document.querySelector('.card-head p')
        );
        window.IDTitleHelp.attach(
          document.querySelector('.compact-hero h1'),
          document.querySelector('.hero-subtitle')
        );
      }
      window.idRechargeSelect(tab);
      report('ready');
    }
    const observer = new ResizeObserver((entries) => {
      for (const { target } of entries) {
        if (target === document.body) {
          if (reportType === 'ready' && resizeFrame === undefined) {
            resizeFrame = requestAnimationFrame(() => {
              resizeFrame = undefined;
              if (reportType === 'ready') report('resize');
            });
          }
        } else if (target.parentElement?.querySelector('input[id$="_log_autoscroll"]:checked')) {
          target.scrollTop = target.scrollHeight;
        }
      }
    });
    observer.observe(document.body);
    if (!standalone) {
      let lastInteractionAt = 0;
      const notifyHostInteraction = () => {
        const now = performance.now();
        if (now - lastInteractionAt < 100) return;
        lastInteractionAt = now;
        window.parent.postMessage({ source: 'id-codexdaichong', type: 'user-interaction' }, origin);
      };
      for (const eventName of ['pointerdown', 'keydown', 'wheel', 'paste', 'input']) {
        window.addEventListener(eventName, notifyHostInteraction, { capture: true, passive: true });
      }
      window.addEventListener('keydown', (event) => {
        if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'k') {
          event.preventDefault();
          window.parent.postMessage({ type: 'id-open-command-palette' }, origin);
        }
      });
    }
    if (root.hasAttribute('data-recharge-viewport'))
      for (const log of document.querySelectorAll('.runtime-log-pre-wrap')) observer.observe(log);
  });
})();
