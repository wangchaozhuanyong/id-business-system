// Management UI only. Never receives payment-card data or starts a payment.
let rechargeRoutingView;
let rechargeRoutingLoading;
let rechargeRoutingSaving = false;
let rechargeRoutingChecking = false;
let rechargeProxyCountryEdit;
let rechargeProxyTypeEdit;
const routingPlanLabels = { plus: 'Plus', pro100: 'Pro 100', pro200: 'Pro 200', pro500: 'Pro 500' };
let checkoutServerCheck;
let checkoutServerObservation;
let checkoutServerNotice = '';

async function rechargeRoutingRequest(path = '', options = {}) {
    const response = await authFetch('/api/admin/recharge-routing' + path, options);
    const data = await response.json();
    if (!response.ok || !data.success)
        throw Object.assign(new Error(data.message || '套餐线路暂不可用'), { status: response.status });
    return data;
}
function renderRechargeRouting() {
    const view = rechargeRoutingView;
    if (!view) return;
    const modeSelect = document.getElementById('route_execution_mode');
    const savedMode = view.routeMode === 'direct' || view.mode === 'direct' ? 'direct' : 'pool';
    if (modeSelect && modeSelect.dataset.version !== String(view.version)) {
        modeSelect.value = savedMode;
        modeSelect.dataset.version = String(view.version);
    }
    for (const plan of Object.keys(routingPlanLabels)) {
        const select = document.getElementById('route_plan_' + plan);
        if (!select) continue;
        // Preserve unsaved edits during background proxy checks.
        if (select.dataset.version === String(view.version)) continue;
        select.innerHTML = Object.entries(view.regions).map(([code, region]) =>
            '<option value="' + code + '">' + escapeHtml(region.label + '（' + code + '）— ' + region.currency) + '</option>').join('');
        select.value = view.plans[plan];
        select.dataset.version = String(view.version);
    }
    const status = document.getElementById('route_config_status');
    const modeLabel = savedMode === 'direct' ? '本机直连（走电脑代理/TUN，跳过代理池测速）' : '代理池自动选路';
    if (status) status.textContent = '当前模式：' + modeLabel + '；配置版本 ' + view.version + '；账单地址沿用美国（US）。';
    const local = view.checks.find(check => check.proxyId === 0);
    const output = document.getElementById('route_local_status');
    if (output) output.textContent = local
        ? (local.status === 'verified' ? '本机出口实测：' + local.countryCode + (local.ip ? ' (' + local.ip + ')' : '') : '本机出口检测失败') + ' · ' + new Date(local.checkedAt).toLocaleString()
        : '本机出口尚未检测';
    const history = document.getElementById('route_config_history');
    if (history) history.textContent = view.audit.length
        ? '最近修改：' + new Date(view.audit.at(-1).at).toLocaleString() + '；累计 ' + view.auditCount + ' 条配置记录。' : '';
    syncRechargeCheckoutRoute();
    renderRechargeProxyCountries();
    renderRoutePlanReadiness();
}
async function loadRechargeRouting(fresh = false) {
    if (fresh && rechargeRoutingLoading) await rechargeRoutingLoading.catch(() => {});
    if (!rechargeRoutingLoading) rechargeRoutingLoading = rechargeRoutingRequest().then(data => {
        rechargeRoutingView = data; renderRechargeRouting(); return data;
    }).finally(() => { rechargeRoutingLoading = undefined; });
    return rechargeRoutingLoading;
}
async function saveRechargeRouting(button) {
    if (!rechargeRoutingView || rechargeRoutingSaving) return;
    const plans = Object.fromEntries(Object.keys(routingPlanLabels).map(plan =>
        [plan, document.getElementById('route_plan_' + plan).value]));
    const modeSelect = document.getElementById('route_execution_mode');
    const mode = modeSelect?.value === 'direct' ? 'direct' : 'pool';
    const version = rechargeRoutingView.version;
    rechargeRoutingSaving = true; button.disabled = true;
    try {
        rechargeRoutingView = await rechargeRoutingRequest('', { method: 'PUT',
            headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ version, plans, mode }) });
        renderRechargeRouting();
        showMessage(mode === 'direct'
            ? '已保存为「本机直连」模式（请确保电脑代理已开启 TUN 模式并切至目标国家）'
            : '套餐支付线路已保存，新任务按此选路', 'success');
    } catch (error) { showMessage(error.message, 'error'); }
    finally { rechargeRoutingSaving = false; button.disabled = false; }
}
async function checkRechargeLocal(button) {
    button.disabled = true;
    try { await rechargeRoutingRequest('/check-local', { method: 'POST' }); await loadRechargeRouting(); }
    catch (error) { showMessage(error.message, 'error'); await loadRechargeRouting().catch(() => {}); }
    finally { button.disabled = false; }
}
function renderCheckoutServerDiagnostic() {
    const panel = document.getElementById('checkout-server-diagnostic');
    if (!panel) return;
    const view = rechargeRoutingView;
    const plan = document.getElementById('checkout_plan_type').value;
    const country = view?.plans?.[plan];
    const region = view?.regions?.[country];
    const required = region ? region.label + '（' + country + '）' : '';
    const count = Array.isArray(view?.proxyLabels) ? view.proxyLabels.length : null;
    const saved = view?.checks?.find(item => item.proxyId === 0);
    const exit = checkoutServerObservation || (saved?.status === 'verified' ? saved : null);
    const checkedAt = exit?.checkedAt || saved?.checkedAt;
    const time = checkedAt ? new Date(checkedAt) : null;
    const fields = {
        required: required ? required + '／' + region.currency : '—',
        pool: count === null ? '—' : count + ' 条',
        exit: exit ? proxyCountryLabel(exit.countryCode) + ' · ' + exit.ip : '—',
        checked: time && Number.isFinite(time.getTime())
            ? new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'medium', timeZone: 'Asia/Shanghai' }).format(time) : '—'
    };
    for (const [key, value] of Object.entries(fields))
        document.getElementById('checkout-server-' + key).textContent = value;

    const result = document.getElementById('checkout-server-result');
    const button = document.getElementById('checkout-server-check');
    button.disabled = Boolean(checkoutServerCheck);
    button.textContent = checkoutServerCheck ? '检测中…' : '检测服务器直连';
    panel.setAttribute('aria-busy', String(Boolean(checkoutServerCheck)));
    let message = '尚未检测服务器出口。';
    let tone = 'neutral';
    if (checkoutServerCheck) message = '正在检测服务器出口并读取选路配置…';
    else if (checkoutServerNotice) {
        message = checkoutServerNotice;
        tone = 'error';
    } else if (checkoutServerObservation) {
        if (!region || count === null) {
            message = '无法确认套餐或代理池配置，请重新检测。';
            tone = 'error';
        } else {
            const reasons = [];
            const directMode = view.routeMode === 'direct' || view.mode === 'direct';
            if (count > 0 && !directMode) reasons.push('代理池非空，当前规则不允许直连');
            if (exit.countryCode !== country) reasons.push('出口国家不符，套餐要求' + required);
            message = reasons.length ? reasons.join('。') + '。' : '本次检测符合直连条件。启动浏览器调试时会再次核对。';
            tone = reasons.length ? 'warning' : 'success';
        }
    } else if (exit) message = '上方为最近一次记录，点击检测可重新核对。';
    else if (saved?.status === 'failed') {
        message = '最近一次服务器直连检测失败，可以重新检测。';
        tone = 'error';
    }
    result.dataset.tone = tone;
    result.textContent = message;
}

