import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { CODEXDAICHONG_REVISION } from './prepare.mjs';
import { setupRedemptionWorkspace } from './workspace-redemption.mjs';
import { createRedemptionPresentation } from './redemption-presentation.mjs';
import { workspaceGuide, workspaceIcon } from './workspace-guide.mjs';
import { workspaceInvoicePanel, setupWorkspaceInvoice } from './workspace-invoice.mjs';
import { renewalManagementPanel, setupRenewalManagement } from './renewal-management.mjs';
import { normalizeRechargeProxyInput } from './proxy-input.mjs';
import { proxyTypeLabels } from '../bitbrowser/proxy-types.mjs';
import { RECHARGE_STAGE_LABELS, RECHARGE_STEP_LABELS } from './progress-presentation.mjs';
import { checkoutServerDiagnostic, routingAdminPanel } from './routing-admin-ui.mjs';
import { createRechargeCardTypeOverlay } from './card-type-overlay.mjs';
import { describeCardImport, inspectCardImport } from './card-import-preview.mjs';
import { cardPlanAdminScript, cardPlanEditor, cardPlanImportFields, cardPlanLabels, cardPlanToolbar, cardPoolStatsBar } from './card-plan-admin.mjs';

const git = promisify(execFile);
const clone = fileURLToPath(new URL('../../../.upstream/codexdaichong/', import.meta.url));
const prefix = '/integrations/codexdaichong';
const media = {
  html: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  svg: 'image/svg+xml; charset=utf-8'
};
const bundledPaths = {
  '/redeem': 'html', '/workspace': 'html', '/admin': 'html', '/subscription': 'html',
  '/admin.js': 'js', '/admin.css': 'css', '/style.css': 'css', '/favicon.svg': 'svg',
  '/lucide.js': 'js', '/shell.js': 'js', '/shell.css': 'css'
};

async function original(name) {
  const { stdout } = await git(
    'git',
    ['-C', clone, 'show', CODEXDAICHONG_REVISION + ':public/' + name],
    {
      encoding: 'utf8'
    }
  );
  return stdout;
}

function replaceOne(source, anchor, replacement) {
  const offset = source.indexOf(anchor);
  if (offset < 0 || source.indexOf(anchor, offset + anchor.length) >= 0) {
    throw new Error('上游源码与已核对版本不符');
  }
  return source.slice(0, offset) + replacement + source.slice(offset + anchor.length);
}

function replaceSection(source, start, end, replacement) {
  const first = source.indexOf(start);
  const last = source.indexOf(end, first + start.length);
  if (first < 0 || last < 0) throw new Error('上游界面缺少已核对的适配边界');
  return source.slice(0, first) + replacement + '\n        ' + source.slice(last);
}