function resetCheckoutServerDiagnostic() {
    checkoutServerCheck?.abort();
    checkoutServerCheck = undefined;
    checkoutServerObservation = undefined;
    checkoutServerNotice = '';
    renderCheckoutServerDiagnostic();
}

async function checkCheckoutServer() {
    if (checkoutServerCheck || window.idRechargeVisible === false ||
        !document.getElementById('checkout_debug').classList.contains('active')) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]);
    checkoutServerCheck = controller;
    checkoutServerNotice = '';
    renderCheckoutServerDiagnostic();
    let measured = false;
    try {
        const result = await rechargeRoutingRequest('/check-local', { method: 'POST', signal });
        if (controller.signal.aborted) return;
        if (result.ok !== true || !/^[A-Z]{2}$/.test(result.countryCode) || typeof result.ip !== 'string' || !result.ip ||
            typeof result.checkedAt !== 'string' || !Number.isFinite(Date.parse(result.checkedAt)))
            throw new Error('出口检测结果不完整');
        checkoutServerObservation = result;
        measured = true;
        const view = await rechargeRoutingRequest('', { signal });
        if (controller.signal.aborted) return;
        if (!rechargeRoutingView || view.version >= rechargeRoutingView.version) {
            rechargeRoutingView = view;
            renderRechargeRouting();
        }
    } catch {
        if (controller.signal.aborted) return;
        const hasPrevious = checkoutServerObservation || rechargeRoutingView?.checks?.some(item => item.proxyId === 0 && item.status === 'verified');
        checkoutServerNotice = measured
            ? '已测得出口，但套餐和代理池未能重新读取，暂时无法判断直连条件。'
            : '服务器直连检测失败，请重试。' + (hasPrevious ? '上方保留上次成功结果。' : '');
    } finally {
        if (checkoutServerCheck === controller) {
            checkoutServerCheck = undefined;
            renderCheckoutServerDiagnostic();
        }
    }
}

function syncRechargeCheckoutRoute() {
    const plan = document.getElementById('checkout_plan_type')?.value || 'plus';
    const select = document.getElementById('checkout_region_selector');
    if (select) {
        select.disabled = true;
        if (rechargeRoutingView) {
            select.innerHTML = Object.entries(rechargeRoutingView.regions).map(([code, region]) =>
                '<option value="' + code + '">' + escapeHtml(region.label + '（' + code + '）— ' + region.currency) + '</option>').join('');
            select.value = rechargeRoutingView.plans[plan];
        }
    }
    const country = rechargeRoutingView?.plans[plan];
    const hint = document.getElementById('checkout_region_hint');
    if (hint) hint.textContent = country ? '按套餐自动选路：' + rechargeRoutingView.regions[country].label + ' / ' + rechargeRoutingView.regions[country].currency : '套餐线路配置尚未载入';
    renderCheckoutServerDiagnostic();
}
function proxyCountryLabel(code) {
    const name = rechargeRoutingView?.proxyCountries?.find(country => country.code === code)?.name;
    return name ? name + '（' + code + '）' : code;
}
function proxyCountryOptions() {
    return '<option value="">请选择代理国家</option>' +
        (rechargeRoutingView?.proxyCountries || []).map(({ code, name }) =>
            '<option value="' + escapeHtml(code) + '">' + escapeHtml(name + '（' + code + '）') + '</option>').join('');
}
function proxySupportsAutoSession() {
    return true;
}
function renderRoutePlanReadiness() {
    const container = document.getElementById('route_plan_readiness');
    const view = rechargeRoutingView;
    if (!container || !view || !Array.isArray(proxyPoolList)) return;
    const labels = new Map((view.proxyLabels || []).map(entry => [entry.proxyId, entry.countryCode]));
    const types = new Map(Array.isArray(view.proxyTypes) ? view.proxyTypes.map(entry => [entry.proxyId, entry.proxyType]) : []);
    const checks = new Map((view.checks || []).map(entry => [entry.proxyId, entry]));
    const directMode = view.routeMode === 'direct' || view.mode === 'direct';
    const localCheck = checks.get(0);
    container.innerHTML = Object.entries(routingPlanLabels).map(([plan, label]) => {
        const country = view.plans?.[plan];
        const region = country && view.regions?.[country] ? view.regions[country].label + '（' + country + '）' : (country || '未配置');
        if (directMode) {
            const matched = localCheck?.status === 'verified' && localCheck.countryCode === country;
            const tone = matched ? 'ok' : 'warning';
            const detail = localCheck?.status === 'verified'
                ? (matched
                    ? '本机直连已匹配（实测 ' + localCheck.countryCode + '，跳过代理池）'
                    : '本机直连出口为 ' + localCheck.countryCode + '（需切电脑代理至 ' + country + '）')
                : '本机直连模式（跳过代理池，点击「检测本机出口」核对）';
            return '<div class="route-plan-readiness-item" data-tone="' + tone + '">' +
                '<strong>' + escapeHtml(label + ' · ' + region) + '</strong>' +
                '<span>' + escapeHtml(detail) + '</span></div>';
        }
        const activeCandidates = country
            ? proxyPoolList.filter(item => item.is_active && (labels.get(Number(item.id)) === country || labels.get(Number(item.id)) === null))
            : [];
        let autoCount = 0;
        let verifiedCount = 0;
        let missingSessionCount = 0;
        for (const item of activeCandidates) {
            const id = Number(item.id);
            const proxyType = types.get(id) ?? null;
            if (!proxySupportsAutoSession(item, proxyType)) {
                missingSessionCount++;
                continue;
            }
            autoCount++;
            const check = checks.get(id);
            if (check?.status === 'verified' && check.countryCode === country) verifiedCount++;
        }
        const tone = autoCount === 0 ? 'warning' : 'ok';
        const detail = autoCount > 0
            ? '自动可用 ' + autoCount + ' 条（已实测 ' + verifiedCount + ' 条）' + (missingSessionCount ? '；另 ' + missingSessionCount + ' 条缺 {session}' : '')
            : (missingSessionCount > 0 ? '自动可用 0 条（' + missingSessionCount + ' 条缺 {session} 仅限手动）' : '自动可用 0 条');
        return '<div class="route-plan-readiness-item" data-tone="' + tone + '">' +
            '<strong>' + escapeHtml(label + ' · ' + region) + '</strong>' +
            '<span>' + escapeHtml(detail) + '</span></div>';
    }).join('');
}
function renderRechargeProxyCountries() {
    const view = rechargeRoutingView;
    const country = document.getElementById('proxy_add_country');
    const importType = document.getElementById('proxy_add_type');
    const ready = Boolean(view?.proxyCountries?.length);
    const typesReady = Array.isArray(view?.proxyTypes);
    if (importType) importType.disabled = !typesReady;
    if (country && ready && country.dataset.version !== String(view.version)) {
        const selected = country.value;
        country.innerHTML = proxyCountryOptions();
        country.value = selected;
        country.disabled = false;
        country.dataset.version = String(view.version);
    }
    const labels = new Map((view?.proxyLabels || []).map(label => [label.proxyId, label.countryCode]));
    const types = new Map(typesReady ? view.proxyTypes.map(item => [item.proxyId, item.proxyType]) : []);
    const checks = new Map((view?.checks || []).map(check => [check.proxyId, check]));
    for (const item of proxyPoolList) {
        const id = Number(item.id);
        const labelCell = document.getElementById('proxy_country_' + id);
        const exitCell = document.getElementById('proxy_ip_' + id);
        renderRechargeProxyTypeCell(id, types.get(id), typesReady && labels.has(id), item);
        if (!labelCell || !exitCell) continue;
        const label = labels.get(id);
        const check = checks.get(id);
        const verified = check?.status === 'verified';
        const mismatch = label && verified && label !== check.countryCode;
        const edit = rechargeProxyCountryEdit?.id === id ? rechargeProxyCountryEdit : null;
        const disabled = edit?.saving ? ' disabled' : '';
        const value = label ? proxyCountryLabel(label) : label === null ? '待标注' : '标注待读取';
        const changeButton = ready && labels.has(id)
            ? '<button type="button" class="btn btn-secondary" data-proxy-country-edit="' + id + '">' +
                (label ? '修改标注' : '补标') + '</button>' : '';
        labelCell.innerHTML = '<div class="proxy-country-summary"><span>' + escapeHtml(value) + '</span>' +
            (edit ? '' : changeButton) + '</div>' +
            (mismatch ? '<span class="status-badge status-warning proxy-country-mismatch">国家不一致</span>' : '');
        if (edit) {
            labelCell.insertAdjacentHTML('beforeend', '<div class="proxy-country-editor">' +
                '<select class="asset-input" data-proxy-country-draft required aria-label="代理国家标注"' + disabled + '>' +
                proxyCountryOptions() + '</select>' +
                '<button type="button" class="btn btn-primary" data-proxy-country-save' +
                (edit.saving || !edit.value || edit.conflict ? ' disabled' : '') + '>保存标注</button>' +
                '<button type="button" class="btn btn-secondary" data-proxy-country-cancel' + disabled + '>取消</button>' +
                '<small data-proxy-country-feedback role="status">' + escapeHtml(edit.error || '') + '</small></div>');
            labelCell.querySelector('[data-proxy-country-draft]').value = edit.value;
        }
        const ip = verified ? check.ip : !check && item.last_check_ok ? item.last_check_ip : '';
        const detail = verified ? proxyCountryLabel(check.countryCode)
            : check?.status === 'failed' || item.last_check_ok === false ? '检测失败' : '国家待核验';
        const time = check?.checkedAt || item.last_check_at;
        exitCell.title = time ? '最近检测 ' + new Date(time).toLocaleString('zh-CN', { hour12: false }) : '';
        exitCell.innerHTML = (ip ? '<code>' + escapeHtml(ip) + '</code>' : '') +
            '<small class="proxy-exit-country">' + escapeHtml(detail) + '</small>';
        if (verified || check?.status === 'failed') {
            document.getElementById('proxy_check_' + id).innerHTML = renderProxyCheckBadge({ last_check_ok: verified });
            document.getElementById('proxy_lat_' + id).textContent =
                verified && check.latencyMs != null ? check.latencyMs + 'ms' : '—';
        }
    }
}
function renderRechargeProxyTypeCell(id, value, ready, item) {
    const cell = document.getElementById('proxy_type_' + id);
    if (!cell) return;
    if (!ready) {
        cell.textContent = '类型待读取';
        return;
    }
    const label = Object.hasOwn(rechargeProxyTypeLabels, value) ? rechargeProxyTypeLabels[value] : '未设置';
    const edit = rechargeProxyTypeEdit?.id === id ? rechargeProxyTypeEdit : null;
    const missingSession = Object.hasOwn(rechargeProxyTypeLabels, value) && !proxySupportsAutoSession(item, value);
    cell.innerHTML = '<div class="proxy-country-summary"><span>' + escapeHtml(label) + '</span>' +
        (edit ? '' : '<button type="button" class="btn btn-secondary" data-proxy-type-edit="' + id + '">' +
            (label === '未设置' ? '设置类型' : '修改类型') + '</button>') + '</div>' +
        (missingSession ? '<span class="status-badge status-warning proxy-country-mismatch">仅手动 · 缺 {session}</span>' : '');
    if (!edit) return;
    const disabled = edit.saving ? ' disabled' : '';
    const options = Object.entries(rechargeProxyTypeLabels).map(([code, name]) =>
        '<option value="' + escapeHtml(code) + '">' + escapeHtml(name) + '</option>').join('');
    cell.insertAdjacentHTML('beforeend', '<div class="proxy-country-editor">' +
        '<select class="asset-input" data-proxy-type-draft required aria-label="已保存代理类型"' + disabled + '>' +
        '<option value="">请选择代理类型</option>' + options + '</select>' +
        '<button type="button" class="btn btn-primary" data-proxy-type-save' +
        (edit.saving || !edit.value || edit.conflict ? ' disabled' : '') + '>保存类型</button>' +
        '<button type="button" class="btn btn-secondary" data-proxy-type-cancel' + disabled + '>取消</button>' +
        '<small role="status">' + escapeHtml(edit.error || '') + '</small></div>');
    cell.querySelector('[data-proxy-type-draft]').value = edit.value;
}
function readRechargeProxyTypeDraft(id) {
    return window.parent.IDRechargeDrafts?.read('admin')?.['proxy-type/' + id] || '';
}
function writeRechargeProxyTypeDraft(id, value) {
    const bridge = window.parent.IDRechargeDrafts;
    if (!bridge) return;
    const draft = bridge.read('admin') || {};
    const key = 'proxy-type/' + id;
    if (value) draft[key] = value;
    else delete draft[key];
    bridge.write('admin', draft);
}
async function saveRechargeProxyType(edit) {
    if (edit.saving || edit.conflict || !Object.hasOwn(rechargeProxyTypeLabels, edit.value)) return;
    const proxyType = edit.value;
    edit.saving = true;
    edit.error = '';
    renderRechargeProxyCountries();
    try {
        const receipt = await rechargeRoutingRequest('/proxies/' + edit.id + '/type', {
            method: 'PUT', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ proxyType, expectedProxyType: edit.expected })
        });
        if (receipt.proxyId !== edit.id || receipt.proxyType !== proxyType)
            throw new Error('代理类型保存未确认，请刷新列表核对。');
        const types = rechargeRoutingView?.proxyTypes;
        if (Array.isArray(types)) {
            const saved = types.find(item => item.proxyId === edit.id);
            if (saved) saved.proxyType = proxyType;
            else types.push({ proxyId: edit.id, proxyType });
        }
        if (readRechargeProxyTypeDraft(edit.id) === proxyType) writeRechargeProxyTypeDraft(edit.id, '');
        rechargeProxyTypeEdit = undefined;
        renderRechargeProxyCountries();
        showMessage('代理类型已保存', 'success');
        await loadRechargeRouting(true).catch(() => {});
    } catch (error) {
        edit.error = error.message;
        edit.conflict = error.status === 409;
        if (edit.conflict) await loadRechargeRouting(true).catch(() => {});
    } finally {
        edit.saving = false;
        renderRechargeProxyCountries();
        const control = rechargeProxyTypeEdit ? '[data-proxy-type-draft]' : '[data-proxy-type-edit="' + edit.id + '"]';
        document.querySelector(control)?.focus({ preventScroll: true });
    }
}
document.addEventListener('click', event => {
    const trigger = event.target.closest('[data-proxy-type-edit], [data-proxy-type-save], [data-proxy-type-cancel]');
    if (!trigger || rechargeProxyTypeEdit?.saving) return;
    if (trigger.hasAttribute('data-proxy-type-edit')) {
        const id = Number(trigger.dataset.proxyTypeEdit);
        if (!rechargeRoutingView?.proxyLabels?.some(item => item.proxyId === id) ||
            !Array.isArray(rechargeRoutingView.proxyTypes)) return;
        const current = rechargeRoutingView.proxyTypes.find(item => item.proxyId === id)?.proxyType ?? null;
        const draft = readRechargeProxyTypeDraft(id);
        rechargeProxyTypeEdit = { id, expected: current,
            value: Object.hasOwn(rechargeProxyTypeLabels, draft) ? draft : current || '' };
        renderRechargeProxyCountries();
        document.querySelector('[data-proxy-type-draft]')?.focus();
    } else if (trigger.hasAttribute('data-proxy-type-save') && rechargeProxyTypeEdit) {
        void saveRechargeProxyType(rechargeProxyTypeEdit);
    } else if (rechargeProxyTypeEdit) {
        const { id } = rechargeProxyTypeEdit;
        rechargeProxyTypeEdit = undefined;
        renderRechargeProxyCountries();
        document.querySelector('[data-proxy-type-edit="' + id + '"]')?.focus();
    }
});
document.addEventListener('change', event => {
    if (!event.target.matches('[data-proxy-type-draft]') || !rechargeProxyTypeEdit) return;
    const value = event.target.value;
    rechargeProxyTypeEdit.value = value;
    writeRechargeProxyTypeDraft(rechargeProxyTypeEdit.id, value);
    event.target.closest('.proxy-country-editor').querySelector('[data-proxy-type-save]').disabled =
        !value || rechargeProxyTypeEdit.conflict;
});
async function saveRechargeProxyCountry(edit) {
    if (edit.saving || edit.conflict || !edit.value) return;
    edit.saving = true;
    edit.error = '';
    renderRechargeProxyCountries();
    try {
        const receipt = await rechargeRoutingRequest('/proxies/' + edit.id + '/country', {
            method: 'PUT', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ countryCode: edit.value, expectedCountryCode: edit.expected })
        });
        const label = rechargeRoutingView?.proxyLabels?.find(item => item.proxyId === receipt.proxyId);
        if (label) label.countryCode = receipt.countryCode;
        rechargeProxyCountryEdit = undefined;
        renderRechargeProxyCountries();
        showMessage('代理国家已保存', 'success');
        await loadRechargeRouting(true).catch(() => {});
    } catch (error) {
        edit.error = error.message;
        edit.conflict = error.status === 409;
        if (edit.conflict) await loadRechargeRouting(true).catch(() => {});
    } finally {
        edit.saving = false;
        renderRechargeProxyCountries();
        const control = rechargeProxyCountryEdit ? '[data-proxy-country-draft]' : '[data-proxy-country-edit="' + edit.id + '"]';
        document.querySelector(control)?.focus({ preventScroll: true });
    }
}
document.addEventListener('click', event => {
    const trigger = event.target.closest('[data-proxy-country-edit], [data-proxy-country-save], [data-proxy-country-cancel]');
    if (!trigger || rechargeProxyCountryEdit?.saving) return;
    if (trigger.hasAttribute('data-proxy-country-edit')) {
        const id = Number(trigger.dataset.proxyCountryEdit);
        const label = rechargeRoutingView?.proxyLabels?.find(item => item.proxyId === id);
        if (!label) return;
        rechargeProxyCountryEdit = { id, expected: label.countryCode, value: label.countryCode || '' };
        renderRechargeProxyCountries();
        document.querySelector('[data-proxy-country-draft]')?.focus();
    } else if (trigger.hasAttribute('data-proxy-country-save') && rechargeProxyCountryEdit) {
        void saveRechargeProxyCountry(rechargeProxyCountryEdit);
    } else if (rechargeProxyCountryEdit) {
        const { id } = rechargeProxyCountryEdit;
        rechargeProxyCountryEdit = undefined;
        renderRechargeProxyCountries();
        document.querySelector('[data-proxy-country-edit="' + id + '"]')?.focus();
    }
});
document.addEventListener('change', event => {
    if (!event.target.matches('[data-proxy-country-draft]') || !rechargeProxyCountryEdit) return;
    rechargeProxyCountryEdit.value = event.target.value;
    const editor = event.target.closest('.proxy-country-editor');
    editor.querySelector('[data-proxy-country-save]').disabled = !event.target.value || rechargeProxyCountryEdit.conflict;
});
let paymentModeVersion, paymentModeSaved, paymentModeBusy = false, paymentModeLoading, paymentModeFeedbackState, paymentModeBooted = false;
function renderPaymentModeUI() {
    const field = document.getElementById('payment-automatic');
    const status = document.getElementById('payment-mode-status');
    const hint = document.getElementById('payment-mode-choice-hint');
    const switchState = document.getElementById('payment-mode-switch-state');
    const feedback = document.getElementById('payment-mode-feedback');
    const saveLabel = document.getElementById('payment-mode-save-label');
    if (!field || !status) return;
    if (saveLabel) saveLabel.textContent = paymentModeBusy ? '正在保存…' : '保存付款模式';
    if (typeof paymentModeSaved === 'boolean') {
        const dirty = field.checked !== paymentModeSaved;
        status.textContent = paymentModeSaved ? '新单自动付款' : '逐单人工确认';
        status.dataset.mode = paymentModeSaved ? 'automatic' : 'manual';
        if (switchState) {
            switchState.textContent = field.checked ? '开 · 自动付款' : '关 · 人工确认';
            switchState.dataset.checked = String(field.checked);
        }
        if (hint) {
            hint.dataset.dirty = String(dirty);
            hint.textContent = dirty
                ? (field.checked ? '已选开启，保存后对新受理订单自动付款' : '已选关闭，保存后新单及未完成待办均逐单人工确认')
                : (paymentModeSaved ? '已与当前生效配置同步，新受理充值将自动付款' : '已与当前生效配置同步，付款前由超级管理员逐单确认');
        }
        if (feedback) {
            const state = paymentModeFeedbackState || (dirty ? { text: '有未保存更改', tone: 'warning' } : null);
            feedback.textContent = state?.text || '';
            if (state?.tone) feedback.dataset.tone = state.tone;
            else feedback.removeAttribute('data-tone');
            feedback.setAttribute('role', state?.tone === 'error' ? 'alert' : 'status');
        }
    } else if (feedback) {
        feedback.textContent = paymentModeFeedbackState?.text || '';
        if (paymentModeFeedbackState?.tone) feedback.dataset.tone = paymentModeFeedbackState.tone;
        else feedback.removeAttribute('data-tone');
        feedback.setAttribute('role', paymentModeFeedbackState?.tone === 'error' ? 'alert' : 'status');
    }
}
async function loadPaymentMode({ preserveFeedback = false, keepDraft = false } = {}) {
    if (paymentModeLoading) return paymentModeLoading;
    const field = document.getElementById('payment-automatic'), save = document.getElementById('payment-mode-save');
    if (!field) return;
    const previousDraft = keepDraft && typeof paymentModeSaved === 'boolean' && field.checked !== paymentModeSaved
        ? field.checked : undefined;
    if (!preserveFeedback) paymentModeFeedbackState = undefined;
    paymentModeLoading = (async () => {
        field.disabled = save.disabled = true;
        try {
            const reply = await authFetch('/api/admin/payment-approvals/mode');
            const mode = await reply.json().catch(() => null);
            if (!reply.ok) throw Object.assign(new Error(mode?.message || ''), { status: reply.status });
            if (!mode || typeof mode.automatic !== 'boolean' || !Number.isSafeInteger(mode.version)) throw new Error();
            paymentModeSaved = mode.automatic;
            paymentModeVersion = mode.version;
            field.checked = previousDraft !== undefined ? previousDraft : mode.automatic;
            field.disabled = save.disabled = false;
            renderPaymentModeUI();
        } catch (error) {
            const denied = error?.status === 403;
            const status = document.getElementById('payment-mode-status');
            const hint = document.getElementById('payment-mode-choice-hint');
            const switchState = document.getElementById('payment-mode-switch-state');
            paymentModeSaved = undefined;
            if (status) {
                status.textContent = denied ? '仅超级管理员可配置' : '暂时无法核对付款模式，请重新打开系统配置。';
                status.dataset.mode = 'error';
            }
            if (hint) {
                hint.dataset.dirty = 'false';
                hint.textContent = denied ? '当前登录账号无超级管理员权限，无法查看或修改此项。' : '未能读取当前付款配置，请刷新页面或重新打开系统配置。';
            }
            if (switchState) {
                switchState.textContent = '不可用';
                delete switchState.dataset.checked;
            }
            renderPaymentModeUI();
        }
    })().finally(() => { paymentModeLoading = undefined; });
    return paymentModeLoading;
}
async function savePaymentMode() {
    const field = document.getElementById('payment-automatic'), save = document.getElementById('payment-mode-save');
    if (paymentModeBusy || field.disabled) return;
    const targetAutomatic = field.checked;
    paymentModeBusy = field.disabled = save.disabled = true;
    paymentModeFeedbackState = { text: '正在保存付款模式…', tone: 'neutral' };
    renderPaymentModeUI();
    try {
        const reply = await authFetch('/api/admin/payment-approvals/mode', { method: 'PUT',
            headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ automatic: targetAutomatic, version: paymentModeVersion }) });
        const payload = await reply.json().catch(() => null);
        if (!reply.ok) throw new Error(reply.status === 409 ? '模式已被修改，请核对最新配置。' : (payload?.message || '保存未确认，请核对最新配置。'));
        const savedLabel = (payload && typeof payload.automatic === 'boolean' ? payload.automatic : targetAutomatic)
            ? '新单自动付款' : '逐单人工确认';
        paymentModeFeedbackState = { text: '已保存：' + savedLabel, tone: 'success' };
        showMessage('已保存：' + savedLabel, 'success');
    } catch (error) {
        paymentModeFeedbackState = { text: error.message || '保存未确认，请核对最新配置。', tone: 'error' };
        showMessage(paymentModeFeedbackState.text, 'error');
    } finally {
        await loadPaymentMode({ preserveFeedback: true });
        paymentModeBusy = false;
        renderPaymentModeUI();
    }
}
document.addEventListener('change', event => {
    if (event.target?.id !== 'payment-automatic' || paymentModeBusy) return;
    paymentModeFeedbackState = undefined;
    renderPaymentModeUI();
});
const originalRoutingLoadRegion = loadRegionConfig;
loadRegionConfig = async function () {
    paymentModeBooted = true;
    void loadPaymentMode();
    await originalRoutingLoadRegion();
    try { await loadRechargeRouting(); }
    catch (error) {
        const status = document.getElementById('route_config_status');
        if (status) status.textContent = error.message;
        syncRechargeCheckoutRoute();
    }
};
const selectedProxyIds = new Set();
let proxyPoolSearchQuery = '';
let batchDeletingProxies = false;