function localUrls(source) {
  return source
    .replace(/(['"`])\/api\//g, '$1' + prefix + '/api/')
    .replaceAll(
      '${protocol}//${window.location.host}`',
      '${protocol}//${window.location.host}' + prefix + '/socket`'
    );
}

// Shared by the admin client and the renewal form embedded in the redemption workspace.
async function fetchWithAccountSecurity(url, options, isCurrent = () => !options.signal?.aborted, checkHostLogin) {
  const send = () => fetch(url, { ...options, credentials: 'same-origin' });
  let response = await send();
  if (response.status === 403 && options.method && !['GET', 'HEAD'].includes(options.method)) {
    const detail = await response.clone().json().catch(() => null);
    if (detail?.code === 'SECURITY_CONFIRMATION_REQUIRED' && isCurrent()) {
      const confirmed = await window.parent.IDAccountSecurity?.verify();
      if (confirmed && isCurrent()) response = await send();
    }
  }
  if (response.status === 401 && !(checkHostLogin && await checkHostLogin())) {
    window.idRechargeReport('session-expired');
    throw new Error('统一登录已失效');
  }
  return response;
}

// A 401 from the subscription provider can refer to the pasted account, independently of the operator.
async function renewalHostLoginActive() {
  const sessionUrl = new URL('api/local/auth/session', window.location.origin);
  const response = await fetch(sessionUrl, {
    credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(8000)
  }).catch(() => null);
  if (response?.status !== 401) {
    const session = response?.ok ? await response.json().catch(() => null) : null;
    if (typeof session?.configured !== 'boolean') throw new Error('暂时无法核对后台登录状态，请稍后重试。');
    if (session.actor?.id) return true;
  }
  window.idRechargeRenewalManagement?.setAccess(false, '后台登录已失效，请重新登录后办理。');
  return false;
}

function renewalPanelScript(adminJs) {
  const start = adminJs.indexOf('async function requestCancelAutoRenew(');
  const end = adminJs.indexOf('function applyRenewalStatusFromResult(', start);
  if (start < 0 || end < 0) throw new Error('上游界面缺少续费管理请求');
  // Use the pinned client's two existing requests, including their receipt and payload contracts.
  const requests = adminJs.slice(start, end);
  return `<script>(() => {
    ${fetchWithAccountSecurity.toString()}
    ${renewalHostLoginActive.toString()}
    async function readJsonResponse(response) {
      const data = await response.json().catch(() => null);
      if (!data) return { ok: false, message: '续费服务未返回有效回执，请先核对账号的续费状态。' };
      return { ok: true, data: { ...data, message: data.message || data.error } };
    }
    function submit(action, session, isCurrent) {
      const authFetch = (url, options) => fetchWithAccountSecurity(url, options, isCurrent, renewalHostLoginActive);
      ${requests}
      return action === 'enable' ? requestEnableAutoRenew(session) : requestCancelAutoRenew(session);
    }
    (${setupRenewalManagement.toString()})({
      cancel: (session, isCurrent) => submit('cancel', session, isCurrent),
      enable: (session, isCurrent) => submit('enable', session, isCurrent)
    });
  })();</script>`;
}

function adaptAdminPagination(source) {
  source = replaceSection(source, '        const paginationState = {', '        const RUNTIME_LOG_TEXT_CAP',
    `        const paginationState = Object.fromEntries([
            'phone_pool', 'card_pool', 'cdk', 'product', 'log', 'session', 'proxy_pool',
            'address', 'manual_hold', 'admin_login', 'ip_ban'
        ].map(key => [key, { page: 1, pageSize: window.IDPagination.defaultPageSize }]));`);
  source = replaceSection(source, '        function changePage(', '        function getItemKey(', `
        const adminPageSizes = window.IDPagination.pageSizes;
        const paginationMarkup = new WeakMap();
        const adminLoadedRows = { admin_login: [], ip_ban: [] };
        function changePage(stateKey, nextPage) {
            if (stateKey === 'session') return loadSessions(false, { page: nextPage });
            paginationState[stateKey].page = nextPage;
            if (stateKey === 'phone_pool') renderPhoneTable();
            if (stateKey === 'card_pool') renderCardPoolTable();
            if (stateKey === 'cdk') renderCDKTable();
            if (stateKey === 'log') renderLogTable(window.__adminLogs || []);
            if (stateKey === 'product') renderProductTable();
            if (stateKey === 'proxy_pool') renderProxyPoolTable();
            if (stateKey === 'address') renderAddressTable();
            if (stateKey === 'manual_hold') renderActivationManualHolds();
            if (stateKey === 'admin_login') renderAdminLoginRows();
            if (stateKey === 'ip_ban') renderIpBanRows();
        }
        document.addEventListener('id-pagination-change', event => {
            const { id, page, pageSize } = event.detail || {};
            if (typeof id !== 'string' || !id.startsWith('recharge-') ||
                !Number.isSafeInteger(page) || page < 1 || !adminPageSizes.includes(pageSize)) return;
            const stateKey = id.slice('recharge-'.length);
            if (stateKey === 'orbitcard' || stateKey === 'session') {
                // The current control describes the last confirmed response until the new one succeeds.
                const size = event.target.querySelector('[data-pagination-size]');
                if (size) size.value = event.target.dataset.pageSize;
                if (stateKey === 'orbitcard') return void loadOrbitcardUsage(false, false, page, { pageSize });
                return void loadSessions(false, { page, pageSize });
            }
            if (!Object.hasOwn(paginationState, stateKey)) return;
            paginationState[stateKey].pageSize = pageSize;
            changePage(stateKey, page);
        });
  `);
  source = replaceSection(source, '        function getPaginationItems(', '        function switchAdminSection(', `
        function renderSharedAdminPagination(container, stateKey, { page, pageSize, total, summaryExtra = '' }) {
            if (!container) return;
            const note = ['log', 'manual_hold', 'admin_login', 'ip_ban'].includes(stateKey)
                ? '<span class="recharge-pagination-note"> · 仅统计本次已加载的最近记录</span>' : '';
            const rendered = window.IDPagination.render({
                id: 'recharge-' + stateKey, page, pageSize, total, pageSizes: adminPageSizes, summaryExtra
            });
            const markup = note
                ? rendered.replace(/(<span class="pagination-count"[^>]*>[\\s\\S]*?)(<\\/span>\\s*<div class="pagination-controls")/, '$1' + note + '$2')
                : rendered;
            // Three-second refreshes must not clear an in-progress jump or steal focus.
            if (paginationMarkup.get(container) === markup && container.firstElementChild) return;
            const previous = container.querySelector('[data-pagination]');
            const viewport = container.previousElementSibling;
            if (viewport?.matches('.table-container')) {
                viewport.dataset.paginationRows = '';
                viewport.tabIndex = 0;
                if (!viewport.hasAttribute('role')) viewport.setAttribute('role', 'region');
                if (!viewport.hasAttribute('aria-label')) viewport.setAttribute('aria-label', '数据表，可滚动');
                if (previous && (Number(previous.dataset.page) !== page || Number(previous.dataset.pageSize) !== pageSize))
                    viewport.scrollTop = 0;
            }
            container.classList.add('recharge-table-pagination');
            container.innerHTML = markup;
            paginationMarkup.set(container, markup);
        }
        function renderPagination(containerId, stateKey, total) {
            renderSharedAdminPagination(document.getElementById(containerId), stateKey, {
                ...paginationState[stateKey], total
            });
        }
        function paginateAdminRows(body, stateKey, rows, options = {}) {
            const data = getPageItems(rows, stateKey);
            const id = 'recharge_' + stateKey + '_pagination';
            let container = document.getElementById(id);
            if (!container) {
                container = document.createElement('div');
                container.id = id;
                container.className = 'table-footer';
                body.closest('table').parentElement.after(container);
            }
            renderSharedAdminPagination(container, stateKey, { ...data, summaryExtra: options.summaryExtra || '' });
            return data.items;
        }
  `);
  for (const [collection, key] of [
    ['cardPoolList', 'card_pool'], ['proxyPoolList', 'proxy_pool'],
    ['activationManualHolds', 'manual_hold']
  ]) {
    const bodyStart = {
      card_pool: "            const tbody = document.getElementById('card_pool_list_body');",
      proxy_pool: "            const summary = document.getElementById('proxy_pool_summary');\n            if (!tbody) return;",
      manual_hold: "        function renderActivationManualHolds() {\n            const tbody = document.getElementById('activation_manual_hold_body');\n            if (!tbody) return;"
    }[key];
    const extraLine = key === 'card_pool'
      ? "\n            const filteredCardRows = typeof rechargeCardPlans !== 'undefined' && rechargeCardPlans.filterCards ? rechargeCardPlans.filterCards(cardPoolList) : cardPoolList;\n            const pageRows = paginateAdminRows(tbody, 'card_pool', filteredCardRows);"
      : `\n            const pageRows = paginateAdminRows(tbody, '${key}', ${collection});`;
    source = replaceOne(source, bodyStart, `${bodyStart}${extraLine}`);
    source = replaceOne(source, `tbody.innerHTML = ${collection}.map(`, 'tbody.innerHTML = pageRows.map(');
  }
  for (const [collection, key, field, bodyId, renderer, anchor] of [
    ['logs', 'admin_login', 'logs', 'admin_login_logs_body', 'renderAdminLoginRows', 'async function loadIpBans()'],
    ['bans', 'ip_ban', 'bans', 'ip_ban_body', 'renderIpBanRows', 'async function submitIpBan()']
  ]) {
    const rowStart = `                const ${collection} = data.${field} || [];\n`;
    const start = source.indexOf(rowStart);
    const end = source.indexOf('            } catch (error) {', start);
    if (start < 0 || end < 0) throw new Error('上游后台列表适配点不一致');
    const originalRows = source.slice(start + rowStart.length, end);
    source = replaceOne(source, rowStart + originalRows,
      `                adminLoadedRows.${key} = Array.isArray(data.${field}) ? data.${field} : [];\n                ${renderer}();\n`);
    source = replaceOne(source, anchor, `function ${renderer}() {
            const body = document.getElementById('${bodyId}');
            if (!body) return;
            const ${collection} = paginateAdminRows(body, '${key}', adminLoadedRows.${key});
${originalRows}        }

        ${anchor}`);
  }
  return adaptRemoteAdminPagination(source);
}

function adaptRemoteAdminPagination(source) {
  source = replaceOne(source, `            paginationState.session.page = 1;
            loadSessions(false).catch(() => { });`,
    `            loadSessions(false, { page: 1 }).catch(() => { });`);
  source = replaceOne(source, '        async function loadSessions(showToast = false, options = {}) {',
    `        let sessionPageRequestId = 0;
        function showSessionListStatus(message) {
            const status = document.getElementById('session_list_status');
            status.textContent = message;
            status.hidden = !message;
        }

        async function loadSessions(showToast = false, options = {}) {
            const requestId = ++sessionPageRequestId;
            if (!sessionList.length) showSessionListStatus('正在读取 Session 记录…');`);
  source = replaceOne(source, `            state.page = page;
            const query = new URLSearchParams({
                limit: String(state.pageSize),
                offset: String((page - 1) * state.pageSize),`,
    `            const pageSize = options.pageSize ?? state.pageSize;
            const query = new URLSearchParams({
                limit: String(pageSize),
                offset: String((page - 1) * pageSize),`);
  source = replaceOne(source, `                const res = await authFetch(\`/api/admin/sessions?\${query.toString()}\`);
                const parsed = await readJsonResponse(res);
                if (!parsed.ok) {
                    throw new Error(parsed.message);
                }`,
    `                const res = await authFetch(\`/api/admin/sessions?\${query.toString()}\`);
                const parsed = await readJsonResponse(res);
                if (requestId !== sessionPageRequestId) return;
                if (!res.ok || !parsed.ok) {
                    throw new Error(parsed.data?.error || parsed.data?.message || parsed.message || '加载 Session 失败');
                }
                showSessionListStatus('');`);
  source = replaceOne(source, `                sessionTotal = Math.max(0, Number(data.total) || nextList.length);
                const totalPages = Math.max(1, Math.ceil(sessionTotal / state.pageSize));
                if (state.page > totalPages) {
                    state.page = totalPages;
                    return loadSessions(showToast, { ...options, page: totalPages, search });
                }`,
    `                const total = Math.max(0, Number(data.total) || nextList.length);
                const totalPages = Math.max(1, Math.ceil(total / pageSize));
                if (page > totalPages) {
                    return loadSessions(showToast, { ...options, page: totalPages, pageSize, search });
                }
                state.page = page;
                state.pageSize = pageSize;
                sessionTotal = total;`);
  source = replaceOne(source, `                if (showToast) {
                    showMessage(error.message || '加载 Session 失败', 'error');`,
    `                if (requestId === sessionPageRequestId) {
                    showSessionListStatus(error.message || '加载 Session 失败');`);
  source = replaceOne(source, '        const orbitcardUsageState = {\n            page: 1,\n            pageSize: 20,',
    '        const orbitcardUsageState = {\n            page: 1,\n            pageSize: window.IDPagination.defaultPageSize,');
  source = replaceOne(source, 'page = orbitcardUsageState.page) {', 'page = orbitcardUsageState.page, options = {}) {');
  source = replaceOne(source, `            orbitcardUsageState.page = Math.max(1, Number(page) || 1);
            try {
                const params = new URLSearchParams({
                    page: String(orbitcardUsageState.page),
                    page_size: String(orbitcardUsageState.pageSize),`,
    `            const requestedPage = Math.max(1, Number(page) || 1);
            const pageSize = options.pageSize ?? orbitcardUsageState.pageSize;
            try {
                const params = new URLSearchParams({
                    page: String(requestedPage),
                    page_size: String(pageSize),`);
  source = replaceOne(source, '                orbitcardUsageState.page = Number(data.page || orbitcardUsageState.page);',
    '                orbitcardUsageState.page = Number(data.page || requestedPage);\n                orbitcardUsageState.pageSize = pageSize;');
  source = replaceOne(source, "                console.error('loadOrbitcardUsage failed', error);",
    `                console.error('loadOrbitcardUsage failed', error);
                if (options.pageSize != null) {
                    showMessage(error.message || '加载 Orbitcard 记录失败', 'error');
                    return;
                }`);
  return replaceSection(source, '        function renderOrbitcardUsagePagination(', '        function formatOrbitcardPlan(', `
        function renderOrbitcardUsagePagination() {
            renderSharedAdminPagination(document.getElementById('orbitcard_usage_pagination'), 'orbitcard', orbitcardUsageState);
        }
  `);
}

// Only the dedicated card-pool document reads individual card sections here.
function adaptHostedCardPool(source) {
  source = replaceOne(source, "            if (pId === 'cards') {",
    "            if (pId === 'cards' && !hostedCardPool) {");
  source = replaceOne(source, "            if (group === 'card-assets' && target === 'orbitcard') {", `
            if (hostedCardPool && group === 'card-assets') {
                void readHostedCardSection(target);
                lucide.createIcons();
                return;
            }
            if (group === 'card-assets' && target === 'orbitcard') {`);
  source = replaceOne(source, '        function switchAdminSection(group, target) {', `
        const hostedCardPool = document.documentElement.hasAttribute('data-recharge-card-tabs');
        const hostedCardReads = new Map();
        let hostedCardSelection = 0;
        let hostedCardReady = false;
        async function readHostedCardSection(section) {
            const selection = ++hostedCardSelection;
            let read = hostedCardReads.get(section);
            if (!read) {
                if (section === 'local') read = loadCardPoolList();
                else return;
                hostedCardReads.set(section, read);
            }
            try {
                const loaded = await read;
                if (selection !== hostedCardSelection) return;
                if (!hostedCardReady) {
                    hostedCardReady = Boolean(loaded);
                    window.idRechargeReport(loaded ? 'ready' : 'unavailable');
                }
                if (section === 'local' && loaded) window.idRechargeApplyCardChanges();
            } catch {
                if (selection === hostedCardSelection && !hostedCardReady) window.idRechargeReport('unavailable');
            } finally {
                if (hostedCardReads.get(section) === read) hostedCardReads.delete(section);
            }
        }
        function switchAdminSection(group, target) {`);
  return replaceOne(
    source,
    '        async function loadOrbitcardProductStrategy(showToast = false) {',
    `        const DEFAULT_CARD_REUSE_LIMITS = { plus: 4, pro100: 1, pro200: 1, pro500: 1 };
        let cardReuseDrawerReturnFocus = null;
        let cardReuseEdit = null;
        function setCardReuseControlsDisabled(disabled) {
            const drawer = document.getElementById('card_reuse_limits_drawer');
            for (const control of drawer.querySelectorAll('.card-reuse-drawer-body input, .card-reuse-drawer-body button, .card-reuse-drawer-foot button')) {
                control.disabled = disabled;
            }
        }
        function readCardReuseInputs() {
            const next = {};
            for (const key of ['plus', 'pro100', 'pro200', 'pro500']) {
                const input = document.getElementById('card_reuse_limit_' + key);
                const val = Number(input?.value);
                if (!Number.isSafeInteger(val) || val < 1 || val > 20) {
                    return { error: '所有套餐的一卡几充上限须为 1–20 的整数', input };
                }
                next[key] = val;
            }
            return { limits: next };
        }
        function applyCardReuseLimitsToUi(limits) {
            for (const [key, limit] of Object.entries(limits || DEFAULT_CARD_REUSE_LIMITS)) {
                const input = document.getElementById('card_reuse_limit_' + key);
                if (input) input.value = String(limit);
            }
        }
        function stepCardReuseLimit(planKey, delta) {
            const input = document.getElementById('card_reuse_limit_' + planKey);
            if (!input || input.disabled) return;
            const current = Number(input.value) || DEFAULT_CARD_REUSE_LIMITS[planKey] || 1;
            const next = Math.min(20, Math.max(1, current + delta));
            input.value = String(next);
            input.dispatchEvent(new Event('input', { bubbles: true }));
        }
        function resetCardReuseLimits() {
            for (const [key, def] of Object.entries(DEFAULT_CARD_REUSE_LIMITS)) {
                const input = document.getElementById('card_reuse_limit_' + key);
                if (input && !input.disabled) input.value = String(def);
            }
            const status = document.getElementById('card_reuse_limits_status');
            if (status) status.textContent = '已填入系统默认值，点击「保存设置」生效';
        }
        function handleCardReuseDrawerKeydown(event) {
            if (event.key === 'Escape' && !event.defaultPrevented && !event.target.closest('.title-help[open]')) {
                event.preventDefault();
                closeCardReuseLimitsDrawer();
            } else if (event.key === 'Tab') {
                const drawer = document.getElementById('card_reuse_limits_drawer');
                const controls = [...drawer.querySelectorAll('button:not(:disabled), input:not(:disabled), summary')];
                const first = controls[0], last = controls.at(-1);
                if (!drawer.contains(document.activeElement) ||
                    document.activeElement === (event.shiftKey ? first : last)) {
                    event.preventDefault();
                    (event.shiftKey ? last : first)?.focus();
                }
            }
        }
        function openCardReuseLimitsDrawer(triggerBtn) {
            const drawer = document.getElementById('card_reuse_limits_drawer');
            const backdrop = document.getElementById('card_reuse_limits_backdrop');
            if (!drawer || !backdrop || !drawer.hidden) return;
            cardReuseDrawerReturnFocus = triggerBtn || document.activeElement;
            backdrop.hidden = false;
            drawer.hidden = false;
            requestAnimationFrame(() => {
                if (drawer.hidden) return;
                backdrop.classList.add('is-open');
                drawer.classList.add('is-open');
            });
            document.addEventListener('keydown', handleCardReuseDrawerKeydown);
            const closeBtn = drawer.querySelector('.card-reuse-drawer-close');
            if (closeBtn) closeBtn.focus();
            if (typeof lucide !== 'undefined') lucide.createIcons();
            void loadCardReuseLimits();
        }
        function closeCardReuseLimitsDrawer() {
            const drawer = document.getElementById('card_reuse_limits_drawer');
            const backdrop = document.getElementById('card_reuse_limits_backdrop');
            if (!drawer || !backdrop || drawer.hidden || cardReuseEdit?.saving) return;
            cardReuseEdit = null;
            drawer.classList.remove('is-open');
            backdrop.classList.remove('is-open');
            drawer.hidden = true;
            backdrop.hidden = true;
            document.removeEventListener('keydown', handleCardReuseDrawerKeydown);
            if (cardReuseDrawerReturnFocus && typeof cardReuseDrawerReturnFocus.focus === 'function') {
                cardReuseDrawerReturnFocus.focus();
            }
            cardReuseDrawerReturnFocus = null;
        }
        let cardLedgerReturnFocus = null;
        function handleCardLedgerKeydown(event) {
            if (event.key === 'Escape' && !event.defaultPrevented && !event.target.closest('.title-help[open]')) {
                event.preventDefault();
                closeCardLedgerDrawer();
            }
        }
        function openCardLedgerDrawer(triggerBtn) {
            const drawer = document.getElementById('card_ledger_drawer');
            const backdrop = document.getElementById('card_ledger_backdrop');
            if (!drawer || !backdrop || !drawer.hidden) return;
            cardLedgerReturnFocus = triggerBtn || document.activeElement;
            backdrop.hidden = false;
            drawer.hidden = false;
            requestAnimationFrame(() => {
                if (drawer.hidden) return;
                backdrop.classList.add('is-open');
                drawer.classList.add('is-open');
            });
            document.addEventListener('keydown', handleCardLedgerKeydown);
            drawer.querySelector('.card-reuse-drawer-close')?.focus();
            if (typeof lucide !== 'undefined') lucide.createIcons();
            void loadCardLedger();
        }
        function closeCardLedgerDrawer() {
            const drawer = document.getElementById('card_ledger_drawer');
            const backdrop = document.getElementById('card_ledger_backdrop');
            if (!drawer || !backdrop || drawer.hidden) return;
            drawer.classList.remove('is-open');
            backdrop.classList.remove('is-open');
            drawer.hidden = true;
            backdrop.hidden = true;
            document.removeEventListener('keydown', handleCardLedgerKeydown);
            if (cardLedgerReturnFocus && typeof cardLedgerReturnFocus.focus === 'function') {
                cardLedgerReturnFocus.focus();
            }
            cardLedgerReturnFocus = null;
        }
        async function loadCardLedger() {
            const summaryEl = document.getElementById('card_ledger_summary');
            const statusEl = document.getElementById('card_ledger_status');
            const tbody = document.getElementById('card_ledger_body');
            if (!summaryEl || !statusEl || !tbody) return;
            statusEl.textContent = '正在汇总单卡资金账本…';
            tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;padding:24px 0;color:var(--text-secondary)">正在读取账本数据…</td></tr>';
            try {
                const res = await fetch(new URL('api/local/command-center/card-ledger', window.location.origin), {
                    credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(10000)
                });
                const data = await res.json().catch(() => ({}));
                if (!res.ok || !Array.isArray(data?.items)) {
                    throw new Error(data?.error || '单卡账本暂时不可用');
                }
                const s = data.summary || {};
                summaryEl.innerHTML = [
                    ['统计卡片数', String(s.totalCards ?? 0) + ' 张'],
                    ['成功扣款', String(s.totalSuccessCharges ?? 0) + ' 笔'],
                    ['拒付 / 失败', String(s.totalDeclinedCharges ?? 0) + ' 笔'],
                    ['估算总成本', '¥' + Number(s.totalEstimatedCny || 0).toFixed(2)]
                ].map(([label, val]) => '<div class="card-ledger-stat"><span>' + escapeHtml(label) + '</span><strong>' + escapeHtml(val) + '</strong></div>').join('');
                if (!data.items.length) {
                    statusEl.textContent = '暂无卡片或账单扣款记录。';
                    tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;padding:24px 0;color:var(--text-secondary)">暂无记录</td></tr>';
                    return;
                }
                statusEl.textContent = '共汇总 ' + data.items.length + ' 张卡（折合人民币按最新采集汇率估算）';
                tbody.innerHTML = data.items.map(item => {
                    const foreignText = Object.entries(item.foreignTotals || {})
                        .map(([cur, amt]) => cur + ' ' + Number(amt).toFixed(2)).join(' · ') || '—';
                    const cnyText = item.estimatedCny > 0
                        ? '¥' + Number(item.estimatedCny).toFixed(2) + (item.missingFxCurrencies?.length ? ' *' : '')
                        : '—';
                    const ordersText = item.linkedOrderCount > 0
                        ? item.linkedOrderCount + ' 单' + (item.linkedOrderNos?.length ? '（' + item.linkedOrderNos.slice(0, 2).join(', ') + '）' : '')
                        : '0 单';
                    return '<tr>' +
                        '<td><code>•••• ' + escapeHtml(item.last4 || '----') + '</code>' + (item.holder ? '<div style="font-size:11px;color:var(--text-secondary)">' + escapeHtml(item.holder) + '</div>' : '') + '</td>' +
                        '<td>' + escapeHtml(item.status || '—') + '</td>' +
                        '<td><strong>' + Number(item.successCharges || 0) + '</strong> / <span style="color:var(--error-text)">' + Number(item.declinedCharges || 0) + '</span></td>' +
                        '<td>' + escapeHtml(foreignText) + '</td>' +
                        '<td><strong>' + escapeHtml(cnyText) + '</strong></td>' +
                        '<td>' + escapeHtml(ordersText) + '</td>' +
                        '</tr>';
                }).join('');
            } catch (error) {
                summaryEl.innerHTML = '';
                statusEl.textContent = error?.message || '读取单卡账本失败';
                tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;padding:24px 0;color:var(--error-text)">' + escapeHtml(error?.message || '读取失败') + '</td></tr>';
            }
        }
        async function loadCardReuseLimits() {
            const edit = cardReuseEdit = {};
            const status = document.getElementById('card_reuse_limits_status');
            setCardReuseControlsDisabled(true);
            status.textContent = '正在读取配置…';
            try {
                const policy = await rechargeCardPlans.readReuseSettings();
                if (cardReuseEdit !== edit) return;
                edit.version = policy.version;
                applyCardReuseLimitsToUi(policy.reuseLimits);
                status.textContent = policy.reuseLimits ? '' : '保存后开始按套餐限制取卡';
                setCardReuseControlsDisabled(false);
            } catch (error) {
                if (cardReuseEdit === edit) status.textContent = error.message || '读取失败，请关闭后重试';
            }
        }
        async function saveCardReuseLimits() {
            const edit = cardReuseEdit;
            if (!Number.isSafeInteger(edit?.version) || edit.saving) return;
            const status = document.getElementById('card_reuse_limits_status');
            const parsed = readCardReuseInputs();
            if (parsed.error) {
                if (status) status.textContent = parsed.error;
                showMessage(parsed.error, 'warning');
                parsed.input?.focus();
                return;
            }
            edit.saving = true;
            setCardReuseControlsDisabled(true);
            status.textContent = '正在保存…';
            try {
                const policy = await rechargeCardPlans.saveReuseSettings(edit.version, parsed.limits);
                edit.version = policy.version;
                applyCardReuseLimitsToUi(policy.reuseLimits);
                renderCardPoolTable();
                status.textContent = '已保存并生效';
                showMessage('一卡几充设置已保存', 'success');
            } catch (error) {
                status.textContent = '保存失败：' + (error.message || '请稍后重试');
                showMessage(error.message || '保存失败', 'error');
            } finally {
                edit.saving = false;
                setCardReuseControlsDisabled(false);
            }
        }
        async function refreshHostedCardPool() {
            const btn = document.getElementById('refresh_card_pool_btn');
            if (btn) btn.disabled = true;
            try {
                if (!await loadCardPoolList()) throw new Error('刷新失败，请重试');
                showMessage('银行卡列表已刷新', 'success');
            } catch (error) {
                showMessage(error.message || '刷新失败', 'error');
            } finally {
                if (btn) btn.disabled = false;
                if (typeof lucide !== 'undefined') lucide.createIcons();
            }
        }
        async function loadOrbitcardProductStrategy(showToast = false) {`
  );
}

function adaptAdminRuntimeLogs(source) {
  source = replaceSection(source,
    '        const RUNTIME_LOG_TEXT_CAP',
    '        /** 后台定时 loadData',
    '        let runtimeLogPollTimer = null;');
  source = replaceSection(source,
    '        function appendRuntimeLogEntries(',
    '        function updateAdminDataRefreshButton()',
    String.raw`
        function createAdminRuntimeLogReader({ viewId, preId, followId, tailLimit, pageSize, textCap, retainedText, include }) {
            const view = document.getElementById(viewId);
            const pre = document.getElementById(preId);
            const follow = document.getElementById(followId);
            const status = document.getElementById(preId + '_status');
            const visible = () => view.classList.contains('active') &&
                !document.hidden && window.idRechargeVisible !== false;
            let after = 0;
            let text = '';
            let pending;
            let blocked = false;

            function showStatus(message) {
                if (status.textContent !== message) status.textContent = message;
                status.hidden = !message;
            }

            function cancel() {
                pending?.controller.abort();
                pending = undefined;
                blocked = false;
            }

            async function read({ tail = false, manual = false } = {}) {
                if (!visible() || (!manual && blocked) || (pending && (!manual || pending.manual))) return false;
                pending?.controller.abort();
                const request = { controller: new AbortController(), manual };
                pending = request;
                const current = () => pending === request && visible();
                try {
                    const query = tail ? 'tail=1&limit=' + tailLimit : 'after=' + after + '&limit=' + pageSize;
                    const response = await authFetch('/api/admin/runtime-logs?' + query, {
                        signal: request.controller.signal
                    });
                    const data = await response.json().catch(() => null);
                    if (!current()) return false;
                    if (response.status === 403) {
                        blocked = true;
                        showStatus('当前无法读取运行日志，请核对账号权限。');
                        return false;
                    }
                    const nextAfter = Number(data?.nextAfter);
                    if (!response.ok || data?.success !== true || !Array.isArray(data.entries) ||
                        !Number.isSafeInteger(nextAfter) || nextAfter < 0) {
                        throw new Error('日志读取失败');
                    }
                    const entries = include ? data.entries.filter(include) : data.entries;
                    let nextText = tail ? '' : text;
                    if (entries.length) nextText += entries.map(formatRuntimeLogLine).join('\n') + '\n';
                    if (nextText.length > textCap) nextText = nextText.slice(-retainedText);
                    if (text !== nextText) {
                        text = nextText;
                        pre.textContent = text;
                    }
                    after = nextAfter;
                    blocked = false;
                    showStatus('');
                    if (follow.checked && (tail || entries.length)) pre.parentElement.scrollTop = pre.parentElement.scrollHeight;
                    return true;
                } catch {
                    if (current()) showStatus('暂时无法读取运行日志，可点击「刷新」重试。');
                    return false;
                } finally {
                    if (pending === request) pending = undefined;
                }
            }

            return { visible, read, cancel, clear() {
                cancel();
                after = 0;
                text = '';
                pre.textContent = '';
                showStatus('');
            } };
        }

        const runtimeLogReader = createAdminRuntimeLogReader({
            viewId: 'runtime_logs', preId: 'runtime_log_pre', followId: 'runtime_log_autoscroll',
            tailLimit: 1500, pageSize: 1000, textCap: 1_200_000, retainedText: 1_020_000
        });

        function stopRuntimeLogStream() {
            clearInterval(runtimeLogPollTimer);
            runtimeLogPollTimer = null;
            runtimeLogReader.cancel();
        }

        function startRuntimeLogStream() {
            stopRuntimeLogStream();
            if (!runtimeLogReader.visible()) return;
            void runtimeLogReader.read({ tail: true });
            runtimeLogPollTimer = setInterval(() => {
                if (!document.getElementById('runtime_log_pause').checked) void runtimeLogReader.read();
            }, 2000);
        }

        async function refreshRuntimeLogsManual() {
            if (await runtimeLogReader.read({ tail: true, manual: true })) showMessage('运行日志已刷新', 'success');
        }
  `);
  source = replaceSection(source, "                runtimeLogText = '';",
    "                showMessage(data.message || '已清空', 'success');",
    `                runtimeLogReader.clear();
                await runtimeLogReader.read({ tail: true });`);
  source = replaceSection(source, '        let checkoutDebugLogAfter', '        function renderCheckoutDebugStatus(',
    `        let checkoutDebugLogPollTimer = null;
        let checkoutDebugStatusPollTimer = null;
        const checkoutLogReader = createAdminRuntimeLogReader({
            viewId: 'checkout_debug', preId: 'checkout_debug_log_pre', followId: 'checkout_log_autoscroll',
            tailLimit: 2000, pageSize: 500, textCap: 120_000, retainedText: 100_000,
            include: entry => entry.jobKey === checkoutDebugJobKey
        });

        function clearCheckoutDebugForm() {
            document.getElementById('checkout_session_input').value = '';
            document.getElementById('checkout_result_box').style.display = 'none';
            checkoutLogReader.clear();
        }

        function stopCheckoutDebugLogStream() {
            clearInterval(checkoutDebugLogPollTimer);
            clearInterval(checkoutDebugStatusPollTimer);
            checkoutDebugLogPollTimer = checkoutDebugStatusPollTimer = null;
            checkoutLogReader.cancel();
        }

        function startCheckoutDebugLogStream() {
            stopCheckoutDebugLogStream();
            if (!checkoutDebugJobKey || !checkoutLogReader.visible()) return;
            void checkoutLogReader.read({ tail: true });
            checkoutDebugLogPollTimer = setInterval(() => void checkoutLogReader.read(), 1500);
            checkoutDebugStatusPollTimer = setInterval(() => {
                if (checkoutLogReader.visible()) void pollCheckoutDebugStatus(false);
            }, 2000);
        }

        async function refreshCheckoutDebugLogs() {
            if (!checkoutDebugJobKey) return;
            if (await checkoutLogReader.read({ tail: true, manual: true })) {
                await pollCheckoutDebugStatus(true);
                showMessage('日志已刷新', 'success');
            }
        }

        window.idRechargeSyncAdminLogs = () => {
            if (checkoutLogReader.visible()) startCheckoutDebugLogStream();
            else if (runtimeLogReader.visible()) startRuntimeLogStream();
            else {
                stopCheckoutDebugLogStream();
                stopRuntimeLogStream();
            }
        };
        document.addEventListener('visibilitychange', window.idRechargeSyncAdminLogs);
  `);
  source = replaceOne(source,
    '        async function pollCheckoutDebugStatus(forceToast) {\n            if (!checkoutDebugJobKey) return;',
    '        async function pollCheckoutDebugStatus(forceToast) {\n            const jobKey = checkoutDebugJobKey;\n            if (!jobKey) return;');
  source = replaceOne(source,
    'encodeURIComponent(checkoutDebugJobKey)}`);\n                const data = await res.json();\n                if (!data.success) return;',
    'encodeURIComponent(jobKey)}`);\n                const data = await res.json();\n                if (checkoutDebugJobKey !== jobKey || !data.success) return;');
  source = replaceSection(source, "            checkoutDebugLogText = '';",
    "            try {\n                const res = await authFetch('/api/admin/checkout/generate',",
    `            stopCheckoutDebugLogStream();
            checkoutDebugJobKey = '';
            checkoutLogReader.clear();`);
  return source;
}

function adaptAdminTaskRecords(source) {
  source = replaceSection(source, '        const statusMap = {', 'const CANONICAL_PLAN_TYPES', `
        const statusMap = {
            success: { class: 'status-success', label: '成功' },
            failed: { class: 'status-failed', label: '失败' },
            running: { class: 'status-running', label: '处理中' },
            manual: { class: 'status-warning', label: '曾转人工' },
            card_invalid: { class: 'status-warning', label: '银行卡无效' },
            maintenance: { class: 'status-warning', label: '维护中断' }
        };
  `);
  source = replaceSection(source, '        function renderStatus(status) {', 'document.addEventListener', `
        function renderStatus(status) {
            const key = String(status ?? '').trim().toLowerCase();
            const cfg = Object.hasOwn(statusMap, key) ? statusMap[key] : { class: '', label: '未知状态' };
            return '<span class="status-badge ' + cfg.class + '">' + cfg.label + '</span>';
        }
  `);
  source = replaceOne(source, `
                window.__adminLogs = data.logs || [];
                renderLogTable(window.__adminLogs);
                activationManualHolds = Array.isArray(data.manual_holds) ? data.manual_holds : [];
                renderActivationManualHolds();
                updateActivationManualHoldCount();
`, '');
  source = replaceOne(source,
    "            if (group === 'task-records' && target === 'holds') {\n                loadActivationManualHolds(false).catch(() => { });\n            }",
    "            if (group === 'task-records') void loadActiveTaskRecords();");
  source = replaceOne(source,
    "                await loadTaskLogs(false);\n                showMessage('数据已刷新', 'success');",
    "                await loadTaskLogs(true);");
  source = replaceSection(source, "            if (pId === 'logs') {", 'async function switchPage(pId, el)', `
            if (pId === 'logs') void loadActiveTaskRecords();
        }
  `);
  source = replaceSection(source, 'async function loadTaskLogs(showToast = false)', 'function renderCDKTable()', `
        function taskRecordReader(path, field, bodyId, paint, successMessage) {
            let pending;
            let loaded = false;
            function showTableStatus(message) {
                document.getElementById(bodyId).innerHTML =
                    '<tr><td colspan="7" style="text-align:center;padding:28px 0">' + escapeHtml(message) + '</td></tr>';
            }
            return {
                invalidate() { pending = undefined; },
                async load(showToast = false) {
                    if (!pending) {
                        const read = pending = {};
                        if (!document.getElementById(bodyId).childElementCount) showTableStatus('正在加载记录…');
                        read.result = (async () => {
                            try {
                                const response = await authFetch(path);
                                const data = await response.json();
                                if (!response.ok || data.success === false || !Array.isArray(data[field]))
                                    throw new Error('加载记录失败，请刷新重试');
                                if (pending !== read) return;
                                paint(data[field]);
                                loaded = true;
                                return { ok: true };
                            } catch {
                                if (pending !== read) return;
                                const message = loaded ? '刷新失败，已保留上次记录' : '加载记录失败，请刷新重试';
                                if (!loaded) showTableStatus(message);
                                return { ok: false, message };
                            } finally {
                                if (pending === read) pending = undefined;
                            }
                        })();
                    }
                    const result = await pending.result;
                    if (showToast && result)
                        showMessage(result.ok ? successMessage : result.message, result.ok ? 'success' : 'error');
                }
            };
        }
        const taskLogReader = taskRecordReader('/api/admin/task-logs', 'tasks', 'log_body', rows => {
            window.__adminLogs = rows;
            renderLogTable(rows);
        }, '任务列表已刷新');
        const manualHoldReader = taskRecordReader('/api/admin/activation-manual-holds?limit=200', 'holds',
            'activation_manual_hold_body', rows => {
                activationManualHolds = rows;
                renderActivationManualHolds();
                updateActivationManualHoldCount();
            }, '人工确认列表已刷新');
        const loadTaskLogs = (showToast = false) => taskLogReader.load(showToast);
        const loadActivationManualHolds = (showToast = false) => manualHoldReader.load(showToast);

        function loadActiveTaskRecords() {
            const panel = document.querySelector('#logs.active [data-switch-panel]:not([hidden])');
            if (panel?.dataset.switchPanel === 'holds') return loadActivationManualHolds();
            if (panel?.dataset.switchPanel === 'tasks') return loadTaskLogs();
        }
  `);
  source = replaceSection(source, 'async function loadActivationManualHolds(showToast = false)',
    'async function resolveActivationManualHold(id)', '');
  return replaceOne(source, "                showMessage(data.message || '人工审核已解除', 'success');\n                await loadActivationManualHolds(false);",
    "                showMessage(data.message || '人工审核已解除', 'success');\n                manualHoldReader.invalidate();\n                await loadActivationManualHolds(false);");
}

function adaptAdminScript(source, routingScript) {
  source = replaceOne(source,
    'class="session-cell-center" data-label="卡尾号">${escapeHtml(row.card_last4 || \'-\')}</td>',
    'class="session-cell-center session-card-number" data-label="银行卡号">${escapeHtml(row.cardNumber || \'未留存完整卡号\')}</td>');
  source = replaceOne(source, "                    <td><code>${escapeHtml(card.cardLast4 || '****')}</code></td>\n", '');
  source = replaceOne(source, '<td colspan="11" style="text-align:center; color:var(--text-dim); padding:36px 0;">',
    '<td colspan="10" style="text-align:center; color:var(--text-dim); padding:36px 0;">');
  source = replaceOne(source, '`已准备卡片 ····${task.cardLast4 || \'-\'}`', "'支付方式已准备'");
  source = adaptAdminTaskRecords(source);
  source = adaptAdminPagination(source);
  source = replaceSection(source, '        // ─── 第三方代充 API 配置', 'const US_TAX_FREE_STATE_NAMES', `
        async function loadOrbitcardConfig() {
            const status = document.getElementById('orbitcard_config_status');
            const save = document.getElementById('orbitcard_config_save');
            if (!status || !save) return;
            try {
                const res = await authFetch('/api/admin/orbitcard/config');
                const data = await res.json();
                if (!res.ok || !data.success) throw new Error(data.message || '加载 Orbitcard 配置失败');
                const cfg = data.config;
                const toggle = document.getElementById('orbitcard_live_management');
                if (toggle) toggle.checked = cfg.live_management === true;
                const url = document.getElementById('orbitcard_base_url');
                if (url) url.value = cfg.orbitcard_base_url || '';
                for (const [id, saved] of [
                    ['orbitcard_api_key', cfg.orbitcard_api_key_saved],
                    ['orbitcard_api_secret', cfg.orbitcard_api_secret_configured]
                ]) {
                    const input = document.getElementById(id);
                    if (input) {
                        input.value = '';
                        input.placeholder = saved ? '已保存，留空不修改' : '';
                    }
                }
                status.textContent = '';
                save.disabled = false;
            } catch {
                status.textContent = '读取 Orbitcard 配置失败，请刷新后重试。';
            }
        }

        async function saveOrbitcardConfig() {
            const save = document.getElementById('orbitcard_config_save');
            if (!save || save.disabled) return;
            save.disabled = true;
            try {
                const res = await authFetch('/api/admin/orbitcard/config', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        live_management: document.getElementById('orbitcard_live_management')?.checked ?? false,
                        orbitcard_base_url: document.getElementById('orbitcard_base_url')?.value?.trim() || '',
                        orbitcard_api_key: document.getElementById('orbitcard_api_key')?.value?.trim() || '',
                        orbitcard_api_secret: document.getElementById('orbitcard_api_secret')?.value?.trim() || ''
                    })
                });
                const data = await res.json();
                if (!res.ok || !data.success) throw new Error(data.message || '保存 Orbitcard 配置失败');
                showMessage(data.message || 'Orbitcard 配置已保存', 'success');
                await loadOrbitcardConfig();
            } catch (error) {
                showMessage(error.message || '保存 Orbitcard 配置失败', 'error');
            } finally { if (save) save.disabled = false; }
        }
  `);
  source = replaceSection(source, '        async function saveProxyPool() {', '        function applyProxyTestResultToRow', `
        const normalizeRechargeProxyInput = ${normalizeRechargeProxyInput.toString()};
        function autoTemplatizeDynamicProxies(proxies, proxyType) {
            if (proxyType !== 'dynamic_residential' && proxyType !== 'mobile') {
                return { proxies, convertedSessions: 0, dedupedSessions: 0 };
            }
            const next = [];
            const seen = new Set();
            let convertedSessions = 0;
            let dedupedSessions = 0;
            const sessionPattern = /([_-](?:session|sessid|sid)[_-])(?!\{session\})([a-z0-9]{4,})(?=[_-]|[:@]|$)/gi;
            for (const url of proxies) {
                const updated = /\{session\}/i.test(url) ? url : url.replace(sessionPattern, '$1{session}');
                if (updated !== url) convertedSessions++;
                if (seen.has(updated)) dedupedSessions++;
                else {
                    seen.add(updated);
                    next.push(updated);
                }
            }
            return { proxies: next, convertedSessions, dedupedSessions };
        }
        function missingProxySessionCount(proxies, proxyType) {
            if (proxyType !== 'dynamic_residential' && proxyType !== 'mobile') return 0;
            return proxies.filter(url => !/\{session\}/i.test(url)).length;
        }
        function normalizeProxyPoolEditor(input) {
            const batch = normalizeRechargeProxyInput(input.value);
            const proxyType = document.getElementById('proxy_add_type')?.value || '';
            const templated = autoTemplatizeDynamicProxies(batch.proxies, proxyType);
            batch.proxies = templated.proxies;
            batch.duplicates += templated.dedupedSessions;
            input.value = batch.proxies.join('\\n');
            const hint = document.getElementById('proxy_add_hint');
            if (hint) {
                const missingSession = missingProxySessionCount(batch.proxies, proxyType);
                hint.setAttribute('role', 'status');
                if (missingSession > 0) hint.dataset.tone = 'warning';
                else hint.removeAttribute('data-tone');
                hint.textContent = '已识别 ' + batch.proxies.length + ' 条代理，已自动整理格式' +
                    (templated.convertedSessions ? '（已自动将 ' + templated.convertedSessions + ' 条固定会话转为 {session}）' : '') +
                    (batch.duplicates ? '，去重 ' + batch.duplicates + ' 条' : '') + '，请点击保存。' +
                    (missingSession > 0
                        ? ' 注意：其中 ' + missingSession + ' 条未含 {session}，自动代充会跳过（仅可用于手动充值）；如需自动代充请改为 {session}。'
                        : '');
            }
            return batch;
        }
        function previewProxyPoolInput(input) {
            if (!input?.isConnected || !input.value.trim() || input.dataset.saving === 'true') return;
            try { normalizeProxyPoolEditor(input); }
            catch (error) {
                const hint = document.getElementById('proxy_add_hint');
                if (hint) {
                    hint.setAttribute('role', 'alert');
                    hint.removeAttribute('data-tone');
                    hint.textContent = error.message;
                }
            }
        }
        document.addEventListener('paste', event => {
            const input = event.target;
            if (input?.id === 'proxy_add_input') setTimeout(() => previewProxyPoolInput(input), 0);
        });
        document.addEventListener('change', event => {
            if (event.target?.id === 'proxy_add_input') previewProxyPoolInput(event.target);
            if (['proxy_add_country', 'proxy_add_type'].includes(event.target?.id)) {
                event.target.removeAttribute('aria-invalid');
                if (event.target.id === 'proxy_add_type') previewProxyPoolInput(document.getElementById('proxy_add_input'));
            }
        });
        function clearProxyPoolEditor() {
            document.getElementById('proxy_add_input').value = '';
            for (const id of ['proxy_add_country', 'proxy_add_type']) {
                const select = document.getElementById(id);
                select.value = '';
                select.dispatchEvent(new Event('change', { bubbles: true }));
            }
            const hint = document.getElementById('proxy_add_hint');
            if (hint) {
                hint.textContent = '';
                hint.removeAttribute('data-tone');
            }
        }
        async function saveProxyPool() {
            const input = document.getElementById('proxy_add_input');
            const country = document.getElementById('proxy_add_country');
            const type = document.getElementById('proxy_add_type');
            const hint = document.getElementById('proxy_add_hint');
            if (!input || input.dataset.saving === 'true') return;
            const countryCode = country?.value;
            if (!countryCode || country.disabled) {
                const message = country?.disabled ? '请先刷新代理列表，读取国家选项。' : '请选择代理国家。';
                if (hint) { hint.setAttribute('role', 'alert'); hint.textContent = message; }
                country?.setAttribute('aria-invalid', 'true');
                country?.focus();
                return;
            }
            const proxyType = type?.value;
            if (type?.disabled || !Object.hasOwn(rechargeProxyTypeLabels, proxyType)) {
                const message = type?.disabled ? '代理类型暂不可用，请刷新列表后重试。' : '请选择代理类型。';
                if (hint) { hint.setAttribute('role', 'alert'); hint.textContent = message; }
                type?.setAttribute('aria-invalid', 'true');
                type?.focus();
                return;
            }
            let batch;
            try { batch = normalizeProxyPoolEditor(input); }
            catch (error) {
                if (hint) { hint.setAttribute('role', 'alert'); hint.textContent = error.message; }
                showMessage(error.message, 'warning');
                return;
            }
            const submitted = input.value;
            const button = document.querySelector('button[onclick="saveProxyPool()"]');
            input.dataset.saving = 'true';
            if (button) button.disabled = true;
            if (hint) { hint.setAttribute('role', 'status'); hint.textContent = '正在保存 ' + batch.proxies.length + ' 条代理…'; }
            try {
                const res = await authFetch('/api/admin/proxies', {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ proxies: batch.proxies, countryCode, proxyType })
                });
                const data = await res.json();
                if (!res.ok || !data.success) {
                    if (hint) {
                        hint.setAttribute('role', 'alert');
                        hint.textContent = (data.message || '保存失败。') + ' 输入已保留。';
                    }
                    return;
                }
                if (data.proxyType !== proxyType) {
                    if (hint) {
                        hint.setAttribute('role', 'alert');
                        hint.textContent = '代理类型保存未确认，请刷新列表核对。输入已保留。';
                    }
                    await loadProxyPool().catch(() => {});
                    return;
                }
                if (input.value === submitted && country.value === countryCode && type.value === proxyType) clearProxyPoolEditor();
                if (hint) hint.textContent = data.message || '代理已保存';
                showMessage(data.message || '代理已保存', 'success');
                await loadProxyPool().catch(() => {
                    if (hint) hint.textContent = '代理已保存，列表刷新失败，请点击刷新。';
                });
            } catch {
                if (hint) { hint.setAttribute('role', 'alert'); hint.textContent = '保存未完成，输入已保留，请刷新代理列表核对后重试。'; }
                showMessage('保存代理未完成，请核对列表后重试', 'error');
            } finally {
                delete input.dataset.saving;
                if (button?.isConnected) button.disabled = false;
            }
        }
  `);
  source = replaceSection(source, 'const TOKEN_KEY', 'const BUSINESS_PAGES', '');
  source = replaceOne(source,
    "const pageRows = paginateAdminRows(tbody, 'proxy_pool', proxyPoolList);",
    "const filteredProxyRows = typeof getFilteredProxyPoolList === 'function' ? getFilteredProxyPoolList() : proxyPoolList;\n            const activeProxyCount = proxyPoolList.filter((item) => item.is_active).length;\n            const proxySummaryExtra = filteredProxyRows.length !== proxyPoolList.length\n                ? `总计 ${proxyPoolList.length} 条，启用 ${activeProxyCount} 条`\n                : `启用 ${activeProxyCount} 条`;\n            const pageRows = paginateAdminRows(tbody, 'proxy_pool', filteredProxyRows, { summaryExtra: proxySummaryExtra });");
  source = replaceOne(source,
    '<td id="proxy_ip_${item.id}">${ipCell}</td>',
    '<td id="proxy_country_${item.id}" class="proxy-country-cell"></td>\n' +
      '                        <td id="proxy_type_${item.id}" class="proxy-type-cell"></td>\n' +
      '                        <td id="proxy_ip_${item.id}" class="proxy-exit-cell">${ipCell}</td>');
  source = replaceOne(source,
    '                    <tr id="proxy_row_${item.id}">',
    '                    <tr id="proxy_row_${item.id}">\n' +
      '                        <td class="proxy-select-cell" style="text-align:center;">\n' +
      '                            <input type="checkbox" class="proxy-row-checkbox" data-proxy-select="${item.id}" aria-label="选择代理 ${item.id}" ${typeof isProxySelected === \'function\' && isProxySelected(item.id) ? \'checked\' : \'\'} onchange="toggleProxySelection(${item.id}, this.checked)">\n' +
      '                        </td>');
  source = replaceOne(source, 'colspan="7">暂无代理，请在上方粘贴 URL 后点击「保存到代理池」',
    'colspan="10">暂无代理，请选择国家和类型并录入代理');
  source = replaceOne(source,
    "                if (summary) summary.textContent = '共 0 条，启用 0 条';\n                return;",
    "                if (summary) summary.textContent = '共 0 条，启用 0 条';\n                if (typeof syncProxyPoolSelectionUI === 'function') syncProxyPoolSelectionUI([]);\n                return;");
  source = replaceOne(source,
    '            const activeCount = proxyPoolList.filter((item) => item.is_active).length;\n            tbody.innerHTML = pageRows.map((item) => {',
    '            const activeCount = proxyPoolList.filter((item) => item.is_active).length;\n' +
      '            if (!filteredProxyRows.length) {\n' +
      '                tbody.innerHTML = \'<tr><td colspan="10">没有匹配的代理，请调整搜索关键词</td></tr>\';\n' +
      '                if (summary) summary.textContent = `匹配 0 条（共 ${proxyPoolList.length} 条，启用 ${activeCount} 条）`;\n' +
      '                if (typeof syncProxyPoolSelectionUI === \'function\') syncProxyPoolSelectionUI([]);\n' +
      '                return;\n' +
      '            }\n' +
      '            tbody.innerHTML = pageRows.map((item) => {');
  source = replaceOne(source,
    '            if (summary) {\n                summary.textContent = `共 ${proxyPoolList.length} 条，启用 ${activeCount} 条`;\n            }',
    '            if (summary) {\n' +
      '                summary.textContent = filteredProxyRows.length !== proxyPoolList.length\n' +
      '                    ? `匹配 ${filteredProxyRows.length} 条（共 ${proxyPoolList.length} 条，启用 ${activeCount} 条）`\n' +
      '                    : `共 ${proxyPoolList.length} 条，启用 ${activeCount} 条`;\n' +
      '            }\n' +
      '            if (typeof syncProxyPoolSelectionUI === \'function\') syncProxyPoolSelectionUI(pageRows);');
  source = replaceSection(source, 'function getAdminToken()', 'function formatDurationText(', '');
  source = replaceSection(
    source,
    'function redirectToLogin()',
    'async function loadAdminSecurityStatus()',
    `
        const hostModule = window.frameElement?.closest('[data-recharge-module]')?.dataset.rechargeModule;
        const hostedProxyPool = hostModule === 'proxies';
        const hostedManagementView = hostedProxyPool || hostModule === 'cdks' ? hostModule : null;
        ${fetchWithAccountSecurity.toString()}
        async function authFetch(url, options = {}) {
            const response = await fetchWithAccountSecurity(url, options);
            if (hostedManagementView && response.status === 403 && (!options.method || options.method === 'GET')) {
                window.idRechargeReport(hostedProxyPool ? 'proxy-access-denied' : 'management-access-denied');
            }
            return response;
        }
  `
  );
  source = replaceOne(source,
    '                            <button type="button" class="btn-delete" title="删除此任务记录" data-delete-task="${escapeHtml(l.id)}"><i data-lucide="trash-2"></i></button>\n', '');
  source = replaceOne(source,
    '                            <button type="button" class="btn-delete" title="删除此任务记录" data-delete-task="${jobKey}">\n' +
      '                                <i data-lucide="trash-2"></i>\n' +
      '                            </button>\n', '');
  source = replaceOne(source,
    `            const deleteBtn = event.target.closest('[data-delete-task]');
            if (deleteBtn) {
                event.preventDefault();
                deleteAdminTaskLog(deleteBtn.getAttribute('data-delete-task') || '');
                return;
            }
`, '');
  source = replaceSection(source,
    '\n        async function deleteAdminTaskLog(jobKey)', 'let cdkPlanTypeFilter = ', '');
  source = replaceOne(source,
    `                const data = await res.json();
                if (!res.ok || !data.success) throw new Error(data.message || '解除失败');`,
    `                const data = await res.json().catch(() => null);
                if (!res.ok || !data?.success) throw new Error(data?.message || data?.error || '解除失败');`);
  source = replaceOne(source,
    "throw new Error(data.message || '加载 Session 失败');",
    "throw new Error(data.error || data.message || '加载 Session 失败');");
  source = replaceOne(source,
    '                    await loadCdkList();\n                } catch (cdkError)',
    "                    if (document.getElementById('cdks')?.classList.contains('active')) await loadCdkList();\n                } catch (cdkError)");
  source = replaceOne(source, "if (pId === 'cdks') {", "if (pId === 'cdks' && hostedManagementView !== 'cdks') {");
  source = replaceOne(source, 'async function loadData(isInitial = false) {',
    "async function loadData(isInitial = false) {\n            if (hostedManagementView === 'cdks') return loadCdkList();");
  source = replaceOne(source, "async function loadCdkList() {\n            const cdkRes = await authFetch('/api/admin/cdks');",
    `let cdkReadVersion = 0;
        let cdkListLoaded = false;
        async function loadCdkList(signal) {
            const version = ++cdkReadVersion;
            const cdkRes = await authFetch('/api/admin/cdks', { signal, cache: 'no-store' });`);
  source = replaceOne(source, 'throw new Error(cdkData?.message || `加载 CDK 失败（${cdkRes.status}）`);',
    'throw Object.assign(new Error(cdkData?.message || `加载 CDK 失败（${cdkRes.status}）`), { status: cdkRes.status });');
  source = replaceOne(source, '            cdkPool = Array.isArray(cdkData)',
    '            if (version !== cdkReadVersion || signal?.aborted) return;\n            cdkListLoaded = true;\n            cdkPool = Array.isArray(cdkData)');
  source = replaceOne(source, "            renderPagination('cdk_pagination', 'cdk', pageData.total);",
    `            if (cdkListLoaded && !pageData.total) {
                const cell = tbody.insertRow().insertCell();
                cell.colSpan = 8;
                cell.textContent = cdkPool.length ? '没有符合条件的激活码' : '暂无激活码';
            }
            renderPagination('cdk_pagination', 'cdk', pageData.total);`);
  source = replaceSection(
    source,
    'async function ensureAdminSession()',
    'async function reloadSystemConfigFromServer()',
    `
        async function ensureAdminSession() {
            const response = await authFetch('/api/admin/session');
            if (!response.ok) throw new Error('无法核对充值权限');
            return response.json();
        }
  `
  );
  source = replaceSection(
    source,
    'async function bootAdmin()',
    "document.getElementById('maintenance_mode')?.addEventListener",
    `
        async function bootAdmin() {
            if (window.idRechargeTaskLog) {
                await openTaskLogModal(window.idRechargeTaskLog);
                return;
            }
            try {
                await ensureAdminSession();
                if (hostedManagementView) {
                    window.idRechargeSelect(hostedManagementView);
                    if (hostedManagementView === 'cdks') await loadCdkList();
                    lucide.createIcons();
                    window.idRechargeReport('ready');
                    return;
                }
                if (document.documentElement.hasAttribute('data-recharge-telegram')) {
                    const statusUrl = new URL('api/local/system-monitoring?tab=legacy', location.origin);
                    const status = await authFetch(statusUrl, { cache: 'no-store' });
                    if (!status.ok) throw new Error('无法核对代充通知状态');
                    if ((await status.json()).phase !== 'native') {
                        window.idRechargeReport('telegram-locked');
                        return;
                    }
                    await reloadSystemConfigFromServer();
                    lucide.createIcons();
                    window.idRechargeReport('ready');
                    return;
                }
                if (hostedCardPool) {
                    window.idRechargeSelect('cards');
                    return;
                }
                await loadData(true);
                await loadRegionConfig();
                await loadOrbitcardConfig();
                if (adminDataRefreshTimer) clearInterval(adminDataRefreshTimer);
                adminDataRefreshTimer = setInterval(() => {
                    if (!document.hidden && window.idRechargeVisible !== false && !adminDataRefreshPaused) {
                        void loadData(false);
                        void loadActiveTaskRecords();
                    }
                }, 3000);
                updateAdminDataRefreshButton();
                lucide.createIcons();
                window.idRechargeSelect(new URLSearchParams(location.search).get('view'));
                window.idRechargeReport('ready');
            } catch (error) {
                console.error('Admin boot failed', error);
                window.idRechargeReport('unavailable');
            }
        }
  `
  );
  source = replaceOne(
    source,
    "                openTaskLogModal(viewTaskLogBtn.getAttribute('data-view-task-log') || '');",
    "                const jobKey = viewTaskLogBtn.dataset.viewTaskLog;\n" +
      '                if (!window.idRechargeOpenTaskLog(jobKey)) openTaskLogModal(jobKey);'
  );
  source = replaceOne(
    source,
    '        function formatTaskDetailLog(task, runtimeEntries) {',
    String.raw`        function formatTaskDetailLog(task, runtimeEntries) {
            const terminalFailure = ['failed', 'manual'].includes(String(task.status || '').toLowerCase());
            if (terminalFailure && /^[A-Za-z0-9_-]{1,128}$/.test(task.jobKey || '')) {
                const lastAttempt = String(task.rawOutput || '')
                    .split(/^===== ATTEMPT \d+(?: \| CARD \d{4})? =====\r?$/m).at(-1);
                const submit = /^\[Stripe\] ✅ 已点击提交按钮 \([^\r\n]+\)\r?$/m.exec(lastAttempt);
                const billingError = /^❌ \[运行时错误\]: MySQL 执行失败: Data too long for column ['"]error_message['"] at row \d+\r?$/mi.exec(lastAttempt);
                if (submit && billingError && submit.index < billingError.index) {
                    return '<p class="task-log-step-detail">任务编号：' + escapeHtml(task.jobKey) + '</p>' +
                        '<p class="task-log-step-title">已点击付款，失败记录保存异常；付款结果待核实</p>';
                }
            }`
  );
  source = replaceOne(source, '                loadAdminSecurityStatus().catch(() => { });', '');
  source = adaptAdminRuntimeLogs(source);
  source = adaptHostedCardPool(source);
  source = replaceOne(source, 'uptimeTickTimer = setInterval(renderUptimeTick, 1000);',
    'uptimeTickTimer = setInterval(() => { if (!document.hidden && window.idRechargeVisible !== false) renderUptimeTick(); }, 1000);');
  // The host must keep the last working iframe when its replacement cannot load.
  source = replaceOne(
    source,
    "                const res = await authFetch('/api/admin/data');\n                const data = await res.json();\n                document.getElementById('stat_cpu_percent')",
    "                const res = await authFetch('/api/admin/data');\n                if (!res.ok) throw new Error('无法载入代充工作区');\n                const data = await res.json();\n                document.getElementById('stat_cpu_percent')"
  );
  source = replaceOne(
    source,
    "                console.error('Failed to load data', error);",
    "                if (isInitial) throw error;\n                console.error('Failed to load data', error);"
  );
  // Imported CDKs can contain quote characters. Keep them as data in the same-origin UI.
  for (const [anchor, replacement] of [
    [
      "                const status = typeof cdk === 'string' ? 'unused' : (cdk.status || 'unused');",
      "                const codeArg = escapeHtml(JSON.stringify(code));\n                const status = typeof cdk === 'string' ? 'unused' : (cdk.status || 'unused');"
    ],
    [
      "toggleSelection('cdk', '${code}', this.checked)",
      "toggleSelection('cdk', ${codeArg}, this.checked)"
    ],
    ["copyCDK('${code}')", 'copyCDK(${codeArg})'],
    ['<code>${code}</code>', '<code>${escapeHtml(code)}</code>'],
    ["deleteCDK('${code}')", 'deleteCDK(${codeArg})'],
    [
      "                    <td>${usedAt || '-'}</td>",
      "                    <td>${escapeHtml(usedAt || '-')}</td>"
    ]
  ])
    source = replaceOne(source, anchor, replacement);
  source = replaceOne(
    source,
    '        async function loadCardPoolList() {',
    '        async function loadCardPoolList() {\n' +
      "            if (document.getElementById('cards')?.classList.contains('active')) " +
      'void rechargeCardTypes.refresh();'
  );
  source = replaceOne(
    source,
    '                cardPoolList = Array.isArray(data.cards) ? data.cards : (Array.isArray(data) ? data : []);\n                renderCardPoolTable();',
    `                const rows = Array.isArray(data.cards) ? data.cards : (Array.isArray(data) ? data : null);
                if (!res.ok || !rows) throw new Error('卡池读取失败');
                if (!rechargeCardPlans.accept(data.planPolicy, rows)) return cardPoolList;
                cardPoolList = rows;
                renderCardPoolTable();
                paintRechargeCardTypes();
                return rows;`
  );
  source = replaceOne(
    source,
    "            const btn = document.getElementById('card_pool_import_btn');\n            const text = (textarea.value || '').trim();",
    `            const btn = document.getElementById('card_pool_import_btn');
            const typeId = document.getElementById('card_pool_import_type').value;
            const planRequest = rechargeCardPlans.importRequest();
            if (btn.disabled || !typeId || !planRequest) return;
            const submitted = textarea.value;
            const text = submitted.trim();`
  );
  source = replaceSection(
    source,
    '            // Parse pipe-delimited format: number|expiry|CVC|holder',
    '            btn.disabled = true;\n            btn.innerHTML',
    `            const preview = reviewCardImport(submitted);
            const parsed = preview.filter(row => row.card);
            const cards = parsed.map(row => row.card);
            const parseErrors = preview.filter(row => !row.card);
            if (!cards.length) {
                resultEl.textContent = '第 ' + parseErrors.map(row => row.line).join('、') +
                    ' 行格式错误（需至少 3 个字段，用 | 分隔）';
                resultEl.style.color = 'var(--error)';
                return;
            }
`
  );
  source = replaceOne(source, '（需至少 3 个字段，用 | 分隔）', '（请填写卡号、有效期和 CVC，用空格或竖线分隔）');
  source = replaceOne(
    source,
    "            lucide.createIcons();\n\n            try {\n                const res = await authFetch('/api/admin/cards/import', {",
    `            lucide.createIcons();
            btn.dataset.saving = 'true';
            paintRechargeCardTypes();

            try {
                const res = await authFetch('/api/admin/cards/import', {`
  );
  source = replaceOne(source, '                    body: JSON.stringify({ cards })',
    '                    body: JSON.stringify({ cards, ...planRequest })');
  source = replaceOne(source, '                    cardPoolList = cardPoolList.filter((c) => c.id !== cardId);',
    '                    cardPoolList = cardPoolList.filter((c) => c.id !== cardId);\n' +
    '                    rechargeCardPlans.remove(cardId);');
  source = replaceSection(
    source,
    '                if (res.ok) {\n                    const imported = data.imported || 0;',
    '        // ============ End Card Pool Management ============',
    `                if ([400, 409].includes(res.status) && data.success === false) {
                    resultEl.textContent = data.message || data.error || '卡池导入未受理';
                    resultEl.style.color = 'var(--error)';
                    if (res.status === 409) await loadCardPoolList();
                    return;
                }
                if (!res.ok || !rechargeCardPlans.confirmedImport(data, planRequest))
                    throw new Error('卡池导入回执待核对');
                const numbers = rechargeCardTypes.acceptedNumbers(cards, data);
                const retained = new Set([...parseErrors.map(row => row.line), ...data.failures.map(item => parsed[item.index].line)]);
                const failedLines = [...retained].sort((a, b) => a - b);
                const unchanged = textarea.value === submitted;
                if (unchanged) {
                    textarea.value = preview.filter(row => retained.has(row.line)).map(row => row.source).join('\\n');
                    reviewCardImport(textarea.value);
                }
                const result = await finishRechargeCardImport(numbers, typeId);
                resultEl.textContent = '导入 ' + data.imported + ' 张，跳过重复 ' + data.skipped +
                    ' 张，失败 ' + (data.failed + parseErrors.length) + ' 张；已设置允许套餐 ' +
                    data.assignedPlans + ' 张' + result +
                    (failedLines.length ? '；第 ' + failedLines.join('、') + ' 行失败' +
                        (unchanged ? '，已保留待修' : '，已保留当前输入，请核对') : '');
                resultEl.style.color = 'var(--text-dim)';
            } catch {
                resultEl.textContent = '导入回执待核对，请先刷新卡池查看。';
                resultEl.style.color = 'var(--error)';
            } finally {
                delete btn.dataset.saving;
                btn.innerHTML = '<i data-lucide="check-check"></i> 解析并导入';
                paintRechargeCardTypes();
                lucide.createIcons();
                window.idRechargeApplyCardChanges?.();
            }
        }
`
  );
  source = replaceOne(
    source,
    `        function toggleCardPoolImportBox() {
            const box = document.getElementById('card_pool_import_box');
            box.classList.toggle('active');
        }`,
    `        let cardImportDrawerReturnFocus = null;
        function handleCardImportDrawerKeydown(event) {
            if (event.key !== 'Escape') return;
            const box = document.getElementById('card_pool_import_box');
            if (!box || !box.classList.contains('active')) return;
            const openHelp = box.querySelector('details.title-help[open]');
            if (openHelp) {
                openHelp.open = false;
                event.preventDefault();
                event.stopImmediatePropagation();
                return;
            }
            event.preventDefault();
            closeCardPoolImportDrawer();
        }
        function openCardPoolImportDrawer(triggerEl) {
            const box = document.getElementById('card_pool_import_box');
            const backdrop = document.getElementById('card_pool_import_backdrop');
            if (!box) return;
            if (typeof closeCardReuseLimitsDrawer === 'function') closeCardReuseLimitsDrawer();
            cardImportDrawerReturnFocus = triggerEl instanceof HTMLElement ? triggerEl : document.activeElement;
            box.classList.add('active');
            box.setAttribute('aria-hidden', 'false');
            if (backdrop) backdrop.hidden = false;
            document.addEventListener('keydown', handleCardImportDrawerKeydown, true);
            lucide.createIcons();
            window.idRechargeReport?.('resize');
        }
        function closeCardPoolImportDrawer() {
            const box = document.getElementById('card_pool_import_box');
            const backdrop = document.getElementById('card_pool_import_backdrop');
            document.removeEventListener('keydown', handleCardImportDrawerKeydown, true);
            if (box) {
                for (const help of box.querySelectorAll('details[open]')) help.open = false;
                box.classList.remove('active');
                box.setAttribute('aria-hidden', 'true');
            }
            if (backdrop) backdrop.hidden = true;
            if (cardImportDrawerReturnFocus && typeof cardImportDrawerReturnFocus.focus === 'function' && cardImportDrawerReturnFocus.isConnected) {
                cardImportDrawerReturnFocus.focus();
            }
            cardImportDrawerReturnFocus = null;
            window.idRechargeReport?.('resize');
        }
        function toggleCardPoolImportBox(triggerEl) {
            const box = document.getElementById('card_pool_import_box');
            if (!box) return;
            if (box.classList.contains('active')) closeCardPoolImportDrawer();
            else openCardPoolImportDrawer(triggerEl);
        }`
  );
  source = replaceOne(
    source,
    `            if (cardPoolList.length === 0) {
                tbody.innerHTML = '<tr><td colspan="10" style="text-align:center; color: var(--text-dim); padding: 40px 0;">暂无卡片，请使用批量导入添加</td></tr>';
                lucide.createIcons();
                return;
            }`,
    `            if (filteredCardRows.length === 0) {
                const emptyText = cardPoolList.length === 0
                    ? '暂无卡片，请使用批量导入添加'
                    : '当前「' + (rechargeCardPlans?.tabLabel?.() || '') + '」分类暂无银行卡';
                tbody.innerHTML = '<tr><td colspan="12" style="text-align:center; color: var(--text-dim); padding: 40px 0;">' + escapeHtml(emptyText) + '</td></tr>';
                paintRechargeCardTypes();
                rechargeCardPlans.syncSelectAll(filteredCardRows);
                rechargeCardPlans.paint();
                lucide.createIcons();
                return;
            }`
  );
  source = replaceOne(
    source,
    "const cardNumber = escapeHtml(card.card_number || card.last4 || '****');",
    "const cardKey = rechargeCardTypes.cardKey(card.id);\n" +
      "                const cardNumber = escapeHtml(card.card_number || '未留存完整卡号');"
  );
  source = replaceOne(
    source,
    '<td><code>${cardNumber}</code></td>',
    '<td><code>${cardNumber}</code></td>\n' +
      '                    <td data-recharge-card-type="${cardKey}"></td>\n' +
      '                    <td>${rechargeCardPlans.cell(card)}</td>'
  );
  source = replaceOne(
    source,
    '<td style="text-align:center">${usageCount}</td>',
    '<td style="text-align:center">${rechargeCardPlans.usageCell(card)}</td>'
  );
  source = replaceSection(
    source,
    '        function getCardStatusBadge(card) {',
    '        function formatTimeShort(ts) {',
    `        function getCardStatusBadge(card) {
            const category = rechargeCardPlans.classifyCard(card);
            if (category === 'retired') {
                return '<span class="status-badge status-failed">已报废</span>';
            }
            if (category === 'exhausted') {
                return '<span class="status-badge status-exhausted">已用满</span>';
            }
            if (category === 'disabled') {
                return '<div class="card-status-cell"><span class="status-badge status-disabled">已关闭</span>' + renderCardToggleEnableButton(card) + '</div>';
            }
            const badge = rechargeCardPlans.isCardCooldown(card)
                ? '<span class="status-badge status-warning">冷却中</span>'
                : '<span class="status-badge status-success">可使用</span>';
            return '<div class="card-status-cell">' + badge + renderCardToggleEnableButton(card) + '</div>';
        }
`
  );
  const deleteCardButton = '<button class="btn-delete" onclick="deleteCardPoolItem(${card.id})" title="删除">\n' +
    '                            <i data-lucide="trash-2"></i>\n                        </button>';
  source = replaceOne(
    source,
    deleteCardButton,
    '<div class="table-action-group">${renderRechargeCardTypeEdit(cardKey)}' + deleteCardButton + '</div>'
  );
  source = replaceOne(
    source,
    "            }).join('');\n            lucide.createIcons();\n        }\n\n        function getCardStatusBadge(card)",
    "            }).join('');\n            paintRechargeCardTypes();\n            rechargeCardPlans.syncSelectAll(filteredCardRows);\n            rechargeCardPlans.paint();\n            lucide.createIcons();\n        }\n\n        function getCardStatusBadge(card)"
  );
  source = replaceSection(
    source,
    '        async function loadAddressList(region) {',
    '        function clearAddressFormErrors() {',
    `        let addressActiveTab = 'all';
        const selectedAddressIds = new Set();
        let addressAutoReplenishState = { enabled: true, minUnused: 10, replenishCount: 20, supported: true };
        let addressFormDrawerReturnFocus = null;
        let addressBatchBusy = false;

        function getFilteredAddressList() {
            if (addressActiveTab === 'unused') return regionAddressList.filter((a) => Number(a.is_bound) !== 1);
            if (addressActiveTab === 'used') return regionAddressList.filter((a) => Number(a.is_bound) === 1);
            return regionAddressList;
        }

        function setAddressFilterTab(nextTab) {
            if (!['all', 'unused', 'used'].includes(nextTab) || nextTab === addressActiveTab) return;
            addressActiveTab = nextTab;
            paginationState.address.page = 1;
            renderAddressTable();
        }

        function paintAddressAutoReplenishState() {
            const btn = document.getElementById('address_auto_replenish_btn');
            const nowBtn = document.getElementById('address_replenish_now_btn');
            if (btn) {
                const enabled = addressAutoReplenishState.enabled !== false;
                const minUnused = addressAutoReplenishState.minUnused || 10;
                const replenishCount = addressAutoReplenishState.replenishCount || 20;
                btn.setAttribute('aria-pressed', String(enabled));
                btn.classList.toggle('is-active', enabled);
                btn.disabled = addressBatchBusy || addressAutoReplenishState.supported === false;
                btn.textContent = enabled
                    ? '自动补池：开（<' + minUnused + ' 补 ' + replenishCount + '）'
                    : '自动补池：已关闭';
            }
            if (nowBtn) {
                const replenishCount = addressAutoReplenishState.replenishCount || 20;
                nowBtn.disabled = addressBatchBusy;
                nowBtn.textContent = '补齐 ' + replenishCount + ' 条';
            }
        }

        async function loadAddressAutoReplenish() {
            try {
                const res = await authFetch('/api/admin/addresses/auto-replenish');
                if (!res.ok) return;
                const data = await res.json().catch(() => null);
                if (data?.success) {
                    addressAutoReplenishState = {
                        enabled: data.enabled !== false,
                        minUnused: Number(data.minUnused) || 10,
                        replenishCount: Number(data.replenishCount) || 20,
                        supported: data.supported !== false
                    };
                    paintAddressAutoReplenishState();
                }
            } catch { /* Offline or mock environments keep default display. */ }
        }

        async function toggleAddressAutoReplenish() {
            if (addressBatchBusy) return;
            const nextEnabled = !(addressAutoReplenishState.enabled !== false);
            addressBatchBusy = true;
            paintAddressAutoReplenishState();
            try {
                const res = await authFetch('/api/admin/addresses/auto-replenish', {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        enabled: nextEnabled,
                        minUnused: addressAutoReplenishState.minUnused || 10,
                        replenishCount: addressAutoReplenishState.replenishCount || 20
                    })
                });
                const data = await res.json().catch(() => null);
                if (!res.ok || !data?.success) {
                    throw new Error(data?.message || data?.error || '更新自动补池设置失败');
                }
                addressAutoReplenishState = {
                    enabled: data.enabled !== false,
                    minUnused: Number(data.minUnused) || 10,
                    replenishCount: Number(data.replenishCount) || 20,
                    supported: data.supported !== false
                };
                showMessage(nextEnabled ? '已开启免税地址自动补池（未使用不足 ' + addressAutoReplenishState.minUnused + ' 条时自动补 ' + addressAutoReplenishState.replenishCount + ' 条）' : '已关闭免税地址自动补池（结账池空仍会自动兜底生成）', 'success');
                if (nextEnabled) {
                    const unusedCount = regionAddressList.filter((a) => Number(a.is_bound) !== 1).length;
                    if (unusedCount < addressAutoReplenishState.minUnused) {
                        await triggerAddressReplenishNow(false);
                    }
                }
            } catch (e) {
                showMessage(e.message || '更新自动补池设置失败', 'error');
            } finally {
                addressBatchBusy = false;
                paintAddressAutoReplenishState();
            }
        }

        async function triggerAddressReplenishNow(showBusyToast = true) {
            if (addressBatchBusy && showBusyToast) return;
            const prevBusy = addressBatchBusy;
            addressBatchBusy = true;
            paintAddressAutoReplenishState();
            try {
                const count = addressAutoReplenishState.replenishCount || 20;
                let res = await authFetch('/api/admin/addresses/auto-replenish/check', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ force: true })
                });
                let data = await res.json().catch(() => null);
                if (!res.ok && res.status === 404) {
                    res = await authFetch('/api/admin/addresses/generate-random-us', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ count })
                    });
                    data = await res.json().catch(() => null);
                }
                if (!res.ok || !data?.success) {
                    throw new Error(data?.message || data?.error || '补充地址失败');
                }
                const added = Number(data.added ?? data.count ?? 0);
                if (showBusyToast || added > 0) {
                    showMessage(added > 0 ? '已自动补充 ' + added + ' 条美国免税地址' : '当前未使用地址已充足', 'success');
                }
                await loadAddressList('US');
            } catch (e) {
                if (showBusyToast) showMessage(e.message || '补充地址失败', 'error');
            } finally {
                addressBatchBusy = prevBusy;
                paintAddressAutoReplenishState();
            }
        }

        function paintAddressSummaryAndSelection(filteredRows) {
            const allCount = regionAddressList.length;
            const usedCount = regionAddressList.filter((a) => Number(a.is_bound) === 1).length;
            const unusedCount = allCount - usedCount;
            const existingIds = new Set(regionAddressList.map((a) => Number(a.id)));
            for (const id of [...selectedAddressIds]) {
                if (!existingIds.has(id)) selectedAddressIds.delete(id);
            }
            const counts = { all: allCount, unused: unusedCount, used: usedCount };
            const tabs = document.getElementById('address_status_tabs');
            if (tabs) {
                for (const btn of tabs.querySelectorAll('[data-address-tab]')) {
                    const key = btn.dataset.addressTab;
                    const active = key === addressActiveTab;
                    btn.classList.toggle('is-active', active);
                    btn.setAttribute('aria-selected', String(active));
                    const badge = btn.querySelector('[data-address-tab-count]');
                    if (badge) badge.textContent = String(counts[key] ?? 0);
                }
            }
            const clearUsedBtn = document.getElementById('address_clear_used_btn');
            if (clearUsedBtn) {
                clearUsedBtn.disabled = addressBatchBusy || usedCount === 0;
                clearUsedBtn.textContent = usedCount > 0 ? '一键清空已使用 (' + usedCount + ')' : '一键清空已使用';
            }
            const clearUnusedBtn = document.getElementById('address_clear_unused_btn');
            if (clearUnusedBtn) {
                clearUnusedBtn.disabled = addressBatchBusy || unusedCount === 0;
                clearUnusedBtn.textContent = unusedCount > 0 ? '清空未使用 (' + unusedCount + ')' : '清空未使用';
            }
            const batchDelBtn = document.getElementById('address_batch_delete_btn');
            if (batchDelBtn) {
                batchDelBtn.hidden = selectedAddressIds.size === 0;
                batchDelBtn.disabled = addressBatchBusy || selectedAddressIds.size === 0;
                batchDelBtn.textContent = '删除所选 ' + selectedAddressIds.size + ' 条';
            }
            const selectAll = document.getElementById('address_select_all');
            if (selectAll) {
                const list = Array.isArray(filteredRows) ? filteredRows : getFilteredAddressList();
                const ids = list.map((a) => Number(a.id)).filter((id) => Number.isSafeInteger(id) && id > 0);
                if (!ids.length) {
                    selectAll.checked = false;
                    selectAll.indeterminate = false;
                    selectAll.disabled = true;
                } else {
                    selectAll.disabled = addressBatchBusy;
                    const checked = ids.filter((id) => selectedAddressIds.has(id)).length;
                    selectAll.checked = checked === ids.length;
                    selectAll.indeterminate = checked > 0 && checked < ids.length;
                }
            }
            paintAddressAutoReplenishState();
        }

        async function clearUsedAddresses() {
            const usedCount = regionAddressList.filter((a) => Number(a.is_bound) === 1).length;
            if (usedCount === 0) {
                showMessage('当前没有可清空的已使用地址', 'warning');
                return;
            }
            const ok = await showAdminConfirm(
                '将一键清空 ' + usedCount + ' 条已使用（已绑定）地址，未使用地址会保留。历史卡池记录不受影响，继续？',
                '一键清空已使用地址'
            );
            if (!ok) return;
            addressBatchBusy = true;
            paintAddressSummaryAndSelection();
            try {
                const res = await authFetch('/api/admin/addresses/batch-delete', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ scope: 'bound', region: 'US' })
                });
                const data = await res.json().catch(() => null);
                if (!res.ok || !data?.success) {
                    throw new Error(data?.message || data?.error || '清空已使用地址失败');
                }
                showMessage('已清空 ' + (data.deleted || 0) + ' 条已使用地址', 'success');
                await loadAddressList('US');
            } catch (e) {
                showMessage(e.message || '清空已使用地址失败', 'error');
            } finally {
                addressBatchBusy = false;
                paintAddressSummaryAndSelection();
            }
        }

        async function batchDeleteSelectedAddresses() {
            const ids = [...selectedAddressIds];
            if (!ids.length) return;
            if (ids.length > 500) {
                showMessage('单次最多批量删除 500 条地址，请分批勾选。', 'error');
                return;
            }
            const ok = await showAdminConfirm(
                '确定批量删除所选的 ' + ids.length + ' 条免税地址吗？删除后不可恢复。',
                '批量删除免税地址'
            );
            if (!ok) return;
            addressBatchBusy = true;
            paintAddressSummaryAndSelection();
            try {
                const res = await authFetch('/api/admin/addresses/batch-delete', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ ids, region: 'US' })
                });
                const data = await res.json().catch(() => null);
                if (!res.ok || !data?.success) {
                    throw new Error(data?.message || data?.error || '批量删除地址失败');
                }
                for (const id of ids) selectedAddressIds.delete(id);
                showMessage('已删除 ' + (data.deleted || 0) + ' 条免税地址', 'success');
                await loadAddressList('US');
            } catch (e) {
                showMessage(e.message || '批量删除地址失败', 'error');
            } finally {
                addressBatchBusy = false;
                paintAddressSummaryAndSelection();
            }
        }

        function handleAddressDrawerKeydown(event) {
            if (event.key !== 'Escape') return;
            const box = document.getElementById('address_form_box');
            if (!box || !box.classList.contains('active')) return;
            event.preventDefault();
            hideAddressForm();
        }

        async function loadAddressList(region) {
            try {
                const res = await authFetch('/api/admin/addresses?region=' + encodeURIComponent(region));
                const data = await res.json();
                if (data.success) {
                    regionAddressList = data.addresses || [];
                } else {
                    regionAddressList = [];
                }
            } catch (e) {
                regionAddressList = [];
            }
            renderAddressTable();
            void loadAddressAutoReplenish();
        }

        function renderAddressTable() {
            const tbody = document.getElementById('address_list_body');
            const hint = document.getElementById('address_empty_hint');
            if (!tbody) return;
            const filteredAddressRows = getFilteredAddressList();
            const pageRows = paginateAdminRows(tbody, 'address', filteredAddressRows);
            paintAddressSummaryAndSelection(filteredAddressRows);
            if (filteredAddressRows.length === 0) {
                tbody.innerHTML = '';
                if (hint) {
                    hint.textContent = regionAddressList.length === 0
                        ? '地址池为空，请点击「批量生成」或「手动新增」（结账时系统也会自动即时兜底生成）。'
                        : '当前「' + (addressActiveTab === 'used' ? '已使用' : '未使用') + '」分类暂无免税地址。';
                    hint.style.display = 'block';
                }
                lucide.createIcons();
                return;
            }
            if (hint) hint.style.display = 'none';
            tbody.innerHTML = pageRows.map((addr) => {
                const id = Number(addr.id);
                const isBound = Number(addr.is_bound) === 1;
                const checked = selectedAddressIds.has(id) ? ' checked' : '';
                const usedMetaParts = [];
                if (addr.bound_card_id) usedMetaParts.push('卡 #' + escapeHtml(String(addr.bound_card_id)));
                if (addr.bound_at) usedMetaParts.push(escapeHtml(formatTimeShort(addr.bound_at)));
                const usedMeta = isBound && usedMetaParts.length
                    ? '<div class="address-used-meta">' + usedMetaParts.join(' · ') + '</div>' : '';
                const statusBadge = isBound
                    ? '<div class="address-status-cell"><span class="status-badge status-used">已使用</span>' + usedMeta + '</div>'
                    : '<span class="status-badge status-success">未使用</span>';
                const editBtn = isBound
                    ? '<button class="btn-delete" disabled style="opacity:0.4;cursor:not-allowed;" title="已使用地址不可编辑"><i data-lucide="pencil"></i></button>'
                    : '<button class="btn-delete" style="background: rgba(37, 99, 235, 0.1); color: var(--primary); border-color: #bfdbfe;" onclick="editAddress(' + id + ')" title="编辑"><i data-lucide="pencil"></i></button>';
                const deleteBtn = '<button class="btn-delete" onclick="deleteAddress(' + id + ')" title="' + (isBound ? '删除归档此已使用地址' : '删除') + '"><i data-lucide="trash-2"></i></button>';
                return '<tr>' +
                    '<td><label class="address-row-select"><input type="checkbox" data-address-select value="' + id + '"' + checked + ' aria-label="选择地址 ' + escapeHtml(addr.line1) + '"><span>' + escapeHtml(addr.line1) + '</span></label></td>' +
                    '<td>' + escapeHtml(addr.city) + '</td>' +
                    '<td>' + escapeHtml(addr.state) + '</td>' +
                    '<td>' + escapeHtml(addr.postal_code) + '</td>' +
                    '<td>' + escapeHtml(addr.country) + '</td>' +
                    '<td style="text-align:center">' + statusBadge + '</td>' +
                    '<td style="text-align:center"><div style="display: flex; justify-content: center; gap: 8px;">' + editBtn + deleteBtn + '</div></td>' +
                '</tr>';
            }).join('');
            lucide.createIcons();
        }

        document.getElementById('address_status_tabs')?.addEventListener('click', (event) => {
            const btn = event.target.closest('[data-address-tab]');
            if (btn) setAddressFilterTab(btn.dataset.addressTab);
        });
        document.getElementById('address_list_body')?.addEventListener('change', (event) => {
            if (!event.target.matches('[data-address-select]')) return;
            const id = Number(event.target.value);
            if (!Number.isSafeInteger(id) || id <= 0) return;
            if (event.target.checked) {
                if (selectedAddressIds.size >= 500) {
                    event.target.checked = false;
                    showMessage('单次最多选择 500 条地址。', 'warning');
                    return;
                }
                selectedAddressIds.add(id);
            } else {
                selectedAddressIds.delete(id);
            }
            paintAddressSummaryAndSelection();
        });
        document.getElementById('address_select_all')?.addEventListener('change', (event) => {
            const filtered = getFilteredAddressList();
            const ids = filtered.map((a) => Number(a.id)).filter((id) => Number.isSafeInteger(id) && id > 0);
            if (event.target.checked) {
                let overflow = false;
                for (const id of ids) {
                    if (!selectedAddressIds.has(id) && selectedAddressIds.size >= 500) { overflow = true; break; }
                    selectedAddressIds.add(id);
                }
                if (overflow) showMessage('单次最多选择 500 条地址。', 'warning');
            } else {
                for (const id of ids) selectedAddressIds.delete(id);
            }
            for (const input of document.querySelectorAll('#address_list_body [data-address-select]')) {
                input.checked = selectedAddressIds.has(Number(input.value));
            }
            paintAddressSummaryAndSelection(filtered);
        });

        function showAddressForm(addr, triggerEl) {
            const box = document.getElementById('address_form_box');
            const backdrop = document.getElementById('address_form_backdrop');
            const title = document.getElementById('address_form_title');
            const submitLabel = document.getElementById('address_form_submit_label');
            const editId = document.getElementById('address_edit_id');
            addressFormDrawerReturnFocus = triggerEl instanceof HTMLElement ? triggerEl : document.activeElement;
            if (box) {
                box.classList.add('active');
                box.setAttribute('aria-hidden', 'false');
            }
            if (backdrop) backdrop.hidden = false;
            document.addEventListener('keydown', handleAddressDrawerKeydown, true);
            clearAddressFormErrors();
            if (addr) {
                if (title) title.textContent = '编辑地址模板';
                if (submitLabel) submitLabel.textContent = '更新';
                if (editId) editId.value = String(addr.id);
                document.getElementById('addr_line1').value = addr.line1 || '';
                document.getElementById('addr_city').value = addr.city || '';
                document.getElementById('addr_state').value = normalizeUsStateInput(addr.state || '');
                document.getElementById('addr_postal_code').value = addr.postal_code || '';
                document.getElementById('addr_country').value = addr.country || '';
            } else {
                if (title) title.textContent = '新增地址模板';
                if (submitLabel) submitLabel.textContent = '保存';
                if (editId) editId.value = '';
                document.getElementById('addr_line1').value = '';
                document.getElementById('addr_city').value = '';
                document.getElementById('addr_state').value = '';
                document.getElementById('addr_postal_code').value = '';
                document.getElementById('addr_country').value = 'US';
            }
            lucide.createIcons();
            window.idRechargeReport?.('resize');
        }

        function hideAddressForm() {
            const box = document.getElementById('address_form_box');
            const backdrop = document.getElementById('address_form_backdrop');
            document.removeEventListener('keydown', handleAddressDrawerKeydown, true);
            if (box) {
                box.classList.remove('active');
                box.setAttribute('aria-hidden', 'true');
            }
            if (backdrop) backdrop.hidden = true;
            clearAddressFormErrors();
            if (addressFormDrawerReturnFocus && typeof addressFormDrawerReturnFocus.focus === 'function' && addressFormDrawerReturnFocus.isConnected) {
                addressFormDrawerReturnFocus.focus();
            }
            addressFormDrawerReturnFocus = null;
            window.idRechargeReport?.('resize');
        }
`
  );
  source = replaceOne(
    source,
    "showMessage('已绑定地址不可编辑', 'warning');",
    "showMessage('已使用地址不可编辑，如需清理可直接删除', 'warning');"
  );
  source = replaceOne(
    source,
    "showMessage('没有可清空的未绑定地址', 'warning');",
    "showMessage('没有可清空的未使用地址', 'warning');"
  );
  source = replaceOne(
    source,
    "`将清空 ${unboundCount} 条未绑定地址（从未支付成功使用过的），已绑定的会保留。继续？`,\n                '清空未绑定地址'",
    "`将清空 ${unboundCount} 条未使用地址，已使用地址会保留。继续？`,\n                '清空未使用地址'"
  );
  source = replaceOne(
    source,
    "showMessage(`已清空 ${data.count} 条未绑定地址`, 'success');",
    "showMessage(`已清空 ${data.count} 条未使用地址`, 'success');"
  );
  for (const [anchor, replacement] of [
    [
      '        function renderLogTable(logs) {',
      `        function renderRechargeCellText(value) {
            if (!value) return '-';
            const text = escapeHtml(value);
            return '<button type="button" class="recharge-cell-text" aria-haspopup="dialog" title="' + text + '">' + text + '</button>';
        }
        function renderLogTable(logs) {`
    ],
    ['infoParts.push(escapeHtml(l.message));', 'infoParts.push(renderRechargeCellText(l.message));'],
    [
      '<span style="color:var(--text-dim); font-size:12px;">阶段：${escapeHtml(l.automation.phase)}</span>',
      "<div class=\"recharge-cell-phase\">${renderRechargeCellText('阶段：' + l.automation.phase)}</div>"
    ],
    [
      '<span style="color:#047857; font-size:12px;">Checkout 已打开</span>',
      '<div class="recharge-cell-checkout">Checkout 已打开</div>'
    ],
    ["infoParts.join('<br>')", "infoParts.join('')"],
    [
      'data-label="任务信息">${escapeHtml(row.message || \'-\')}</td>',
      'data-label="任务信息">${renderRechargeCellText(row.message)}</td>'
    ],
    [
      '<td style="max-width:320px; white-space:normal;">${escapeHtml(hold.reason || \'-\')}</td>',
      '<td>${renderRechargeCellText(hold.reason)}</td>'
    ]
  ])
    source = replaceOne(source, anchor, replacement);
  // Add the local settings call after namespacing upstream URLs. It goes to the host, not the engine.
  const proxyTypesScript = 'const rechargeProxyTypeLabels = ' + JSON.stringify(proxyTypeLabels) + ';\n';
  return replaceOne(localUrls(source + '\n' + proxyTypesScript + routingScript), '        let cardPoolList = [];', `
        let cardPoolList = [];
        ${inspectCardImport.toString()}
        ${describeCardImport.toString()}
        function reviewCardImport(text) {
            const rows = inspectCardImport(text, cardPoolList.map(card => card.card_number).filter(Boolean), 'super');
            const summary = document.getElementById('card_pool_import_preview');
            if (summary) summary.textContent = rows.length ? describeCardImport(rows) +
                '。有效行可先导入，失败行保留待修。' : '填写银行卡资料后将逐行检查。有效行可先导入。';
            return rows;
        }
        document.getElementById('card_pool_import_text')?.addEventListener('input', event => reviewCardImport(event.target.value));
        const rechargeCardPlans = ${cardPlanAdminScript}({
            labels: ${JSON.stringify(cardPlanLabels)},
            request: (url, options) => authFetch('${prefix}' + url, options),
            loadCards: () => loadCardPoolList(),
            onImportChange: () => paintRechargeCardTypes(),
            onFilterChange: () => { paginationState.card_pool.page = 1; renderCardPoolTable(); },
            notify: (message, kind) => showMessage(message, kind),
            confirm: (message, title) => showAdminConfirm(message, title)
        });
        function hasHostedCardTypeEditor() {
            return window.frameElement?.matches('.recharge-integration__frame[data-view="cards"][data-view-group="admin"]');
        }
        function renderRechargeCardTypeEdit(cardKey) {
            if (!cardKey || !hasHostedCardTypeEditor()) return '';
            return '<button type="button" class="btn btn-secondary" aria-haspopup="dialog" data-edit-recharge-card-type="' +
                cardKey + '">修改</button>';
        }
        function renderCardToggleEnableButton(card) {
            const isEnabled = !(card.is_enabled === 0 || card.is_enabled === false || card.is_active === 0 || card.is_active === false);
            return '<button type="button" class="card-status-toggle-btn' + (isEnabled ? ' is-on' : ' is-off') + '" data-toggle-card-id="' + card.id +
                '" data-toggle-target="' + (isEnabled ? 0 : 1) + '" title="' + (isEnabled ? '点击关闭此卡（暂停调用）' : '点击开启此卡（允许调用）') + '">' +
                (isEnabled ? '关闭' : '开启') + '</button>';
        }
        async function toggleCardEnabled(cardId, isEnabled) {
            try {
                const res = await authFetch('${prefix}/api/admin/cards/' + cardId + '/toggle', {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ is_enabled: isEnabled })
                });
                const data = await res.json().catch(() => null);
                if (res.ok && data?.success) {
                    showMessage(isEnabled ? '银行卡已开启调用' : '银行卡已关闭调用', 'success');
                    await loadCardPoolList();
                } else {
                    showMessage(data?.error || data?.message || '操作失败', 'error');
                }
            } catch (e) {
                showMessage('操作失败: ' + e.message, 'error');
            }
        }
        document.getElementById('card_pool_list_body')?.addEventListener('click', (event) => {
            const toggleTrigger = event.target.closest('[data-toggle-card-id]');
            if (toggleTrigger) {
                const id = Number(toggleTrigger.dataset.toggleCardId);
                const target = Number(toggleTrigger.dataset.toggleTarget);
                void toggleCardEnabled(id, target);
                return;
            }
            const trigger = event.target.closest('[data-edit-recharge-card-type]');
            if (!trigger || window.idRechargeVisible === false) return;
            window.parent.postMessage({ source: 'id-codexdaichong', type: 'edit-card-type',
                cardKey: trigger.dataset.editRechargeCardType }, location.origin);
        });
        const rechargeCardTypes = (${createRechargeCardTypeOverlay.toString()})({
            async fetchSettings() {
                const response = await fetch('/api/local/card-types', {
                    cache: 'no-store', signal: AbortSignal.timeout(5000)
                });
                if (!response.ok) throw new Error('无法读取银行卡类型');
                return response.json();
            },
            onChange: paintRechargeCardTypes
        });
        let pendingRechargeCardType;
        window.idRechargeCardTypesChanged = () => {
            if (!document.hidden && window.idRechargeVisible !== false &&
                document.getElementById('cards')?.classList.contains('active'))
                void rechargeCardTypes.invalidate();
        };
        function paintRechargeCardTypes() {
            const status = document.getElementById('card_pool_type_status');
            const retry = document.getElementById('card_pool_type_retry');
            if (status) status.textContent = rechargeCardTypes.status;
            if (retry) retry.hidden = !rechargeCardTypes.failed;
            const typeSelect = document.getElementById('card_pool_import_type');
            const importButton = document.getElementById('card_pool_import_btn');
            const busy = importButton.dataset.saving === 'true' || Boolean(pendingRechargeCardType);
            const unavailable = rechargeCardTypes.version === null || !rechargeCardTypes.options.length;
            fillRechargeCardTypeSelect(typeSelect, typeSelect.value,
                rechargeCardTypes.version !== null && !rechargeCardTypes.options.length
                    ? '暂无可用银行卡类型' : '请选择银行卡类型');
            typeSelect.disabled = unavailable || busy;
            importButton.disabled = typeSelect.disabled || !typeSelect.value || !rechargeCardPlans.importRequest();
            const hosted = hasHostedCardTypeEditor();
            for (const cell of document.querySelectorAll('#card_pool_list_body [data-recharge-card-type]')) {
                const cardId = cell.dataset.rechargeCardType;
                if (!cardId) { cell.textContent = '未设置'; continue; }
                if (hosted) { cell.textContent = rechargeCardTypes.label(cardId); continue; }
                let select = cell.querySelector('select');
                if (!select) {
                    select = document.createElement('select');
                    select.className = 'asset-input';
                    select.setAttribute('aria-label', '设置银行卡类型');
                    cell.replaceChildren(select);
                }
                const selected = pendingRechargeCardType?.cardId === cardId
                    ? pendingRechargeCardType.typeId : rechargeCardTypes.typeId(cardId);
                fillRechargeCardTypeSelect(select, selected, rechargeCardTypes.label(cardId));
                select.disabled = unavailable || busy;
            }
        }
        function fillRechargeCardTypeSelect(select, selected, placeholder) {
            const options = rechargeCardTypes.options.map(item => new Option(item.name, item.id));
            if (!options.some(option => option.value === selected)) {
                const empty = new Option(placeholder, '');
                empty.disabled = true;
                options.unshift(empty);
                selected = '';
            }
            select.replaceChildren(...options);
            select.value = selected;
        }
        async function writeRechargeCardType(command) {
            const version = rechargeCardTypes.version;
            if (version === null || !rechargeCardTypes.options.some(item => item.id === command.typeId))
                throw new Error('请选择可用的银行卡类型');
            const response = await fetch('/api/local/card-types', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ ...command, version })
            });
            if (!response.ok) throw new Error(response.status === 409
                ? '银行卡类型已更新，请刷新后重试' : '银行卡类型保存未确认，请刷新后核对');
            return response.json();
        }
        async function finishRechargeCardImport(numbers, typeId) {
            const cards = await loadCardPoolList();
            if (!numbers.size) return '';
            const pending = '；银行卡类型待核对，可在列表补设';
            if (!cards) return pending;
            const { cardIds, missing } = rechargeCardTypes.matchCardIds(numbers, cards);
            if (!cardIds.length) return pending;
            try {
                await rechargeCardTypes.refresh();
                const { importTypes } = await writeRechargeCardType({ action: 'assign-imported', cardIds, typeId });
                await rechargeCardTypes.refresh();
                return '；已确认银行卡类型 ' + (importTypes.assigned + importTypes.alreadyAssigned) + ' 张' +
                    (importTypes.conflict ? '，已有其他类型 ' + importTypes.conflict + ' 张' : '') +
                    (missing + importTypes.missing ? '，待核对 ' + (missing + importTypes.missing) + ' 张' : '');
            } catch {
                void rechargeCardTypes.refresh();
                return pending;
            }
        }
        document.getElementById('card_pool_import_type').addEventListener('change', paintRechargeCardTypes);
        document.getElementById('card_pool_list_body').addEventListener('change', async (event) => {
            const select = event.target;
            const cardId = select.closest('[data-recharge-card-type]')?.dataset.rechargeCardType;
            if (select.tagName !== 'SELECT' || !cardId || select.disabled || pendingRechargeCardType) return;
            const typeId = select.value;
            pendingRechargeCardType = { cardId, typeId };
            paintRechargeCardTypes();
            try {
                await writeRechargeCardType({ action: 'assign', cardId, typeId });
                showMessage('银行卡类型已保存', 'success');
            } catch (error) {
                showMessage(error.message, 'error');
            } finally {
                await rechargeCardTypes.refresh();
                pendingRechargeCardType = undefined;
                paintRechargeCardTypes();
            }
        });
        document.getElementById('card_pool_type_retry')?.addEventListener('click', () => {
            void rechargeCardTypes.refresh();
        });
  `);
}

function inlineHashes(html) {
  return [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(([, script]) => {
    return "'sha256-" + createHash('sha256').update(script.replace(/\r\n?/g, '\n')).digest('base64') + "'";
  });
}

function adaptRedeemHtml(source) {
  const replacements = [
    [
      'activationLocked = Boolean(locked);',
      'activationLocked = Boolean(locked);\n            window.idRechargeSetNavigationLock(activationLocked);'
    ],
    [
      'function showStatus(message, type) {',
      'function showStatus(message, type, queryMarkup = false, target = statusMsg) {'
    ],
    [
      "statusMsg.innerHTML = message;\n            statusMsg.className = `status-message ${type === 'success' ? 'status-success' : 'status-error'}`;\n            statusMsg.style.display = 'block';",
      `if (queryMarkup) target.innerHTML = message;
            else target.textContent = message;
            target.className = 'status-message ' + (type === 'success' ? 'status-success' : 'status-error');
            target.style.display = 'block';`
    ],
    [
      "showStatus(resultHtml, isUsed ? 'error' : 'success');",
      "showStatus(resultHtml, isUsed ? 'error' : 'success', true);"
    ],
    ['<code>${cdk}</code>', '<code>${escapeHtml(cdk)}</code>'],
    ['<strong>${planLabel}</strong>', '<strong>${escapeHtml(planLabel)}</strong>'],
    [
      'class="status-${statusClass}">${statusText}',
      'class="status-${statusClass}">${escapeHtml(statusText)}'
    ],
    ["${data.data.usedAt || '-'}", "${escapeHtml(data.data.usedAt || '-')}"],
    [
      'class="batch-query-summary">${summaryText}',
      'class="batch-query-summary">${escapeHtml(summaryText)}'
    ]
  ];
  for (const [anchor, replacement] of replacements)
    source = replaceOne(source, anchor, replacement);
  return source;
}

function adaptRedeemSubmission(source, workspace) {
  const verifyCleanup = '                toggleLoading(redeemBtn, false);' + (workspace
    ? '\n                redeemBtn.disabled = false;\n                if (!verifiedCdk) cdkInput.readOnly = false;' : '');
  const verifyFailureMessage = "                showStatus('网络请求失败', 'error');";
  const verifyFailure = workspace
    ? "                window.idRechargeWorkspaceLog?.record('暂时无法读取兑换码校验结果。', 'review');\n" +
      "                window.idRechargeWorkspaceLog?.state('idle');\n" + verifyFailureMessage
    : verifyFailureMessage + '\n            } finally {\n' + verifyCleanup;
  const replacements = [
    ["        let verifiedCdk = '';", `        let verifiedCdk = '';
        let verifiedCdkKey = '';
        let activeRedeemVerification;
        const pendingReview = new Set();
        // The tab remembers a salted identifier for an in-flight submission across reloads.
        const reviewStoragePrefix = 'id-recharge-review:';
        window.idRechargeClearTransient = () => {
            if (!activationLocked) resetRedeemFlow();
        };
        function reviewCode(cdk) {
            return cdk.normalize('NFKD').replace(/\\p{M}/gu, '').toUpperCase();
        }
        async function submissionStorageKey(cdk, create = true) {
            try {
                const saltKey = reviewStoragePrefix + 'salt';
                let salt = sessionStorage.getItem(saltKey);
                if (!salt) {
                    if (!create) return '';
                    salt = crypto.randomUUID();
                    sessionStorage.setItem(saltKey, salt);
                }
                const bytes = new TextEncoder().encode(salt + ':' + reviewCode(cdk));
                const digest = await crypto.subtle.digest('SHA-256', bytes);
                return reviewStoragePrefix + Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
            } catch {
                return '';
            }
        }
        function storedSubmission(key) {
            try { return !!key && sessionStorage.getItem(key) === 'pending'; }
            catch { return false; }
        }
        function needsSubmissionReview(cdk = verifiedCdk, key = verifiedCdkKey) {
            return pendingReview.has(reviewCode(cdk)) || storedSubmission(key);
        }
        function finishRedeemVerification() {
            activeRedeemVerification = undefined;
            toggleLoading(redeemBtn, false);
            if (!verifiedCdk) cdkInput.readOnly = false;
        }
        function leaveRedeemVerification() {
            if (!activeRedeemVerification) return;
            finishRedeemVerification();
            window.idRechargeWorkspaceLog?.reset();
        }
        async function showRedeemVerificationFailure(cdk, verification, message) {
            const key = await submissionStorageKey(cdk, false);
            if (activeRedeemVerification !== verification) return;
            if (needsSubmissionReview(cdk, key)) {
                queryInput.value = cdk;
                message += ' 该兑换码有待核对的提交，请先查询。';
            }
            ${workspace ? "showStatus(message, 'error', false, document.getElementById('workspaceCodeFeedback'));" : "showStatus(message, 'error');"}
        }
        function beginSubmissionRecord() {
            if (!verifiedCdkKey) return false;
            try {
                sessionStorage.setItem(verifiedCdkKey, 'pending');
                return true;
            } catch { return false; }
        }
        function finishSubmissionRecord() {
            pendingReview.delete(reviewCode(verifiedCdk));
            try { if (verifiedCdkKey) sessionStorage.removeItem(verifiedCdkKey); } catch {}
        }
        function submissionLocked() {
            return activationLocked || taskCompleted || needsSubmissionReview();
        }
        function syncRechargeAccountLock() {
            const locked = submissionLocked();
            tokenInput.readOnly = locked || tokenInput.dataset.demoReadonly === 'true';
            if (locked) startBtn.disabled = true;
        }
        function submissionRefused(status, data) {
            if (data?.success !== false) return false;
            if (status === 503) return data.notAccepted === true &&
                ['maintenance_mode', 'recharge_plan_cards_unavailable'].includes(data.code);
            return status >= 400 && status < 500 && status !== 408;
        }
        function markUncertain() {
            pendingReview.add(reviewCode(verifiedCdk));
            tokenInput.value = '';
            if (verifiedCdk) queryInput.value = verifiedCdk;
            hideProgress();
            updateFlowUI(2, 'manual');
            toggleLoading(startBtn, false);
            setActivationLock(false);
            setButtonText(startBtn, '待核对');
            showStatus('提交结果暂时无法确认，请用原兑换码查询。', 'error');
            window.idRechargeWorkspaceLog?.record('提交结果待核对，请用原兑换码查询，勿重复充值。', 'review');
            window.idRechargeWorkspaceLog?.state('uncertain');
        }`],
    ["            toggleLoading(redeemBtn, true);", "            const verification = {};\n            activeRedeemVerification = verification;\n            toggleLoading(redeemBtn, true);"],
    ["                const tab = btn.dataset.tab;", "                const tab = btn.dataset.tab;\n                if (tab !== 'redeem') leaveRedeemVerification();"],
    ["                    verifiedCdk = cdk;", `
                    const storageKey = await submissionStorageKey(cdk);
                    if (activeRedeemVerification !== verification) return;
                    verifiedCdkKey = storageKey;
                    verifiedCdk = cdk;`],
    [verifyFailure, '                if (activeRedeemVerification !== verification) return;\n' +
      verifyFailure.replace(verifyFailureMessage,
        "                await showRedeemVerificationFailure(cdk, verification, '网络请求失败');")],
    [verifyCleanup, '                if (activeRedeemVerification === verification) finishRedeemVerification();'],
    ["                    body: JSON.stringify({ cdk })\n                });\n                const data = await response.json();",
      "                    body: JSON.stringify({ cdk })\n                });\n                const data = await response.json();\n                if (activeRedeemVerification !== verification) return;"],
    ["            const preserveStatus = Boolean(options.preserveStatus);",
      "            const preserveStatus = Boolean(options.preserveStatus);\n            activeRedeemVerification = undefined;\n            verifiedCdkKey = '';"],
    ['            window.idRechargeSetNavigationLock(activationLocked);',
      '            window.idRechargeSetNavigationLock(activationLocked);\n            syncRechargeAccountLock();'],
    ['            const rawSession = tokenInput.value.trim();',
      '            if (submissionLocked()) return;\n            const rawSession = tokenInput.value.trim();'],
    ['            setButtonText(startBtn, START_PENDING_TEXT);', `
            if (!beginSubmissionRecord()) {
                showStatus('无法保存本次提交的核对状态，请允许此站点使用会话存储后再提交。', 'error');
                return;
            }
            setButtonText(startBtn, START_PENDING_TEXT);`],
    ['                if (data.success && data.jobKey) {', `                if (response.ok && data?.success === true && validRechargeJobKey(data.jobKey)) {
                    finishSubmissionRecord();
                    ${workspace ? 'lastSubmittedSessionJson = tokenInput.value;' : ''}
                    tokenInput.value = '';`],
    ["                } else {\n                    hideProgress();\n                    updateFlowUI(2, 'failed');", `
                } else if (!submissionRefused(response.status, data)) {
                    markUncertain();
                } else {
                    finishSubmissionRecord();
                    if (data.manualReview) {
                        pendingReview.add(reviewCode(verifiedCdk));
                        tokenInput.value = '';
                        queryInput.value = verifiedCdk;
                    }
                    hideProgress();
                    window.idRechargeWorkspaceLog?.receipt(data.manualReview
                        ? '开通结果待核对，请用原兑换码查询。' : '提交未受理，请检查页面提示后重试。', 'review');
                    window.idRechargeWorkspaceLog?.state('finished');
                    updateFlowUI(2, data.manualReview ? 'manual' : 'failed');`],
    ["                    setButtonText(startBtn, START_FAILED_TEXT);\n                    toggleLoading(startBtn, false);\n                    startBtn.disabled = false;\n                    setActivationLock(false);", `
                    setButtonText(startBtn, data.manualReview ? '待核对' : START_FAILED_TEXT);
                    toggleLoading(startBtn, false);
                    setActivationLock(false);${workspace ? '\n                    updateConfirmation();' : ''}`],
    ["                hideProgress();\n                updateFlowUI(2, 'failed');\n                showStatus('网络连接失败，请重试', 'error');\n                setButtonText(startBtn, START_FAILED_TEXT);\n                toggleLoading(startBtn, false);\n                startBtn.disabled = false;\n                setActivationLock(false);",
      '                markUncertain();'],
    ['<div id="statusMessage" class="status-message">', '<div id="statusMessage" class="status-message" role="status">']
  ];
  if (!workspace) replacements.push(
    ['            toggleLoading(redeemBtn, true);',
      '            cdkInput.readOnly = true;\n            toggleLoading(redeemBtn, true);'],
    ['            redeemBtn.disabled = false;\n            startBtn.disabled = false;',
      '            redeemBtn.disabled = false;\n            cdkInput.readOnly = false;\n            startBtn.disabled = false;'],
    ["                    updateFlowUI(2, 'cdk_ok');", "                    updateFlowUI(2, needsSubmissionReview() ? 'manual' : 'cdk_ok');"],
    ["                    statusMsg.style.display = 'none';\n                } else {\n                    showStatus(data.message || '兑换码无效或已使用', 'error');", `
                    syncRechargeAccountLock();
                    if (needsSubmissionReview()) {
                        queryInput.value = cdk;
                        setButtonText(startBtn, '待核对');
                        showStatus('该兑换码有待核对的提交，请先查询。', 'error');
                    } else {
                        statusMsg.style.display = 'none';
                    }
                } else {
                    showStatus(data.message || '兑换码无效或已使用', 'error');`],
    ["                    querySection.style.display = 'block';",
      "                    querySection.style.display = 'block';\n                    if (verifiedCdk && !queryInput.value.trim()) queryInput.value = verifiedCdk;"]
  );
  replacements.push(["                    showStatus(data.message || '兑换码无效或已使用', 'error');",
    "                    await showRedeemVerificationFailure(cdk, verification, data.message || '兑换码无效或已使用');"]);
  for (const [anchor, replacement] of replacements) source = replaceOne(source, anchor, replacement);
  return source;
}

function adaptRechargeProgress(source, workspace) {
  const retiredPanel = source.match(/<section id="captchaVerificationPanel"[\s\S]*?<\/section>/)?.[0];
  if (!retiredPanel) throw new Error('原版验证码面板结构不符');
  source = replaceOne(source, retiredPanel, '');
  source = replaceSection(source, 'const captchaVerificationPanel', 'const flowStatusBadge', '');
  source = replaceSection(source, 'let activeCaptcha = null;', 'const PLAN_LABELS', '');
  source = replaceSection(source, 'function hideCaptchaVerification()', 'function decodeJwtPart(', '');
  const replacements = [
    ['<span>开通进度</span>', '<strong id="taskProgressTitle">开通中</strong>'],
    [
      '<p id="taskProgressText" class="task-progress-text"></p>',
      '<p id="taskProgressText" class="task-progress-text" aria-live="polite"></p>\n' +
        '                <p id="taskProgressHint" class="task-progress-hint" aria-live="polite"></p>'
    ],
    ["const START_SUCCESS_TEXT = '激活成功';", "const START_SUCCESS_TEXT = '开通成功';"],
    [
      "setProgress(3, '正在恢复任务进度...');",
      workspace
        ? "showExistingTaskAccount();\n                        window.idRechargeWorkspaceLog?.receipt('兑换码关联一笔进行中的任务，正在恢复读取。');\n                        applyTaskState({ status: 'running' }, false);"
        : "applyTaskState({ status: 'running' });"
    ],
    ["                        showStatus(data.data?.message || '检测到当前 CDK 正在开通中，正在恢复任务进度...', 'success');", ''],
    ["setProgress(3, '正在启动自动化...', 'running', { force: true });", "setProgress(0, '正在确认提交结果…', 'submitting');" +
      (workspace ? "\n            window.idRechargeWorkspaceLog?.beginSubmission();" : '')],
    ["setProgress(8, '任务已启动，正在开通中...');", workspace
      ? "window.idRechargeWorkspaceLog?.receipt('服务已受理提交，开始读取执行记录。');\n                    applyTaskState({ ...data, status: 'running' }, false);"
      : "applyTaskState({ ...data, status: 'running' });"],
    ["                    showStatus('任务已启动，正在为您开通中...', 'success');", ''],
    ['                        initWebSocket(data.data.jobKey);\n', ''],
    ['                    initWebSocket(data.jobKey);\n', ''],
    ['            clearTimeout(reconnectTimer);', ''],
    [
      '            taskProgressValue = 0;',
      "            taskProgressValue = 0;\n            setProgressHint('');"
    ],
    [
      "            const maxAllowed = (type === 'success' || type === 'error') ? 100 : 99;",
      "            const maxAllowed = type === 'success' ? 100 : 99;\n            taskProgress.dataset.state = type;"
    ],
    [
      '            taskProgressPercent.textContent = `${next}%`;',
      `            taskProgressPercent.textContent = next + '%';
            const titles = { submitting: '正在提交', running: '开通中', success: '开通成功',
                review: '开通结果待核对', error: '本次开通未完成' };
            document.getElementById('taskProgressTitle').textContent = titles[type];`
    ],
    ["                taskProgressText.textContent = label || '';", "                if (taskProgressText.textContent !== label) taskProgressText.textContent = label;"],
    [
      "                    const statusClass = isProcessing ? 'processing' : (isUsed ? 'used' : 'unused');",
      "                    const statusClass = isProcessing ? 'processing' : (isUsed ? 'used' : 'unused');\n" +
        '                    if (queryInput.value.trim() !== cdk || !querySection.checkVisibility()) return;\n' +
        '                    const taskSummary = queryTaskSummary(data.data);'
    ],
    [
      '<div class="query-row"><span>CDK 类型</span><strong>自助激活码</strong></div>',
      '<div class="query-row"><span>兑换码状态</span><strong class="status-${statusClass}">${escapeHtml(statusText)}</strong></div>'
    ],
    [
      '<div class="query-row"><span>当前状态</span><strong class="status-${statusClass}">${escapeHtml(statusText)}</strong></div>',
      '${taskSummary ? `<div class="query-row"><span>开通进度</span><strong data-recharge-query-stage>${escapeHtml(taskSummary)}</strong></div>` : \'\'}\n' +
        '                            <div class="query-row"><span>兑换码类型</span><strong>自助激活码</strong></div>'
    ],
    [
      "                    showStatus(resultHtml, isUsed ? 'error' : 'success', true);",
      "                    showStatus(resultHtml, isUsed ? 'error' : 'success', true);\n" +
        "                    const stageNode = queryStatusMsg.querySelector('[data-recharge-query-stage]');\n" +
        "                    if (stageNode) void lookupQueryTaskSummary(data.data).then((label) => {\n" +
        "                        if (stageNode.isConnected && queryInput.value.trim() === cdk) stageNode.textContent = label;\n" +
        "                    });"
    ],
    [
      '<span class="status-${getBatchStatusClass(item.status)}">${escapeHtml(item.status)}</span>',
      '<div class="batch-query-state"><span class="status-${getBatchStatusClass(item.status)}">${escapeHtml(item.status)}</span>\n' +
        '                    ${queryTaskSummary(item) ? `<small>${escapeHtml(queryTaskSummary(item))}</small>` : \'\'}</div>'
    ]
  ];
  source = replaceSection(source, '        let socket = null;', 'function resetRedeemFlow(options = {}) {', `
        const openingStages = ${JSON.stringify(RECHARGE_STAGE_LABELS)};
        ${workspace ? 'const openingSteps = ' + JSON.stringify(RECHARGE_STEP_LABELS) + ';' : ''}
        const openingResults = {
            success: { title: '开通成功', tone: 'success', flow: 'success', label: '请前往 ChatGPT 查看目标账号的订阅状态。', button: START_SUCCESS_TEXT },
            failed: { title: '本次开通未完成', tone: 'error', flow: 'failed', label: '执行失败，请联系客服处理。', button: START_FAILED_TEXT },
            manual: { title: '开通结果待核对', tone: 'review', flow: 'manual', label: '结果待核实，请勿重复充值，请联系客服处理。', button: '待核对' },
            maintenance: { title: '本次开通未完成', tone: 'error', flow: 'failed', label: '服务暂时不可用，请用原兑换码查询。', button: START_FAILED_TEXT }
        };
        let activeJobKey = '';
        let taskCompleted = false;
        let taskStatusPollTimer = null;
        let taskStatusRequest = null;
        ${workspace ? `let lastTaskSignature, quietReads = 0, lastReadAt = 0;
        window.idRechargeRefreshTask = () => pollTaskStatus(activeJobKey);
        window.idWorkspaceVisibilityChanged = () => {
            if (!workspaceUi.visible()) {
                document.dispatchEvent(new Event('workspace-hidden'));
                clearTaskStatusPolling();
                return;
            }
            void workspaceUi.refreshStock();
            if (activeJobKey && !taskCompleted) void pollTaskStatus(activeJobKey);
        };
        window.idWorkspaceDataChanged = scopes => {
            if (scopes.some(scope => ['recharge-card-plans', 'tenant-cards', 'card-types'].includes(scope)))
                workspaceUi.invalidateStock();
            if (!activeJobKey || taskCompleted || !workspaceUi.visible() || taskStatusRequest ||
                !scopes.some(scope => ['recharge-activity', 'commerce', 'recharge-codes'].includes(scope))) return;
            clearTaskStatusPolling();
            taskStatusPollTimer = setTimeout(() => pollTaskStatus(activeJobKey), Math.max(0, 1500 - (Date.now() - lastReadAt)));
        };
        document.addEventListener('DOMContentLoaded', window.idWorkspaceVisibilityChanged);
        document.addEventListener('visibilitychange', window.idWorkspaceVisibilityChanged);
        window.addEventListener('pageshow', event => { if (event.persisted) window.idWorkspaceVisibilityChanged(); });
        window.addEventListener('pagehide', () => {
            clearTaskStatusPolling();
            tokenInput.value = '';
            lastSubmittedSessionJson = '';
            if (!activationLocked) { resetRedeemFlow(); }
        });` : ''}

        function stageLabel(stage) {
            return Object.hasOwn(openingStages, stage) ? openingStages[stage] : '处理中';
        }

        function taskOutcome(data, status) {
            if (status === 'failed' && (data.manualReview === true || /转人工|人工确认|待核实/.test(String(data.message || ''))))
                return 'manual';
            return status;
        }

        function queryTaskSummary(data) {
            const status = data.taskStatus || (data.status === '开通中' ? 'running' : null);
            if (status === 'running') return stageLabel(data.stage);
            return Object.hasOwn(openingResults, status) ? openingResults[status].title : '';
        }

        function validRechargeJobKey(jobKey) {
            return typeof jobKey === 'string' && /^[\\w-]{1,128}$/.test(jobKey);
        }

        async function readRechargeTask(jobKey, withSteps = false) {
            const response = await fetch('/api/task-status/' + encodeURIComponent(jobKey) + (withSteps ? '?view=steps' : ''), {
                cache: 'no-store', signal: AbortSignal.timeout(10000)
            });
            if (!response.ok) throw new Error('任务进度暂不可用');
            const result = await response.json();
            const data = result.data;
            if (result.success !== true || data?.jobKey !== jobKey ||
                (data.status !== 'running' && !Object.hasOwn(openingResults, data.status)))
                throw new Error('任务进度回执不完整');
            return data;
        }

        async function lookupQueryTaskSummary(data) {
            const initial = queryTaskSummary(data);
            if ((data.taskStatus || (data.status === '开通中' ? 'running' : null)) !== 'running' ||
                !validRechargeJobKey(data.jobKey) || Object.hasOwn(openingStages, data.stage)) return initial;
            try {
                const task = await readRechargeTask(data.jobKey);
                return queryTaskSummary({ taskStatus: taskOutcome(task, task.status), stage: task.stage }) || initial;
            } catch { return initial; }
        }

        function clearTaskStatusPolling() {
            clearTimeout(taskStatusPollTimer);
            taskStatusPollTimer = null;
        }

        async function pollTaskStatus(jobKey) {
            if (!jobKey || taskCompleted || activeJobKey !== jobKey || taskStatusRequest?.jobKey === jobKey) return;
            ${workspace ? 'if (!workspaceUi.visible()) return; lastReadAt = Date.now();' : ''}
            const request = { jobKey };
            taskStatusRequest = request;
            clearTaskStatusPolling();
            ${workspace ? 'window.idRechargeWorkspaceLog?.refreshing(true);\n            let nextReadDelay = 1500;' : ''}
            try {
                const data = await readRechargeTask(jobKey${workspace ? ', true' : ''});
                if (activeJobKey === jobKey && taskStatusRequest === request) {
                    ${workspace ? `const tail = data.steps?.at(-1);
                    const signature = JSON.stringify([data.status, data.stage, data.progress, data.stepsAvailable, tail?.id, tail?.at, tail?.stage]);
                    quietReads = signature === lastTaskSignature ? Math.min(quietReads + 1, 4) : 0;
                    lastTaskSignature = signature;
                    nextReadDelay = [1500, 3000, 6000, 10000, 15000][quietReads];
                    window.idRechargeWorkspaceLog?.connected(data.stepsAvailable);` : ''}
                    applyTaskState(data);
                }
            } catch {
                if (activeJobKey === jobKey && taskStatusRequest === request && !taskCompleted) {
                    setProgressHint('正在重新连接，已保留上次进度。');
                    ${workspace ? 'window.idRechargeWorkspaceLog?.disconnected(); quietReads = Math.min(quietReads + 1, 4); nextReadDelay = Math.min(15000, 3000 * quietReads);' : ''}
                }
            } finally {
                if (taskStatusRequest === request) {
                    taskStatusRequest = null;
                    ${workspace ? 'window.idRechargeWorkspaceLog?.refreshing(false);' : ''}
                    if (activeJobKey === jobKey && !taskCompleted${workspace ? ' && workspaceUi.visible()' : ''})
                        taskStatusPollTimer = setTimeout(() => pollTaskStatus(jobKey), ${workspace ? 'nextReadDelay' : '5000'});
                }
            }
        }

        function startTaskStatusPolling(jobKey) {
            clearTaskStatusPolling();
            activeJobKey = jobKey;
            ${workspace ? "lastTaskSignature = undefined; quietReads = 0; window.idRechargeWorkspaceLog?.state('running');" : ''}
            pollTaskStatus(jobKey);
        }

        function setProgressHint(text) {
            const hint = document.getElementById('taskProgressHint');
            if (hint.textContent !== text) hint.textContent = text;
        }
  `);
  source = replaceSection(source, 'function applyTaskState(data) {', "startBtn.addEventListener('click'", `
        function applyTaskState(data${workspace ? ', recordReceipt = true' : ''}) {
            const status = taskOutcome(data, data.status);
            if (taskCompleted || (status !== 'running' && !Object.hasOwn(openingResults, status))) return;
            ${workspace ? 'const detailedStep = window.idRechargeWorkspaceLog?.syncSteps(data.steps, openingSteps);' : ''}
            const progress = Number.isFinite(data.progress) ? data.progress : taskProgressValue;
            showProgress();
            statusMsg.style.display = 'none';
            if (status === 'running') {${workspace ? `
                const useStep = data.stepsAvailable !== false && detailedStep &&
                    data.stage !== 'payment_approval' && data.stage !== 'paid' && data.stage !== 'subscription_check';` : ''}
                const label = ${workspace ? 'useStep ? detailedStep : stageLabel(data.stage)' : 'stageLabel(data.stage)'};
                setProgress(progress, label);
                ${workspace ? 'if (recordReceipt && !useStep) window.idRechargeWorkspaceLog?.receipt(label);' : ''}
                setProgressHint('请稍候，同一兑换码无需重复提交。');
                ${workspace ? "setWorkspaceOutcome('');" : ''}
                updateFlowUI(2, 'running');
                return;
            }

            taskCompleted = true;
            clearTaskStatusPolling();
            activeJobKey = '';
            const result = data.endedBeforePayment && status === 'failed'
                ? { ...openingResults.failed, title: '付款前结束', label: '本次执行已在付款提交前结束。' }
                : openingResults[status];
            const succeeded = status === 'success';
            if (status === 'manual') pendingReview.add(reviewCode(verifiedCdk));
            const primaryLabel = ${workspace ? '(status !== \'success\' && data.diagnostics?.summary) ? data.diagnostics.summary : result.label' : 'result.label'};
            setProgress(succeeded ? 100 : progress, primaryLabel, result.tone);
            const renewalUnconfirmed = succeeded && data.renewalUnconfirmed === true;
            setProgressHint(renewalUnconfirmed ? '自动续订取消状态未确认，请到目标账号账单页核对。' : '');
            ${workspace ? `const diagText = formatWorkspaceDiagnostics(data.diagnostics);
            window.idRechargeWorkspaceLog?.receipt(result.title + '。' + (diagText || result.label), result.tone, data.terminalAt);
            if (renewalUnconfirmed) window.idRechargeWorkspaceLog?.receipt('自动续订取消状态未确认，请到目标账号账单页核对。', 'review');
            window.idRechargeWorkspaceLog?.state('finished', status);
            if (succeeded) {
                lastSubmittedSessionJson = '';
                setWorkspaceOutcome('');
                workspaceUi.showResult(data, verifiedCdk, verifiedPlan.hidden ? '' : plan.textContent);
            } else if (status === 'failed') {
                setWorkspaceOutcome('failed', result.title + '：' + result.label + ' 可直接重试或清空开始下一笔。', data.diagnostics);
            } else if (status === 'manual') {
                setWorkspaceOutcome('manual', result.title + '：' + result.label, data.diagnostics);
            }` : ''}
            updateFlowUI(2, result.flow);
            setButtonText(startBtn, result.button);
            toggleLoading(startBtn, false);
            setActivationLock(false);
            if (status === 'failed') {
                taskCompleted = false;
                syncRechargeAccountLock();${workspace ? ' updateConfirmation();' : ' startBtn.disabled = submissionLocked();'}
            } else startBtn.disabled = true;
        }
  `);
  source = replaceOne(source, '            hideCaptchaVerification();\n', '');
  source = replaceOne(source, '            closeTaskSocket();', "            activeJobKey = '';\n            taskStatusRequest = null;" +
    (workspace ? '\n            window.idRechargeWorkspaceLog?.reset();' : ''));
  source = replaceOne(source, 'if (isProcessing && data.data?.jobKey) {',
    'if (isProcessing && validRechargeJobKey(data.data?.jobKey)) {\n                        finishSubmissionRecord();');
  for (const [anchor, replacement] of replacements) source = replaceOne(source, anchor, replacement);
  if (workspace) {
    source = replaceOne(source,
      "                    querySection.style.display = 'none';",
      "                    querySection.style.display = 'none';\n" +
        '                    if (taskProgress.dataset.state) showProgress();'
    );
    source = replaceOne(source,
      "                    hideProgress();\n                    setQueryMode('single');",
      "                    taskProgress.style.display = 'none';\n                    setQueryMode('single');"
    );
    source = replaceOne(source,
      "            taskProgress.style.display = 'none';\n            resetProgressState();",
      "            taskProgress.style.display = 'none';\n            delete taskProgress.dataset.state;\n            resetProgressState();"
    );
  }
  return source;
}

function adaptRedeemQueries(source) {
  source = replaceSection(source, '<div id="querySection" style="display: none;">', '<section id="singleQueryPanel">', `
            <div id="querySection" class="recharge-query-editor" style="display: none;">
              <header class="recharge-query-heading">
                <div class="recharge-query-title title-with-help">
                  <h2 id="recharge-query-title">查询充值结果</h2>
                  <details class="title-help">
                    <summary aria-label="查看查询充值结果说明">ⓘ</summary>
                    <div class="title-description" role="note">输入兑换码，查看对应的套餐、使用状态和开通进度。批量查询每次最多支持 100 个兑换码。</div>
                  </details>
                </div>
                <div class="query-mode-nav" role="tablist" aria-label="兑换码查询方式">
                  <button type="button" class="query-mode-btn active" data-query-mode="single" id="singleQueryTab" role="tab" aria-controls="singleQueryPanel" aria-selected="true">单个查询</button>
                  <button type="button" class="query-mode-btn" data-query-mode="batch" id="batchQueryTab" role="tab" aria-controls="batchQueryPanel" aria-selected="false" tabindex="-1">批量查询</button>
                </div>
              </header>`);
  source = replaceOne(source, '<section id="singleQueryPanel">', '<section id="singleQueryPanel" role="tabpanel" aria-labelledby="singleQueryTab">');
  source = replaceOne(source, '<section id="batchQueryPanel"', '<section id="batchQueryPanel" role="tabpanel" aria-labelledby="batchQueryTab"');
  source = replaceOne(source, 'class="field-label" for="queryInput">输入卡密查询状态', 'class="field-label workspace-sr-only" for="queryInput">兑换码');
  source = replaceOne(source, 'placeholder="请输入要查询的激活码"', 'placeholder="请输入需要查询的兑换码"');
  source = replaceOne(source, 'class="field-label" for="batchQueryInput">批量输入卡密', 'class="field-label workspace-sr-only" for="batchQueryInput">批量兑换码');
  source = replaceOne(source, '每行输入一个卡密，也支持用空格、逗号或分号分隔', '每行输入一个兑换码，也支持用空格、逗号或分号分隔');
  const batchResultsEnd = '<div id="batchQueryResults" class="batch-query-results" style="display: none;"></div>\n                </section>';
  source = replaceOne(source, batchResultsEnd, batchResultsEnd + '\n                <div id="queryStatusMessage" class="status-message" role="status" aria-live="polite" style="display: none;"></div>');
  const columns = [
    ['兑换码', '<div class="batch-query-row">\n                    <code>'],
    ['状态', '<div class="batch-query-state">'],
    ['套餐', '<span class="batch-query-plan">'],
    ['充值账号', '<span class="batch-query-account">'],
    ['使用时间', '<span class="batch-query-time">']
  ];
  for (const [label, tag] of columns) {
    source = replaceOne(source, tag, tag.slice(0, -1) + ' role="cell" data-label="' + label + '">');
  }
  source = replaceOne(source, '<div class="batch-query-row">', '<div class="batch-query-row" role="row">');
  source = replaceOne(source, '<div class="batch-query-summary">${escapeHtml(summaryText)}</div>${results.map',
    '<div class="batch-query-summary" role="status">${escapeHtml(summaryText)}</div>' +
    '<div role="table" aria-label="批量查询结果"><div class="batch-query-columns" role="row">' +
    columns.map(([label]) => '<span role="columnheader">' + label + '</span>').join('') + '</div>${results.map');
  source = replaceOne(source, "</div>`).join('')}`;\n            batchQueryResults.style.display",
    "</div>`).join('')}</div>`;\n            batchQueryResults.style.display");
  const replacements = [
    ["if (status === '已使用' || status === '未找到') return 'used';",
      "if (status === '已使用') return 'used';\n            if (status === '未找到') return 'missing';"],
    ["                document.querySelectorAll('.tab-btn').forEach", "                cancelRechargeQuery();\n                document.querySelectorAll('.tab-btn').forEach"],
    ["                setQueryMode(button.dataset.queryMode || 'single');\n                statusMsg.style.display = 'none';",
      "                cancelRechargeQuery();\n                setQueryMode(button.dataset.queryMode || 'single');"],
    ["            const isBatch = mode === 'batch';", "            queryStatusMsg.style.display = 'none';\n            const isBatch = mode === 'batch';"],
    ["button.setAttribute('aria-selected', active ? 'true' : 'false');", "button.setAttribute('aria-selected', active ? 'true' : 'false');\n                button.tabIndex = active ? 0 : -1;"],
    ["            if (!activationLocked) resetRedeemFlow();", "            cancelRechargeQuery();\n            if (!activationLocked) resetRedeemFlow();"],
    ["        const queryModeButtons =", "        const queryStatusMsg = document.getElementById('queryStatusMessage');\n        const queryModeButtons ="],
    ["        batchQueryBtn?.addEventListener('click'", `        let activeRechargeQuery;
        function showQueryStatus(message, type, markup = false) {
            showStatus(message, type, markup, queryStatusMsg);
        }
        function cancelRechargeQuery() {
            if (!activeRechargeQuery) return;
            const { controller, button } = activeRechargeQuery;
            activeRechargeQuery = undefined;
            controller.abort();
            toggleLoading(button, false);
        }
        function beginRechargeQuery(button) {
            cancelRechargeQuery();
            const request = { button, controller: new AbortController() };
            activeRechargeQuery = request;
            toggleLoading(button, true);
            queryStatusMsg.style.display = 'none';
            return request;
        }
        function canRenderRechargeQuery(request) {
            return activeRechargeQuery === request && querySection.checkVisibility() && request.button.checkVisibility();
        }
        for (const input of [queryInput, batchQueryInput]) input?.addEventListener('input', () => {
            cancelRechargeQuery();
            queryStatusMsg.style.display = 'none';
            if (input === batchQueryInput) batchQueryResults.style.display = 'none';
        });
        queryInput.addEventListener('keydown', event => {
            if (event.key !== 'Enter' || event.isComposing || queryBtn.disabled) return;
            event.preventDefault();
            queryBtn.click();
        });
        querySection.querySelector('[role="tablist"]').addEventListener('keydown', event => {
            const index = queryModeButtons.indexOf(event.target);
            if (index < 0 || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
            event.preventDefault();
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? queryModeButtons.length - 1 : 1 - index;
            queryModeButtons[next].click();
            queryModeButtons[next].focus();
        });
        window.addEventListener('pagehide', cancelRechargeQuery);
        window.idRechargeCancelQuery = cancelRechargeQuery;

        batchQueryBtn?.addEventListener('click'`],
    ["            toggleLoading(batchQueryBtn, true);\n            statusMsg.style.display = 'none';",
      "            const request = beginRechargeQuery(batchQueryBtn);\n            batchQueryResults.style.display = 'none';"],
    ["fetch('/api/cdk/query-batch', {\n                    method: 'POST',",
      "fetch('/api/cdk/query-batch', {\n                    signal: request.controller.signal,\n                    method: 'POST',"],
    ["                if (!data.success) return showStatus(data.message || '批量查询失败', 'error');",
      "                if (!canRenderRechargeQuery(request)) return;\n                if (!data.success) return showQueryStatus(data.message || '批量查询失败', 'error');"],
    ["                showStatus('网络请求失败', 'error');\n            } finally {\n                toggleLoading(batchQueryBtn, false);",
      "                if (canRenderRechargeQuery(request)) showQueryStatus('网络请求失败', 'error');\n            } finally {\n                if (activeRechargeQuery === request) toggleLoading(batchQueryBtn, false);"],
    ["return showStatus('请输入要查询的卡密，每行一个', 'error');", "return showQueryStatus('请输入要查询的兑换码，每行一个', 'error');"],
    ["return showStatus('一次最多查询 100 个卡密', 'error');", "return showQueryStatus('一次最多查询 100 个兑换码', 'error');"],
    ["return showStatus('请输入激活码', 'error');", "return showQueryStatus('请输入兑换码', 'error');"],
    ["showStatus(data.message, 'error');\n                }\n            } catch (error) {\n                showStatus('查询失败', 'error');",
      "showQueryStatus(data.message || '未能查询此兑换码', 'error');\n                }\n            } catch (error) {\n                showStatus('查询失败', 'error');"],
    ["            toggleLoading(queryBtn, true);\n            statusMsg.style.display = 'none';",
      "            const request = beginRechargeQuery(queryBtn);"],
    ['fetch(`/api/cdk/query?cdk=${encodeURIComponent(cdk)}`)',
      'fetch(`/api/cdk/query?cdk=${encodeURIComponent(cdk)}`, { signal: request.controller.signal })'],
    ["                if (data.success) {\n                    const statusText",
      "                if (!canRenderRechargeQuery(request)) return;\n                if (data.success) {\n                    const statusText"],
    ["                    const taskSummary = queryTaskSummary(data.data);", `                    const taskSummary = queryTaskSummary(data.data);
                    const reviewBlocked = statusText === '未使用' &&
                        needsSubmissionReview(cdk, await submissionStorageKey(cdk, false));
                    if (!canRenderRechargeQuery(request)) return;`],
    ["                    showStatus(resultHtml, isUsed ? 'error' : 'success', true);", `                    const reviewNote = reviewBlocked
                        ? '<p>上次提交仍待核对，请联系客服确认，勿重复提交。</p>' : '';
                    showQueryStatus(resultHtml + reviewNote, reviewBlocked ? 'error' : 'success', true);`],
    ["if (stageNode.isConnected && queryInput.value.trim() === cdk) stageNode.textContent = label;",
      "if (canRenderRechargeQuery(request) && stageNode.isConnected) stageNode.textContent = label;"],
    ["                showStatus('查询失败', 'error');\n            } finally {\n                toggleLoading(queryBtn, false);",
      "                if (canRenderRechargeQuery(request)) showQueryStatus('查询失败', 'error');\n            } finally {\n                if (activeRechargeQuery === request) toggleLoading(queryBtn, false);"]
  ];
  for (const [anchor, replacement] of replacements) source = replaceOne(source, anchor, replacement);
  return source;
}

function adaptWorkspaceRecharge(source) {
  const progressStart = source.indexOf('<div id="taskProgress"');
  const progressEnd = source.indexOf('<div id="statusMessage"', progressStart);
  if (progressStart < 0 || progressEnd < 0) throw new Error('上游界面缺少充值进度区');
  // Move the native progress and verification nodes together so the same task drives both.
  const taskProgress = source.slice(progressStart, progressEnd);
  const receiptRows = (rows) => rows.map(([label, field]) =>
    `<div><dt>${label}</dt><dd data-receipt-field="${field}">—</dd></div>`).join('');
  const receiptSummary = receiptRows([
    ['订单编号', 'orderNo'], ['目标账号', 'account'], ['充值套餐', 'plan'], ['结果确认时间', 'confirmedAt']
  ]);
  source = replaceOne(source, taskProgress, '');
  source = replaceSection(
    source,
    '<header class="site-hero">',
    '<div id="redeemSection">',
    `
    <div class="workspace-recharge-standalone-title"><h1>ChatGPT 兑换开通</h1><p>资料核对、自动处理、进度可查、套餐锁定。验码后自动匹配套餐，请核对账号再提交。</p></div>
    <main class="recharge-card">
      <header class="workspace-recharge-heading">
        <nav class="tab-nav tabs" aria-label="兑换开通功能">
          <button type="button" class="tab-btn tab active" data-tab="redeem" aria-pressed="true" aria-controls="redeemSection">自助充值</button>
          <button type="button" class="tab-btn tab" data-tab="query" aria-pressed="false" aria-controls="querySection">兑换码查询</button>
          <button type="button" class="tab-btn tab" data-tab="renewal" aria-pressed="false" aria-controls="workspaceRenewal" hidden>续费管理</button>
          <button type="button" class="tab-btn tab" data-tab="guide" aria-pressed="false" aria-controls="workspaceGuide">使用说明</button>
          <button type="button" class="tab-btn tab" data-tab="invoice" aria-pressed="false" aria-controls="workspaceInvoice">发票助手</button>
        </nav>
      </header>
      <div class="workspace-recharge-body">
      <div id="workspaceOperation">
        <div id="flowStepper" hidden></div>
        <p id="paymentRegionHint" hidden></p>
  `
  );
  source = replaceSection(
    source,
    '<div id="step1">',
    '<div id="querySection"',
    `
  <section class="workspace-stock" aria-label="套餐库存">
    <ul id="workspaceStockList" class="workspace-stock-list" aria-live="polite"><li>正在读取库存…</li></ul>
  </section>
  <div class="workspace-recharge-form">
    <section id="step1" class="workspace-recharge-step workspace-code-ticket" aria-labelledby="workspace-code-title">
      <div class="workspace-ticket-art" aria-hidden="true"><i></i></div>
      <div class="workspace-step-header">
        <h2 id="workspace-code-title">验证兑换码</h2>
        <p class="field-hint">实际充值套餐以兑换码绑定结果为准。</p>
      </div>
      <div class="workspace-recharge-field">
        <label for="cdkInput" class="workspace-sr-only">兑换码</label>
        <div class="workspace-code-controls">
          <input type="text" id="cdkInput" placeholder="在此输入或粘贴兑换码" maxlength="32" autocomplete="off" spellcheck="false" aria-describedby="workspaceCodeFeedback">
          <div class="workspace-code-actions">
            <div class="workspace-clipboard-actions" data-workspace-clipboard="cdkInput">
              <button type="button" class="btn-secondary" data-clear aria-label="清空兑换码" disabled>清空</button>
            </div>
            <button type="button" id="redeemBtn" class="btn-primary"><span class="btn-text">粘贴验证</span>${workspaceIcon('arrow-right')}<span class="loader"></span></button>
            <button type="button" id="backToStep1" class="btn-secondary" hidden>更换兑换码</button>
          </div>
          <p id="workspaceVerifiedPlan" class="workspace-recharge-verified" role="status" hidden></p>
          <div id="workspaceDirectBar" class="workspace-direct-bar" hidden>
            <span class="workspace-direct-label">内部直充</span>
            <div class="workspace-direct-buttons">
              <button type="button" class="btn-secondary workspace-direct-btn" data-direct-plan="plus">直充 Plus</button>
              <button type="button" class="btn-secondary workspace-direct-btn" data-direct-plan="pro100">直充 Pro 100</button>
              <button type="button" class="btn-secondary workspace-direct-btn" data-direct-plan="pro200">直充 Pro 200</button>
              <button type="button" class="btn-secondary workspace-direct-btn" data-direct-plan="pro500">直充 Pro 500</button>
            </div>
          </div>
          <p class="field-hint workspace-clipboard-status" id="cdkInputClipboardStatus" role="status"></p>
          <p class="status-message" id="workspaceCodeFeedback" role="status"></p>
        </div>
      </div>
    </section>
    <section id="step2" class="workspace-recharge-step" aria-labelledby="workspace-account-title">
      <div class="workspace-step-header">
        <h2 id="workspace-account-title">${workspaceIcon('shield-check')}<label for="tokenInput" id="workspaceAccountHeadingText">账号资料（JSON）</label></h2>
        <p class="field-hint">账号资料仅用于本次充值，请勿转发。<a class="workspace-guide-link" href="#workspaceGuide" data-workspace-tab="guide">如何获取账号资料？</a></p>
      </div>
      <div class="workspace-recharge-field workspace-recharge-field--account">
        <div class="workspace-recharge-account">
          <textarea id="tokenInput" placeholder="在此粘贴完整的账号 JSON" rows="4" autocomplete="off" spellcheck="false" aria-describedby="workspaceAccountHint"></textarea>
          <div class="workspace-clipboard-actions" data-workspace-clipboard="tokenInput">
            <button type="button" class="btn-secondary" data-paste aria-label="粘贴账号资料">粘贴</button>
            <button type="button" class="btn-secondary" data-clear aria-label="清空账号资料" disabled>清空</button>
          </div>
          <p class="field-hint" id="tokenInputClipboardStatus" role="status"></p>
          <p id="workspaceAccountHint" class="field-hint" aria-live="polite"></p>
          <div id="workspaceCustomerIntel" class="workspace-customer-intel" hidden aria-live="polite"></div>
        </div>
      </div>
      <div class="workspace-recharge-footer">
        <dl class="workspace-recharge-summary">
          <div class="workspace-account-summary"><dt>目标账号</dt><dd><span id="workspaceAccount">填写后显示</span> <button type="button" id="workspaceCopyEmail" class="workspace-copy-email" aria-label="复制目标账号邮箱" hidden>复制</button></dd></div>
          <div><dt>当前会员</dt><dd id="workspaceMembership">填写后显示</dd></div>
          <div><dt>充值套餐</dt><dd id="workspacePlan">验码后确认</dd></div>
        </dl>
        <button type="button" id="startBtn" class="btn-primary" disabled><span class="btn-text">充值提交</span><span class="loader"></span></button>
      </div>
    </section>
  </div>
  <aside class="workspace-recharge-progress" aria-labelledby="workspace-progress-title">
    <div class="workspace-progress-heading">
      <h2 id="workspace-progress-title">充值进度</h2>
      <p id="workspace-progress-help" hidden>提交后，这里会显示当前处理阶段和结果。</p>
      <span id="flowStatusBadge" class="flow-badge pending" role="status">待开始</span>
    </div>
    <nav class="workspace-result-nav" aria-label="充值进度视图">
      <button type="button" id="workspaceLogTab" aria-pressed="true" aria-controls="workspaceLogPanel">实时步骤</button>
      <button type="button" id="workspaceResultTab" aria-pressed="false" aria-controls="workspaceResultPanel" disabled>充值结果</button>
    </nav>
    <section id="workspaceLogPanel" class="workspace-log" aria-labelledby="workspace-log-title">
      <div class="workspace-log-toolbar">
        <h3 id="workspace-log-title">实时操作记录</h3>
        <p id="workspace-log-help">执行步骤使用原任务的记录时间，页面操作使用本页时间，均为北京时间。向上滚动可暂停跟随。</p>
        <div class="workspace-log-actions">
          <label class="workspace-log-follow"><input id="workspaceLogFollow" type="checkbox" checked>自动滚动</label>
          <button type="button" id="workspaceLogRefresh" class="btn-secondary" disabled>刷新</button>
        </div>
      </div>
      <div class="workspace-progress-idle" role="status">
        <p>提交结果待核对，请用原兑换码查询。</p>
      </div>
      ${taskProgress}
      <div id="workspacePhaseBar" class="workspace-phase-bar" hidden aria-label="执行阶段与耗时">
        <ol class="workspace-phase-list">
          <li data-phase="route"><span>1 选路</span></li>
          <li data-phase="login"><span>2 登录</span></li>
          <li data-phase="pricing"><span>3 定价</span></li>
          <li data-phase="checkout"><span>4 填卡</span></li>
          <li data-phase="payment"><span>5 付款</span></li>
        </ol>
        <span id="workspaceElapsed" class="workspace-elapsed"></span>
      </div>
      <div id="workspaceLogViewport" class="workspace-log-viewport" tabindex="0" role="region" aria-label="本次充值运行日志">
        <div id="workspaceLogEmpty" class="workspace-log-empty">
          <ol class="workspace-flow-outline" aria-label="充值流程">
            <li aria-current="step"><span>验证兑换码</span><small>等待输入</small></li>
            <li><span>核对目标账号</span></li>
            <li><span>提交并查看结果</span></li>
          </ol>
        </div>
        <ol id="workspaceLogEntries" class="workspace-log-entries" role="log" aria-label="本次操作记录" aria-live="polite" aria-relevant="additions"></ol>
      </div>
      <div id="workspaceOutcomeBar" class="workspace-outcome-bar" hidden>
        <p id="workspaceOutcomeText" role="status"></p>
        <p id="workspaceOutcomeDetail" class="workspace-outcome-detail" hidden></p>
        <div class="workspace-outcome-actions">
          <button type="button" id="workspaceRetryBtn" class="btn-primary">原资料重试</button>
          <button type="button" id="workspaceTransferManualBtn" class="btn-primary" hidden>转手动弹窗继续</button>
          <button type="button" id="workspaceCopyPendingBtn" class="btn-primary" hidden>复制核对信息</button>
          <button type="button" id="workspaceQueryCodeBtn" class="btn-secondary" hidden>查询该兑换码</button>
          <button type="button" id="workspaceUnlockEditBtn" class="btn-secondary">修改账号 / 换码</button>
          <button type="button" id="workspaceNextOrderBtn" class="btn-secondary">清空开始下一笔</button>
        </div>
      </div>
      <div class="workspace-log-footer">
        <span id="workspaceLogStatus" role="status">等待验证兑换码</span>
        <button type="button" id="workspaceLogLatest" class="btn-secondary" hidden>回到最新</button>
      </div>
    </section>
    <section id="workspaceResultPanel" class="workspace-result" aria-labelledby="workspace-result-title" hidden>
      <div class="workspace-result-heading">
        <span class="workspace-result-check" aria-hidden="true">✓</span>
        <h3 id="workspace-result-title">充值成功</h3>
      </div>
      <dl class="workspace-receipt-data">${receiptSummary}</dl>
      <p class="workspace-receipt-renewal" data-receipt-renewal hidden></p>
      <div class="workspace-result-actions">
        <button type="button" id="workspaceReceiptOpen" class="btn-primary" aria-haspopup="dialog">查看充值详情</button>
        <button type="button" data-copy-delivery class="btn-secondary">复制客户交付话术</button>
        <button type="button" data-copy-receipt class="btn-secondary">复制充值信息</button>
        <button type="button" id="workspaceResultReset" class="btn-primary">继续充值下一笔</button>
      </div>
      <p data-receipt-feedback role="status"></p>
    </section>
  </aside>
  <dialog class="workspace-receipt-dialog" id="workspaceReceiptDialog" aria-labelledby="workspace-receipt-title">
    <header><h2 id="workspace-receipt-title">充值详情</h2><button type="button" id="workspaceReceiptClose" class="btn-secondary" autofocus>关闭</button></header>
    <div class="workspace-receipt-body">
      <div class="workspace-receipt-completion"><span class="workspace-result-check" aria-hidden="true">✓</span><strong>充值成功</strong><span>100%</span></div>
      <progress value="100" max="100" aria-label="充值完成进度"></progress>
      <dl class="workspace-receipt-data">${receiptSummary}${receiptRows([['当前状态', 'status']])}</dl>
      <p class="workspace-receipt-renewal" data-receipt-renewal hidden></p>
      <details class="workspace-receipt-more">
        <summary>兑换码及支付卡尾号</summary>
        <dl class="workspace-receipt-data">${receiptRows([['兑换码尾号', 'cardTail'], ['支付卡尾号', 'paymentTail'], ['充值方式', 'method'], ['页面参考号（非订单号）', 'reference']])}</dl>
      </details>
    </div>
    <footer>
      <p data-receipt-feedback role="status"></p>
      <button type="button" data-copy-delivery class="btn-secondary">复制客户交付话术</button>
      <button type="button" data-copy-receipt class="btn-primary">复制订单信息</button>
    </footer>
  </dialog>
</div>
  `
  );
  source = replaceSection(
    source,
    '        </main>\n\n        <details class="faq-panel">',
    '    </div>\n\n    <script>',
    `</div><section id="workspaceRenewal" aria-label="续费管理" hidden>${renewalManagementPanel}</section>${workspaceGuide}<section id="workspaceInvoice" aria-label="发票助手" hidden>${workspaceInvoicePanel}</section></div></main>`
  );
  return adaptWorkspaceRechargeScript(source);
}

function adaptWorkspaceRechargeScript(source) {
  const replace = (anchor, value) => {
    source = replaceOne(source, anchor, value);
  };
  replace("        const step1 = document.getElementById('step1');", '');
  replace(
    "        let verifiedCdk = '';",
    `
        let currentOperation = 'redeem';
        let verifiedCdk = '';
        const accountHint = document.getElementById('workspaceAccountHint');
        const plan = document.getElementById('workspacePlan');
        const verifiedPlan = document.getElementById('workspaceVerifiedPlan');
        const workspaceUi = (${setupRedemptionWorkspace.toString()})({
            labels: ${JSON.stringify(cardPlanLabels)}, presentation: (${createRedemptionPresentation.toString()})(${JSON.stringify(cardPlanLabels)}),
            readTask: readRechargeTask, decodeClaims: decodeJwtPart,
            reset: () => resetRedeemFlow()
        });
        (${setupWorkspaceInvoice.toString()})({
            validateSessionInput, checkUrl: '${prefix}/api/public/subscription/check'
        });
        const outcomeBar = document.getElementById('workspaceOutcomeBar');
        const outcomeText = document.getElementById('workspaceOutcomeText');
        const outcomeDetail = document.getElementById('workspaceOutcomeDetail');
        const retryOutcomeBtn = document.getElementById('workspaceRetryBtn');
        const transferManualBtn = document.getElementById('workspaceTransferManualBtn');
        const copyPendingBtn = document.getElementById('workspaceCopyPendingBtn');
        const queryCodeBtn = document.getElementById('workspaceQueryCodeBtn');
        const unlockEditBtn = document.getElementById('workspaceUnlockEditBtn');
        const nextOrderBtn = document.getElementById('workspaceNextOrderBtn');
        const directBar = document.getElementById('workspaceDirectBar');
        const customerIntel = document.getElementById('workspaceCustomerIntel');
        let verifiedPlanKey = '';
        let lastSubmittedSessionJson = '';
        let intelTimer = null;
        let intelController = null;
        let intelEmail = '';
        function canUseDirectRecharge() {
            try {
                const role = window.parent?.IDDesignAPI?.state?.actor?.role;
                return Boolean(window.parent?.IDLocalData && (!role || ['admin', 'super'].includes(role)));
            } catch {
                return false;
            }
        }
        function canTransferToManual() {
            try {
                const availableJson = tokenInput.value.trim() || lastSubmittedSessionJson.trim();
                return Boolean(
                    availableJson &&
                    typeof window.parent?.IDDesignAPI?.handoffToManualRecharge === 'function' &&
                    window.parent.IDDesignAPI.canVisit('recharge/start')
                );
            } catch {
                return false;
            }
        }
        function syncDirectBar() {
            if (!directBar) return;
            directBar.hidden = !canUseDirectRecharge() || Boolean(verifiedCdk);
        }
        syncDirectBar();
        if (directBar) {
            directBar.addEventListener('click', async (event) => {
                const btn = event.target.closest('[data-direct-plan]');
                if (!btn || btn.disabled || verifiedCdk || redeemBtn.disabled) return;
                const planType = btn.dataset.directPlan;
                const buttons = [...directBar.querySelectorAll('[data-direct-plan]')];
                const originalLabel = btn.textContent;
                buttons.forEach(b => { b.disabled = true; });
                btn.textContent = '生成中…';
                clearCodeFeedback();
                try {
                    const res = await fetch(new URL('api/local/command-center/direct-cdk', window.location.origin), {
                        method: 'POST', credentials: 'same-origin', cache: 'no-store',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ planType })
                    });
                    const payload = await res.json().catch(() => ({}));
                    if (!res.ok || !payload?.cdk) throw new Error(payload?.error || '内部直充发码失败');
                    cdkInput.value = payload.cdk;
                    cdkInput.dispatchEvent(new Event('input', { bubbles: true }));
                    cdkInput.dispatchEvent(new Event('workspace-verify'));
                } catch (err) {
                    showStatus(err?.message || '内部直充发码失败，请重试', 'error');
                } finally {
                    btn.textContent = originalLabel;
                    buttons.forEach(b => { b.disabled = false; });
                }
            });
        }
        function parseTokenExpiryInfo(session) {
            if (!session || typeof session !== 'object') return null;
            let expMs = NaN;
            const access = String(session.accessToken || session.access_token || '');
            if (access.split('.').length >= 2) {
                try {
                    const claims = decodeJwtPart(access.split('.')[1]);
                    if (Number.isFinite(Number(claims?.exp))) expMs = Number(claims.exp) * 1000;
                } catch {}
            }
            if (!Number.isFinite(expMs) && session.expires) {
                expMs = Date.parse(String(session.expires));
            }
            if (!Number.isFinite(expMs)) return null;
            const diffHours = (expMs - Date.now()) / 3_600_000;
            if (diffHours <= 0) return { level: 'danger', text: 'Token 已过期，请重新获取 JSON' };
            if (diffHours < 24) return { level: 'warn', text: 'Token 即将过期（剩 ' + Math.max(1, Math.round(diffHours)) + ' 小时）' };
            return { level: 'ok', text: 'Token 有效（剩 ' + Math.floor(diffHours / 24) + ' 天）' };
        }
        function renderCustomerIntel(tokenInfo, lookupData, loading = false) {
            if (!customerIntel) return;
            const chips = [];
            if (tokenInfo) {
                chips.push({ level: tokenInfo.level, text: tokenInfo.text });
            }
            if (loading) {
                chips.push({ level: 'muted', text: '正在反查历史客户与订单…' });
            } else if (lookupData?.found) {
                if (lookupData.customer) {
                    const c = lookupData.customer;
                    const who = ['老客 · ' + c.name, c.contact].filter(Boolean).join('（') + (c.contact ? '）' : '');
                    chips.push({ level: 'primary', text: who });
                }
                if (lookupData.history?.totalOrders > 0) {
                    const last = lookupData.lastOrder;
                    const lastPrice = last && last.saleAmount ? (' (' + last.saleAmount + ' ' + last.saleCurrency + ')') : '';
                    const lastExp = last && last.expiry ? (' · 到期 ' + last.expiry) : '';
                    const lastSummary = last
                        ? ('历史 ' + lookupData.history.totalOrders + ' 单 · 上次 ' + [last.product, last.plan].filter(Boolean).join(' ') + lastPrice + lastExp)
                        : ('历史 ' + lookupData.history.totalOrders + ' 单');
                    chips.push({ level: 'ok', text: lastSummary });
                }
                if (lookupData.inventoryMatch) {
                    const inv = lookupData.inventoryMatch;
                    chips.push({ level: 'muted', text: inv.kind + (inv.queryCode ? ' · 查询码 ' + inv.queryCode : '') });
                }
            } else if (lookupData && lookupData.found === false) {
                chips.push({ level: 'muted', text: '新账号 · 暂无历史订单' });
            }
            if (!chips.length) {
                customerIntel.hidden = true;
                customerIntel.replaceChildren();
                return;
            }
            customerIntel.hidden = false;
            customerIntel.replaceChildren(...chips.map(item => {
                const span = document.createElement('span');
                span.className = 'workspace-intel-chip';
                span.dataset.level = item.level;
                span.textContent = item.text;
                return span;
            }));
        }
        function scheduleCustomerIntel(session, validEmail) {
            clearTimeout(intelTimer);
            intelController?.abort();
            intelController = null;
            if (!session || !validEmail) {
                intelEmail = '';
                renderCustomerIntel(null, null, false);
                return;
            }
            const tokenInfo = parseTokenExpiryInfo(session);
            let localEnabled = false;
            try { localEnabled = Boolean(window.parent?.IDLocalData); } catch {}
            if (!localEnabled) {
                renderCustomerIntel(tokenInfo, null, false);
                return;
            }
            intelEmail = validEmail;
            renderCustomerIntel(tokenInfo, null, true);
            intelTimer = setTimeout(async () => {
                const controller = new AbortController();
                intelController = controller;
                try {
                    const res = await fetch(new URL('api/local/command-center/customer-lookup?email=' + encodeURIComponent(validEmail), window.location.origin), {
                        credentials: 'same-origin', cache: 'no-store',
                        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)])
                    });
                    if (controller !== intelController || intelEmail !== validEmail) return;
                    if (!res.ok) { renderCustomerIntel(tokenInfo, null, false); return; }
                    const data = await res.json().catch(() => null);
                    if (controller !== intelController || intelEmail !== validEmail) return;
                    renderCustomerIntel(tokenInfo, data && typeof data.found === 'boolean' ? data : null, false);
                } catch {
                    if (controller === intelController && intelEmail === validEmail) renderCustomerIntel(tokenInfo, null, false);
                }
            }, 150);
        }
        function formatWorkspaceDiagnostics(diagnostics) {
            if (!diagnostics || typeof diagnostics !== 'object') return '';
            const parts = [];
            if (typeof diagnostics.summary === 'string' && diagnostics.summary.trim()) parts.push(diagnostics.summary.trim());
            const tags = [];
            if (diagnostics.accountVerifiedFree) tags.push('已核实账号未扣费');
            if (diagnostics.cdkRolledBack) tags.push('兑换码已自动退回未使用');
            if (tags.length) parts.push(tags.join(' · '));
            return parts.join(' ');
        }
        function setWorkspaceOutcome(mode, message, diagnostics) {
            if (!outcomeBar) return;
            if (!mode) {
                outcomeBar.hidden = true;
                delete outcomeBar.dataset.state;
                outcomeText.textContent = '';
                if (outcomeDetail) { outcomeDetail.textContent = ''; outcomeDetail.hidden = true; }
                if (transferManualBtn) transferManualBtn.hidden = true;
                return;
            }
            outcomeBar.hidden = false;
            outcomeBar.dataset.state = mode;
            outcomeText.textContent = message || '';
            const detail = formatWorkspaceDiagnostics(diagnostics);
            if (outcomeDetail) {
                outcomeDetail.textContent = detail;
                outcomeDetail.hidden = !detail;
            }
            const isFailed = mode === 'failed';
            retryOutcomeBtn.hidden = !isFailed;
            unlockEditBtn.hidden = !isFailed;
            copyPendingBtn.hidden = isFailed;
            queryCodeBtn.hidden = isFailed;
            if (transferManualBtn) transferManualBtn.hidden = !canTransferToManual();
            nextOrderBtn.textContent = isFailed ? '清空开始下一笔' : '开始下一笔（清空当前）';
        }
        retryOutcomeBtn?.addEventListener('click', () => {
            if (!startBtn.disabled) startBtn.click();
        });
        transferManualBtn?.addEventListener('click', () => {
            if (!canTransferToManual()) return;
            const rawJson = tokenInput.value.trim() ? tokenInput.value : lastSubmittedSessionJson;
            lastSubmittedSessionJson = '';
            const email = document.getElementById('workspaceAccount')?.textContent || '';
            window.parent.IDDesignAPI.handoffToManualRecharge({
                json: rawJson,
                plan: verifiedPlanKey || '',
                email: email && email !== '填写后显示' ? email : '',
                reason: outcomeDetail?.textContent || outcomeText?.textContent || ''
            });
        });
        unlockEditBtn?.addEventListener('click', () => {
            setWorkspaceOutcome('');
            setWorkspaceVerified(false);
            verifiedCdk = '';
            verifiedPlanKey = '';
            syncDirectBar();
            cdkInput.focus();
        });
        nextOrderBtn?.addEventListener('click', () => {
            resetRedeemFlow();
            workspaceUi.invalidateStock();
            cdkInput.focus();
        });
        copyPendingBtn?.addEventListener('click', async () => {
            const email = document.getElementById('workspaceAccount')?.textContent || '';
            const text = ['状态：开通结果待核对', verifiedCdk ? '兑换码：' + verifiedCdk : '', email && email !== '填写后显示' ? '目标账号：' + email : ''].filter(Boolean).join('\\n');
            try {
                await navigator.clipboard.writeText(text);
                outcomeText.textContent = '已复制核对信息，可前往「兑换码查询」跟踪进度。';
            } catch {
                outcomeText.textContent = '复制失败，请记录原兑换码后到「兑换码查询」跟踪进度。';
            }
        });
        queryCodeBtn?.addEventListener('click', () => {
            if (verifiedCdk) queryInput.value = verifiedCdk;
            window.idRechargeSelect?.('query');
        });
        function setWorkspaceVerified(verified) {
            document.getElementById('workspace-code-title').textContent = verified ? '兑换码已验证' : '验证兑换码';
            cdkInput.readOnly = verified;
            redeemBtn.hidden = verified;
            backToStep1.hidden = !verified;
            syncDirectBar();
            syncRechargeAccountLock();
        }
        function updateConfirmation() {
            const result = validateSessionInput(tokenInput.value, { silent: true });
            const parsed = parseSessionJsonInput(tokenInput.value);
            workspaceUi.showAccount(parsed, result.valid ? result.email : '');
            accountHint.textContent = tokenInput.value.trim() && !result.valid ? result.message : '';
            scheduleCustomerIntel(result.valid ? parsed : null, result.valid ? result.email : '');
            if (transferManualBtn && !outcomeBar.hidden) transferManualBtn.hidden = !canTransferToManual();
            startBtn.disabled = !verifiedCdk || !result.valid || submissionLocked();
        }
        function showExistingTaskAccount() {
            tokenInput.value = '';
            accountHint.textContent = '';
            scheduleCustomerIntel(null, '');
            workspaceUi.showAccount(null, '', '未取得');
        }
  `
  );
  replace(
    "const START_DEFAULT_TEXT = '确认并启动自动化开通';",
    "const START_DEFAULT_TEXT = '充值提交';"
  );
  replace("cdk_ok: '待提交 Session'", "cdk_ok: '待核对账号'");
  replace(
    "                const tab = btn.dataset.tab;",
    `
                for (const tabButton of tabButtons)
                    tabButton.setAttribute('aria-pressed', String(tabButton === btn));
                const tab = btn.dataset.tab;
                queueMicrotask(() => window.idWorkspaceVisibilityChanged?.());
                const showGuide = tab === 'guide';
                const showRenewal = tab === 'renewal';
                const showInvoice = tab === 'invoice';
                const renewalPanel = document.getElementById('workspaceRenewal');
                const invoicePanel = document.getElementById('workspaceInvoice');
                if (!renewalPanel.hidden && !showRenewal) window.idRechargeRenewalManagement?.clear();
                if (!invoicePanel.hidden && !showInvoice) window.idRechargeInvoice?.clear();
                renewalPanel.hidden = !showRenewal;
                invoicePanel.hidden = !showInvoice;
                document.getElementById('workspaceGuide').hidden = !showGuide;
                document.getElementById('workspaceOperation').hidden = showGuide || showRenewal || showInvoice;
                flowStatusBadge.hidden = tab !== 'redeem';
                if (showGuide || showRenewal || showInvoice || tab === currentOperation) return;
                currentOperation = tab;
  `
  );
  replace("redeemSection.style.display = 'block';", "redeemSection.style.display = 'grid';");
  replace(
    "                    querySection.style.display = 'block';",
    `
                    querySection.style.display = 'block';
                    if (verifiedCdk && !queryInput.value.trim()) queryInput.value = verifiedCdk;
  `
  );
  source = replaceSection(
    source,
    'function applyTokenInput(',
    "redeemBtn.addEventListener('click'",
    `
        tokenInput.addEventListener('input', updateConfirmation);
        const codeFeedback = document.getElementById('workspaceCodeFeedback');
        function clearCodeFeedback() {
            codeFeedback.textContent = '';
            codeFeedback.style.display = 'none';
        }
        cdkInput.addEventListener('input', clearCodeFeedback);
        cdkInput.addEventListener('keydown', (event) => {
            if (event.key === 'Enter' && !event.isComposing && !redeemBtn.disabled && !redeemBtn.hidden) {
                event.preventDefault();
                cdkInput.dispatchEvent(new Event('workspace-verify'));
            }
        });
  `
  );
  replace(
    "redeemBtn.addEventListener('click', async () => {",
    "cdkInput.addEventListener('workspace-verify', async () => {\n            if (redeemBtn.disabled || cdkInput.readOnly || redeemBtn.hidden) return;"
  );
  replace(
    '            toggleLoading(redeemBtn, true);',
    `
            redeemBtn.disabled = true;
            cdkInput.readOnly = true;
            clearCodeFeedback();
            window.idRechargeWorkspaceLog?.reset();
            window.idRechargeWorkspaceLog?.state('verifying');
            window.idRechargeWorkspaceLog?.record('开始验证兑换码。');
            toggleLoading(redeemBtn, true);
  `
  );
  replace(
    "            resetRedeemFlow();\n        });\n\n        let socket = null;",
    `            const draft = submissionLocked() ? '' : tokenInput.value;
            resetRedeemFlow();
            if (draft) {
                tokenInput.value = draft;
                tokenInput.dispatchEvent(new Event('input', { bubbles: true }));
            }
            cdkInput.focus();
        });

        let socket = null;`
  );
  replace(
    '                    verifiedCdk = cdk;',
    `
                    verifiedCdk = cdk;
                    const planType = data.data?.plan_type;
                    verifiedPlanKey = Object.hasOwn(PLAN_LABELS, planType) ? planType : '';
                    const matchedPlan = Object.hasOwn(PLAN_LABELS, planType)
                        ? (typeof data.data.plan_label === 'string' && data.data.plan_label.trim()) || PLAN_LABELS[planType]
                        : '';
                    setWorkspaceVerified(true);
                    plan.textContent = matchedPlan || '套餐待确认';
                    verifiedPlan.textContent = matchedPlan ? '已锁定套餐 · ' + matchedPlan : '套餐待确认';
                    verifiedPlan.hidden = false;
                    window.idRechargeWorkspaceLog?.receipt(matchedPlan
                        ? '兑换码验证通过，已确认套餐。' : '兑换码验证通过，套餐待确认。');
                    window.idRechargeWorkspaceLog?.state('verified');
  `
  );
  source = source
    .replaceAll("step1.style.display = 'none';", '')
    .replaceAll("step2.style.display = 'block';", '');
  source = replaceSection(
    source,
    "updateFlowUI(2, 'cdk_ok');",
    '} else {\n                    showStatus(data.message',
    `
                    updateFlowUI(2, needsSubmissionReview() ? 'manual' : 'cdk_ok');
                    updateConfirmation();
                    if (needsSubmissionReview()) {
                        showExistingTaskAccount();
                        queryInput.value = verifiedCdk;
                        setButtonText(startBtn, '待核对');
                        showStatus('该兑换码有待核对的提交，请先查询。', 'error');
                    } else {
                        statusMsg.style.display = 'none';
                    }
  `
  );
  replace(
    "                    showStatus(data.message || '兑换码无效或已使用', 'error');",
    `                    window.idRechargeWorkspaceLog?.receipt('兑换码未通过校验，请查看页面提示。', 'review');
                    window.idRechargeWorkspaceLog?.state('idle');
                    showStatus(data.message || '兑换码无效或已使用', 'error');`
  );
  replace(
    "                showStatus('网络请求失败', 'error');\n            } finally {\n                toggleLoading(redeemBtn, false);",
    `                window.idRechargeWorkspaceLog?.record('暂时无法读取兑换码校验结果。', 'review');
                window.idRechargeWorkspaceLog?.state('idle');
                showStatus('网络请求失败', 'error');
            } finally {
                toggleLoading(redeemBtn, false);`
  );
  replace(
    '                toggleLoading(redeemBtn, false);',
    `
                toggleLoading(redeemBtn, false);
                redeemBtn.disabled = false;
                if (!verifiedCdk) cdkInput.readOnly = false;
  `
  );
  replace(
    "            startBtn.disabled = false;\n            setButtonText(startBtn, START_DEFAULT_TEXT);\n            step2.style.display = 'none';\n            step1.style.display = 'block';",
    `
            startBtn.disabled = true;
            setButtonText(startBtn, START_DEFAULT_TEXT);
            verifiedPlanKey = '';
            lastSubmittedSessionJson = '';
            setWorkspaceVerified(false);
            setWorkspaceOutcome('');
            workspaceUi.showAccount(null, '');
            scheduleCustomerIntel(null, '');
            workspaceUi.clearResult();
            workspaceUi.invalidateStock();
            accountHint.textContent = '';
            clearCodeFeedback();
            plan.textContent = '验码后确认';
            verifiedPlan.hidden = true;
            verifiedPlan.textContent = '';
  `
  );
  source = replaceSection(
    source,
    "const infoDiv = document.getElementById('redeemCdkInfo');",
    'if (!preserveStatus)',
    ''
  );
  return source;
}

function adaptSubscriptionPage(source) {
  // Keep the pinned validator and subscription request contract. Only adapt the browser lifecycle.
  source = replaceOne(source, '<textarea id="sessionInput"',
    '<textarea id="sessionInput" autocomplete="off" spellcheck="false"');
  source = replaceOne(source, '<div id="statusMessage" class="status-message"></div>',
    '<div id="statusMessage" class="status-message" role="status"></div>');
  source = replaceOne(source, '查询完成后可在下方打开官方账单页面。', '也可以直接使用下方的官方账单入口。');
  source = replaceSection(source, '            <section id="resultSection"', '            <details class="subscription-guide-panel">', `
            <section id="resultSection" class="subscription-result" style="display: none;">
                <div class="subscription-result-head">
                    <h2>订阅信息</h2>
                    <span id="activeBadge" class="flow-badge"></span>
                </div>
                <div id="resultCard" class="query-result-card"></div>
            </section>
            <div class="subscription-actions subscription-billing-actions">
                <a id="billingLink" href="https://chatgpt.com/account/manage" target="_blank" rel="noopener noreferrer"
                    class="btn-secondary action-link-btn">
                    <svg class="icon" aria-hidden="true"><use href="#i-external-link"></use></svg>
                    打开 OpenAI 账单页面
                </a>
            </div>
  `);
  source = replaceOne(source, "        const billingLink = document.getElementById('billingLink');", `
        let subscriptionRequest;

        function clearSubscriptionQuery() {
            subscriptionRequest?.abort();
            subscriptionRequest = undefined;
            resultSection.style.display = 'none';
            resultCard.replaceChildren();
            activeBadge.textContent = '';
            showStatus('');
            setLoading(false);
        }

        sessionInput.addEventListener('input', clearSubscriptionQuery);
        window.idRechargeClearTransient = () => {
            sessionInput.value = '';
            clearSubscriptionQuery();
        };
        window.addEventListener('pagehide', window.idRechargeClearTransient);
  `);
  source = replaceOne(source, '            const sessionCheck = validateSessionInput(sessionInput.value);',
    '            if (subscriptionRequest) return;\n            const sessionCheck = validateSessionInput(sessionInput.value);');
  source = replaceOne(source, '            setLoading(true);',
    '            const request = new AbortController();\n            subscriptionRequest = request;\n            setLoading(true);');
  source = replaceOne(source, "fetch('/api/public/subscription/check', {\n                    method: 'POST',",
    "fetch('/api/public/subscription/check', {\n                    method: 'POST',\n                    signal: AbortSignal.any([request.signal, AbortSignal.timeout(50000)]),");
  source = replaceOne(source, '                if (!parsed.ok) {\n                    throw new Error(parsed.message);',
    '                if (subscriptionRequest !== request) return;\n                if (!parsed.ok) {\n                    throw new Error(parsed.message);');
  source = replaceOne(source, "                    throw new Error(payload.message || '查询失败');", `
                    if (response.status === 401) {
                        if (payload.message === '请通过统一账号登录') {
                            window.idRechargeClearTransient();
                            showStatus('ID 系统登录已失效，请重新登录后再查询。', 'error');
                            window.idRechargeReport('session-expired');
                            return;
                        }
                        if (payload.message === '服务认证无效')
                            throw new Error('充值服务认证失败，请联系管理员。');
                        if (payload.message === 'Session 无效或已过期，请重新获取 Session') {
                            showStatus('OpenAI 拒绝了本次订阅查询（401）。请在 ChatGPT 退出并重新登录，再点「获取 Session」复制新的 Session 后查询。', 'error');
                            const chatgptLink = document.createElement('a');
                            chatgptLink.href = 'https://chatgpt.com/';
                            chatgptLink.target = '_blank';
                            chatgptLink.rel = 'noopener noreferrer';
                            chatgptLink.textContent = '打开 ChatGPT';
                            statusMessage.append(' ', chatgptLink);
                            return;
                        }
                        throw new Error('订阅查询未获授权（401），请核对登录状态。');
                    }
                    throw new Error(payload.message || '查询失败');
  `);
  source = replaceOne(source, "                showStatus(error.message || '查询失败，请稍后重试', 'error');\n            } finally {\n                setLoading(false);", `
                if (subscriptionRequest === request) {
                    const message = error.name === 'TimeoutError'
                        ? '订阅查询超时，可以重新查询或打开官方账单页面。'
                        : (error.message || '查询失败，请稍后重试');
                    showStatus(message, 'error');
                }
            } finally {
                if (subscriptionRequest === request) {
                    subscriptionRequest = undefined;
                    setLoading(false);
                }
  `);
  source = replaceOne(source, "            billingLink.href = data.billingPageUrl || 'https://chatgpt.com/account/manage';", '');
  source = replaceOne(source, '                const snippet = text.replace(/\\s+/g, \' \').slice(0, 120);\n', '');
  source = replaceOne(source, 'message: `服务器响应异常 (${response.status})${snippet ? `：${snippet}` : \'\'}`',
    'message: `订阅查询服务响应异常（${response.status}），请稍后重试。`');
  source = replaceSection(source, '        function renderRow(', 'function renderResult(data)', `        function renderRow(label, value) {
            const row = document.createElement('div');
            const title = document.createElement('span');
            const detail = document.createElement('strong');
            row.className = 'query-row';
            title.textContent = label;
            detail.textContent = value;
            row.append(title, detail);
            return row;
        }
  `);
  source = replaceOne(source, "resultCard.innerHTML = rows.map(([label, value]) => renderRow(label, value)).join('');",
    'resultCard.replaceChildren(...rows.map(([label, value]) => renderRow(label, value)));');
  return source;
}

function adaptHtml(source, kind, renewalScript) {
  if (kind === 'redeem' || kind === 'workspace') source = adaptRedeemHtml(source);
  if (kind === 'workspace') source = adaptWorkspaceRecharge(source);
  if (kind === 'redeem' || kind === 'workspace') {
    source = adaptRedeemSubmission(source, kind === 'workspace');
    source = adaptRechargeProgress(source, kind === 'workspace');
    source = adaptRedeemQueries(source);
  }
  if (kind === 'subscription') source = adaptSubscriptionPage(source);
  source = source
    .replace(/^[ \t]*<link\b[^>]*https:\/\/fonts\.(?:googleapis|gstatic)\.com[^>]*>\s*$/gm, '')
    .replaceAll('src="https://unpkg.com/lucide@latest"', 'src="' + prefix + '/lucide.js"')
    .replace(
      /(href|src)="\/(favicon\.svg|admin\.css|style\.css|admin\.js|subscription)(?=["?])/g,
      '$1="' + prefix + '/$2'
    )
    .replaceAll('href="/"', 'href="' + prefix + '/redeem"')
    .replaceAll("location.href='/'", "location.href='" + prefix + "/redeem'")
    .replaceAll('账单地址请在左侧', '账单地址请在上方')
    .replace(
      '<body',
      kind === 'workspace'
        ? '<body data-recharge-view="redeem" data-recharge-workspace'
        : '<body data-recharge-view="' + kind + '"'
    );
  if (kind === 'admin') {
    source = replaceOne(source, '<div class="table-container session-table-container">',
      '<p id="session_list_status" role="status" hidden></p>\n' +
        '                <div class="table-container session-table-container">');
    source = replaceOne(source,
      '可在表格中删除单条任务记录。',
      '已转入人工确认的任务，可在「待人工确认」中核对。');
    source = replaceOne(source,
      '失败后该卡密会被锁定，任何账号都不能再次使用；确认处理后在这里解除。',
      '这里只显示已转入人工确认的记录。确认未扣款、未开通后，可解除锁定，让对应的兑换码重新提交。');
    source = replaceSection(source, '<!-- 第三方代充 API 设置 -->', '<div class="config-grid">', '');
    source = replaceOne(source,
      '                    <button type="button" class="admin-switcher-tab" role="tab" aria-selected="false" data-switcher-tab="orbitcard" onclick="switchAdminSection(\'card-assets\', \'orbitcard\')">Orbitcard 用卡记录</button>\n' +
      '                    <button type="button" class="admin-switcher-tab" role="tab" aria-selected="false" data-switcher-tab="orbitcard-strategy" onclick="switchAdminSection(\'card-assets\', \'orbitcard-strategy\')">Orbitcard 开卡策略</button>\n',
      ''
    );
    source = replaceOne(source,
      '                    <button class="btn btn-success" onclick="toggleCardPoolImportBox()">\n' +
      '                        <i data-lucide="upload"></i>\n' +
      '                        批量导入\n' +
      '                    </button>',
      `                    <div class="card-pool-header-actions">
                        <button type="button" class="btn btn-secondary card-reuse-trigger-btn" id="open_card_reuse_limits_btn" onclick="openCardReuseLimitsDrawer(this)">
                            <i data-lucide="sliders-horizontal"></i>
                            一卡几充设置
                        </button>
                        <button type="button" class="btn btn-secondary" id="open_card_ledger_btn" onclick="openCardLedgerDrawer(this)">
                            <i data-lucide="wallet"></i>
                            单卡账本
                        </button>
                        <button class="btn btn-success" onclick="toggleCardPoolImportBox()">
                            <i data-lucide="upload"></i>
                            批量导入
                        </button>
                        <button type="button" class="btn btn-secondary" id="refresh_card_pool_btn" onclick="refreshHostedCardPool()">
                            <i data-lucide="refresh-cw"></i>
                            刷新
                        </button>
                    </div>`
    );
    source = replaceSection(
      source,
      '            <div class="panel admin-switcher-panel" role="tabpanel" data-switch-panel="orbitcard" hidden>',
      '        <!-- CDK 管理 -->',
      `        </div>
        </div>

        <div id="card_reuse_limits_backdrop" class="card-reuse-drawer-backdrop" hidden onclick="closeCardReuseLimitsDrawer()"></div>
        <aside id="card_reuse_limits_drawer" class="card-reuse-drawer" role="dialog" aria-modal="true" aria-labelledby="card_reuse_limits_title" hidden>
            <div class="card-reuse-drawer-head">
                <div class="title-with-help">
                    <h2 class="panel-title" id="card_reuse_limits_title">一卡几充设置</h2>
                    <details class="title-help">
                        <summary aria-label="查看一卡几充设置说明">ⓘ</summary>
                        <div class="title-description">达到某个套餐上限的银行卡将跳过该套餐。卡片达到所有允许套餐的上限时，列表会显示「已用满」。</div>
                    </details>
                </div>
                <button type="button" class="card-reuse-drawer-close" aria-label="关闭一卡几充设置" onclick="closeCardReuseLimitsDrawer()">
                    <i data-lucide="x"></i>
                </button>
            </div>
            <div class="card-reuse-drawer-body">
                <div class="card-reuse-drawer-list">
                    <div class="card-reuse-plan-card">
                        <div class="card-reuse-plan-info">
                            <span class="plan-badge plan-badge--plus">ChatGPT Plus</span>
                            <p class="card-reuse-hint">允许范围 1–20 次 · 系统默认 4 次</p>
                        </div>
                        <div class="card-reuse-stepper-wrap">
                            <div class="card-reuse-stepper">
                                <button type="button" class="card-reuse-step-btn" aria-label="减少 Plus 上限" onclick="stepCardReuseLimit('plus', -1)">−</button>
                                <input id="card_reuse_limit_plus" class="asset-input card-reuse-input" type="number" min="1" max="20" step="1" value="4" aria-label="ChatGPT Plus 每张卡充值账户数上限" required>
                                <button type="button" class="card-reuse-step-btn" aria-label="增加 Plus 上限" onclick="stepCardReuseLimit('plus', 1)">+</button>
                            </div>
                            <span class="card-reuse-unit">个账户</span>
                        </div>
                    </div>

                    <div class="card-reuse-plan-card">
                        <div class="card-reuse-plan-info">
                            <span class="plan-badge plan-badge--pro">ChatGPT Pro 100</span>
                            <p class="card-reuse-hint">允许范围 1–20 次 · 系统默认 1 次</p>
                        </div>
                        <div class="card-reuse-stepper-wrap">
                            <div class="card-reuse-stepper">
                                <button type="button" class="card-reuse-step-btn" aria-label="减少 Pro 100 上限" onclick="stepCardReuseLimit('pro100', -1)">−</button>
                                <input id="card_reuse_limit_pro100" class="asset-input card-reuse-input" type="number" min="1" max="20" step="1" value="1" aria-label="ChatGPT Pro 100 每张卡充值账户数上限" required>
                                <button type="button" class="card-reuse-step-btn" aria-label="增加 Pro 100 上限" onclick="stepCardReuseLimit('pro100', 1)">+</button>
                            </div>
                            <span class="card-reuse-unit">个账户</span>
                        </div>
                    </div>

                    <div class="card-reuse-plan-card">
                        <div class="card-reuse-plan-info">
                            <span class="plan-badge plan-badge--pro">ChatGPT Pro 200</span>
                            <p class="card-reuse-hint">允许范围 1–20 次 · 系统默认 1 次</p>
                        </div>
                        <div class="card-reuse-stepper-wrap">
                            <div class="card-reuse-stepper">
                                <button type="button" class="card-reuse-step-btn" aria-label="减少 Pro 200 上限" onclick="stepCardReuseLimit('pro200', -1)">−</button>
                                <input id="card_reuse_limit_pro200" class="asset-input card-reuse-input" type="number" min="1" max="20" step="1" value="1" aria-label="ChatGPT Pro 200 每张卡充值账户数上限" required>
                                <button type="button" class="card-reuse-step-btn" aria-label="增加 Pro 200 上限" onclick="stepCardReuseLimit('pro200', 1)">+</button>
                            </div>
                            <span class="card-reuse-unit">个账户</span>
                        </div>
                    </div>

                    <div class="card-reuse-plan-card">
                        <div class="card-reuse-plan-info">
                            <span class="plan-badge plan-badge--pro">ChatGPT Pro 500</span>
                            <p class="card-reuse-hint">允许范围 1–20 次 · 系统默认 1 次</p>
                        </div>
                        <div class="card-reuse-stepper-wrap">
                            <div class="card-reuse-stepper">
                                <button type="button" class="card-reuse-step-btn" aria-label="减少 Pro 500 上限" onclick="stepCardReuseLimit('pro500', -1)">−</button>
                                <input id="card_reuse_limit_pro500" class="asset-input card-reuse-input" type="number" min="1" max="20" step="1" value="1" aria-label="ChatGPT Pro 500 每张卡充值账户数上限" required>
                                <button type="button" class="card-reuse-step-btn" aria-label="增加 Pro 500 上限" onclick="stepCardReuseLimit('pro500', 1)">+</button>
                            </div>
                            <span class="card-reuse-unit">个账户</span>
                        </div>
                    </div>
                </div>

                <div class="card-reuse-rules-notice">
                    <div class="notice-title">用卡规则说明</div>
                    <ul class="notice-list">
                        <li><strong>自动扣款防重：</strong>达到对应套餐上限后卡片自动停用并标记为「已用满」，防止超额扣款。</li>
                        <li><strong>单卡自定义优先：</strong>在列表点击「修改」单独设置的上限优先于本抽屉全局默认。</li>
                        <li><strong>独立自有规则：</strong>由本系统独立控制生效，不依赖任何第三方平台接口。</li>
                    </ul>
                </div>
            </div>
            <div class="card-reuse-drawer-foot">
                <button type="button" class="btn btn-secondary" id="reset_card_reuse_limits_btn" onclick="resetCardReuseLimits()">恢复系统默认</button>
                <div class="card-reuse-actions">
                    <span id="card_reuse_limits_status" role="status" class="card-reuse-status"></span>
                    <button type="button" class="btn btn-primary" id="save_card_reuse_limits_btn" onclick="saveCardReuseLimits()">
                        <i data-lucide="save"></i>
                        保存设置
                    </button>
                </div>
            </div>
        </aside>

        <div id="card_ledger_backdrop" class="card-reuse-drawer-backdrop" hidden onclick="closeCardLedgerDrawer()"></div>
        <aside id="card_ledger_drawer" class="card-reuse-drawer card-ledger-drawer" role="dialog" aria-modal="true" aria-labelledby="card_ledger_title" hidden>
            <div class="card-reuse-drawer-head">
                <div class="title-with-help">
                    <h2 class="panel-title" id="card_ledger_title">单卡资金账本</h2>
                    <details class="title-help">
                        <summary aria-label="查看单卡资金账本说明">ⓘ</summary>
                        <div class="title-description">汇总每张卡的成功扣款笔数、拒付次数、原币总额、按最新汇率估算的人民币成本及关联订单数。不显示完整卡号与安全码。</div>
                    </details>
                </div>
                <button type="button" class="card-reuse-drawer-close" aria-label="关闭单卡资金账本" onclick="closeCardLedgerDrawer()">
                    <i data-lucide="x"></i>
                </button>
            </div>
            <div class="card-reuse-drawer-body">
                <div id="card_ledger_summary" class="card-ledger-summary"></div>
                <p id="card_ledger_status" role="status" class="card-reuse-status"></p>
                <div class="table-container" tabindex="0" role="region" aria-label="单卡资金账本列表">
                    <table class="card-ledger-table">
                        <thead>
                            <tr>
                                <th>卡尾号</th>
                                <th>状态</th>
                                <th>成功 / 拒付</th>
                                <th>原币扣款</th>
                                <th>估算成本 (CNY)</th>
                                <th>关联订单</th>
                            </tr>
                        </thead>
                        <tbody id="card_ledger_body"></tbody>
                    </table>
                </div>
            </div>
            <div class="card-reuse-drawer-foot">
                <button type="button" class="btn btn-secondary" onclick="loadCardLedger()">刷新账本</button>
                <button type="button" class="btn btn-primary" onclick="closeCardLedgerDrawer()">关闭</button>
            </div>
        </aside>

        <!-- CDK 管理 -->`
    );
    source = replaceOne(source,
      '<th width="80px" style="text-align:center">次数</th>',
      '<th width="110px" style="text-align:center">已用/上限</th>'
    );
    source = source.replaceAll('class="admin-switcher-tabs"', 'class="admin-switcher-tabs tabs"')
      .replace(/class="admin-switcher-tab(?=[" ])/g, 'class="tab admin-switcher-tab');
    const telegramPanel = '<div class="panel" style="margin-top: 24px;">\n                <h2 class="panel-title">Telegram 通知</h2>';
    source = replaceOne(source, telegramPanel, telegramPanel.replace('class="panel"', 'class="panel" data-recharge-telegram-form'));
    source = replaceOne(source, 'session-cell-center">卡尾号</th>', 'session-cell-center">银行卡号</th>');
    source = replaceOne(source, '任务 ID、卡尾号', '任务 ID、卡号后四位');
    source = replaceOne(
      source,
      '<th width="200px">卡号</th>',
      '<th width="200px">卡号</th>\n' +
        '                                <th width="110px" scope="col">银行卡类型</th>\n' +
        '                                <th scope="col">允许套餐</th>'
    );
    source = replaceOne(
      source,
      '<div id="card_pool_import_box" class="import-box">\n' +
        '                    <div class="import-box-header">\n' +
        '                        <div class="import-box-title">批量导入银行卡</div>\n' +
        '                    </div>',
      '<div id="card_pool_import_backdrop" class="card-reuse-drawer-backdrop" hidden onclick="closeCardPoolImportDrawer()"></div>\n' +
        '                <div id="card_pool_import_box" class="import-box card-import-drawer" role="dialog" aria-modal="true" aria-labelledby="card_pool_import_title" aria-hidden="true">\n' +
        '                    <div class="import-box-header">\n' +
        '                        <div class="import-box-title" id="card_pool_import_title">批量导入银行卡</div>\n' +
        '                        <button type="button" class="card-reuse-drawer-close" id="card_pool_import_close" aria-label="关闭批量导入" onclick="closeCardPoolImportDrawer()"><i data-lucide="x"></i></button>\n' +
        '                    </div>\n' +
        '                    <div class="card-import-drawer-body">'
    );
    source = replaceOne(
      source,
      '<div class="import-box-tip">\n                        每行一条，格式：<code>卡号|有效期|CVC|持卡人</code>（持卡人可选）。',
      '<div class="import-box-tip" id="card_pool_import_hint">\n' +
        '                        每行一张卡，按 <code>卡号 有效期 CVC 持卡人</code> 的顺序用空格分隔。持卡人可选，也兼容竖线分隔。'
    );
    const cardImportTextarea = source.match(/<textarea id="card_pool_import_text" class="import-textarea"\s+placeholder="[^"]*"><\/textarea>/)?.[0];
    if (!cardImportTextarea) throw new Error('上游界面缺少银行卡批量输入框');
    source = replaceOne(
      source,
      cardImportTextarea,
      '<div class="embedded-field card-pool-import-type">' +
        '<label for="card_pool_import_type">银行卡类型<span class="required" aria-hidden="true"> *</span></label>' +
        '<select id="card_pool_import_type" class="asset-input" required disabled aria-describedby="card_pool_import_type_hint">' +
        '<option value="">请选择银行卡类型</option></select>' +
        '<p id="card_pool_import_type_hint" class="embedded-field-hint">同一批使用所选类型。已有其他类型的重复卡片可在列表修改。</p>' +
        '</div>\n' + cardPlanImportFields + '\n                    <textarea id="card_pool_import_text" class="import-textarea" ' +
        'aria-label="待导入银行卡资料" aria-describedby="card_pool_import_hint" ' +
        'placeholder="卡号 10/30 CVC&#10;卡号 10/30 CVC 持卡人"></textarea>' +
        '<p id="card_pool_import_preview" aria-live="polite">填写银行卡资料后将逐行检查。有效行可先导入。</p>'
    );
    source = replaceOne(source, 'id="card_pool_import_btn" class="btn btn-success"',
      'id="card_pool_import_btn" class="btn btn-success" disabled');
    source = replaceOne(source, '<p id="card_pool_import_result" style=',
      '<p id="card_pool_import_result" role="status" style=');
    source = replaceOne(
      source,
      '                    <div class="import-actions">\n' +
        '                        <button id="card_pool_import_btn" class="btn btn-success" disabled onclick="importCardPool()">',
      '                    </div>\n' +
        '                    <div class="import-actions card-import-drawer-foot">\n' +
        '                        <button type="button" class="btn btn-secondary" onclick="closeCardPoolImportDrawer()">取消</button>\n' +
        '                        <button id="card_pool_import_btn" class="btn btn-success" disabled onclick="importCardPool()">'
    );
    source = replaceOne(source, '<h2 class="panel-title">银行卡列表</h2>', cardPlanToolbar);
    source = replaceOne(
      source,
      '<div style="display:flex; gap:8px; flex-wrap:wrap;">\n' +
        '                        <button type="button" class="btn btn-primary" id="btn_generate_us_addresses" onclick="generateRandomUsAddresses()">\n' +
        '                            <i data-lucide="shuffle"></i>\n' +
        '                            批量生成（10 条）\n' +
        '                        </button>\n' +
        '                        <button type="button" class="btn btn-secondary" onclick="clearUnboundAddresses()" title="删除所有从未支付成功绑定过的地址">\n' +
        '                            <i data-lucide="eraser"></i>\n' +
        '                            清空未绑定\n' +
        '                        </button>\n' +
        '                        <button class="btn btn-success" onclick="showAddressForm()">\n' +
        '                            <i data-lucide="plus"></i>\n' +
        '                            手动新增\n' +
        '                        </button>\n' +
        '                    </div>',
      '<div class="address-pool-header-actions">\n' +
        '                        <button type="button" class="btn btn-primary" id="btn_generate_us_addresses" onclick="generateRandomUsAddresses()">\n' +
        '                            <i data-lucide="shuffle"></i>\n' +
        '                            批量生成（10 条）\n' +
        '                        </button>\n' +
        '                        <button type="button" class="btn btn-danger" id="address_batch_delete_btn" hidden onclick="batchDeleteSelectedAddresses()">删除所选</button>\n' +
        '                        <button type="button" class="btn btn-secondary" id="address_clear_used_btn" onclick="clearUsedAddresses()" title="一键删除所有已使用（已绑定）的地址" disabled>一键清空已使用</button>\n' +
        '                        <button type="button" class="btn btn-secondary" id="address_clear_unused_btn" onclick="clearUnboundAddresses()" title="清空所有未使用的地址">清空未使用</button>\n' +
        '                        <button type="button" class="btn btn-success" onclick="showAddressForm(null, this)">\n' +
        '                            <i data-lucide="plus"></i>\n' +
        '                            手动新增\n' +
        '                        </button>\n' +
        '                    </div>'
    );
    source = replaceOne(
      source,
      '支付结账时优先从地址池随机选取；池为空则系统自动即时生成。持卡人姓名由前台自动化随机生成，无需在此配置。',
      '地址在成功扣款后自动标记为「已使用」且不再重复选取；系统默认开启自动补池（未使用不足 10 条时自动补 20 条），即使池空结账也会即时自动生成，不会因缺地址导致充值失败。持卡人姓名由系统自动生成。'
    );
    source = replaceOne(
      source,
      '<!-- 地址表单（新增/编辑） -->\n                <div id="address_form_box" class="import-box" style="margin-bottom: 16px;">\n' +
        '                    <div class="import-box-header">\n' +
        '                        <div class="import-box-title" id="address_form_title">新增地址模板</div>\n' +
        '                        <button type="button" class="btn-delete" onclick="hideAddressForm()">\n' +
        '                            <i data-lucide="x"></i>\n' +
        '                        </button>\n' +
        '                    </div>',
      '<div class="address-status-bar" id="address_status_bar">\n' +
        '                    <div class="card-pool-status-tabs" id="address_status_tabs" role="tablist" aria-label="免税地址状态分类">\n' +
        '                        <button type="button" class="card-pool-status-tab is-active" role="tab" aria-selected="true" data-address-tab="all">全部 <span class="tab-count" data-address-tab-count="all">0</span></button>\n' +
        '                        <button type="button" class="card-pool-status-tab" role="tab" aria-selected="false" data-address-tab="unused">未使用 <span class="tab-count" data-address-tab-count="unused">0</span></button>\n' +
        '                        <button type="button" class="card-pool-status-tab" role="tab" aria-selected="false" data-address-tab="used">已使用 <span class="tab-count" data-address-tab-count="used">0</span></button>\n' +
        '                    </div>\n' +
        '                    <div class="address-auto-replenish-wrap" id="address_auto_replenish_wrap">\n' +
        '                        <label class="card-plan-select-all" title="全选当前筛选地址"><input type="checkbox" id="address_select_all" aria-label="全选当前列表免税地址"><span>全选</span></label>\n' +
        '                        <button type="button" class="btn btn-secondary address-auto-btn is-active" id="address_auto_replenish_btn" aria-pressed="true" onclick="toggleAddressAutoReplenish()">自动补池：开（&lt;10 补 20）</button>\n' +
        '                        <button type="button" class="btn btn-secondary address-replenish-now-btn" id="address_replenish_now_btn" onclick="triggerAddressReplenishNow()">补齐 20 条</button>\n' +
        '                    </div>\n' +
        '                </div>\n' +
        '                <div id="address_form_backdrop" class="card-reuse-drawer-backdrop" hidden onclick="hideAddressForm()"></div>\n' +
        '                <!-- 地址表单（新增/编辑） -->\n' +
        '                <div id="address_form_box" class="import-box card-import-drawer address-form-drawer" role="dialog" aria-modal="true" aria-labelledby="address_form_title" aria-hidden="true">\n' +
        '                    <div class="import-box-header">\n' +
        '                        <div class="import-box-title" id="address_form_title">新增地址模板</div>\n' +
        '                        <button type="button" class="card-reuse-drawer-close" aria-label="关闭地址表单" onclick="hideAddressForm()">\n' +
        '                            <i data-lucide="x"></i>\n' +
        '                        </button>\n' +
        '                    </div>\n' +
        '                    <div class="card-import-drawer-body">'
    );
    source = replaceOne(
      source,
      '                    <div class="import-actions" style="margin-top: 14px;">\n' +
        '                        <button class="btn btn-success" onclick="hideAddressForm()">取消</button>\n' +
        '                        <button class="btn btn-primary" onclick="submitAddressForm()">',
      '                    </div>\n' +
        '                    <div class="import-actions card-import-drawer-foot">\n' +
        '                        <button type="button" class="btn btn-secondary" onclick="hideAddressForm()">取消</button>\n' +
        '                        <button type="button" class="btn btn-primary" onclick="submitAddressForm()">'
    );
    source = replaceOne(source, '<div id="cdk_import_box" class="import-box">', `
                <div class="cdk-tools">
                    <div class="table-toolbar-filters" role="group" aria-label="激活码查询">
                        <div class="cdk-tool-field"><label for="cdk_search">搜索激活码</label></div>
                        <div class="cdk-tool-field"><label id="cdk_status_label" for="cdk_status_trigger">状态筛选</label></div>
                        <div class="cdk-tool-field"><label id="cdk_filter_plan_label" for="cdk_filter_plan_trigger">套餐筛选</label></div>
                    </div>
                    <div class="cdk-generate" role="group" aria-label="生成激活码">
                        <div class="cdk-tool-field"><label for="cdk_plan_type">生成套餐</label></div>
                        <div class="cdk-tool-field"><label for="cdk_count">数量</label></div>
                    </div>
                </div>
                <div id="cdk_import_box" class="import-box">`);
    for (const [filter, prefix] of [['cdk', 'cdk_status'], ['cdk_plan_type_filter', 'cdk_filter_plan']]) {
      const action = `onclick="toggleFilterMenu('${filter}')"`;
      source = replaceOne(source, `<button class="filter-trigger" ${action}><span>`,
        `<button id="${prefix}_trigger" class="filter-trigger" ${action} aria-labelledby="${prefix}_label ${prefix}_value"><span id="${prefix}_value">`);
    }
    source = replaceOne(source, '<div class="import-box-title">批量导入激活码</div>',
      '<label for="cdk_import_text" class="import-box-title">批量导入激活码</label>');
    source = replaceOne(source, '<button class="btn btn-success" onclick="batchDeleteCDKs()">',
      '<button class="btn btn-danger" onclick="batchDeleteCDKs()">');
    source = replaceOne(source, '<button class="btn btn-primary" onclick="loadCdkList().then(',
      '<button class="btn btn-secondary" onclick="loadCdkList().then(');
    source = replaceOne(
      source,
      '<div class="table-container">\n                    <table class="admin-action-table card-pool-table">',
      cardPoolStatsBar + '\n                <div class="card-pool-type-feedback">' +
        '<span id="card_pool_type_status" role="status"></span>' +
        '<button type="button" id="card_pool_type_retry" class="btn btn-secondary" hidden>重试读取类型</button>' +
        '</div>\n' + cardPlanEditor +
        '\n                <div class="table-container">\n                    <table class="admin-action-table card-pool-table">'
    );
    source = source.replace('每次任务从「启用」的代理中随机抽取。',
      '优先检测标注国家与套餐一致的启用代理，再检测待标注旧代理。实测出口匹配才会创建任务。');
    const proxyTypes = Object.entries(proxyTypeLabels).map(([value, label]) =>
      '<option value="' + value + '">' + label + '</option>').join('');
    source = replaceOne(source,
      '<textarea id="proxy_add_input" rows="6" class="asset-input" style="font-family: ui-monospace, SFMono-Regular, Menlo, monospace; min-height: 130px; resize: vertical;"',
      '<div class="proxy-import-layout"><div class="proxy-import-fields"><div class="proxy-import-field">' +
        '<label for="proxy_add_country">代理国家 <span class="proxy-country-required" aria-hidden="true">*</span></label>' +
        '<select id="proxy_add_country" class="asset-input" required disabled aria-describedby="proxy_add_hint">' +
        '<option value="">正在读取国家选项…</option></select></div><div class="proxy-import-field">' +
        '<label for="proxy_add_type">代理类型 <span class="proxy-country-required" aria-hidden="true">*</span></label>' +
        '<select id="proxy_add_type" class="asset-input" required disabled aria-describedby="proxy_add_hint">' +
        '<option value="">请选择代理类型</option>' + proxyTypes + '</select></div></div>' +
        '<div class="proxy-import-field proxy-import-batch"><label for="proxy_add_input">批量代理地址</label>' +
        '<textarea id="proxy_add_input" rows="4" class="asset-input" aria-describedby="proxy_add_hint" autocomplete="new-password" spellcheck="false"');
    source = replaceOne(source,
      '<div style="display:flex; gap:12px; margin-top: 14px; flex-wrap: wrap; align-items: center;">\n' +
        '                    <button type="button" class="btn btn-primary" onclick="saveProxyPool()">',
      '</div></div><div class="proxy-import-actions">\n' +
        '                    <button type="button" class="btn btn-primary" onclick="saveProxyPool()">');
    source = replaceOne(source, '<span id="proxy_add_hint" style="font-size: 13px; color: var(--text-dim);">',
      '<span id="proxy_add_hint" role="status">');
    source = replaceOne(source, `onclick="document.getElementById('proxy_add_input').value=''"`, 'onclick="clearProxyPoolEditor()"');
    source = replaceOne(source,
      '<div class="panel" style="margin-bottom: 24px;">\n                <div class="panel-header">\n                    <h2 class="panel-title">添加代理</h2>',
      '<div class="proxy-pool-workspace">\n            <div class="panel proxy-pool-entry-panel">\n                <div class="panel-header">\n                    <h2 class="panel-title">添加代理</h2>');
    source = replaceOne(source,
      '<div class="panel">\n                <div class="panel-header">\n                    <h2 class="panel-title">已保存代理</h2>\n                    <div style="display:flex; gap:8px; flex-wrap:wrap;">',
      '<div class="panel proxy-pool-list-panel">\n                <div class="panel-header proxy-pool-list-header">\n                    <h2 class="panel-title">已保存代理</h2>\n                    <div class="proxy-pool-toolbar">\n' +
        '                        <div class="proxy-pool-search">\n' +
        '                            <label class="sr-only" for="proxy_pool_search">搜索代理</label>\n' +
        '                            <input type="search" id="proxy_pool_search" class="asset-input" data-auto-search autocomplete="off" spellcheck="false" placeholder="搜索国家、IP、协议、类型或代理地址…" aria-label="搜索代理">\n' +
        '                        </div>\n' +
        '                        <div class="proxy-pool-batch-actions">\n' +
        '                            <span id="proxy_pool_selected_count" class="proxy-pool-selected-count" role="status">已选 0 条</span>\n' +
        '                            <button type="button" id="proxy_select_all_btn" class="btn btn-secondary proxy-select-all-btn" onclick="toggleSelectAllProxiesButton()" disabled>全选本页</button>\n' +
        '                            <button type="button" id="proxy_pool_batch_delete_btn" class="btn btn-danger" onclick="batchDeleteSavedProxies()" disabled>\n' +
        '                                <i data-lucide="trash-2"></i>\n' +
        '                                批量删除\n' +
        '                            </button>\n' +
        '                        </div>\n' +
        '                        <div class="proxy-pool-header-actions">');
    source = replaceOne(source,
      '<button type="button" class="btn btn-success" onclick="testAllSavedProxies()">\n' +
        '                            <i data-lucide="zap"></i>\n' +
        '                            批量检测活跃\n' +
        '                        </button>\n' +
        '                    </div>\n' +
        '                </div>',
      '<button type="button" class="btn btn-success" onclick="testAllSavedProxies()">\n' +
        '                                <i data-lucide="zap"></i>\n' +
        '                                批量检测活跃\n' +
        '                            </button>\n' +
        '                        </div>\n' +
        '                    </div>\n' +
        '                </div>');
    source = replaceOne(source,
      '<div class="table-container">\n                    <table class="admin-action-table proxy-pool-table">',
      '<div class="proxy-pool-batch-bar" role="toolbar" aria-label="选中代理批量操作">\n' +
        '                        <button type="button" id="proxy_pool_batch_check_btn" class="btn btn-secondary" onclick="batchCheckSavedProxies()" disabled>批量检测选中</button>\n' +
        '                        <select id="proxy_pool_batch_type_select" class="asset-input" aria-label="批量修改代理类型" disabled>\n' +
        '                            <option value="">选择批量类型…</option>' + proxyTypes + '\n' +
        '                        </select>\n' +
        '                        <button type="button" id="proxy_pool_batch_type_btn" class="btn btn-secondary" onclick="batchUpdateSavedProxyTypes()" disabled>应用类型</button>\n' +
        '                    </div>\n' +
        '<p id="proxy_pool_scroll_hint">左右滑动查看完整代理资料</p>\n' +
        '                <div class="table-container" tabindex="0" role="region" aria-label="已保存代理，可横向滚动">\n' +
        '                    <table class="admin-action-table proxy-pool-table">');
    source = replaceOne(source,
      '<th width="72px" style="text-align:center">启用</th>',
      '<th class="proxy-select-cell" style="width:44px; text-align:center"><input type="checkbox" id="proxy_select_all" aria-label="全选当前页代理" onchange="toggleSelectAllProxies(this.checked)"><span class="sr-only">选择</span></th>\n' +
        '                                <th width="72px" style="text-align:center">启用</th>');
    source = replaceOne(source, '<th width="140px">出口 IP</th>',
      '<th scope="col" class="proxy-country-cell">标注国家</th>\n' +
        '                                <th scope="col" class="proxy-type-cell">代理类型</th>\n' +
        '                                <th scope="col" class="proxy-exit-cell">实测出口</th>');
    source = replaceOne(source, '<tbody id="proxy_pool_body">\n                            <tr><td colspan="7">',
      '<tbody id="proxy_pool_body">\n                            <tr><td colspan="10">');
    source = replaceOne(source,
      '<p id="proxy_pool_summary" style="font-size: 13px; color: var(--text-dim); margin-top: 12px;"></p>\n            </div>',
      '            </div>\n            </div>');
    source = source.replace('>支付地区设置</h2>', '>其他流程默认地区</h2>')
      .replace('选择支付地区后，系统将使用对应的币种进行 Stripe 支付。账单地址请在上方「免税地址」页面管理。',
        '此设置保留给其他原有流程。自动充值和支付页面调试统一使用上方套餐线路配置；账单地址仍沿用美国地址库。');
    source = replaceOne(
      source,
      '<label style="margin-bottom: 6px;">plan_name（自动跟随套餐，可手动改）</label>',
      '<label for="checkout_plan_name">套餐代码</label>'
    );
    source = replaceOne(
      source,
      'id="checkout_plan_name" class="asset-input" placeholder="chatgptplusplan" autocomplete="off">',
      'id="checkout_plan_name" class="asset-input" placeholder="chatgptplusplan" autocomplete="off" aria-describedby="checkout-plan-help">\n' +
        '<p id="checkout-plan-help" class="embedded-field-hint">自动跟随套餐，可手动修改。</p>'
    );
    const checkoutRouteHint = '<p id="checkout_region_hint" style="font-size: 12px; color: var(--text-dim); margin-top: 10px;"></p>';
    source = replaceOne(source, checkoutRouteHint, checkoutRouteHint + '\n' + checkoutServerDiagnostic);
    for (const id of ['checkout_debug_log_pre', 'runtime_log_pre']) {
      const pre = '<pre id="' + id + '"';
      source = replaceOne(source, pre,
        '<p id="' + id + '_status" class="runtime-log-status" role="status" hidden></p>\n' + pre);
    }
    source = source.replace(
      /\s*<div class="nav-item" onclick="logoutAdmin\(\)">[\s\S]*?<\/div>/,
      ''
    );
    source = replaceSection(
      source,
      '<div class="panel" style="margin-top: 24px;">\n                <h2 class="panel-title">修改后台密码</h2>',
      '<!-- 支付地区设置 -->',
      ''
    );
    source = replaceOne(source, '<!-- 支付地区设置 -->', routingAdminPanel + '\n<!-- 支付地区设置 -->');
    source = replaceOne(
      source,
      '<div style="display: flex; align-items: center; gap: 12px; margin-top: 18px; flex-wrap: wrap;">\n' +
        '                    <div class="form-group" style="margin-bottom: 0; flex: 1; min-width: 180px; max-width: 280px;">\n' +
        '                        <label style="margin-bottom: 6px;">当前支付地区</label>',
      '<div class="form-group embedded-field-with-actions">\n' +
        '                    <label for="region_selector">默认地区</label>\n' +
        '                    <div class="embedded-control-row">'
    );
    source = replaceOne(
      source,
      '                    </div>\n' +
        '                    <button class="btn btn-primary" style="margin-top: 20px;" onclick="savePaymentRegion()">',
      '                        <button type="button" class="btn btn-primary" onclick="savePaymentRegion()">'
    );
    source = replaceOne(
      source,
      '<span id="region_current_badge" class="status-badge status-success" style="margin-top: 20px;"></span>',
      '    <span id="region_current_badge" class="status-badge status-success" role="status"></span>\n' +
        '                    </div>'
    );
    source = replaceOne(
      source,
      '<div style="display: flex; align-items: center; gap: 12px; margin-top: 16px; flex-wrap: wrap;">\n' +
        '                    <button class="btn btn-primary" onclick="startCheckoutDebug()"',
      '<div class="embedded-control-row embedded-control-row--spaced">\n' +
        '                    <button class="btn btn-primary" onclick="startCheckoutDebug()"'
    );
    source = replaceSection(source,
      '<div class="panel">\n                <h2 class="panel-title">Session</h2>',
      '<div id="logs" class="page-view">', renewalManagementPanel + '\n        </div>\n');
  }
  if (kind === 'admin' || kind === 'workspace') source = replaceOne(source, '</body>', renewalScript + '\n</body>');
  source = source.replace(
    '</head>',
    '<link rel="stylesheet" href="' +
      prefix +
      '/shell.css">\n' +
      '<link rel="stylesheet" href="/title-help.css">\n' +
      '<script src="/title-help.js" defer></script>\n' +
      (kind === 'admin' ? '<script src="/search-input.js" defer></script>\n' : '') +
      '<script src="' +
      prefix +
      '/shell.js"></script>\n</head>'
  );
  return localUrls(source);
}