function matchesProxyPoolSearch(item, query) {
    if (!query) return true;
    const view = rechargeRoutingView;
    const id = Number(item.id);
    const labelCode = view?.proxyLabels?.find(entry => entry.proxyId === id)?.countryCode;
    const typeCode = view?.proxyTypes?.find(entry => entry.proxyId === id)?.proxyType;
    const check = view?.checks?.find(entry => entry.proxyId === id);
    const checkOk = check ? check.status === 'verified' : Boolean(item.last_check_ok);
    const exitIp = check?.status === 'verified' ? check.ip : (item.last_check_ok ? item.last_check_ip : '');
    const exitCountry = check?.status === 'verified' ? check.countryCode : '';
    const tokens = [
        String(id),
        item.protocol,
        item.proxy_url_masked,
        item.proxy_url,
        item.last_check_error,
        labelCode || (labelCode === null ? '待标注' : ''),
        labelCode ? proxyCountryLabel(labelCode) : '',
        typeCode,
        typeCode && Object.hasOwn(rechargeProxyTypeLabels, typeCode) ? rechargeProxyTypeLabels[typeCode] : '未设置',
        typeCode && !proxySupportsAutoSession(item, typeCode) ? '仅手动 缺 {session}' : '',
        exitIp,
        exitCountry,
        exitCountry ? proxyCountryLabel(exitCountry) : '',
        checkOk ? '活跃' : (check?.status === 'failed' || item.last_check_ok === false ? '不可用' : '未检测'),
        item.is_active ? '启用' : '停用'
    ];
    return tokens.some(value => value && String(value).toLowerCase().includes(query));
}

function getFilteredProxyPoolList() {
    const query = proxyPoolSearchQuery.trim().toLowerCase();
    if (!query) return proxyPoolList;
    return proxyPoolList.filter(item => matchesProxyPoolSearch(item, query));
}

function isProxySelected(id) {
    return selectedProxyIds.has(Number(id));
}

function syncProxyPoolSelectionUI(pageRows = []) {
    const rows = Array.isArray(pageRows) ? pageRows : [];
    const filteredIds = new Set(getFilteredProxyPoolList().map(item => Number(item.id)));
    const selectedVisibleCount = [...selectedProxyIds].filter(id => filteredIds.has(id)).length;
    const countEl = document.getElementById('proxy_pool_selected_count');
    if (countEl) countEl.textContent = `已选 ${selectedVisibleCount} 条`;
    const batchBusy = batchDeletingProxies || rechargeRoutingChecking;
    const batchBtn = document.getElementById('proxy_pool_batch_delete_btn');
    if (batchBtn) {
        batchBtn.disabled = batchBusy || selectedVisibleCount === 0;
    }
    const batchCheckBtn = document.getElementById('proxy_pool_batch_check_btn');
    if (batchCheckBtn) {
        batchCheckBtn.disabled = batchBusy || selectedVisibleCount === 0;
    }
    const batchTypeSelect = document.getElementById('proxy_pool_batch_type_select');
    if (batchTypeSelect) {
        batchTypeSelect.disabled = batchBusy || selectedVisibleCount === 0 || !Array.isArray(rechargeRoutingView?.proxyTypes);
    }
    const batchTypeBtn = document.getElementById('proxy_pool_batch_type_btn');
    if (batchTypeBtn) {
        batchTypeBtn.disabled = batchBusy || selectedVisibleCount === 0 || !batchTypeSelect?.value || !Array.isArray(rechargeRoutingView?.proxyTypes);
    }
    const selectAll = document.getElementById('proxy_select_all');
    const selectAllBtn = document.getElementById('proxy_select_all_btn');
    const pageIds = rows.map(item => Number(item.id));
    const selectedOnPage = pageIds.filter(id => selectedProxyIds.has(id)).length;
    const allOnPageSelected = pageIds.length > 0 && selectedOnPage === pageIds.length;
    if (selectAll) {
        selectAll.disabled = pageIds.length === 0 || batchBusy;
        selectAll.checked = allOnPageSelected;
        selectAll.indeterminate = selectedOnPage > 0 && selectedOnPage < pageIds.length;
    }
    if (selectAllBtn) {
        selectAllBtn.disabled = pageIds.length === 0 || batchBusy;
        selectAllBtn.textContent = allOnPageSelected ? '取消全选' : '全选本页';
    }
}