async function buildCodexdaichongAssets() {
  const [
    redeem,
    admin,
    subscription,
    adminJs,
    adminCss,
    publicCss,
    favicon,
    lucide,
    shell,
    styles,
    routingScript,
    paginationScript,
    paginationStyles,
    designTokens,
    tabStyles
  ] = await Promise.all([
    original('index.html'),
    original('admin.html'),
    original('subscription.html'),
    original('admin.js'),
    original('admin.css'),
    original('style.css'),
    original('favicon.svg'),
    readFile(new URL('vendor/lucide/lucide.min.js', import.meta.url)),
    readFile(new URL('shell.js', import.meta.url)),
    readFile(new URL('shell.css', import.meta.url)),
    readFile(new URL('routing-admin.js', import.meta.url), 'utf8'),
    readFile(new URL('../../../frontend/pagination.js', import.meta.url), 'utf8'),
    readFile(new URL('../../../frontend/pagination.css', import.meta.url), 'utf8'),
    readFile(new URL('../../../frontend/design-tokens.css', import.meta.url), 'utf8'),
    readFile(new URL('../../../frontend/tabs.css', import.meta.url), 'utf8')
  ]);
  const assets = new Map();
  const renewalScript = renewalPanelScript(adminJs);
  for (const [path, source, kind] of [
    ['/redeem', redeem, 'redeem'],
    ['/workspace', redeem, 'workspace'],
    ['/admin', admin, 'admin'],
    ['/subscription', subscription, 'subscription']
  ]) {
    const proxyHelp = '同一批使用所选国家和代理类型，每行录入一条。支持完整代理链接、主机:端口:账号:密码、账号:密码@主机:端口。未带协议默认 SOCKS5。';
    const html = kind === 'admin' ? replaceOne(source,
      '粘贴一条或多条代理 URL（一行一条），点保存后立即写入代理池并在下方列表显示。', proxyHelp)
      .replace('socks5://user:pass@host:port\n', 'socks5://host:port:user:pass\nhost:port:user:pass\n') : source;
    const body = adaptHtml(html, kind, renewalScript);
    assets.set(path, {
      body,
      type: media.html,
      csp: [
        "default-src 'none'",
        ["script-src 'self'", ...inlineHashes(body)].join(' '),
        "script-src-attr 'unsafe-inline'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: blob:",
        "connect-src 'self'",
        "object-src 'none'",
        "base-uri 'none'",
        "frame-ancestors 'self'",
        "form-action 'none'"
      ].join('; ')
    });
  }
  for (const [name, body, kind] of [
    ['admin.js', paginationScript + '\n' + adaptAdminScript(adminJs, routingScript), 'js'],
    ['admin.css', adminCss, 'css'],
    ['style.css', publicCss, 'css'],
    ['favicon.svg', favicon, 'svg'],
    ['lucide.js', lucide, 'js'],
    ['shell.js', shell, 'js'],
    ['shell.css', designTokens + '\n' + paginationStyles + '\n' + tabStyles + '\n' + styles, 'css']
  ])
    assets.set('/' + name, { body, type: media[kind] });
  return assets;
}