function toggleSelectAllProxiesButton() {
    const body = document.getElementById('proxy_pool_body');
    const pageIds = [...(body?.querySelectorAll('.proxy-row-checkbox') || [])]
        .map(input => Number(input.dataset.proxySelect))
        .filter(id => Number.isFinite(id));
    const allSelected = pageIds.length > 0 && pageIds.every(id => selectedProxyIds.has(id));
    toggleSelectAllProxies(!allSelected);
}

function toggleProxySelection(id, checked) {
    const numId = Number(id);
    if (!Number.isFinite(numId)) return;
    if (checked) selectedProxyIds.add(numId);
    else selectedProxyIds.delete(numId);
    const body = document.getElementById('proxy_pool_body');
    const visibleIds = [...(body?.querySelectorAll('.proxy-row-checkbox') || [])]
        .map(input => ({ id: Number(input.dataset.proxySelect) }))
        .filter(item => Number.isFinite(item.id));
    syncProxyPoolSelectionUI(visibleIds);
}

function toggleSelectAllProxies(checked) {
    const body = document.getElementById('proxy_pool_body');
    const checkboxes = [...(body?.querySelectorAll('.proxy-row-checkbox') || [])];
    const pageRows = [];
    for (const box of checkboxes) {
        const id = Number(box.dataset.proxySelect);
        if (!Number.isFinite(id)) continue;
        pageRows.push({ id });
        box.checked = Boolean(checked);
        if (checked) selectedProxyIds.add(id);
        else selectedProxyIds.delete(id);
    }
    syncProxyPoolSelectionUI(pageRows);
}