export async function loadCodexdaichongAssets({ requireBundle = false } = {}) {
  const path = process.env.ID_CODEXDAICHONG_ASSETS_FILE;
  if (!path && !requireBundle) return buildCodexdaichongAssets();
  try {
    if (!path || !isAbsolute(path)) throw new Error();
    const file = await stat(path);
    if (!file.isFile() || file.size > 8 * 1024 * 1024) throw new Error();
    const { revision, assets } = JSON.parse(await readFile(path, 'utf8'));
    if (revision !== CODEXDAICHONG_REVISION || Object.keys(assets).length !== Object.keys(bundledPaths).length)
      throw new Error();
    const entries = Object.entries(bundledPaths).map(([route, kind]) => {
      const { body, type, csp } = assets[route];
      if (typeof body !== 'string' || !body.length || type !== media[kind] ||
          (kind === 'html' ? typeof csp !== 'string' || !csp.startsWith("default-src 'none'") : csp !== undefined))
        throw new Error();
      return [route, { body, type, ...(csp ? { csp } : {}) }];
    });
    return new Map(entries);
  } catch {
    throw new Error('无法读取当前版本的线上代充页面制品');
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const output = process.argv[2];
    if (process.argv.length !== 3 || !isAbsolute(output))
      throw new Error('请指定代充页面制品的绝对输出路径');
    const assets = await buildCodexdaichongAssets();
    const entries = Array.from(assets, ([route, value]) => [route, { ...value, body: value.body.toString() }]);
    await writeFile(output, JSON.stringify({
      revision: CODEXDAICHONG_REVISION, assets: Object.fromEntries(entries)
    }), { flag: 'wx', mode: 0o644 });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