async function batchDeleteSavedProxies() {
    if (batchDeletingProxies) return;
    const filteredIds = new Set(getFilteredProxyPoolList().map(item => Number(item.id)));
    const targetIds = [...selectedProxyIds].filter(id => filteredIds.has(id));
    if (!targetIds.length) return;
    if (!confirm(`确定删除选中的 ${targetIds.length} 条代理？`)) return;
    batchDeletingProxies = true;
    const batchBtn = document.getElementById('proxy_pool_batch_delete_btn');
    if (batchBtn) batchBtn.disabled = true;
    let deleted = 0;
    let failed = 0;
    try {
        for (const id of targetIds) {
            try {
                const res = await authFetch(`/api/admin/proxies/${id}`, { method: 'DELETE' });
                const data = await res.json().catch(() => null);
                if (!res.ok || !data?.success) throw new Error(data?.error || data?.message || '删除失败');
                selectedProxyIds.delete(id);
                deleted++;
            } catch {
                failed++;
            }
        }
        if (deleted && !failed) showMessage(`已删除 ${deleted} 条代理`, 'success');
        else if (deleted && failed) showMessage(`已删除 ${deleted} 条代理，${failed} 条删除失败`, 'warning');
        else showMessage('批量删除代理失败', 'error');
        await loadProxyPool().catch(() => {});
    } finally {
        batchDeletingProxies = false;
        const body = document.getElementById('proxy_pool_body');
        const currentRows = [...(body?.querySelectorAll('.proxy-row-checkbox') || [])]
            .map(input => ({ id: Number(input.dataset.proxySelect) }))
            .filter(item => Number.isFinite(item.id));
        syncProxyPoolSelectionUI(currentRows);
    }
}

function getSelectedVisibleProxyIds() {
    const filteredIds = new Set(getFilteredProxyPoolList().map(item => Number(item.id)));
    return [...selectedProxyIds].filter(id => filteredIds.has(id));
}

function currentProxyPageRowStubs() {
    const body = document.getElementById('proxy_pool_body');
    return [...(body?.querySelectorAll('.proxy-row-checkbox') || [])]
        .map(input => ({ id: Number(input.dataset.proxySelect) }))
        .filter(item => Number.isFinite(item.id));
}

async function batchCheckSavedProxies() {
    if (batchDeletingProxies || rechargeRoutingChecking) return;
    const targetIds = getSelectedVisibleProxyIds();
    if (!targetIds.length) return;
    rechargeRoutingChecking = true;
    syncProxyPoolSelectionUI(currentProxyPageRowStubs());
    let passed = 0;
    try {
        for (const id of targetIds) {
            try {
                const data = await rechargeRoutingRequest('/proxies/' + id + '/check', { method: 'POST' });
                applyRechargeProxyCheck(id, data);
                passed++;
            } catch { /* Each failed check remains visible in the refreshed list. */ }
        }
        renderRechargeProxyCountries();
        renderRoutePlanReadiness();
        showMessage('检测完成：已核验 ' + passed + ' / ' + targetIds.length + ' 条选中出口', passed ? 'success' : 'warning');
    } finally {
        rechargeRoutingChecking = false;
        await loadProxyPool().catch(() => {});
        syncProxyPoolSelectionUI(currentProxyPageRowStubs());
    }
}

async function batchUpdateSavedProxyTypes() {
    if (batchDeletingProxies || rechargeRoutingChecking || !Array.isArray(rechargeRoutingView?.proxyTypes)) return;
    const select = document.getElementById('proxy_pool_batch_type_select');
    const proxyType = select?.value;
    if (!proxyType || !Object.hasOwn(rechargeProxyTypeLabels, proxyType)) return;
    const targetIds = getSelectedVisibleProxyIds();
    if (!targetIds.length) return;
    batchDeletingProxies = true;
    syncProxyPoolSelectionUI(currentProxyPageRowStubs());
    let updated = 0;
    let failed = 0;
    try {
        for (const id of targetIds) {
            const current = rechargeRoutingView.proxyTypes.find(item => item.proxyId === id)?.proxyType ?? null;
            if (current === proxyType) { updated++; continue; }
            try {
                const receipt = await rechargeRoutingRequest('/proxies/' + id + '/type', {
                    method: 'PUT', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ proxyType, expectedProxyType: current })
                });
                if (receipt.proxyId !== id || receipt.proxyType !== proxyType) throw new Error();
                const saved = rechargeRoutingView.proxyTypes.find(item => item.proxyId === id);
                if (saved) saved.proxyType = proxyType;
                else rechargeRoutingView.proxyTypes.push({ proxyId: id, proxyType });
                updated++;
            } catch {
                failed++;
            }
        }
        if (updated && !failed) showMessage(`已将 ${updated} 条代理更新为「${rechargeProxyTypeLabels[proxyType]}」`, 'success');
        else if (updated && failed) showMessage(`已更新 ${updated} 条代理，${failed} 条更新失败`, 'warning');
        else showMessage('批量修改代理类型失败', 'error');
        renderRechargeProxyCountries();
        renderRoutePlanReadiness();
        await loadRechargeRouting(true).catch(() => {});
    } finally {
        batchDeletingProxies = false;
        syncProxyPoolSelectionUI(currentProxyPageRowStubs());
    }
}

document.addEventListener('change', event => {
    if (event.target?.id !== 'proxy_pool_batch_type_select') return;
    syncProxyPoolSelectionUI(currentProxyPageRowStubs());
});

document.addEventListener('input', event => {
    if (event.target?.id !== 'proxy_pool_search') return;
    proxyPoolSearchQuery = String(event.target.value || '');
    if (paginationState?.proxy_pool) paginationState.proxy_pool.page = 1;
    renderProxyPoolTable();
});

const originalRoutingLoadProxies = loadProxyPool;
loadProxyPool = async function () {
    try { await originalRoutingLoadProxies(); }
    catch (error) {
        if (hostedProxyPool) {
            const placeholder = document.querySelector('#proxy_pool_body td[colspan]');
            const feedback = placeholder || document.getElementById('proxy_pool_summary');
            if (feedback) {
                feedback.setAttribute('role', 'status');
                feedback.textContent = placeholder ? '代理列表读取失败，请点击刷新重试。' : '代理列表刷新失败，已保留上次结果，请点击刷新重试。';
            }
        }
        throw error;
    }
    const existingIds = new Set(proxyPoolList.map(item => Number(item.id)));
    for (const id of [...selectedProxyIds]) {
        if (!existingIds.has(id)) selectedProxyIds.delete(id);
    }
    try {
        await loadRechargeRouting(true);
        if (proxyPoolSearchQuery.trim()) renderProxyPoolTable();
    } catch (error) {
        const select = document.getElementById('proxy_add_country');
        if (select?.disabled) select.options[0].textContent = '国家选项暂不可用';
        throw error;
    }
};
const originalRoutingRenderProxies = renderProxyPoolTable;
renderProxyPoolTable = function () { originalRoutingRenderProxies(); renderRechargeProxyCountries(); renderRoutePlanReadiness(); };
const originalRoutingSyncPlan = syncCheckoutPlanName;
syncCheckoutPlanName = function () { originalRoutingSyncPlan(); syncRechargeCheckoutRoute(); };
onCheckoutRegionChange = syncRechargeCheckoutRoute;
const originalRoutingSwitchPage = switchPage;
switchPage = function (page, item) {
    if (page !== 'checkout_debug' && (checkoutServerCheck || checkoutServerObservation || checkoutServerNotice))
        resetCheckoutServerDiagnostic();
    if (page === 'config' && paymentModeBooted && !paymentModeBusy &&
        !document.getElementById('config')?.classList.contains('active'))
        void loadPaymentMode({ keepDraft: true });
    return originalRoutingSwitchPage(page, item);
};
window.idRechargeClearTransient = resetCheckoutServerDiagnostic;
loadCheckoutDebugPage = async function () {
    await loadRechargeRouting(); await loadCheckoutPlans(); syncRechargeCheckoutRoute(); lucide.createIcons();
};
const originalRoutingStartDebug = startCheckoutDebug;
let routingDebugSubmitting = false;
startCheckoutDebug = async function () {
    if (routingDebugSubmitting) return;
    routingDebugSubmitting = true;
    try { await loadRechargeRouting(); syncRechargeCheckoutRoute(); await originalRoutingStartDebug(); }
    catch (error) { showMessage(error.message, 'error'); }
    finally { routingDebugSubmitting = false; }
};
function applyRechargeProxyCheck(id, result) {
    applyProxyTestResultToRow(id, result);
    if (!rechargeRoutingView) return;
    const checks = rechargeRoutingView.checks.filter(check => check.proxyId !== Number(id));
    checks.push({ proxyId: Number(id), status: 'verified', ip: result.ip,
        countryCode: result.countryCode, checkedAt: result.checkedAt, latencyMs: result.latencyMs });
    rechargeRoutingView.checks = checks;
}
testSavedProxy = async function (id) {
    if (rechargeRoutingChecking) return;
    rechargeRoutingChecking = true;
    try {
        const data = await rechargeRoutingRequest('/proxies/' + id + '/check', { method: 'POST' });
        applyRechargeProxyCheck(id, data);
        renderRechargeProxyCountries();
        const label = rechargeRoutingView?.proxyLabels?.find(item => item.proxyId === Number(id))?.countryCode;
        const mismatch = label && label !== data.countryCode;
        showMessage((mismatch ? '国家不一致，实测出口：' : '实测出口：') + proxyCountryLabel(data.countryCode),
            mismatch ? 'warning' : 'success');
    } catch (error) { showMessage(error.message, 'error'); }
    finally { rechargeRoutingChecking = false; await loadProxyPool().catch(() => {}); }
};
testAllSavedProxies = async function () {
    if (rechargeRoutingChecking || !proxyPoolList.length) return;
    rechargeRoutingChecking = true;
    let passed = 0;
    try {
        for (const item of [...proxyPoolList]) {
            try {
                const data = await rechargeRoutingRequest('/proxies/' + item.id + '/check', { method: 'POST' });
                applyRechargeProxyCheck(item.id, data);
                passed++;
            }
            catch { /* Each failed check remains visible in the refreshed list. */ }
        }
        renderRechargeProxyCountries();
        showMessage('检测完成：已核验 ' + passed + ' / ' + proxyPoolList.length + ' 条出口', passed ? 'success' : 'warning');
    } finally { rechargeRoutingChecking = false; await loadProxyPool().catch(() => {}); }
};

// Upstream debug renderer references this missing UI helper; use unified auth, never query tokens.
function buildScreenshotUrl(path) {
    return '/api/admin/screenshots?path=' + encodeURIComponent(String(path || ''));
}
