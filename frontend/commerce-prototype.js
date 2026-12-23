/* Commerce views share the isolated local store when the local runtime is enabled. */
(() => {
  'use strict';
  const A = window.IDDesignAPI;
  if (!A) throw new Error('设计基础模块尚未就绪');
  const S = A.state;
  const { manualBusinessOrder, manualOrderDetailsMissing, orderOpeningConfirmed, orderTerminationTime, orderNeedsAccount,
    validOrderEmail, validOrderXHandle, subscriptionPeriodState, subscriptionStateLabels, subscriptionTime,
    matchInlineOrderCustomer, orderCustomerChanges, orderCustomerCreateAction, orderCustomerCalibrateAction,
    duplicateCustomerContact, normalizeCustomerNumbers,
    orderCallingCodes, splitOrderWhatsApp, formatOrderWhatsApp, validOrderWhatsApp, orderWhatsAppKey, orderFieldChanged,
    splitOrderPhone, formatOrderPhone, validOrderPhone, orderPhoneKey,
    automaticGptOrder, orderReceiptRecorded, rechargeOrderCompletion, rechargeRenewalExpiryPending, expiredDuration,
    subscriptionDuration, completedRenewalStartIssue } = window.IDOrderOpening;
  const localData = window.IDLocalData;
  const { claudeListPlan, listPaymentStatus, listSubscriptionStatus, matchesOrderQuery, normalizedListPlan,
    orderAccountingFact, orderListMissing, orderListTime, validListAmount } = window.IDListOrder;
  const M = A.money;
  const $ = (selector, root = document) => root.querySelector(selector);
  const E = A.esc;
  const value = (form, name) => String(form[`commerce-${name}`] ?? '').trim();
  const beijingClock = new Intl.DateTimeFormat('sv-SE', {
    dateStyle: 'short',
    timeStyle: 'short',
    timeZone: 'Asia/Shanghai'
  });
  const now = () =>
    localData ? beijingClock.format(new Date()) : A.nowText ? A.nowText() : '2026-11-03 10:30';
  const uid = (prefix) =>
    localData
      ? `${prefix}-${crypto.randomUUID()}`
      : A.newId
        ? A.newId(prefix)
        : `${prefix}-${Date.now()}-${++sequence}`;
  let sequence = 0;
  let quickReturn = null;
  let finance, cardIssueContext;
  let historicalFeeReview;
  let orderPrices = {};
  let priceLoad;
  let orderPriceReferenceReturn = null;
  let orderCards = [];
  let orderBankNumbers = new Map();
  const tenantCards = new Map();
  const cardLoads = new WeakMap();
  let bankCardTypes = { version: 0, items: [], assignments: {}, health: {} };
  let bankCardTypesLoaded = false;
  let bankCardTypesSeen = false;
  let bankCardTypesRequest;
  let bankCardTypeSettingsLoad, bankCardTypeSettingsError = '';
  let bankCardTypeReturn;
  const appleMatchDefaults = {
    Plus: ['20', '99'], 'Pro 100': ['100', '199'], 'Pro 200': ['220', '499'], 'Pro 500': ['500', ''],
    Pro: ['20', '99'], 'Max 5x': ['100', '249'], 'Max 20x': ['250', '']
  };
  const automaticSnapshotRequests = new Set();
  const fxRates = {
    CNY: '1',
    MYR: '1.65',
    USD: '7.2',
    PHP: '0.125',
    CLP: '0.0075',
    IDR: '0.00045',
    EGP: '0.125'
  };
  const costSettings = {
    currency: 'CNY',
    claudeBankFeeMyr: '100',
    claudeAccountCostMyr: '50',
    gmailCostCny: '15',
    appleCostCny: '25',
    microsoftCostCny: '5',
    appleDiscount: '0.8',
    cardIssueUsd: '0.5',
    cardPercent: '0.008',
    cardPerPaymentUsd: '0.3',
    taobaoFeePercent: '0',
    xianyuFeePercent: '0',
    version: 1
  };
  const { orderCurrencyNames: currencyNames, orderCurrencyFamily: currencyFamily } = window.IDOrderOpening;
  const currencies = Object.keys(currencyNames);
  const currencyLabel = (code) => currencyNames[code] ? `${currencyNames[code]} ${code}` : code;
  let currencySettings = {};
  let currencySettingsRevision = 0;
  const paymentSettingsRoute = 'settings/payment-countries';
  const paymentCountries = {
    PHP: '菲律宾', CLP: '智利', USD: '美国', IDR: '印尼', MYR: '马来西亚', EGP: '埃及'
  };
  const { orderProductPlans: productPlans, personalSubscriptionPlans: personalPlans,
    personalSubscriptionSeries: personalSeries, orderPaymentChoices } = window.IDOrderOpening;
  const personalProduct = product => Object.hasOwn(personalPlans, product);
  const cardPoolProduct = product => product === 'GPT' || personalProduct(product);
  const personalTarget = order => order?.loginMethod === 'x' && order.xHandle ? order.xHandle : order?.email || order?.xHandle || '';
  const orderIdentity = order => personalProduct(order?.product) ? personalTarget(order) : order?.email || '';
  const orderListRoute = product => ({
    GPT: 'orders/gpt', 'Claude Pro': 'orders/claude', 'Claude Max': 'orders/claude',
    Gemini: 'orders/gemini', Grok: 'orders/grok'
  })[product] || 'orders/gpt';
  const billingChannels = [['web', '平台网页 · 银行卡'], ['web_apple_pay', '平台网页 · Apple Pay'],
    ['google_play', 'Google Play · 银行卡'], ['app_store', 'App Store 内购']];
  const personalSeriesLabels = { google_ai: 'Google AI', x_subscription: 'The X Subscription',
    supergrok: 'SuperGrok', x_premium: 'X Premium' };
  const autoRenewChoices = [['unknown', '未核验'], ['on', '开启'], ['off', '关闭']];
  const openingChoices = [['pending', '待核对'], ['active', '已确认开通'], ['failed', '开通失败']];
  const personalLoginChoices = [['email', '邮箱登录'], ['google', 'Google 登录'], ['apple', 'Apple 登录'], ['x', 'X 登录']];
  const linkChoices = [['unknown', '未核验'], ['linked', '已绑定'], ['unlinked', '未绑定']];
  const labelOf = (choices, id) => choices.find(([value]) => value === id)?.[1] || '—';
  const orderSettingsFamilies = ['GPT', 'Claude', ...Object.keys(personalPlans)];
  const orderCurrencyRows = product => window.IDOrderOpening.orderCurrencyRows(currencySettings, product);
  const orderCurrencyCodes = product => orderCurrencyRows(product).map(row => row.code);
  const currencyChoices = (codes = currencies, selected = '', product = '') =>
    [...new Set([...codes, ...(selected ? [selected] : [])])].map(code => {
      const name = orderCurrencyRows(product).find(row => row.code === code)?.name || currencyNames[code];
      return [code, `${name ? name + ' ' : ''}${code}` + (codes.includes(code) ? '' : '（已移出选项）')];
    });
  const gptCardPayment = (product, payment) => product === 'GPT' && payment === '银行卡';
  function paidCurrencyChoices(product, payment, selected) {
    if (payment === '苹果内购') return currencyChoices(['USD'], selected, product);
    const codes = orderCurrencyCodes(product), countries = Object.keys(paymentCountries);
    if (payment === '外部采购') return currencyChoices(['CNY', ...codes], selected, product);
    if (gptCardPayment(product, payment))
      return currencyChoices([...countries, ...codes], selected, product)
        .map(([code, label]) => [code, paymentCountries[code] ? paymentCountryLabel(code) : `其他 · ${label}`]);
    const prices = payment === '银行卡' ? Object.values(orderPaidPrices(product)) : [];
    const configured = countries.filter(code => prices.some(amounts => amounts[code]));
    return currencyChoices([...codes, ...configured], selected, product)
      .map(([code, label]) => [code, configured.includes(code) ? paymentCountryLabel(code, label) : label]);
  }
  function refreshCurrencyFields(form, preserve = true) {
    if (!form?.isConnected) return;
    const product = form.elements['commerce-product'].value;
    const payment = form.elements['commerce-payment'].value;
    for (const key of ['paidCurrency', 'saleCurrency']) {
      const select = form.querySelector(`select#commerce-${key}`);
      if (!select) continue;
      const paid = key === 'paidCurrency';
      const preferred = paid && gptCardPayment(product, payment) ? 'PHP' : select.value;
      const choices = paid ? paidCurrencyChoices(product, payment, preserve ? select.value : '')
        : currencyChoices(orderCurrencyCodes(product), preserve ? select.value : '', product);
      if (form.elements['commerce-id']?.value && !select.value && preserve) choices.unshift(['', '未登记']);
      const selected = preserve ? select.value : choices.some(([code]) => code === preferred) ? preferred : choices[0]?.[0];
      select.innerHTML = A.options(choices, selected);
      updateOrderValueReadout(select);
    }
    if ($('select#commerce-paidCurrency', form)) {
      const label = $('label[for="commerce-paidCurrency"]', form);
      const name = gptCardPayment(product, payment) ? '国家／地区' : '代付币种';
      label.firstChild.textContent = name.slice(0, -1);
      label.querySelector('.field-label-end').firstChild.textContent = name.slice(-1);
    }
  }
  function captureOrderSettingsReturn() {
    const form = $('#main #commerce-order-form') || $('#drawer[open] #commerce-order-form');
    return form ? { route: S.route, actorId: currentOperator().id, main: Boolean(form.closest('#main')),
      id: form.elements['commerce-id'].value } : null;
  }
  const realBankCardType = { id: 'card-type-real', name: '真实卡', active: true };
  const demoBankCardTypes = [
    ['card-type-vccwc999', 'vccwc999'], ['card-type-wise-pan', 'wise潘'],
    ['card-type-wise-jia', 'wise佳'], ['card-type-xiaohong-feng', '小红卡峰']
  ].map(([id, name]) => ({ id, name, active: true })).concat(realBankCardType);
  function tenantBankCardType() {
    return bankCardTypes.items.find(row => row.name === realBankCardType.name && row.active) || realBankCardType;
  }
  function bankCardTypeName(id) {
    return (localData ? bankCardTypes.items : demoBankCardTypes).find(row => row.id === id)?.name || '';
  }
  function bankCardTypeChoices(selected = '', savedName = '') {
    const rows = localData ? bankCardTypes.items : demoBankCardTypes;
    const options = rows.filter(row => row.active).map(row => [row.id, row.name]);
    if (selected && !options.some(([id]) => id === selected))
      options.unshift([selected, `${savedName || bankCardTypeName(selected) || '原银行卡类型'}（历史）`]);
    return [['', '未填写'], ...options];
  }
  function defaultGptCardTypeId() {
    const items = localData ? bankCardTypes.items : demoBankCardTypes;
    return items.find(row => row.active && row.name === 'vccwc999')?.id || '';
  }
  function assignedBankCardTypeId(cardId) {
    const assigned = bankCardTypes.assignments[cardId];
    return bankCardTypes.items.some(row => row.id === assigned && row.active) ? assigned : '';
  }
  async function readBankCardTypes(force = false) {
    if (!localData) return { ...bankCardTypes, items: demoBankCardTypes };
    if (bankCardTypesLoaded && !force) return bankCardTypes;
    if (!bankCardTypesRequest) bankCardTypesRequest = localData.cardTypes().then(snapshot => {
      updateBankCardTypes(snapshot);
      bankCardTypesLoaded = true;
      return bankCardTypes;
    }).finally(() => { bankCardTypesRequest = null; });
    return bankCardTypesRequest;
  }
  function updateBankCardTypes(snapshot) {
    if (!snapshot || !Array.isArray(snapshot.items)) throw new Error('银行卡类型返回格式无效');
    const { items, assignments } = snapshot;
    const version = Number.isSafeInteger(snapshot.version) ? snapshot.version : 0;
    if (version < bankCardTypes.version) return;
    bankCardTypes = {
      version,
      items: items.filter(row => typeof row?.id === 'string' && typeof row.name === 'string'),
      assignments: assignments && typeof assignments === 'object' && !Array.isArray(assignments) ? assignments : {},
      health: snapshot.health || {}
    };
    bankCardTypesSeen = true;
    bankCardTypeSettingsError = '';
  }
  function refreshOrderCardType(form) {
    if (!form?.isConnected) return;
    const select = form.elements['commerce-cardTypeId'];
    if (!select) return;
    const source = orderCardSource(form);
    const cardId = source ? form.elements[`commerce-${source.field}`]?.value || '' : '';
    const touched = form.elements['commerce-card-type-touched']?.value === 'yes';
    const assigned = assignedBankCardTypeId(cardId);
    const tenantMode = form.elements['commerce-payment']?.value === '银行卡' &&
      form.elements['commerce-proMaterialMode']?.value === 'tenant_card';
    if (tenantMode) {
      select.dataset.nonTenantType ??= select.value;
      const { id, name } = tenantBankCardType();
      select.innerHTML = A.options([[id, name]], id);
      select.disabled = true;
      A.setError('commerce-cardTypeId', '', form);
    } else {
      const selected = touched ? select.dataset.nonTenantType ?? select.value :
        select.dataset.defaultGptType !== undefined ? assigned || defaultGptCardTypeId() :
        cardId !== select.dataset.originalCard ? assigned : select.dataset.savedType;
      select.innerHTML = A.options(bankCardTypeChoices(selected, select.dataset.savedName), selected);
      select.disabled = false;
      delete select.dataset.nonTenantType;
    }
    updateOrderValueReadout(select);
    for (const assignment of form.querySelectorAll('[data-commerce-card-type-assign]')) {
      assignment.dataset.id = cardId;
      assignment.hidden = assignment.closest('[data-commerce-field]')?.dataset.commerceField !== source?.field ||
        !/^(?:recharge:|tenant:).+/.test(cardId);
    }
  }
  async function loadOrderCardType(form, force = false) {
    if (!form?.isConnected || form.elements['commerce-payment']?.value !== '银行卡') return;
    try {
      await readBankCardTypes(force);
      refreshOrderCardType(form);
      if (form.isConnected) A.setError('commerce-cardTypeId', '');
    } catch {
      if (form.isConnected && form.elements['commerce-payment']?.value === '银行卡' &&
          !form.elements['commerce-cardTypeId']?.disabled)
        A.setError('commerce-cardTypeId', '银行卡类型读取失败，请到系统设置的代付国家重试');
    }
  }
  function orderCardTypeField(v, existing, defaultGptType) {
    const touched = v('card-type-touched');
    const cardId = v('proMaterialMode') === 'manual_card' ? '' : v('cardId');
    const selected = defaultGptType && touched !== 'yes'
      ? assignedBankCardTypeId(cardId) || defaultGptCardTypeId() : v('cardTypeId');
    const tenantType = v('payment') === '银行卡' && v('proMaterialMode') === 'tenant_card' ? tenantBankCardType() : null;
    const options = tenantType ? [[tenantType.id, tenantType.name]] : bankCardTypeChoices(selected, v('cardTypeName'));
    const lock = tenantType ? ` disabled data-non-tenant-type="${E(selected)}"` : '';
    return field('银行卡类型', 'cardTypeId', `<div class="field-row">${select('cardTypeId',
      options, tenantType?.id ?? selected,
      `data-saved-name="${E(v('cardTypeName'))}" data-saved-type="${E(v('cardTypeId'))}" data-original-card="${E(existing?.cardId || '')}"${defaultGptType ? ' data-default-gpt-type' : ''}${lock}`)}${
      input('card-type-touched', touched, 'type="hidden"')}</div>`,
      false, '租户银行卡自动使用真实卡。其他填写方式可留空，类型在系统设置的代付国家中维护。', '', v('payment') !== '银行卡');
  }
  function cardTypeDrawerReturn(onClose) {
    if (bankCardTypeReturn) return;
    const order = captureOrderSettingsReturn();
    bankCardTypeReturn = { route: S.route, actorId: currentOperator().id, order, onClose };
  }
  async function openBankCardTypeEditor(id = '', refreshVersion = false) {
    if (!localData || !paymentSettingsActive() || paymentSettingsView().tab !== 'card-types') return;
    saveDrafts();
    const route = S.route, actorId = currentOperator().id, context = S.drawerContext;
    try {
      const snapshot = bankCardTypesLoaded && !refreshVersion && context.startsWith('commerce-card-type:')
        ? bankCardTypes : await readBankCardTypes(true);
      if (route !== S.route || actorId !== currentOperator().id || context !== S.drawerContext ||
          !paymentSettingsActive() || paymentSettingsView().tab !== 'card-types') return;
      const item = id ? snapshot.items.find(row => row.id === id && row.active) : null;
      if (id && !item) throw new Error('银行卡类型已停用，请选择其他类型');
      if (item?.name === realBankCardType.name) throw new Error('真实卡是固定启用的银行卡类型');
      const key = `commerce-card-type:${id || 'new'}`;
      const draft = S.drafts.get(key) || {};
      cardTypeDrawerReturn();
      A.openDrawer(item ? '修改银行卡类型' : '新增银行卡类型', '名称为 1 至 40 字，不能重复或包含斜杠。类型全站共用，历史订单保留保存时的类型名称。',
        `<form id="commerce-card-type-form" data-commerce-draft="${E(key)}" novalidate>${
          input('card-type-id', id, 'type="hidden"')}${input('card-type-version',
          refreshVersion ? snapshot.version : draft['commerce-card-type-version'] ?? snapshot.version, 'type="hidden"')}${field('名称',
          'card-type-name', input('card-type-name', draft['commerce-card-type-name'] ?? item?.name ?? '', 'maxlength="40" placeholder="例如：wise潘"'), true)}<p class="inline-notice warning" data-card-type-error role="alert" hidden></p></form>`,
        A.button('取消', 'drawer-close') + A.button('读取最新', 'commerce-card-type-reload', '', '', `data-id="${E(id)}"`) +
          `<button type="submit" class="button primary" form="commerce-card-type-form">${item ? '保存修改' : '新增类型'}</button>`, key);
    } catch (error) { A.notify(error.message || '银行卡类型读取失败，请重试'); }
  }
  async function openBankCardTypeAssignment(cardId, { onClose, refreshVersion = false, isCurrent } = {}) {
    if (!localData || !canManageOrders() || !/^recharge:.+/.test(cardId)) return;
    saveDrafts();
    const route = S.route, actorId = currentOperator().id, context = S.drawerContext;
    try {
      const snapshot = await readBankCardTypes(true);
      if (route !== S.route || actorId !== currentOperator().id || context !== S.drawerContext ||
          (isCurrent && !isCurrent())) return;
      const key = `commerce-card-type-assignment:${cardId}`;
      const draft = S.drafts.get(key) || {};
      const selected = draft['commerce-assignment-type'] ?? snapshot.assignments[cardId] ?? '';
      cardTypeDrawerReturn(onClose);
      A.openDrawer('设置银行卡类型', '应用到此卡的共享类型。订单已经保存的类型按原记录显示。',
        `<form id="commerce-card-type-assignment-form" data-commerce-draft="${E(key)}" novalidate>${
          input('assignment-card', cardId, 'type="hidden"')}${input('assignment-version',
          refreshVersion ? snapshot.version : draft['commerce-assignment-version'] ?? snapshot.version, 'type="hidden"')}${field('银行卡类型',
          'assignment-type', select('assignment-type', bankCardTypeChoices(selected), selected))}<p class="inline-notice warning" data-card-type-error role="alert" hidden></p></form>`,
        A.button('取消', 'drawer-close') + A.button('读取最新', 'commerce-card-type-assignment-reload', '', '', `data-id="${E(cardId)}"`) +
          '<button type="submit" class="button primary" form="commerce-card-type-assignment-form">保存类型</button>', key);
    } catch (error) { A.notify(error.message || '银行卡类型读取失败，请重试'); }
  }
  async function saveBankCardType(form) {
    if (!canManageOrders() || form.getAttribute('aria-busy') === 'true') return;
    const raw = A.readForm(form);
    const assignment = form.id === 'commerce-card-type-assignment-form';
    const id = value(raw, 'card-type-id'), name = value(raw, 'card-type-name');
    if (!assignment && (!name || name.length > 40 || /[\p{Cc}\p{Cf}/]/u.test(name))) {
      A.setError('commerce-card-type-name', '请输入 1 至 40 字的银行卡类型名称，名称不能含斜杠');
      return;
    }
    const command = assignment
      ? { action: 'assign', version: Number(value(raw, 'assignment-version')),
          cardId: value(raw, 'assignment-card'), typeId: value(raw, 'assignment-type') }
      : { action: id ? 'rename' : 'add', version: Number(value(raw, 'card-type-version')), id, name };
    const submitted = JSON.stringify(raw), actorId = currentOperator().id;
    const submit = document.querySelector(`button[type="submit"][form="${form.id}"]`);
    const errorNotice = form.querySelector('[data-card-type-error]');
    if (errorNotice) errorNotice.hidden = true;
    A.setError('commerce-card-type-name', '');
    form.setAttribute('aria-busy', 'true');
    if (submit) submit.disabled = true;
    try {
      const snapshot = await localData.cardTypeAction(command);
      if (actorId !== currentOperator().id) return;
      updateBankCardTypes(snapshot);
      bankCardTypesLoaded = true;
      if (assignment && command.cardId.startsWith('recharge:')) A.modules.operations?.refreshRechargeCardTypes?.();
      if (form.isConnected && submitted === JSON.stringify(A.readForm(form))) {
        S.drafts.delete(form.dataset.commerceDraft);
        form.removeAttribute('data-commerce-draft');
        cleanClose();
      }
      A.notify('银行卡类型已保存');
    } catch (error) {
      const message = error.message || '银行卡类型保存失败，输入已保留';
      if (errorNotice && form.isConnected) { errorNotice.textContent = message; errorNotice.hidden = false; }
      else A.notify(message);
    } finally {
      form.removeAttribute('aria-busy');
      if (submit) submit.disabled = false;
    }
  }
  function removeBankCardType(id) {
    const item = bankCardTypes.items.find(row => row.id === id && row.active);
    if (!item || item.name === realBankCardType.name || !localData || !paymentSettingsActive() || paymentSettingsView().tab !== 'card-types') return;
    const version = bankCardTypes.version, route = S.route, actorId = currentOperator().id;
    const context = S.drawerContext;
    A.confirmAction('移除银行卡类型', `“${item.name}”将不再用于新单。已关联资料的类型保留为已停用，未关联的类型直接移除；历史订单保留原名称。`, async () => {
      if (route !== S.route || actorId !== currentOperator().id || context !== S.drawerContext) return;
      try {
        const snapshot = await localData.cardTypeAction({ action: 'remove', version, id });
        if (actorId !== currentOperator().id) return;
        updateBankCardTypes(snapshot);
        bankCardTypesLoaded = true;
        A.notify('银行卡类型已移除');
        if (route === S.route && context === S.drawerContext) A.render();
      } catch (error) { A.notify(error.message || '银行卡类型移除失败，请重试'); }
    });
  }
  async function openCurrencySettings(product, reset = false) {
    if (!paymentSettingsActive()) return;
    saveDrafts();
    const family = currencyFamily(product), key = `commerce-order-currencies:${family}`;
    if (reset) S.drafts.delete(key);
    const route = S.route, actorId = currentOperator().id, context = S.drawerContext;
    try {
      const snapshot = localData ? await localData.load('settings') : { version: 0, data: currencySettings };
      if (S.route !== route || currentOperator().id !== actorId || S.drawerContext !== context) return;
      currencySettings = snapshot.data || {};
      const draft = S.drafts.get(key) || {};
      A.openDrawer(`${family} 币种设置`, family === 'GPT'
        ? '维护 GPT 售卖币种及其他银行卡代付币种。固定的代付国家继续可选，苹果内购代付为美元。'
        : `维护 ${family} 的售卖与手工代付币种。已配置代付价的国家也可选，苹果内购代付为美元。`,
        `<form id="commerce-currencies-form" data-commerce-draft="${key}" novalidate>${input('currency-product', family, 'type="hidden"')}${input('currency-version', draft['commerce-currency-version'] ?? snapshot.version, 'type="hidden"')}${A.optionListEditor({ id: 'commerce-currency-options', label: '可选币种', itemLabel: '币种', values: orderCurrencyRows(product).map(row => `${row.name} ${row.code}`), minItems: 1, draft })}<p class="footnote">填写币种名称和三位代码，例如：欧元 EUR。没有有效汇率的新增币种保持待核算。</p></form>`,
        A.button('关闭', 'drawer-close') + A.button('读取最新', 'commerce-currency-reload', '', '', `data-product="${E(product)}"`) +
        '<button type="submit" form="commerce-currencies-form" class="button primary">保存币种设置</button>', key);
    } catch (error) { A.notify(error.message || '币种设置读取失败，请重试'); }
  }
  async function saveCurrencySettings(form) {
    if (!paymentSettingsActive() || form.getAttribute('aria-busy') === 'true') return;
    if (A.optionListPending(form)) { A.setError('commerce-currency-options', '请先添加或保存正在编辑的币种'); return; }
    const raw = A.readForm(form), family = value(raw, 'currency-product');
    if (!orderSettingsFamilies.includes(family)) return;
    const rows = A.readOptionList(raw['commerce-currency-options']).map(text => {
      const match = /^(.{1,40}?)\s+([a-zA-Z]{3})$/.exec(text);
      return match ? { name: match[1].trim(), code: match[2].toUpperCase() } : null;
    });
    if (!rows.length || rows.length > 100 || rows.some(row => !row || /[\r\n\t]/.test(row.name)) ||
        new Set(rows.map(row => row?.code)).size !== rows.length) {
      A.setError('commerce-currency-options', '请填写名称和三位代码，代码不可重复，至少保留一种币种'); return;
    }
    A.setError('commerce-currency-options', '');
    const submitted = JSON.stringify(readCommerceDraft(form)), actorId = currentOperator().id;
    form.setAttribute('aria-busy', 'true');
    try {
      const version = Number(raw['commerce-currency-version']);
      const snapshot = localData ? await localData.load('settings') : { version, data: currencySettings };
      if (currentOperator().id !== actorId || !form.isConnected) return;
      if (snapshot.version !== version) throw new Error('币种设置已变化，输入已保留；请读取最新清单后重新编辑');
      const data = snapshot.data || { costSettings: safeClone(costSettings), mailboxTypes: A.modules.operations?.getMailboxTypes?.() || [] };
      const next = { ...data, orderCurrenciesByProduct: { ...data.orderCurrenciesByProduct, [family]: rows } };
      let savedVersion = version;
      if (localData) {
        const result = await localData.save('settings', version, next, { action: 'order_currencies_save' });
        if (!Number.isInteger(result?.version) || result.version <= version ||
            JSON.stringify(result.data?.orderCurrenciesByProduct?.[family]) !== JSON.stringify(rows))
          throw new Error('尚未确认币种保存成功，请重新读取核对');
        savedVersion = result.version;
      }
      if (currentOperator().id !== actorId) return;
      currencySettingsRevision++;
      currencySettings = next;
      priceLoad = null;
      paymentSettingsVersion = savedVersion;
      if (form.isConnected) {
        if (JSON.stringify(readCommerceDraft(form)) === submitted) cleanClose(form.dataset.commerceDraft);
        else { form.elements['commerce-currency-version'].value = savedVersion; saveDrafts(); }
      }
      refreshCurrencyFields($('#commerce-order-form'));
      A.notify(`${family} 币种设置已保存`);
    } catch (error) { A.notify(error.message || '币种设置保存失败，输入已保留'); }
    finally { form.removeAttribute('aria-busy'); }
  }
  const claudePlans = [...productPlans['Claude Pro'], ...productPlans['Claude Max']];
  const claudeProductForPlan = plan => plan === 'Pro' ? 'Claude Pro'
    : productPlans['Claude Max'].includes(plan) ? 'Claude Max' : '';
  const claudeOrderPlan = claudeListPlan;
  const orderBusinessTypes = product => isClaude({ product })
    ? ['首次开通', '续费', '成品交付'] : ['续费', '成品交付'];
  const claudeOrdersRoute = 'orders/claude';
  const claudeRentalsRoute = claudeOrdersRoute + '/rentals';
  const orderListProducts = {
    'orders/gpt': 'GPT', [claudeOrdersRoute]: 'Claude',
    'orders/gemini': 'Gemini', 'orders/grok': 'Grok'
  };
  const pagedOrders = () => localData?.isBusinessListRoute?.(S.route) && Object.hasOwn(orderListProducts, S.route) &&
    A.canVisit(S.route);
  const orderPage = localData?.createBusinessList?.('order-page', {
    params() {
      if (!pagedOrders()) return;
      const product = orderListProducts[S.route], filters = orderListFilters(product);
      return { product, tab: filters.tab || 'all', plan: filters.plan, operation: filters.operation, payment: filters.payment,
        expiry: filters.expiry, query: S.query || '', page: S.page, pageSize: S.pageSize };
    },
    render: A.render,
    timing: () => window.IDSiteTiming?.start('order-list'),
    progress() {
      const indicator = $('#main [data-business-list-progress="orders"]');
      if (indicator) return A.beginRegionRead(indicator.parentElement, indicator, { loadingText: '正在读取订单…' });
    },
    canRefresh: () => !$('#confirm-dialog[open], .row-action-menu:popover-open')
  });
  const independentOrderNotes = order => Boolean(localData?.saveOrderNotes) && canManageOrders() &&
    order && !order.cancelled && !order.draft;
  const customerChannels = [
    ['phone', '联系电话'],
    ['wechat', '客户微信'],
    ['qq', 'QQ'],
    ['whatsapp', 'WhatsApp'],
    ['telegram', 'Telegram']
  ];
  const orderContactFields = customerChannels.map(([name]) => [
    name === 'phone' ? 'customerPhone' : name,
    name
  ]);
  const customers = [
    {
      id: 'customer-demo-1',
      name: '林先生',
      wechat: 'demo_lin',
      phone: '演示电话 01',
      whatsapp: '演示 WhatsApp 01',
      telegram: '@demo_lin',
      source: '微信',
      qq: '演示 QQ 01',
      tags: ['长期客户'],
      notes: '演示客户资料',
      version: 1,
      active: true
    },
    {
      id: 'customer-demo-2',
      name: '陈女士',
      wechat: 'demo_chen',
      phone: '演示电话 02',
      whatsapp: '演示 WhatsApp 02',
      telegram: '@demo_chen',
      source: '客户推荐',
      qq: '',
      tags: ['客户推荐'],
      notes: '',
      version: 1,
      active: true
    },
    {
      id: 'customer-demo-3',
      name: '周先生',
      wechat: 'demo_zhou',
      phone: '演示电话 03',
      whatsapp: '',
      telegram: '@demo_zhou',
      source: '网站',
      qq: '',
      tags: [],
      notes: '',
      version: 1,
      active: true
    }
  ];
  const tenants = [
    {
      id: 'tenant-demo-1',
      name: '陈租户',
      phone: '演示租户电话 01',
      owner: '林负责人',
      notes: '租户与认证人分别记录',
      active: true,
      version: 1
    },
    {
      id: 'tenant-demo-2',
      name: '林租户',
      phone: '演示租户电话 02',
      owner: '陈负责人',
      notes: '',
      active: true,
      version: 1
    },
    {
      id: 'tenant-demo-3',
      name: '周租户',
      phone: '演示租户电话 03',
      owner: '林负责人',
      notes: '',
      active: true,
      version: 1
    }
  ];
  const orders = S.demoOrders;
  const orderReceipts = new Map();
  const operating = new Map();
  const rentBatches = [];
  const logs = [];
  const renewalHome = 'workspace/renewals';
  const renewalRoute = localData?.authRequired ? renewalHome + '/reminders' : renewalHome;
  const tenantRoute = 'customers/tenants';
  const tenantRenewalHandledAction = '处理租户续费提醒';
  const tenantRenewalSettingsAction = '更新租户续费提醒设置';
  const subscriptionCardsRoute = 'subscriptions/bank-cards';
  const customerLossRoute = 'workspace/customer-loss';
  const renewalOrderPrefix = 'workspace/order/renew/';
  const gptOrderRoute = 'workspace/order/gpt';
  const claudeOrderRoute = 'workspace/order/claude';
  const personalEntries = { 'workspace/order/gemini': 'Gemini', 'workspace/order/grok': 'Grok' };
  const customerEntryPath = /^(workspace\/order\/(?:gpt|claude|gemini|grok))\/customer\/([^/]+)\/(order|product)\/([^/]+)$/;
  const isOrderEntry = route => ['workspace/order', gptOrderRoute, claudeOrderRoute].includes(route) ||
    Object.hasOwn(personalEntries, route) || route.startsWith(renewalOrderPrefix) || customerEntryPath.test(route);
  const entryRoute = product => personalProduct(product) ? 'workspace/order/' + product.toLowerCase()
    : product === 'GPT' ? gptOrderRoute : claudeOrderRoute;
  const automaticOrder = (row) => row?.source === '线上代充' && Boolean(row.taskId);
  const entryDraft = product => `commerce-order:new:${currencyFamily(product).toLowerCase()}`;
  let customerPrefillRead;
  function sourceProductRoute(route) {
    if (route.startsWith(renewalOrderPrefix)) {
      const original = orders.find(row => encodeURIComponent(row.id) === route.slice(renewalOrderPrefix.length));
      if (original) return entryRoute(original.product);
    }
    return customerEntryPath.exec(route)?.[1];
  }
  function rememberCustomerPrefill(route, values) {
    const fields = ['product', 'customerId', 'wechat', 'customerPhone', 'qq', 'whatsapp', 'telegram',
      'plan', 'email', 'tenantId', 'proMaterialMode', 'proPoolCardId', 'payment', 'cardId', 'appleIdId', 'appleStoreRegion',
      'loginMethod', 'xHandle', 'xLinkState', 'platformAccountId', 'personalHistoryId'];
    const key = 'commerce-order:' + route;
    if (!S.drafts.has(key)) S.drafts.set(key, Object.fromEntries(fields.filter(field => typeof values[field] === 'string')
      .map(field => ['commerce-' + field, values[field]])));
  }
  async function restoreCustomerPrefill(route) {
    const match = customerEntryPath.exec(route);
    if (!match || customerPrefillRead?.route === route || S.drafts.has('commerce-order:' + route) || orderReceipts.has(route)) return;
    const request = { route, actor: currentOperator().id };
    customerPrefillRead = request;
    const current = () => customerPrefillRead === request && S.route === route && currentOperator().id === request.actor;
    try {
      const customerId = decodeURIComponent(match[2]);
      const source = decodeURIComponent(match[4]);
      const result = await localData.customerQuery('prefill', { customerId,
        ...(match[3] === 'order' ? { orderId: source } : { product: source }) });
      if (!current()) return;
      if (result.values?.customerId !== customerId || !Object.hasOwn(productPlans, result.values.product) ||
          entryRoute(result.values.product) !== match[1])
        throw new Error('客户或订单产品已变化，请返回客户查询核对。');
      rememberCustomerPrefill(route, result.values);
    } catch (error) {
      if (!current()) return;
      request.error = error.message || '客户资料读取失败';
    }
    if (current()) A.render();
  }
  const defaultWarningHours = 72;
  const maxWarningHours = 365 * 24;
  let renewalWarningHours = defaultWarningHours;
  let tenantRenewalWarningHours;
  let localVersion = 0;
  let localPhase = localData ? 'initial' : 'ready';
  let saving = false;
  const moduleState = {
    customerMode: 'active',
    statsTab: 'overview',
    statsFilters: {},
    statsExpanded: '',
    statsSource: null,
    detailTab: 'details',
    renewalTab: 'upcoming',
    productFilter: '',
    statusFilter: ''
  };

  function amountValid(input, optional = false) {
    return (optional && input === '') || validListAmount(input);
  }
  function normalized(input = '0') {
    return M.formatUnits(M.units(String(input), 4), 4);
  }
  function display(input) {
    if (input === null || input === undefined || input === '') return '待核算';
    const number = normalized(input);
    return number.replace(/(\.\d{2})0+$/, '$1');
  }
  function sum(items, mapper) {
    return items.reduce((total, item) => M.add(total, mapper(item) || '0'), '0');
  }
  function cny(input, currency, rates = fxRates) {
    return M.convert(input, rates[currency]);
  }
  function shownCurrency(input, currency = costSettings.currency, rates = fxRates) {
    return currency === 'CNY' ? input : M.divide(input, rates[currency]);
  }
  function safeClone(input) {
    return structuredClone(input);
  }
  function commerceSnapshot() {
    return safeClone({
      customers, tenants, orders, operating: [...operating], rentBatches, logs, renewalWarningHours,
      ...(tenantRenewalWarningHours !== undefined && { tenantRenewalWarningHours })
    });
  }
  let contactIndexes;
  function applyCommerceSnapshot(data) {
    contactIndexes = undefined;
    cardIssueContext = undefined;
    customers.splice(0, customers.length, ...(data?.customers || []));
    tenants.splice(0, tenants.length, ...(data?.tenants || []));
    orders.splice(0, orders.length, ...(data?.orders || []));
    rentBatches.splice(0, rentBatches.length, ...(data?.rentBatches || []));
    logs.splice(0, logs.length, ...(data?.logs || []));
    const legacyWarningDays = data?.renewalWarningDays;
    renewalWarningHours = data?.renewalWarningHours ??
      (legacyWarningDays == null ? defaultWarningHours : legacyWarningDays * 24);
    tenantRenewalWarningHours = data?.tenantRenewalWarningHours;
    operating.clear();
    for (const [key, row] of data?.operating || []) operating.set(key, row);
  }
  let legacyOpeningOrders = new Set();
  function acceptLocalCommerce(response) {
    if (response.version < localVersion) return;
    localVersion = response.version;
    if (Array.isArray(response.legacyOpeningOrderIds)) legacyOpeningOrders = new Set(response.legacyOpeningOrderIds);
    if (Array.isArray(response.bankCardNumbers)) orderBankNumbers = new Map(response.bankCardNumbers.map(row => [row.id, row]));
    applyCommerceSnapshot(response.data);
    localPhase = 'ready';
    updateEntryRecords();
    scheduleCommerceDeadline();
  }
  let commerceLoad, orderSyncRead, listDiagnostic, orderViewTiming;
  function loadLocalCommerce(retry = false, refresh = false) {
    if (commerceLoad) return commerceLoad;
    if (!localData || (!refresh && localPhase !== 'initial' && !(retry && localPhase === 'error')))
      return Promise.resolve(localPhase === 'ready');
    const hadData = localPhase === 'ready';
    const syncRead = orderSyncRead, listRoute = S.route;
    const measure = !pagedOrders() && Object.hasOwn(orderListProducts, listRoute) && window.IDSiteTiming ? 'order-list' : undefined;
    const timing = measure && !orderViewTiming ? window.IDSiteTiming.start(measure) : orderViewTiming;
    if (!hadData) localPhase = 'loading';
    commerceLoad = localData
      .load('commerce', { measure, timing })
      .then(
        (result) => {
          acceptLocalCommerce(result);
          if (orderSyncRead === syncRead) orderSyncRead = undefined;
          refreshOrderCustomerLookups();
          for (const form of document.querySelectorAll('#main #commerce-order-form, #drawer[open] #commerce-order-form'))
            updateCustomerEmailHistory(form);
          return true;
        },
        error => {
          if (!hadData) localPhase = 'error';
          listDiagnostic = timing?.finish(error);
          if (S.route === listRoute && orderViewTiming === timing) orderViewTiming = undefined;
          if (hadData && listDiagnostic && S.route === listRoute)
            A.notify('订单暂时无法读取，请重试', { kind: 'error', diagnostic: listDiagnostic });
          return false;
        }
      )
      .finally(() => {
        commerceLoad = undefined;
        updateRenewalReminder();
        if (matches(S.route) && !pagedOrders() && !(S.route === customerLossRoute && retentionRefresh) &&
            (!hadData || !$('#main form[data-commerce-draft]'))) A.render();
        if (localPhase === 'ready' && S.route === listRoute) {
          timing?.finish();
          if (orderViewTiming === timing) orderViewTiming = undefined;
        }
      });
    return commerceLoad;
  }
  async function refreshAfterOrderSync() {
    const sync = orderSyncRead = Symbol();
    if (pagedOrders()) {
      const ready = await orderPage.read(true);
      if (ready && orderSyncRead === sync) {
        orderSyncRead = undefined;
        if ($('#drawer[open]') && localPhase === 'ready') await loadLocalCommerce(true, true);
        if (pagedOrders()) A.render();
      }
      return ready;
    }
    await commerceLoad;
    return !orderSyncRead || loadLocalCommerce(true, true);
  }
  function syncedOrderReadNotice() {
    if (!orderSyncRead || commerceLoad) return '';
    return `<p class="panel-body inline-notice warning" role="status">订单资料暂未刷新。${
      A.textAction('重读订单', 'commerce-sync-orders-refresh')}</p>`;
  }
  function persistCommerce(action, mutate, completed, dependencies = [], afterCommit, submitter, newOrderId) {
    if (!localData) {
      contactIndexes = undefined;
      const changed = mutate();
      contactIndexes = undefined;
      if (changed !== false) A.completeAction ? A.completeAction(completed) : completed();
      return;
    }
    if (localPhase !== 'ready' || saving) {
      A.notify(saving ? '正在保存，请稍候' : '本机业务数据尚未就绪');
      return;
    }
    const route = S.route;
    const drawerContext = S.drawerContext;
    const submittedForm = $('#drawer[open] form[data-commerce-draft]') ||
      $('#main form[data-commerce-draft]');
    const operatorId = currentOperator().id;
    const orderWrite = Boolean(newOrderId) || submitter?.form?.id === 'commerce-order-form';
    const orderSound = kind => {
      if (orderWrite && operatorId === currentOperator().id)
        window.IDInteractionSound?.play(kind);
    };
    const submittedKey = submittedForm?.dataset.commerceDraft;
    const submittedValues = submittedForm ? readCommerceDraft(submittedForm) : null;
    const submittedDraft = submittedValues ? JSON.stringify(submittedValues) : '';
    const cardInputs = Array.from(submittedForm?.querySelectorAll('[data-tenant-card-input]') || [],
      input => [input, typedTenantCardNumber(input)]);
    saveDrafts();
    let next;
    const before = commerceSnapshot();
    try {
      if (mutate() === false) return;
      next = commerceSnapshot();
    } catch {
      A.notify('未能生成保存内容，请重新核对');
      return;
    } finally {
      applyCommerceSnapshot(before);
    }
    saving = true;
    const measure = orderWrite && window.IDSiteTiming ? 'order-save' : undefined;
    const timing = measure ? window.IDSiteTiming.start(measure) : undefined;
    const diagnosticError = (message, error) => A.notify(message, { kind: 'error', diagnostic: timing?.finish(error) });
    let commit;
    const participants = dependencies.filter((item) => item?.entry);
    if (participants.length) {
      commit = localData
        .saveBatch([
          { domain: 'commerce', version: localVersion, data: next, action },
          ...participants.map((item) => item.entry)
        ], { measure, timing })
        .then((results) => {
          for (const item of participants)
            item.apply(results.find((row) => row.domain === item.entry.domain));
          const inventory = results.find((row) => row.domain === 'inventory');
          if (inventory && !participants.some((item) => item.entry.domain === 'inventory'))
            A.modules.inventory?.applyCommittedInventory?.(inventory);
          return results.find((row) => row.domain === 'commerce');
        });
    } else {
      commit = localData.save('commerce', localVersion, next, { action, summary: action, base: before, measure, timing });
    }
    const protectedContent = submitter?.closest('#drawer[open]')?.querySelector('[data-protect-drawer-dismiss]');
    protectedContent?.setAttribute('aria-busy', 'true');
    const feedback = A.beginActionFeedback?.(submitter || null, '正在保存记录…');
    const acceptSave = (result) => {
      if (result.inventory) A.modules.inventory?.applyCommittedInventory?.(result.inventory);
      acceptLocalCommerce(result);
      orderSound('success');
      afterCommit?.();
      const unchanged = !submittedForm || (submittedForm.isConnected &&
        JSON.stringify(readCommerceDraft(submittedForm)) === submittedDraft &&
        cardInputs.every(([input, value]) => typedTenantCardNumber(input) === value));
      if (S.route === route && S.drawerContext === drawerContext && unchanged)
        A.completeAction ? A.completeAction(completed, '记录已保存') : completed();
      else {
        saveDrafts();
        const activeForms = [...document.querySelectorAll(
          '#main form[data-commerce-draft], #drawer[open] form[data-commerce-draft]'
        )].filter(form => form.dataset.commerceDraft === submittedKey);
        if (submittedKey && !activeForms.length &&
            JSON.stringify(S.drafts.get(submittedKey)) === submittedDraft)
          S.drafts.delete(submittedKey);
        else if (submittedValues) {
          const prior = recordForDraft(before, submittedForm.id, submittedValues);
          const saved = recordForDraft(result.data, submittedForm.id, submittedValues);
          const draft = S.drafts.get(submittedKey);
          if (prior && saved && draft &&
              String(prior.version) === submittedValues['commerce-version'] &&
              draft['commerce-id'] === submittedValues['commerce-id'] &&
              draft['commerce-version'] === submittedValues['commerce-version']) {
            draft['commerce-version'] = String(saved.version);
            for (const form of activeForms)
              form.elements.namedItem('commerce-version').value = String(saved.version);
          }
        }
        if (newOrderId && result.data?.orders?.some(row => row.id === newOrderId)) {
          const draft = S.drafts.get(submittedKey);
          if (draft?.['commerce-submissionId'] === newOrderId) delete draft['commerce-submissionId'];
          for (const form of activeForms) {
            const field = form.elements['commerce-submissionId'];
            if (field?.value === newOrderId) field.value = '';
          }
        }
        if (matches(S.route) && !$('#main form[data-commerce-draft]')) A.render();
        A.notify(unchanged ? '记录已保存到服务器数据库' : '记录已保存，后续输入已保留');
      }
      timing?.finish();
    };
    void commit
      .then(
        acceptSave,
        async (error) => {
          if (error?.matches?.length && S.route === route && S.drawerContext === drawerContext && submittedForm?.isConnected) {
            orderSound('error');
            diagnosticError(error.message, error);
            const field = cardInputs.find(([input]) => input.value)?.[0];
            tenantCardStatus(field, error.message, error.matches);
            if (submittedForm.id === 'commerce-contact-form' && error.matches.length === 1)
              void locateTenantCard(error.matches[0]);
            return;
          }
          if (error?.status === 409) {
            let refreshedCustomer = false;
            try {
              const result = await localData.load('commerce');
              await Promise.all(participants.map((item) => item.reload?.()));
              if (newOrderId && result.data?.orders?.some(row => row.id === newOrderId)) {
                acceptSave(result);
                return;
              }
              acceptLocalCommerce(result);
              if (submittedForm?.id === 'commerce-contact-form') showContactConflict(submittedForm);
              refreshedCustomer = refreshOrderCustomerLookups();
              if (submitter && S.route === route && !refreshedCustomer) A.render();
              if (submittedForm?.id === 'commerce-contact-form' && submittedForm.isConnected && S.route === route)
                updateTenantPhoneError(submittedForm);
            } catch {
              if (!submitter) localPhase = 'error';
            }
            diagnosticError((error.message || '资料已经变化') + '。' + (refreshedCustomer
              ? '本次未保存，请核对客户及订单后再提交' : '本次未保存，请重新打开并核对当前数据'), error);
            orderSound('error');
          } else if (error?.status >= 400 && error.status < 500) {
            diagnosticError(error.message || '服务器保存失败，草稿已保留', error);
            orderSound('error');
          } else if (submitter) {
            try {
              const result = await localData.load('commerce');
              if (result.data?.orders?.some(row => row.id === newOrderId) ||
                  result.data?.logs?.some(entry => entry.id === next.logs[0]?.id)) {
                acceptSave(result);
                return;
              }
              acceptLocalCommerce(result);
              if (S.route === route) A.render();
              diagnosticError('已重新读取资料，本次操作未登记，可重试', error);
              orderSound('error');
            } catch {
              diagnosticError('暂时无法确认保存结果，可重试核对', error);
            }
          } else {
            localPhase = 'error';
            diagnosticError('暂时无法确认服务器保存结果，请刷新核对记录后再提交', error);
          }
        }
      )
      .finally(() => {
        feedback?.finish();
        protectedContent?.removeAttribute('aria-busy');
        saving = false;
      });
  }
  function log(type, entityId, detail, relatedOrderId) {
    logs.unshift({
      id: uid('commerce-log'),
      type,
      entityId,
      detail,
      ...(relatedOrderId ? { relatedOrderId } : {}),
      at: now(),
      actor: currentOperator().name || '历史未记录',
      actorId: currentOperator().id
    });
    return logs[0];
  }
  function normalizedPlan(plan) {
    return normalizedListPlan(plan);
  }
  function isExternal(source) {
    return /vendure|兑换码|cdk|redeem/i.test(String(source));
  }
  function parseDate(text) {
    const date = String(text || '').replace(' ', 'T');
    if (/T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(date))
      return Date.parse(date + '+08:00');
    return /T.*(?:Z|[+-]\d{2}:?\d{2})$/i.test(date) ? Date.parse(date) : NaN;
  }
  function dateInput(text) {
    const timestamp = parseDate(text);
    return Number.isFinite(timestamp) ? beijingClock.format(timestamp).replace(' ', 'T') : '';
  }
  function readContactIndexes() {
    if (!contactIndexes || contactIndexes.customerCount !== customers.length || contactIndexes.tenantCount !== tenants.length) {
      const byId = rows => {
        const index = new Map();
        for (const row of rows) if (!index.has(row.id)) index.set(row.id, row);
        return index;
      };
      contactIndexes = { customers: byId(customers), tenants: byId(tenants), customerCount: customers.length, tenantCount: tenants.length };
    }
    return contactIndexes;
  }
  function customerLabel(id) {
    return readContactIndexes().customers.get(id)?.name || '待补充客户';
  }
  function tenantLabel(id) {
    return readContactIndexes().tenants.get(id)?.name || '未关联租户';
  }
  function cleanClose(key) {
    if (key) {
      S.drafts.delete(key);
      for (const form of document.querySelectorAll('form[data-commerce-draft]'))
        if (form.dataset.commerceDraft === key) form.removeAttribute('data-commerce-draft');
    }
    const drawer = $('#drawer');
    if (drawer?.open) drawer.close();
    S.drawerContext = '';
  }
  function field(label, id, control, required = false, help = '', span = '', hidden = false) {
    const html = A.field(label, `commerce-${id}`, control, required, help)
      .replace(`for="commerce-${id}"`, `for="commerce-${id}${control.includes(`id="commerce-${id}-picker"`) ? '-picker' : ''}"`);
    const attributes = `data-commerce-field="${id}"${hidden ? ' hidden' : ''}`;
    return span
      ? `<div class="${span}" ${attributes}>${html}</div>`
      : html.replace('<div class="field"', `<div class="field" ${attributes}`);
  }
  function input(id, initial = '', attributes = '') {
    return A.input(`commerce-${id}`, initial, attributes);
  }
  function select(id, choices, selected = '', attributes = '') {
    const html = A.select(`commerce-${id}`, choices, selected);
    return attributes ? html.replace('<select ', `<select ${attributes} `) : html;
  }
  function searchableSelect(id, label, choices, selected = '', actions = '', editable = '') {
    const value = choices.find(([value]) => String(value) === String(selected))?.[1] || choices[0]?.[1] || '请选择';
    const prefix = `commerce-${id}`;
    const control = select(id, choices, selected).replace('<select ', '<select hidden aria-hidden="true" tabindex="-1" ');
    return `<div class="commerce-search-picker field-row${editable ? ' commerce-email-history' : ''}">
      ${editable}
      <button type="button" id="${prefix}-picker" class="button commerce-picker-trigger"
        role="combobox" aria-label="${E(label)}" aria-expanded="false" aria-haspopup="listbox"
        aria-controls="${prefix}-options" aria-describedby="${editable ? 'commerce-email' : prefix}-error"
        popovertarget="${prefix}-popover" title="${E(value)}">
        <span class="commerce-picker-label">${editable ? '历史邮箱' : E(value)}</span>${A.icon('down')}
      </button>
      ${editable ? control.replace(` name="${prefix}"`, '') : control}${actions}
      <div class="commerce-picker-popover" id="${prefix}-popover" popover="auto">
        <input type="search" data-commerce-picker="${id}" aria-label="搜索${E(label)}"
          placeholder="搜索${E(label)}" aria-controls="${prefix}-options" autocomplete="off" />
        <div id="${prefix}-options" class="commerce-picker-options" role="listbox" aria-label="${E(label)}"></div>
        <p class="commerce-picker-empty" role="status" hidden>没有匹配的${E(label)}</p>
      </div>
    </div>`;
  }
  function filterPicker(search, opening = false) {
    const picker = search.closest('.commerce-search-picker');
    const select = picker?.querySelector('select');
    if (!select) return;
    const trigger = picker.querySelector('.commerce-picker-trigger');
    const label = select.selectedOptions[0]?.text || select.options[0]?.text || '请选择';
    if (!picker.classList.contains('commerce-email-history')) {
      trigger.querySelector('.commerce-picker-label').textContent = label;
      trigger.title = label;
    } else {
      const history = trigger.querySelector('.commerce-picker-label').textContent;
      trigger.title = select.disabled ? `该客户暂无可选${history}` : `选择${history}，或直接填写`;
    }
    trigger.disabled = select.disabled;
    const popup = picker.querySelector('.commerce-picker-popover');
    if (!opening && !popup.matches(':popover-open')) return;
    const terms = search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const showUnavailable = select.id === 'commerce-cardId' && select.form && orderCardSource(select.form)?.pool === false;
    const options = [...select.options].filter(option => (!option.disabled || showUnavailable) &&
      (option.value ? terms.every(term => option.text.toLowerCase().includes(term)) : terms.length === 0));
    picker.querySelector('.commerce-picker-options').innerHTML = options.map(option =>
      `<button type="button" class="commerce-picker-option" role="option" aria-selected="${option.selected}" tabindex="-1" data-action="commerce-picker-select" data-value="${E(option.value)}"${option.disabled ? ' disabled aria-disabled="true"' : ''}>${E(option.text)}</button>`).join('');
    picker.querySelector('.commerce-picker-empty').hidden = options.some(option => option.value);
  }
  function positionPicker(popup) {
    const trigger = popup.matches('.order-customer-suggestions') ? popup.previousElementSibling
      : popup.closest('.commerce-search-picker').querySelector('.commerce-picker-trigger');
    const anchor = trigger.getBoundingClientRect();
    if (anchor.bottom < 0 || anchor.top > innerHeight) {
      popup.hidePopover();
      return;
    }
    const viewport = window.visualViewport;
    const left = viewport?.offsetLeft || 0;
    const top = viewport?.offsetTop || 0;
    const width = viewport?.width || innerWidth;
    const height = viewport?.height || innerHeight;
    const below = top + height - anchor.bottom - 8;
    const above = anchor.top - top - 8;
    const openBelow = below >= Math.min(280, above);
    popup.style.width = `${Math.min(Math.max(anchor.width, 240), width - 16)}px`;
    popup.style.maxHeight = `${Math.max(80, Math.min(320, height - 16, openBelow ? below : above))}px`;
    const bounds = popup.getBoundingClientRect();
    popup.style.left = `${Math.max(left + 8, Math.min(anchor.left, left + width - bounds.width - 8))}px`;
    popup.style.top = `${Math.max(top + 8, Math.min(openBelow ? anchor.bottom + 4 : anchor.top - bounds.height - 4, top + height - bounds.height - 8))}px`;
  }
  const section = A.formSection;
  function panelTitle(title, description = '', actions = '', actionAttributes = '') {
    return `<div class="panel-heading"><div class="section-title-row"><h2>${E(title)}</h2>${A.titleInfo(title, description, `commerce-panel-${title.replace(/\s/g, '')}`)}</div><div class="toolbar-right"${actionAttributes ? ` ${actionAttributes}` : ''}>${actions}</div></div>`;
  }
  function routeButton(label, route, kind = '', icon = '') {
    return A.button(label, 'commerce-go', kind, icon, `data-route="${E(route)}"`);
  }
  function tabs(choices, active, action, attributes = '') {
    const items = choices.map(([id, name, count]) => {
      const countId = `${action}-${id}-count`;
      const counted = count !== undefined;
      const description = counted ? ` aria-label="${E(name)}" aria-describedby="${countId}"` : '';
      const badge = counted ? `<span class="tab-count" id="${countId}">${E(typeof count === 'number' ? count.toLocaleString('zh-CN') : count)}</span>` : '';
      return `<button class="tab ${id === active ? 'active' : ''}" role="tab" aria-selected="${id === active}" data-action="${action}" data-tab="${id}"${description}>${E(name)}${badge}</button>`;
    });
    return `<div class="tabs" role="tablist"${attributes ? ` ${attributes}` : ''}>${items.join('')}</div>`;
  }
  function searchField(placeholder, description = placeholder) {
    return `<div class="search-field">${A.icon('search')}<input data-auto-search id="commerce-search" aria-label="搜索当前列表" title="${E(description)}" maxlength="500" placeholder="${E(placeholder)}" value="${E(S.query || '')}" /></div>`;
  }
  function toolbar(placeholder, { actions = '', filters = '', description = placeholder } = {}) {
    return `<div class="toolbar list-filter-toolbar"><div class="toolbar-left">${searchField(placeholder, description)}
      ${filters ? `<div class="list-filter-fields">${filters}</div>` : ''}</div>
      <div class="toolbar-right" data-page-actions>${actions}</div></div>`;
  }
  function property(label, content, raw = false, action = '') {
    return `<div class="property-row"><span>${E(label)}</span><strong>${raw ? content : E(content || '—')}</strong>${action}</div>`;
  }
  function maskContact(value) {
    const characters = Array.from(value);
    if (characters.length <= 6) return '****';
    return characters.slice(0, 2).join('') + '****' + characters.slice(-2).join('');
  }
  function orderContactValue(order, customer, channel) {
    const field = channel === 'phone' ? 'customerPhone' : channel;
    return String(order[field] ?? '').trim() || String(customer?.[channel] ?? '').trim();
  }
  function chatPhoneNumber(value) {
    const digits = contactKey(value, 'phone').replace(/^(?:\+|00)/, '');
    return /^[1-9]\d{6,14}$/.test(digits) ? digits : '';
  }
  function contactLink(channel, value) {
    if (channel !== 'whatsapp' && channel !== 'telegram') return '';
    const text = value.normalize('NFKC');
    if (channel === 'whatsapp') {
      const shortCode = text.match(/^(?:https?:\/\/)?wa\.me\/message\/([a-z0-9_-]+)\/?(?:[?#].*)?$/i)?.[1];
      if (shortCode) return `https://wa.me/message/${shortCode}`;
      const savedTarget = text.match(/^(?:https?:\/\/)?wa\.me\/(\d+)\/?(?:[?#].*)?$/i)?.[1];
      const number = chatPhoneNumber(savedTarget || text);
      return number ? `https://wa.me/${number}` : '';
    }
    const target = text.match(/^(?:https?:\/\/)?(?:t\.me|telegram\.(?:me|dog))\/(\+?[a-z0-9_]+)\/?(?:[?#].*)?$/i)?.[1] || text;
    const number = chatPhoneNumber(target);
    if (number) return `https://t.me/+${number}`;
    const username = target.replace(/^@/, '');
    return /^[a-z][a-z0-9_]{3,31}$/i.test(username) ? `https://t.me/${username}` : '';
  }
  function contactProperty(label, channel, value, copyAndOpen = false) {
    const text = String(value ?? '').trim();
    if (!text) return property(label, '');
    const href = contactLink(channel, text);
    const link = href
      ? `<a class="text-button contact-detail-link" href="${E(href)}" target="_blank" rel="noopener noreferrer" aria-label="打开 ${E(label)}（新标签页）">打开 ${A.icon('external')}</a>`
      : '';
    const copy = A.textAction('复制', 'copy-value', `data-value="${E(text)}" aria-label="复制${E(label)}"`);
    return property(label, text, false, copyAndOpen
      ? `<span class="action-links subscription-contact-actions">${copy}${link}</span>` : link || copy);
  }
  function subscriptionContacts(contacts, labelsOnly = false) {
    const channels = customerChannels.filter(([key]) => String(contacts?.[key] ?? '').trim());
    return channels.map(([key, label]) => {
      const name = key === 'wechat' ? '微信' : label;
      return labelsOnly ? name : contactProperty(name, key, contacts[key], true);
    }).join(labelsOnly ? ' · ' : '');
  }
  function timeline(entityId) {
    const rows = logs.filter((row) => row.entityId === entityId);
    return rows.length
      ? `<ul class="timeline">${rows.map((row) => {
        const at = row.type === tenantRenewalHandledAction ? dateInput(row.at).replace('T', ' ') : row.at;
        return `<li><div><strong>${E(row.type)}</strong><p>${E(at)} · ${E(localData?.operatorLabel?.(row.actorId, row.actor) || row.actor)} · ${E(row.detail)}</p></div></li>`;
      }).join('')}</ul>`
      : A.empty('暂无操作记录', '新的修改、退款、续费和付款登记会显示在这里。');
  }
  function costsFor(order) {
    const rules = order.costSettings || costSettings,
      rates = order.rates || fxRates;
    if (!amountValid(order.paidAmount || ''))
      return { total: null, items: [], label: '代付金额未确认' };
    const costItem = (key, label, originalAmount, originalCurrency, amount = cny(originalAmount, originalCurrency, rates)) =>
      ({ key, label, originalAmount, originalCurrency, amount });
    const items = [costItem('subscription', order.payment === '苹果内购' ? '订阅面额' : '代付金额',
      order.paidAmount, order.paidCurrency)];
    if (order.product.startsWith('Claude')) {
      if (order.payment === '苹果内购') {
        items[0] = costItem('subscription', `苹果内购折扣后成本（${rules.appleDiscount}）`,
          M.multiply(order.paidAmount, rules.appleDiscount), order.paidCurrency, M.multiply(items[0].amount, rules.appleDiscount));
      } else {
        items.push(costItem('service', '代付服务费', rules.claudeBankFeeMyr, 'MYR'),
          costItem('kyc', 'KYC 认证成本', rules.claudeAccountCostMyr, 'MYR'));
      }
    } else if (order.payment === '银行卡') {
      const issue = order.issueFeeSnapshot || issueFeeSnapshot(order, rules);
      if (issue.applied)
        items.push(costItem('card-issue', `本卡首次开卡费（${issue.cardId}）`, issue.amountUsd, 'USD'));
      items.push(costItem('payment-percent', '支付比例手续费', M.multiply(order.paidAmount, rules.cardPercent), order.paidCurrency,
        M.multiply(items[0].amount, rules.cardPercent)),
        costItem('payment-fixed', '每笔固定手续费', rules.cardPerPaymentUsd, 'USD'));
    }
    const returned =
      order.payment === '苹果内购'
        ? A.modules.appleBalance?.getOrderLedger?.(order.id)?.returned || '0'
        : '0';
    let appleReturnCost = '0';
    if (M.compare(returned, '0') > 0) {
      const recoverable = isClaude(order) ? M.multiply(returned, rules.appleDiscount) : returned;
      appleReturnCost = cny(returned, order.paidCurrency, rates);
      if (isClaude(order)) appleReturnCost = M.multiply(appleReturnCost, rules.appleDiscount);
      items.push(costItem('recovery', 'Apple 余额已退回成本', M.subtract('0', recoverable), order.paidCurrency,
        M.subtract('0', appleReturnCost)));
    }
    if (
      amountValid(order.emailCostAmount || '0') &&
      M.compare(order.emailCostAmount || '0', '0') > 0
    )
      items.push(costItem('email', '补充邮箱成本', order.emailCostAmount, order.emailCostCurrency || 'CNY'));
    const channel = String(order.customerSource || customers.find(row => row.id === order.customerId)?.source || '').trim();
    const platformRule = channel === '淘宝'
      ? { label: '淘宝平台手续费', rate: rules.taobaoFeePercent }
      : (channel === '咸鱼' || channel === '闲鱼')
        ? { label: '咸鱼平台手续费', rate: rules.xianyuFeePercent }
        : null;
    if (platformRule && amountValid(String(platformRule.rate ?? '')) && M.compare(String(platformRule.rate), '0') > 0 &&
        orderReceiptRecorded(order) && amountValid(order.saleAmount || '')) {
      const receiptBase = refundable(order);
      if (M.compare(receiptBase, '0') > 0)
        items.push(costItem('platform-fee', platformRule.label, M.multiply(receiptBase, platformRule.rate), order.saleCurrency));
    }
    const standard = sum(items, (row) => row.amount);
    const actual =
      order.costBasis === 'actual' && amountValid(order.actualCostAmount || '')
        ? M.subtract(cny(order.actualCostAmount, order.actualCostCurrency, rates), appleReturnCost)
        : null;
    return {
      total: actual ?? standard,
      standard,
      actual,
      appleReturnCost,
      items,
      label: actual !== null ? '实际净成本（已减到账退回）' : '标准净成本'
    };
  }
  function cards() {
    return localData ? orderCards : A.modules.operations?.getResources?.('cards') || [];
  }
  const cardTail = (card) => card?.last4 || card?.last6 || '';
  const completeCardNumber = value => typeof value === 'string' && /^\d{12,19}$/.test(value) ? value : '';
  const orderBankNumber = order => {
    if (order?.payment !== '银行卡') return '';
    if (Object.hasOwn(order, 'bankCardNumber')) return completeCardNumber(order.bankCardNumber);
    const read = orderBankNumbers.get(order.id);
    if (read && read.version === order.version) return completeCardNumber(read.number);
    const number = completeCardNumber(order.proCardNumber);
    const tail = order.paymentId || '';
    return /^\d{4}(?:\d{2})?$/.test(tail) && !number.endsWith(tail) ? '' : number;
  };
  const bankNumberLabel = value => completeCardNumber(value) || '完整卡号待核对';
  function poolUsage(id) {
    const card = cards().find((row) => row.id === id);
    if (!card || !localData) return '';
    return [
      card.lastUsedAt ? `最近使用 ${dateInput(card.lastUsedAt).replace('T', ' ')}` : '',
      Array.isArray(card.sources) && card.sources.length ? `来源 ${card.sources.join('、')}` : ''
    ].filter(Boolean).join(' · ');
  }
  function refreshPoolUsage(form) {
    const row = form.querySelector('[data-commerce-pool-usage]');
    if (row) {
      row.textContent = poolUsage(form.elements['commerce-cardId']?.value);
      row.hidden = !row.textContent;
    }
  }
  const cardHealthLabels = { normal: '正常', dead: '死卡', unlocking: '解封中' };
  const blockedCard = state => state === 'dead' || state === 'unlocking';
  function cardChoices(product, tenantId, selected, savedNumber = '', historical = false) {
    const gpt = cardPoolProduct(product);
    const items = gpt ? cards() : (tenantCards.get(tenantId)?.items || []);
    const allowed = row => !blockedCard(row.health || bankCardTypes.health[row.id]) || (historical && row.id === selected);
    const options = items.filter(row => allowed(row) && (!gpt || row.id === selected || (row.status !== '停用' && row.active !== false)))
      .map(row => {
        const status = gpt ? (Number.isInteger(row.usageCount) ? `已用 ${row.usageCount} 次` : '') :
          row.used ? '使用中' : row.frozen ? '已冻结' : !row.active ? '已停用' : '未使用';
        const health = cardHealthLabels[row.health || bankCardTypes.health[row.id]];
        return [row.id, [row.label || row.name, bankNumberLabel(row.number),
          gpt ? bankCardTypeName(bankCardTypes.assignments[row.id]) : tenantBankCardType().name, status, health === '正常' ? '' : health].filter(Boolean).join(' · '),
        { disabled: !gpt && row.id !== selected && (row.used || !row.active) }];
      });
    const selectedHealth = items.find(row => row.id === selected)?.health || bankCardTypes.health[selected];
    if (selected && (historical || !blockedCard(selectedHealth)) && !options.some(([id]) => id === selected))
      options.unshift([selected, '已选银行卡 · ' + bankNumberLabel(savedNumber)]);
    return [['', gpt ? '选择银行卡' : '选择租户银行卡'], ...options];
  }
  function orderCardSource(form) {
    const product = form.elements['commerce-product']?.value;
    const mode = form.elements['commerce-proMaterialMode']?.value;
    if (form.elements['commerce-payment']?.value !== '银行卡') return null;
    if (mode === 'manual_card' || mode === 'none') return null;
    if (cardPoolProduct(product)) return { field: 'cardId', pool: true };
    if (mode === 'pool_card') return { field: 'proPoolCardId', pool: true };
    if (isClaude({ product }) && (!mode || mode === 'tenant_card')) return { field: 'cardId', pool: false };
    return null;
  }
  function refreshOrderCardSelection(form) {
    const source = orderCardSource(form);
    const tail = form.elements['commerce-paymentId'];
    const selected = source && form.elements[`commerce-${source.field}`]?.value;
    if (!source || !tail || selected === undefined) return;
    const rows = source.pool ? cards() : tenantCards.get(form.elements['commerce-tenantId']?.value)?.items || [];
    const card = rows.find(row => row.id === selected);
    tail.value = card ? cardTail(card) : selected === tail.dataset.savedCard ? tail.dataset.savedTail : '';
    const display = form.querySelector('#commerce-selectedCardNumber');
    const saved = selected === tail.dataset.savedCard ? orderBankNumber(orders.find(row =>
      row.id === form.elements['commerce-id']?.value)) : '';
    if (display) display.value = selected ? bankNumberLabel(saved || card?.number) : '';
  }
  async function loadOrderCards(form, force = false) {
    const source = orderCardSource(form);
    if (!localData || !source) return;
    const tenantId = form.elements['commerce-tenantId']?.value || '';
    const select = form.elements[`commerce-${source.field}`];
    if (!select || select.tagName !== 'SELECT') return;
    const loadKey = source.pool ? `pool:${source.field}` : tenantId;
    if (!loadKey || (!force && cardLoads.get(form)?.key === loadKey)) return;
    const actorId = currentOperator().id, request = { key: loadKey };
    cardLoads.set(form, request);
    try {
      const snapshot = source.pool ? await localData.orderCards() : await localData.tenantCards(tenantId);
      if (cardLoads.get(form) !== request || currentOperator().id !== actorId || !form.isConnected) return;
      if (source.pool) orderCards = snapshot.items || [];
      else tenantCards.set(tenantId, snapshot);
      const current = orderCardSource(form);
      if (form.isConnected && current?.field === source.field && current.pool === source.pool &&
          (source.pool || form.elements['commerce-tenantId'].value === tenantId)) {
        const prior = orders.find(row => row.id === form.elements['commerce-id']?.value);
        const previousSelection = select.value;
        const selected = snapshot.items?.find(row => row.id === previousSelection);
        const historical = Boolean(prior && (prior.paidConfirmed || hasPaymentHistory(prior)) &&
          [prior.cardId, prior.proPoolCardId].includes(previousSelection));
        const adopted = customerEntryPath.test(S.route) && form.dataset.commerceDraft === 'commerce-order:' + S.route;
        const unavailableHealth = !historical && (blockedCard(selected?.health || bankCardTypes.health[previousSelection]) ||
          (adopted && previousSelection && !selected));
        const frozen = selected?.frozen && (!prior || (!prior.paidConfirmed && !hasPaymentHistory(prior)));
        const unavailable = !source.pool && selected && (selected.used || !selected.active) && prior?.cardId !== selected.id;
        if (frozen || unavailable || unavailableHealth) {
          select.value = '';
          const number = form.elements['commerce-tenantCardNumber'];
          if (number?.dataset.fromSelection) clearRevealedCard(form);
          else if (number?.value) queueTenantCardLookup(number);
          refreshOrderCardType(form);
        }
        const retainedSelection = select.value;
        select.innerHTML = A.options(cardChoices(source.pool ? 'GPT' : 'Claude', tenantId, retainedSelection,
          historical ? orderBankNumber(prior) : '', historical), retainedSelection);
        const search = select.closest('.commerce-search-picker')?.querySelector('input[type="search"]');
        if (search) filterPicker(search);
        refreshOrderCardSelection(form);
        if (source.pool && source.field === 'cardId') refreshPoolUsage(form);
        A.setError(`commerce-${source.field}`, unavailableHealth ? '原选银行卡已不可用，请重新选择' : '');
        return true;
      }
    } catch (error) {
      if (cardLoads.get(form) !== request) return;
      cardLoads.delete(form);
      if (form.isConnected && orderCardSource(form)?.field === source.field)
        A.setError(`commerce-${source.field}`, error.message || '未能读取银行卡，请重试');
      return false;
    }
  }
  function cardIssueRecorded(cardId, excludeId = '') {
    return (
      Boolean(cardId) &&
      orders.some(
        (row) =>
          row.id !== excludeId &&
          row.issueFeeSnapshot?.applied &&
          row.issueFeeSnapshot.cardId === cardId
      )
    );
  }
  function issueFeeSnapshot(order, settings = costSettings) {
    const existing = orders.find((row) => row.id === order.id);
    if (existing?.issueFeeSnapshot && (existing.cardId === order.cardId || hasPaymentHistory(existing)))
      return safeClone(existing.issueFeeSnapshot);
    return {
      cardId: order.cardId || '',
      ...(order.product === 'GPT' && order.payment === '银行卡' && order.paidConfirmed && !order.cardId
        ? { pending: true } : {}),
      applied:
        cardPoolProduct(order.product) &&
        order.payment === '银行卡' &&
        Boolean(order.cardId) &&
        Boolean(order.includeIssueFee) &&
        !cardIssueRecorded(order.cardId, order.id),
      amountUsd: settings.cardIssueUsd,
      at: now()
    };
  }
  function completenessReasons(order) {
    return orderListMissing(order, customers, orderEvaluationTime());
  }
  let accountingFrameClock;
  function accountingReadClock() {
    if (accountingFrameClock === undefined) {
      accountingFrameClock = Date.now();
      Promise.resolve().then(() => { accountingFrameClock = undefined; });
    }
    return accountingFrameClock;
  }
  async function refreshStatisticsAppleBalance() {
    const apple = A.modules.appleBalance;
    if (!localData || S.route !== 'orders/statistics' || !apple?.canReadAccounting()) return true;
    const result = await apple.refreshLocalBalance();
    if (S.route === 'orders/statistics') A.render();
    return result;
  }
  function localAccountingOptions(order, currency, clock, expenses) {
    if (cardIssueContext?.clock !== clock)
      cardIssueContext = { clock, allocations: finance.buildCardIssueAllocations(orders, { clock }) };
    return {
      currency, clock, cardIssueAllocations: expenses?.allocations || cardIssueContext.allocations,
      expenseReceipts: expenses?.byOrder.get(order.id),
      appleLedger: order.payment === '苹果内购' ? A.modules.appleBalance?.getOrderLedger?.(order.id) : undefined,
      customerSource: order.customerSource || customers.find(row => row.id === order.customerId)?.source || ''
    };
  }
  function localAccounting(order, currency = costSettings.currency, clock = accountingReadClock(), { costOnly = false, expenses } = {}) {
    if (!finance) return { status: 'pending', reason: '汇率核算模块尚未接入' };
    const calculate = costOnly ? finance.calculateOrderCost : finance.calculateOrder;
    return calculate(order, localAccountingOptions(order, currency, clock, expenses));
  }
  const paymentRecordedForAccounting = order => finance?.hasRecordedPaymentAmount(order) ?? Boolean(order.paidConfirmed);
  const paymentPendingForAccounting = (order, result) =>
    result?.requiresPaymentConfirmation ?? !paymentRecordedForAccounting(order);
  function financialPendingReasons(order, accounting) {
    const reasons = [];
    const result = localData ? (accounting || localAccounting(order)) : null;
    if (!orderReceiptRecorded(order)) reasons.push('缺少已登记的收款金额');
    if (paymentPendingForAccounting(order, result)) reasons.push('缺少已登记的代付金额或币种');
    if (result && result.status !== 'ready') reasons.push(result.reason, ...(result.additionalReasons || []));
    return [...new Set(reasons)];
  }
  function pendingReasons(order, accounting) {
    return [...new Set([...completenessReasons(order), ...financialPendingReasons(order, accounting)])];
  }
  function paymentStatus(order) {
    return order.list?.payment || listPaymentStatus(order);
  }
  function hasOpeningEvidence(order, at) {
    return orderOpeningConfirmed(order, at, legacyOpeningOrders.has(order.id));
  }
  const orderEvaluationTime = () => localData ? Date.now() : parseDate(now());
  function subscriptionStatus(order) {
    return order.list?.expiry || listSubscriptionStatus(order, orderEvaluationTime(), {
      legacy: legacyOpeningOrders.has(order.id), released: endedInventoryOrder(order)
    });
  }
  function refundStatus(order) {
    const total = sum(order.refunds || [], (row) => row.amount);
    return M.compare(total, '0') <= 0
      ? '未退款'
      : M.compare(total, order.saleAmount || '0') >= 0
        ? '全额退款'
        : '部分退款';
  }
  function accountStatus(order) {
    if (order.list) return order.list.operation;
    if (personalProduct(order.product)) {
      const summary = order.accountId && A.modules.inventory?.accountSummary?.(order.accountId);
      return summary?.label || labelOf(openingChoices, order.entitlementStatus);
    }
    if (isClaude(order)) {
      if (!claudeAccountTracked(order)) return '—';
      const issue = A.modules.inventory?.claudeOrderAccountIssue?.(order);
      if (issue) return issue;
    }
    return { active: '使用中', frozen: '冻结', abandoned: '弃用' }[
      operating.get(String(order.email).toLowerCase())?.status || 'active'
    ];
  }
  function orderBusinessStatus(order) {
    return order.cancelled ? '已撤单' : isClaude(order) ? '未撤单' : '正常';
  }
  function independentStatuses(order) {
    return {
      payment: paymentStatus(order),
      completeness: orderStatus(order),
      subscription: subscriptionStatus(order),
      refund: refundStatus(order),
      account: accountStatus(order),
      business: orderBusinessStatus(order)
    };
  }
  function isClaude(order) {
    return String(order?.product || '').startsWith('Claude');
  }
  function claudeAccountTracked(order) {
    return isClaude(order) && Boolean(subscriptionEmail(order));
  }
  const proMaterialLabels = {
    manual_card: '手动填写银行卡', pool_card: '自动充值银行卡', tenant_card: '租户银行卡',
    people: '原人员与补充资料', none: '暂不登记银行卡资料'
  };
  const cardMaterialModes = ['manual_card', 'pool_card', 'tenant_card'];
  function orderMaterialChoices(product, existing) {
    if (isClaude({ product })) {
      const historical = existing?.payment === '银行卡' ? proMaterialMode(existing) : null;
      return [
        ...(historical === '' ? [['', '沿用原订单资料']] : []),
        ...['none', ...cardMaterialModes].map(mode => [mode, proMaterialLabels[mode]]),
        ...(historical === 'people' ? [['people', proMaterialLabels.people]] : [])
      ];
    }
    const poolMode = proMaterialMode(existing) === 'pool_card' ? 'pool_card' : '';
    return [['none', proMaterialLabels.none], [poolMode, '选择自动充值银行卡'], ['manual_card', proMaterialLabels.manual_card]];
  }
  function usesOrderTenant(mode) {
    return mode === 'tenant_card' || mode === 'people' || !mode;
  }
  function proMaterialMode(order) {
    return order?.payment === '银行卡' && Object.hasOwn(proMaterialLabels, order.proMaterialMode)
      ? order.proMaterialMode : '';
  }
  function orderCardSerialAvailable(order) {
    const mode = proMaterialMode(order);
    return order.payment === '银行卡' && mode !== 'tenant_card';
  }
  function hasProPeople(order) {
    return Boolean(order.tenantId || order.phone);
  }
  function proMaterialLabel(order) {
    const mode = proMaterialMode(order);
    return mode ? proMaterialLabels[mode] : order.payment === '银行卡' ? '原订单资料' : '不适用';
  }
  function pruneProMaterialFields(order) {
    const mode = proMaterialMode(order);
    if (!mode) delete order.proMaterialMode;
    if (mode !== 'manual_card') {
      const prior = orders.find(row => row.id === order.id);
      if (order.payment === '银行卡' && order.cardId && prior?.cardId === order.cardId && prior.proCardNumber)
        order.proCardNumber = prior.proCardNumber;
      else delete order.proCardNumber;
    }
    if (!orderCardSerialAvailable(order)) delete order.proCardSerial;
    if (mode !== 'tenant_card' || !order.tenantCardNumber) delete order.tenantCardNumber;
  }
  function availableStock(product, currentOrderId = '') {
    const available = A.modules.inventory?.listDeliverableAccounts?.(product) ||
      A.modules.inventory?.listAvailableAccounts?.(product) || [];
    return personalProduct(product) ? available.filter(account => !orders.some(order =>
      order.id !== currentOrderId && order.accountId === account.id && !order.cancelled &&
      order.businessType === '成品交付' && order.entitlementStatus !== 'active')) : available;
  }
  function appleAccounts() {
    return A.modules.appleBalance?.list?.() || [];
  }
  function appleMatch(plan, min, max) {
    const band = appleMatchDefaults[normalizedPlan(plan)] || ['', ''];
    return [min || band[0], max ?? band[1]];
  }
  function previousAppleOrder(order) {
    return orders.filter((row) => row.id !== order.id && row.product === order.product &&
      (personalProduct(order.product) ? row.customerId === order.customerId && sameSubscriptionAccount(row, order)
        : order.email && row.email?.toLowerCase() === order.email.toLowerCase()) && row.appleIdId &&
      row.payment === '苹果内购' && row.paidConfirmed && !row.cancelled)
      .sort((a, b) => String(b.start).localeCompare(String(a.start)))[0];
  }
  function appleIndex() {
    return A.modules.appleBalance?.fundingIndex?.(orders);
  }
  function appleMatchCheck(wallet, order, index = appleIndex(), forSelection = false) {
    if (!index) return null;
    const original = orders.find(row => row.id === order.id);
    const reserved = original?.appleIdId && original.appleIdId === order.appleIdId && !original.cancelled;
    return window.IDAppleFunding.appleFundingEligibility(wallet, order, index, currencySettings, {
      actual: !original || order.paidConfirmed === true, quotedPrice: reserved ? original.appleFunding?.expected : '', forSelection
    });
  }
  function appleEligible(wallet, order, forSelection = false) {
    const check = appleMatchCheck(wallet, order, appleIndex(), forSelection);
    if (check) return !check.error;
    if (localData && (wallet.status !== '正常' || (wallet.health && wallet.health !== 'normal'))) return false;
    if (wallet.currency !== 'USD' || !amountValid(wallet.balance || '') ||
        (amountValid(order.paidAmount || '') && M.compare(wallet.balance, order.paidAmount) < 0)) return false;
    if (order.businessType === '续费') {
      const previous = previousAppleOrder(order);
      if (previous || !personalProduct(order.product)) return previous?.appleIdId === wallet.id;
    }
    if (personalProduct(order.product)) return !orders.some(row =>
      row.id !== order.id && row.appleIdId === wallet.id && row.paidConfirmed) &&
      !A.modules.appleBalance?.entries?.(wallet.id).some(row => row.orderId);
    const [min, max] = appleMatch(order.plan, order.appleMatchMin, order.appleMatchMax);
    return amountValid(min) && (!max || amountValid(max)) && M.compare(wallet.balance, min) >= 0 &&
      (!max || M.compare(wallet.balance, max) <= 0) &&
      !orders.some((row) => row.id !== order.id && row.appleIdId === wallet.id && row.paidConfirmed) &&
      !A.modules.appleBalance?.entries?.(wallet.id).some((row) => row.orderId);
  }
  function appleOptions(selectedId, order) {
    const wallets = appleAccounts();
    const index = appleIndex();
    const choices = wallets.filter(wallet => wallet.id === selectedId ||
      (index ? !appleMatchCheck(wallet, order, index, true).error : appleEligible(wallet, order, true)))
      .sort((a, b) => M.compare(a.balance, b.balance) || a.id.localeCompare(b.id))
      .map(wallet => [wallet.id, appleLabel(wallet.id)]);
    if (selectedId && !choices.some(([id]) => id === selectedId)) choices.unshift([selectedId, '已选苹果 ID']);
    return [['', '请选择用于订阅的苹果 ID'], ...choices];
  }
  const appleForms = new WeakSet();
  function loadAppleOptions(form, retry = false) {
    const select = form.querySelector('#commerce-appleIdId');
    if (!localData || !select || (appleForms.has(form) && !retry)) return;
    appleForms.add(form);
    const selectionRendered = Boolean(select.value);
    const previousSelection = select.value || select.parentElement.dataset.selected || '';
    void Promise.all([
      A.modules.appleBalance?.ensureReady?.(),
      A.modules.inventory?.refreshLocalInventory?.()
    ]).then(
      ([ready]) => {
        if (!form.isConnected || !ready) return;
        select.parentElement.dataset.selected = '';
        const selected = select.value || (selectionRendered ? '' : previousSelection);
        select.innerHTML = A.options(appleOptions(selected, orderFromForm(form)), selected);
        refreshAppleOptions(form);
      },
      () => appleForms.delete(form)
    );
  }
  function refreshAppleOptions(form) {
    const select = form.elements['commerce-appleIdId'];
    if (!select || select.disabled || form.elements['commerce-payment']?.value !== '苹果内购') return;
    const order = orderFromForm(form);
    const index = appleIndex(), rules = window.IDAppleFunding;
    const region = form.elements['commerce-appleStoreRegion'];
    const original = orders.find(row => row.id === order.id);
    const bound = index && order.customerId ? rules.appleBinding(index, order) : null;
    const retained = original?.appleIdId || (!original?.accountId && bound?.id) || '';
    let selected = retained || select.value;
    if (index && region) {
      region.disabled = Boolean(retained);
      if (retained) {
        const fixedRegion = original?.appleStoreRegion || A.modules.appleBalance.get(retained)?.appStoreRegion || '';
        region.value = order.appleStoreRegion = fixedRegion;
      }
      if (!retained && selected && !appleEligible(A.modules.appleBalance.get(selected), order, true)) selected = '';
    } else if (!retained && personalProduct(order.product) && order.businessType === '续费' && !order.id) {
      selected = previousAppleOrder(order)?.appleIdId || selected;
    }
    const choices = appleOptions(selected, order);
    select.innerHTML = A.options(choices, selected);
    const notice = form.querySelector('[data-apple-match-notice]');
    if (notice) {
      const check = selected ? appleMatchCheck(A.modules.appleBalance.get(selected), { ...order, appleIdId: selected }, index, true) : null;
      const expected = check?.expected || rules?.applePrice(currencySettings, order.product, order.plan, order.appleStoreRegion);
      const excluded = !selected && choices.length === 1 && index
        ? [...new Set(appleAccounts().map(wallet => appleMatchCheck(wallet, order, index, true)?.error).filter(Boolean))].join('；') : '';
      const issue = bound?.conflict ? '历史苹果 ID 绑定存在冲突，请核对原订单' :
        order.businessType === '续费' && !retained && order.customerId && order.email
          ? '未找到原订阅的苹果 ID 绑定，请核对历史付款记录' : check?.error || excluded;
      notice.textContent = check?.shortage ? `苹果 ID 余额不足，还需 ${M.formatUnits(check.shortage, 4)} USD`
        : issue || (expected ? `参考代付 ${expected} USD` : '');
    }
    const search = select.closest('.commerce-search-picker')?.querySelector('input[type="search"]');
    if (search) filterPicker(search);
  }
  function appleLabel(id) {
    const wallet = A.modules.appleBalance?.get?.(id);
    return wallet
      ? `${wallet.email} · 余额 ${display(wallet.balance)} ${currencyLabel(wallet.currency)}`
      : '请选择苹果 ID';
  }
  function stockChoices(product) {
    return [['', '选择本产品的可用账号'], ...availableStock(product).map(row =>
      [row.email, `${row.email} · ${row.inventoryState === 'claimed' ? '本人已提取' : '库存可用'}`])];
  }
  function refundable(order) {
    return M.subtract(
      order.saleAmount || '0',
      sum(order.refunds || [], (row) => row.amount)
    );
  }
  function canRefundOrder(order) {
    if (order.cancelled || !(order.list?.receiptRecorded ?? orderReceiptRecorded(order))) return false;
    try {
      return M.compare(refundable(order), '0') > 0;
    } catch {
      // An unreadable historical amount cannot establish a refundable balance.
      return false;
    }
  }
  function bankReturned(order) {
    return sum(order.bankReturns || [], (row) => row.amount);
  }
  function bankReturnLimit(order) {
    return order.payment === '银行卡' && order.paidConfirmed &&
      (order.cardId || proMaterialMode(order)) && !order.cancelled
      ? M.subtract(order.paidAmount || '0', bankReturned(order))
      : '0';
  }
  function bankReturnSource(order) {
    const mode = proMaterialMode(order);
    if (mode === 'manual_card') return `${bankNumberLabel(orderBankNumber(order))} · 卡序列号 ${order.proCardSerial || '未记录'}`;
    if (mode === 'people') return proMaterialLabels.people;
    return bankNumberLabel(orderBankNumber(order));
  }
  function profit(order, accounting = localData ? localAccounting(order) : null) {
    if (order.cancelled || order.draft || ['draft', 'failed', '草稿', '失败'].includes(order.status) ||
        financialPendingReasons(order, accounting).length) return null;
    if (localData) return accounting.profit;
    const cost = costsFor(order);
    if (cost.total === null) return null;
    return M.subtract(cny(refundable(order), order.saleCurrency, order.rates), cost.total);
  }
  function shownProfit(order, accounting) {
    const amount = profit(order, accounting);
    return amount === null || localData ? amount : shownCurrency(amount, costSettings.currency, order.rates);
  }
  function orderStatus(order) {
    return orderIsIncomplete(order) ? '待补全' : '资料完整';
  }
  const orderIsIncomplete = order => order.list?.pending ?? Boolean(completenessReasons(order).length);
  function orderNumber() {
    const maximum = localData ? orders.reduce((current, row) =>
      Math.max(current, Number(/^OD-LOCAL-(\d{1,12})$/.exec(row.orderNo)?.[1] || 0)), 0) : orders.length;
    return `OD-${localData ? 'LOCAL' : 'DEMO'}-${String(maximum + 1).padStart(4, '0')}`;
  }
  function seedOrder(index, product, plan, email) {
    return {
      id: `commerce-order-${index}`,
      orderNo: `OD-DEMO-${String(index).padStart(4, '0')}`,
      product,
      plan,
      email,
      customerId: index === 10 ? '' : customers[(index - 1) % customers.length].id,
      accountSource: '客户自有',
      accountId: '',
      businessType: '续费',
      payment: index % 2 ? '银行卡' : '苹果内购',
      paymentId: index % 2 ? '062847' : 'apple.demo@example.test',
      cardId: index % 2 ? (index === 1 ? 'card-demo-1' : 'card-demo-2') : '',
      issueFeeSnapshot: {
        cardId: index === 1 ? 'card-demo-1' : 'card-demo-2',
        applied: index === 1,
        amountUsd: costSettings.cardIssueUsd,
        at: '2026-10-08 14:30'
      },
      paidAmount: index % 2 ? (product === 'GPT' ? '1100' : '100') : '20',
      appleIdId: index % 2 ? '' : 'apple-funding-demo-1',
      paidCurrency: index % 2 ? (product === 'GPT' ? 'PHP' : 'MYR') : 'USD',
      emailCostAmount: '0',
      emailCostCurrency: 'CNY',
      saleAmount: product === 'GPT' ? '180' : '600',
      saleCurrency: 'CNY',
      paidConfirmed: true,
      receiptConfirmed: true,
      costConfirmed: index % 4 !== 0,
      costBasis: 'standard',
      actualCostAmount: '',
      actualCostCurrency: 'CNY',
      start: '2026-10-08T14:30',
      expiry:
        index === 11 ? '2026-10-30T14:30' : index < 4 ? '2026-11-05T14:30' : '2026-11-07T14:30',
      tenantId: product.startsWith('Claude') ? tenants[(index - 1) % tenants.length].id : '',
      owner: '林负责人',
      verifier: index % 3 ? '何认证人' : '',
      verifierPhone: index % 3 ? '演示认证电话 01' : '',
      kyc: index % 3 ? 'KYC 认证' : '未认证',
      phone: '演示订阅电话 01',
      notes: '虚构演示订单，使用演示汇率',
      wechat: customers[(index - 1) % customers.length].wechat,
      customerPhone: customers[(index - 1) % customers.length].phone,
      whatsapp: customers[(index - 1) % customers.length].whatsapp,
      telegram: customers[(index - 1) % customers.length].telegram,
      createdAt: '2026-10-08 14:30',
      createdBy: '林管理员',
      rates: safeClone(fxRates),
      costSettings: safeClone(costSettings),
      rateAt: '演示汇率 · 2026-11-03 09:00 UTC+8',
      refunds:
        index === 10
          ? [
              {
                id: 'refund-demo-partial',
                amount: '30',
                currency: 'CNY',
                at: '2026-11-02 10:30',
                reason: '演示部分退款，订阅仍有效',
                actor: '林管理员'
              }
            ]
          : [],
      corrections: [],
      version: 1,
      source: '管理员手工',
      includeIssueFee: index === 1,
      previousOrderId: '',
      cancelled: false,
      cancellationEvents: [],
      compensations: []
    };
  }
  if (localData) applyCommerceSnapshot(null);
  if (!localData && !orders.some((row) => row.orderNo)) {
    orders.length = 0;
    orders.push(
      seedOrder(1, 'GPT', 'Plus', 'gpt.01@example.test'),
      seedOrder(2, 'GPT', 'Pro 5x', 'gpt.02@example.test')
    );
    for (let index = 0; index < 9; index++) {
      const product = index % 3 === 2 ? 'Claude Pro' : 'Claude Max';
      orders.push(
        seedOrder(
          index + 3,
          product,
          product === 'Claude Pro' ? 'Pro' : index % 2 ? 'Max 20x' : 'Max 5x',
          `claude.${String(index + 1).padStart(2, '0')}@example.test`
        )
      );
    }
  }
  for (const order of orders.filter((row) => row.payment === '苹果内购' && row.appleIdId))
    A.modules.appleBalance?.registerOpeningOrder?.(order);
  for (const order of orders.filter((row) => row.product?.startsWith('Claude'))) {
    operating.set(order.email.toLowerCase(), {
      status: order.email.includes('.08@')
        ? 'frozen'
        : order.email.includes('.09@')
          ? 'abandoned'
          : 'active',
      at: '2026-11-03 09:30',
      reason: ''
    });
  }

  function currentSubscriptions() {
    const current = new Map();
    for (const order of orders.filter(
      (row) =>
        claudeAccountTracked(row) &&
        !row.cancelled &&
        row.customerId &&
        !row.subscriptionEnded && !endedInventoryOrder(row)
    )) {
      const prior = current.get(order.email.toLowerCase());
      if (
        !prior ||
        String(order.expiry) > String(prior.expiry) ||
        order.claudeRenewalId === prior.id
      )
        current.set(order.email.toLowerCase(), order);
    }
    return [...current.values()].map((order) => ({
      ...order,
      operation: operating.get(order.email.toLowerCase()) || {
        status: 'active',
        at: order.createdAt,
        reason: ''
      }
    }));
  }
  const { contactKey, subscriptionFamily, subscriptionEmail, sameSubscriptionAccount, customersMatchingContacts } =
    window.IDRenewalReminders;
  const orderCustomerContacts = known => window.IDRenewalReminders.orderCustomerContacts(orders, customers, known);
  const identifyOrderCustomers = () => window.IDRenewalReminders.identifyOrderCustomers(orders, customers);
  const confirmedRenewalOrders = at => window.IDRenewalReminders.confirmedRenewalOrders(orders, at, hasOpeningEvidence);
  const renewalSubscriptionKey = (order, identity, byId = new Map(orders.map(row => [row.id, row]))) =>
    window.IDRenewalReminders.renewalSubscriptionKey(order, identity, byId);
  const renewalProjection = (evaluatedAt = orderEvaluationTime()) => window.IDRenewalReminders.renewalProjection({
    orders, customers, logs, renewalWarningHours, evaluatedAt, hasOpeningEvidence, endedInventoryOrder
  });
  function customerForOrder(row, identity) {
    const customer = readContactIndexes().customers.get(identity);
    return {
      name: customer?.name || row.customerName || row.customer || '待补充客户',
      ...Object.fromEntries(orderContactFields.map(([key, field]) => [key, customer?.[field] || row[key] || '']))
    };
  }
  let renewalSelected = '', renewalListTop = 0, renewalMobileDetail = false;
  const renewalResourceScopes = ['commerce', 'inventory', 'card-types', 'finance-rates', 'settings',
    'order-cards', 'order-card-freeze', 'tenant-cards', 'subscription-management'];
  let workbenchRead, workbenchResource, workbenchFailure;
  const renewalFormContexts = new WeakMap();

  function subscriptionCenterNav(selected, content = '') {
    return `<section class="subscription-center-bar" aria-label="订阅视图与概览"><nav class="subscription-center-nav" aria-label="订阅管理视图">${[
      ['subscriptions', '全部订阅', 'subscriptions/all'],
      ['bank-cards', '按银行卡', subscriptionCardsRoute],
      ['apple-ids', '按苹果 ID', 'subscriptions/apple-ids']
    ].map(([key, label, route]) => `<a class="button ${key === selected ? 'primary' : ''}" href="#/${route}"
      ${key === selected ? 'aria-current="page"' : ''}>${label}</a>`).join('')}</nav><div class="subscription-center-content"${
        selected === 'bank-cards' ? ' data-tab-scrollport' : ' tabindex="0" role="group" aria-label="当前视图统计"'}>${content}</div></section>`;
  }

  function renewalActions(series, subscriptionId = '', extra = {}) {
    if (extra.processed || !canManageOrders() || !series?.sourceId) return '';
    const attrs = `data-id="${E(series.sourceId)}" data-subscription-id="${E(subscriptionId)}"`;
    const action = (label, name, attributes, kind = '') => extra.buttons
      ? A.button(label, name, kind, '', attributes) : A.textAction(label, name, attributes, kind);
    const list = [];
    if (localData?.renewalContactCopy) list.push(action('复制订阅信息', 'commerce-renewal-contact', attrs));
    if (localData?.authRequired) {
      if (S.route === renewalRoute) list.push(action('登记已完成续费', 'commerce-renewal-record', attrs, 'primary'));
      return list.join('');
    }
    if (series.payment === '银行卡' && localData?.renewalCard) {
      const canBind = !series.hasCard || ['inactive', 'frozen'].includes(series.availability) || blockedCard(series.availability);
      list.push(action(canBind ? series.hasCard ? '更换银行卡' : '绑定银行卡' : '复制银行卡',
        canBind ? 'commerce-renewal-bind' : 'commerce-renewal-card-copy', attrs));
    }
    if (series.payment === '苹果内购' && series.appleIdId)
      list.push(action('查看苹果 ID', 'commerce-renewal-apple', `${attrs} data-apple-id="${E(series.appleIdId)}"`));
    list.push(action('续费', 'commerce-renewal-open', attrs, 'primary'));
    return list.join('');
  }

  function renewalWorkbenchRows() {
    const { reminders } = renewalProjection();
    const rows = reminders.filter(({ order, state }) =>
      state === moduleState.renewalTab && (!S.status || order.product === S.status)
    ).map(row => ({ ...row.order, ...row, ...customerForOrder(row.order, row.identity) }))
      .filter(row => matchesRenewalSearch(row, row.order));
    if (moduleState.renewalTab === 'processed') return window.IDListOrder.sortByRecordTime(rows, row =>
      row.completed ? [row.completed.createdAt, row.completed.rechargeCompletedAt, row.completed.start] : row.decision?.at);
    return window.IDListOrder.sortByRecordTime(rows, row => row.expiry, 'asc');
  }

  function renewalHistoryView(orderId) {
    const key = renewalRoute + ':history';
    if (S.drafts.get(key)?.orderId !== orderId)
      S.drafts.set(key, { orderId, scope: 'account', page: 1, pageSize: 20 });
    return S.drafts.get(key);
  }

  function renderRenewalHistory(selected, evaluatedAt) {
    const view = renewalHistoryView(selected.order.id), customerId = selected.order.customerId;
    const verified = Boolean(customerId && customers.filter(row => row.id === customerId).length === 1);
    const account = subscriptionEmail(selected.order);
    const sameAccount = order => isClaude(order) && isClaude(selected.order)
      ? Boolean(account) && subscriptionEmail(order) === account
      : sameSubscriptionAccount(order, selected.order, false);
    const rows = verified ? confirmedRenewalOrders(evaluatedAt)
      .filter(({ order }) => order.customerId === customerId &&
        (view.scope === 'customer' || order.id === selected.order.id || sameAccount(order)))
      .sort((a, b) => b.start - a.start || b.expiry - a.expiry || a.order.id.localeCompare(b.order.id)) : [];
    view.page = Math.min(view.page, Math.max(1, Math.ceil(rows.length / view.pageSize)));
    const visible = rows.slice((view.page - 1) * view.pageSize, view.page * view.pageSize);
    const context = !verified ? '当前订阅的客户归属待核对，暂不合并展示历史记录。'
      : view.scope === 'customer' ? selected.name + ' · 包含名下其他账号'
      : account ? (orderIdentity(selected.order) + ' · 最新在前') : '当前账号未登记，仅展示本笔订阅。';
    return `<section class="renewal-history" data-renewal-history aria-labelledby="renewal-history-title">
      <div class="renewal-history-heading"><div class="renewal-history-title"><h3 id="renewal-history-title">历史订阅</h3>${
        A.titleInfo('历史订阅', '按订阅开始时间从新到旧排列。当前选中对应上方正在处理的订阅；仅合并已明确关联到本客户的记录。', 'renewal-history-help')}${
        verified ? `<span class="footnote">${rows.length} 条</span>` : ''}</div>
        <div class="renewal-history-scope" role="group" aria-label="历史订阅范围">${[['account', '当前账号'], ['customer', '本客户全部']].map(([id, label]) =>
          A.button(label, 'commerce-renewal-history-scope', view.scope === id ? 'primary' : '', '',
            `data-scope="${id}" aria-pressed="${view.scope === id}" ${verified ? '' : 'disabled'}`)).join('')}</div></div>
      <p class="footnote renewal-history-context" ${verified ? '' : 'role="status"'}>${E(context)}</p>${
        !verified ? '' : !visible.length ? A.empty('暂无历史订阅', '暂无已核实的订阅记录。') :
        `<ol class="renewal-history-timeline">${visible.map(({ order }) => `<li data-renewal-history-order="${E(order.id)}" ${order.id === selected.order.id ? 'aria-current="true"' : ''}>
          <article><div class="renewal-history-item-heading"><strong>${E([order.product, order.plan].filter(Boolean).join(' · '))}</strong>${
            order.id === selected.order.id ? A.tag('当前选中', 'primary') : ''}${A.tag(order.cancelled || ['cancelled', '已撤单'].includes(order.status) ? '已撤单' : subscriptionStatus(order))}</div>
          <div class="renewal-history-period"><time>${E(dateInput(order.start).replace('T', ' '))}</time><span aria-label="至">→</span><time>${E(dateInput(order.expiry).replace('T', ' '))}</time></div>${
            view.scope === 'customer' ? `<p class="footnote">${E(orderIdentity(order) || '账号未登记')}</p>` : ''}
          <div class="renewal-history-item-footer"><span class="footnote">订单 ${E(order.orderNo || order.id)}</span>${
            A.textAction('查看原单', 'commerce-order-detail', `data-id="${E(order.id)}"`)}</div></article></li>`).join('')}</ol>${
          window.IDPagination.render({ id: 'commerce-renewal-history', page: view.page, pageSize: view.pageSize, total: rows.length })}`}</section>`;
  }

  function refreshRenewalHistory() {
    const { selected, region } = currentRenewalHistory();
    if (selected && region) region.outerHTML = renderRenewalHistory(selected, orderEvaluationTime());
  }

  function renewalWorktableDetail(orderId) {
    const reminder = renewalProjection().reminders.find(row => row.order.id === orderId);
    const order = reminder?.order || orders.find(row => row.id === orderId);
    if (!order) return undefined;
    const identity = reminder?.identity || order.customerId;
    return { ...order, order, identity, expiry: subscriptionTime(order.expiry), ...reminder,
      ...customerForOrder(order, identity) };
  }

  function currentRenewalHistory() {
    const details = S.route === renewalHome && $('#drawer[open] [data-renewal-order-preview]');
    if (details) return {
      selected: renewalWorktableDetail(details.dataset.renewalOrderPreview),
      region: $('[data-renewal-history]', details)
    };
    return S.route === renewalRoute ? {
      selected: renewalWorkbenchRows().find(row => row.id === renewalSelected),
      region: $('[data-renewal-history]')
    } : {};
  }

  let renewalDetailOpening;
  async function loadRenewalWorktableDetailCard(panel, refresh = false) {
    const id = panel?.dataset.renewalOrderPreview;
    const selected = id && renewalWorktableDetail(id);
    if (!selected || selected.state === 'processed' || selected.order.payment !== '银行卡' || !localData?.renewalCard) return;
    const actorId = currentOperator().id;
    const notice = $('[data-renewal-preview-notice]', panel);
    if (!notice) return;
    const retry = $('[data-action="commerce-renewal-resource-refresh"]', notice);
    const funding = $('[data-renewal-preview-funding]', panel);
    const number = $('[data-renewal-preview-number]', panel);
    const focusedRetry = document.activeElement === retry;
    const read = A.beginRegionRead(panel, $('[data-renewal-preview-status]', panel), {
      loadingText: '正在读取用卡资料…', refreshButton: retry
    });
    const current = () => read.current() && S.route === renewalHome && currentOperator().id === actorId &&
      canManageOrders() && orders.find(row => row.id === id)?.version === selected.order.version;
    try {
      const resource = await localData.queries.read('renewal-card-resource', id, () =>
        localData.renewalCard({ action: 'prepare', orderId: id }), { refresh });
      if (!current()) return;
      if (resource?.orderId !== id) throw new Error('续费用卡回执无效');
      funding.textContent = resource.estimate?.usd ? resource.estimate.usd + ' USD' : '未核算';
      number.textContent = resource.hasCard ? bankNumberLabel(resource.number) : '未绑定';
      notice.hidden = true;
      return true;
    } catch (error) {
      if (!current()) return;
      if ([401, 403].includes(error.status)) {
        funding.textContent = '未核算';
        number.textContent = '待核对';
      }
      notice.hidden = false;
      return false;
    } finally {
      const restoreFocus = focusedRetry && current() && [retry, document.body].includes(document.activeElement);
      read.finish();
      if (restoreFocus) (notice.hidden ? number : retry).focus({ preventScroll: true });
    }
  }

  async function openRenewalWorktableDetails(order, trigger) {
    if (!localData?.authRequired || S.route !== renewalHome || !canManageOrders() || !order?.id) return;
    const request = {}, actorId = currentOperator().id, drawerContext = S.drawerContext;
    renewalDetailOpening = request;
    const current = () => renewalDetailOpening === request && S.route === renewalHome &&
      currentOperator().id === actorId && S.drawerContext === drawerContext && canManageOrders();
    const ready = await A.withActionFeedback(trigger, () => loadLocalCommerce(true), { pending: '正在读取订单资料…' });
    if (!current()) return;
    if (!ready) return A.notify('订单资料暂时无法读取，请重试');
    const selected = renewalWorktableDetail(order.id);
    if (!selected) return A.notify('此订单已变化，请刷新后重试');
    A.openDrawer('续费详情', '查看客户、当前订阅和历史订阅。',
      `<section class="renewal-workbench-detail" aria-label="当前选中客户" data-renewal-order-preview="${E(order.id)}">${renderRenewalDetail(selected, orderEvaluationTime(), { readOnly: true })}</section>`,
      A.button('关闭', 'drawer-close'), 'renewal-detail:' + order.id);
    void loadRenewalWorktableDetailCard($('#drawer[open] [data-renewal-order-preview]'));
  }

  async function renewalWorktableActions(order) {
    if (!localData?.authRequired || !canManageOrders() || !order?.id) return '';
    const attrs = `data-id="${E(order.id)}"`;
    const pending = ['upcoming', 'expired'].includes(order.reminderState);
    if ((pending || order.reminderState === 'renewed') && localPhase !== 'ready') await loadLocalCommerce(true);
    const missing = orders.find(row => row.id === order.id);
    const fillAccount = pending && (missing
      ? manualOrderDetailsMissing(missing, customers, orderEvaluationTime())?.account : !order.account);
    const completed = order.reminderState === 'renewed' ? renewalWorktableDetail(order.id)?.completed : undefined;
    return (pending && completedRenewalReminder(order.id) ? A.button('登记已完成续费', 'commerce-renewal-record', '', '', attrs) : '') +
      (order.payment === '银行卡' && localData.subscriptionCardDetails ? A.button('用卡详情', 'commerce-renewal-card-open', '', '', attrs) : '') +
      (fillAccount ? A.button(order.product === 'Grok' ? '补账号' : '补邮箱', 'commerce-order-fill-details', '', '', attrs) : '') +
      (order.reminderState === 'refused' ? A.button('恢复提醒', 'commerce-renewal-restore', '', '', attrs)
        : pending ? A.button('拒续费', 'commerce-renewal-refuse', 'danger', '', attrs) : '') +
      (completed ? renewalExpiryAction(completed) : '');
  }

  async function runRenewalWorktableAction(choice, trigger) {
    if (!localData?.authRequired || S.route !== renewalHome || !canManageOrders()) return;
    const { id, action } = choice.dataset;
    if (!id) return;
    if (!['commerce-renewal-card-open', 'commerce-order-fill-details', 'commerce-renewal-record', 'commerce-renewal-expiry', 'commerce-renewal-refuse',
      'commerce-renewal-restore'].includes(action)) return;
    const current = currentRenewalAction(trigger);
    const ready = await A.withActionFeedback(trigger, () => loadLocalCommerce(true), { pending: '正在读取订单资料…' });
    if (!current()) return;
    if (!ready) return A.notify('订单资料暂时无法读取，请重试');
    if (action === 'commerce-renewal-card-open') openRenewalCardDrawer(id);
    else if (action === 'commerce-order-fill-details') manualOrderDetailsEditor(id);
    else if (action === 'commerce-renewal-record') {
      if (!completedRenewalReminder(id)) return A.notify('此订单已变化，请刷新后重试');
      openRenewalEntry(id);
    }
    else if (action === 'commerce-renewal-expiry') openRenewalExpiry(id);
    else changeRenewalDecision(id, action === 'commerce-renewal-restore');
  }

  function renderRenewalDetail(selected, evaluatedAt, { readOnly = false } = {}) {
    let detail = A.empty('选择一笔续费', '从待办中选择客户后可查看资料及操作。');
    if (selected) {
      const { order, completed, refused } = selected;
      const fillAccount = !readOnly && canManageOrders() && manualOrderDetailsMissing(order, customers, evaluatedAt)?.account
        ? A.button(order.product === 'Grok' ? '补账号' : '补邮箱', 'commerce-order-fill-details', '', '', `data-id="${E(order.id)}"`)
        : '';
      const cardStatus = bankCardStatus(order);
      const resource = workbenchResource?.orderId === order.id ? workbenchResource : null;
      const series = { sourceId: order.id, payment: order.payment, appleIdId: order.appleIdId,
        availability: resource?.availability ?? bankCardStatus(order)?.state,
        hasCard: resource?.hasCard ?? (cardStatus?.hasCard || Boolean(order.cardId || order.paymentId || orderBankNumber(order))) };
      const number = resource ? resource.number : cardStatus?.preferred ? cardStatus.number : orderBankNumber(order);
      detail = `<div class="renewal-workbench-heading">${readOnly ? '' : A.textAction('返回待办', 'commerce-renewal-back', '', 'renewal-mobile-back')}
        <h2>${E(selected.name)}</h2>${A.tag(selected.state === 'processed' ? refused ? '已拒续' : '已续费' :
          formatExpiryDuration(selected.expiry, evaluatedAt), selected.state === 'expired' ? 'danger' : 'warning')}</div>
        <div class="renewal-workbench-fields">${[
          ['账号', orderIdentity(order) || '未登记'], ['套餐', [order.product, order.plan].filter(Boolean).join(' ')],
          ['订阅时间', dateInput(order.start).replace('T', ' ') || '未登记'],
          ['到期时间', Number.isFinite(selected.expiry) ? beijingClock.format(selected.expiry) : '待核对'],
          ...(completed?.rechargeCompletedAt ? [
            ['充值码续费时间', dateInput(completed.rechargeCompletedAt).replace('T', ' ')],
            ['续费后到期', completed.expiry ? dateInput(completed.expiry).replace('T', ' ') : '待核对']
          ] : []),
          ['续费方式', order.payment || '未登记'],
          ...(order.payment === '银行卡' ? [['银行卡号', series.hasCard ? bankNumberLabel(number) : '未绑定', 'number'],
            ['预计备款', resource?.estimate?.usd ? resource.estimate.usd + ' USD' : '未核算', 'funding']] : [])
        ].map(([label, value, preview]) => readOnly && preview
          ? `<div class="property-row"><span>${label}</span><strong data-renewal-preview-${preview}${preview === 'number' ? ' tabindex="-1"' : ''}>${E(value)}</strong></div>`
          : property(label, value, false, label === '银行卡号' && canManageOrders() && localData?.subscriptionCardDetails
            ? A.textAction('用卡详情', 'commerce-renewal-card-open', `data-id="${E(order.id)}"`) : '')).join('')}${subscriptionContacts(
          Object.fromEntries(orderContactFields.map(([field, channel]) => [channel, selected[field]])))}</div>
        ${readOnly ? (order.payment === '银行卡' && selected.state !== 'processed' && localData?.renewalCard
          ? `<div role="status" data-renewal-preview-status hidden></div>
            <div class="inline-notice warning" data-renewal-preview-notice hidden><span role="status">续费用卡资料暂时无法读取。</span>${
              A.button('重读用卡资料', 'commerce-renewal-resource-refresh')}</div>` : '')
          : workbenchFailure === order.id ? `<p class="inline-notice warning" role="status">续费用卡资料读取失败。${
          resource ? '已保留上次读取的资料。' : ''}${
          A.textAction('重读用卡资料', 'commerce-renewal-resource-refresh', `data-id="${E(order.id)}"`)}</p>` : ''}
        <div class="toolbar renewal-workbench-actions">${readOnly ? '' : renewalActions(series, '', { processed: selected.state === 'processed', buttons: true })}${fillAccount}${
          A.button('原单', 'commerce-order-detail', '', '', `data-id="${E(order.id)}"`)}${
          completed ? A.button('新订单', 'commerce-order-detail', '', '', `data-id="${E(completed.id)}"`) +
            (readOnly ? '' : renewalExpiryAction(completed)) :
          readOnly ? '' : A.button(refused ? '恢复提醒' : '拒续费', refused ? 'commerce-renewal-restore' : 'commerce-renewal-refuse',
            refused ? '' : 'danger', '', `data-id="${E(order.id)}"`)}</div>${renderRenewalHistory(selected, evaluatedAt)}`;
    }
    return detail;
  }

  function renderRenewalWorkspace(rows, evaluatedAt) {
    let selected = rows.find(row => row.id === renewalSelected);
    if (!selected && renewalSelected) { renewalSelected = ''; renewalMobileDetail = false; }
    const visible = A.pageRows(rows);
    const cards = visible.map(row => `<button type="button" class="renewal-workbench-item" data-action="commerce-renewal-select"
      data-id="${E(row.id)}" aria-pressed="${row.id === renewalSelected}">
      <span class="renewal-workbench-item-top"><strong>${E(row.name)}</strong>${A.tag(
        row.completed ? '已续费' : row.refused ? '已拒续' : formatExpiryDuration(row.expiry, evaluatedAt),
        row.state === 'expired' ? 'danger' : row.state === 'upcoming' ? 'warning' : '')}</span>
      <span class="renewal-workbench-item-meta">${E([row.order.product, row.order.plan, orderIdentity(row.order) || row.order.orderNo].filter(Boolean).join(' · '))}</span>
    </button>`).join('');
    const detail = renderRenewalDetail(selected, evaluatedAt);
    return `<div class="renewal-workbench ${renewalMobileDetail && selected ? 'show-renewal-detail' : ''}" data-renewal-workbench>
      <div class="renewal-workbench-queue"><div class="renewal-workbench-items" data-renewal-scroll data-pagination-rows tabindex="0" role="region" aria-label="续费待办">${cards || A.empty('暂无符合条件的续费', '可调整产品、搜索或到期状态。')}</div>
      ${A.pagination(rows.length)}</div><section class="renewal-workbench-detail" aria-label="当前选中客户">${detail}</section></div>`;
  }

  function renderRenewals() {
    const pending = localData && localPhase !== 'ready';
    const { reminders, evaluatedAt } = pending ? { reminders: [] } : renewalProjection();
    const states = [['upcoming', '即将到期'], ['expired', '已到期'], ['processed', '已处理']];
    const productRows = reminders.filter(row => !S.status || row.order.product === S.status);
    const counts = states.map(([key, label]) => [key, label, pending ? '—' : productRows.filter(row => row.state === key).length]);
    return A.header(localData?.authRequired ? '续费提醒' : '续费管理', '查看到期客户和提醒记录。提醒使用北京时间。',
      (localData?.authRequired ? routeButton('返回续费管理', renewalHome, '', 'return') : '') +
      A.button('提醒设置', 'commerce-renewal-settings', '', 'settings', pending ? 'disabled' : '') +
      (localData?.renewalContactSettings ? A.button('续费提醒话术', 'commerce-renewal-suffix', '', 'settings', pending ? 'disabled' : '') : '')) +
      `<section class="panel"><div class="list-controls renewal-controls" ${pending ? 'inert' : ''}>
        ${tabs(counts, moduleState.renewalTab, 'commerce-renewal-tab', 'aria-label="续费状态"')}
        <div class="toolbar toolbar--inline renewal-toolbar">
          <div class="toolbar-left">
            ${searchField('搜索客户、联系方式、账号或订单编号')}
            <div class="renewal-filter"><label for="commerce-renewal-product">产品</label>${
              select('renewal-product', [['', '全部产品'], ...Object.keys(productPlans)], S.status)}</div>
            <span class="footnote">${pending ? '提前 — 提醒' : `提前 ${formatRenewalWarning(renewalWarningHours)}提醒`}</span>
          </div>
          <div class="toolbar-right" data-page-actions></div>
        </div>
      </div>${pending ? `<div class="renewal-workbench" data-renewal-workbench>
        <div class="renewal-workbench-queue"><div class="renewal-workbench-items">${entryLoadingState('续费待办')}</div></div>
        <section class="renewal-workbench-detail" aria-label="当前选中客户">${entryLoadingState('续费资料')}</section>
      </div>` : renderRenewalWorkspace(renewalWorkbenchRows(), evaluatedAt)}</section>`;
  }

  function currentRenewalAction(node) {
    const route = S.route, actorId = currentOperator().id;
    const selection = renewalSelected;
    return () => node.isConnected && route === S.route && actorId === currentOperator().id &&
      (route !== renewalRoute || selection === renewalSelected) && canManageOrders();
  }

  function renewalRequest(node, action) {
    return { action, orderId: node.dataset.id, subscriptionId: node.dataset.subscriptionId || undefined };
  }

  function loadWorkbenchResource(id) {
    if (!localData?.renewalCard) return;
    const selected = renewalWorkbenchRows().find(row => row.id === id);
    if (!selected || selected.state === 'processed' || selected.order.payment !== '银行卡') return;
    const actorId = currentOperator().id, request = {};
    const currentRow = () => {
      if (workbenchRead !== request || S.route !== renewalRoute || renewalSelected !== id ||
          actorId !== currentOperator().id) return;
      const row = renewalWorkbenchRows().find(row => row.id === id);
      if (row && row.state !== 'processed' && row.order.payment === '银行卡' && row.order.version === selected.order.version) return row;
    };
    workbenchRead = request;
    return localData.queries.read('renewal-card-resource', id, () =>
      localData.renewalCard({ action: 'prepare', orderId: id }), { refresh: true }).then(result => {
      if (!currentRow()) return true;
      if (result?.orderId !== id) throw new Error('续费用卡回执无效');
      workbenchFailure = undefined;
      workbenchResource = result;
      return true;
    }).catch(error => {
      if (!currentRow()) return true;
      if ([401, 403].includes(error.status)) workbenchResource = undefined;
      workbenchFailure = id;
      return false;
    }).finally(() => {
      const row = currentRow(), detail = $('.renewal-workbench-detail');
      if (!row || !detail) return;
      const focused = detail.contains(document.activeElement) ? document.activeElement.dataset.action : '';
      detail.innerHTML = renderRenewalDetail(row, orderEvaluationTime());
      if (focused) Array.from(detail.querySelectorAll('button')).find(node => node.dataset.action === focused)?.focus({ preventScroll: true });
    });
  }

  async function copyRenewalContact(node) {
    const current = currentRenewalAction(node);
    await A.withActionFeedback(node, async () => {
      const { text } = await localData.renewalContactCopy({
        orderId: node.dataset.id, id: node.dataset.subscriptionId || undefined
      });
      if (current()) await A.copyText(text, '已复制订阅信息', { current });
    }, { pending: '正在读取…', failure: '订阅信息暂时无法复制' });
  }

  async function openRenewalCardAction(node, bind = false) {
    const current = currentRenewalAction(node);
    try {
      const request = renewalRequest(node, 'prepare');
      const preview = await localData.renewalCard(request);
      if (!current() || preview.orderId !== request.orderId) return;
      if (!bind && preview.canCopy && preview.confirmation) {
        A.confirmAction('确认复制银行卡', `客户 ${preview.customerName} · ${preview.account} · 银行卡号 ${bankNumberLabel(preview.number)}。请核对后复制。`, async () => {
          if (!current()) return A.notify('当前客户已变化，请重新选择');
          try {
            const result = await localData.renewalCard({ ...request, action: 'copy', confirmation: preview.confirmation });
            if (!current()) return;
            if (!/^\d{12,19}$/.test(result.text || '')) throw new Error('未读到完整银行卡号');
            await navigator.clipboard.writeText(result.text);
            if (current()) A.notify(`已复制 ${preview.customerName} 的银行卡`);
          } catch (failure) {
            if (current()) A.notify(failure.message || '复制失败，请重新核对客户和卡片');
          }
        }, '确认复制');
        return;
      }
      if (!bind && preview.hasCard && !['frozen', 'inactive'].includes(preview.availability) && !blockedCard(preview.availability) && preview.status !== '历史卡已删除') {
        A.notify(preview.status || '当前无法核对完整银行卡号');
        return;
      }
      const order = orders.find(row => row.id === preview.orderId);
      const [pool, tenant] = await Promise.allSettled([
        localData.orderCards?.(), order?.tenantId && localData.tenantCards?.(order.tenantId)
      ]);
      if (!current()) return;
      const available = [...(pool.status === 'fulfilled' ? pool.value?.items || [] : []),
        ...(tenant.status === 'fulfilled' ? tenant.value?.items || [] : [])]
        .filter(row => row.active !== false && !row.frozen && row.status !== '停用' && !blockedCard(row.health));
      const choices = [['', '选择银行卡'], ...available.map(row => [row.id,
        [row.name || row.label, bankNumberLabel(row.number)].filter(Boolean).join(' · ')])];
      A.openDrawer(preview.hasCard ? '更换银行卡' : '绑定银行卡', '用于以后准备续费，原订单的实际用卡记录继续保留。',
        `<form id="commerce-renewal-bind-form" novalidate><div class="property-list">${property('客户', preview.customerName)}${
          property('订阅', preview.account)}</div><div class="commerce-field-grid">
          ${field('选择系统银行卡', 'renewalBindCard', searchableSelect('renewalBindCard', '银行卡', choices))}
          ${field('或输入银行卡号', 'renewalBindNumber', input('renewalBindNumber', '',
            'inputmode="numeric" maxlength="32" autocomplete="off" data-no-draft'))}</div>
          <p class="field-error" role="alert" hidden></p></form>`,
        '<button class="button primary" type="submit" form="commerce-renewal-bind-form">保存绑定</button>', 'renewal-bind:' + preview.orderId);
      renewalFormContexts.set($('#commerce-renewal-bind-form'), { preview, request, route: S.route, actorId: currentOperator().id });
    } catch (failure) { if (current()) A.notify(failure.message || '银行卡资料暂时无法读取'); }
  }

  const renewalSuffixDraft = 'renewal-suffix';
  function showRenewalSuffixConflict(form, message) {
    const drawer = form.closest('dialog');
    form.dataset.renewalSuffixConflict = 'yes';
    drawer.querySelector('[data-action="commerce-renewal-suffix-review"]').hidden = false;
    drawer.querySelector(`button[form="${form.id}"]`).disabled = true;
    const notice = form.querySelector('[role="alert"]');
    notice.hidden = false;
    notice.textContent = message;
  }

  async function openRenewalSuffix(node) {
    const current = currentRenewalAction(node);
    try {
      const { suffix, revision } = await localData.renewalContactSettings();
      if (!current()) return;
      if (typeof suffix !== 'string' || typeof revision !== 'string') throw new Error('提醒话术读取结果无效');
      const draft = S.drafts.get(renewalSuffixDraft);
      A.openDrawer('续费提醒话术', '此文字会附在「复制订阅信息」的末尾。',
        `<form id="commerce-renewal-suffix-form"><input type="hidden" name="revision" value="${E(draft?.revision || revision)}">${field('提醒话术', 'renewalSuffix',
          `<textarea id="commerce-renewalSuffix" name="commerce-renewalSuffix" rows="5" maxlength="1000">${E(draft?.['commerce-renewalSuffix'] ?? suffix)}</textarea>`)}
        <p class="inline-notice warning" role="alert" hidden></p>
        <div class="field" data-renewal-suffix-latest hidden><span class="field-label">最新已保存的话术</span><p></p></div></form>`,
        '<button class="button" type="button" data-action="commerce-renewal-suffix-review" hidden>重新读取并核对</button>' +
        '<button class="button primary" type="submit" form="commerce-renewal-suffix-form">保存话术</button>', renewalSuffixDraft);
      if (draft && draft.revision !== revision)
        showRenewalSuffixConflict($('#commerce-renewal-suffix-form'), '提醒话术已更新。已保留当前输入，请读取最新内容核对。');
    } catch (failure) { if (current()) A.notify(failure.message || '暂时无法读取提醒话术'); }
  }

  async function reviewRenewalSuffix(node) {
    const form = $('#drawer[open] #commerce-renewal-suffix-form');
    if (!form?.dataset.renewalSuffixConflict) return;
    await A.withActionFeedback(node, async () => {
      const latest = await localData.renewalContactSettings();
      if (!form.isConnected || !form.closest('dialog')?.open) return;
      if (typeof latest.suffix !== 'string' || typeof latest.revision !== 'string') throw new Error('提醒话术读取结果无效');
      const panel = form.querySelector('[data-renewal-suffix-latest]');
      panel.querySelector('p').textContent = latest.suffix || '（空白）';
      panel.hidden = false;
      form.elements.revision.value = latest.revision;
      delete form.dataset.renewalSuffixConflict;
      form.querySelector('[role="alert"]').textContent = '请对照最新话术，确认当前输入后再保存。';
      node.hidden = true;
      form.closest('dialog').querySelector(`button[form="${form.id}"]`).disabled = false;
    }, { pending: '正在读取…', failure: '无法读取最新话术，已保留当前输入' });
  }

  async function saveRenewalSuffix(form) {
    if (form.dataset.renewalSuffixConflict) return;
    const submitted = A.readDraft(form);
    const open = () => form.isConnected && form.closest('dialog')?.open;
    const submit = form.closest('dialog').querySelector(`button[form="${form.id}"]`);
    try {
      await A.withActionFeedback(submit, async () => {
        const result = await localData.renewalContactSettings({
          suffix: submitted['commerce-renewalSuffix'], revision: submitted.revision
        });
        const draft = open() ? A.readDraft(form) : S.drafts.get(renewalSuffixDraft);
        if (draft && JSON.stringify(draft) === JSON.stringify(submitted)) {
          if (open()) cleanClose(renewalSuffixDraft);
          else S.drafts.delete(renewalSuffixDraft);
        } else if (open()) {
          form.elements.revision.value = result.revision;
          A.notify('本次话术已保存，后续输入已保留');
          return;
        }
        A.notify('已保存提醒话术');
      }, { pending: '正在保存…' });
    } catch (failure) {
      if (!open()) return;
      if (failure.status === 409 || failure.code === 'WRITE_OUTCOME_UNKNOWN')
        showRenewalSuffixConflict(form, failure.message + '。已保留当前输入。');
      else {
        const notice = form.querySelector('[role="alert"]');
        notice.textContent = failure.message || '保存话术失败，请重试';
        notice.hidden = false;
      }
    }
  }

  async function saveRenewalForm(form) {
    if (form.id === 'commerce-renewal-suffix-form') return saveRenewalSuffix(form);
    const route = S.route, actorId = currentOperator().id;
    const current = () => form.isConnected && S.route === route && currentOperator().id === actorId;
    const submit = `button[type="submit"][form="${form.id}"]`;
    await A.withActionFeedback($(submit), async () => {
      const saved = renewalFormContexts.get(form);
      if (!saved || saved.route !== route || saved.actorId !== actorId) throw new Error('请重新打开并核对当前客户');
      await localData.renewalCard({ ...saved.request, action: 'bind', version: saved.preview.version,
        cardId: form.elements['commerce-renewalBindCard'].value,
        number: form.elements['commerce-renewalBindNumber'].value });
      if (!current()) return;
      A.closeDrawer();
      A.notify('已保存续费用卡');
      if (route === renewalRoute) void loadWorkbenchResource(renewalSelected);
      if (route === subscriptionCardsRoute) void loadSubscriptionCardEstimates(true);
      window.IDDesignModules.find(module => module.id === 'subscription-management')?.onDataChanges?.(['subscription-management']);
    }, { pending: '正在保存…' });
  }
  function matchesRenewalSearch(contact, order) {
    const query = String(S.query || '').trim().toLowerCase();
    return !query || [contact.name, ...orderContactFields.map(([key]) => contact[key]),
      orderIdentity(order), order.orderNo, order.product, order.plan].join(' ').toLowerCase().includes(query);
  }
  const renewalCardDrawers = new WeakMap();
  function renewalCardDrawerCurrent(panel) {
    const binding = renewalCardDrawers.get(panel);
    return Boolean(binding && S.route === renewalHome && panel.isConnected && panel.closest('dialog')?.open &&
      binding.actorId === currentOperator().id && canManageOrders());
  }
  function renewalCardActionCurrent(panel, node) {
    return node.isConnected && renewalCardDrawerCurrent(panel) &&
      $('[data-renewal-card-region]', panel).getAttribute('aria-busy') !== 'true';
  }
  function completedRenewalReminder(id) {
    return workbenchOrderSource(renewalOrderPrefix + encodeURIComponent(id), true);
  }
  function clearRenewalCardNumbers(root) {
    root?.querySelectorAll('[data-renewal-card-number]').forEach(node => { node.textContent = ''; });
  }
  function renewalCardAmount(amount, currency, fallback) {
    return amount !== null && amount !== undefined && amount !== '' && currency ? `${amount} ${currency}` : fallback;
  }
  function renderRenewalCardOrder(detail, kind, actionable) {
    const original = kind === 'order';
    const preparing = original && actionable;
    const order = orders.find(row => row.id === detail.id);
    const account = detail.account || {};
    const card = detail.card || {};
    const estimate = card.estimate;
    const paid = Object.hasOwn(card, 'paid') ? card.paid : estimate;
    const bank = detail.payment === '银行卡';
    const funding = renewalCardAmount(estimate?.usd, 'USD', '待核算');
    const number = completeCardNumber(card.number);
    const numberText = number && (!card.last4 || number.endsWith(card.last4)) ? number
      : card.last4 ? '完整卡号待核对' : '未登记';
    const accountItems = [
      ['订单编号', detail.orderNo], ['订阅账号', account.email], ['账号来源', account.source], ['账号状态', account.status],
      ['产品 / 套餐', [order?.product, order?.plan].filter(Boolean).join(' / ')], ['付款方式', detail.payment],
      ['订阅时间', order?.start], ['到期时间', order?.expiry]
    ];
    const cardItems = [
      ['银行卡来源', card.source], ['银行卡类型', card.typeName],
      ['银行卡号', numberText], ['用卡状态', card.status],
      ...(card.availability ? [['银行卡状态', bankCardAvailability[card.availability]]] : []),
      ['实际代付', renewalCardAmount(paid?.amount, paid?.currency, '待核对')],
      ...(!preparing ? [['备款参考金额', funding]] : [])
    ];
    const attrs = `data-id="${E(detail.id)}"`;
    return `<section class="form-section" data-renewal-card-kind="${kind}">
      <div class="section-heading section-heading--actions"><h3>${original ? '原单' : '续费单'}</h3>
        ${account.email ? A.button('复制账号', 'commerce-renewal-card-copy-account', '', 'copy') : ''}</div>
      <div class="property-list">${accountItems.map(([label, value]) => property(label, value)).join('')}</div>
      <div class="section-title-row"><h4>${preparing ? '续费用卡' : original ? '原单用卡' : '新单用卡'}</h4></div>
      ${bank ? (preparing ? `<div class="commerce-cost-strip"><span>预计续费需备款 <strong>${E(funding)}</strong></span></div>` : '') +
        `<div class="property-list">${cardItems.map(([label, value]) => label === '银行卡号'
          ? `<div class="property-row"><span>银行卡号</span><strong data-renewal-card-number>${E(value)}</strong></div>`
          : property(label, value)).join('')}</div>` +
        (card.canReveal && !(preparing && card.availability === 'frozen') ? `<div class="drawer-action-bar">
          ${A.button('复制银行卡资料', 'commerce-copy-subscription-card', '', 'copy', attrs)}</div>` : '') :
        '<p class="footnote">此单使用其他付款方式。</p>'}
    </section>`;
  }
  async function loadRenewalCardDetails(panel) {
    if (!renewalCardDrawerCurrent(panel)) return;
    const binding = renewalCardDrawers.get(panel);
    const region = $('[data-renewal-card-region]', panel);
    const status = $('[data-renewal-card-status]', panel);
    const content = $('[data-renewal-card-content]', panel);
    const error = $('[data-renewal-card-error]', panel);
    const refresh = $('[data-action="commerce-renewal-card-refresh"]', panel);
    const renew = $('[data-renewal-card-renew]', panel.closest('dialog'));
    const renewStatus = $('[data-renewal-card-renew-status]', panel);
    if (renew) renew.disabled = !localData?.authRequired || !completedRenewalReminder(binding.orderId);
    renewStatus.hidden = true;
    error.hidden = true;
    const read = A.beginRegionRead(region, status, { loadingText: '正在读取银行卡资料…', refreshButton: refresh });
    const current = () => read.current() && renewalCardDrawerCurrent(panel);
    for (const button of content.querySelectorAll('button')) button.disabled = true;
    try {
      const data = await localData.subscriptionCardDetails({ orderId: binding.orderId,
        ...(binding.renewalOrderId ? { renewalOrderId: binding.renewalOrderId } : {}) });
      if (!current()) return;
      if (data?.order?.id !== binding.orderId || (data.renewal && data.renewal.id !== binding.renewalOrderId))
        throw new Error('银行卡资料与当前订单不符');
      const source = completedRenewalReminder(binding.orderId);
      const preparing = Boolean(renew && source && data.order.account?.canRenew !== false);
      binding.details = data;
      if (renew) {
        renew.disabled = localData?.authRequired ? !source : !preparing;
        const historical = !renew.disabled && data.order.account?.canRenew === false;
        renewStatus.hidden = !renew.disabled && !historical;
        renewStatus.textContent = historical
          ? '此入口用于登记已完成的续费。请核对原单与实际开通时间。'
          : '原单或提醒状态已变化，请重新核对续费资料。';
      }
      content.innerHTML = renderRenewalCardOrder(data.order, 'order', preparing) + (data.renewal
        ? renderRenewalCardOrder(data.renewal, 'renewal', false) : binding.renewalOrderId
          ? `<p class="footnote">${E(data.renewalStatus || '暂未读取到续费单资料，请刷新后重试。')}</p>` : '');
      return true;
    } catch (failure) {
      if (!current()) return;
      if ([401, 403].includes(failure?.status)) {
        content.replaceChildren();
        binding.details = undefined;
        if (renew) renew.disabled = true;
      }
      error.textContent = content.childElementCount ? '银行卡资料暂未更新，已保留上次的摘要。请刷新重试。' :
        '无法读取银行卡资料，请刷新重试。';
      error.hidden = false;
      return false;
    } finally {
      if (current()) for (const button of content.querySelectorAll('button')) button.disabled = false;
      read.finish();
    }
  }
  function openRenewalCardDrawer(id) {
    if (S.route !== renewalHome || !canManageOrders()) return;
    const reminder = renewalWorktableDetail(id);
    if (reminder?.order.payment !== '银行卡') return;
    const { order, identity, completed, refused } = reminder;
    const contact = customerForOrder(order, identity);
    const linkedCustomer = order.customerId && customers.some(customer => customer.id === order.customerId);
    const contacts = subscriptionContacts(Object.fromEntries(orderContactFields.map(([key, field]) => [field, contact[key]])));
    A.openDrawer('续费银行卡资料', '', `<div id="commerce-renewal-card-panel">
      <section class="form-section">
        <div class="section-heading section-heading--actions"><h3>客户资料</h3>
          ${A.button('刷新', 'commerce-renewal-card-refresh')}</div>
        ${linkedCustomer ? '' : '<p class="footnote">客户关联待核对。以下联系方式来自历史订单或已匹配资料。</p>'}
        <div class="property-list">${property('客户姓名', contact.name)}${contacts}</div>
      </section>
      <div class="design-async-region" data-renewal-card-region>
        <div role="status" data-renewal-card-status hidden></div>
        <p class="inline-notice warning" role="status" data-renewal-card-error hidden></p>
        <div data-renewal-card-content></div>
        <p class="footnote" data-renewal-card-renew-status hidden>原单账号或提醒状态暂不支持续费。</p>
      </div>
    </div>`, A.button('关闭', 'drawer-close') + (completed || refused ? '' :
      A.button(localData?.authRequired ? '登记已完成续费' : '续费',
        localData?.authRequired ? 'commerce-renewal-record' : 'commerce-renewal-open', 'primary', '',
        `data-id="${E(id)}" data-renewal-card-renew disabled`)),
    `renewal-bank-card:${id}`);
    const panel = $('#commerce-renewal-card-panel');
    renewalCardDrawers.set(panel, { orderId: id, renewalOrderId: completed?.id, actorId: currentOperator().id });
    const drawer = panel.closest('dialog');
    const cleanup = new AbortController();
    const dispose = () => {
      clearRenewalCardNumbers(panel);
      A.finishRegionRead($('[data-renewal-card-region]', panel));
      renewalCardDrawers.delete(panel);
      cleanup.abort();
    };
    drawer.addEventListener('id-view-deactivate', dispose, { signal: cleanup.signal });
    drawer.addEventListener('close', () => { if (!drawer.open) dispose(); }, { signal: cleanup.signal });
    void loadRenewalCardDetails(panel);
  }
  function copyRenewalCardAccount(node) {
    const panel = node.closest('#commerce-renewal-card-panel');
    const current = () => renewalCardActionCurrent(panel, node);
    if (!current()) return;
    const kind = node.closest('[data-renewal-card-kind]')?.dataset.renewalCardKind;
    const email = renewalCardDrawers.get(panel).details?.[kind]?.account?.email;
    if (email) void A.copyText(email, '订阅账号已复制', { current });
  }
  const subscriptionCardStates = [
    ['active', '使用中'], ['upcoming', '即将到期'], ['expired', '已过期'],
    ['pending', '待确认'], ['replaced', '历史用卡']
  ];
  const subscriptionCardFilters = { state: '', type: '', plan: '', purpose: '' };
  const bankCardAvailability = { ...cardHealthLabels, frozen: '已冻结', inactive: '已停用', review: '待核对' };
  const frozenCardPoolStatus = { pending: '卡池待停用', stopped: '自动代充已停用', not_used: '未进入自动卡池' };
  let subscriptionCardTab = 'groups', bankCardStatuses = new Map(), frozenBankCards;
  const bankCardStatus = order => bankCardStatuses.get(order.id);
  function cardAccountCount(counts) {
    return ['GPT', 'Claude', 'Gemini', 'Grok'].filter(product => counts?.[product])
      .map(product => product + ' ' + counts[product]).join(' · ') || '0';
  }
  function cardAvailabilityTag(state) {
    if (state === 'dead') return `<span class="customer-query-risk">${A.icon('alert')}死卡</span>`;
    return A.tag(bankCardAvailability[state] || '待核对',
      state === 'normal' ? 'success' : state === 'frozen' || state === 'inactive' ? 'danger' : 'warning');
  }
  const stableSubscriptionCard = id => typeof id === 'string' &&
    /^(?:recharge:[1-9]\d*|tenant:[a-zA-Z0-9-]{1,120}|orbitcard:[1-9]\d*)$/.test(id);
  function subscriptionCardReference(order) {
    if (order.payment !== '银行卡') return '';
    if (proMaterialMode(order) === 'manual_card') return 'manual:' + order.id;
    if (stableSubscriptionCard(order.cardId)) return order.cardId;
    const refs = [...new Set((order.financialEvidence || []).filter(row =>
      row.kind === 'payment' && row.payment === '银行卡' && stableSubscriptionCard(row.cardId)).map(row => row.cardId))];
    return refs.length === 1 ? refs[0] : '';
  }
  function subscriptionCardRows() {
    const { rows, reminders, identities, evaluatedAt, deadline } = renewalProjection();
    const periods = new Map(rows.map(row => [row.order.id, row]));
    const latest = new Map();
    const later = (a, b) => a.expiry > b.expiry || (a.expiry === b.expiry && a.start > b.start);
    for (const row of rows) {
      if (row.start > evaluatedAt || row.order.cancelled || row.order.subscriptionEnded || endedInventoryOrder(row.order)) continue;
      const prior = latest.get(row.subscription);
      if (!prior || later(row, prior)) latest.set(row.subscription, row);
    }
    for (const { order, subscription, completed } of reminders) {
      if (rechargeRenewalExpiryPending(completed) && latest.get(subscription)?.order.id === order.id)
        latest.set(subscription, { order: completed });
    }
    const bindings = new Map();
    for (const order of orders) {
      const status = bankCardStatus(order);
      const cardId = status?.preferred ? 'preferred:' + status.cardKey :
        subscriptionCardReference(order) || (status?.hasCard ? 'record:' + status.cardKey : '');
      if (!cardId) continue;
      const identity = identities.get(order.id);
      const period = periods.get(order.id);
      const subscription = period?.subscription ?? renewalSubscriptionKey(order, identity);
      const start = parseDate(order.start), expiry = parseDate(order.expiry);
      const key = JSON.stringify([status?.cardKey || cardId, subscription]);
      const history = bindings.get(key) || [];
      history.push({ order, identity, subscription, cardId, start, expiry, period });
      bindings.set(key, history);
    }
    return [...bindings.values()].map(history => {
      history.sort((a, b) => (b.expiry || 0) - (a.expiry || 0) || (b.start || 0) - (a.start || 0));
      const current = latest.get(history[0].subscription);
      const matching = history.find(row => row.order.id === current?.order.id);
      const row = matching || history.find(row => row.period && row.start <= evaluatedAt) || history[0];
      const state = matching ? !row.period ? 'pending' :
        row.expiry <= evaluatedAt ? 'expired' : row.expiry <= deadline ? 'upcoming' : 'active'
        : row.order.cancelled || row.order.subscriptionEnded || endedInventoryOrder(row.order) ||
          (row.period && row.start <= evaluatedAt && current) ? 'replaced' : 'pending';
      const snapshot = row.cardId.startsWith('tenant:') ? tenantBankCardType() :
        bankCardTypes.items.find(type => type.id === bankCardTypes.assignments[row.cardId]);
      const status = bankCardStatus(row.order);
      const detailsPending = Boolean(localData && !status && !subscriptionStatusError &&
        (!subscriptionEstimateKey || subscriptionEstimateRequest));
      const typeId = status?.typeId ?? ((snapshot?.active && snapshot.id) || row.order.cardTypeId || snapshot?.id || '');
      const typeName = detailsPending ? '正在读取…' : status?.typeName ??
        ((snapshot?.active && snapshot.name) || row.order.cardTypeName || snapshot?.name || '未设置');
      const serials = localData ? status?.serials || [] : row.order.proCardSerial ? [row.order.proCardSerial] : [];
      return { ...row, id: row.order.id, history, state, typeId, typeName, ...customerForOrder(row.order, row.identity), evaluatedAt,
        detailsPending, health: status?.health || bankCardTypes.health[row.cardId],
        number: localData ? status?.number || '' : row.order.proCardNumber || '',
        serials, serial: serials.join(' / '),
        source: row.cardId.startsWith('preferred:') ? '下次续费绑定' : row.cardId.startsWith('tenant:') ? '认证人银行卡' :
          row.cardId.startsWith('recharge:') ? '充值卡池' : row.cardId.startsWith('manual:') ? '手填银行卡' : '线上代充用卡',
        tail: bankCardStatus(row.order)?.last4 || (/^\d{4}$/.test(row.order.paymentId) ? row.order.paymentId : ''),
        plan: [row.order.product, row.order.plan].filter(Boolean).join(' ') };
    });
  }
  let subscriptionEstimates = new Map();
  let subscriptionEstimateRequest, subscriptionEstimateKey, subscriptionEstimateError, subscriptionStatusError;
  let subscriptionCardRequestGeneration = 0;
  function loadSubscriptionCardEstimates(force = false) {
    if (!localData?.subscriptionCardEstimates || S.route !== subscriptionCardsRoute) return;
    const actorId = currentOperator().id;
    const key = [actorId, localVersion, Math.floor(Date.now() / 60_000)].join(':');
    if (subscriptionEstimateRequest)
      return force ? subscriptionEstimateRequest.then(() => loadSubscriptionCardEstimates(true)) : subscriptionEstimateRequest;
    if (!force && subscriptionEstimateKey === key) return;
    subscriptionEstimateKey = key;
    subscriptionEstimateError = '';
    subscriptionStatusError = '';
    const generation = ++subscriptionCardRequestGeneration;
    subscriptionEstimateRequest = Promise.allSettled([
      localData.subscriptionCardEstimates(), readBankCardTypes(force), localData.subscriptionCardStatus()
    ]).then(([estimate, types, statuses]) => {
      if (actorId !== currentOperator().id || generation !== subscriptionCardRequestGeneration) return;
      const ready = estimate.status === 'fulfilled' && Array.isArray(estimate.value.items);
      if (ready) subscriptionEstimates = new Map(estimate.value.items.map(row => [row.id, row]));
      else subscriptionEstimates = new Map();
      if (!ready || types.status === 'rejected')
        subscriptionEstimateError = '部分银行卡类型或预计金额暂时无法读取';
      if (statuses.status === 'fulfilled' && Array.isArray(statuses.value?.items)) {
        bankCardStatuses = new Map(statuses.value.items.map(row => [row.id, row]));
        frozenBankCards = Array.isArray(statuses.value.frozen) ? statuses.value.frozen : undefined;
      } else {
        if ([401, 403].includes(statuses.reason?.status)) {
          bankCardStatuses.clear();
      orderCards = [];
      orderBankNumbers.clear();
      tenantCards.clear();
          frozenBankCards = undefined;
        }
        subscriptionStatusError = '银行卡资料暂未更新';
      }
      return !subscriptionEstimateError && !subscriptionStatusError;
    }).finally(() => {
      if (generation !== subscriptionCardRequestGeneration) return;
      subscriptionEstimateRequest = undefined;
      if (S.route === subscriptionCardsRoute) A.render();
    });
    return subscriptionEstimateRequest;
  }
  function estimateForBankOrder(order) {
    const estimate = subscriptionEstimates.get(order.id);
    if (estimate?.version !== order.version || (estimate?.expiresAt && Date.parse(estimate.expiresAt) <= Date.now())) return null;
    return estimate;
  }
  function subscriptionCardDuration(row) {
    if (row.state === 'pending' || row.state === 'replaced') return '—';
    return formatExpiryDuration(row.expiry, row.evaluatedAt);
  }
  const bankNumberText = row => /^\d{12,19}$/.test(row.number || '') ? row.number
    : row.detailsPending ? '正在读取…' : '完整卡号待核对';
  const bankSerialText = row => row.detailsPending ? '正在读取…' : row.serials?.length ? row.serials.join(' / ') : '未登记';
  function groupSubscriptionCards(rows) {
    const groups = new Map();
    for (const row of rows) {
      const key = bankCardStatus(row.order)?.cardKey || row.cardId;
      if (!groups.has(key)) groups.set(key, { id: key, tail: row.tail, items: [] });
      groups.get(key).items.push(row);
    }
    return [...groups.values()].map(group => {
      const numbers = [...new Set(group.items.map(row => row.number).filter(Boolean))];
      const serials = [...new Set(group.items.flatMap(row => row.serials))];
      return { ...group, number: numbers.length === 1 ? numbers[0] : '',
        detailsPending: group.items.some(row => row.detailsPending),
        typeName: [...new Set(group.items.map(row => row.typeName))].join(' / '),
        health: group.items.find(row => row.health === 'dead')?.health || group.items.find(row => row.health === 'unlocking')?.health || group.items[0].health,
        state: bankCardStatus(group.items[0].order)?.state,
        serials, serial: serials.join(' / ') };
    });
  }
  const currentBankSubscription = row => ['upcoming', 'expired', 'active'].includes(row.state);
  const sortBankCardRows = rows => window.IDListOrder.sortByFundingDeadline(rows, row => row.expiry,
    row => row.state === 'upcoming' || row.state === 'active');

  function renderBankCardGroups(rows) {
    return tableList([
      { id: 'tail', label: '银行卡号', render: row => E(bankNumberText(row)) },
      { id: 'typeName', label: '银行卡类型', mobileSummary: true },
      { id: 'serial', label: '卡序列号', mobileSummary: true, long: true, render: row => E(bankSerialText(row)) },
      { id: 'availability', label: '银行卡状态', mobileSummary: true,
        render: row => cardAvailabilityTag(blockedCard(row.health) ? row.health : row.state) },
      { id: 'count', label: '当前关联订阅', mobileSummary: true,
        render: row => row.items.filter(currentBankSubscription).length + ' 笔' },
      { id: 'funding', label: '近期预计备款', headerHelp: '把该卡临期或到期订阅的预计金额相加。按原单代付折合美元，再加固定费和备用金。',
        render: row => {
          const due = row.items.filter(item => ['upcoming', 'expired'].includes(item.state));
          if (!due.length) return '无临期订阅';
          const amounts = due.map(item => estimateForBankOrder(item.order)?.usd).filter(Boolean);
          return amounts.length ? E(sum(amounts, amount => amount) + ' USD' +
            (amounts.length < due.length ? ` · ${due.length - amounts.length} 笔待报价` : '')) : '待报价';
        } },
      { id: 'actions', label: '操作', action: true, render: row => {
        const item = row.items.find(item => bankCardStatus(item.order)?.canSetHealth);
        return `<div class="action-links">${A.textAction('查看关联订单', 'commerce-renewal-card-group',
          `data-id="${E(row.id)}" data-order-id="${E(row.items[0].order.id)}" data-tail="${E(row.tail)}"`)}${
          item && canManageOrders() ? A.textAction('变更状态', 'commerce-card-health-open', `data-id="${E(item.id)}"`) : ''}</div>`;
      } }
    ], groupSubscriptionCards(rows), 'commerce-bank-card-groups');
  }

  function openBankCardGroup({ id, orderId, tail }) {
    const groups = groupSubscriptionCards(subscriptionCardRows());
    const group = groups.find(row => row.id === id && row.tail === tail) || groups.find(row => row.tail === tail &&
      row.items.some(item => item.order.id === orderId));
    if (!group) return A.notify('银行卡关联已更新，请重新打开这张卡');
    const linkedOrders = new Map();
    for (const row of group.items) for (const entry of row.history) {
      linkedOrders.set(entry.order.id, { ...entry, id: entry.order.id,
        ...customerForOrder(entry.order, entry.identity) });
    }
    const context = 'renewal-card-group:' + group.id;
    A.openDrawer('银行卡关联订单', '', `<div class="property-list">${property('银行卡号', bankNumberText(group))}
      ${property('银行卡类型', group.typeName)}${property('卡序列号', bankSerialText(group))}</div>` +
      A.table([
        { id: 'orderNo', label: '订单编号', mobileSummary: true, render: row => E(row.order.orderNo || row.order.id) },
        { id: 'name', label: '客户' },
        { id: 'expiry', label: '到期时间', render: row => E(dateInput(row.order.expiry).replace('T', ' ') || '未登记') },
        { id: 'actions', label: '操作', action: true, render: row =>
          A.textAction('查看订单', 'commerce-order-detail', `data-id="${E(row.order.id)}"`) }
      ], sortBankCardRows([...linkedOrders.values()]), '', 'commerce-bank-card-subs'), A.button('关闭', 'drawer-close'), context);
  }

  function renderSubscriptionCards() {
    const cardRows = subscriptionCardRows();
    const healthTab = blockedCard(subscriptionCardTab);
    const all = cardRows.filter(row => bankCardStatus(row.order)?.state !== 'frozen');
    const candidates = healthTab ? cardRows.filter(row => row.health === subscriptionCardTab) : all;
    const typeOptions = new Map(all.filter(row => row.typeId).map(row => [row.typeId, row.typeName]));
    const plans = [...new Set(all.map(row => row.plan).filter(Boolean))];
    const query = String(S.query || '').trim().toLowerCase();
    const matching = candidates.filter(row =>
      (!subscriptionCardFilters.state || row.state === subscriptionCardFilters.state) &&
      (!subscriptionCardFilters.type || row.typeId === subscriptionCardFilters.type) &&
      (!subscriptionCardFilters.plan || row.plan === subscriptionCardFilters.plan) &&
      (!subscriptionCardFilters.purpose || row.order.businessType === subscriptionCardFilters.purpose) &&
      (!query || [row.name, row.tail, row.number, ...row.serials, row.order.email, row.order.orderNo, row.typeName, row.plan,
        ...orderContactFields.map(([key]) => row[key])].some(value => String(value || '').toLowerCase().includes(query))));
    const rows = sortBankCardRows(matching);
    const filters = [
      ['state', '使用状态', [['', '全部状态'], ...subscriptionCardStates]],
      ['purpose', '业务类型', [['', '全部业务'], '续费', '成品交付']],
      ['type', '银行卡类型', [['', '全部卡类型'], ...typeOptions]],
      ['plan', '订阅套餐', [['', '全部套餐'], ...plans]]
    ].map(([key, label, choices]) => select('subscription-card-' + key, choices, subscriptionCardFilters[key],
      `aria-label="${label}"`)).join('');
    const columns = [
      { id: 'name', label: '客户姓名' },
      { id: 'contact', label: '联系方式', render: row => E(orderContactFields.map(([key]) => row[key]).filter(Boolean).join(' · ') || '待补充') },
      { id: 'email', label: '订阅账号', render: row => E(row.order.email || '待补充') },
      { id: 'source', label: '银行卡来源' },
      { id: 'typeName', label: '银行卡类型', mobileSummary: true },
      { id: 'tail', label: '银行卡号', mobileSummary: true, render: row => E(bankNumberText(row)) },
      { id: 'serial', label: '卡序列号', mobileSummary: true, long: true, render: row => E(bankSerialText(row)) },
      { id: 'availability', label: '银行卡状态', mobileSummary: true,
        render: row => cardAvailabilityTag(blockedCard(row.health) ? row.health : bankCardStatus(row.order)?.state) },
      { id: 'accountCount', label: '已使用账号', mobileSummary: true, render: row => bankCardStatus(row.order)
        ? A.textAction(cardAccountCount(bankCardStatus(row.order).counts), 'commerce-card-accounts',
          `data-id="${E(row.order.id)}" aria-label="查看银行卡关联账号"`) : '—' },
      { id: 'plan', label: '订阅套餐' },
      { id: 'state', label: '使用状态', render: row => A.tag(subscriptionCardStates.find(([id]) => id === row.state)?.[1]) },
      { id: 'expiry', label: '到期时间', render: row => E(dateInput(row.order.expiry).replace('T', ' ') || '待确认') },
      { id: 'duration', label: '到期时长', render: row => E(subscriptionCardDuration(row)) },
      { id: 'funding', label: '预计金额',
        headerHelp: '预计金额 = 原订单代付金额（折合美元） + 通用付款固定费用 + 2 美元备用金。' +
          '非美元金额按当前有效国际汇率换算，合计向上取整到美分。缺少可核算的代付金额或所需汇率时显示「待核算」。',
        render: row => {
          const usd = estimateForBankOrder(row.order)?.usd;
          return E(usd ? usd + ' USD' : '待核算');
        }
      },
      { id: 'actions', label: '操作', action: true, render: row => {
        const id = `data-id="${E(row.order.id)}"`;
        return `<div class="action-links">${row.state === 'replaced' ? '' : A.textAction('复制银行卡', 'commerce-renewal-card-copy', id)}${
          A.textAction('详情', 'commerce-subscription-card-detail', id)}${canManageOrders()
          ? A.textAction('更多操作', 'commerce-subscription-card-edit', `${id} aria-haspopup="menu" aria-expanded="false"`, '', 'down')
          : ''}</div>`;
      } }
    ];
    const frozen = subscriptionCardTab === 'frozen';
    const countsReady = !localData || frozenBankCards !== undefined;
    const choices = [
      ['groups', '按卡汇总', countsReady ? groupSubscriptionCards(all).length : '—'],
      ['orders', '订阅用卡明细', countsReady ? all.length : '—'],
      ['dead', '死卡', countsReady ? groupSubscriptionCards(cardRows.filter(row => row.health === 'dead')).length : '—'],
      ['unlocking', '解封中', countsReady ? groupSubscriptionCards(cardRows.filter(row => row.health === 'unlocking')).length : '—'],
      ['frozen', '冻结银行卡', countsReady ? frozenBankCards?.length ?? 0 : '—']
    ];
    return A.header('订阅管理 · 按银行卡', '查看银行卡关联订阅、预计备款和卡片状态。用卡明细按订阅统计，死卡和解封中按卡片统计。',
      A.button('提醒设置', 'commerce-renewal-settings', '', 'settings') +
      columnSettingsButton(frozen ? 'commerce-frozen-cards' : subscriptionCardTab === 'groups' || healthTab
        ? 'commerce-bank-card-groups' : 'commerce-subscription-cards')) + subscriptionCenterNav('bank-cards', tabs(
      choices, subscriptionCardTab, 'commerce-subscription-card-tab',
      'aria-label="银行卡列表"')) + `<section class="panel">${toolbar(frozen ? '卡号、类型或操作人' : '客户、账号、订单或卡号', {
        filters: frozen ? '' : filters, description: frozen ? '搜索卡号、卡类型、序列号、冻结原因或操作人'
          : '搜索客户、账号、订单、卡号、卡类型或序列号' })}${
      subscriptionStatusError ? `<p class="footnote" role="status">${E(subscriptionStatusError)} ${
        A.textAction('重试', 'commerce-subscription-card-refresh')}</p>` : ''}${
      subscriptionEstimateError ? `<p class="footnote" role="status">${E(subscriptionEstimateError)} ${
        A.textAction('重试', 'commerce-subscription-card-refresh')}</p>` :
        localData?.subscriptionCardEstimates && (!subscriptionEstimateKey || subscriptionEstimateRequest)
          ? '<p class="footnote" role="status">正在核对预计金额…</p>' : ''}${
      frozen ? renderFrozenBankCards(query) : subscriptionCardTab === 'groups' || healthTab
        ? renderBankCardGroups(rows) : tableList(columns, rows, 'commerce-subscription-cards')}</section>`;
  }
  function renderFrozenBankCards(query) {
    const rows = (frozenBankCards || []).filter(row => !query || [row.typeName, row.number, ...(row.serials || []), row.last4, row.reason, row.frozenBy]
      .some(value => String(value || '').toLowerCase().includes(query)))
      .map(row => ({ ...row, serial: (row.serials || []).join(' / ') }));
    return tableList([
      { id: 'typeName', label: '银行卡类型' },
      { id: 'last4', label: '银行卡号', mobileSummary: true, render: row => E(bankNumberText(row)) },
      { id: 'serial', label: '卡序列号', mobileSummary: true, long: true, render: row => E(bankSerialText(row)) },
      { id: 'accounts', label: '已使用账号', mobileSummary: true, render: row => A.textAction(cardAccountCount(row.counts),
        'commerce-card-accounts', `data-frozen-id="${E(row.id)}" aria-label="查看银行卡关联账号"`) },
      { id: 'frozenAt', label: '冻结时间', render: row => E(dateInput(row.frozenAt).replace('T', ' ')) },
      { id: 'frozenBy', label: '操作人' },
      { id: 'reason', label: '冻结原因' },
      { id: 'poolState', label: '自动卡池', mobileSummary: true, render: row => A.tag(frozenCardPoolStatus[row.poolState] || '卡池待停用',
        row.poolState === 'pending' ? 'warning' : '') },
      { id: 'actions', label: '操作', action: true, render: row => {
        const attr = `data-frozen-id="${E(row.id)}"`;
        return `<div class="action-links">${A.textAction('关联详情', 'commerce-card-accounts', attr)}${
          row.poolState === 'pending' ? A.textAction('重试停用', 'commerce-card-freeze-retry', attr) : ''}</div>`;
      } }
    ], rows, 'commerce-frozen-cards', '', row => row.frozenAt);
  }
  async function showBankCardAccounts(node) {
    const order = orders.find(row => row.id === node.dataset.id);
    const frozen = frozenBankCards?.find(row => row.id === node.dataset.frozenId);
    if ((!order && !frozen) || !localData?.subscriptionCardAccounts || !canManageOrders()) return;
    A.openDrawer('银行卡关联账号', '同一平台的同一账号只统计一次。订单与退款记录可从列表查看。',
      '<div data-bank-card-accounts role="status">正在读取关联账号…</div>', A.button('关闭', 'drawer-close'));
    const region = $('[data-bank-card-accounts]');
    try {
      const { accounts } = await localData.subscriptionCardAccounts(frozen ? { frozenId: frozen.id } : { orderId: order.id });
      if (!region?.isConnected || !region.closest('dialog[open]')) return;
      const columns = [
        { id: 'orderNo', label: '订单编号' }, { id: 'plan', label: '套餐' },
        { id: 'start', label: '订阅时间', render: row => E(dateInput(row.start).replace('T', ' ') || '—') },
        { id: 'refunds', label: '退款 / 退回', render: row => E(`${row.refunds} / ${row.bankReturns}`) },
        { id: 'actions', label: '操作', action: true, render: row =>
          A.textAction('查看订单', 'commerce-order-detail', `data-id="${E(row.id)}"`) }
      ];
      region.innerHTML = accounts.length ? accounts.map(account =>
        `<details class="order-contact-fold"><summary>${E(account.product + ' · ' + account.account + ' · ' +
          account.orders.length + ' 笔订单')}</summary>${A.table(columns, account.orders)}</details>`).join('')
        : A.empty('暂无已确认用卡的账号');
    } catch {
      if (region?.isConnected) region.textContent = '暂时无法读取关联账号，请重新打开后重试。';
    }
  }
  function openBankCardFreeze(id) {
    const order = orders.find(row => row.id === id);
    const status = order && bankCardStatus(order);
    if (!canManageOrders() || !status?.canFreeze) return;
    const number = completeCardNumber(status.number) || orderBankNumber(order) || '此银行卡';
    A.openDrawer('标记银行卡冻结', '', `<form id="commerce-card-freeze-form">
      <p>${E(number)}冻结后，关联账号续费时会提示换卡。历史订单及退款记录可继续查看。</p>
      ${A.field('冻结原因（选填）', 'commerce-card-freeze-reason',
        A.input('commerce-card-freeze-reason', '', 'maxlength="120" autocomplete="off"'))}</form>`,
    A.button('取消', 'drawer-close') + A.button('确认冻结', 'commerce-card-freeze-save', 'danger', '',
      `data-id="${E(order.id)}" data-version="${E(order.version)}"`));
  }
  async function saveBankCardFreeze(node, retry = false) {
    if (!canManageOrders() || !localData?.subscriptionCardFreeze) return;
    const command = retry ? { action: 'retry', frozenId: node.dataset.frozenId } : {
      action: 'freeze', orderId: node.dataset.id, version: Number(node.dataset.version),
      reason: $('#commerce-card-freeze-reason')?.value || ''
    };
    await A.withActionFeedback(node, async () => {
      const { card } = await localData.subscriptionCardFreeze(command);
      if (!retry && node.isConnected) A.closeDrawer();
      if (S.route === subscriptionCardsRoute) await loadSubscriptionCardEstimates(true);
      A.notify(card.poolState === 'pending' ? '银行卡已标记冻结，自动卡池待停用' :
        retry ? '自动卡池停用已核对' : '银行卡已冻结');
    }, { pending: '正在核对银行卡…', failure: '银行卡操作未完成，请重试' });
  }
  function showSubscriptionCardHistory(id) {
    const row = subscriptionCardRows().find(item => item.order.id === id);
    if (!row) return;
    const estimate = estimateForBankOrder(row.order);
    const cost = estimate?.usd ? `${estimate.usd} USD` : '待核算';
    const amount = estimate?.amount && estimate.currency ? `${estimate.amount} ${estimate.currency}` : '待核对';
    const quote = estimate?.quotedAt ? `${estimate.source} · ${dateInput(estimate.quotedAt).replace('T', ' ')}`
      : estimate?.currency === 'USD' ? '原代付为美元' : '暂无有效报价';
    const rates = estimate?.originalRateToCny && estimate?.usdRateToCny
      ? `1 ${estimate.currency} = ${estimate.originalRateToCny} CNY · 1 USD = ${estimate.usdRateToCny} CNY` : '';
    const columns = [
      { id: 'orderNo', label: '订单编号' }, { id: 'businessType', label: '业务类型' },
      { id: 'plan', label: '订阅套餐' }, { id: 'start', label: '订阅时间' }, { id: 'expiry', label: '到期时间' },
      { id: 'paid', label: '付款状态', render: order => A.tag(paymentStatus(order)) },
      { id: 'actions', label: '操作', action: true, render: order =>
        A.textAction('查看订单', 'commerce-order-detail', `data-id="${E(order.id)}"`) }
    ];
    const details = [
      ['客户姓名', row.name], ['订阅账号', row.order.email], ['银行卡来源', row.source],
      ['银行卡类型', row.typeName], ['银行卡号', bankNumberText(row)], ['卡序列号', bankSerialText(row)],
      ['预计金额', cost], ['原单代付', amount], ['报价来源', quote],
      ...(rates ? [['国际汇率', rates]] : []),
      ['费用与预留', estimate ? `${estimate.fixedFee} USD + ${estimate.bufferUsd} USD` : '待核算']
    ].map(([label, value]) => property(label, value)).join('');
    A.openDrawer('银行卡详情', '', `<div class="property-list">${details}</div>${
      A.table(columns, row.history.map(item => item.order), '', 'commerce-subscription-card-history')}`,
    A.button('关闭', 'drawer-close') + A.button('复制银行卡资料', 'commerce-copy-subscription-card', '', 'copy',
      `data-id="${E(row.order.id)}"`));
  }
  function editSubscriptionCard(id, node) {
    const row = subscriptionCardRows().find(item => item.order.id === id);
    if (!row) return;
    const orderAttr = `data-id="${E(row.order.id)}"`;
    const customer = customers.find(item => item.id === (row.order.customerId || row.identity));
    A.openActionMenu(node, (/^(?:recharge:|tenant:)/.test(row.cardId) ?
      A.button('修改卡类型', 'commerce-subscription-card-type', '', '', orderAttr) : '') +
      (bankCardStatus(row.order)?.canSetHealth ? A.button('变更卡片状态', 'commerce-card-health-open', '', '', orderAttr) : '') +
      (bankCardStatus(row.order)?.canFreeze ? A.button('标记为冻结', 'commerce-card-freeze-open', 'danger', '', orderAttr) : '') +
      (customer ? A.button('修改客户资料', 'commerce-contact-edit', '', '', `data-id="${E(customer.id)}" data-kind="customer"`) : '') +
      A.button('更正订单资料', 'commerce-order-edit', '', '', `${orderAttr} ${row.order.cancelled ? 'disabled' : ''}`));
  }
  async function editCardHealth(node) {
    const row = subscriptionCardRows().find(item => item.id === node.dataset.id);
    if (!row || !localData || !canManageOrders() || !bankCardStatus(row.order)?.canSetHealth) return;
    await A.withActionFeedback(node.isConnected ? node : null, async () => {
      const actorId = currentOperator().id;
      const snapshot = await readBankCardTypes(true);
      if (S.route !== subscriptionCardsRoute || actorId !== currentOperator().id) return;
      const key = `commerce-card-health:${row.id}`;
      const draft = S.drafts.get(key) || {};
      const options = ['dead', 'unlocking', 'normal'].map(state => [state, cardHealthLabels[state]]);
      A.openDrawer('变更卡片状态', '同一卡片的关联账号会同步显示。异常卡片无法用于新单或续费。',
        `<form id="commerce-card-health-form" data-commerce-draft="${E(key)}" novalidate>${
        input('card-health-id', row.id, 'type="hidden"')}${input('card-health-order-version', row.order.version ?? 0, 'type="hidden"')}${
        input('card-health-version', snapshot.version, 'type="hidden"')}${field('卡片状态', 'card-health-state',
          select('card-health-state', options, draft['commerce-card-health-state'] || (row.health === 'dead' ? 'unlocking' : 'dead')), true)}${
        field('变更原因', 'card-health-reason', `<textarea id="commerce-card-health-reason" name="commerce-card-health-reason" maxlength="300" rows="3">${E(draft['commerce-card-health-reason'] || '')}</textarea>`, true)}</form>`,
        A.button('取消', 'drawer-close') + '<button type="submit" class="button primary" form="commerce-card-health-form">保存状态</button>', key);
    }, { failure: '银行卡状态读取失败' });
  }

  function saveCardHealth(form) {
    const raw = A.readForm(form), reason = value(raw, 'card-health-reason').trim();
    if (!reason) { A.setError('commerce-card-health-reason', '请填写变更原因', form); return; }
    const node = $(`button[form="${form.id}"]`);
    if (!node || !canManageOrders()) return;
    void A.withActionFeedback(node, async () => {
      const saved = await localData.cardTypeAction({ action: 'health', orderId: value(raw, 'card-health-id'),
        orderVersion: Number(value(raw, 'card-health-order-version')), version: Number(value(raw, 'card-health-version')),
        state: value(raw, 'card-health-state'), reason });
      updateBankCardTypes(saved);
      if (form.isConnected) cleanClose(form.dataset.commerceDraft);
      if (S.route === subscriptionCardsRoute) await loadSubscriptionCardEstimates(true);
    }, { success: '银行卡状态已保存', failure: '银行卡状态保存失败' });
  }
  let clearSubscriptionCardCopyFallback;
  async function copySubscriptionBankCard(orderId, node) {
    if (!canManageOrders() || !localData?.copySubscriptionCard) return;
    const order = orders.find(row => row.id === orderId);
    if (!order) return;
    const route = S.route, actorId = currentOperator().id, context = S.drawerContext;
    const panel = node.closest('#commerce-renewal-card-panel');
    const kind = node.closest('[data-renewal-card-kind]')?.dataset.renewalCardKind;
    const detail = renewalCardDrawers.get(panel)?.details?.[kind];
    const current = () => node.isConnected && route === S.route && actorId === currentOperator().id &&
      context === S.drawerContext && canManageOrders() && (!panel || renewalCardActionCurrent(panel, node));
    if (!current()) return;
    if (panel && (detail?.id !== orderId || !detail.card?.canReveal)) return;
    await A.withActionFeedback(node, async () => {
      let result;
      try {
        result = await localData.copySubscriptionCard(order.id, subscriptionCardReference(order) || undefined,
          panel ? { context: 'renewal', version: detail.version } : undefined);
      } catch (failure) { if (current()) throw failure; return; }
      if (!current() || await A.copyText(result.text, '银行卡资料已复制', { current })) return;
      const drawer = $('#drawer[open]');
      const fallback = drawer && $('textarea.copy-block', drawer);
      if (!fallback || fallback.value !== result.text) return;
      clearSubscriptionCardCopyFallback?.();
      const cleanup = new AbortController();
      clearSubscriptionCardCopyFallback = () => {
        fallback.value = '';
        fallback.textContent = '';
        cleanup.abort();
        clearSubscriptionCardCopyFallback = undefined;
      };
      drawer.addEventListener('id-view-deactivate', clearSubscriptionCardCopyFallback, { signal: cleanup.signal });
      drawer.addEventListener('close', () => { if (!drawer.open) clearSubscriptionCardCopyFallback?.(); },
        { signal: cleanup.signal });
    }, { pending: '正在读取银行卡…', failure: '银行卡资料复制失败，请重试' });
  }
  const retentionFiltersKey = 'customer-retention:filters';
  const retentionFilterDefaults = { plan: '', age: '', count: '', sort: 'recent' };
  const retentionPlans = { ...productPlans, GPT: ['Go', ...productPlans.GPT] };
  const retentionPlanKey = (product, plan = '') => JSON.stringify([product, plan]);
  const retentionDate = timestamp => Number.isFinite(timestamp) ? beijingClock.format(timestamp) : '—';
  const retentionDay = timestamp => Math.floor((timestamp + 8 * 3_600_000) / 86_400_000);
  const retentionTimeOrder = (a, b) => (b.start || 0) - (a.start || 0) ||
    String(a.order.id).localeCompare(String(b.order.id));
  let retentionRefresh, retentionRefreshFailed = false;

  function refreshCustomerRetention(node) {
    if (!localData || retentionRefresh) return;
    const region = node.closest('.retention-overview');
    const status = region.querySelector('[data-retention-progress]');
    const read = A.beginRegionRead(region, status, { refreshButton: node });
    retentionRefresh = Promise.allSettled([
      loadLocalCommerce(true, true), A.modules.inventory?.refreshLocalInventory?.({ keepContent: true })
    ]).then(results => {
      retentionRefreshFailed = results.some(result => result.status !== 'fulfilled' || !result.value);
      if (results.some(result => result.status === 'fulfilled' && result.value))
        localData.queries?.invalidate(['overview']);
    }).finally(() => {
      read.finish();
      retentionRefresh = undefined;
      if (S.route === customerLossRoute) A.render();
    });
  }

  function retentionPlan(order) {
    const recorded = String(order.plan || '').trim();
    if (!recorded) return '';
    const value = order.product === 'GPT' || /^max(5|20)$/.test(recorded)
      ? normalizedPlan(recorded) : recorded;
    return retentionPlans[order.product].find(plan => plan.toLowerCase() === String(value).toLowerCase()) || '';
  }

  function retentionStockOrder(order) {
    return order.businessType === '成品交付' ||
      Boolean(order.accountId && !['客户自有', 'customer'].includes(order.accountSource));
  }

  function retentionInventoryEnd(order) {
    const inventory = A.modules.inventory;
    const summary = (order.accountId && inventory?.accountSummary?.(order.accountId)) ||
      inventory?.accountSummaryForEmail?.(order.email, order.product);
    const relation = summary?.orders?.find(row => row.id === order.id);
    if (localData && retentionStockOrder(order) &&
        (!inventory?.accountLifecycleReady?.() || !relation))
      return { issue: '库存使用关系待核对' };
    if (!relation?.released) return {};
    const times = (summary.events || [])
      .filter(event => ['release', 'retire'].includes(event.action) && event.orderIds?.includes(order.id))
      .map(event => parseDate(event.time)).filter(Number.isFinite);
    return times.length ? { end: Math.min(...times) } : { issue: '回收时间待核对' };
  }

  function retentionOrderFact(order, profiles, contacts, at) {
    const explicit = profiles.has(order.customerId) ? order.customerId : '';
    const candidates = explicit ? new Set([explicit]) : customersMatchingContacts(order, contacts());
    const customerId = explicit || (!order.customerId && candidates.size === 1 ? candidates.values().next().value : '');
    const start = subscriptionTime(order.start), expiry = subscriptionTime(order.expiry), plan = retentionPlan(order);
    const automatic = automaticOrder(order);
    const periodValid = Number.isFinite(start) && expiry > start;
    const cancelled = order.cancelled || ['cancelled', '已撤单'].includes(order.status);
    const draft = order.draft || ['draft', 'failed', '草稿', '失败'].includes(order.status);
    const evidence = hasOpeningEvidence(order, at);
    const hasSignal = !cancelled && !draft && (order.start || order.expiry || evidence || automatic ||
      ['付款待核对', '已付款'].includes(paymentStatus(order)));
    const inventory = hasSignal ? retentionInventoryEnd(order) : {};
    const endedAt = orderTerminationTime(order, at);
    const end = Math.min(expiry, inventory.end ?? Infinity, Number.isFinite(endedAt) ? endedAt : Infinity);
    let stateIssue = '';
    if (hasSignal) {
      if (!periodValid) stateIssue = '订阅周期缺失或无效';
      else if (!evidence) stateIssue = automatic ? '代充开通证据待核对' : '开通凭据待核对';
      else if (inventory.issue && !Number.isFinite(endedAt)) stateIssue = inventory.issue;
      else if (order.subscriptionEnded && !Number.isFinite(endedAt) && !Number.isFinite(inventory.end))
        stateIssue = '实际终止时间待核对';
      else if (end < start) stateIssue = '使用结束时间与开通时间冲突';
    }
    const reasons = [
      hasSignal && !customerId && (order.customerId ? '客户编号无对应资料'
        : candidates.size > 1 ? '联系方式匹配多个客户' : '缺少客户关联'),
      stateIssue,
      hasSignal && !plan && '套餐待核对'
    ].filter(Boolean);
    const confirmed = evidence && periodValid && !cancelled && !draft && end >= start;
    const status = stateIssue ? '待核对' : !confirmed ? cancelled ? '已撤单' : '开通待确认'
      : start > at ? '待生效' : end > at ? '有效' : '已结束';
    return { order, customerId, candidates, start, expiry, end, plan, confirmed,
      status, reasons, blocksLoss: Boolean(stateIssue || hasSignal && !customerId) };
  }

  function customerRetentionProjection(at = orderEvaluationTime()) {
    const profiles = new Map(customers.map(customer => [customer.id, { id: customer.id, customer, history: [] }]));
    let contactIndex;
    const contacts = () => contactIndex ??= orderCustomerContacts(profiles);
    const groups = new Map();
    for (const order of orders) {
      if (!order.id || !Object.hasOwn(retentionPlans, order.product)) continue;
      const key = automaticOrder(order) ? `任务:${order.taskId}` : `订单:${order.id}`;
      const rows = groups.get(key) || [];
      rows.push(order);
      groups.set(key, rows);
    }
    const review = new Map(), blocked = new Set();
    function record(fact) {
      if (fact.customerId) profiles.get(fact.customerId).history.push(fact);
      if (fact.reasons.length) review.set(fact.order.id, fact);
      if (fact.blocksLoss)
        for (const id of fact.candidates) blocked.add(id);
    }
    for (const group of groups.values()) {
      const facts = group.map(order => retentionOrderFact(order, profiles, contacts, at));
      const first = facts[0];
      const signature = fact => JSON.stringify([fact.customerId, fact.order.customerId || '',
        fact.order.product, fact.plan || fact.order.plan, subscriptionEmail(fact.order),
        fact.order.accountId || '', fact.start, fact.expiry, fact.end, fact.confirmed,
        fact.status, fact.reasons]);
      if (facts.some(fact => signature(fact) !== signature(first))) {
        const uniqueOrders = new Map(facts.map(fact => [fact.order.id, fact]));
        for (const fact of uniqueOrders.values()) record({
          ...fact, confirmed: false, status: '待核对', blocksLoss: true,
          candidates: new Set(facts.flatMap(row => [...row.candidates])),
          reasons: [...fact.reasons, '重复订单或代充任务资料冲突']
        });
      } else record(first);
    }
    const lost = [], scheduled = [];
    let active = 0;
    for (const profile of profiles.values()) {
      profile.history.sort(retentionTimeOrder);
      profile.confirmed = profile.history.filter(fact => fact.confirmed && fact.start <= at);
      profile.pending = profile.history.filter(fact => fact.status === '待生效');
      profile.activeCount = profile.confirmed.filter(fact => fact.status === '有效').length;
      profile.latest = profile.confirmed[0];
      profile.first = profile.confirmed.at(-1);
      profile.next = profile.pending.at(-1);
      profile.lastEnd = profile.confirmed.reduce((last, fact) =>
        fact.status === '已结束' ? Math.max(last, fact.end) : last, -Infinity);
      profile.days = Number.isFinite(profile.lastEnd) ? retentionDay(at) - retentionDay(profile.lastEnd) : null;
      const plans = new Map();
      for (const fact of profile.confirmed) {
        const key = retentionPlanKey(fact.order.product, fact.plan);
        const plan = plans.get(key) || { product: fact.order.product, plan: fact.plan, count: 0 };
        plan.count++;
        plans.set(key, plan);
      }
      profile.plans = [...plans.values()].sort((a, b) => b.count - a.count ||
        (a.product + a.plan).localeCompare(b.product + b.plan));
      if (profile.activeCount) active++;
      else if (profile.confirmed.length && !blocked.has(profile.id)) {
        if (profile.next) scheduled.push(profile);
        else if (profile.days !== null) lost.push(profile);
      }
    }
    return { at, profiles, lost, scheduled, review: [...review.values()], active };
  }

  function retentionPlanLabel(product, plan) {
    return `${product} · ${plan || '套餐待核对'}`;
  }
  function retentionPlanSummary(profile, limit = Infinity) {
    const labels = profile.plans.slice(0, limit).map(({ product, plan, count }) =>
      `${retentionPlanLabel(product, plan)} ${count} 次`);
    if (profile.plans.length > limit) labels.push(`另有 ${profile.plans.length - limit} 种`);
    return labels.join('、') || '—';
  }
  function retentionContact(customer) {
    const channel = customerChannels.find(([key]) => customer[key]);
    return channel ? `${channel[1].replace('客户', '')} ${customer[channel[0]]}` : '';
  }
  function retentionView() {
    return { ...retentionFilterDefaults, ...S.drafts.get(retentionFiltersKey) };
  }
  function retentionToolbar(view, tab) {
    const choices = [['', '全部产品'], ...Object.entries(retentionPlans).flatMap(([product, plans]) => [
      [retentionPlanKey(product), `${product} · 全部`],
      ...plans.map(plan => [retentionPlanKey(product, plan), retentionPlanLabel(product, plan)])
    ])];
    const filter = (name, label, values) =>
      select(`loss-${name}`, values, view[name], `aria-label="${label}"`);
    return toolbar('客户、账号或订单号', { description: '搜索客户、联系方式、历史账号或订单号',
      filters: filter('plan', '产品和套餐', choices) + (tab ? '' :
        filter('age', '停用时长', [['', '全部停用时长'], ['recent', '近 7 天'], ['month', '7–29 天'], ['older', '30 天及以上']]) +
        filter('count', '订阅次数', [['', '全部订阅次数'], ['one', '1 次'], ['few', '2–3 次'], ['many', '4 次及以上']]) +
        filter('sort', '排序方式', [['recent', '最近停止优先'], ['count', '订阅次数优先']])) });
  }
  function retentionRecordMatches(fact, key) {
    return !key || retentionPlanKey(fact.order.product) === key ||
      retentionPlanKey(fact.order.product, fact.plan) === key;
  }
  function retentionSearch(query, customer, history) {
    if (!query) return true;
    return [customer.name, ...customerChannels.map(([key]) => customer[key]), ...history.flatMap(({ order, plan }) =>
      [order.orderNo, orderIdentity(order), order.product, order.plan, plan, ...orderContactFields.map(([key]) => order[key])]
    )].join(' ').toLowerCase().includes(query);
  }
  function retentionReviewRows(projection, plan, query) {
    return projection.review
      .filter(fact => {
        const customer = projection.profiles.get(fact.customerId)?.customer ||
          { name: fact.order.customerName || fact.order.customer || '未关联客户' };
        return retentionRecordMatches(fact, plan) && retentionSearch(query, customer, [fact]);
      })
      .sort(retentionTimeOrder)
      .map(fact => ({
        id: fact.order.id,
        name: projection.profiles.get(fact.customerId)?.customer.name || fact.order.customerName ||
          fact.order.customer || '未关联客户',
        orderNo: fact.order.orderNo || '—',
        email: orderIdentity(fact.order) || '—',
        plans: retentionPlanLabel(fact.order.product, fact.plan),
        reason: fact.reasons.join('、')
      }));
  }
  function customerLossScope(view) {
    S.drafts.set(retentionFiltersKey, { ...retentionFilterDefaults, age: view === 'recent' ? 'recent' : '' });
    window.IDSearchInput?.discardPage(customerLossRoute, 'commerce-search');
    return { page: 1, query: '', scrollY: 0, status: ['review', 'scheduled'].includes(view) ? view : '' };
  }
  function retentionCustomerRows(projection, view, tab, query) {
    const profiles = tab === 'scheduled' ? projection.scheduled : projection.lost;
    return profiles.filter(profile => {
      if (!retentionSearch(query, profile.customer, profile.history)) return false;
      if (![...profile.confirmed, ...profile.pending].some(fact => retentionRecordMatches(fact, view.plan)))
        return false;
      if (tab) return true;
      const countBand = profile.confirmed.length === 1 ? 'one' : profile.confirmed.length <= 3 ? 'few' : 'many';
      const ageBand = profile.days < 7 ? 'recent' : profile.days < 30 ? 'month' : 'older';
      return (!view.count || view.count === countBand) && (!view.age || view.age === ageBand);
    }).sort((a, b) => (tab ? a.next.start - b.next.start :
      (view.sort === 'count' ? b.confirmed.length - a.confirmed.length : 0) || b.lastEnd - a.lastEnd) ||
      String(a.customer.name || '').localeCompare(String(b.customer.name || '')))
      .map(profile => ({
        id: profile.id, name: profile.customer.name, contact: retentionContact(profile.customer),
        count: `${profile.confirmed.length} 次`, plans: retentionPlanSummary(profile, 2),
        latest: retentionDate(profile.latest.start).slice(0, 10),
        end: tab ? retentionDate(profile.next.start) : retentionDate(profile.lastEnd),
        days: profile.days === null ? '—' : `${profile.days} 天`
      }));
  }
  function renderCustomerLoss() {
    const projection = customerRetentionProjection();
    const tab = ['review', 'scheduled'].includes(S.status) ? S.status : '';
    const review = tab === 'review', scheduled = tab === 'scheduled';
    const view = retentionView(), query = String(S.query || '').trim().toLowerCase();
    const rows = review ? retentionReviewRows(projection, view.plan, query) :
      retentionCustomerRows(projection, view, tab, query);
    const action = review ? 'commerce-order-detail' : 'commerce-loss-history';
    const label = review ? '查看订单' : '订阅历史';
    const columns = [{ id: 'name', label: '客户' }, ...(review ? [
      { id: 'orderNo', label: '订单编号' }, { id: 'plans', label: '产品与套餐' },
      { id: 'email', label: '订阅账号' }, { id: 'reason', label: '资料问题', long: true }
    ] : [
      { id: 'count', label: '订阅次数' }, { id: 'plans', label: '套餐分布' },
      { id: 'end', label: scheduled ? '预计生效' : '最后结束' },
      ...(!scheduled ? [{ id: 'days', label: '停用天数' }] : []),
      { id: 'latest', label: '最近开通' },
      { id: 'contact', label: '联系方式', long: true, render: row => E(row.contact || '—') }
    ]), {
      id: 'actions', label: '操作', action: true,
      render: row => A.textAction(label, action, `data-id="${E(row.id)}"${!review ? ' aria-haspopup="dialog"' : ''}`)
    }];
    const hasFilters = query || view.plan || !tab && (view.age || view.count);
    const guidance = hasFilters ? { title: '暂无符合条件的记录', description: '可调整搜索或筛选条件。' } :
      { title: review ? '暂无资料问题' : scheduled ? '暂无待生效客户' : '暂无已流失客户',
        description: review ? '客户归属、订阅周期或实际开通结果缺失时，会显示在这里。' :
          '已开通过、订阅已结束且没有续费的客户会显示在这里。' };
    const page = A.pageRows(rows);
    const cards = `<div class="customer-retention-mobile panel-body" data-pagination-rows tabindex="0" role="region" aria-label="客户记录">${page.length
      ? `<div class="guide-list">${page.map(row => `<article class="guide-item" data-retention-card="${E(row.id)}">
        <header class="retention-card-heading"><h3>${E(row.name)}</h3>${A.button(label, action, '', '', `data-id="${E(row.id)}"`)}</header>
        <dl class="retention-card-facts">${(review ? [
          ['产品与套餐', row.plans], ['订单编号', row.orderNo], ['资料问题', row.reason]
        ] : [
          ['订阅次数', row.count], ['套餐分布', row.plans],
          ...(!scheduled ? [['已停用', row.days]] : []),
          [scheduled ? '预计生效' : '最后结束', row.end], ...(row.contact ? [['联系方式', row.contact]] : [])
        ]).map(([label, value]) => `<div><dt>${E(label)}</dt><dd>${E(value)}</dd></div>`).join('')}</dl>
      </article>`).join('')}</div>`
      : A.empty(guidance.title, guidance.description)}</div>`;
    return A.header('客户流失', '手工及历史订单按已录入的订阅周期统计，无需再次确认开通或付款。同一客户仍有有效订阅时不计流失。缺少客户关联只影响按客户归集，不改变已登记的订阅状态；资料问题列出实际缺项或冲突。') +
      `<section class="retention-overview design-async-region" aria-label="客户流失概览">
        <div class="retention-summary-bar"><div class="retention-summary-scroll" tabindex="0" role="group" aria-label="客户流失统计及更新时间">${A.summary([
        ['已流失客户', projection.lost.length, '位客户', true],
        ['近 7 天停止服务', projection.lost.filter(profile => profile.days < 7).length, '位客户'],
        ['资料问题订单', projection.review.length, '笔'],
        ['待生效', projection.scheduled.length, '位客户']
      ])}<p class="retention-report-meta">北京时间 ${E(retentionDate(projection.at))} · GPT、Claude、Gemini、Grok</p></div>
        ${localData ? A.button(retentionRefreshFailed ? '重试' : '刷新', 'commerce-loss-refresh', '', 'return', retentionRefresh ? 'disabled' : '') : ''}</div>
        <div data-retention-progress role="status" hidden></div>
        ${retentionRefreshFailed ? '<p class="inline-notice warning" role="status">部分资料读取失败，保留已读取的资料，可重试。</p>' : ''}</section>
      <section class="panel customer-retention-list">${tabs([
        ['', '已流失', projection.lost.length],
        ['review', '资料问题', projection.review.length],
        ['scheduled', '待生效', projection.scheduled.length]
      ], tab, 'commerce-loss-tab', 'aria-label="客户流失状态"')}
      ${retentionToolbar(view, tab)}${A.table(columns, page, '', 'commerce-customer-loss', guidance)}
      ${cards}${A.pagination(rows.length)}</section>`;
  }

  function showCustomerLossHistory(id) {
    if (!canManageOrders()) return;
    const profile = customerRetentionProjection().profiles.get(id);
    if (!profile) return;
    const accountId = order => retentionPlanKey(subscriptionFamily(order), order.accountId);
    const accountEmail = order => retentionPlanKey(subscriptionFamily(order), subscriptionEmail(order));
    const linkedEmails = new Set(profile.confirmed.filter(({ order }) => order.accountId).map(({ order }) => accountEmail(order)));
    const accounts = new Set(profile.confirmed.map(({ order }) => order.accountId ? `编号:${accountId(order)}`
      : subscriptionEmail(order) && !linkedEmails.has(accountEmail(order)) ? `邮箱:${accountEmail(order)}` : '').filter(Boolean));
    const confirmedOrders = new Map(profile.confirmed.map(fact => [fact.order.id, fact]));
    const renewals = new Set(logs.filter(entry => {
      if (entry.type !== '关联续费订单' || entry.entityId === entry.relatedOrderId) return false;
      const original = confirmedOrders.get(entry.entityId), successor = confirmedOrders.get(entry.relatedOrderId);
      return original && successor && successor.start >= original.start && successor.expiry > original.expiry &&
        sameSubscriptionAccount(original.order, successor.order);
    }).map(entry => entry.relatedOrderId));
    const records = profile.history.map(({ order, start, expiry, end, plan, status, reasons }) => ({
      id: order.id, orderNo: order.orderNo || '—', plan: retentionPlanLabel(order.product, plan),
      recordedPlan: order.plan, email: orderIdentity(order) || '—', source: order.source || '历史订单',
      start: retentionDate(start), expiry: retentionDate(expiry), end: end < expiry ? retentionDate(end) : '',
      status, reason: reasons.join('、')
    }));
    const columns = [
      { id: 'orderNo', label: '订单编号', render: row => A.textAction(row.orderNo,
        'commerce-order-detail', `data-id="${E(row.id)}" aria-label="查看订单 ${E(row.orderNo)}"`) },
      { id: 'plan', label: '产品与套餐', render: row => `<span title="${E(row.recordedPlan || '')}">${E(row.plan)}</span>` },
      { id: 'status', label: '订阅状态', render: row => A.tag(row.status, row.reason ? 'warning' : row.status === '有效' ? 'success' : '') },
      { id: 'start', label: '开通时间' }, { id: 'expiry', label: '登记到期' },
      { id: 'end', label: '提前结束' }, { id: 'email', label: '账号' },
      { id: 'source', label: '来源' }, { id: 'reason', label: '核对说明', long: true }
    ];
    const contacts = customerChannels.filter(([key]) => profile.customer[key])
      .map(([key, label]) => property(label, profile.customer[key])).join('');
    const historyViewKey = `customer-retention:history:${id}`;
    A.openDrawer('客户订阅历史', '按已登记的订阅周期统计，相同订单或代充任务只记一次。财务待补全不影响人工订阅次数；归属、周期或实际开通结果缺失时单独标记。',
      `<section class="form-section retention-profile"><h3>${E(profile.customer.name)}</h3>${A.summary([
        ['订阅次数', profile.confirmed.length, '次', true], ['有效服务', profile.activeCount, '项'],
        ['可识别账号', accounts.size, '个'], ['待核对记录', records.filter(row => row.reason).length, '笔']
      ])}<div class="property-list">
        ${property('最早可查开通', retentionDate(profile.first?.start))}
        ${property('最近开通', retentionDate(profile.latest?.start))}
        ${property('已关联原单的续费', `${renewals.size} 次`)}
        ${property('套餐分布', retentionPlanSummary(profile))}
        ${contacts}</div></section>
      <section class="form-section"><h3>订单记录</h3>
        ${records.length ? '<p class="footnote">左右滑动可查看订阅周期、账号和来源。点击订单编号可查看原单。</p>' : ''}
        <div data-retention-history></div></section>`,
      A.button('关闭', 'drawer-close'));
    const region = $('#drawer [data-retention-history]');
    if (!region) return;
    const pagination = window.IDPagination;
    const renderHistory = ({ page = 1, pageSize = pagination.defaultPageSize } = {}) => {
      page = Math.min(page, Math.max(1, Math.ceil(records.length / pageSize)));
      region.innerHTML = A.table(columns, records.slice((page - 1) * pageSize, page * pageSize),
        '', 'commerce-loss-history', { title: '暂无关联订单', description: '已归属的订单会在这里显示。' }) +
        pagination.render({ id: 'customer-retention-history', page, pageSize, total: records.length });
    };
    renderHistory(S.drafts.get(historyViewKey));
    region.addEventListener('id-pagination-change', ({ detail }) => {
      if (detail.id !== 'customer-retention-history') return;
      S.drafts.set(historyViewKey, { page: detail.page, pageSize: detail.pageSize });
      renderHistory(detail);
    });
  }
  function formatRenewalWarning(totalHours) {
    const days = Math.floor(totalHours / 24);
    const hours = totalHours % 24;
    return [days && `${days} 天`, hours && `${hours} 小时`].filter(Boolean).join(' ');
  }
  function formatExpiryDuration(expiry, evaluatedAt) {
    return subscriptionDuration(expiry, evaluatedAt) || '到期时间待核对';
  }
  function openRenewalSettings(tenant = false) {
    const key = tenant ? 'commerce-tenant-renewal-settings' : 'commerce-renewal-settings';
    const warningHours = tenant ? tenantRenewalWarningHours ?? defaultWarningHours : renewalWarningHours;
    const draft = S.drafts.get(key);
    const days = draft?.['commerce-renewal-days'] ?? Math.floor(warningHours / 24);
    const hours = draft?.['commerce-renewal-hours'] ?? warningHours % 24;
    A.openDrawer(tenant ? '租户续费提醒设置' : '提醒设置', tenant
      ? '租户数据页共用这项设置，保存后立即更新待处理列表。'
      : '全站共用这项设置，保存后立即更新提醒列表。',
      `<form id="${key}" data-commerce-draft="${key}"${tenant ? ' data-protect-drawer-dismiss' : ''} novalidate><div class="commerce-field-grid">${
        field('提前天数', 'renewal-days',
          input('renewal-days', days, `type="number" min="0" max="${maxWarningHours / 24}" step="1"`))
      }${
        field('提前小时数', 'renewal-hours',
          input('renewal-hours', hours, 'type="number" min="0" max="23" step="1"'))
      }</div><p class="footnote">少于 1 天时只填小时。两项合计最短 1 小时，最长 365 天。</p></form>`, A.button('取消', 'drawer-close') +
      `<button type="submit" form="${key}" class="button primary">保存设置</button>`, key);
  }
  function saveRenewalSettings(form) {
    const tenant = form.id === 'commerce-tenant-renewal-settings';
    if (tenant && (S.route !== tenantRoute || !canManageOrders())) return;
    const data = A.readForm(form);
    const days = Number(value(data, 'renewal-days'));
    const hours = Number(value(data, 'renewal-hours'));
    const totalHours = days * 24 + hours;
    const dayError = Number.isInteger(days) && days >= 0 && days <= maxWarningHours / 24
      ? '' : '请填写 0 至 365 的整数';
    const hourError = !Number.isInteger(hours) || hours < 0 || hours > 23
      ? '请填写 0 至 23 的整数'
      : !dayError && (totalHours < 1 || totalHours > maxWarningHours)
        ? '合计须在 1 小时至 365 天之间'
        : '';
    A.setError('commerce-renewal-days', dayError);
    A.setError('commerce-renewal-hours', hourError);
    if (dayError || hourError) return;
    const duration = formatRenewalWarning(totalHours);
    const action = tenant ? tenantRenewalSettingsAction : '更新续费提醒设置';
    persistCommerce(action, () => {
      if (tenant) tenantRenewalWarningHours = totalHours;
      else renewalWarningHours = totalHours;
      log(action, tenant ? 'tenant-renewal-settings' : 'renewal-settings', `提前 ${duration}`);
    }, () => {
      cleanClose(form.dataset.commerceDraft);
      A.render();
      if (!tenant && S.route === renewalHome) void window.IDRenewalHandoff?.refreshWorktable?.();
      A.notify(`已设为提前 ${duration}提醒`);
    }, [], undefined, tenant ? $(`button[form="${form.id}"]`) : undefined);
  }
  function changeRenewalDecision(id, restore) {
    if (S.route !== renewalHome || !canManageOrders()) return;
    const actorId = currentOperator().id;
    const canChange = () => renewalProjection().reminders.some((row) =>
      row.order.id === id && (restore ? row.refused : row.state !== 'processed'));
    if (!canChange()) return;
    const order = orders.find((row) => row.id === id);
    const action = restore ? '恢复续费提醒' : '拒续费';
    A.confirmAction(action,
      `${order.orderNo} · ${order.email}。${
        restore ? '恢复后按当前到期时间计算提醒。' : '确认客户不续这笔订单，停止该单提醒。'
      }`, () => {
        if (S.route !== renewalHome || currentOperator().id !== actorId || !canChange()) return;
        persistCommerce(action, () => log(action, id, order.orderNo), () => {
          A.render();
          void window.IDRenewalHandoff?.refreshWorktable?.();
          A.notify(restore ? '已恢复提醒' : '已登记拒续费');
        });
      }, '确认');
  }
  function readCommerceDraft(form) {
    const draft = A.readDraft(form);
    const nonTenantType = form.elements?.['commerce-cardTypeId']?.dataset.nonTenantType;
    if (nonTenantType !== undefined) draft['commerce-cardTypeId'] = nonTenantType;
    const owner = form.querySelector?.('select#commerce-ownerId, select#commerce-contact-ownerId');
    if (owner) draft['commerce-ownerId'] = owner.value;
    const login = form.elements?.['commerce-loginMethod'];
    if (login) draft['commerce-loginMethod'] = login.value;
    delete draft['commerce-balanceReversalConfirmed'];
    return draft;
  }
  function recordForDraft(data, formId, values) {
    const id = values['commerce-id'];
    if (!id) return null;
    if (formId === 'commerce-contact-form')
      return data?.[values['commerce-kind'] === 'tenant' ? 'tenants' : 'customers']?.find(row => row.id === id);
    if (formId === 'commerce-rent-payment-form')
      return data?.rentBatches?.find(row => row.id === values['commerce-batchId'])?.items?.find(row => row.id === id);
    return data?.orders?.find(row => row.id === id);
  }
  function saveDrafts() {
    for (const form of document.querySelectorAll(
      '#main form[data-commerce-draft], #drawer[open] form[data-commerce-draft]'
    )) {
      if (form.id === 'commerce-paid-prices-form' && form.dataset.paidPriceDirty !== 'yes') continue;
      const draft = readCommerceDraft(form);
      S.drafts.set(form.dataset.commerceDraft, draft);
    }
    const expense = $('#drawer[open] form[data-expense-draft]');
    if (expense) S.drafts.set(expense.dataset.expenseDraft, A.readDraft(expense));
  }
  function tableList(columns, rows, tableId, scope = '', timeOf) {
    return A.table(columns, A.pageRows(rows, timeOf), scope, tableId) + A.pagination(rows.length);
  }
  function columnSettingsButton(tableId) {
    return A.button('列设置', 'column-settings', '', 'columns', `data-table-id="${E(tableId)}"`);
  }
  function currentOperator() {
    return localData
      ? (localData.actor?.() || (localData.authRequired ? {} : { id: 'local-operator', name: '本机操作员' }))
      : { id: S.actor?.id || '', name: S.actor?.name || '' };
  }
  function canManageOrders() {
    return !localData?.authRequired || ['admin', 'super'].includes(currentOperator().role);
  }
  function orderOwnerName(row) {
    if (row.list) return row.list.owner;
    const id = row.ownerId || row.rechargeOwnerId || row.createdById;
    const fallback = row.owner || (row.ownerId ? '历史未记录' : traceName(row, 'createdBy'));
    return localData?.operatorLabel?.(id, fallback) || fallback;
  }
  let orderOwners = [];
  const orderOwnerLoads = new WeakMap();
  const subscriptionOwnerLookups = new WeakMap();
  function orderOwnerChoices(selected) {
    const rows = new Map([currentOperator(), ...orderOwners].filter(row => row.id).map(row => [row.id, row]));
    const choices = [...rows.values()].map(row => [row.id,
      `${row.name} · ${{ super: '超级管理员', admin: '管理员', employee: '员工' }[row.role] || '当前账号'}`]);
    if (selected && !rows.has(selected)) choices.push([selected, '已选归属人（待核对）']);
    return choices;
  }
  function orderOwnerField(v, existing, tenant = false, label = '归属人') {
    const id = tenant ? 'contact-ownerId' : 'ownerId';
    const noun = tenant ? '租户' : '订单';
    if (existing || !canManageOrders()) {
      const name = existing ? tenant ? existing.owner || '历史未记录' : orderOwnerName(existing) : currentOperator().name;
      return field(label, id, `<input id="commerce-${id}" value="${E(name)}" readonly />`, false,
        existing ? `保留原${noun}归属；录入人与操作记录分别保留。` : `${noun}归属当前登录账号。`);
    }
    const selected = v('ownerId') || currentOperator().id || '';
    return field(label, id, searchableSelect(id, label, orderOwnerChoices(selected), selected,
      A.button('刷新', 'commerce-order-owner-refresh')).replace(`name="commerce-${id}"`, 'name="commerce-ownerId"'),
      true, tenant ? '可选择启用的系统员工；录入人仍记录当前登录账号。' : '可代员工录单，录入人仍记录当前登录账号。');
  }
  function lookupLinkedAccountOwner(form, delay = 0) {
    if (!form || form.elements['commerce-id']?.value || !localData?.authRequired || !localData.subscriptionOwnerLookup) return;
    const select = form.elements['commerce-ownerId'];
    if (!select || select.tagName !== 'SELECT') return;
    const product = form.elements['commerce-product']?.value || '';
    let email = form.elements['commerce-email']?.value.trim() || '';
    let xHandle = form.elements['commerce-xHandle']?.value.trim() || '';
    let loginMethod = form.elements['commerce-loginMethod']?.value || '';
    if (product === 'Grok' && email.startsWith('@')) { xHandle = email; email = ''; loginMethod = 'x'; }
    const accountId = form.elements['commerce-accountId']?.value || '';
    const order = { product, email, xHandle, loginMethod, accountId,
      platformAccountId: personalProduct(product)
        ? personalOrderPlatformId(null, form.elements['commerce-personalHistoryId']?.value, accountId) : '',
      customerId: form.elements['commerce-customerId']?.value || '' };
    const prior = subscriptionOwnerLookups.get(form);
    clearTimeout(prior?.timer);
    delete form.dataset.accountOwnerId;
    if ((!email && !xHandle) || (!order.customerId && !order.accountId)) {
      subscriptionOwnerLookups.delete(form);
      return;
    }
    const signature = JSON.stringify(order);
    if (prior?.signature === signature && prior.done && !prior.error) {
      if (prior.ownerId) form.dataset.accountOwnerId = prior.ownerId;
      return;
    }
    const state = { signature, selected: select.value, timer: null, done: false };
    subscriptionOwnerLookups.set(form, state);
    state.timer = setTimeout(async () => {
      try {
        const result = await localData.subscriptionOwnerLookup(order);
        if (!form.isConnected || subscriptionOwnerLookups.get(form) !== state) return;
        if (typeof result.ownerId !== 'string' || typeof result.ownerName !== 'string')
          throw new Error('账号归属响应无效');
        state.ownerId = result.ownerId;
        if (result.ownerId) {
          form.dataset.accountOwnerId = result.ownerId;
          if (select.value === state.selected && !$('#confirm-dialog[open]')) {
            if (![...select.options].some(option => option.value === result.ownerId))
              select.add(new Option(`${result.ownerName} · 账号归属`, result.ownerId));
            select.value = result.ownerId;
            const search = select.closest('.commerce-search-picker')?.querySelector('[data-commerce-picker]');
            if (search) filterPicker(search);
            saveDrafts();
          } else if (select.value !== result.ownerId)
            A.setError('commerce-ownerId', '该账号已有归属人，请重新核对');
        }
      } catch {
        state.error = true;
      } finally {
        state.done = true;
      }
    }, delay);
  }
  async function loadOrderOwners(form, retry = false) {
    const select = form?.querySelector('select#commerce-ownerId, select#commerce-contact-ownerId');
    if (!select || !localData?.authRequired || !localData.orderOwners ||
        (orderOwnerLoads.has(form) && !retry)) return;
    const request = {};
    orderOwnerLoads.set(form, request);
    const trigger = form.querySelector(`#${select.id}-picker`);
    trigger.setAttribute('aria-busy', 'true');
    try {
      const { items } = await localData.orderOwners();
      if (!Array.isArray(items) || items.some(row => typeof row.id !== 'string' || !row.name ||
          !['admin', 'super', 'employee'].includes(row.role))) throw new Error('人员列表格式不正确');
      if (!form.isConnected || orderOwnerLoads.get(form) !== request) return;
      orderOwners = items;
      const selected = select.value;
      select.innerHTML = A.options(orderOwnerChoices(selected), selected);
      const current = select.value;
      const valid = current === currentOperator().id || items.some(row => row.id === current);
      if (!valid) select.selectedOptions[0].disabled = true;
      filterPicker(select.closest('.commerce-search-picker').querySelector('[data-commerce-picker]'));
      A.setError(select.id, valid ? '' : '所选归属人已停用或不存在，请重新选择');
      return true;
    } catch (error) {
      if (form.isConnected && orderOwnerLoads.get(form) === request) {
        orderOwnerLoads.delete(form);
        A.setError(select.id, '人员读取失败，请点击右侧刷新重试；仍可归属当前账号。');
        return false;
      }
    } finally {
      if (orderOwnerLoads.get(form) === request || !orderOwnerLoads.has(form)) trigger.removeAttribute('aria-busy');
    }
  }
  function traceName(row, key) {
    const fallback = typeof row[key] === 'string' && row[key].trim() ? row[key] : '历史未记录';
    const id = key === 'createdBy' && row.taskId ? row.rechargeOwnerId || row.createdById : row[key + 'Id'];
    const name = localData?.operatorLabel?.(id, fallback) || fallback;
    if (key === 'createdBy' && row.taskId && /^自动充值/.test(fallback))
      return name === fallback ? fallback : `自动充值/${name}`;
    return name;
  }
  function traceColumns() {
    return [
      { id: 'createdBy', label: '录入人', render: (row) => E(traceName(row, 'createdBy')) },
      { id: 'createdAt', label: '录入时间', render: (row) => E(row.createdAt || '历史未记录') },
      { id: 'updatedBy', label: '最近修改人', render: (row) => E(traceName(row, 'updatedBy')) },
      { id: 'updatedAt', label: '最近修改时间', render: (row) => E(row.updatedAt || '历史未记录') }
    ];
  }
  function traceProperties(row) {
    return (
      property('录入人', traceName(row, 'createdBy')) +
      A.operatorIdProperty('录入人编号', row.createdById) +
      property('录入时间', row.createdAt || '历史未记录') +
      property('最近修改人', traceName(row, 'updatedBy')) +
      A.operatorIdProperty('最近修改人编号', row.updatedById) +
      property('最近修改时间', row.updatedAt || '历史未记录')
    );
  }
  function customerServices(customerId, source = orders) {
    const services = new Map();
    const at = orderEvaluationTime();
    for (const order of source) {
      if (order.customerId !== customerId) continue;
      const openedAt = parseDate(order.start), expiry = parseDate(order.expiry);
      if (!Number.isFinite(openedAt) || openedAt > at ||
          (automaticOrder(order) && !(expiry > openedAt)) ||
          !hasOpeningEvidence(order, at)) continue;
      const name = `${order.product} · ${order.plan}`;
      const service = services.get(name) || {
        id: `${customerId}:${order.product}:${order.plan}`,
        name,
        count: 0,
        firstOpenedAt: order.start,
        lastOpenedAt: order.start,
        orderNos: []
      };
      service.count++;
      if (openedAt < parseDate(service.firstOpenedAt)) service.firstOpenedAt = order.start;
      if (openedAt > parseDate(service.lastOpenedAt)) service.lastOpenedAt = order.start;
      service.orderNos.push(order.orderNo);
      services.set(name, service);
    }
    return [...services.values()];
  }
  function serviceSummary(customerId, source) {
    return customerServices(customerId, source)
      .map((service) => `${service.name}（${service.count} 次）`)
      .join('、');
  }
  function tenantView() {
    const key = 'commerce-tenant-list';
    if (!S.drafts.has(key)) S.drafts.set(key, { tab: 'active', tenantId: '' });
    return S.drafts.get(key);
  }
  function tenantRenewalCustomers(relatedOrders) {
    const contacts = new Map();
    for (const order of relatedOrders) {
      const contact = customerForOrder(order, order.customerId);
      const channels = orderContactFields.map(([key]) => contact[key]);
      const key = order.customerId || JSON.stringify([contact.name, ...channels]);
      const known = contacts.get(key);
      if (!known) contacts.set(key, contact);
      else for (const [field] of orderContactFields) known[field] ||= contact[field];
    }
    return [...contacts.values()];
  }
  function projectTenantRenewals() {
    const at = orderEvaluationTime();
    const deadline = at + (tenantRenewalWarningHours ?? defaultWarningHours) * 3_600_000;
    const tenantsById = new Map(tenants.map(tenant => [tenant.id, tenant]));
    const ordersById = new Map(orders.map(order => [order.id, order]));
    const groups = new Map(), handled = new Set();
    const cycleKey = (tenantId, orderId, expiry) => JSON.stringify([tenantId, orderId, expiry]);
    const processed = logs.filter(entry => entry.type === tenantRenewalHandledAction && entry.tenantRenewal)
      .map(record => {
        const { orderIds, expiry } = record.tenantRenewal;
        for (const id of orderIds) handled.add(cycleKey(record.entityId, id, expiry));
        const related = orderIds.map(id => ordersById.get(id)).filter(order => order?.tenantId === record.entityId);
        return { id: 'handled-' + encodeURIComponent(record.id), record, tenantId: record.entityId,
          tenant: tenantsById.get(record.entityId), order: related[0], related, expiry,
          contacts: tenantRenewalCustomers(related) };
      });
    for (const row of confirmedRenewalOrders(at)) {
      const { order, expiry } = row;
      const email = subscriptionEmail(order);
      if (!email || !tenantsById.has(order.tenantId) || order.cancelled || order.subscriptionEnded || endedInventoryOrder(order)) continue;
      const key = JSON.stringify([order.tenantId, subscriptionFamily(order), email, order.platformAccountId || '']);
      const prior = groups.get(key);
      if (!prior || expiry > prior.expiry) groups.set(key, { expiry, rows: [row] });
      else if (expiry === prior.expiry) prior.rows.push(row);
    }
    const pending = [];
    const counts = new Map();
    for (const { expiry, rows } of groups.values()) {
      if (expiry > deadline) continue;
      const related = rows.filter(row => row.start <= at).map(row => row.order);
      const order = related[0];
      if (!order || related.some(row => handled.has(cycleKey(order.tenantId, row.id, expiry)))) continue;
      pending.push({ id: 'due-' + encodeURIComponent(order.id), tenantId: order.tenantId,
        tenant: tenantsById.get(order.tenantId), order, related, expiry, expired: expiry <= at,
        contacts: tenantRenewalCustomers(related) });
      counts.set(order.tenantId, (counts.get(order.tenantId) || 0) + 1);
    }
    return { pending, processed, counts };
  }
  function tenantRenewalStatus(row) {
    return row.record ? A.tag('已处理', 'success')
      : A.tag(row.expired ? expiredDuration(row.expiry, orderEvaluationTime()) || '已到期（时间待核对）' : '即将到期',
        row.expired ? 'danger' : 'warning');
  }
  function tenantRenewalActions(row) {
    const attrs = `data-id="${E(row.id)}"`;
    const mark = !row.record && canManageOrders() ? A.textAction('标记已处理',
      'commerce-tenant-renewal-handle', `${attrs} data-expiry="${row.expiry}"`) : '';
    return `<div class="action-links">${A.textAction('详情', 'commerce-tenant-renewal-detail', attrs)}${mark}</div>`;
  }
  function renderTenantRenewalList(projection, view) {
    const processed = view.tab === 'processed';
    const query = String(S.query || '').trim().toLowerCase();
    const rows = projection[view.tab].filter(row => {
      if (view.tenantId && view.tenantId !== row.tenantId) return false;
      return !query || [row.tenant?.name, ...customerChannels.map(([key]) => row.tenant?.[key]),
        orderIdentity(row.order), row.order?.product, row.order?.plan,
        ...row.related.map(order => order.orderNo),
        ...row.contacts.flatMap(contact => [contact.name, ...orderContactFields.map(([key]) => contact[key])])
      ].some(value => String(value || '').toLowerCase().includes(query));
    });
    const columns = [
      { id: 'name', label: '租户', render: row => E(row.tenant?.name || '租户资料已移除') },
      { id: 'phone', label: '租户联系方式', render: row => E(row.tenant?.phone || row.tenant?.wechat || '待补充') },
      { id: 'email', label: '订阅账号', render: row => E(orderIdentity(row.order) || '订单资料已移除') },
      { id: 'plan', label: '订阅套餐', render: row => E(row.order ? `${row.order.product} · ${row.order.plan}` : '—') },
      { id: 'expiry', label: '到期时间', render: row => E(beijingClock.format(row.expiry)) },
      { id: 'customers', label: '关联客户', render: row => E(row.contacts.length > 1
        ? `${row.contacts[0].name}等 ${row.contacts.length} 位` : row.contacts[0]?.name || '待补充') },
      { id: 'customerContact', label: '客户联系方式', render: row => E(
        row.contacts.map(contact => contact.wechat || contact.customerPhone || contact.whatsapp || contact.telegram || contact.qq)
          .find(Boolean) || '待补充') },
      { id: 'status', label: '提醒状态', render: tenantRenewalStatus },
      ...(processed ? [
        { id: 'processedBy', label: '处理人', render: row => E(row.record.actor || '历史未记录') },
        { id: 'processedAt', label: '处理时间', render: row => E(dateInput(row.record.at).replace('T', ' ')) }
      ] : []),
      { id: 'actions', label: '操作', action: true, render: tenantRenewalActions }
    ];
    const tenantIds = new Set(projection[view.tab].map(row => row.tenantId));
    if (view.tenantId) tenantIds.add(view.tenantId);
    const choices = [['', '全部租户'], ...[...tenantIds].map(id => [id, tenantLabel(id)])];
    const tableId = processed ? 'commerce-tenant-renewals-processed' : 'commerce-tenant-renewals-pending';
    const empty = query || view.tenantId
      ? { title: '暂无符合条件的提醒', description: '可调整搜索或租户筛选。' }
      : processed ? { title: '暂无已处理记录', description: '已完成的续费跟进会记录在这里。' }
        : { title: '暂无待处理续费', description: '进入提醒时间且尚未处理的账号会列在这里。' };
    return toolbar('租户、客户或账号', { description: '搜索租户、客户、账号或联系方式',
      filters: `<div class="list-filter-field"><label for="commerce-tenant-renewal-filter">租户</label>${select('tenant-renewal-filter', choices, view.tenantId)}</div>`,
      actions: columnSettingsButton(tableId) }) +
      A.table(columns, A.pageRows(rows, processed ? row => row.record.at : row => row.expiry, processed ? 'desc' : 'asc'),
        '', tableId, empty) + A.pagination(rows.length);
  }
  function renewalContactProperties(record, fields) {
    return fields.map(([key, label]) => {
      const text = record?.[key];
      if (!text) return '';
      return property(label, `${E(text)} ${A.textAction('复制', 'copy-value',
        `data-value="${E(text)}" aria-label="复制${E(label)}"`)}`, true);
    }).join('') || property('联系方式', '待补充');
  }
  function openTenantRenewal(id) {
    const { pending, processed } = projectTenantRenewals();
    const row = [...pending, ...processed].find(entry => entry.id === id);
    if (!row) return A.notify('提醒已更新，请重新选择');
    const channels = customerChannels.map(([key, label]) => [key, key === 'wechat' ? '微信' : label]);
    const customerFields = channels.map(([key, label]) => [key === 'phone' ? 'customerPhone' : key, label]);
    const related = row.related.map(order => A.textAction(order.orderNo || '查看订单',
      'commerce-order-detail', `data-id="${E(order.id)}"`)).join(' ');
    const body = `<section class="form-section" data-protect-drawer-dismiss><h3>订阅与提醒</h3><div class="property-list">${[
      property('订阅账号', orderIdentity(row.order)),
      property('订阅套餐', row.order ? `${row.order.product} · ${row.order.plan}` : ''),
      property('到期时间', beijingClock.format(row.expiry)),
      property('提醒状态', tenantRenewalStatus(row), true),
      property('关联订单', related || '订单资料已移除', true),
      row.record ? property('处理人', row.record.actor) +
        property('处理时间', dateInput(row.record.at).replace('T', ' ')) : ''
    ].join('')}</div></section>
    <section class="form-section"><h3>租户联系方式</h3><div class="property-list">${property(
      '租户', row.tenant?.name || '租户资料已移除')}${renewalContactProperties(row.tenant, channels)}</div></section>
    <section class="form-section"><h3>关联客户联系方式</h3>${row.contacts.length ? row.contacts.map(contact =>
      `<div class="property-list">${property('客户', contact.name)}${renewalContactProperties(contact, customerFields)}</div>`
    ).join('') : A.empty('暂无关联客户资料', '可从关联订单核对。')}</section>`;
    A.openDrawer('租户续费详情', '联系方式来自关联租户、客户资料及本周期订单。处理记录按原提醒周期保留。',
      body, A.button('关闭', 'drawer-close') + (!row.record && canManageOrders()
        ? A.button('标记已处理', 'commerce-tenant-renewal-handle', 'primary', '',
          `data-id="${E(id)}" data-expiry="${row.expiry}"`) : ''), `tenant-renewal-detail:${id}`);
  }
  function markTenantRenewalHandled(node) {
    if (S.route !== tenantRoute || !canManageOrders()) return;
    if (saving) return A.notify('正在保存，请稍候');
    const current = () => projectTenantRenewals().pending.find(row =>
      row.id === node.dataset.id && row.expiry === Number(node.dataset.expiry));
    const row = current();
    if (!row) return A.notify('提醒已更新，请重新核对');
    A.confirmAction('标记已处理',
      `${row.tenant.name} · ${orderIdentity(row.order)}。确认后移入已处理，并记录处理人和时间。`, () => {
        if (S.route !== tenantRoute || !canManageOrders()) return;
        const latest = current();
        if (!latest) return A.notify('提醒已更新，请重新核对');
        persistCommerce(tenantRenewalHandledAction, () => {
          log(tenantRenewalHandledAction, latest.tenantId, '已标记处理本次到期提醒').tenantRenewal =
            { orderIds: latest.related.map(order => order.id), expiry: latest.expiry };
        }, () => {
          if (node.closest('#drawer')) cleanClose();
          A.render();
          A.notify('已移入「已处理」');
        }, [], undefined, node);
      }, '确认已处理');
  }
  function renderContacts(tenant = false) {
    const data = tenant ? tenants : customers,
      noun = tenant ? '租户' : '客户';
    const ordersByCustomer = new Map(), summaries = new Map();
    if (!tenant) for (const order of orders) {
      const related = ordersByCustomer.get(order.customerId);
      if (related) related.push(order);
      else ordersByCustomer.set(order.customerId, [order]);
    }
    const servicesFor = id => {
      if (!summaries.has(id)) summaries.set(id, serviceSummary(id, ordersByCustomer.get(id) || []));
      return summaries.get(id);
    };
    const query = String(S.query || '')
      .trim()
      .toLocaleLowerCase();
    const view = tenant ? tenantView() : null;
    const mode = tenant ? view.tab : moduleState.customerMode;
    const reminders = tenant ? projectTenantRenewals() : null;
    const states = [['active', '使用中', data.filter(row => row.active === true).length],
      ['inactive', '已停用', data.filter(row => row.active === false).length]];
    if (tenant) states.push(['pending', '待处理', reminders.pending.length], ['processed', '已处理', reminders.processed.length]);
    const listTabs = tabs(states, mode, 'commerce-contact-tab', tenant ? 'aria-label="租户数据分类"' : '');
    const renewalSettings = tenant && canManageOrders() ? A.button(
      `提醒设置 · 提前 ${formatRenewalWarning(tenantRenewalWarningHours ?? defaultWarningHours)}`,
      'commerce-tenant-renewal-settings', '', 'settings', 'aria-label="租户续费提醒设置"') : '';
    if (tenant && (mode === 'pending' || mode === 'processed')) return A.header('租户数据',
      '按已确认的订阅周期查看租户待处理续费和处理记录。到期时间使用北京时间。',
      renewalSettings) + `<section class="panel">${listTabs}${renderTenantRenewalList(reminders, view)}</section>`;
    const subscriptionCounts = new Map();
    if (tenant) for (const order of currentSubscriptions())
      subscriptionCounts.set(order.tenantId, (subscriptionCounts.get(order.tenantId) || 0) + 1);
    const rows = data.filter(
      (row) =>
        row.active === (mode === 'active') &&
        (!query ||
          [
            row.name,
            row.phone,
            row.wechat,
            row.qq,
            row.whatsapp,
            row.telegram,
            row.owner,
            row.source,
            row.notes,
            ...(row.tags || []),
            tenant ? '' : servicesFor(row.id),
            traceName(row, 'createdBy'),
            traceName(row, 'updatedBy')
          ]
            .join(' ')
            .toLocaleLowerCase()
            .includes(query))
    );
    const displayRows = rows.map((row) => ({
      ...row,
      services: tenant ? '' : servicesFor(row.id)
    }));
    const columns = [
      { id: 'name', label: `${noun}姓名` },
      { id: 'phone', label: '联系电话' },
      ...(tenant
        ? [
            { id: 'owner', label: '归属人' },
            {
              id: 'accounts',
              label: '关联账号',
              render: (row) =>
                String(subscriptionCounts.get(row.id) || 0)
            },
            ...(localData && canManageOrders() ? [{
              id: 'tenantCards', label: '银行卡', mobileSummary: true,
              render: row => A.textAction('银行卡记录', 'commerce-tenant-cards', `data-id="${E(row.id)}"`)
            }] : []),
            {
              id: 'renewals',
              label: '待续费',
              render: (row) => reminders.counts.has(row.id) ? A.textAction(`${reminders.counts.get(row.id)} 个待处理`,
                'commerce-tenant-renewal-filter-open', `data-id="${E(row.id)}"`) : '—'
            }
          ]
        : [
            {
              id: 'wechat',
              label: '客户微信',
              render: (row) => {
                const wechat = String(row.wechat ?? '');
                if (!wechat.trim()) return '—';
                const value = E(wechat);
                const copy = A.button('复制', 'copy-value', 'compact', '',
                  `data-value="${value}" aria-label="复制微信号"`);
                return `<div class="table-copyable-cell"><span class="table-copyable-text" title="${value}">${value}</span>${copy}</div>`;
              }
            },
            { id: 'qq', label: 'QQ' },
            { id: 'whatsapp', label: 'WhatsApp' },
            { id: 'telegram', label: 'Telegram' },
            { id: 'source', label: '来源渠道' },
            {
              id: 'tags',
              label: '客户标签',
              long: true,
              render: (row) => E((row.tags || []).join('、') || '—')
            },
            {
              id: 'services',
              label: '历史开通业务',
              render: row => A.textAction('查看历史业务', 'commerce-contact-services', `data-id="${E(row.id)}"`)
            }
          ]),
      { id: 'linkedOrders', label: '关联订单', render: row => A.textAction('查看关联订单',
        'commerce-contact-orders', `data-id="${E(row.id)}" data-kind="${tenant ? 'tenant' : 'customer'}"`) },
      ...traceColumns(),
      { id: 'notes', label: '备注', long: true },
      {
        id: 'actions',
        label: '操作',
        action: true,
        render: (row) =>
          `<div class="action-links">${A.textAction('详情', 'commerce-contact-detail', `data-id="${row.id}" data-kind="${tenant ? 'tenant' : 'customer'}"`)}${A.textAction('编辑', 'commerce-contact-edit', `data-id="${row.id}" data-kind="${tenant ? 'tenant' : 'customer'}"`)}${tenant && localData && canManageOrders()
            ? A.textAction('更多操作', 'commerce-tenant-more', `data-id="${E(row.id)}"`)
            : A.textAction(row.active ? '停用' : '恢复', 'commerce-contact-disable', `data-id="${row.id}" data-kind="${tenant ? 'tenant' : 'customer'}"`, 'secondary')}</div>`
      }
    ];
    return (
      A.header(
        `${noun}数据`,
        tenant
          ? '查看租户关联账号、续费提醒和逐项付租记录；归属人与资料录入人分别记录。'
          : '客户标签独立维护；历史业务按客户编号关联订单汇总，录入人与最近修改人自动记录。',
        (tenant ? renewalSettings : '') + A.button(
          `新增${noun}`,
          'commerce-contact-add',
          'primary',
          'plus',
          `data-kind="${tenant ? 'tenant' : 'customer'}"`
        )
      ) +
      `<section class="panel">${listTabs}${toolbar(`${noun}、联系方式或标签`, { description: `搜索${noun}、联系方式、标签、历史业务或录入人`, actions: columnSettingsButton(`commerce-${tenant ? 'tenants' : 'customers'}`) })}${tableList(columns, displayRows, `commerce-${tenant ? 'tenants' : 'customers'}`, '', row => row.createdAt)}</section>`
    );
  }
  function customerSourceOptions(selected) {
    const configured = A.modules.operations?.getCustomerSources?.() ??
      ['微信', 'WhatsApp', 'Telegram', '网站', '客户推荐', '其他'];
    const preferred = ['咸鱼', '闲鱼'].find(source => configured.includes(source));
    const available = preferred ? configured : [...configured, '咸鱼'];
    const value = selected ?? preferred ?? '咸鱼';
    const choices = [['', '请选择来源'], ...available];
    if (value && !available.includes(value)) choices.push([value, `${value}（已移出选项）`]);
    return { choices, value };
  }
  function customerTagPicker(selected, previous, open = false, { id = 'commerce-tags', name = 'commerce-tags' } = {}) {
    const configured = A.modules.operations?.getCustomerTags?.() || [];
    const options = [...new Set([...configured, ...previous, ...selected])];
    const choices = options.map((tag) =>
      `<label class="customer-tag-choice"><input type="checkbox" value="${E(tag)}" data-customer-tag${selected.includes(tag) ? ' checked' : ''} /><span>${E(tag)}</span>${configured.includes(tag) ? '' : '<small>历史标签</small>'}</label>`
    ).join('');
    return `<details class="customer-tag-picker" data-customer-tag-picker data-dismiss-outside${open ? ' open' : ''}>
      <summary id="${E(id)}" aria-label="客户标签"><span data-customer-tag-summary>${E(selected.join('、') || '请选择标签（可多选）')}</span>${A.icon('chevron')}</summary>
      <div class="customer-tag-options" role="group" aria-label="客户标签选项">
        ${choices || '<p>暂无可选标签，可由管理员在“系统设置 → 下拉设置 → 标签设置”中添加。</p>'}
      </div>
      <input type="hidden" name="${E(name)}" value="${E(JSON.stringify(selected))}" />
    </details>`;
  }
  function refreshCustomerTagOptions() {
    const source = $('#commerce-contact-source');
    if (source) {
      const useDefault = source.dataset.defaultSource === source.value;
      const { choices, value } = customerSourceOptions(useDefault ? undefined : source.value);
      source.innerHTML = A.options(choices, value);
      if (useDefault) source.dataset.defaultSource = value;
    }
    const inlineForm = $('#main .order-customer-fields')?.closest('form');
    if (inlineForm) {
      const source = inlineForm.elements['commerce-customerSource'];
      source.innerHTML = A.options(customerSourceOptions(source.value).choices, source.value);
      const tags = inlineForm.elements['order-customer-tags'];
      const picker = tags.closest('[data-customer-tag-picker]');
      const prior = customers.find(row => row.id === inlineForm.elements['commerce-customerId'].value);
      const focus = picker.contains(document.activeElement);
      picker.outerHTML = orderTagsControl(A.readOptionList(tags.value), prior?.tags || [], picker.open);
      if (focus) inlineForm.querySelector('#commerce-orderTags').focus();
    }
    const picker = $('#commerce-contact-form [data-customer-tag-picker]');
    if (!picker) return;
    const form = picker.closest('form');
    const previous = customers.find((row) => row.id === form.elements['commerce-id'].value)?.tags || [];
    const selected = A.readOptionList(form.elements['commerce-tags'].value);
    const focused = picker.contains(document.activeElement);
    picker.outerHTML = customerTagPicker(selected, previous, picker.open, { id: 'commerce-contact-tags' });
    if (focused) form.querySelector('#commerce-contact-tags')?.focus();
  }
  function customerProfileFields(renderInput, { source = '', tags = '', notes = '', employee = false } = {}) {
    const basic = renderInput('客户姓名', 'name', 'maxlength="80" required', true) + source + tags;
    const channels = customerChannels.filter(([key]) => !employee || key === 'wechat')
      .map(([key, label]) => renderInput(label, key, 'maxlength="60"',
        false, ['phone', 'whatsapp'].includes(key) ? '可留空。填写时请带国际区号，例如 +60。' : '')).join('');
    const prefix = employee ? 'staff-customer' : 'commerce';
    return section('01', '基本资料', basic, '', false, prefix + '-section') +
      section('02', '联系方式', channels + notes, '联系方式选填，可先登记直接在网站下单的客户。',
        false, prefix + '-customer-section');
  }
  function contactForm(tenant = false, id = '', quick = false, standalone = false) {
    const data = tenant ? tenants : customers,
      row = data.find((entry) => entry.id === id);
    const key = quick
      ? tenant ? 'commerce-contact:tenant:new:' + JSON.stringify([quickReturn.key, quickReturn.target])
        : `commerce-contact:customer:new:${quickReturn.key}`
      : `commerce-contact:${tenant ? 'tenant' : 'customer'}:${id || 'new'}`;
    const draft = S.drafts.get(key) || {},
      v = (name) => draft[`commerce-${name}`] ?? row?.[name] ?? '';
    // An order and its quick-add drawer coexist; only the submitted field names may match.
    const contactField = (label, name, control, required = false, help = '', span = '') =>
      field(
        label,
        `contact-${name}`,
        control.replace(`id="commerce-${name}"`, `id="commerce-contact-${name}"`),
        required,
        help,
        span
      );
    const contactInput = (name, attrs = '') => input(name, v(name), attrs);
    const renderInput = (label, name, attrs, required, help) =>
      contactField(label, name, contactInput(name, attrs), required, help);
    const savedSource = draft['commerce-source'] ?? (row ? row.source ?? '' : undefined);
    const sourceOptions = tenant ? null : customerSourceOptions(savedSource);
    const source = tenant
      ? orderOwnerField(v, row, true)
      : contactField(
          '来源渠道',
          'source',
          select('source', sourceOptions.choices, sourceOptions.value,
            savedSource === undefined ? `data-default-source="${E(sourceOptions.value)}"` : '')
        );
    const notes = contactField(
      '备注',
      'notes',
      `<textarea id="commerce-notes" name="commerce-notes" rows="2">${E(v('notes'))}</textarea>`,
      false,
      '',
      'commerce-span-all'
    );
    const initialCardCount = Math.min(99, Math.max(0, Number(draft['commerce-initial-card-count']) || 0));
    const cardFields = tenant && !row ? `<section class="form-section" aria-label="银行卡">
      <div class="section-heading section-heading--actions">
        <div class="section-title-row"><h3>银行卡</h3>${A.titleInfo('银行卡', '可随租户一起登记，最多 99 张。空白行会跳过，保存后可在租户银行卡管理中维护。', 'tenant-initial-card-help')}</div>
        <div class="page-actions">${A.button('新增银行卡', 'commerce-initial-card-add', '', 'plus', initialCardCount >= 99 ? 'disabled' : '')}</div>
      </div>
      <input type="hidden" name="commerce-initial-card-count" value="${initialCardCount}" />
      <div class="guide-list tenant-initial-card-list">${Array.from({ length: initialCardCount }, (_, index) => {
        const prefix = `initial-card-${index}`;
        const labelId = `${prefix}-label`, numberId = `${prefix}-number`;
        const cardLabel = field(`银行卡 ${index + 1} 名称`, labelId,
          input(labelId, draft[`commerce-${labelId}`] || '', 'maxlength="80"'));
        const cardNumber = field('银行卡号', numberId,
          tenantCardInput(numberId, { value: draft[`commerce-${numberId}`] || '', draft: true }));
        const remove = A.button('删除', 'commerce-initial-card-remove', 'danger', '',
          `data-index="${index}" aria-label="删除第 ${index + 1} 张银行卡"`);
        return `<div class="guide-item commerce-field-grid tenant-initial-card-row">${cardLabel}${cardNumber}${remove}</div>`;
      }).join('')}</div>
    </section>` : '';
    const details = tenant
      ? `<div class="commerce-field-grid">${renderInput('租户姓名', 'name', 'maxlength="80" required', true)}${renderInput('联系电话', 'phone', 'maxlength="60"')}${source}${notes}</div>${cardFields}<p class="footnote">录入人和修改人自动记录。</p>`
      : customerProfileFields(renderInput, { source, notes, tags: contactField('客户标签', 'tags',
          customerTagPicker(A.readOptionList(draft['commerce-tags'] ?? row?.tags ?? []), row?.tags || [])) });
    const body = `<form id="commerce-contact-form" data-commerce-draft="${E(key)}" novalidate><input type="hidden" name="commerce-id" value="${E(id)}" /><input type="hidden" name="commerce-kind" value="${tenant ? 'tenant' : 'customer'}" /><input type="hidden" name="commerce-version" value="${E(draft['commerce-version'] || row?.version || '')}" /><input type="hidden" name="commerce-quick" value="${quick ? 'yes' : ''}" />${details}</form>`;
    const cancel = standalone
      ? tenant
        ? routeButton('返回租户数据', 'customers/tenants')
        : routeButton('返回客户数据', 'customers/list')
      : A.button('取消', 'drawer-close');
    const footer = `${cancel}<button type="submit" form="commerce-contact-form" class="button primary">核对并保存</button>`;
    if (standalone) {
      return entryWorkspace(`<section class="panel form-panel">${body}<div class="form-footer">${footer}</div></section>`, tenant ? 'tenant' : 'customer');
    }
    A.openDrawer(
      `${row ? '编辑' : '新增'}${tenant ? '租户' : '客户'}`,
      tenant
        ? '保存前确认资料。关闭保留当前草稿，关联记录使用稳定编号。'
        : '关闭保留当前草稿。录入人和修改人自动记录，关联订单和历史开通业务可从列表直接打开。',
      body,
      footer,
      key
    );
    if (tenant) void loadOrderOwners($('#commerce-contact-form', $('#drawer') || document));
    return '';
  }
  function contactRecordActions(id, tenant = false) {
    return A.textAction('关联订单', 'commerce-contact-orders', `data-id="${E(id)}" data-kind="${tenant ? 'tenant' : 'customer'}"`) +
      (tenant ? '' : A.textAction('历史开通业务', 'commerce-contact-services', `data-id="${E(id)}"`));
  }
  function contactRecords(id, tenant, services = false) {
    const contact = (tenant ? tenants : customers).find(row => row.id === id);
    if (!contact || (tenant && services)) return;
    const title = services ? '历史开通业务' : '关联订单';
    const rows = services ? customerServices(id) : orders.filter(row => tenant ? row.tenantId === id : row.customerId === id)
      .sort((a, b) => (parseDate(b.createdAt) || 0) - (parseDate(a.createdAt) || 0) || String(b.id).localeCompare(String(a.id)));
    const columns = services ? [
      { id: 'name', label: '开通业务', long: true },
      { id: 'count', label: '开通次数' },
      { id: 'firstOpenedAt', label: '首次开通', render: row => E(row.firstOpenedAt.replace('T', ' ')) },
      { id: 'lastOpenedAt', label: '最近开通', render: row => E(row.lastOpenedAt.replace('T', ' ')) },
      { id: 'orderNos', label: '来源订单', long: true, render: row => E(row.orderNos.join('、')) }
    ] : [
      { id: 'orderNo', label: '订单编号' },
      { id: 'email', label: '订阅账号', long: true, render: row => E(orderIdentity(row) || '—') },
      { id: 'plan', label: '订阅套餐', render: row => E([row.product, row.plan].filter(Boolean).join(' · ')) },
      { id: 'businessType', label: '业务类型' },
      { id: 'start', label: '开通时间' },
      { id: 'expiry', label: '到期时间' },
      { id: 'accountStatus', label: '账号状态', render: row => E(accountStatus(row)) },
      { id: 'notes', label: '备注', long: true },
      { id: 'actions', label: '操作', action: true, render: row => A.textAction('查看订单',
        'commerce-order-detail', `data-id="${E(row.id)}"`) }
    ];
    const key = `commerce-contact-records:${tenant ? 'tenant' : 'customer'}:${id}:${services ? 'services' : 'orders'}`;
    const pagination = window.IDPagination;
    const view = S.drafts.get(key) || { page: 1, pageSize: pagination.defaultPageSize };
    S.drafts.set(key, view);
    const content = () => {
      view.page = Math.min(view.page, Math.max(1, Math.ceil(rows.length / view.pageSize)));
      return A.table(columns, rows.slice((view.page - 1) * view.pageSize, view.page * view.pageSize), '',
        services ? 'commerce-contact-services' : 'commerce-contact-orders', {
          title: services ? '暂无已核实开通的业务' : '暂无关联订单',
          description: services ? '仅统计有实际开通证据的关联订单，待核对记录可在关联订单中查看。' : '订单按客户或租户编号关联。'
        }) + pagination.render({ id: 'commerce-contact-records', ...view, total: rows.length });
    };
    A.openDrawer(`${contact.name} · ${title}`, services
      ? '按客户编号汇总有实际开通证据的订单；开通次数与首末时间来自原始记录。'
      : '按资料编号查看当前权限内的关联订单，点击查看订单可打开完整资料。',
      `<section class="panel contact-record-table" data-contact-records>${content()}</section>`,
      A.button('关闭', 'drawer-close'), '', { kind: 'commerce-contact-records' });
    const region = $('#drawer [data-contact-records]');
    region?.addEventListener('id-pagination-change', event => {
      if (event.detail.id !== 'commerce-contact-records') return;
      event.stopPropagation();
      Object.assign(view, { page: event.detail.page, pageSize: event.detail.pageSize });
      region.innerHTML = content();
    });
  }
  function contactDetail(id, tenant) {
    const row = (tenant ? tenants : customers).find((entry) => entry.id === id);
    if (!row) return;
    const rent = rentBatches
      .flatMap((batch) => batch.items.map((item) => ({ ...item, batchNo: batch.id })))
      .filter((item) => item.tenantId === id);
    const contacts = tenant ? contactProperty('联系电话', 'phone', row.phone) + property('归属人', row.owner)
      : customerChannels.map(([key, label]) =>
        contactProperty(key === 'wechat' ? '微信' : label, key, row[key])).join('') +
        property('来源渠道', row.source) + property('客户标签', (row.tags || []).join('、'));
    A.openDrawer(
      `${tenant ? '租户' : '客户'}详情`,
      '',
      `<div class="property-list">${property('姓名', row.name)}${contacts}${traceProperties(row)}${property('备注', row.notes)}</div>${
        tenant
          ? panelTitle('付租记录') +
            (rent.length
              ? A.table(
                  [
                    { id: 'batchNo', label: '付租批次' },
                    { id: 'email', label: '账号' },
                    { id: 'period', label: '租赁期间' },
                    { id: 'status', label: '状态' }
                  ],
                  rent,
                  '',
                  'commerce-contact-rents'
                )
              : A.empty('暂无付租记录', '已有付租明细会显示在这里。新续费请从「续费管理」送财务。'))
          : ''
      }${tenant ? tenantTransferHistory(row.ownerTransfers || []) : ''}${panelTitle('操作记录')}${timeline(row.id)}`,
      (tenant && localData && canManageOrders() ? A.button('银行卡记录', 'commerce-tenant-cards', '', '', `data-id="${E(row.id)}"`) +
        A.button('转交归属', 'commerce-tenant-owner-transfer', '', '', `data-id="${E(row.id)}"`) : '') +
        (!tenant && canManageOrders() ? A.button('订阅历史', 'commerce-loss-history', '', '', `data-id="${E(row.id)}"`) : '') +
        A.button('关闭', 'drawer-close')
    );
  }

  function tenantTransferHistory(history) {
    return panelTitle('归属转交记录', '按转交时的人员姓名保存历史快照，历史订单归属保持原值。') +
      (history.length ? A.table([
        { id: 'at', label: '转交时间', render: row => E(dateInput(row.at).replace('T', ' ')) },
        { id: 'fromOwner', label: '原归属人', render: row => E(row.fromOwner || '历史未记录') },
        { id: 'toOwner', label: '新归属人' }, { id: 'actor', label: '操作人' },
        { id: 'reason', label: '转交原因', long: true }
      ], [...history].reverse(), '', 'commerce-tenant-owner-history') : A.empty('暂无归属转交记录', '历史姓名不会自动匹配员工编号。'));
  }
  let tenantTransferLoad;
  async function openTenantOwnerTransfer(id, reload = false) {
    if (!localData || !canManageOrders()) return;
    const active = $('#drawer[open] #commerce-tenant-owner-form');
    if (active?.elements['commerce-transfer-attempt']?.value) {
      A.notify('请先核对上次转交结果，再读取最新资料'); return;
    }
    saveDrafts();
    const route = S.route, context = S.drawerContext, actorId = currentOperator().id;
    const request = {}; tenantTransferLoad = request;
    try {
      const snapshot = await localData.tenantOwnerTransfer(id);
      if (tenantTransferLoad !== request || S.route !== route || S.drawerContext !== context || currentOperator().id !== actorId) return;
      const key = `commerce-tenant-transfer:${id}`, draft = { ...S.drafts.get(key) };
      if (reload || !draft['commerce-transfer-operation']) {
        Object.assign(draft, { 'commerce-transfer-operation': uid('tenant-transfer'),
          'commerce-transfer-version': String(snapshot.version),
          'commerce-transfer-base': JSON.stringify(snapshot.tenant), 'commerce-transfer-attempt': '' });
        S.drafts.set(key, draft);
      }
      const base = JSON.parse(draft['commerce-transfer-base']);
      const stale = Number(draft['commerce-transfer-version']) !== snapshot.version || base.version !== snapshot.tenant.version;
      const hidden = input('transfer-id', id, 'type="hidden"') +
        ['operation', 'version', 'base', 'attempt'].map(name => input('transfer-' + name, draft['commerce-transfer-' + name] || '', 'type="hidden"')).join('');
      A.openDrawer('转交租户归属', '仅调整租户资料负责人，历史订单、银行卡及付租对象保持原值。',
        `<form id="commerce-tenant-owner-form" data-commerce-draft="${E(key)}" novalidate>${hidden}<div class="commerce-field-grid">${
          field('租户姓名', 'transfer-name', `<input id="commerce-transfer-name" value="${E(snapshot.tenant.name)}" readonly />`)}${
          field('当前归属', 'transfer-current', `<input id="commerce-transfer-current" value="${E(base.owner || '历史未记录')}" readonly />`)}${
          orderOwnerField(name => draft['commerce-' + name] || '', null, true, '新归属人')}${
          field('转交原因', 'transfer-reason', `<textarea id="commerce-transfer-reason" name="commerce-transfer-reason" rows="3" maxlength="500">${E(draft['commerce-transfer-reason'] || '')}</textarea>`, true, '', 'commerce-span-all')
        }</div><p id="commerce-transfer-status" class="footnote" role="status">${draft['commerce-transfer-attempt']
          ? '上次转交结果待核对，继续将核对原操作，不会重复转交。' : stale ? '资料已变化，输入已保留；请读取最新归属后再确认。' : '新归属人须为启用的系统员工，录入人和历史订单归属保持。'}</p></form>${tenantTransferHistory(snapshot.history)}`,
        A.button('取消', 'drawer-close') + A.button('读取最新', 'commerce-tenant-owner-reload', '', '', `data-id="${E(id)}"`) +
        `<button type="submit" form="commerce-tenant-owner-form" class="button primary">${draft['commerce-transfer-attempt'] ? '核对上次转交' : '确认转交'}</button>`, key);
      const form = $('#commerce-tenant-owner-form');
      if (draft['commerce-transfer-attempt']) lockTenantTransfer(form, true);
      else void loadOrderOwners(form);
      S.drafts.set(key, readCommerceDraft(form));
    } catch (error) {
      if (tenantTransferLoad === request && S.route === route && S.drawerContext === context && currentOperator().id === actorId)
        A.notify(error.message || '无法读取租户归属，请重试');
    }
  }
  function lockTenantTransfer(form, locked) {
    const select = form.querySelector('#commerce-contact-ownerId');
    select.disabled = locked;
    form.querySelector('#commerce-contact-ownerId-picker').disabled = locked;
    form.querySelector('#commerce-transfer-reason').readOnly = locked;
    let mirror = form.querySelector('[data-transfer-owner-mirror]');
    if (locked) {
      if (!mirror) {
        mirror = document.createElement('input'); mirror.type = 'hidden';
        mirror.name = 'commerce-ownerId'; mirror.dataset.transferOwnerMirror = ''; form.append(mirror);
      }
      mirror.value = select.value;
    } else mirror?.remove();
  }
  async function saveTenantOwnerTransfer(form, confirmed = '') {
    if (!canManageOrders() || form.getAttribute('aria-busy') === 'true' || saving) return;
    const raw = readCommerceDraft(form), key = form.dataset.commerceDraft;
    const actorId = currentOperator().id, route = S.route, context = S.drawerContext;
    let command;
    if (raw['commerce-transfer-attempt']) command = JSON.parse(raw['commerce-transfer-attempt']);
    else {
      const base = JSON.parse(raw['commerce-transfer-base']);
      const ownerId = value(raw, 'ownerId'), reason = value(raw, 'transfer-reason');
      const ownerError = !ownerId || !orderOwners.some(row => row.id === ownerId) ? '请选择启用的系统员工'
        : ownerId === base.ownerId ? '新归属人与当前相同，无需转交' : '';
      A.setError('commerce-contact-ownerId', ownerError);
      A.setError('commerce-transfer-reason', !reason || reason.length > 500 ? '请填写转交原因，最多 500 字' : '');
      if (ownerError || !reason || reason.length > 500) return;
      command = { tenantId: value(raw, 'transfer-id'), ownerId, reason,
        operationId: value(raw, 'transfer-operation'), version: Number(raw['commerce-transfer-version']), tenantVersion: base.version };
    }
    const submitted = JSON.stringify(raw);
    if (!confirmed) {
      const label = orderOwners.find(row => row.id === command.ownerId)?.name || '原操作所选员工';
      A.confirmAction(raw['commerce-transfer-attempt'] ? '核对上次转交' : '确认转交租户归属',
        `新归属人：${label}。历史订单归属保持原值；实际操作人单独记录。`, () => {
          if (form.isConnected && S.route === route && S.drawerContext === context && currentOperator().id === actorId &&
              JSON.stringify(readCommerceDraft(form)) === submitted) void saveTenantOwnerTransfer(form, submitted);
          else A.notify('输入或登录身份已变化，请重新核对');
        });
      return;
    }
    const attempt = JSON.stringify(command);
    form.elements['commerce-transfer-attempt'].value = attempt;
    saveDrafts(); lockTenantTransfer(form, true);
    form.setAttribute('aria-busy', 'true'); saving = true;
    const feedback = A.beginActionFeedback?.(document.querySelector('button[form="commerce-tenant-owner-form"][type="submit"]'), '正在核对并保存转交…');
    try {
      const result = await localData.transferTenantOwner(command);
      if (result.receipt?.id !== command.operationId || !result.data?.tenants || !Number.isInteger(result.version))
        throw new Error('尚未确认转交结果，请核对原操作');
      if (currentOperator().id !== actorId) return;
      acceptLocalCommerce(result);
      const unchanged = form.isConnected && S.route === route && S.drawerContext === context && form.elements['commerce-transfer-attempt'].value === attempt;
      if (unchanged) { cleanClose(key); A.render(); }
      else {
        saveDrafts();
        if (S.drafts.get(key)?.['commerce-transfer-attempt'] === attempt) S.drafts.delete(key);
        if (matches(S.route) && !$('#main form[data-commerce-draft]')) A.render();
      }
      A.notify(result.replayed ? '上次转交结果已核对，请以当前租户归属为准' : '租户归属已转交，历史订单归属保持');
    } catch (error) {
      if (currentOperator().id !== actorId) return;
      if (form.isConnected) {
        if ([400, 403, 404, 409].includes(error.status)) {
          form.elements['commerce-transfer-attempt'].value = ''; lockTenantTransfer(form, false);
          $('#commerce-transfer-status', form).textContent = error.message + '。输入已保留，请读取最新资料后核对。';
        } else $('#commerce-transfer-status', form).textContent = '转交结果待核对，请继续核对原操作；不会重复转交。';
        const button = document.querySelector('button[form="commerce-tenant-owner-form"][type="submit"]');
        if (button) button.textContent = form.elements['commerce-transfer-attempt'].value ? '核对上次转交' : '确认转交';
        saveDrafts();
      }
      A.notify(error.message || '转交尚未确认，输入已保留');
    } finally { form.removeAttribute('aria-busy'); saving = false; feedback?.finish(); }
  }

  function orderDefault(product = 'Claude Max') {
    const start = dateInput(now());
    return {
      product,
      plan: productPlans[product]?.[0] || 'Plus',
      customerId: '',
      email: '',
      accountId: '',
      accountSource: '客户自有',
      businessType: '续费',
      payment: '银行卡',
      paymentId: '',
      cardId: '',
      appleIdId: '',
      paidAmount: '',
      paidCurrency: product === 'GPT' ? 'PHP' : 'MYR',
      saleAmount: '',
      saleCurrency: 'CNY',
      start,
      expiry: A.addCalendarMonth(start),
      tenantId: '',
      owner: '',
      ownerPhone: '',
      verifier: '',
      verifierPhone: '',
      kyc: '未认证',
      phone: '',
      notes: '',
      costBasis: 'standard',
      actualCostAmount: '',
      actualCostCurrency: 'CNY',
      emailCostAmount: '0',
      emailCostCurrency: 'CNY',
      claudeRenewalId: '',
      paidConfirmed: false,
      receiptConfirmed: false,
      costConfirmed: false,
      includeIssueFee: false,
      balanceReversalConfirmed: false,
      version: 1,
      ...(personalProduct(product) && {
        entitlementStatus: 'pending', loginMethod: product === 'Gemini' ? 'google' : 'email',
        xHandle: '', xLinkState: 'unknown', previousAutoRenew: 'unknown'
      })
    };
  }
  function inventoryRenewalIssue(email, customerId, product) {
    const summary = A.modules.inventory?.accountSummaryForEmail?.(email, product);
    if (!summary?.systemOwned || !customerId || (summary.customerId !== customerId &&
        !summary.orders?.some(row => row.customerId === customerId))) return '';
    if (summary.disposition === 'retired') return '账号已停止复用，不能直接续费';
    if (['recovered', 'new'].includes(summary.disposition)) return '账号已回收或尚未分配，请通过成品交付重新分配后再续费';
    if (summary.currentCustomers.length !== 1 || !summary.customerId) return '账号当前客户归属待核对';
    return summary.customerId !== customerId ? '账号当前由其他客户使用，请选择正确账号' : '';
  }
  function endedInventoryOrder(order) {
    const inventory = A.modules.inventory;
    const summary = personalProduct(order.product) ? inventory?.accountSummary?.(order.accountId)
      : inventory?.accountSummaryForEmail?.(order.email, order.product);
    return summary?.orders?.some(row => row.id === order.id && row.released) || false;
  }
  function customerEmailChoices(customerId, product) {
    if (!customerId) return [['', '直接填写新邮箱']];
    const products = product === 'GPT' ? ['GPT']
      : ['Claude Pro', 'Claude Max'].includes(product) ? ['Claude Pro', 'Claude Max'] : [];
    const usedAt = row => parseDate(row.start) || parseDate(row.createdAt) || 0;
    const history = orders.filter(row => row.customerId === customerId && products.includes(row.product) && !row.cancelled &&
      /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(row.email || '').trim()))
      .sort((a, b) => usedAt(b) - usedAt(a));
    const unique = new Map();
    for (const row of history) {
      const email = row.email.trim();
      const key = email.toLowerCase();
      if (!unique.has(key)) unique.set(key, [email,
        [email, row.product, (dateInput(row.start) || dateInput(row.createdAt)).slice(0, 10), inventoryRenewalIssue(email, customerId, product || row.product)].filter(Boolean).join(' · ')]);
    }
    return [['', '直接填写新邮箱'], ...unique.values()];
  }
  function personalHistoryChoices(customerId, product) {
    return [['', '直接填写新账号'], ...orders.filter(row => customerId && row.customerId === customerId &&
      row.product === product && !row.cancelled && !row.subscriptionEnded &&
      row.entitlementStatus === 'active' && orderIdentity(row))
      .sort((a, b) => (parseDate(b.start) || parseDate(b.createdAt) || 0) -
        (parseDate(a.start) || parseDate(a.createdAt) || 0))
      .map(row => [row.id, [orderIdentity(row), row.plan, row.orderNo].filter(Boolean).join(' · ')])];
  }
  function personalStockChoices(product, existing, selected = '') {
    const choices = [['', '选择本产品的可用账号'], ...availableStock(product, existing?.id)
      .map(row => [row.id, `${personalTarget(row)} · ${row.inventoryState === 'claimed' ? '本人已提取' : '库存可用'} · ${row.id}`])];
    if (selected && !choices.some(([id]) => id === selected))
      choices.push([selected, existing?.accountId === selected ? orderIdentity(existing) : '原所选账号待核对']);
    return choices;
  }
  function personalOrderPlatformId(existing, historyId, accountId) {
    if (existing) return existing.platformAccountId || '';
    return (historyId && orders.find(row => row.id === historyId)?.platformAccountId) ||
      (accountId && A.modules.inventory?.getAsset?.(accountId)?.platformAccountId) || '';
  }
  // Customer account fields must not suggest the operator's saved browser identity.
  // Chromium can ignore autocomplete="off" for email/address fields.
  const orderAccountAutocomplete = 'autocomplete="new-password"';
  function personalIdentityFields(v, existing, stock) {
    const product = v('product'), grok = product === 'Grok';
    const selected = v(stock ? 'accountId' : 'personalHistoryId');
    const choices = stock ? personalStockChoices(product, existing, selected) : personalHistoryChoices(v('customerId'), product);
    const label = grok ? '账号' : '邮箱';
    return input('accountId', v('accountId'), 'type="hidden"') +
      input('personalHistoryId', v('personalHistoryId'), 'type="hidden"') +
      '<div class="commerce-span-all order-account-fields">' +
      field('邮箱账号', 'email', searchableSelect('emailHistory', stock ? '可用账号' : `客户历史${label}`,
        choices, selected, '', input('email', v('email') || v('xHandle'),
          `${orderAccountAutocomplete} placeholder="${grok ? '选填邮箱或 X @账号' : '选填订单邮箱'}"`)),
        false, '可选择已有账号，也可输入已知账号。') +
      orderOwnerField(v, existing) + '</div>' +
      (grok ? input('loginMethod', v('loginMethod'), 'type="hidden"') +
        input('xHandle', v('xHandle'), 'type="hidden"') +
        input('xLinkState', v('xLinkState'), 'type="hidden"')
        : input('loginMethod', 'google', 'type="hidden"'));
  }
  function orderCustomerChoices(customerId = '') {
    return [['', '选择客户'], ...customers.filter(row => row.active !== false || row.id === customerId)
      .map(row => [row.id, [row.name, ...customerChannels.map(([key]) => row[key]).filter(Boolean)].join(' · ')])];
  }
  const historicalStockWithoutBuyer = order => Boolean(order?.accountId && !order.customerId && !order.taskId &&
    order.businessType === '成品交付' && isClaude(order) &&
    [undefined, null, '', '历史入库', '管理员手工'].includes(order.source));
  const preserveHistoricalApplePayment = order => historicalStockWithoutBuyer(order) && order.payment === '苹果内购';
  const historicalApplePaymentFields = ['payment', 'appleIdId', 'appleStoreRegion', 'paidAmount', 'paidCurrency',
    'paidConfirmed', 'paymentId', 'cardId', 'cardTypeId'];
  function orderCustomerField(customerId, existing) {
    const choices = orderCustomerChoices(customerId);
    if (customerId && !choices.some(([id]) => id === customerId)) choices.push([customerId, '原客户待核对']);
    const add = A.button('新增', 'commerce-quick-customer', '', 'plus', 'aria-haspopup="dialog"');
    return field('客户资料', 'customerId', searchableSelect('customerId', '客户', choices, customerId, add),
      !existing || Boolean(existing.customerId), historicalStockWithoutBuyer(existing)
        ? '可以按原销售记录补选买家。暂时查不到买家时，可以先保存其他修改。' : '');
  }

  const inlineCustomerFields = [
    ['wechat', '微信', 'wechat'], ['name', '客户姓名', 'customerName'], ['phone', '联系电话', 'customerPhone'],
    ['qq', 'QQ', 'qq'], ['telegram', 'Telegram', 'telegram'], ['whatsapp', 'WhatsApp', 'whatsapp'],
    ['source', '来源渠道', 'customerSource'], ['tags', '客户标签', 'orderTags']
  ];
  const inlineLabel = key => inlineCustomerFields.find(([field]) => field === key)?.[1] || key;
  const inlineNumberContacts = {
    phone: { split: splitOrderPhone, format: formatOrderPhone, valid: validOrderPhone, key: orderPhoneKey },
    whatsapp: { split: splitOrderWhatsApp, format: formatOrderWhatsApp, valid: validOrderWhatsApp, key: orderWhatsAppKey }
  };
  const callingCodeOptions = orderCallingCodes.map(code => [code, '+' + code]);
  const contactPrefixName = key => 'order-' + key + '-prefix';
  const displayCustomerValue = value => Array.isArray(value) ? value.join('、') || '未登记' : value || '未登记';
  const composingCustomerFields = new WeakSet();
  const isOrderCustomerLookupInput = node => Boolean(node.dataset?.orderCustomerKey);
  const suggestionMinimum = { name: 1, wechat: 2, phone: 2, qq: 2, telegram: 2, whatsapp: 2 };
  const isOrderCustomerSuggestionInput = node => Object.hasOwn(suggestionMinimum, node.dataset?.orderCustomerKey);
  const orderCustomerSuggestionLimit = 8;

  function orderCustomerSuggestionValue(key, value, number, prefix, query) {
    if (!number) return contactKey(value, key);
    if (!value) return '';
    const normalized = number.key(value);
    const { code, national } = number.split(normalized, '');
    if (code !== prefix || !number.valid(normalized)) return '';
    // Accept the domestic leading zero for Mainland landlines.
    if (key === 'phone' && code === '86' && query.startsWith('0') &&
        number.format(code, '0' + national) === normalized) return '0' + national;
    return national;
  }

  const orderCustomerTextSegmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter() : null;
  function highlightOrderCustomerText(value, query) {
    const text = String(value).trim();
    const start = contactKey(text).indexOf(query);
    if (start === -1) return E(text);
    const end = start + query.length;
    let offset = 0, before = '', matched = '', after = '';
    const segments = orderCustomerTextSegmenter?.segment(text) ?? Array.from(text, segment => ({ segment }));
    for (const { segment } of segments) {
      const next = offset + segment.normalize('NFKC').toLowerCase().length;
      if (next <= start) before += segment;
      else if (offset >= end) after += segment;
      else matched += segment;
      offset = next;
    }
    return E(before) + '<mark>' + E(matched) + '</mark>' + E(after);
  }

  function updateOrderCustomerSuggestions(input) {
    const popup = input.nextElementSibling;
    const key = input.dataset.orderCustomerKey;
    const query = contactKey(input.value, key);
    const number = inlineNumberContacts[key];
    const prefix = number ? input.form.elements[contactPrefixName(key)].value : '';
    const matches = [[], [], []];
    if (!orderCustomerSelection(input.form)?.editing &&
        document.activeElement === input && Array.from(query).length >= suggestionMinimum[key] &&
        (!number || /^\d+$/.test(query))) {
      for (const customer of customers) {
        if (customer.active === false) continue;
        const value = orderCustomerSuggestionValue(key, customer[key], number, prefix, query);
        const rank = value === query ? 0 : value.startsWith(query) ? 1 : value.includes(query) ? 2 : -1;
        if (rank !== -1 && matches[rank].length < orderCustomerSuggestionLimit) matches[rank].push({ customer, value });
      }
    }
    const candidates = matches.flat().slice(0, orderCustomerSuggestionLimit);
    input.removeAttribute('aria-activedescendant');
    popup.innerHTML = candidates.map(({ customer, value }, index) => {
      const display = (field, stored, masked = false) => {
        if (!masked) return field === key ? highlightOrderCustomerText(stored, query) : E(stored);
        const hidden = E(maskContact(stored));
        if (field !== key) return hidden;
        // Echo only partial input. An exact search still shows the masked value.
        return value === query ? '<mark>' + hidden + '</mark>' : hidden + ' · 输入 <mark>' + E(query) + '</mark>';
      };
      const phone = customer.phone && (orderPhoneKey(customer.phone) || customer.phone);
      const matchedContact = ['qq', 'telegram', 'whatsapp'].includes(key) && customer[key];
      const contact = [customer.wechat && '微信 ' + display('wechat', customer.wechat),
        phone && '电话 ' + display('phone', phone, true),
        matchedContact && E(inlineLabel(key)) + ' ' + display(key, number ? number.key(matchedContact) : matchedContact, true)]
        .filter(Boolean).join(' · ');
      return '<button type="button" class="commerce-picker-option order-customer-suggestion" role="option" aria-selected="false"' +
        ' tabindex="-1" id="' + popup.id + '-' + index + '" data-action="commerce-order-customer-suggestion"' +
        ' data-order-customer-suggestion="' + E(customer.id) + '">' +
        '<strong>' + display('name', customer.name || '姓名未登记') + '</strong>' + (contact ? '<span>' + contact + '</span>' : '') + '</button>';
    }).join('');
    if (!candidates.length) {
      popup.hidePopover();
      return;
    }
    if (!popup.matches(':popover-open')) popup.showPopover({ source: input });
    positionPicker(popup);
  }

  function reopenOrderCustomerSuggestions(input) {
    if (isOrderCustomerSuggestionInput(input) && !composingCustomerFields.has(input) &&
        !input.nextElementSibling.matches(':popover-open')) updateOrderCustomerSuggestions(input);
  }

  function chooseOrderCustomerSuggestion(option) {
    const popup = option.closest('.order-customer-suggestions');
    if (!popup?.matches(':popover-open')) return;
    const input = popup.previousElementSibling;
    const { form } = input;
    const customer = customers.find(row => row.id === option.dataset.orderCustomerSuggestion && row.active !== false);
    input.focus({ preventScroll: true });
    popup.hidePopover();
    if (!customer) return;
    useOrderCustomer(form, customer, input.dataset.orderCustomerKey, true);
  }

  function handleOrderCustomerSuggestionKey(event) {
    const input = event.target;
    const popup = input.nextElementSibling;
    const open = popup.matches(':popover-open');
    if (event.key === 'Escape' && open) {
      event.preventDefault();
      popup.hidePopover();
      return true;
    }
    if (event.key === 'Enter' && open) {
      event.preventDefault();
      const option = popup.querySelector('[aria-selected="true"]') || popup.firstElementChild;
      if (option) chooseOrderCustomerSuggestion(option);
      return true;
    }
    if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return false;
    if (!open) updateOrderCustomerSuggestions(input);
    if (!popup.matches(':popover-open')) return false;
    event.preventDefault();
    const options = [...popup.children];
    const current = options.findIndex(option => option.id === input.getAttribute('aria-activedescendant'));
    const next = event.key === 'ArrowDown' ? Math.min(current + 1, options.length - 1)
      : current === -1 ? options.length - 1 : Math.max(current - 1, 0);
    options[current]?.setAttribute('aria-selected', 'false');
    const option = options[next];
    option.setAttribute('aria-selected', 'true');
    input.setAttribute('aria-activedescendant', option.id);
    option.scrollIntoView({ block: 'nearest', container: 'nearest' });
    return true;
  }
  function orderTagsControl(selected, previous, open = false) {
    return customerTagPicker(selected, previous, open, { id: 'commerce-orderTags', name: 'order-customer-tags' });
  }
  function storedContactNumberParts(contact, value, prefix) {
    const normalized = contact.key(value);
    return contact.split(contact.valid(normalized) ? normalized : value, prefix || '86');
  }
  function orderCustomerSuggestionControl(label, id, initial, data, attributes) {
    const listId = 'commerce-' + id + '-suggestions';
    return input(id, initial, data + ' ' + attributes + ' autocomplete="off" role="combobox"' +
      ' aria-autocomplete="list" aria-expanded="false" aria-controls="' + listId + '"') +
      '<div class="order-customer-suggestions" id="' + listId +
      '" popover="auto" role="listbox" aria-label="' + label + '匹配客户"></div>';
  }
  function inlineCustomerFieldsHtml(customerId, draft) {
    const customer = customers.find(row => row.id === customerId);
    let entered = {};
    let choice = draft['order-customer-choice'] || '';
    if (draft['order-customer-entered']) {
      entered = JSON.parse(draft['order-customer-entered']);
    } else {
      // Drafts created by the previous picker and customer workbench carry a selected id.
      for (const [key, , field] of inlineCustomerFields) {
        const old = draft['commerce-' + field];
        if (old && old !== customer?.[key] && key !== 'tags') entered[key] = old;
      }
      if (draft['order-quick-customer-name']) entered.name = draft['order-quick-customer-name'];
      if (draft['order-quick-customer-wechat']) entered.wechat = draft['order-quick-customer-wechat'];
      if (customer) {
        entered.name ||= customer.name;
        choice = customer.id;
      }
    }
    if (entered.phone && !draft[contactPrefixName('phone')]) {
      const legacy = orderPhoneKey(entered.phone);
      if (validOrderPhone(legacy)) entered.phone = legacy;
    }
    const rows = inlineCustomerFields.map(([key, label, id]) => {
      const data = 'data-order-customer-key="' + key + '"';
      const initial = entered[key] ?? customer?.[key] ?? '';
      let control;
      const number = inlineNumberContacts[key];
      if (number) {
        const prefixName = contactPrefixName(key);
        const prefix = Object.hasOwn(entered, key) ? draft[prefixName] : '86';
        const { code, national } = storedContactNumberParts(number, initial, prefix);
        control = '<div class="order-contact-number"><select id="' + prefixName + '" name="' + prefixName +
          '" data-order-contact-prefix="' + key + '" aria-label="' + E(label) + ' 国际区号">' +
          A.options(callingCodeOptions, code) + '</select>' +
          orderCustomerSuggestionControl(label, id, national, data, 'type="tel" maxlength="60"') + '</div>';
      } else if (key === 'source') control = select(id, customerSourceOptions(initial).choices, initial, data);
      else if (key === 'tags') control = orderTagsControl(initial || [], customer?.tags || []);
      else control = orderCustomerSuggestionControl(label, id, initial, data,
        key === 'name' ? 'maxlength="80" required' : 'maxlength="60"');
      return field(label, id, control, key === 'name', key === 'wechat'
        ? '微信、联系电话、QQ、WhatsApp 和 Telegram 均选填；填写任意渠道可用于匹配已有客户。' : '') + (key === 'whatsapp'
        ? '<div id="order-customer-status" class="order-customer-status commerce-span-all" role="status" hidden></div>' : '');
    }).join('');
    return '<div class="order-customer-fields commerce-field-grid commerce-span-all">' +
      input('customerId', customerId, 'type="hidden"') +
      A.input('order-customer-choice', choice, 'type="hidden"') +
      A.input('order-customer-selection', draft['order-customer-selection'] || '', 'type="hidden"') +
      A.input('order-customer-entered', JSON.stringify(entered), 'type="hidden"') +
      A.input('order-customer-history-email', draft['order-customer-history-email'] || '', 'type="hidden"') + rows + '</div>';
  }
  function orderCustomerSelection(form) {
    const value = form.elements['order-customer-selection']?.value;
    return value ? JSON.parse(value) : null;
  }
  function orderCustomerProfileInput(customer) {
    // Keep older, unparseable numbers visible without using them as matching evidence.
    const input = {};
    for (const key of Object.keys(suggestionMinimum)) {
      const value = customer?.[key];
      const number = inlineNumberContacts[key];
      if (value && (!number || number.valid(number.key(value)))) input[key] = number ? number.key(value) : value;
    }
    return input;
  }
  function readOrderCustomerLookup(form) {
    const stored = form.elements?.['order-customer-entered'];
    if (!stored) return null;
    const entered = JSON.parse(stored.value);
    const selection = orderCustomerSelection(form);
    const profile = selection && customers.find(row => row.id === selection.id && row.active !== false);
    const values = { ...orderCustomerProfileInput(profile),
      ...Object.fromEntries(Object.entries(entered).filter(([, value]) => Array.isArray(value) ? value.length : value.trim())) };
    const match = matchInlineOrderCustomer(customers, values);
    const choice = form.elements['order-customer-choice'].value;
    const canSeparate = !selection && match.kind === 'review' && !Object.keys(match.matches).some(key => key !== 'name');
    const chosenId = selection ? (match.ids.includes(profile?.id) && ['matched', 'review'].includes(match.kind) ? profile.id : '')
      : match.kind === 'matched' ? match.customerId
      : match.kind === 'review' && match.ids.includes(choice) ? choice : '';
    const candidate = chosenId && (profile || customers.find(row => row.id === chosenId && row.active !== false));
    const changes = candidate ? orderCustomerChanges(candidate, values) : {};
    const staleEdit = selection?.editing && profile && selection.version !== (profile.version ?? 0);
    const customer = candidate && !staleEdit && (selection?.editing || !Object.keys(changes).length) ? candidate : null;
    const create = !selection && (match.kind === 'new' || (canSeparate && choice === 'new'));
    const decision = create ? 'new' : customer ? (Object.keys(changes).length ? 'calibrate' : 'matched') : '';
    return { entered, values, match, profile, selection, staleEdit, customer, changes, decision, canSeparate, choice };
  }
  function customerDifferenceHtml(customer, changes, updating) {
    const rows = Object.entries(changes);
    if (!rows.length) return '';
    return '<div class="order-customer-differences">' + rows.map(([key, next]) => '<dl class="order-customer-difference">' +
      '<div><dt>档案' + E(inlineLabel(key)) + '</dt><dd>' + E(displayCustomerValue(customer[key])) + '</dd></div>' +
      '<div><dt>' + (updating ? '更新为' : '本次输入') + '</dt><dd>' + E(displayCustomerValue(next)) + '</dd></div></dl>').join('') + '</div>';
  }
  function inlineCustomerStatus(lookup) {
    const { match, profile, selection, customer, decision, changes, values } = lookup;
    const reselect = A.textAction('重新选择', 'commerce-order-customer-reselect');
    const cancel = A.textAction('取消更新', 'commerce-order-customer-cancel-update');
    const titleHtml = (title, iconName = '') => '<strong class="order-customer-status-title" tabindex="-1">' +
      (iconName ? A.icon(iconName) : '') + '<span>' + E(title) + '</span></strong>';
    const statusRow = (body, actions = '') => '<div class="order-customer-row"><div class="order-customer-copy">' +
      body + '</div>' + (actions ? '<div class="order-customer-actions">' + actions + '</div>' : '') + '</div>';
    if (decision === 'new') {
      const next = !values.name ? '填写客户姓名后可随订单新增。' : '提交订单时将新增客户。';
      return lookup.choice === 'new' ? statusRow('<p>已选择另建同名客户。' + next + '</p>', reselect)
        : '<p>未精确匹配到已有客户。' + next + '</p>';
    }
    if (customer) {
      if (selection?.editing) return statusRow(titleHtml('更新客户资料 · ' + customer.name, 'info') +
        '<p>' + (decision === 'calibrate' ? '提交订单时将再次确认以下修改。' : '在表单中修改资料，提交订单时会再次确认。') + '</p>' +
        customerDifferenceHtml(customer, changes, true), cancel);
      return '<div class="order-customer-selected">' + titleHtml('已选客户 · ' + customer.name, 'check') +
        '<div class="order-customer-actions">' + reselect +
        A.button('更新客户资料', 'commerce-order-customer-update') + '</div></div>';
    }
    if (selection && !profile) return statusRow(titleHtml('已选客户已停用或不可用', 'alert'), reselect);
    if (lookup.staleEdit) return statusRow(titleHtml('客户档案已变化，请按最新资料重新核对', 'alert') +
      customerDifferenceHtml(profile, orderCustomerChanges(profile, values), true),
      A.button('核对最新档案', 'commerce-order-customer-update', 'primary') + cancel);
    if (selection?.editing && match.kind !== 'conflict') return statusRow(titleHtml('请核对更新的客户资料', 'info') +
      '<p>请检查字段格式，并保留至少一项能匹配原客户的资料。</p>', cancel);
    if (match.kind === 'empty') return '';
    if (match.kind === 'invalid') return '<div class="order-customer-row"><div class="order-customer-copy">' +
      titleHtml('请核对姓名或联系方式的格式。', 'alert') + '</div></div>';
    const ids = new Set(match.ids);
    const candidates = customers.filter(row => ids.has(row.id));
    if (match.kind === 'conflict') {
      const fields = Object.entries(match.matches).map(([key, ids]) =>
        '<div class="order-customer-conflict"><span>' +
        E(inlineLabel(key) + '「' + displayCustomerValue(values[key]) + '」匹配到 ' +
          candidates.filter(row => ids.includes(row.id)).map(row => row.name).join('、')) + '</span>' +
        A.textAction('修改' + inlineLabel(key), 'commerce-order-customer-continue', 'data-key="' + E(key) + '"') + '</div>').join('');
      return '<div class="order-customer-status-header">' + titleHtml('填写的资料指向不同客户', 'alert') +
        (selection?.editing || selection ? '<div class="order-customer-actions">' + (selection?.editing ? cancel : reselect) + '</div>' : '') +
        '</div><div class="order-customer-conflict-list">' + fields + '</div>';
    }
    if (selection && !['matched', 'review'].includes(match.kind)) return statusRow(titleHtml('填写的资料与已选客户不符', 'alert'), reselect);
    const review = match.kind === 'review' || match.kind === 'matched';
    const exactContact = candidates.length === 1 && Object.entries(match.matches).find(([key]) => key !== 'name');
    const sharedContact = Object.entries(match.matches).find(([key, ids]) => key !== 'name' && ids.length > 1);
    const title = match.kind === 'inactive' ? '匹配到已停用的客户，请先核对档案。'
      : exactContact ? inlineLabel(exactContact[0]) + '「' + displayCustomerValue(values[exactContact[0]]) + '」与已有客户完全一致'
      : sharedContact ? inlineLabel(sharedContact[0]) + '匹配到多位客户，请选择'
      : candidates.length > 1 ? '找到多位同名客户，请选择' : '找到同名客户，请核对';
    const headerIcon = match.kind === 'inactive' ? 'info' : 'alert';
    const options = candidates.map(candidate => {
      const id = candidate.id;
      const differences = review ? orderCustomerChanges(candidate, values) : {};
      const contacts = orderContactFields.filter(([, key]) => candidate[key] &&
        !Object.hasOwn(differences, key) && exactContact?.[0] !== key)
        .map(([, key]) => inlineLabel(key) + ' ' + maskContact(candidate[key])).join(' · ');
      const comparison = customerDifferenceHtml(candidate, differences, false);
      const focusKey = Object.keys(differences)[0] || 'name';
      const actionButtons = review ? [
        A.button('使用客户「' + candidate.name + '」', 'commerce-order-customer-choose', 'primary', '', 'data-id="' + E(id) + '"'),
        ...(candidates.length === 1 && Object.keys(differences).length
          ? [A.button('用本次填写更新客户', 'commerce-order-customer-choose-update', '', '', 'data-id="' + E(id) + '"')] : []),
        ...(candidates.length === 1
          ? [A.button('继续填写', 'commerce-order-customer-continue', '', '', 'data-key="' + E(focusKey) + '"')] : [])
      ] : [];
      const select = actionButtons.length
        ? '<div class="order-customer-actions order-customer-review-actions" data-action-count="' +
          actionButtons.length + '">' + actionButtons.join('') + '</div>'
        : '';
      return '<div class="order-customer-candidate"><div class="order-customer-candidate-body">' +
        (!Object.hasOwn(differences, 'name') ? '<strong class="order-customer-candidate-name">' + E(candidate.name) + '</strong>' : '') +
        (contacts ? '<p class="order-customer-candidate-contacts">' + E(contacts) + '</p>' : '') +
        comparison + '</div>' + select + '</div>';
    }).join('');
    return '<div class="order-customer-status-header">' + titleHtml(title, headerIcon) + '</div>' +
      '<div class="order-customer-candidates">' + options + '</div>' + (lookup.canSeparate
      ? '<div class="order-customer-status-footer"><span>如果并非以上客户，可按新客户继续</span><div class="order-customer-actions">' +
        A.button('是另一位同名客户', 'commerce-order-customer-new') + '</div></div>' : '');
  }
  // A blur fires change between pointerdown and click. Preserve the candidate button while the result is identical.
  const inlineCustomerMessages = new WeakMap();
  function writeOrderCustomerField(form, key, field, next, customer, prefixFallback) {
    if (key === 'tags') {
      const tags = form.elements['order-customer-tags'];
      if (tags.value !== JSON.stringify(next || []))
        tags.closest('[data-customer-tag-picker]').outerHTML = orderTagsControl(next || [], customer?.tags || []);
      return;
    }
    const node = form.elements['commerce-' + field];
    const number = inlineNumberContacts[key];
    if (number) {
      const prefix = form.elements[contactPrefixName(key)];
      const { code, national } = storedContactNumberParts(number, next, prefixFallback || '86');
      if (prefix.value !== code) prefix.value = code;
      if (node.value !== national) node.value = national;
    } else {
      if (key === 'source' && next && ![...node.options].some(option => option.value === next))
        node.innerHTML = A.options(customerSourceOptions(next).choices, next);
      if (node.value !== next) node.value = next;
    }
  }
  function updateOrderCustomerLookup(form, { editing = false, resetFields = false } = {}) {
    const lookup = readOrderCustomerLookup(form);
    if (!lookup) return null;
    const { customer, profile, selection, entered, choice, decision, match } = lookup;
    // A partially typed international number can be invalid until its last digits arrive.
    if (choice && match.kind !== 'invalid' && choice !== customer?.id && !(choice === 'new' && decision === 'new'))
      form.elements['order-customer-choice'].value = '';
    for (const [key, , field] of inlineCustomerFields) {
      const typed = entered[key];
      const active = document.activeElement;
      const hasTyped = Array.isArray(typed) ? typed.length : typed;
      if (!resetFields && (hasTyped || (Object.hasOwn(entered, key) &&
          (active?.dataset?.orderCustomerKey === key || (key === 'tags' && active?.closest('[data-customer-tag-picker]')))))) continue;
      const fallback = customer || profile;
      const prefix = Object.hasOwn(entered, key) && form.elements[contactPrefixName(key)]?.value;
      writeOrderCustomerField(form, key, field, hasTyped ? typed : fallback?.[key] || '', fallback, prefix);
    }
    const id = form.elements['commerce-customerId'];
    if (id.value !== (customer?.id || '')) {
      id.value = customer?.id || '';
      onChange(id, true);
    }
    const status = $('#order-customer-status', form);
    const html = inlineCustomerStatus(lookup);
    status.dataset.kind = !selection && !decision && match.kind === 'matched' ? 'review'
      : selection && !profile ? 'inactive' : selection?.editing && match.kind !== 'conflict' ? 'calibrate'
      : decision || match.kind;
    if (inlineCustomerMessages.get(status) !== html) {
      inlineCustomerMessages.set(status, html);
      status.innerHTML = html;
    }
    status.hidden = !html;
    if (editing) {
      A.setError('commerce-customerName', '', form);
      A.setError('commerce-customerPhone', '', form);
      A.setError('commerce-whatsapp', '', form);
      A.setError('commerce-wechat', '', form);
    }
    return lookup;
  }
  function focusOrderCustomerField(form, key) {
    const field = inlineCustomerFields.find(([name]) => name === key)?.[2];
    if (field) $('#commerce-' + field, form)?.focus();
  }
  function setOrderCustomerSelection(form, selection, entered) {
    form.elements['order-customer-selection'].value = selection ? JSON.stringify(selection) : '';
    form.elements['order-customer-entered'].value = JSON.stringify(entered);
    form.elements['order-customer-choice'].value = '';
    updateOrderCustomerLookup(form, { editing: true, resetFields: true });
    saveDrafts();
  }
  function useOrderCustomer(form, customer, key, fromSearch = false) {
    const { entered } = readOrderCustomerLookup(form);
    setOrderCustomerSelection(form, { id: customer.id, previous: entered, key, fromSearch }, {});
  }
  function editOrderCustomer(form, key) {
    const stored = form.elements?.['order-customer-entered'];
    const entered = JSON.parse(stored.value);
    const field = inlineCustomerFields.find(([name]) => name === key)[2];
    let next;
    if (key === 'tags') next = A.readOptionList(form.elements['order-customer-tags'].value);
    else {
      const control = form.elements['commerce-' + field];
      next = control.value.trim();
      const number = inlineNumberContacts[key];
      if (number) {
        const prefix = form.elements[contactPrefixName(key)];
        if (/^(?:\+|00|(?:https?:\/\/)?wa\.me\/)/i.test(next.normalize('NFKC'))) {
          const { code, national } = number.split(next, prefix.value);
          if (code && national && national !== next) {
            prefix.value = code;
            control.value = national;
          }
        }
        next = number.format(prefix.value, control.value);
      }
    }
    const selection = orderCustomerSelection(form);
    if (selection && !selection.editing) {
      const current = customers.find(row => row.id === selection.id)?.[key];
      const sameValue = inlineNumberContacts[key]
        ? inlineNumberContacts[key].key(next) === inlineNumberContacts[key].key(current)
        : JSON.stringify(next) === JSON.stringify(current ?? (key === 'tags' ? [] : ''));
      if (sameValue && !Object.hasOwn(entered, key)) return;
    }
    if (JSON.stringify(entered[key]) !== JSON.stringify(next)) {
      entered[key] = next;
      stored.value = JSON.stringify(entered);
      if (key === 'name') form.elements['order-customer-choice'].value = '';
    }
    updateOrderCustomerLookup(form, { editing: true });
    saveDrafts();
  }
  function refreshOrderCustomerLookups() {
    const form = $('#main #commerce-order-form');
    if (!form || !updateOrderCustomerLookup(form)) return false;
    const popup = $('.order-customer-suggestions:popover-open', form);
    if (popup) updateOrderCustomerSuggestions(popup.previousElementSibling);
    saveDrafts();
    return true;
  }
  function renewalCustomerFields(customerId, contact) {
    const customer = customers.find(row => row.id === customerId);
    const fields = inlineCustomerFields.map(([key, label, id]) => {
      if (key === 'name') return field(label, 'renewalCustomer', input('renewalCustomer',
        customer?.name || (customerId ? '原客户资料待核对' : '客户资料未登记'), 'readonly') +
        input('customerId', customerId, 'type="hidden"'), true);
      if (key === 'source' || key === 'tags')
        return field(label, id, `<output id="commerce-${id}">${E(displayCustomerValue(customer?.[key]))}</output>`);
      return field(label, id, input(id, contact(id), inlineNumberContacts[key] ? 'type="tel" maxlength="60"' : 'maxlength="60"'));
    }).join('');
    return `<div class="order-customer-fields commerce-field-grid commerce-span-all">${fields}</div>`;
  }
  function orderIdentityFields(v, contact, existing, chooseClaudePlan, linkedClaude, quickDraft, lockCustomer) {
    const auto = automaticOrder(existing);
    const lockChoices = auto || linkedClaude;
    const product = v('product'),
      customerId = v('customerId'),
      stock = v('businessType') === '成品交付';
    return (
      `<div class="commerce-span-all order-identity-grid">` +
      (quickDraft && lockCustomer ? renewalCustomerFields(customerId, contact) : lockCustomer ? field('客户资料', 'renewalCustomer', input('renewalCustomer',
        customers.find(row => row.id === customerId)?.name || (customerId ? '原客户资料待核对' : '客户资料未登记'), 'readonly') +
        input('customerId', customerId, 'type="hidden"'), true) : quickDraft ? inlineCustomerFieldsHtml(customerId, quickDraft) : orderCustomerField(customerId, existing)) +
      `<div class="order-choice-grid">` +
      input('product', product, 'type="hidden"') +
      field('开通套餐', 'plan', lockChoices ? input('plan', v('plan'), 'readonly') : select('plan',
        chooseClaudePlan ? [['', '请选择开通套餐'], ...claudePlans] : keepSavedOption(orderPlanChoices(product, v('plan'), existing), v('plan'), existing), v('plan')), !auto) +
      field(
        '业务类型',
        'businessType',
        lockChoices || (!existing && lockCustomer) || (existing && (isClaude({ product }) || existing.businessType === '首次开通'))
          ? input('businessType', v('businessType'), 'readonly')
          : select('businessType', keepSavedOption(orderBusinessTypes(product), v('businessType'), existing), v('businessType')),
        true
      ) +
      `</div>` +
      (personalProduct(product) ? personalIdentityFields(v, existing, stock) :
      `<input type="hidden" id="commerce-accountId" name="commerce-accountId" value="${E(v('accountId'))}" />` +
      '<div class="commerce-span-all order-account-fields">' +
      field(
        '邮箱账号',
        'email',
        searchableSelect('emailHistory', '客户历史邮箱', customerEmailChoices(customerId, product), v('email'), '', input(
          'email',
          v('email'),
          `placeholder="选填，可选择已有账号或直接输入" ${orderAccountAutocomplete} ${existing?.accountId || auto ? 'readonly' : ''}`
        )),
        false,
        stock
          ? existing
            ? '已保存的交付快照保留，不再次占用库存。'
            : '按邮箱搜索未使用账号，保存成功后标记为已使用。'
          : auto ? '' : '优先匹配所选客户在当前产品最近使用的邮箱，也可直接填写新邮箱。',
        ''
      ) +
      orderOwnerField(v, existing) + '</div>') +
      '</div>' +
      (quickDraft ? '' : `<details class="commerce-span-all"><summary>联系方式（自动回填，可展开修改）</summary><div class="commerce-field-grid">${field('客户微信', 'wechat', input('wechat', contact('wechat')))}${field('客户电话', 'customerPhone', input('customerPhone', contact('customerPhone')))}${field('QQ', 'qq', input('qq', contact('qq')))}${field('WhatsApp', 'whatsapp', input('whatsapp', contact('whatsapp')))}${field('Telegram', 'telegram', input('telegram', contact('telegram')))}</div></details>`)
    );
  }
  function orderPlanChoices(product, selected, existing) {
    const choices = productPlans[product] || [];
    return existing && selected && existing.plan === selected && !choices.includes(selected) ? [...choices, selected] : choices;
  }
  function orderSalePrices(product, businessType) {
    return (businessType === '成品交付' ? currencySettings.stockOrderPrices : orderPrices)?.[product] || {};
  }
  function orderPrice(product, plan, currency, businessType) {
    return orderSalePrices(product, businessType)[plan]?.[currency] || '';
  }
  const paidPriceSetting = product => product === 'GPT' ? ['gptPaidPrices', 'gpt_paid_prices_save']
    : personalProduct(product) ? ['personalPaidPrices', 'personal_paid_prices_save']
      : ['claudePaidPrices', 'claude_paid_prices_save'];
  function orderPaidPrices(product, settings = currencySettings) {
    const [key] = paidPriceSetting(product);
    const prices = settings?.[key];
    return (product === 'GPT' ? prices : prices?.[product]) || {};
  }
  function orderAmountReference(v, paid, status) {
    if (paid && v('payment') === '苹果内购') {
      const price = window.IDAppleFunding?.applePrice(currencySettings, v('product'), v('plan'), v('appleStoreRegion'));
      return (price ? `地区套餐预计 ${E(price)} USD。` : '地区套餐预计金额待核算。') + '苹果内购按实际美元金额填写。';
    }
    if (status === 'loading') return '<span role="status">正在读取金额设置…</span>';
    if (status === 'error') return '<span role="status">金额设置暂时无法读取。</span> ' +
      A.textAction('重试', 'commerce-order-prices-retry');
    const product = v('product'), plan = v('plan');
    const current = v(paid ? 'paidCurrency' : 'saleCurrency');
    const prices = (paid ? orderPaidPrices(product)[plan] : orderSalePrices(product, v('businessType'))[plan]) || {};
    const configured = Object.keys(prices).filter(code => prices[code]);
    const codes = [...new Set([current, ...configured])].filter(Boolean);
    const saleLabel = v('businessType') === '成品交付' ? '成品号售价' : v('businessType') === '续费' ? '续费售价' : '套餐售价';
    const title = `<strong>${E(product)} · ${E(plan)} · ${paid ? '银行卡代付价' : saleLabel}</strong>`;
    if (!codes.length) return title + '<div>暂无已配置金额</div>';
    const rows = codes.map(code => {
      const currency = orderCurrencyRows(product).find(row => row.code === code)?.name || currencyNames[code] || code;
      const label = (paid && paymentCountries[code]) || currency;
      const amount = prices[code] ? `${prices[code]} ${code}` : `未配置（${code}）`;
      return `<div${code === current ? ' aria-current="true"' : ''}><dt>${E(label)}</dt><dd>${E(amount)}</dd></div>`;
    });
    return title + `<dl class="order-price-reference-list">${rows.join('')}</dl>`;
  }
  function orderAmountHeading(label, paid, v) {
    const content = orderAmountReference(v, paid, localData ? 'loading' : 'ready');
    const id = paid ? 'commerce-paid-price-reference' : 'commerce-sale-price-reference';
    return `<div class="order-financial-heading"><div class="title-with-help"><h3>${label}</h3>${A.titleInfo(label + '金额', content, id, true)}</div><div class="order-financial-actions">${A.button(paid ? '查看代付价' : '查看售价', 'commerce-order-price-reference', '', '', `data-kind="${paid ? 'paid' : 'sale'}"`)}</div></div>`;
  }
  function orderAmountInput(v, name, readOnly = false) {
    if (readOnly) return input(name, v(name), 'readonly placeholder="待核对"');
    const paid = name === 'paidAmount';
    const label = paid ? '选择代付金额' : '选择售卖金额';
    return `<div class="order-amount-picker">
      ${input(name, v(name), `inputmode="decimal" placeholder="${paid ? '实际代付金额' : '实际收到金额'}"`)}
      ${A.button('', 'commerce-order-amount-options', '', 'down',
        `data-field="${name}" aria-label="${label}" title="${label}" aria-haspopup="menu" aria-expanded="false"`)}
    </div>`;
  }
  function orderPresetAmount(form, name) {
    const fields = form.elements;
    const paid = name === 'paidAmount';
    const code = fields[paid ? 'commerce-paidCurrency' : 'commerce-saleCurrency'].value;
    const product = fields['commerce-product'].value, plan = fields['commerce-plan'].value;
    const ready = !localData || form.dataset.priceReferenceStatus === 'ready';
    if (!ready || !code || (paid && fields['commerce-payment'].value !== '银行卡')) return { code, amount: '' };
    const amount = paid ? orderPaidPrices(product)[plan]?.[code] :
      orderPrice(product, plan, code, fields['commerce-businessType'].value);
    return { code, amount: typeof amount === 'string' && amountValid(amount) ? amount : '' };
  }
  function openOrderAmountOptions(trigger) {
    const form = trigger.closest('#commerce-order-form');
    const name = trigger.dataset.field;
    const control = form?.elements[`commerce-${name}`];
    if (!control || control.readOnly) return;
    const preset = orderPresetAmount(form, name);
    const status = form.dataset.priceReferenceStatus;
    const unavailable = status === 'error' ? '暂时无法读取预设金额'
      : localData && status !== 'ready' ? '正在读取预设金额…' : '当前币种暂无预设金额';
    const options = A.button(preset.amount ? `使用预设 ${preset.amount} ${preset.code}` : unavailable,
      'commerce-order-amount-preset', '', '', preset.amount ? '' : 'disabled') +
      A.button('手动填写', 'commerce-order-amount-manual');
    A.openActionMenu(trigger, options, {
      label: trigger.getAttribute('aria-label'),
      onSelect(choice) {
        if (!control.isConnected || control.readOnly) return;
        control.focus({ preventScroll: true });
        if (choice.dataset.action === 'commerce-order-amount-manual') {
          control.select();
          return;
        }
        const current = orderPresetAmount(form, name);
        if (current.amount !== preset.amount || current.code !== preset.code) {
          A.notify('预设金额或币种已变化，请重新选择');
          return;
        }
        control.value = preset.amount;
        A.setError(control.id, '', form);
        control.dispatchEvent(new Event('input', { bubbles: true }));
      }
    });
  }
  function refreshOrderAmountReferences(form, status = form.dataset.priceReferenceStatus || (localData ? 'loading' : 'ready')) {
    form.dataset.priceReferenceStatus = status;
    const v = name => {
      const control = form.elements['commerce-' + name];
      return control?.dataset?.currencyCode ?? control?.value ?? '';
    };
    $('#commerce-paid-price-reference', form).innerHTML = orderAmountReference(v, true, status);
    $('#commerce-sale-price-reference', form).innerHTML = orderAmountReference(v, false, status);
    window.IDTitleHelp?.reposition?.();
  }
  function applyOrderPrice(form) {
    if (form.elements['commerce-id'].value || form.elements['commerce-saleManual'].value) return;
    form.elements['commerce-saleAmount'].value = orderPrice(form.elements['commerce-product'].value,
      form.elements['commerce-plan'].value, form.elements['commerce-saleCurrency'].value,
      form.elements['commerce-businessType'].value);
  }
  function applyPaidPrice(form) {
    const fields = form.elements;
    if (fields['commerce-id'].value || fields['commerce-paidManual'].value) return;
    const product = fields['commerce-product'].value;
    const plan = fields['commerce-plan'].value;
    const price = fields['commerce-payment'].value === '苹果内购'
      ? window.IDAppleFunding?.applePrice(currencySettings, product, plan, fields['commerce-appleStoreRegion']?.value)
      : orderPaidPrices(product)[plan]?.[fields['commerce-paidCurrency'].value];
    fields['commerce-paidAmount'].value = price ?? '';
  }
  async function loadPrices(form, attempt = 0) {
    if (!localData) return;
    const revision = currencySettingsRevision;
    priceLoad ||= localData.load('settings').catch(() => {
      priceLoad = null;
      return null;
    });
    const snapshot = await priceLoad;
    if (revision !== currencySettingsRevision) {
      priceLoad = null;
      return attempt < 2 ? loadPrices(form, attempt + 1) : null;
    }
    if (!snapshot) {
      if (form?.isConnected) refreshOrderAmountReferences(form, 'error');
      return null;
    }
    orderPrices = snapshot.data?.orderPrices || {};
    currencySettings = snapshot.data || {};
    if (form?.isConnected) {
      const preserve = form.dataset.currencyInitialized === 'yes' || S.drafts.has(form.dataset.commerceDraft) || Boolean(form.elements['commerce-id'].value);
      refreshCurrencyFields(form, preserve);
      form.dataset.currencyInitialized = 'yes';
      applyOrderPrice(form);
      applyPaidPrice(form);
      refreshAppleOptions(form);
      refreshSupplierOptions(form);
      refreshOrderAmountReferences(form, 'ready');
    }
    return snapshot;
  }
  function paymentCountryLabel(code, name = currencyLabel(code)) {
    return paymentCountries[code] ? `${paymentCountries[code]} · ${name}` : name;
  }
  function priceCurrencyGroup(code, label, content, hidden = false) {
    return `<section class="order-price-currency" data-price-group="${E(code)}" aria-label="${E(label)}"${hidden ? ' hidden' : ''}>
      <h3>${E(label)}</h3>${content}</section>`;
  }
  function orderPriceReferenceBody(view) {
    if (view.apple) {
      const rules = window.IDAppleFunding;
      if (!rules.appleRegion(view.appleRegion))
        return A.empty('请选择 Id地区', '返回订单选择后即可查看苹果内购代付价。');
      const rows = productPlans[view.product].map(plan => ({
        id: plan, plan, amount: rules.applePrice(currencySettings, view.product, plan, view.appleRegion)
      })).map(row => ({ ...row, amount: row.amount ? row.amount + ' USD' : '待核算' }));
      return priceCurrencyGroup('USD', rules.appleRegions[view.appleRegion], A.table([
        { id: 'plan', label: '套餐' }, { id: 'amount', label: '预计代付金额' }
      ], rows, '', '苹果内购代付价'));
    }
    const paid = view.kind === 'paid';
    const label = paid ? '银行卡代付金额' : view.businessType === '成品交付' ? '成品号售价'
      : personalProduct(view.product) ? '开通／续费售价' : '续费售价';
    const prices = paid ? orderPaidPrices(view.product) : orderSalePrices(view.product, view.businessType);
    const rowsByCurrency = new Map();
    for (const [plan, amounts] of Object.entries(prices)) {
      for (const [code, amount] of Object.entries(amounts)) {
        if (amount === '' || amount == null) continue;
        if (!rowsByCurrency.has(code)) rowsByCurrency.set(code, []);
        rowsByCurrency.get(code).push({ id: `${plan}:${code}`, plan, amount });
      }
    }
    const columns = [
      { id: 'plan', label: '套餐' },
      { id: 'amount', label: paid ? '原币代付金额' : '售卖价格' }
    ];
    const currencyOrder = paid ? Object.keys(paymentCountries) : orderCurrencyCodes(view.product);
    const codes = [...new Set([...currencyOrder, ...rowsByCurrency.keys()])].filter(code => rowsByCurrency.has(code));
    const groups = currencyChoices(codes, '', view.product).map(([code, name]) =>
      priceCurrencyGroup(code, paid ? paymentCountryLabel(code, name) : name,
        A.table(columns, rowsByCurrency.get(code), '', `订单金额参考 ${code}`))).join('');
    return `<section class="form-section order-price-groups"><div class="section-title-row"><h3>${label}</h3></div>${groups ||
      A.empty(`尚未配置${label}`, '请先在系统设置的「代付国家」中维护对应价格。')}</section>`;
  }
  async function loadOrderPriceReference(panel, view) {
    const actorId = currentOperator().id, route = S.route;
    panel.setAttribute('aria-busy', 'true');
    panel.innerHTML = '<p role="status">正在读取已设置的价格…</p>';
    priceLoad = null;
    const snapshot = await loadPrices();
    if (!panel.isConnected || !$('#drawer')?.open || S.route !== route || currentOperator().id !== actorId) return;
    panel.setAttribute('aria-busy', 'false');
    panel.innerHTML = localData && !snapshot
      ? '<p role="status">价格读取失败，请重试。</p>' + A.button('重试', 'commerce-order-price-reference-retry')
      : orderPriceReferenceBody(view);
  }
  function openOrderPriceReference(form, kind) {
    if (!form || !['paid', 'sale'].includes(kind)) return;
    saveDrafts();
    const view = { kind, product: form.elements['commerce-product'].value,
      businessType: form.elements['commerce-businessType'].value,
      apple: kind === 'paid' && form.elements['commerce-payment'].value === '苹果内购' && Boolean(window.IDAppleFunding),
      appleRegion: form.elements['commerce-appleStoreRegion']?.value };
    orderPriceReferenceReturn = { view, route: S.route, actorId: currentOperator().id,
      main: !form.closest('#drawer'), orderId: form.elements['commerce-id'].value };
    A.openDrawer(`${view.product} ${kind === 'paid' ? '代付金额' : '售卖价格'}`,
      view.apple ? '按 Id地区查看苹果内购美元代付价。实际支出按账单确认。'
        : kind === 'paid' ? '查看系统设置中保存的银行卡原币代付金额，不包含人民币折算预算；实际支付以本笔账单为准。'
        : '查看系统设置中与当前业务类型对应的售价；续费与成品号分别定价。',
      '<div id="commerce-order-price-reference-panel"></div>', A.button('返回订单', 'drawer-close'), 'commerce-order-price-reference');
    void loadOrderPriceReference($('#commerce-order-price-reference-panel'), view);
  }
  const paymentSettingsTabs = [['paid', '代付价格'], ['card-types', '银行卡类型'], ['suppliers', '供应商设置'], ['apple', '苹果内购代付价'], ['sale', '套餐售价'], ['currency', '订单币种']];
  let paymentSettingsVersion = localData ? null : 0;
  let paymentSettingsLoad, paymentSettingsError = '';
  let paymentRates, paymentRateLoad, paymentRateError = '', paymentExpiryTimer;
  let paymentRatesStale = true;
  let paymentRateNotice;
  function paymentSettingsActive() {
    return S.route === paymentSettingsRoute && canManageOrders();
  }
  function paymentSettingsView() {
    const key = 'commerce-payment-settings-view';
    if (!S.drafts.has(key)) S.drafts.set(key, { tab: 'paid', currency: 'PHP', product: 'GPT' });
    return S.drafts.get(key);
  }
  const paidPricesDraft = (product, code) => product === 'GPT' ? 'commerce-gpt-paid-prices:' + code
    : `commerce-paid-prices:${product}:${code}`;
  const countryChoices = () => Object.keys(paymentCountries).map(code => [code, paymentCountryLabel(code)]);

  function renderBankCardTypeSettings() {
    const view = paymentSettingsView();
    const ready = !localData || bankCardTypesSeen;
    const all = localData ? bankCardTypes.items : demoBankCardTypes;
    const query = (view.cardSearch || '').trim().toLocaleLowerCase();
    const status = view.cardStatus || 'all';
    const rows = all.filter(row => (!query || row.name.toLocaleLowerCase().includes(query)) &&
      (status === 'all' || row.active === (status === 'active')));
    const columns = [
      { id: 'name', label: '类型名称', long: true },
      { id: 'status', label: '状态', render: row =>
        A.tag(row.name === realBankCardType.name && row.active ? '固定启用' : row.active ? '可用' : '已停用', row.active ? 'success' : '') },
      { id: 'actions', label: '操作', action: true, render: row => row.name === realBankCardType.name && row.active ? '—' : row.active
        ? `<div class="action-links">${A.textAction('修改', 'commerce-card-type-edit', `data-id="${E(row.id)}"`)}${
          A.textAction('移除', 'commerce-card-type-remove', `data-id="${E(row.id)}"`, 'danger')}</div>`
        : '<span class="muted">保留历史记录</span>' }
    ];
    const controls = `<div class="toolbar"><div class="toolbar-left"><div class="search-field">${A.icon('search')}
      <input data-auto-search id="commerce-card-type-search" aria-label="搜索银行卡类型" placeholder="搜索类型名称" value="${E(view.cardSearch || '')}" /></div>${
      select('card-type-status', [['all', '全部状态'], ['active', '可用'], ['inactive', '已停用']], status, 'aria-label="银行卡类型状态"')}
      </div><div class="toolbar-right">${A.button('刷新', 'commerce-card-type-settings-refresh')}${
        A.button('新增类型', 'commerce-card-type-add', 'primary', 'plus', !ready ? 'disabled' : '')}</div></div>`;
    const notice = bankCardTypeSettingsError ? `<div class="panel-body inline-notice warning" role="alert"><span>${E(bankCardTypeSettingsError)}</span> ${
      A.textAction('重试', 'commerce-card-type-settings-refresh')}</div>` : '';
    const list = ready ? A.table(columns, A.pageRows(rows), '', 'commerce-card-types', {
      title: all.length ? '暂无符合条件的类型' : '暂无银行卡类型',
      description: all.length ? '调整搜索词或状态筛选。' : '点击“新增类型”，设置录单和银行卡分类时可选的名称。'
    }) + A.pagination(rows.length) : `<div class="panel-body">${bankCardTypeSettingsError ? '银行卡类型暂不可用。' : '正在读取银行卡类型…'}</div>`;
    return `<div class="design-async-region" data-card-type-settings><div data-card-type-progress role="status" hidden></div>${controls}${notice}${list}</div>`;
  }
  function cardTypeSettingsProgress() {
    const region = $('[data-card-type-settings]');
    if (!region || !bankCardTypeSettingsLoad) return;
    return A.beginRegionRead(region, region.querySelector('[data-card-type-progress]'), {
      loadingText: '正在读取银行卡类型…', refreshButton: region.querySelector('[data-action="commerce-card-type-settings-refresh"]')
    });
  }
  function loadBankCardTypeSettings(force = false) {
    if (!localData || bankCardTypeSettingsLoad) return bankCardTypeSettingsLoad;
    const actorId = currentOperator().id;
    bankCardTypeSettingsError = '';
    bankCardTypeSettingsLoad = readBankCardTypes(force).catch(() => {
      if (actorId === currentOperator().id) bankCardTypeSettingsError = bankCardTypesSeen
        ? '刷新失败，已保留上次读取的类型。' : '银行卡类型读取失败，请重试。';
      return false;
    }).finally(() => {
      bankCardTypeSettingsLoad = null;
      if (actorId === currentOperator().id && paymentSettingsActive() && paymentSettingsView().tab === 'card-types') A.render();
    });
    cardTypeSettingsProgress();
    return bankCardTypeSettingsLoad;
  }
  function supplierChoices(selectedId, existing) {
    const items = Array.isArray(currencySettings?.suppliers) ? currencySettings.suppliers : [];
    const active = items.filter(item => item.active !== false || item.id === selectedId);
    const choices = active.map(item => [item.id, item.name]);
    if (selectedId && !choices.some(([id]) => id === selectedId)) {
      choices.unshift([selectedId, existing?.supplierName || '已停用供应商']);
    }
    return [['', '请选择供应商'], ...choices];
  }
  function refreshSupplierOptions(form) {
    const select = form?.elements?.['commerce-supplierId'];
    if (!select) return;
    const existing = orders.find(row => row.id === form.elements['commerce-id']?.value);
    const selected = select.value || '';
    select.innerHTML = A.options(supplierChoices(selected, existing), selected);
  }
  function renderSupplierSettings() {
    const view = paymentSettingsView(), ready = paymentSettingsVersion !== null;
    const all = Array.isArray(currencySettings?.suppliers) ? currencySettings.suppliers : [];
    const query = String(view.supplierSearch || '').trim().toLowerCase();
    const status = ['all', 'active', 'inactive'].includes(view.supplierStatus) ? view.supplierStatus : 'all';
    const rows = all.filter(row => (!query || row.name.toLowerCase().includes(query)) &&
      (status === 'all' || (status === 'active' ? row.active !== false : row.active === false)));
    const columns = [
      { id: 'name', label: '供应商名称', long: true },
      { id: 'status', label: '状态', render: row => A.tag(row.active !== false ? '可用' : '已停用', row.active !== false ? 'success' : '') },
      { id: 'actions', label: '操作', action: true, render: row =>
        `<div class="action-links">${A.textAction('修改', 'commerce-supplier-edit', `data-id="${E(row.id)}"`)}${
          A.textAction(row.active !== false ? '停用' : '启用', 'commerce-supplier-toggle', `data-id="${E(row.id)}"`, row.active !== false ? 'danger' : '')}</div>` }
    ];
    const controls = `<div class="toolbar"><div class="toolbar-left"><div class="search-field">${A.icon('search')}
      <input data-auto-search id="commerce-supplier-search" aria-label="搜索供应商" placeholder="搜索供应商名称" value="${E(view.supplierSearch || '')}" /></div>${
      select('supplier-status', [['all', '全部状态'], ['active', '可用'], ['inactive', '已停用']], status, 'aria-label="供应商状态"')}
      </div><div class="toolbar-right">${A.button('刷新', 'commerce-supplier-settings-refresh')}${
        A.button('新增供应商', 'commerce-supplier-add', 'primary', 'plus', localData && !ready ? 'disabled' : '')}</div></div>`;
    const list = !localData || ready ? A.table(columns, A.pageRows(rows), '', 'commerce-suppliers', {
      title: all.length ? '暂无符合条件的供应商' : '暂无供应商',
      description: all.length ? '调整搜索词或状态筛选。' : '点击“新增供应商”，设置外部采购订单可选的供应商。'
    }) + A.pagination(rows.length) : `<div class="panel-body">${paymentSettingsError ? E(paymentSettingsError) : '正在读取供应商设置…'}</div>`;
    return `<div class="design-async-region" data-supplier-settings>${controls}${list}</div>`;
  }
  async function saveSuppliersList(nextSuppliers, message) {
    if (!localData) {
      currencySettings = { ...currencySettings, suppliers: nextSuppliers };
      A.notify(message);
      A.render();
      return true;
    }
    const snapshot = await localData.load('settings');
    const data = snapshot.data || { costSettings: safeClone(costSettings), mailboxTypes: A.modules.operations?.getMailboxTypes?.() || [] };
    const nextData = { ...data, suppliers: nextSuppliers };
    const saved = await localData.save('settings', snapshot.version, nextData, { action: 'suppliers_save' });
    currencySettings = saved.data;
    paymentSettingsVersion = saved.version;
    currencySettingsRevision++;
    priceLoad = null;
    A.notify(message);
    A.render();
    return true;
  }
  function openSupplierEditor(id = '') {
    const all = Array.isArray(currencySettings?.suppliers) ? currencySettings.suppliers : [];
    const existing = id ? all.find(item => item.id === id) : null;
    if (id && !existing) return;
    const key = `commerce-supplier:${id || 'new'}`;
    const draft = S.drafts.get(key) || {};
    A.openDrawer(existing ? '修改供应商' : '新增供应商', '供外部采购订单选择，最多 60 个字。',
      `<form id="commerce-supplier-form" data-commerce-draft="${key}" novalidate>
        <input type="hidden" name="commerce-supplier-id" value="${E(id)}">
        ${field('供应商名称', 'supplier-name', input('supplier-name', draft['commerce-supplier-name'] ?? existing?.name ?? '', 'maxlength="60" required'), true)}
      </form>`,
      A.button('取消', 'drawer-close') + '<button type="submit" form="commerce-supplier-form" class="button primary">保存</button>', key);
  }
  function renderPaymentSettings() {
    if (!paymentSettingsActive()) return A.header('代付国家', '') + A.empty('当前账号无权管理订单设置', '');
    const view = paymentSettingsView(), { tab, product = 'GPT' } = view;
    const apple = tab === 'apple', currency = apple ? view.appleRegion || 'US' : view.currency;
    const navigation = `<div class="tabs" role="tablist" aria-label="订单设置">${paymentSettingsTabs.map(([id, label]) =>
      `<button type="button" class="tab${tab === id ? ' active' : ''}" role="tab" aria-selected="${tab === id}" data-action="commerce-payment-settings-tab" data-tab="${id}">${label}</button>`
    ).join('')}</div>`;
    let body;
    if (tab === 'card-types') {
      body = renderBankCardTypeSettings();
    } else if (tab === 'suppliers') {
      body = renderSupplierSettings();
    } else if (!['paid', 'apple'].includes(tab)) {
      const action = tab === 'sale' ? 'commerce-price-settings' : 'commerce-currency-settings';
      const label = tab === 'sale' ? '套餐售价' : '币种';
      body = `<div class="panel-body"><div class="toolbar-right">${orderSettingsFamilies.map(family =>
        A.button(`${family} ${label}设置`, action, '', 'settings', `data-product="${family}"`)
      ).join('')}</div></div>`;
    } else if (paymentSettingsVersion === null) {
      body = `<div class="panel-body" role="status">${paymentSettingsError
        ? E(paymentSettingsError) + A.button('重试', 'commerce-paid-settings-retry')
        : '正在读取代付价格…'}</div>`;
    } else {
      const key = apple ? `commerce-apple-paid-prices:${product}:${currency}` : paidPricesDraft(product, currency);
      const draft = S.drafts.get(key) || {};
      const prices = apple ? currencySettings?.applePaidPrices?.[product] || {} : orderPaidPrices(product);
      const fields = productPlans[product].map((plan, index) => {
        const id = `paid-price-${index}`;
        const amount = input(id, draft[`commerce-${id}`] ?? prices[plan]?.[currency] ?? '',
          `data-paid-price inputmode="decimal" maxlength="21" aria-label="${E(plan)} 原币代付金额" placeholder="未配置"`);
        const budget = apple ? '' : `<p class="footnote paid-price-budget"><span>人民币预算</span>
          <output data-paid-budget for="commerce-${id}">—</output></p>`;
        return field(plan, id, amount + budget);
      }).join('');
      const rates = `<div class="toolbar-left"><p class="footnote" id="commerce-paid-quote" role="status"></p>
        ${localData ? A.button('刷新汇率', 'commerce-paid-rates-retry') : ''}</div>`;
      body = `<div class="panel-body order-price-groups">
        <div class="commerce-field-grid">
          ${apple ? field('Id地区', 'apple-price-region', select('apple-price-region',
            Object.entries(window.IDAppleFunding?.appleRegions || {}), currency))
            : field('国家／地区', 'paid-country', select('paid-country', countryChoices(), currency))}
          ${field('产品', 'paid-product', select('paid-product', Object.keys(productPlans), product))}
        </div>
        ${paymentSettingsError ? `<p class="footnote" role="status">${E(paymentSettingsError)}</p>` : ''}
        <form id="commerce-paid-prices-form" data-commerce-draft="${key}"${S.drafts.has(key) ? ' data-paid-price-dirty="yes"' : ''} novalidate>
          ${input('paid-price-kind', apple ? 'apple' : 'bank', 'type="hidden"')}
          ${input('paid-price-product', product, 'type="hidden"')}
          ${input('paid-price-currency', currency, 'type="hidden"')}
          ${input('paid-price-version', draft['commerce-paid-price-version'] ?? paymentSettingsVersion, 'type="hidden"')}
          ${priceCurrencyGroup(apple ? 'USD' : currency, apple ? window.IDAppleFunding?.appleRegions[currency] : paymentCountryLabel(currency),
            (apple ? '<p class="footnote">用于苹果 ID 匹配和预计金额。实际扣款按确认的美元实付。</p>' : rates) +
            `<div class="commerce-field-grid paid-price-fields">${fields}</div>`)}
          <div class="form-footer">${A.button('读取最新', 'commerce-paid-settings-reload')}<button type="submit" class="button primary">保存代付价格</button></div>
        </form></div>`;
    }
    return A.header('代付国家', '维护银行卡代付价、银行卡类型、苹果内购美元代付价、套餐售价和订单币种。银行卡类型全站共用，不限定国家；已停用类型仅保留历史记录。') +
      `<section class="panel">${navigation}${body}</section>`;
  }

  function loadPaymentSettings(resetDraft) {
    if (!localData || paymentSettingsLoad) return paymentSettingsLoad;
    paymentSettingsLoad = loadPrices().then(snapshot => {
      if (snapshot) {
        paymentSettingsVersion = snapshot.version;
        paymentSettingsError = '';
        if (resetDraft) {
          const { key, submitted } = resetDraft;
          const form = $('#commerce-paid-prices-form');
          const currentForm = form?.dataset.commerceDraft === key ? form : null;
          const current = currentForm ? readCommerceDraft(currentForm) : S.drafts.get(key);
          if (!current || JSON.stringify(current) === submitted) {
            currentForm?.removeAttribute('data-commerce-draft');
            S.drafts.delete(key);
          }
        }
      } else paymentSettingsError = '代付价格读取失败，请重试。';
      if (paymentSettingsActive() && ['paid', 'apple', 'suppliers'].includes(paymentSettingsView().tab) && !$('#drawer')?.open) {
        saveDrafts();
        A.render();
      }
    }).finally(() => { paymentSettingsLoad = null; });
    return paymentSettingsLoad;
  }

  function updatePaymentBudgets() {
    clearTimeout(paymentExpiryTimer);
    if (!paymentSettingsActive()) return;
    const form = $('#commerce-paid-prices-form'), status = $('#commerce-paid-quote');
    if (!form || !status) return;
    const code = form.elements['commerce-paid-price-currency'].value;
    const row = paymentRates?.rows.find(quote => quote.currency === code);
    const now = paymentRates ? paymentRates.at + performance.now() - paymentRates.received : 0;
    const expiry = Date.parse(row?.expiresAt);
    const valid = row?.status === 'valid' && expiry > now && Number.isFinite(Date.parse(row.at)) &&
      /^\d{1,20}(?:\.\d{1,8})?$/.test(row.rate) && M.units(row.rate, 8) > 0n;
    status.textContent = valid
      ? `每 1 ${code} 折合 ${row.rate} CNY · ${row.source} · ${beijingClock.format(new Date(row.at))}${paymentRateError ? '。' + paymentRateError : ''}`
      : paymentRateError || (
        row?.rate ? '汇率已过期，等待汇率采集更新。' :
          paymentRateLoad ? '正在读取系统汇率…' : '暂无有效汇率，请在汇率采集中核对。');
    const rateUnits = valid ? M.units(row.rate, 8) : 0n;
    const centDivisor = 10n ** 10n; // Four amount decimals and eight rate decimals, rounded once to cents.
    for (const output of form.querySelectorAll('[data-paid-budget]')) {
      const amount = form.elements[output.getAttribute('for')].value.trim();
      output.textContent = valid && amount && amountValid(amount)
        ? `¥ ${M.formatUnits((M.units(amount) * rateUnits + centDivisor / 2n) / centDivisor, 2)}`
        : '—';
    }
    if (valid)
      paymentExpiryTimer = setTimeout(updatePaymentBudgets, Math.min(2_147_000_000, expiry - now + 10));
  }
  function loadPaymentRates() {
    if (!localData || !paymentRatesStale || paymentRateLoad) return paymentRateLoad;
    paymentRatesStale = false;
    paymentRateError = '';
    paymentRateLoad = localData.financeCollection({ tab: 'rates', page: '1', pageSize: '8' }).then(result => {
      if (!Array.isArray(result?.rows) || !Number.isFinite(Date.parse(result.now))) throw new Error();
      paymentRates = { rows: result.rows, at: Date.parse(result.now), received: performance.now() };
    }).catch(() => {
      paymentRateError = '系统汇率读取失败，可点击「刷新汇率」重试。';
    }).finally(() => {
      paymentRateLoad = null;
      updatePaymentBudgets();
      if (paymentRatesStale && paymentSettingsActive()) void loadPaymentRates();
    });
    updatePaymentBudgets();
    return paymentRateLoad;
  }
  async function savePaidPrices(form) {
    if (!paymentSettingsActive() || form.getAttribute('aria-busy') === 'true') return;
    const raw = readCommerceDraft(form), submitted = JSON.stringify(raw), actor = currentOperator().id;
    const code = raw['commerce-paid-price-currency'], product = raw['commerce-paid-price-product'];
    const apple = raw['commerce-paid-price-kind'] === 'apple';
    if (!(apple ? window.IDAppleFunding?.appleRegion(code) : Object.hasOwn(paymentCountries, code)) ||
        !Object.hasOwn(productPlans, product)) return;
    const valid = amount => apple ? amount === '' || window.IDAppleFunding.appleAmountUnits(amount) > 0n : amountValid(amount, true);
    const plans = productPlans[product];
    const amounts = [...form.querySelectorAll('[data-paid-price]')].map(control => {
      const amount = control.value.trim();
      A.setError(control.id, valid(amount) ? '' : apple ? '请输入大于零的美元金额，最多四位小数' : '请输入非负金额，最多四位小数');
      return amount;
    });
    if (amounts.length !== plans.length || amounts.some(amount => !valid(amount))) return;
    form.setAttribute('aria-busy', 'true');
    const feedback = A.beginActionFeedback(form.querySelector('button[type="submit"]'), '正在保存…');
    try {
      const snapshot = localData ? await localData.load('settings') : { version: paymentSettingsVersion, data: currencySettings };
      if (!form.isConnected || currentOperator().id !== actor || !paymentSettingsActive()) return;
      if (snapshot.version !== Number(raw['commerce-paid-price-version']))
        throw new Error('代付价格已在其他页面更新，草稿已保留。请读取最新设置后核对。');
      const next = safeClone(apple ? snapshot.data?.applePaidPrices?.[product] || {} : orderPaidPrices(product, snapshot.data ?? null));
      plans.forEach((plan, index) => { (next[plan] ||= {})[code] = amounts[index]; });
      const data = { ...(snapshot.data || { costSettings: safeClone(costSettings), mailboxTypes: A.modules.operations?.getMailboxTypes?.() || [] }) };
      const [priceKey, action] = apple ? ['applePaidPrices', 'apple_paid_prices_save'] : paidPriceSetting(product);
      data[priceKey] = !apple && product === 'GPT' ? next : { ...data[priceKey], [product]: next };
      const result = localData ? await localData.save('settings', snapshot.version, data, { action })
        : { version: snapshot.version + 1, data };
      const savedPrices = apple ? result.data?.applePaidPrices?.[product] || {} : orderPaidPrices(product, result.data ?? null);
      if (result.version <= snapshot.version || plans.some((plan, index) => savedPrices[plan]?.[code] !== amounts[index]))
        throw new Error('尚未确认代付价格保存成功，请重新读取核对。');
      if (currentOperator().id !== actor) return;
      currencySettingsRevision++;
      priceLoad = null;
      currencySettings = result.data;
      paymentSettingsVersion = result.version;
      const key = form.dataset.commerceDraft;
      const current = form.isConnected ? readCommerceDraft(form) : S.drafts.get(key);
      if (JSON.stringify(current) === submitted) S.drafts.delete(key);
      else if (current) S.drafts.set(key, { ...current, 'commerce-paid-price-version': String(result.version) });
      if (form.isConnected) {
        form.removeAttribute('data-commerce-draft');
        A.render();
      }
      A.notify(`${product} 代付价格已保存`);
    } catch (error) { A.notify(error.message || '代付价格未保存，输入已保留'); }
    finally { form.removeAttribute('aria-busy'); feedback?.finish(); }
  }
  const salePriceTypes = [['orderPrices', '续费售价'], ['stockOrderPrices', '成品号售价']];
  function selectSalePriceGroup(form, type, currency = form.elements['commerce-price-currency'].value) {
    if (!salePriceTypes.some(([key]) => key === type)) return;
    form.elements['commerce-price-type'].value = type;
    form.elements['commerce-price-currency'].value = currency;
    for (const panel of form.querySelectorAll('[data-price-panel]')) panel.hidden = panel.dataset.pricePanel !== type;
    for (const group of form.querySelectorAll('[data-price-group]')) group.hidden = group.dataset.priceGroup !== currency;
    for (const tab of form.parentElement.querySelectorAll('[data-action="commerce-price-type"]')) {
      const selected = tab.dataset.tab === type;
      tab.classList.toggle('active', selected);
      tab.setAttribute('aria-selected', String(selected));
    }
  }
  async function openPrices(product) {
    if (!paymentSettingsActive()) return;
    const route = S.route;
    const context = S.drawerContext;
    const actorId = currentOperator().id;
    const choices = cardPoolProduct(product) ? [product] : ['Claude Pro', 'Claude Max'];
    let snapshot;
    try {
      snapshot = localData ? await localData.load('settings') : { version: 0, data: { ...currencySettings, orderPrices } };
    } catch (error) {
      A.notify(error.message || '未能读取套餐售价，请重试');
      return;
    }
    if (S.route !== route || S.drawerContext !== context || currentOperator().id !== actorId) return;
    currencySettings = snapshot.data || {};
    if (localData) orderPrices = snapshot.data?.orderPrices || {};
    const key = `commerce-prices:${currencyFamily(product).toLowerCase()}`;
    const draft = S.drafts.get(key) || {};
    const activeType = draft['commerce-price-type'] === 'stockOrderPrices' ? 'stockOrderPrices' : 'orderPrices';
    const currencyOptions = currencyChoices(orderCurrencyCodes(product), '', product);
    const savedCurrency = draft['commerce-price-currency'];
    const activeCurrency = currencyOptions.some(([code]) => code === savedCurrency) ? savedCurrency : currencyOptions[0]?.[0];
    const renewalLabel = personalProduct(product) ? '开通／续费' : '续费';
    const types = salePriceTypes.map(([type, label]) => [type,
      type === 'orderPrices' ? `${renewalLabel}售价` : label]);
    const panels = types.map(([type, label]) => {
      const stock = type === 'stockOrderPrices';
      const groups = currencyOptions.map(([currency, name]) => {
        const rows = choices.flatMap(kind => productPlans[kind].map((plan, index) => {
          const fieldId = `${stock ? 'stock-' : ''}price-${kind === 'Claude Max' ? 'max' : 'base'}-${index}-${currency}`;
          const current = draft[`commerce-${fieldId}`] ?? orderPrice(kind, plan, currency, stock ? '成品交付' : '续费');
          return field(plan, fieldId, input(fieldId, current,
            `data-price-type="${type}" data-price-product="${E(kind)}" data-price-plan="${E(plan)}" data-price-currency="${E(currency)}" inputmode="decimal"`));
        })).join('');
        return priceCurrencyGroup(currency, name, `<div class="commerce-field-grid">${rows}</div>`, currency !== activeCurrency);
      }).join('');
      return `<div role="tabpanel" aria-label="${label}" data-price-panel="${type}"${type === activeType ? '' : ' hidden'}>${groups}</div>`;
    }).join('');
    A.openDrawer(`${currencyFamily(product)} 套餐售价设置`, `按币种分别维护${renewalLabel}与成品号售价。切换币种或售价类型会保留输入。录单按业务类型、套餐和币种带入，实际到账后再确认实收。`,
      tabs(types, activeType, 'commerce-price-type', 'aria-label="售价类型"') +
      `<form id="commerce-prices-form" class="form-section order-price-groups" data-commerce-draft="${key}" novalidate>
        ${input('price-version', draft['commerce-price-version'] ?? snapshot.version, 'type="hidden"')}
        ${input('price-type', activeType, 'type="hidden"')}
        <div class="commerce-field-grid">${field('币种', 'price-currency', select('price-currency', currencyOptions, activeCurrency))}</div>
        ${panels}</form>`,
      A.button('关闭', 'drawer-close') + '<button type="submit" form="commerce-prices-form" class="button primary">保存套餐售价</button>', key);
  }
  async function savePrices(form) {
    if (!paymentSettingsActive() || form.getAttribute('aria-busy') === 'true') return;
    const values = [...form.querySelectorAll('[data-price-currency]')];
    const invalid = values.find((node) => !amountValid(node.value.trim(), true));
    if (invalid) {
      selectSalePriceGroup(form, invalid.dataset.priceType, invalid.dataset.priceCurrency);
      A.setError(invalid.id, '请输入非负金额，最多四位小数');
      invalid.focus();
      return;
    }
    const draft = JSON.stringify(readCommerceDraft(form));
    form.setAttribute('aria-busy', 'true');
    const key = form.dataset.commerceDraft;
    const actorId = currentOperator().id;
    const submitted = values.map((node) => ({ ...node.dataset, amount: node.value.trim() }));
    try {
      const version = Number(form.elements['commerce-price-version'].value);
      const snapshot = localData ? await localData.load('settings') : { version, data: { ...currencySettings, orderPrices } };
      if (!form.isConnected || currentOperator().id !== actorId || !paymentSettingsActive()) return;
      if (snapshot.version !== version) {
        form.elements['commerce-price-version'].value = snapshot.version;
        orderPrices = snapshot.data?.orderPrices || {};
        throw new Error('套餐售价已变化，请核对当前输入后重新保存');
      }
      const next = {
        orderPrices: safeClone(snapshot.data?.orderPrices || orderPrices),
        stockOrderPrices: safeClone(snapshot.data?.stockOrderPrices || {})
      };
      for (const { priceType, priceProduct, pricePlan, priceCurrency, amount } of submitted) {
        ((next[priceType][priceProduct] ||= {})[pricePlan] ||= {})[priceCurrency] = amount;
      }
      let savedVersion = version;
      if (localData) {
        const data = snapshot.data || {
          mailboxTypes: A.modules.operations?.getMailboxTypes?.() || [],
          costSettings: safeClone(costSettings)
        };
        const saved = await localData.save('settings', version, { ...data, ...next }, { action: 'order_prices_save' });
        if (saved.version <= version || submitted.some(({ priceType, priceProduct, pricePlan, priceCurrency, amount }) =>
          saved.data?.[priceType]?.[priceProduct]?.[pricePlan]?.[priceCurrency] !== amount))
          throw new Error('尚未确认套餐售价保存成功，请重新读取核对');
        savedVersion = saved.version;
      }
      if (currentOperator().id !== actorId) return;
      currencySettingsRevision++;
      currencySettings = { ...snapshot.data, ...next };
      orderPrices = next.orderPrices;
      paymentSettingsVersion = savedVersion;
      priceLoad = null;
      if (form.isConnected) {
        if (JSON.stringify(readCommerceDraft(form)) === draft) cleanClose(key);
        else {
          form.elements['commerce-price-version'].value = savedVersion;
          saveDrafts();
        }
        const order = $('#commerce-order-form');
        if (order) {
          applyOrderPrice(order);
          saveDrafts();
        }
        A.notify('套餐售价已保存');
      }
    } catch (error) {
      A.notify(error.message || '套餐售价未保存，请重试');
    } finally {
      form.removeAttribute('aria-busy');
    }
  }
  function orderCardPicker(v, hidden, { id = 'cardId', pool = v('product') === 'GPT', optional = false } = {}) {
    const selected = v(id);
    const historical = orders.some(row => row.id === v('id') && (row.paidConfirmed || hasPaymentHistory(row)) &&
      [row.cardId, row.proPoolCardId].includes(selected));
    const choices = cardChoices(pool ? 'GPT' : 'Claude', v('tenantId'), selected, v('proCardNumber'), historical);
    const actions = !localData ? '' : pool
      ? A.button('刷新', 'commerce-order-card-retry', 'compact', '', 'aria-label="刷新银行卡"')
      : A.button('读取', 'commerce-tenant-card-reveal', 'compact', '', 'aria-label="读取完整卡号"');
    const assignment = pool && localData && canManageOrders()
      ? A.button('设置所选卡类型', 'commerce-card-type-assign', 'compact', '', 'data-commerce-card-type-assign hidden') : '';
    const full = !pool && localData ? `<div class="field-row" data-commerce-card-revealed hidden><input type="text" readonly autocomplete="off" aria-label="完整银行卡号" data-commerce-card-number /><div>${A.button('复制', 'commerce-tenant-card-copy', '', '', 'aria-label="复制完整卡号"')}</div></div>` : '';
    const metadata = poolUsage(selected);
    const usage = pool && id === 'cardId' && localData ? `<p class="footnote" data-commerce-pool-usage${metadata ? '' : ' hidden'}>${E(metadata)}</p>` : '';
    const label = id === 'proPoolCardId' ? 'GPT 订阅卡池' : pool ? '银行卡' : '租户银行卡';
    return field('选择银行卡', id, searchableSelect(id, label, choices, selected, actions + assignment) + full + usage,
      !optional, !pool ? '先选租户再搜索名下银行卡。也可直接输入完整卡号。' : '', '', hidden);
  }
  const tenantCardLookups = new WeakMap();
  const normalizeTenantNumber = value => String(value || '').replace(/[\s-]/g, '');
  const validTenantNumber = value => /^\d{12,19}$/.test(normalizeTenantNumber(value));
  const typedTenantCardNumber = input => input?.dataset.fromSelection ? '' : input?.value || '';
  function tenantCardInput(id, { value = '', draft = false } = {}) {
    return input(id, value, `inputmode="numeric" maxlength="32" autocomplete="off" data-tenant-card-input${draft ? '' : ' data-no-draft'}`) +
      '<div class="footnote" data-tenant-card-status role="status" hidden></div>';
  }
  function tenantCardStatus(input, message = '', matches = []) {
    const region = input?.parentElement.querySelector('[data-tenant-card-status]');
    if (!region) return;
    region.hidden = !message;
    region.innerHTML = E(message) + matches.map(match => A.textAction(
      match.cardId ? `查看${match.tenantName || '租户'}银行卡 · ${bankNumberLabel(match.number || normalizeTenantNumber(input.value))}` : `查看原单 ${match.orderNo}`,
      'commerce-tenant-card-locate',
      `data-tenant="${E(match.tenantId || '')}" data-card="${E(match.cardId || '')}" data-order="${E(match.orderId || '')}"`)).join(' ');
  }
  async function locateTenantCard(match) {
    if (match.cardId && match.tenantId) return openTenantCards(match.tenantId, match.cardId);
    if (!match.orderId) return;
    const { route, drawerContext } = S;
    if (!orders.some(row => row.id === match.orderId)) await loadLocalCommerce(true, true);
    if (S.route !== route || S.drawerContext !== drawerContext) return;
    if (orders.some(row => row.id === match.orderId)) orderDetail(match.orderId);
    else A.notify('暂时无法查看原订单，请刷新后重试');
  }
  function setOrderTenantCard(form, match) {
    const tenant = form.elements['commerce-tenantId'];
    const card = form.elements['commerce-cardId'];
    if (![...tenant.options].some(option => option.value === match.tenantId))
      tenant.add(new Option(match.tenantName || '已匹配租户', match.tenantId));
    if (tenant.value !== match.tenantId) form.dataset.tenantCardAutoTenant = match.tenantId;
    tenant.value = match.tenantId;
    const cached = tenantCards.get(match.tenantId) || {};
    const items = (cached.items || []).filter(row => row.id !== match.cardId);
    items.push({ ...match, id: match.cardId });
    tenantCards.set(match.tenantId, { ...cached, items });
    const prior = orders.find(row => row.id === form.elements['commerce-id']?.value);
    const selected = (match.active && !match.used) || prior?.cardId === match.cardId ? match.cardId : '';
    card.innerHTML = A.options(cardChoices('Claude', match.tenantId, selected), selected);
    form.elements['commerce-paymentId'].value = selected ? match.last4 : '';
    for (const id of ['tenantId', 'cardId']) filterPicker(form.querySelector(`[data-commerce-picker="${id}"]`));
    refreshOrderCardType(form);
    A.setError('commerce-tenantId', '', form);
    return Boolean(selected);
  }
  async function lookupTenantCardInput(input) {
    const number = normalizeTenantNumber(input.value);
    const form = input.form, order = input.id === 'commerce-tenantCardNumber';
    if (!localData?.tenantCardAction || !validTenantNumber(number)) return true;
    const previous = tenantCardLookups.get(input);
    if (previous?.timer) clearTimeout(previous.timer);
    const ticket = {};
    tenantCardLookups.set(input, ticket);
    const current = () => input.isConnected && tenantCardLookups.get(input) === ticket &&
      normalizeTenantNumber(input.value) === number && (!order || orderCardSource(form)?.pool === false);
    try {
      const response = await localData.tenantCardAction({ action: 'lookup', number });
      if (!current()) return false;
      const matches = response.matches || [];
      if (!matches.length) {
        tenantCardStatus(input, order ? '未登记。选择租户后，银行卡随订单保存。' : '');
        return true;
      }
      if (order && matches.length === 1 && matches[0].cardId) {
        const matched = setOrderTenantCard(form, matches[0]);
        const status = matched ? '已匹配租户银行卡。' : matches[0].used ? '此卡已使用，请选其他银行卡。' : '此卡当前不可用。';
        tenantCardStatus(input, status, matches);
        if (matched) void loadOrderCards(form, true);
        return matched;
      }
      tenantCardStatus(input, matches.length > 1 ? '此卡号有多条记录，请先核对。' : '已有此银行卡号。', matches);
      return false;
    } catch {
      if (!current()) return false;
      tenantCardStatus(input, '暂时无法查询卡号，请重试。');
      return false;
    }
  }
  function queueTenantCardLookup(input) {
    const previous = tenantCardLookups.get(input);
    if (previous?.timer) clearTimeout(previous.timer);
    tenantCardLookups.delete(input);
    tenantCardStatus(input);
    if (!input.isConnected || !localData || !validTenantNumber(input.value)) return;
    const timer = setTimeout(() => { if (input.isConnected) void lookupTenantCardInput(input); }, 250);
    tenantCardLookups.set(input, { timer });
  }
  function clearRevealedCard(form) {
    const row = form.querySelector('[data-commerce-card-revealed]');
    if (row) {
      row.hidden = true;
      row.querySelector('[data-commerce-card-number]').value = '';
    }
    const number = form.elements['commerce-tenantCardNumber'];
    if (number) {
      number.value = '';
      delete number.dataset.fromSelection;
      queueTenantCardLookup(number);
    }
  }
  async function useTenantCard(form, action) {
    if (!canManageOrders()) return;
    if (orderCardSource(form)?.pool !== false) return;
    const tenantId = form.elements['commerce-tenantId'].value;
    const id = form.elements['commerce-cardId'].value;
    if (!tenantId || !id) {
      A.setError('commerce-cardId', '请先选择租户银行卡');
      return false;
    }
    try {
      const original = orders.find(row => row.id === form.elements['commerce-id']?.value && row.cardId === id && row.tenantId === tenantId);
      const response = action === 'reveal' && validTenantNumber(original?.proCardNumber)
        ? { number: original.proCardNumber } : await localData.tenantCardAction({ action, tenantId, id });
      if (!form.isConnected || form.elements['commerce-tenantId'].value !== tenantId ||
          form.elements['commerce-cardId'].value !== id || orderCardSource(form)?.pool !== false) return;
      if (action === 'copy') await A.copyText(response.number, '银行卡号已复制');
      else if (form.elements['commerce-proMaterialMode'].value === 'tenant_card') {
        const input = form.elements['commerce-tenantCardNumber'];
        input.value = response.number;
        input.dataset.fromSelection = 'true';
        tenantCardStatus(input);
      }
      else {
        const row = form.querySelector('[data-commerce-card-revealed]');
        row.querySelector('[data-commerce-card-number]').value = response.number;
        row.hidden = false;
      }
      A.setError('commerce-cardId', '');
      return true;
    } catch (error) {
      if (form.isConnected) A.setError('commerce-cardId', error.message || '无法读取银行卡，请重试');
      return false;
    }
  }
  async function openTenantCards(tenantId, cardId = '') {
    if (!canManageOrders()) return;
    const route = S.route, actorId = currentOperator().id;
    const context = S.drawerContext;
    try {
      const snapshot = await localData.tenantCards(tenantId);
      if (S.route !== route || S.drawerContext !== context || currentOperator().id !== actorId) return;
      tenantCards.set(tenantId, snapshot);
      const row = tenants.find((tenant) => tenant.id === tenantId);
      const items = snapshot.items || [];
      const kyc = snapshot.kyc;
      const kycLabel = { available: '可认证', locked: '已锁定 · 仍有关联 KYC 账号', review: '待核对历史认证人', inactive: '租户已停用' }[kyc?.status] || '—';
      const kycInfo = `<div class="property-list">${property('KYC 状态', kycLabel)}${
        kyc?.accounts?.length ? property('占用认证资格的账号', kyc.accounts.join('、')) : ''}</div>`;
      const list = items.length ? A.table([
        { id: 'label', label: '银行卡名称', render: (card) => E(card.label || '银行卡') },
        { id: 'last4', label: '银行卡号', mobileSummary: true, render: card => E(bankNumberLabel(card.number)) },
        { id: 'status', label: '状态', render: card => card.used ? '已使用' : card.frozen ? '已冻结' : card.active ? '可使用' : '停用' },
        { id: 'firstUse', label: '首次使用', mobileSummary: true, render: card => E(card.firstUse
          ? [card.firstUse.orderNo, dateInput(card.firstUse.at).replace('T', ' ')].filter(Boolean).join(' · ') : '—') },
        { id: 'actions', label: '操作', action: true, render: (card) => card.active && !card.used
          ? A.textAction('停用', 'commerce-tenant-card-deactivate', `data-id="${E(card.id)}" data-tenant="${E(tenantId)}"`)
          : '—' }
      ], items, '', 'commerce-tenant-cards') : A.empty('暂无银行卡', '登记后可在 Claude 提交订单选择。');
      A.openDrawer('租户银行卡', `${snapshot.tenantName || row?.name || '租户'} · 每个卡号只能使用一次，最多登记 99 张。原 KYC 账号标记为死号后可再次认证。`,
        `${kycInfo}<form id="commerce-tenant-cards-form" novalidate><input type="hidden" name="tenant-id" value="${E(tenantId)}" /><div class="commerce-field-grid">${field('银行卡名称', 'tenant-card-label', input('tenant-card-label', '', 'maxlength="80" placeholder="如银行卡 1"'))}${field('银行卡号', 'tenant-card-number', tenantCardInput('tenant-card-number'), true)}</div></form>${list}`,
        A.button('返回租户资料', 'commerce-contact-detail', '', 'return', `data-kind="tenant" data-id="${E(tenantId)}"`) +
          `<button type="submit" form="commerce-tenant-cards-form" class="button primary" ${items.length >= 99 || row?.active === false ? 'disabled' : ''}>添加银行卡</button>`, 'commerce-tenant-cards');
      if (cardId) {
        const target = $(`#drawer [data-table="commerce-tenant-cards"] [data-row-id="${CSS.escape(cardId)}"]`);
        if (target) {
          target.setAttribute('aria-current', 'true');
          target.tabIndex = -1;
          target.focus({ preventScroll: true });
          target.scrollIntoView({ block: 'nearest' });
        }
      }
    } catch (error) {
      A.notify(error.message || '无法读取租户银行卡，请重试');
    }
  }
  async function changeTenantCard(form, tenantId, id = '') {
    if (!canManageOrders()) return;
    const version = tenantCards.get(tenantId)?.version;
    if (form?.getAttribute('aria-busy') === 'true') return;
    const body = { action: id ? 'deactivate' : 'add', tenantId, version };
    if (id) body.id = id;
    else {
      body.number = normalizeTenantNumber(form.elements['commerce-tenant-card-number'].value);
      body.label = form.elements['commerce-tenant-card-label'].value.trim();
      if (!/^\d{12,19}$/.test(body.number)) {
        A.setError('commerce-tenant-card-number', '请输入有效的银行卡号');
        return;
      }
    }
    const context = S.drawerContext;
    form?.setAttribute('aria-busy', 'true');
    try {
      await localData.tenantCardAction(body);
      if (context === S.drawerContext) await openTenantCards(tenantId);
    } catch (error) {
      A.notify(error.message || '银行卡未保存，请重新核对');
      if (context === S.drawerContext && form?.isConnected && error.matches?.length) {
        tenantCardStatus(form.elements['commerce-tenant-card-number'], error.message, error.matches);
        if (error.matches.length === 1) void locateTenantCard(error.matches[0]);
      }
    } finally {
      form?.removeAttribute('aria-busy');
    }
  }
  function personalEntitlementFields(v, existing) {
    return (existing && existing.entitlementStatus !== 'active' ? field('权益核对', 'entitlementStatus',
      select('entitlementStatus', openingChoices, v('entitlementStatus'))) : '') +
      (v('product') === 'Grok' && existing
        ? input('previousSubscriptionOrderId', existing.previousSubscriptionOrderId || '', 'type="hidden"') +
          input('previousAutoRenew', existing.previousAutoRenew || 'unknown', 'type="hidden"') : '');
  }
  function orderTenantField(v, hidden) {
    return field('租户', 'tenantId', searchableSelect('tenantId', '租户',
      [['', '选择租户'], ...tenants.filter(row => row.active || row.id === v('tenantId')).map(row => [row.id, `${row.name} · ${row.phone}`])],
      v('tenantId'), A.button('新增', 'commerce-quick-tenant', '', 'plus')), false, '', '', hidden);
  }
  function claudeCertificationFields(v, existing) {
    const selected = v('claudeVerifierId');
    const verifier = tenants.find(row => row.id === selected && row.active !== false);
    const choices = [
      ...(existing ? [['keep', existing.verifier ? `保留原认证人 · ${existing.verifier}` : '保留原认证资料']] : []),
      ['', '未登记认证人'],
      ...tenants.filter(row => row.active !== false).map(row => [row.id, row.name])
    ];
    const statuses = [['', '未登记'], '未认证', 'KYC 认证'];
    const previousStatus = existing?.kyc;
    const legacy = previousStatus != null && previousStatus !== '' && !statuses.includes(previousStatus);
    if (legacy) statuses.unshift(['keep', '保留原认证状态']);
    const status = legacy && v('kyc') === previousStatus ? 'keep' : v('kyc');
    return field('认证人', 'claudeVerifierId', searchableSelect('claudeVerifierId', '认证人', choices, selected,
      A.button('新增', 'commerce-quick-tenant', '', 'plus', 'data-target="claudeVerifierId"')), status === 'KYC 认证') +
      field('认证电话', 'verifierPhone', input('verifierPhone',
        selected === 'keep' ? existing?.verifierPhone || '' : verifier?.phone || '', 'readonly')) +
      field('认证状态', 'kyc', select('kyc', statuses, status));
  }
  function keepSavedOption(choices, value, existing) {
    if (!existing || choices.some(option => (Array.isArray(option) ? option[0] : option) === value)) return choices;
    return [[value, value || '未登记'], ...choices];
  }
  function orderPeriodActions(auto) {
    return auto ? '' : [[15, '15分钟前'], [60, '1小时前'], [120, '2小时前']].map(([minutes, label]) =>
      A.button(label, 'commerce-order-start-shortcut', '', '', `data-minutes="${minutes}"`)).join('');
  }
  function orderPeriodFields(v, auto) {
    return A.orderPeriodInputs({ prefix: 'commerce', start: dateInput(v('start')), expiry: dateInput(v('expiry')),
      readOnly: auto, startHelp: '本次实际开通时间，只登记一次。' });
  }
  function orderPaymentFields(v, existing, defaultGptType, separatePeriod) {
    const auto = automaticOrder(existing);
    const apple = v('payment') === '苹果内购';
    const product = v('product'), codes = orderCurrencyCodes(product);
    const personal = personalProduct(product);
    const keepApplePayment = preserveHistoricalApplePayment(existing);
    const paymentLocked = auto || keepApplePayment || (personal && existing && (existing.paidConfirmed || hasPaymentHistory(existing)));
    const proMode = v('proMaterialMode');
    const proChoices = orderMaterialChoices(product, existing);
    const savedCard = existing ? existing.cardId || '' : v(proMode === 'pool_card' ? 'proPoolCardId' : 'cardId');
    const savedTail = existing ? existing.paymentId || '' : v('paymentId');
    const match = appleMatch(v('plan'), v('appleMatchMin'), v('appleMatchMax'));
    const appleSelection = {
      id: existing?.id, product: v('product'), plan: v('plan'), businessType: v('businessType'),
      email: v('email'), customerId: v('customerId'), appleStoreRegion: v('appleStoreRegion'),
      paidAmount: v('paidAmount'), appleMatchMin: match[0], appleMatchMax: match[1],
      ...(personal && { xHandle: v('xHandle'), loginMethod: v('loginMethod'),
        platformAccountId: personalOrderPlatformId(existing, v('personalHistoryId'), v('accountId')) })
    };
    const cardTypeField = orderCardTypeField(v, existing, defaultGptType);
    const materialModeField = field('填写方式', 'proMaterialMode', select('proMaterialMode', proChoices, proMode), false,
      '选择现有银行卡，或手动登记完整卡号。保存后独立保留，卡池删除不影响订单资料。', '', apple);
    return (
      `<div class="commerce-span-all order-payment-options">` +
      (localData && (!existing || (!existing.paidConfirmed && !automaticOrder(existing) && !hasPaymentHistory(existing)))
        ? `<div class="commerce-span-all commerce-cost-strip order-renewal-card-hint" data-order-renewal-card hidden>
        <span data-renewal-hint-status role="status"></span>${A.button('换用银行卡', 'commerce-order-replace-card', '', '', 'hidden')}
        </div>` : '') +
      field(personal ? '充值方式' : '支付方式', 'payment', paymentLocked ? input('payment', v('payment'), 'readonly')
        : select('payment', keepSavedOption(orderPaymentChoices(product, v('plan')), v('payment'), existing), v('payment')), true,
        keepApplePayment ? '补充这笔历史订单的客户或资料时，沿用原付款记录。' : '') +
      field('供应商', 'supplierId', `<div class="field-row">${select('supplierId', supplierChoices(v('supplierId'), existing), v('supplierId'))}${canManageOrders() ? A.button('设置', 'commerce-supplier-settings') : ''}</div>`, true,
        '外部采购必填；可在系统设置的代付国家中维护供应商。', '', v('payment') !== '外部采购') +
      materialModeField + cardTypeField +
      field('银行卡号', 'proCardNumber', input('proCardNumber', v('proCardNumber'),
        'inputmode="numeric" maxlength="32" autocomplete="off"'), false, '', '', apple || proMode !== 'manual_card') +
      (isClaude({ product }) ? orderTenantField(v, apple || !usesOrderTenant(proMode)) : '') +
      (cardPoolProduct(product) ? orderCardPicker(v, apple || (Boolean(proMode) && proMode !== 'pool_card'), { pool: true, optional: true }) : '') +
      (!cardPoolProduct(product) ? orderCardPicker(v, apple || proMode !== 'pool_card', { id: 'proPoolCardId', pool: true, optional: true }) +
        orderCardPicker(v, apple || (Boolean(proMode) && proMode !== 'tenant_card'), { optional: true }) : '') +
      (isClaude({ product }) ? field('银行卡号', 'tenantCardNumber', tenantCardInput('tenantCardNumber'), false,
        '选卡或填写 12 至 19 位完整卡号，二选一。未登记的卡随订单加入所选租户。', '', apple || proMode !== 'tenant_card') : '') +
      input('paymentId', v('paymentId'), `type="hidden" data-saved-card="${E(savedCard)}" data-saved-tail="${E(savedTail)}"`) +
      field('银行卡号', 'selectedCardNumber', `<input id="commerce-selectedCardNumber" readonly autocomplete="off" data-no-draft
        value="${E(savedCard ? bankNumberLabel(orderBankNumber(existing)) : '')}" />`, false, '', '',
        apple || ['manual_card', 'people', 'none', 'tenant_card'].includes(proMode)) +
      field('卡序列号', 'proCardSerial', input('proCardSerial', v('proCardSerial'), 'maxlength="120" autocomplete="off"'),
        false, '选填的业务登记编号，可保留前导零。', '', !orderCardSerialAvailable({ product,
          payment: v('payment'), proMaterialMode: proMode, cardId: v('cardId') })) +
      (window.IDAppleFunding ? field('Id地区', 'appleStoreRegion',
        select('appleStoreRegion', [['', keepApplePayment ? '原单未登记' : '请选择 Id地区'], ...Object.entries(window.IDAppleFunding.appleRegions)],
          v('appleStoreRegion'), keepApplePayment ? 'disabled' : ''), false, '选用系统苹果 ID 时，以该账号的 Id地区为准。', '', !apple) : '') +
      field(
        '苹果 ID',
        'appleIdId',
        (keepApplePayment
          ? select('appleIdId', [[v('appleIdId'), v('appleIdId') ? existing.paymentId || '原单已登记' : '原单未登记']],
            v('appleIdId'), 'disabled')
          : searchableSelect('appleIdId', '苹果 ID', appleOptions(v('appleIdId'), appleSelection), v('appleIdId'))) +
          (window.IDAppleFunding ? '<p class="footnote" data-apple-match-notice aria-live="polite"></p>' : ''),
        false,
        keepApplePayment ? '补资料可直接保存，保留这笔订单的原 Apple ID 和余额记录。' :
          '选用系统苹果 ID 时登记余额流水，已在系统外付款可留空。',
        '',
        !apple
      ) +
      (personal ? field('旧订阅核对', 'appleOriginalVerified',
        `<label class="checkbox-label"><input id="commerce-appleOriginalVerified" name="commerce-appleOriginalVerified" type="checkbox" ${v('appleOriginalVerified') ? 'checked' : ''} />已凭原 App Store 账单核对该付款 ID</label>`, false, '', '', !apple || Boolean(window.IDAppleFunding) || v('businessType') !== '续费') +
        field('旧订阅交易编号', 'appleOriginalReceipt', input('appleOriginalReceipt', v('appleOriginalReceipt'), 'maxlength="160"'),
          false, '', '', !apple || Boolean(window.IDAppleFunding) || v('businessType') !== '续费')
        : window.IDAppleFunding ? '' : field('余额下限（USD）', 'appleMatchMin', input('appleMatchMin', match[0], 'inputmode="decimal"'),
        false, '', '', !apple || v('businessType') === '续费') +
      field('余额上限（USD）', 'appleMatchMax', input('appleMatchMax', match[1], 'inputmode="decimal" placeholder="留空不限"'),
        false, '', '', !apple || v('businessType') === '续费')) +
      (personal ? personalEntitlementFields(v, existing) : '') +
      `</div>` +
      A.orderAmountGroups({
        paidHeading: orderAmountHeading('代付', true, v),
        saleHeading: orderAmountHeading('售卖', false, v),
        paid: field(!auto && gptCardPayment(product, v('payment')) ? '国家／地区' : '代付币种', 'paidCurrency',
          auto || keepApplePayment ? input('paidCurrency', v('paidCurrency') ? currencyLabel(v('paidCurrency')) : '',
            `readonly placeholder="待核对" data-currency-code="${E(v('paidCurrency'))}"`)
            : select('paidCurrency', keepSavedOption(paidCurrencyChoices(product, v('payment'), v('paidCurrency')),
              v('paidCurrency'), existing), v('paidCurrency')), !keepApplePayment) +
          field('实际代付金额', 'paidAmount', orderAmountInput(v, 'paidAmount', auto || keepApplePayment), !keepApplePayment),
        sale: field('售卖币种', 'saleCurrency', select('saleCurrency', keepSavedOption(currencyChoices(codes, v('saleCurrency'), product), v('saleCurrency'), existing), v('saleCurrency')), true) +
          field('售卖金额', 'saleAmount', orderAmountInput(v, 'saleAmount'), true),
        period: separatePeriod ? '' : `<div class="order-financial-group">
          <div class="order-financial-heading"><h3>订阅周期</h3>${auto ? '' : `<div class="order-financial-actions">${orderPeriodActions(auto)}</div>`}</div>
          ${orderPeriodFields(v, auto)}</div>`
      }) +
      (v('claudeRenewalId')
        ? `<div class="commerce-cost-strip commerce-span-all">Claude 快捷续费：当前订阅到期 ${E(orders.find((row) => row.id === v('claudeRenewalId'))?.expiry || '')}，本次新单到期 ${E(v('expiry'))}。原单保持独立可见。</div>`
        : '')
    );
  }
  function orderCostFields(v, existing) {
    return (
      `<details class="commerce-span-all"><summary>订单花费（用于算利润）</summary><div class="commerce-field-grid">` +
      (existing ? field(
        '计算方式',
        'costBasis',
        select('costBasis', keepSavedOption([
          ['standard', '按系统费用规则算'],
          ['actual', '按实际总花费算']
        ], v('costBasis'), existing), v('costBasis')),
        true, '平时用本单记录的费用规则算。已经核对这单一共花了多少钱，再选「按实际总花费算」，并在「更正原因」写清按哪份记录核对的。'
      ) : input('costBasis', 'standard', 'type="hidden"')) +
      field(
        '总花费',
        'actualCostAmount',
        input('actualCostAmount', v('actualCostAmount'), 'inputmode="decimal"'),
        false,
        '填退款前这单一共花了多少，包括这单的邮箱费。比如总共花了 1550 元，后来平台退了一部分，这里仍填 1550。',
        '',
        v('costBasis') !== 'actual'
      ) +
      field(
        '花费币种',
        'actualCostCurrency',
        select('actualCostCurrency', keepSavedOption(currencyChoices(currencies, v('actualCostCurrency'), v('product')), v('actualCostCurrency'), existing), v('actualCostCurrency')),
        false,
        '按总花费原来用的币种选。比如总花费是 1550 元，就选「人民币 CNY」。',
        '',
        v('costBasis') !== 'actual'
      ) +
      (localData ? field(
        '内购花费',
        'appleRecoverableCostAmount',
        input('appleRecoverableCostAmount', v('appleRecoverableCostAmount'), 'inputmode="decimal"'),
        false,
        '填总花费里用于这笔 Apple 内购的金额，币种跟总花费相同。还没回款可以先留空。<br>' +
          '比如总花费 1550 元，其中 1400 元用在这笔内购，这里填 1400。Apple 退回原扣款的一半并确认到账后，这单成本减去 700 元。',
        '',
        v('costBasis') !== 'actual' || v('payment') !== '苹果内购'
      ) : '') +
      field(
        '邮箱花费',
        'emailCostAmount',
        input('emailCostAmount', v('emailCostAmount'), 'inputmode="decimal"'),
        false,
        '按系统费用规则算时，填这单花了多少邮箱费。选库存账号时可带出预设金额，没花钱填 0。按实际总花费算时，把邮箱费算在总花费里即可。'
      ) +
      field(
        '邮箱费币种',
        'emailCostCurrency',
        select('emailCostCurrency', keepSavedOption(currencyChoices(currencies, v('emailCostCurrency'), v('product')), v('emailCostCurrency'), existing), v('emailCostCurrency')),
        false,
        '按邮箱费实际用的币种选。比如邮箱花费是 15 元，就选「人民币 CNY」。没有邮箱花费可跳过。'
      ) +
      (v('product') === 'GPT' && v('payment') === '银行卡'
        ? '<p class="footnote commerce-span-all">一次性虚拟卡的卡号可留空，开卡费按本单规则计一次。已记录的共用卡按成功开通订单分摊。</p>' : '') +
      '</div></details>'
    );
  }
  function orderEditor(orderId, pageProduct = '', workbenchSource = null) {
    const main = Boolean(pageProduct);
    const existing = orders.find((row) => row.id === orderId);
    const previous = workbenchSource?.order;
    if (!main && !existing) {
      A.notify('订单已变化，请重新打开。');
      return '';
    }
    const key = workbenchSource ? `commerce-order:workbench:${previous.id}` : main
      ? (customerEntryPath.test(S.route) ? 'commerce-order:' + S.route : entryDraft(pageProduct))
      : `commerce-order:${orderId}`;
    const legacyDraft = S.drafts.get('commerce-order:new');
    const draft = S.drafts.get(key) || (main && !previous && legacyDraft &&
      entryRoute(legacyDraft['commerce-product']) === entryRoute(pageProduct) ? legacyDraft : {});
    const linkedClaude = isClaude(previous);
    const chooseClaudePlan = !existing && !previous && isClaude({ product: pageProduct });
    const selectedClaudePlan = chooseClaudePlan
      ? claudeOrderPlan(draft['commerce-product'] || pageProduct, draft['commerce-plan'] || '') : '';
    const initialProduct = existing?.product || previous?.product ||
      (chooseClaudePlan && claudeProductForPlan(selectedClaudePlan)) || pageProduct;
    const base = existing || orderDefault(initialProduct);
    if (previous) {
      for (const name of [
        'product',
        'plan',
        'email',
        'tenantId',
        'owner',
        'ownerPhone',
        'payment',
        'supplierId',
        'supplierName',
        'appleStoreRegion',
        'cardTypeId',
        'cardTypeName',
        'paidCurrency'
      ])
        base[name] = previous[name] ?? base[name];
      if (!validOrderEmail(base.email)) base.email = '';
      base.businessType = '续费';
      base.claudeRenewalId = isClaude(previous) ? previous.id : '';
      if (linkedClaude) base.proRenewalSourceVersion = previous.version ?? 0;
      base.start = dateInput(now());
      base.expiry = orderPeriodEnd(base.start, previous);
      base.appleIdId = previous.payment === '苹果内购' ? previous.appleIdId || '' : '';
      base.paymentId = previous.payment === '苹果内购' ? previous.paymentId : '';
      base.accountId = previous.accountId || '';
      base.cardId = '';
      if (previous.payment === '银行卡') {
        base.proMaterialMode = 'none';
        if (proMaterialMode(previous) === 'tenant_card' || previous.cardId?.startsWith('tenant:')) {
          base.cardTypeId = '';
          base.cardTypeName = '';
        }
      }
      base.saleCurrency = previous.saleCurrency || base.saleCurrency;
      base.customerId = customers.some((row) => row.id === workbenchSource.identity) ? workbenchSource.identity : '';
      const contact = customerForOrder(previous, workbenchSource.identity);
      for (const [key] of orderContactFields) base[key] = previous[key] || contact[key];
      if (personalProduct(previous.product)) {
        for (const key of ['xHandle', 'xLinkState', 'loginMethod']) base[key] = previous[key] || base[key];
        base.personalHistoryId = previous.id;
      }
    }
    const originalPlan = linkedClaude ? claudeOrderPlan(previous.product, previous.plan) : draft['commerce-plan'] ?? base.plan;
    const nextPlan = existing || personalProduct(initialProduct) ? originalPlan ?? '' : normalizedPlan(originalPlan);
    const auto = automaticOrder(existing);
    const plan = auto ? existing.plan || ''
      : chooseClaudePlan ? (claudePlans.includes(selectedClaudePlan) ? selectedClaudePlan : '')
      : linkedClaude ? originalPlan
        : existing || orderPlanChoices(initialProduct, nextPlan).includes(nextPlan) ? nextPlan : productPlans[initialProduct][0];
    const draftBusinessType = draft['commerce-businessType'];
    const businessType = previous ? '续费' : existing
      ? existing.businessType || ''
      : orderBusinessTypes(initialProduct).includes(draftBusinessType) ? draftBusinessType : base.businessType;
    const originalAccount = existing?.accountId && A.modules.inventory?.getAsset?.(existing.accountId);
    const lockCustomer = Boolean(workbenchSource || (existing?.accountId && existing.customerId &&
      originalAccount?.source !== '客户提供' &&
      !['客户自有', 'customer'].includes(originalAccount?.accountSource ?? existing.accountSource)));
    const defaultMaterialMode = !previous && main ? 'manual_card' : 'none';
    const keepApplePayment = preserveHistoricalApplePayment(existing);
    const v = (name) =>
      keepApplePayment && historicalApplePaymentFields.includes(name) ? base[name] ?? '' :
      name === 'product' ? initialProduct : name === 'plan' ? plan :
      name === 'businessType' ? businessType :
      name === 'customerId' && lockCustomer ? base.customerId :
      name === 'claudeRenewalId' && linkedClaude ? previous.id :
      name === 'claudeVerifierId' ? draft['commerce-claudeVerifierId'] ?? (existing ? 'keep' : '') :
      name === 'proMaterialMode' ? (draft['commerce-proMaterialMode'] ??
        (existing ? proMaterialMode(existing) : base.proMaterialMode || defaultMaterialMode)) :
      name === 'proPoolCardId' ? (draft['commerce-proPoolCardId'] ??
        (proMaterialMode(existing) === 'pool_card' ? existing.cardId : '')) :
      name === 'cardId' && isClaude(existing) && proMaterialMode(existing) === 'pool_card'
        ? (draft['commerce-cardId'] ?? '') :
      name === 'appleMatchMax' || name === 'appleMatchMin' ? draft[`commerce-${name}`] ?? base[name] :
      name === 'paidAmount' && !existing && !draft['commerce-paidManual'] ?
        (base.payment === '苹果内购' ? window.IDAppleFunding?.applePrice(currencySettings, initialProduct, plan,
          draft['commerce-appleStoreRegion'] ?? base.appleStoreRegion) :
          orderPaidPrices(initialProduct)[plan]?.[draft['commerce-paidCurrency'] ?? base.paidCurrency]) ?? '' :
      name === 'saleAmount' && auto && !orderReceiptRecorded(existing) ?
        (draft['commerce-saleManual'] ? draft['commerce-saleAmount'] || '' : '') :
      name === 'saleAmount' && !existing && !draft['commerce-saleManual'] ?
        orderPrice(initialProduct, plan, draft['commerce-saleCurrency'] || base.saleCurrency, businessType) :
      name === 'appleOriginalVerified'
          ? S.drafts.has(key)
            ? draft[`commerce-${name}`] === 'on'
            : Boolean(base[name])
          : (draft[`commerce-${name}`] ?? base[name] ?? '');
    const product = v('product'),
      customer = customers.find((row) => row.id === v('customerId'));
    const contact = (name) =>
      draft[`commerce-${name}`] ??
      existing?.[name] ??
      base[name] ??
      customer?.[name === 'customerPhone' ? 'phone' : name] ??
      '';
    const claude = isClaude({ product });
    const defaultGptType = main && !existing && !previous && product === 'GPT';
    const supplementalFields = claude ?
      `<div class="commerce-span-all commerce-field-grid" data-claude-certification${v('businessType') === '续费' ? ' hidden' : ''}>${
        claudeCertificationFields(v, existing)}</div>` +
      field('订阅电话', 'phone', input('phone', v('phone'), 'type="tel" maxlength="60"')) : '';
    const saleCurrencyChosen = existing || draft['commerce-saleCurrencyChosen'] === 'yes';
    const identity = orderIdentityFields(v, contact, existing, chooseClaudePlan, linkedClaude,
      main ? draft : null, lockCustomer);
    const identityHelp = '邮箱选填。选择系统库存时登记实际交付。';
    const notes = field('备注', 'notes', `<textarea id="commerce-notes" name="commerce-notes" rows="2">${E(v('notes'))}</textarea>`, false, '', 'commerce-span-all');
    const payment = orderPaymentFields(v, existing, defaultGptType, main) + orderCostFields(v, existing);
    let sections;
    if (main) {
      const supplemental = claude ? `<details class="commerce-span-all"><summary>Claude 补充资料</summary><div class="commerce-field-grid">${supplementalFields}</div></details>` : '';
      sections = A.orderSubmissionSections({ identity, identityHelp, payment,
        period: orderPeriodFields(v, auto) + (workbenchSource
          ? '<p class="inline-notice warning commerce-span-all" data-completed-renewal-time role="status" hidden></p>' : '') +
          supplemental + notes, periodActions: orderPeriodActions(auto) });
    } else {
      const reason = existing ? field('更正原因', 'correctionReason', input('correctionReason',
        draft['commerce-correctionReason'] ?? '修改错误'), true, '', 'commerce-span-all') : '';
      sections = section('01', '客户与账号', identity, identityHelp) + section('02', '金额与订阅周期', payment) +
        (claude ? section('03', '补充资料', supplementalFields) : '') +
        `<div class="commerce-field-grid">${reason}${notes}</div>`;
    }
    const html = `<form id="commerce-order-form"${main ? ' class="order-submission-form"' : ''} data-commerce-draft="${key}"${chooseClaudePlan ? ' data-choose-claude-plan' : ''} novalidate><input type="hidden" id="commerce-id" name="commerce-id" value="${E(existing?.id || '')}" /><input type="hidden" name="commerce-version" value="${E(draft['commerce-version'] || (existing ? existing.version ?? 0 : ''))}" /><input type="hidden" name="commerce-source" value="${E(existing?.source || '管理员手工')}" /><input type="hidden" name="commerce-submissionId" value="${E(draft['commerce-submissionId'] || '')}" /><input type="hidden" name="commerce-expiryManual" value="${E(draft['commerce-expiryManual'] || '')}" /><input type="hidden" name="commerce-emailCostManual" value="${E(draft['commerce-emailCostManual'] || '')}" /><input type="hidden" name="commerce-paidManual" value="${E(draft['commerce-paidManual'] ?? (draft['commerce-paidAmount'] ? 'yes' : ''))}" /><input type="hidden" name="commerce-saleManual" value="${E(draft['commerce-saleManual'] || '')}" /><input type="hidden" name="commerce-saleCurrencyChosen" value="${saleCurrencyChosen ? 'yes' : ''}" /><input type="hidden" id="commerce-claudeRenewalId" name="commerce-claudeRenewalId" value="${E(v('claudeRenewalId'))}" />${workbenchSource ? input('renewalSourceVersion', draft['commerce-renewalSourceVersion'] ?? previous.version ?? 0, 'type="hidden"') : ''}${linkedClaude ? input('proRenewalSourceVersion', v('proRenewalSourceVersion'), 'type="hidden"') : ''}${sections}</form>`;
    const footer = `<button form="commerce-order-form" type="submit" class="button primary">${existing ? '保存修改' : '提交订单'}</button>`;
    if (main)
      return entryWorkspace(`<section class="panel form-panel">${html}<div class="form-footer">${footer}${orderReceiptAction()}</div></section>`, 'order', product);
    A.openDrawer(
      '修改订单资料',
      '更正保留版本、费用和余额台账，不删除真实财务记录。',
      html,
      footer,
      key
    );
    const form = $('#commerce-order-form', $('#drawer') || document);
    if (form) {
      if (personalProduct(product)) updateOrderVisibility(form);
      else updateCustomerEmailHistory(form);
    }
    if (form) void loadOrderOwners(form);
    if (form && v('payment') === '苹果内购' && !keepApplePayment) loadAppleOptions(form);
    if (form && v('payment') === '银行卡') void loadOrderCards(form);
    if (form && v('payment') === '银行卡') void loadOrderCardType(form);
    if (form) void updateRenewalCardHint(form);
    if (form) void loadPrices(form);
    if (form && independentOrderNotes(existing) && !Object.keys(draft).length) {
      const read = () => Object.fromEntries(Object.entries(A.readForm(form)).filter(([key]) =>
        !['commerce-notes', 'commerce-correctionReason'].includes(key)));
      orderNoteFields.set(form, { version: localVersion, order: safeClone(existing), fields: read(), read });
    }
    return '';
  }
  function orderFromForm(form, confirmPayment = false, newCustomer = null) {
    const raw = A.readForm(form),
      order = {};
    for (const [key, inputValue] of Object.entries(raw))
      if (key.startsWith('commerce-') && !['commerce-saleCurrencyChosen', 'commerce-saleManual', 'commerce-emailCostManual', 'commerce-proPoolCardId', 'commerce-card-type-touched', 'commerce-personalHistoryId', 'commerce-submissionId', 'commerce-expiryManual', 'commerce-paidManual', 'commerce-renewalCustomer'].includes(key))
        order[key.slice(9)] = String(inputValue).trim();
    if (form.elements?.['order-customer-entered']) {
      const customer = customers.find(row => row.id === order.customerId);
      // Keep the saved historical representation for a legacy value displayed without edits.
      const entered = JSON.parse(form.elements['order-customer-entered'].value);
      for (const [orderField, customerField] of orderContactFields) {
        if (inlineNumberContacts[customerField])
          order[orderField] = Object.hasOwn(entered, customerField) ? entered[customerField] : customer?.[customerField] || '';
      }
      delete order.customerSource;
      delete order.customerName;
    }
    if (newCustomer) {
      order.customerId = newCustomer.id;
      order.wechat ||= newCustomer.wechat;
    }
    if (form.dataset?.chooseClaudePlan !== undefined)
      order.product = claudeProductForPlan(order.plan) || order.product;
    const existingOrder = orders.find((row) => row.id === order.id);
    const automatic = automaticOrder(existingOrder);
    const newCompletedOrder = confirmPayment && !existingOrder;
    const manualEdit = confirmPayment && !automatic && !existingOrder?.taskId && manualBusinessOrder(existingOrder);
    const recordsPayment = manualEdit && !preserveHistoricalApplePayment(existingOrder) &&
      orderFieldChanged(order, existingOrder, 'paidAmount', 'payment', 'appleIdId') &&
      amountValid(order.paidAmount) && M.compare(order.paidAmount, '0') > 0;
    const recordsReceipt = confirmPayment && (manualEdit || automatic) &&
      raw['commerce-saleManual'] === 'yes' && amountValid(order.saleAmount);
    order.paidConfirmed = Boolean(existingOrder?.paidConfirmed) || newCompletedOrder || recordsPayment;
    order.receiptConfirmed = Boolean(existingOrder?.receiptConfirmed) || newCompletedOrder ||
      recordsReceipt;
    order.costConfirmed = Boolean(existingOrder?.costConfirmed) || newCompletedOrder;
    if (newCompletedOrder) order.entitlementStatus = 'active';
    else if (existingOrder && !order.entitlementStatus) order.entitlementStatus = existingOrder.entitlementStatus;
    order.balanceReversalConfirmed = false;
    const personal = personalProduct(order.product);
    order.accountSource = order.businessType === '成品交付' ? '库存' : '客户自有';
    if (personal) {
      order.entitlementStatus ||= 'pending';
      order.loginMethod = form.elements['commerce-loginMethod']?.value || order.loginMethod;
      if (order.product === 'Grok' && order.email?.startsWith('@'))
        Object.assign(order, window.IDOrderOpening.grokOrderAccount(order.email));
      order.subscriptionSeries = personalSeries(order.product, order.plan);
      const appStore = order.payment === '苹果内购';
      const original = appStore && order.businessType === '续费' ? previousAppleOrder(order) : null;
      order.appleOriginalVerified = appStore && order.businessType === '续费' &&
        raw['commerce-appleOriginalVerified'] === 'on';
      if (!order.appleOriginalVerified) order.appleOriginalReceipt = '';
      order.appleGoogleVerified = appStore && order.product === 'Gemini' &&
        (confirmPayment || Boolean(existingOrder?.appleGoogleVerified) ||
          Boolean(original?.appleGoogleVerified && order.appleIdId === original.appleIdId));
      if (order.businessType !== '成品交付' && order.businessType !== '续费') order.accountId = '';
      const past = orders.find(row => row.id === value(raw, 'personalHistoryId'));
      const platformId = personalOrderPlatformId(existingOrder, past?.id, order.accountId);
      if (platformId) order.platformAccountId = platformId;
      order.previousOrderId = existingOrder?.previousOrderId || (order.businessType === '续费' && past &&
        past.customerId === order.customerId && personalSeries(past.product, past.plan) === order.subscriptionSeries &&
        sameSubscriptionAccount(past, order) ? past.id : '');
      if (order.accountId) order.accountSource = '库存';
    } else if (order.businessType !== '成品交付') {
      order.accountId = existingOrder?.accountId || '';
      if (order.accountId) order.accountSource = '库存';
    }
    if (!existingOrder) {
      const preserveCost = order.accountId || order.claudeRenewalId || raw['commerce-emailCostManual'];
      order.emailCostAmount = (preserveCost && order.emailCostAmount) || '0';
      order.emailCostCurrency = (preserveCost && order.emailCostCurrency) || 'CNY';
    } else {
      for (const key of ['start', 'expiry']) {
        if (order[key] === dateInput(existingOrder[key])) order[key] = existingOrder[key] ?? '';
      }
    }
    if (localData && (order.costBasis !== 'actual' || order.payment !== '苹果内购'))
      order.appleRecoverableCostAmount = '';
    if (order.payment === '苹果内购') {
      const wallet = A.modules.appleBalance?.get?.(order.appleIdId);
      const selectedRegion = form.elements['commerce-appleStoreRegion']?.value || wallet?.appStoreRegion;
      if (selectedRegion) order.appleStoreRegion = selectedRegion;
      order.cardId = '';
      if (!existingOrder || existingOrder.payment !== order.payment) order.paidCurrency = 'USD';
      order.paymentId = wallet?.email || existingOrder?.paymentId || '';
      if ((newCompletedOrder || recordsPayment) && !order.appleIdId) order.externalApplePayment = true;
    } else order.appleIdId = '';
    if (cardPoolProduct(order.product)) {
      order.tenantId = '';
      order.ownerPhone = '';
      order.verifier = '';
      order.verifierPhone = '';
      order.phone = '';
      order.kyc = existingOrder?.kyc || '';
    }
    if (isClaude(order)) {
      order.ownerPhone = existingOrder?.ownerPhone || '';
      const renew = order.businessType === '续费';
      if (order.kyc === 'keep') order.kyc = existingOrder?.kyc ?? '';
      const keep = order.claudeVerifierId === 'keep' || renew;
      if (keep) {
        delete order.claudeVerifierId;
        order.verifier = existingOrder?.verifier || '';
        order.verifierPhone = existingOrder?.verifierPhone || '';
        if (renew) order.kyc = existingOrder?.kyc || '';
      } else {
        const verifier = tenants.find(row => row.id === order.claudeVerifierId && row.active !== false);
        order.verifier = verifier?.name || '';
        order.verifierPhone = verifier?.phone || '';
      }
    }
    const poolCardField = cardPoolProduct(order.product) ? 'cardId' : 'proPoolCardId';
    if (confirmPayment && !automatic && order.payment === '银行卡' &&
        (existingOrder?.source === '管理员手工' || !existingOrder) &&
        !existingOrder?.cardId && !existingOrder?.proCardNumber && !existingOrder?.paymentId) {
      const empty = {
        manual_card: !order.proCardNumber,
        pool_card: !value(raw, poolCardField),
        tenant_card: !order.cardId && !order.tenantCardNumber
      };
      if (empty[order.proMaterialMode]) order.proMaterialMode = 'none';
    }
    const mode = proMaterialMode(order);
    if (mode) {
      if (mode === 'pool_card') {
        order.cardId = value(raw, poolCardField);
        order.paymentId = cardTail(cards().find(row => row.id === order.cardId)) ||
          (existingOrder?.cardId === order.cardId ? existingOrder.paymentId : '');
      } else if (mode !== 'tenant_card') {
        order.cardId = '';
        order.paymentId = '';
      }
      if (mode === 'manual_card') {
        order.proCardNumber = String(order.proCardNumber || '').replace(/[\s-]/g, '');
        order.paymentId = order.proCardNumber.slice(-4);
      }
      if (mode === 'tenant_card' && order.tenantCardNumber) {
        order.tenantCardNumber = normalizeTenantNumber(typedTenantCardNumber(form.elements['commerce-tenantCardNumber']));
        if (validTenantNumber(order.tenantCardNumber)) order.paymentId = order.tenantCardNumber.slice(-4);
      }
    }
    if (isClaude(order) && (!usesOrderTenant(mode) || order.payment !== '银行卡'))
      order.tenantId = existingOrder?.tenantId || '';
    pruneProMaterialFields(order);
    if (order.payment === '外部采购') {
      order.supplierId = String(order.supplierId || '').trim();
      const matched = (currencySettings?.suppliers || []).find(item => item.id === order.supplierId);
      order.supplierName = matched?.name || (existingOrder?.supplierId === order.supplierId ? existingOrder.supplierName : '') || '';
    } else {
      delete order.supplierId;
      delete order.supplierName;
    }
    if (order.payment !== '银行卡') order.cardTypeId = '';
    else if (mode === 'tenant_card') order.cardTypeId = tenantBankCardType().id;
    else if (value(raw, 'card-type-touched') !== 'yes' && (existingOrder?.cardId || '') !== (order.cardId || '')) {
      const usesDefault = form.elements['commerce-cardTypeId']?.dataset?.defaultGptType !== undefined &&
        order.cardTypeId && order.cardTypeId === defaultGptCardTypeId() && !assignedBankCardTypeId(order.cardId);
      if (!usesDefault) delete order.cardTypeId;
    }
    if (existingOrder) {
      order.source = existingOrder.source;
      order.owner = existingOrder.owner || '';
      if (Object.hasOwn(existingOrder, 'ownerId')) order.ownerId = existingOrder.ownerId;
      else delete order.ownerId;
    } else {
      const operator = currentOperator();
      order.ownerId = form.querySelector?.('select#commerce-ownerId')?.value || order.ownerId || operator.id;
      order.owner = order.ownerId === operator.id ? operator.name :
        orderOwners.find(row => row.id === order.ownerId)?.name || '';
    }
    if (preserveHistoricalApplePayment(existingOrder)) {
      for (const field of historicalApplePaymentFields) {
        if (Object.hasOwn(existingOrder, field)) order[field] = existingOrder[field];
        else delete order[field];
      }
    }
    if (automatic) {
      for (const key of ['source', 'product', 'businessType', 'email', 'plan', 'payment', 'paymentId', 'cardId',
        'paidAmount', 'paidCurrency', 'start', 'expiry', 'paidConfirmed'])
        order[key] = existingOrder[key];
      if (!orderReceiptRecorded(order) && confirmPayment) order.saleAmount = existingOrder.saleAmount || '';
    }
    if (!existingOrder && isClaude(order) && order.businessType === '续费' && order.claudeRenewalId) {
      order.proRenewalSourceId = order.claudeRenewalId;
      order.proRenewalSourceVersion = Number(order.proRenewalSourceVersion);
    } else {
      delete order.proRenewalSourceVersion;
    }
    order.includeIssueFee = Boolean(cardPoolProduct(order.product) && order.payment === '银行卡' &&
      order.cardId && order.paidConfirmed && order.costBasis === 'standard' &&
      !cardIssueRecorded(order.cardId, order.id) && (cards().find((card) => card.id === order.cardId)?.usageCount || 0) === 0);
    return order;
  }
  function openRenewalEntry(id) {
    A.go(renewalOrderPrefix + encodeURIComponent(id), { orderReturnRoute: S.route });
  }
  function renewalReturnAction() {
    const route = window.history?.state?.orderReturnRoute;
    const labels = { 'orders/claude': '返回 Claude 订单', 'subscriptions/apple-ids': '返回苹果 ID 管理',
      'subscriptions/bank-cards': '返回订阅银行卡' };
    return Object.hasOwn(labels, route) && A.canVisit(route) ? routeButton(labels[route], route, '', 'return')
      : routeButton('返回续费管理', renewalHome, '', 'return');
  }
  function workbenchOrderSource(route, reminderOnly = false) {
    if (!canManageOrders() || !route.startsWith(renewalOrderPrefix)) return null;
    const id = route.slice(renewalOrderPrefix.length);
    const projection = renewalProjection();
    const reminder = projection.reminders.find(row => encodeURIComponent(row.order.id) === id);
    if (reminder) return reminder.state === 'processed' ? null : reminder;
    if (reminderOnly) return null;
    const current = projection.rows.find(row => encodeURIComponent(row.order.id) === id);
    if (current && current.order.customerId && !current.order.cancelled && !current.order.subscriptionEnded &&
        !endedInventoryOrder(current.order) && !projection.rows.some(row => row !== current &&
          row.subscription === current.subscription && row.expiry > current.expiry && !row.order.cancelled && !row.order.subscriptionEnded))
      return current;
    const order = orders.find(row => encodeURIComponent(row.id) === id && row.payment === '苹果内购' &&
      row.paidConfirmed && !row.cancelled && !row.subscriptionEnded && !endedInventoryOrder(row));
    const index = appleIndex();
    return order && index && window.IDAppleFunding.appleBinding(index, order).id === order.appleIdId
      ? { order, identity: order.customerId, state: 'apple-funding' } : null;
  }
  function completedRenewalHealth(order) {
    if (!order) return null;
    const inventory = A.modules.inventory;
    const summary = inventory?.accountSummary?.(order.accountId) ||
      (!personalProduct(order.product) ? inventory?.accountSummaryForEmail?.(order.email, order.product) : null);
    return summary?.systemOwned && (order.accountId || summary.customerId === order.customerId ||
      summary.orders?.some(row => row.id === order.id)) ? summary.completedRenewalHealth : null;
  }
  function updateCompletedRenewalTimeHelp(form) {
    const notice = $('[data-completed-renewal-time]', form);
    if (!notice) return;
    const health = completedRenewalHealth(workbenchOrderSource(S.route)?.order);
    notice.hidden = !health;
    if (health) {
      const before = Number.isFinite(health.before) ? dateInput(new Date(health.before).toISOString()).replace('T', ' ') : '';
      notice.textContent = before ? `原库存账号当前为${health.status}。请填写早于 ${before}（北京时间）的实际开通时间。`
        : `原库存账号当前为${health.status}，异常时间未记录。请先核对原单和开通凭据。`;
    }
  }
  const renewalCardHints = new WeakMap();
  function renewalCardSource(order) {
    if (order.businessType !== '续费' || order.payment !== '银行卡' || !order.customerId) return;
    return orders.filter(row => row.id !== order.id && row.customerId === order.customerId && !row.cancelled && !row.subscriptionEnded &&
      !endedInventoryOrder(row) && sameSubscriptionAccount(order, row) &&
      (row.paidConfirmed || hasPaymentHistory(row) ||
        (automaticOrder(row) && Number.isFinite(parseDate(row.rechargeCompletedAt)))))
      .sort((a, b) => (parseDate(b.expiry) || 0) - (parseDate(a.expiry) || 0) ||
        (parseDate(b.start) || 0) - (parseDate(a.start) || 0) || (parseDate(b.createdAt) || 0) - (parseDate(a.createdAt) || 0))[0];
  }
  async function updateRenewalCardHint(form, force = false) {
    const hint = $('[data-order-renewal-card]', form);
    if (!hint || !localData?.renewalCardStatus) return;
    const entry = orderFromForm(form);
    const selected = entry.payment === '银行卡' ? workbenchOrderSource(S.route)?.order : null;
    const order = selected || renewalCardSource(entry);
    if (order?.payment !== '银行卡') {
      renewalCardHints.delete(form);
      hint.hidden = true;
      return;
    }
    const key = [currentOperator().id, order.id, order.version].join(':');
    if (!force && renewalCardHints.get(form)?.key === key) return;
    const request = { key, order };
    renewalCardHints.set(form, request);
    hint.hidden = false;
    const status = $('[data-renewal-hint-status]', hint);
    status.textContent = '正在核对上次用卡…';
    const change = $('[data-action="commerce-order-replace-card"]', hint);
    change.hidden = true;
    let card;
    try {
      if (selected && localData.renewalCard) {
        const data = await localData.renewalCard({ action: 'prepare', orderId: order.id });
        if (data?.orderId === order.id) card = { ...data, hasCard: data.hasCard };
      } else {
        const data = await localData.renewalCardStatus(order.id, order.version);
        if (data?.order?.id === order.id) card = data.order.card;
      }
    } catch {
      // The current availability is unknown until a successful readback.
    }
    if (!hint.isConnected || renewalCardHints.get(form) !== request) return;
    request.availability = card?.availability || 'review';
    const type = card?.typeName || order.cardTypeName || '';
    const number = card?.number || (selected ? '' : orderBankNumber(order));
    status.innerHTML = card?.hasCard === false ? '本订阅未绑定续费用卡。' : `<strong>${E([selected ? '续费用卡' : '原卡', type, bankNumberLabel(number)].filter(Boolean).join(' · '))}</strong> ${
      cardAvailabilityTag(request.availability)}${request.availability === 'frozen' || blockedCard(request.availability) ? ' <span>请更换可用银行卡</span>' : ''}`;
    change.textContent = card?.hasCard === false ? '填写本次用卡' : '换用银行卡';
    change.hidden = false;
  }
  function focusReplacementCard(form) {
    const mode = form.elements['commerce-proMaterialMode'];
    if (!mode) return;
    if (['none', 'people'].includes(mode.value) || (!mode.value && !orderCardSource(form))) {
      mode.value = 'manual_card';
      updateOrderVisibility(form);
    }
    const source = orderCardSource(form);
    const field = form.elements['commerce-' + (source?.field || 'proCardNumber')];
    const picker = field?.closest('.commerce-search-picker');
    const target = picker?.querySelector('.commerce-picker-trigger') || field;
    if (source && field?.value === renewalCardHints.get(form)?.order.cardId) {
      field.value = '';
      refreshOrderCardSelection(form);
      refreshPoolUsage(form);
      clearRevealedCard(form);
      if (picker) filterPicker(picker.querySelector('[data-commerce-picker]'));
    }
    target?.focus();
    if (target?.tagName === 'INPUT') target.select();
    saveDrafts();
  }
  const entryViewKey = (kind, product) => `commerce-entry-records:${kind}:${currencyFamily(product)}`;
  function entryView(kind, product) {
    const key = entryViewKey(kind, product);
    if (!S.drafts.has(key)) S.drafts.set(key, {
      period: 'all', from: '', to: '', query: '', page: 1, pageSize: window.IDPagination.defaultPageSize
    });
    return S.drafts.get(key);
  }
  function filterDates(preset, from, to) {
    return preset && preset !== 'all' && preset !== 'custom'
      ? window.IDDateFilter.range(preset, orderEvaluationTime()) : { from, to };
  }
  function entryRecordRows(kind, product, view) {
    const rows = kind === 'order' ? orders.filter(row => currencyFamily(row.product) === currencyFamily(product))
      : kind === 'tenant' ? tenants : customers;
    const { from, to } = filterDates(view.period, view.from, view.to);
    return rows.filter(row => {
      if (view.period === 'all') return true;
      const timestamp = parseDate(row.createdAt);
      if (!Number.isFinite(timestamp)) return false;
      const day = beijingClock.format(timestamp).slice(0, 10);
      return (!from || day >= from) && (!to || day <= to);
    }).sort((a, b) =>
      (parseDate(b.createdAt) || 0) - (parseDate(a.createdAt) || 0) || String(b.id).localeCompare(String(a.id))
    );
  }
  function entryRecordList(kind, product) {
    const view = entryView(kind, product);
    const terms = contactKey(view.query).split(/\s+/).filter(Boolean);
    const recentOrderEntry = kind === 'order' && isOrderEntry(S.route);
    const rows = entryRecordRows(kind, product, view);
    const contacts = new Map(customers.map(row => [row.id, row]));
    const plans = new Map();
    if (kind !== 'order') for (const order of orders) {
      const id = kind === 'tenant' ? order.tenantId : order.customerId;
      if (!id || !order.plan) continue;
      if (!plans.has(id)) plans.set(id, new Set());
      plans.get(id).add([order.product, order.plan].filter(Boolean).join(' · '));
    }
    const records = [];
    for (const row of rows) {
      const contact = kind === 'order' ? contacts.get(row.customerId) : row;
      const name = contact?.name || (kind === 'order' ? '待补充客户' : '未命名资料');
      const plan = kind === 'order' ? [row.product, row.plan].filter(Boolean).join(' · ') : [...(plans.get(row.id) || [])].join('、');
      const channels = customerChannels.map(([key, label]) => [key, key === 'wechat' ? '微信' : label,
        kind === 'order' ? orderContactValue(row, contact, key) : String(row[key] ?? '').trim()]);
      if (terms.length) {
        const fields = [name, plan, row.notes, ...(kind === 'order' ? [row.orderNo, orderIdentity(row), row.payment] : [])]
          .map(value => contactKey(value));
        for (const [key, , value] of channels) {
          if (value) fields.push(contactKey(value), contactKey(value, key));
        }
        if (!terms.every(term => fields.some(value => value.includes(term)))) continue;
      }
      const timestamp = parseDate(row.createdAt);
      records.push({
        id: row.id,
        name,
        contact: channels.filter(([, , value]) => value).map(([, label, value]) => `${label}：${maskContact(value)}`).join('；'),
        plan,
        ...(kind === 'order' ? { payment: row.payment || '' } : {}),
        notes: row.notes || '',
        submittedAt: Number.isFinite(timestamp) ? beijingClock.format(timestamp) : '时间未记录'
      });
    }
    const hasContact = recentOrderEntry || records.some(row => row.contact);
    const columns = [
      { id: 'name', label: kind === 'tenant' ? '租户' : '客户', long: true },
      ...(hasContact ? [{ id: 'contact', label: '联系方式',
        render: row => `<span class="table-value-ellipsis entry-contact-summary">${E(row.contact || '—')}</span>` }] : []),
      { id: 'plan', label: recentOrderEntry ? '套餐' : '订阅套餐', long: true,
        render: row => E(row.plan || '—'),
        headerHelp: kind === 'order'
          ? '本条订单登记的产品与套餐。' : '按已关联订单展示登记的产品与套餐，不代表当前订阅仍然有效；开通证据在历史开通业务中查看。' },
      ...(kind === 'order' ? [{ id: 'payment', label: '支付方式', render: row => E(row.payment || '—') }] : []),
      { id: 'notes', label: '备注', long: true, render: row => E(row.notes || '—') },
      { id: 'submittedAt', label: '提交时间' },
      { id: 'actions', label: '操作', action: true, render: row => `<div class="action-links">${
        A.textAction('详情', kind === 'order' ? 'commerce-order-detail' : 'commerce-contact-detail',
          `data-id="${E(row.id)}" data-kind="${kind}" aria-label="查看${E(row.name)}的录入记录"`)
      }${kind === 'order' ? '' : contactRecordActions(row.id, kind === 'tenant')}</div>` }
    ];
    view.page = Math.min(view.page, Math.max(1, Math.ceil(records.length / view.pageSize)));
    return A.table(columns, records.slice((view.page - 1) * view.pageSize, view.page * view.pageSize),
      '', `commerce-entry-${kind}-${currencyFamily(product)}`, {
        title: terms.length ? '没有匹配的记录' : view.period === 'all' ? '暂无录入记录' : '所选时间暂无录入记录',
        description: terms.length ? '可试试更短的关键词，或调整日期范围。' :
          view.period === 'all' ? '保存资料后可在这里查看。' : '可切换全部或调整日期范围。'
      }, undefined, { showAllMobileFields: recentOrderEntry }) + window.IDPagination.render({ id: 'commerce-entry-records', ...view, total: records.length });
  }
  function entryRecordFilters(kind, product) {
    const view = entryView(kind, product);
    const id = 'commerce-entry-date-' + S.route.replace(/[^a-zA-Z0-9_-]/g, '-');
    return `<div class="entry-record-filters">${window.IDDateFilter.render({ id, value: view.period,
      from: view.from, to: view.to, all: true, compact: true, label: '录入时间', now: orderEvaluationTime(),
      onSelect: applyEntryPeriod })}</div>`;
  }
  function entryWorkspace(form, kind, product = '') {
    const pending = localData && localPhase !== 'ready';
    const title = kind === 'order' ? '最近订单' : kind === 'tenant' ? '最近租户' : '最近客户';
    const searchFields = kind === 'order' ? '客户姓名、联系方式、订单号、订阅账号、套餐、支付方式或备注' : '姓名、联系方式、关联套餐或备注';
    const description = `支持按${searchFields}模糊搜索，可同时按北京时间筛选提交时间。显示当前权限内${kind === 'order' ? currencyFamily(product) + ' 的' : ''}记录，默认按最新录入排序，支持分页。列表显示已填写渠道的脱敏值，点击详情查看完整联系方式及快捷操作。刷新和翻页不会清空左侧输入。`;
    const searchLabel = `搜索${title}`;
    const query = entryView(kind, product).query;
    const mobileView = A.state.drafts.get(`mobile-entry:${A.state.route}`)?.view === 'records' ? 'records' : 'form';
    const unified = kind === 'order';
    const mobileControl = unified
      ? `<div class="panel order-entry-mobile-switch" data-entry-switch-view="form"><strong>填写订单资料</strong>${
        A.button(title, 'mobile-entry-view', '', 'chevron', 'data-view="records" data-entry-switch-view="form"')}</div>`
      : `<div class="entry-mobile-tabs" role="tablist" aria-label="录入与最近记录"><button type="button" class="tab" role="tab" data-action="mobile-entry-view" data-view="form" aria-selected="${mobileView === 'form'}">填写资料</button><button type="button" class="tab" role="tab" data-action="mobile-entry-view" data-view="records" aria-selected="${mobileView === 'records'}">${title}</button></div>`;
    const periods = entryRecordFilters(kind, product);
    return `<div class="commerce-entry-layout${unified ? ' order-submission-entry' : ''}" data-mobile-view="${mobileView}">${unified ? '' : mobileControl}
      <div class="commerce-entry-columns">${unified ? mobileControl : ''}${form}
      <aside class="panel entry-records" id="commerce-entry-records" data-kind="${kind}" data-product="${E(product)}" aria-labelledby="entry-records-title">
        <div class="panel-heading">
          <div class="entry-record-context" ${pending ? 'inert' : ''}><div class="section-title-row"><h2 id="entry-records-title">${title}</h2>${A.titleInfo(title, description, 'entry-records-help')}</div>
            ${periods}</div>
          ${unified ? A.button('返回填写', 'mobile-entry-view', 'order-entry-return', 'return', 'data-view="form" data-entry-switch-view="records"') : ''}
          <div class="entry-record-actions" ${pending ? 'inert' : ''}><div class="search-field entry-record-search">${A.icon('search')}<input type="search" data-auto-search id="commerce-entry-search" aria-label="${searchLabel}" placeholder="${unified ? '搜索订单' : searchLabel}" value="${E(query)}" autocomplete="off" /></div>
            ${localData ? A.button('刷新', 'commerce-entry-refresh', 'compact', '', 'aria-label="刷新最近录入记录"') : ''}</div></div>
        <div class="entry-record-region design-async-region"><div data-entry-progress role="status" hidden></div><div class="entry-record-list">${pending
          ? entryLoadingState(title) : entryRecordList(kind, product)}</div></div>
        <p class="entry-record-error" data-entry-error role="status" hidden></p>
      </aside></div></div>`;
  }
  function entryLoadingState(label) {
    const failed = localPhase === 'error';
    return A.loadingState(failed ? `${label}读取失败，请重试。` : `正在读取${label}…`, {
      failed, actions: failed ? A.button('重新读取', 'commerce-local-retry', 'primary') : ''
    });
  }
  function updateEntryRecords(panel = $('#commerce-entry-records', A.activePageRegion?.())) {
    if (!panel || panel.querySelector('[data-initial-state]')) return;
    const list = panel.querySelector('.entry-record-list');
    const content = entryRecordList(panel.dataset.kind, panel.dataset.product);
    if (list.innerHTML !== content) list.innerHTML = content;
  }
  function bindEntryRecords() {
    const panel = $('#commerce-entry-records', A.activePageRegion?.());
    if (!panel || panel.dataset.bound || localData && localPhase !== 'ready') return;
    panel.dataset.bound = 'true';
    panel.querySelector('#commerce-entry-search').addEventListener('input', event => {
      const view = entryView(panel.dataset.kind, panel.dataset.product);
      if (view.query === event.target.value) return;
      view.query = event.target.value;
      view.page = 1;
      updateEntryRecords(panel);
    });
    panel.addEventListener('id-pagination-change', event => {
      if (event.detail.id !== 'commerce-entry-records') return;
      event.stopPropagation();
      const view = entryView(panel.dataset.kind, panel.dataset.product);
      view.page = event.detail.page;
      view.pageSize = event.detail.pageSize;
      updateEntryRecords(panel);
    });
  }
  function applyEntryPeriod({ preset, from, to }) {
    const panel = $('#commerce-entry-records', A.activePageRegion?.());
    if (!panel) return;
    const view = entryView(panel.dataset.kind, panel.dataset.product);
    Object.assign(view, { period: preset, page: 1, ...(preset === 'custom' ? { from, to } : {}) });
    panel.querySelector('.entry-record-filters').outerHTML = entryRecordFilters(panel.dataset.kind, panel.dataset.product);
    updateEntryRecords(panel);
  }
  async function refreshEntryRecords(button) {
    const panel = button.closest('#commerce-entry-records');
    if (!panel || !localData) return;
    const error = panel.querySelector('[data-entry-error]');
    error.hidden = true;
    const read = A.beginRegionRead(panel.querySelector('.entry-record-region'), panel.querySelector('[data-entry-progress]'), { refreshButton: button });
    const ok = await loadLocalCommerce(true, true);
    if (read.current() && !ok) {
      error.textContent = '刷新失败，已保留上次记录。请重试。';
      error.hidden = false;
    }
    read.finish();
  }
  function renderOrderPage() {
    const renewal = S.route.startsWith(renewalOrderPrefix);
    const source = renewal ? workbenchOrderSource(S.route) : null;
    const route = sourceProductRoute(S.route) || S.route;
    const fromCustomer = customerEntryPath.test(S.route);
    const customerDraft = fromCustomer && S.drafts.get('commerce-order:' + S.route);
    const product = source?.order.product || customerDraft?.['commerce-product'] || personalEntries[route] ||
      (route === claudeOrderRoute ? 'Claude Pro' : 'GPT');
    const back = renewal ? renewalReturnAction() : fromCustomer
      ? routeButton('返回客户查询', 'workspace/customer-query', '', 'return') : '';
    const header = A.header('订单提交', '已收款并开通后登记。填写客户姓名、两笔金额和订阅周期，联系方式、邮箱及银行卡均可留空。',
      back, renewal ? '续费录单' : '订单工作台');
    const receipt = (renewal || fromCustomer) && orderReceiptAction();
    if (receipt) return header + `<section class="panel panel-body">${receipt}</section>`;
    if (renewal && !source) return header + `<section class="panel">${A.empty('续费提醒已变化', '请返回续费管理查看最新状态。')}</section>`;
    if (source) {
      const version = S.drafts.get('commerce-order:workbench:' + source.order.id)?.['commerce-renewalSourceVersion'];
      if (version != null && Number(version) !== (source.order.version ?? 0)) return header +
        `<section class="panel panel-body">${A.empty('原订单资料已变化', '重新带入最新原单将替换这笔未提交的续费草稿。')}
          ${A.button('重新带入最新原单', 'commerce-reload-renewal', 'primary')}</section>`;
    }
    if (fromCustomer && !customerDraft) {
      const message = customerPrefillRead?.route === S.route && customerPrefillRead.error;
      return header + `<section class="panel panel-body">${message
        ? A.empty('无法带入客户资料', message) + A.button('重新读取', 'commerce-retry-customer-prefill')
        : A.loadingState('正在读取客户资料…')}</section>`;
    }
    return header + orderEditor('', product, source);
  }
  function orderSourceLegend() {
    return `<details class="title-help order-source-help"><summary aria-label="订单来源颜色说明" aria-controls="order-source-note">
      <i data-order-source="recharge" aria-hidden="true"></i><i data-order-source="manual" aria-hidden="true"></i></summary>
      <div class="title-description" id="order-source-note" role="note"><span><i data-order-source="recharge"></i>线上代充</span><span><i data-order-source="manual"></i>手工录单</span></div></details>`;
  }

  const orderToolbarStages = [
    { selector: '.order-list-secondary', flag: 'data-fold-actions',
      restoreWhen: bar => bar.hasAttribute('data-fold-filters') && !bar.hasAttribute('data-fold-submit') },
    { selector: '.list-filter-fields', flag: 'data-fold-filters' },
    { selector: '.tabs', flag: 'data-fold-tabs' },
    { selector: '.order-list-submit', flag: 'data-fold-submit' },
    { selector: '.order-tab-select', flag: 'data-menu-tabs' }
  ];
  function fitOrderToolbar(bar) {
    const more = bar.querySelector('.order-list-more');
    A.fitListToolbar(bar, { more, stages: orderToolbarStages, focusTarget(focused) {
      if (focused.closest('.tabs')) return bar.querySelector('.order-tab-select');
      if (focused === more || focused.matches('.order-tab-select')) return bar.querySelector('.tab[aria-selected="true"]');
    } });
    bar.querySelector('input[data-auto-search]').placeholder = bar.hasAttribute('data-fold-submit') ? '搜索' : '搜索订单';
  }
  const orderToolbarObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(entries => {
    for (const { target } of entries) if (target.isConnected) fitOrderToolbar(target);
  }) : null;
  function mountOrderToolbar() {
    orderToolbarObserver?.disconnect();
    const bar = $('#main .order-list-controls');
    if (!bar) return;
    fitOrderToolbar(bar);
    orderToolbarObserver?.observe(bar);
    const help = bar.querySelector('.order-source-help');
    if (!help) return;
    help.onpointerenter = event => { if (event.pointerType === 'mouse') help.open = true; };
    help.onpointerleave = event => { if (event.pointerType === 'mouse' && !help.matches(':has(:focus-visible)')) help.open = false; };
    const trigger = help.querySelector('summary');
    trigger.onfocus = () => { if (trigger.matches(':focus-visible')) help.open = true; };
    trigger.onblur = () => { help.open = false; };
  }

  function orderToolbarMenu(anchor) {
    const bar = anchor.closest('.order-list-controls');
    const fields = bar.hasAttribute('data-fold-filters') ? [...bar.querySelectorAll('.list-filter-fields select')] : [];
    const commands = [...bar.querySelectorAll('.order-list-secondary > button, .order-list-submit')]
      .filter(button => !button.getClientRects().length);
    const filters = fields.map(select => A.toolbarFilterButton(select, 'commerce-order-filter-menu'));
    const categories = bar.hasAttribute('data-menu-tabs') ? [...bar.querySelectorAll('.tabs .tab')].map(tab =>
      A.button((tab.getAttribute('aria-selected') === 'true' ? '✓ ' : '') + tab.getAttribute('aria-label') + ' ' + tab.querySelector('.tab-count').textContent,
        'commerce-order-tab', '', '', `data-tab="${E(tab.dataset.tab)}"`)) : [];
    const menuButtons = commands.map(button => {
      const item = button.cloneNode(true);
      item.removeAttribute('data-toolbar-folded');
      item.hidden = false;
      return item.outerHTML;
    });
    A.openActionMenu(anchor, [...categories, ...filters, ...menuButtons].join(''), { label: '更多订单操作' });
  }

  function orderFilterMenu(anchor) {
    const select = document.getElementById(anchor.dataset.control);
    if (!select?.closest('.order-list-controls')) return;
    A.openToolbarFilterMenu(anchor, select);
  }

  function gptOrderNumber(order) {
    const source = order.source === '线上代充' ? ['recharge', '线上代充']
      : ['管理员手工', '手工录单'].includes(order.source) ? ['manual', '手工录单'] : null;
    return E(order.orderNo) + (source
      ? `<small class="gpt-order-origin-label" data-order-source="${source[0]}">${source[1]}</small>` : '');
  }

  function orderColumns(product = '', page) {
    const clock = page?.at ?? orderEvaluationTime();
    const expenses = localData && !page ? statisticsExpenseAccounting(clock) : undefined;
    const currency = page?.currency || costSettings.currency;
    const facts = new Map();
    const fact = row => {
      if (!facts.has(row.id)) facts.set(row.id, statisticsFact(row, costSettings.currency, clock, expenses));
      return facts.get(row.id);
    };
    return [
      { id: 'orderNo', label: '订单编号', ...(product === 'GPT' && { render: gptOrderNumber, mobileSummary: true }) },
      ...(product === 'GPT' ? [{ id: 'rechargeCode', label: '充值码', render: row => E(row.rechargeCode || row.cdk || '—') }] : []),
      { id: 'owner', label: '归属人', render: (row) => E(orderOwnerName(row)) },
      { id: 'customerId', label: '客户', render: row => E(row.list?.customer ?? customerLabel(row.customerId)) },
      { id: 'email', label: personalProduct(product) ? '订阅账号' : '邮箱账号', class: 'email-cell', render: row => E(orderIdentity(row)) },
      { id: 'plan', label: '套餐' },
      ...(personalProduct(product) ? [
        { id: 'billingChannel', label: '购买渠道', render: row => E(labelOf(billingChannels, row.billingChannel)) },
        { id: 'entitlementStatus', label: '权益核对', render: row => E(labelOf(openingChoices, row.entitlementStatus)) }
      ] : []),
      { id: 'businessType', label: '业务类型' },
      { id: 'payment', label: '支付方式' },
      { id: 'supplierName', label: '供应商', render: row => E(row.payment === '外部采购' ? row.supplierName || '未登记' : '—') },
      { id: 'cardTypeName', label: '银行卡类型', render: row => E(row.cardTypeName || '—') },
      { id: 'paymentId', label: canManageOrders() ? '苹果 ID' : '银行卡号 / 苹果 ID', render: row => E(
        row.payment === '银行卡' ? canManageOrders() ? '—' : bankNumberLabel(orderBankNumber(row)) : row.payment === '外部采购' ? '—' : row.paymentId || '—') },
      { id: 'proMaterialMode', label: '填写方式', render: (row) => E(proMaterialLabel(row)) },
      ...(canManageOrders() ? [{ id: 'proCardNumber', label: '银行卡号', render: row => E(row.payment === '银行卡' ? bankNumberLabel(orderBankNumber(row)) : '—') }] : []),
      ...(canManageOrders() && product.startsWith('Claude') ? [
        { id: 'proCardSerial', label: '卡序列号', render: (row) => E(proCardSerialLabel(row)) }
      ] : []),
      {
        id: 'paidAmount', align: 'end',
        label: '代付金额',
        render: (row) => `<span class="table-amount">${E(display(row.paidAmount))}</span><span class="table-unit">${E(currencyLabel(row.paidCurrency))}</span>`
      },
      {
        id: 'saleAmount', align: 'end',
        label: '售卖金额',
        render: (row) =>
          row.saleAmount === ''
            ? A.tag('待补全', 'warning')
            : `<span class="table-amount">${E(display(row.saleAmount))}</span><span class="table-unit">${E(currencyLabel(row.saleCurrency))}</span>`
      },
      {
        id: 'netCost', align: 'end', label: `净成本 ${currency}`,
        headerHelp: '已知费用折算合计，减去渠道已到账回款。',
        render: row => statisticsAmount(row.list ? row.list.netCost : localData ? fact(row).cost?.netCost : costsFor(row).total)
      },
      {
        id: 'profit', align: 'end',
        label: `利润 ${currency}`,
        headerHelp: '客户净收款减已知净成本。点击金额查看费用明细。',
        render: (row) => {
          const accounting = row.list || (localData ? fact(row) : null);
          const p = localData ? accounting.gain : shownProfit(row);
          if (p === null && !accounting?.originalProfit) return '—';
          const amount = E(p === null ? originalProfitText(accounting.originalProfit) : display(p));
          return A.textAction(amount, 'commerce-order-detail', `data-id="${E(row.id)}" data-tab="costs"`) +
            ((accounting?.cardIssueUnallocated || accounting?.cost?.cardIssueUnallocated) ? '<small class="footnote"> 开卡费未分摊</small>' : '');
        }
      },
      { id: 'start', label: '订阅时间' },
      { id: 'expiry', label: '到期时间', render: row => A.tableDate(row.expiry) },
      { id: 'expiryReminder', label: '到期提醒', render: row => expiryTag(row, clock) },
      {
        id: 'paymentStatus',
        label: '付款状态',
        render: (row) => A.tag(paymentStatus(row), (row.list?.paymentRecorded ?? paymentRecordedForAccounting(row)) ? 'success' : 'warning')
      },
      {
        id: 'expiryStatus',
        label: '订阅状态',
        render: (row) =>
          A.tag(subscriptionStatus(row), subscriptionStatus(row) === '有效' ? 'success' : 'warning')
      },
      {
        id: 'refundStatus',
        label: '退款状态',
        render: (row) => A.tag(refundStatus(row), row.refunds?.length ? 'warning' : '')
      },
      {
        id: 'accountStatus',
        label: '账号运营',
        render: (row) => {
          const status = accountStatus(row);
          return A.tag(status, status === '使用中' ? 'success' : 'warning');
        }
      },
      {
        id: 'businessStatus',
        label: '订单业务状态',
        ...(product === 'Claude' && { headerHelp: '记录订单是否撤单。账号状态见「账号运营」。' }),
        render: (row) => A.tag(orderBusinessStatus(row))
      },
      {
        id: 'status',
        label: '资料完整性',
        render: (row) =>
          A.tag(orderStatus(row), orderIsIncomplete(row) ? 'warning' : 'success')
      },
      { id: 'wechat', label: '客户微信' },
      { id: 'customerPhone', label: '客户电话' },
      { id: 'whatsapp', label: 'WhatsApp' },
      { id: 'telegram', label: 'Telegram' },
      ...(product.startsWith('Claude')
        ? [
            { id: 'phone', label: '订阅电话', render: (row) => E(row.phone || '未记录') },
            { id: 'kyc', label: '验证状态', render: (row) => E(row.kyc || '未记录') },
            { id: 'verifier', label: '认证人', render: (row) => E(row.verifier || '未记录') },
            {
              id: 'verifierPhone',
              label: '认证电话',
              render: (row) => E(row.verifierPhone || '未记录')
            },
            {
              id: 'tenantId',
              label: '租户',
              render: (row) => E(row.tenantId ? row.list?.tenant ?? tenantLabel(row.tenantId) : '未记录')
            }
          ]
        : []),
      ...traceColumns(),
      { id: 'notes', label: '备注', long: true, render: (row) => E(row.notes || '未记录') },
      { id: 'source', label: '来源入口' },
      {
        id: 'actions',
        label: '操作',
        action: true,
        render: (row) => {
          const id = `data-id="${E(row.id)}"`;
          const detail = A.textAction('详情', 'commerce-order-detail', id);
          const fill = localData && automaticGptOrder(row) && !row.cancelled && !row.draft &&
            orderIsIncomplete(row) && A.canVisit('workspace/order-completion');
          const edit = fill ? A.textAction('补全资料', 'commerce-order-complete', id)
            : canManageOrders() ? A.textAction('编辑', 'commerce-order-edit', id + (row.cancelled ? ' disabled' : '')) : '';
          const manage = canManageOrders() ? A.textAction('退款', 'commerce-order-refund',
            id + (canRefundOrder(row) ? '' : ' disabled')) +
            A.textAction(product === 'Claude' ? '更多操作' : '更多', 'commerce-order-more',
              id + ' aria-haspopup="menu" aria-expanded="false"', 'secondary', 'down') : '';
          return `<div class="action-links">${detail}${edit}${manage}</div>`;
        }
      }
    ];
  }
  function expiryTag(order, at = orderEvaluationTime()) {
    const state = subscriptionStatus(order);
    if (state === '已开通') return A.tag('到期时间未登记', 'warning');
    if (state !== '有效' && state !== '已过期') return A.tag(state, state === '待确认' ? 'warning' : '');
    const expiry = subscriptionTime(order.expiry);
    return A.tag(formatExpiryDuration(expiry, at), expiry - at <= 2 * 86_400_000 ? 'warning' : 'success');
  }
  function orderListFilters(product) {
    return S.drafts.get('commerce-order-filters:' + product) || {};
  }
  function setOrderListTab(product, tab) {
    S.drafts.set('commerce-order-filters:' + product, { ...orderListFilters(product), tab });
  }
  function orderListRows(product, filters, orderTab) {
    const claude = product === 'Claude';
    const productOrders = orders.filter(row => claude ? isClaude(row) : row.product === product);
    const buckets = { all: [], pending: [], refunded: [], cancelled: [] };
    for (const row of productOrders) {
      if (row.refunds?.length) buckets.refunded.push(row);
      if (row.cancelled) buckets.cancelled.push(row);
      else {
        const pending = orderIsIncomplete(row);
        if (pending) buckets.pending.push(row);
        if (!automaticGptOrder(row) || !pending) buckets.all.push(row);
      }
    }
    const filtered = (buckets[orderTab] || buckets.all).filter(row =>
      (!S.query || matchesOrderQuery(row, S.query, {
        customer: customerLabel(row.customerId), owner: orderOwnerName(row), tenant: tenantLabel(row.tenantId)
      })) &&
      (!filters.plan || row.plan === filters.plan || (claude && claudeOrderPlan(row.product, row.plan) === filters.plan)) &&
      (!filters.operation || accountStatus(row) === filters.operation) &&
      (!filters.payment || paymentStatus(row) === filters.payment) &&
      (!filters.expiry || subscriptionStatus(row) === filters.expiry));
    return { rows: A.pageRows(filtered, row => orderListTime(row, orderTab)), total: filtered.length,
      productTotal: productOrders.length, counts: Object.fromEntries(Object.entries(buckets).map(([key, rows]) => [key, rows.length])) };
  }
  function renderOrders(product) {
    const personal = personalProduct(product);
    const claude = product === 'Claude';
    const filters = orderListFilters(product);
    const orderTab = filters.tab || 'all';
    const filterChoices = claude ? [
      ['plan', '套餐', claudePlans], ['operation', '账号运营', ['使用中', '冻结', '封控中', '死号', '解封中', '弃用']]
    ] : personal ? [
      ['plan', '套餐', productPlans[product]],
      ['payment', '付款', ['已付款', '付款待核对', '未登记付款']],
      ['expiry', '到期状态', Object.values(subscriptionStateLabels)]
    ] : [];
    const filterControls = filterChoices.map(([key, label, choices]) => {
      const control = select('order-filter-' + key, [['', '全部' + label], ...choices], filters[key],
        `aria-label="${E(label)}"`);
      return claude ? control : `<div class="list-filter-field"><label for="commerce-order-filter-${key}">${label}</label>${control}</div>`;
    }).join('');
    const paged = pagedOrders();
    const { result, error, stale } = paged ? orderPage.view() : { result: orderListRows(product, filters, orderTab) };
    const counts = result?.counts || {};
    const tableId = `commerce-orders-${product}`;
    const historicalSale = claude && canManageOrders() && localData?.claudeHistoricalSaleAccounts
      ? A.button('补录历史销售', 'commerce-claude-historical-sale') : '';
    const noOrders = claude && result?.productTotal === 0;
    const emptyState = noOrders ? {
      title: '暂无 Claude 订单', description: '历史入库的开通和到期记录可在 Claude 订阅管理查看。'
    } : undefined;
    const viewSubscriptions = noOrders && A.canVisit('subscriptions/claude')
      ? routeButton('查看 Claude 订阅', 'subscriptions/claude') : '';
    const notice = error && result ? A.empty('订单暂时无法读取', stale ? '下方保留上一次的查询结果。' : '') + A.button('重试', 'commerce-sync-orders-refresh') +
      '<span data-order-list-diagnostic></span>' : '';
    const list = notice + A.table(orderColumns(product, paged ? result || {} : undefined), result?.rows || [], '', tableId,
      result ? emptyState : { title: error ? '订单暂时无法读取' : '正在读取订单', description: '',
        actions: error ? A.button('重试', 'commerce-sync-orders-refresh') + '<span data-order-list-diagnostic></span>' : '' }) + (result
      ? A.pagination(result.total, paged ? { page: result.page, pageSize: result.pageSize, disabled: stale } : undefined) : '');
    const tabChoices = [
      ['all', '当前订单', counts.all ?? ''], ['pending', '待补全', counts.pending ?? ''],
      ['refunded', '有退款记录', counts.refunded ?? ''], ['cancelled', '已撤单', counts.cancelled ?? '']
    ];
    const appliedFilters = filterChoices.filter(([key]) => filters[key]).length;
    const submit = canManageOrders() ? A.button(claude ? '提交订单' : product + ' 提交订单', 'commerce-new-product-order',
      'primary order-list-submit', 'plus', `data-product="${product}"`) : '';
    const searchDescription = claude ? '搜索订单编号、邮箱、客户、卡号或序列号' : personal ? '搜索订单编号、账号、客户或账单' : '搜索订单编号、邮箱或客户';
    return (
      A.header(
        `${product} 订单`,
        '查看订单、费用、到期及退款记录，待补全资料在原单上继续处理。'
      ) +
      `<section class="panel"><div class="list-controls list-filter-toolbar order-list-controls">
        ${tabs(tabChoices, orderTab, 'commerce-order-tab', 'aria-label="订单分类"')}
        ${select('order-list-tab', tabChoices.map(([key, label, count]) =>
          [key, count === '' ? label : label + ' ' + count]), orderTab, 'class="order-tab-select" aria-label="订单分类"')}
        ${searchField('搜索订单', searchDescription)}${product === 'GPT' ? orderSourceLegend() : ''}
        ${filterControls ? `<div class="list-filter-fields">${filterControls}</div>` : ''}
        <div class="order-list-secondary">${columnSettingsButton(tableId)}${claude ? historicalSale + viewSubscriptions : routeButton('订单统计', 'orders/statistics')}</div>
        ${submit}<button type="button" class="button order-list-more" data-action="commerce-order-toolbar-more" aria-haspopup="menu" aria-expanded="false" hidden>更多${appliedFilters ? `<span class="tab-count" aria-label="已用 ${appliedFilters} 项筛选">${appliedFilters}</span>` : ''}</button>
      </div>${product === 'GPT' ? syncedOrderReadNotice() : ''}${paged ? '<div data-business-list-progress="orders" role="status" hidden></div>' : ''}${list}</section>`
    );
  }

  async function openClaudeHistoricalSale(button) {
    const feedback = A.beginActionFeedback(button, '正在读取历史账号…');
    try {
      const [{ accounts, inventoryVersion, commerceVersion }, balanceReady] = await Promise.all([
        localData.claudeHistoricalSaleAccounts(), A.modules.appleBalance?.ensureReady()
      ]);
      if (!feedback.current()) return;
      if (!accounts.length) {
        A.notify('暂无可以补录销售的 Claude 历史账号');
        return;
      }
      const accountOptions = [['', '选择已登记的历史账号'], ...accounts.map(row => [
        row.id, `${row.email} · ${row.plan} · ${row.start} 至 ${row.expiry}${row.ended ? ' · 已终止' : ''}`
      ])];
      const tenantOptions = [['', '选择出租账号的租户'], ...tenants.filter(row => row.active !== false)
        .map(row => [row.id, row.name])];
      const buyerOptions = [['', '待补全买家'], ...customers.filter(row => row.active !== false)
        .map(row => [row.id, row.name])];
      A.openDrawer('补录 Claude 历史销售', '按原销售记录入单。订单使用已登记的邮箱、账号及订阅周期。',
        `<form id="commerce-claude-historical-sale-form" data-inventory-version="${E(inventoryVersion)}"
          data-commerce-version="${E(commerceVersion)}"><div class="commerce-field-grid">
          ${field('历史账号', 'accountId', select('accountId', accountOptions, '', 'required'), true, '', 'commerce-span-all')}
          ${field('租户', 'tenantId', select('tenantId', tenantOptions, '', 'required'), true, '出租账号的供货方。')}
          ${field('买家', 'customerId', searchableSelect('customerId', '买家', buyerOptions), false, '实际购买账号的客户。')}
          ${field('原开通方式', 'payment', select('payment', [['', '请选择'], '银行卡', '苹果内购'], '', 'required'), true)}
          ${field('实际终止时间', 'subscriptionEndedAt', input('subscriptionEndedAt', '', 'type="datetime-local"'),
            false, '死号有实际终止记录时填写。')}
          ${field('客户实收', 'saleAmount', input('saleAmount', '', 'inputmode="decimal" maxlength="21" required'), true)}
          ${field('售价币种', 'saleCurrency', select('saleCurrency', currencyChoices(), 'CNY'), true)}
          ${field('实际代付金额', 'paidAmount', input('paidAmount', '', 'inputmode="decimal" maxlength="21"'))}
          ${field('代付币种', 'paidCurrency', select('paidCurrency', currencyChoices(), 'USD'))}
          ${field('苹果 ID', 'appleIdId', select('appleIdId', [['', '未使用系统钱包'],
            ...appleAccounts().map(wallet => [wallet.id, appleLabel(wallet.id)])], ''), false,
            balanceReady ? '选择钱包后，保存会同时记入这笔订单的扣款。' : '钱包暂时无法读取。', '', true)}
          ${field('实际总成本', 'actualCostAmount', input('actualCostAmount', '', 'inputmode="decimal" maxlength="21"'))}
          ${field('成本币种', 'actualCostCurrency', select('actualCostCurrency', currencyChoices(), 'CNY'))}
          ${field('备注', 'notes', '<textarea name="commerce-notes" id="commerce-notes" maxlength="300" rows="2"></textarea>',
            false, '', 'commerce-span-all')}
        </div></form>`, A.button('取消', 'drawer-close') +
        '<button type="submit" form="commerce-claude-historical-sale-form" class="button primary">保存历史订单</button>',
      'commerce-claude-historical-sale');
      const form = $('#commerce-claude-historical-sale-form');
      form.elements['commerce-payment'].addEventListener('change', () => {
        const apple = form.elements['commerce-payment'].value === '苹果内购';
        const wallet = form.elements['commerce-appleIdId'];
        wallet.closest('.field').hidden = !apple;
        wallet.disabled = !apple;
        const currency = form.elements['commerce-paidCurrency'];
        const paid = form.elements['commerce-paidAmount'];
        if (apple && currency.value !== 'USD' && paid.value) {
          paid.value = '';
          A.notify('付款方式已切换为苹果内购，如需登记代付请按美元重新填写金额。');
        }
        const selected = apple ? 'USD' : currency.value;
        const choices = apple ? paidCurrencyChoices('Claude Pro', '苹果内购') : currencyChoices();
        currency.replaceChildren(...choices.map(([code, label]) => new Option(label, code, false, code === selected)));
      });
    } catch (error) {
      if (feedback.current()) A.notify(error.message || '暂时无法读取历史账号');
    } finally {
      feedback.finish();
    }
  }

  async function saveClaudeHistoricalSale(form) {
    if (!canManageOrders() || saving) return;
    const raw = A.readForm(form);
    const command = Object.fromEntries(['accountId', 'tenantId', 'customerId', 'payment', 'saleAmount',
      'saleCurrency', 'actualCostAmount', 'actualCostCurrency', 'subscriptionEndedAt', 'notes', 'paidAmount', 'paidCurrency']
      .map(name => [name, value(raw, name)]));
    if (command.payment === '苹果内购') {
      if (command.paidCurrency !== 'USD') {
        A.setError('commerce-paidCurrency', '苹果内购请填写美元实际扣款', form);
        return;
      }
      command.appleIdId = value(raw, 'appleIdId');
      if (command.appleIdId && (!amountValid(command.paidAmount) || M.compare(command.paidAmount, '0') <= 0)) {
        A.setError('commerce-paidAmount', '请填写实际扣款金额', form);
        return;
      }
    }
    command.inventoryVersion = Number(form.dataset.inventoryVersion);
    command.commerceVersion = Number(form.dataset.commerceVersion);
    const actor = currentOperator().id;
    const feedback = A.beginActionFeedback(form.closest('dialog').querySelector(`[form="${form.id}"]`), '正在保存历史订单…');
    saving = true;
    form.inert = true;
    try {
      const result = await localData.saveClaudeHistoricalSale(command);
      if (actor !== currentOperator().id) return;
      if (form.isConnected && $('#drawer').open) A.closeDrawer();
      const loaded = await refreshAfterOrderSync();
      if (command.appleIdId) void A.modules.appleBalance?.refreshLocalBalance();
      if (actor !== currentOperator().id) return;
      A.notify((result.created ? '已补录历史订单 ' : '原订单已存在 ') + result.orderNo +
        (loaded ? '' : '，请刷新订单列表'));
    } catch (error) {
      if (form.isConnected) A.notify(error.message || '暂时无法保存历史订单');
    } finally {
      saving = false;
      form.inert = false;
      feedback.finish();
    }
  }

  function proCardSerialLabel(order) {
    return order.proCardSerial ||
      (orderCardSerialAvailable(order) && !canManageOrders() ? '仅管理员可查看' : '—');
  }

  function proOrderProperties(order) {
    if (order.payment !== '银行卡' || !canManageOrders()) return '';
    const mode = proMaterialMode(order);
    return property('填写方式', proMaterialLabel(order)) + property('银行卡号', bankNumberLabel(orderBankNumber(order))) +
      (orderCardSerialAvailable(order) ? property('卡序列号', proCardSerialLabel(order)) : '') +
      (mode === 'people' ? property('订阅电话', order.phone) : '');
  }
  function personalOrderProperties(order) {
    const grok = order.product === 'Grok';
    const from = order.previousOrderId || order.previousSubscriptionOrderId;
    const prior = orders.find(row => row.id === from);
    const linked = (label, action, id) => A.textAction(label, action, 'data-id="' + E(id) + '"');
    const stockRoute = 'accounts/' + order.product.toLowerCase();
    return property('登录方式', labelOf(personalLoginChoices, order.loginMethod)) +
      (grok ? property('X @账号', order.xHandle) + property('X 绑定状态', labelOf(linkChoices, order.xLinkState)) : '') +
      (order.platformAccountId ? property('平台账号编号', order.platformAccountId) : '') +
      (order.accountId && A.canVisit(stockRoute)
        ? property('库存账号', linked('查看交付账号', 'inventory-detail', order.accountId), true) : '') +
      property('订阅系列', personalSeriesLabels[order.subscriptionSeries]) +
      (order.billingChannel ? property('购买渠道', labelOf(billingChannels, order.billingChannel)) : '') +
      (order.billingCountry ? property('账单地区', order.billingCountry) : '') +
      (order.billingReceipt ? property('账单交易编号', order.billingReceipt) : '') +
      (order.appleOriginalReceipt ? property('旧订阅交易编号', order.appleOriginalReceipt) : '') +
      (order.appleGoogleVerified ? property('Google 账号核对', '已核对付款 Apple ID 与订阅账号') : '') +
      (order.billingCycle ? property('计费周期', { month: '月付', year: '年付', other: '按实际账期' }[order.billingCycle]) : '') +
      (order.autoRenew ? property('自动续费', labelOf(autoRenewChoices, order.autoRenew)) : '') +
      (order.nextChargeAt ? property('下次扣款时间', order.nextChargeAt) : '') +
      property('权益核对', labelOf(openingChoices, order.entitlementStatus)) +
      property('客户实收', orderReceiptRecorded(order) ? '已录入' : '缺少实收资料') +
      (prior ? property(order.previousSubscriptionOrderId ? '切换前订单及回款' : '原续费订单',
        linked(prior.orderNo, 'commerce-order-detail', prior.id), true) : '') +
      (order.previousSubscriptionOrderId ? property('原订阅自动续费', labelOf(autoRenewChoices, order.previousAutoRenew)) : '');
  }
  const canRecordApplePayment = order => localData && canManageOrders() && manualBusinessOrder(order) &&
    order.payment === '苹果内购' && order.appleIdId && !order.paidConfirmed && !order.appleFunding?.bound &&
    !order.taskId && !order.taskEvidenceId && !order.rechargeCompletedAt;

  function openApplePaymentEntry(id) {
    const order = orders.find(row => row.id === id);
    if (!canRecordApplePayment(order)) return;
    const key = 'commerce-apple-payment:' + id;
    const draft = S.drafts.get(key) || {};
    // Reopening reads the current order version and keeps the entered amount.
    const version = order.version ?? 0;
    const wallet = A.modules.appleBalance?.get?.(order.appleIdId);
    A.openDrawer('登记 Apple 实付', '保存后在原订单和 Apple ID 余额里登记这笔实付。',
      `<div class="property-list">${property('订单编号', order.orderNo)}${property('Apple ID', wallet?.email || order.paymentId)}</div>
      <form id="commerce-apple-payment-form" data-commerce-draft="${E(key)}" novalidate>
        <input type="hidden" name="commerce-id" value="${E(id)}" />
        <input type="hidden" name="commerce-version" value="${E(version)}" />
        <div class="commerce-field-grid">${field('实际扣款（USD）', 'paidAmount',
          input('paidAmount', draft['commerce-paidAmount'] ?? order.paidAmount ?? '', 'inputmode="decimal" maxlength="21"'), true)}</div>
      </form>`, A.button('取消', 'drawer-close') +
      '<button type="submit" form="commerce-apple-payment-form" class="button primary">保存实付</button>', key);
  }

  async function saveApplePaymentEntry(form) {
    if (saving || !canManageOrders()) return;
    const raw = A.readForm(form);
    const orderId = value(raw, 'id');
    const version = Number(value(raw, 'version'));
    const amount = value(raw, 'paidAmount');
    const valid = amountValid(amount) && M.compare(amount, '0') > 0;
    A.setError('commerce-paidAmount', valid ? '' : '请填写大于零的实际扣款金额', form);
    if (!valid) return;
    const key = form.dataset.commerceDraft;
    const actorId = currentOperator().id;
    saveDrafts();
    const feedback = A.beginActionFeedback(form.closest('dialog').querySelector('[form="commerce-apple-payment-form"]'), '正在入账…');
    saving = true;
    form.inert = true;
    try {
      await localData.saveOrderCompletion({ action: 'record-apple-payment', orderId, version, amount });
      if (currentOperator().id !== actorId) return;
      const [commerceRead, balanceRead] = await Promise.allSettled([
        refreshAfterOrderSync(), A.modules.appleBalance?.refreshLocalBalance()
      ]);
      if (currentOperator().id !== actorId) return;
      S.drafts.delete(key);
      if (form.isConnected && S.drawerContext === key) {
        cleanClose(key);
        if (S.route.startsWith('orders/detail/')) A.render();
        else if (commerceRead.status === 'fulfilled' && commerceRead.value) orderDetail(orderId);
      }
      const refreshed = commerceRead.status === 'fulfilled' && commerceRead.value &&
        balanceRead.status === 'fulfilled' && balanceRead.value;
      A.notify(refreshed ? 'Apple 实付已登记' : 'Apple 实付已登记；页面数据未能全部刷新，请刷新查看');
    } catch (error) {
      if (error.status === 409 && form.isConnected && S.drawerContext === key)
        await refreshAfterOrderSync().catch(() => false);
      if (form.isConnected && S.drawerContext === key) A.setError('commerce-paidAmount', error.message, form);
    } finally {
      form.inert = false;
      saving = false;
      feedback.finish();
    }
  }

  function manualOrderDetailsEditor(id) {
    const order = orders.find(row => row.id === id);
    const missing = manualOrderDetailsMissing(order, customers, orderEvaluationTime());
    if (!localData || !canManageOrders() || !missing || !Object.values(missing).some(Boolean)) return;
    const key = `commerce-completion:${id}`;
    const draft = S.drafts.get(key) || {};
    const saved = (name, initial = '') => draft['commerce-' + name] ?? initial;
    const x = order.product === 'Grok' && order.loginMethod === 'x';
    const customerField = missing.customer ? field('客户', 'completionCustomer',
      searchableSelect('completionCustomer', '客户', [['', '选择客户'],
        ...customers.filter(row => row.active !== false).map(row => [row.id, row.name])],
        saved('completionCustomer'))) : '';
    const accountField = missing.account ? (x
      ? field('X @账号', 'completionXHandle', input('completionXHandle', saved('completionXHandle'), 'maxlength="16" autocomplete="off"'))
      : field('邮箱账号', 'completionEmail', input('completionEmail', saved('completionEmail'), 'type="email" maxlength="254" autocomplete="off"'))) : '';
    const periodFields = missing.period
      ? field('订阅时间', 'start', input('start', saved('start', dateInput(order.start)), 'type="datetime-local"')) +
        field('到期时间', 'expiry', input('expiry', saved('expiry', dateInput(order.expiry)), 'type="datetime-local"'))
      : '';
    const endField = missing.end ? field('实际终止时间', 'endAt',
      input('endAt', saved('endAt'), 'type="datetime-local"')) : '';
    const costFields = missing.cost
      ? field('实际总成本（退回前）', 'completionCostAmount',
          input('completionCostAmount', saved('completionCostAmount'), 'inputmode="decimal" maxlength="21"')) +
        field('成本币种', 'completionCostCurrency',
          select('completionCostCurrency', currencyChoices(), saved('completionCostCurrency', order.saleCurrency || 'CNY'))) +
        field('成本核对依据', 'completionCostReason',
          input('completionCostReason', saved('completionCostReason'), 'maxlength="150"'), false, '', 'commerce-span-all')
      : '';
    A.openDrawer('补齐原单资料', '填写已有依据的资料，可分次保存。',
      `<form id="commerce-order-completion-form" data-commerce-draft="${E(key)}" novalidate>
        <input type="hidden" name="commerce-id" value="${E(id)}" />
        <input type="hidden" name="commerce-version" value="${E(saved('version', order.version ?? 0))}" />
        <div class="commerce-field-grid">${customerField}${accountField}${periodFields}${endField}${costFields}</div></form>`,
      A.button('取消', 'drawer-close') +
      '<button type="submit" form="commerce-order-completion-form" class="button primary">保存到原单</button>', key);
  }
  async function saveManualOrderDetails(form) {
    if (!localData || saving || !canManageOrders()) return;
    const raw = A.readForm(form);
    const order = orders.find(row => row.id === value(raw, 'id'));
    const missing = manualOrderDetailsMissing(order, customers, orderEvaluationTime());
    if (!missing) return;
    if (String(order.version ?? 0) !== value(raw, 'version')) {
      A.notify('订单已变化，请刷新后补齐资料');
      return;
    }
    const details = {};
    const customerId = value(raw, 'completionCustomer');
    if (missing.customer && customerId) details.customerId = customerId;
    const x = order.product === 'Grok' && order.loginMethod === 'x';
    const accountField = x ? 'xHandle' : 'email';
    const accountControl = x ? 'completionXHandle' : 'completionEmail';
    const account = value(raw, accountControl);
    if (missing.account && account) details[accountField] = account;
    const start = value(raw, 'start'), expiry = value(raw, 'expiry');
    if (missing.period && (start !== dateInput(order.start) || expiry !== dateInput(order.expiry))) {
      details.start = start;
      details.expiry = expiry;
    }
    if (missing.end && value(raw, 'endAt')) details.subscriptionEndedAt = value(raw, 'endAt');
    const costAmount = value(raw, 'completionCostAmount'), costReason = value(raw, 'completionCostReason');
    if (missing.cost && (costAmount || costReason)) {
      details.actualCost = { amount: costAmount, currency: value(raw, 'completionCostCurrency'), reason: costReason };
    }
    const errors = {
      [accountControl]: account && !(x ? validOrderXHandle(account) : validOrderEmail(account))
        ? '请填写有效的邮箱账号或 X @账号' : '',
      expiry: details.expiry !== undefined && !(subscriptionTime(expiry) > subscriptionTime(start))
        ? '请填写有效的订阅起止时间' : '',
      endAt: details.subscriptionEndedAt && !Number.isFinite(orderTerminationTime({ ...order, ...details }, orderEvaluationTime()))
        ? '请填写实际终止时间' : '',
      completionCostAmount: details.actualCost && !amountValid(costAmount) ? '请填写实际总成本' : '',
      completionCostReason: details.actualCost && !costReason ? '请填写成本核对依据' : ''
    };
    for (const [name, message] of Object.entries(errors)) A.setError('commerce-' + name, message, form);
    if (Object.values(errors).some(Boolean)) return;
    if (!Object.keys(details).length) { A.notify('请填写要补齐的资料'); return; }
    saving = true;
    const key = form.dataset.commerceDraft;
    const actorId = currentOperator().id;
    const feedback = A.beginActionFeedback?.(form.closest('dialog').querySelector(`[form="${form.id}"]`), '正在保存原单…');
    form.inert = true;
    try {
      await localData.saveOrderCompletion({ action: 'fill-manual-details', orderId: order.id,
        version: order.version ?? 0, details });
      if (currentOperator().id !== actorId) return;
      const loaded = await refreshAfterOrderSync();
      if (currentOperator().id !== actorId) return;
      if (loaded && S.route === renewalHome) void window.IDRenewalHandoff?.refreshWorktable?.();
      S.drafts.delete(key);
      if (S.drawerContext === key && form.isConnected && form.closest('dialog')?.open) {
        cleanClose(key);
        if (S.route.startsWith('orders/detail/')) A.render();
        else if (loaded) orderDetail(order.id);
      }
      A.notify(loaded ? '已补齐原单资料' : '原单已保存，请刷新读回资料');
    } catch (error) {
      if (S.drawerContext === key) A.notify(error.message || '暂时无法保存原单资料');
    } finally {
      form.inert = false;
      feedback?.finish();
      saving = false;
    }
  }
  function renewalExpiryAction(order) {
    return localData?.saveOrderCompletion && canManageOrders() && rechargeRenewalExpiryPending(order)
      ? A.button('登记实际到期时间', 'commerce-renewal-expiry', '', '', `data-id="${E(order.id)}"`) : '';
  }
  function openRenewalExpiry(id) {
    const order = orders.find(row => row.id === id);
    if (!renewalExpiryAction(order)) return;
    const key = `commerce-renewal-expiry:${id}`;
    const draft = S.drafts.get(key) || {};
    const prior = orders.find(row => row.id === order.previousOrderId);
    A.openDrawer('登记实际到期时间', '请按续费后的实际订阅凭据填写北京时间。',
      `<div class="property-list">${property('续费订单', order.orderNo)}${property('原到期时间', prior?.expiry)}</div>
       <form id="commerce-renewal-expiry-form" data-commerce-draft="${E(key)}" novalidate>
         <input name="commerce-id" type="hidden" value="${E(id)}" />
         <input name="commerce-version" type="hidden" value="${E(order.version ?? 0)}" />
         <div class="commerce-field-grid">${field('实际到期时间', 'renewalActualExpiry',
           input('renewalActualExpiry', draft['commerce-renewalActualExpiry'] || '', 'type="datetime-local"'), true, '', 'commerce-span-all')}</div>
       </form>`, A.button('取消', 'drawer-close') +
       '<button type="submit" form="commerce-renewal-expiry-form" class="button primary">保存到期时间</button>', key);
  }
  async function saveRenewalExpiry(form) {
    if (saving || !canManageOrders()) return;
    const data = A.readForm(form), id = value(data, 'id'), expiry = value(data, 'renewalActualExpiry');
    const order = orders.find(row => row.id === id);
    const version = Number(value(data, 'version'));
    if (!rechargeRenewalExpiryPending(order) || (order.version ?? 0) !== version) {
      A.notify('续费订单已变化，请重新打开核对');
      return;
    }
    const prior = orders.find(row => row.id === order.previousOrderId);
    const until = subscriptionTime(expiry);
    const valid = until > subscriptionTime(order.start) && until > subscriptionTime(prior?.expiry);
    A.setError('commerce-renewalActualExpiry', valid ? '' : '请填写晚于续费开始和原到期时间的实际到期时间', form);
    if (!valid) return;
    const actorId = currentOperator().id, key = form.dataset.commerceDraft;
    const current = () => currentOperator().id === actorId && S.drawerContext === key && form.isConnected;
    saving = true;
    form.inert = true;
    const feedback = A.beginActionFeedback?.(form.closest('dialog').querySelector(`[form="${form.id}"]`), '正在保存实际到期时间…');
    try {
      await localData.saveOrderCompletion({ action: 'confirm-renewal-expiry', orderId: id, version, expiry });
      if (currentOperator().id !== actorId) return;
      const loaded = await refreshAfterOrderSync();
      if (currentOperator().id !== actorId) return;
      if (loaded && S.route === renewalHome) void window.IDRenewalHandoff?.refreshWorktable?.();
      S.drafts.delete(key);
      if (current()) {
        cleanClose(key);
        if (S.route.startsWith('orders/detail/')) A.render();
        else if (loaded && S.route !== renewalRoute) orderDetail(id);
      }
      A.notify(loaded ? '已登记实际到期时间' : '已保存实际到期时间，可重新读取订单');
    } catch (error) {
      if (current()) A.notify(error.message || '暂时无法保存实际到期时间', { kind: 'error' });
    } finally {
      feedback?.finish();
      form.inert = false;
      saving = false;
    }
  }
  function orderDetail(id, activeTab = 'details', asPage = false) {
    const order = orders.find((row) => row.id === id);
    const personal = personalProduct(order?.product);
    const tracksAccount = personal || claudeAccountTracked(order);
    if (!tracksAccount && activeTab === 'renewals') activeTab = 'details';
    if (!order)
      return asPage ? A.header('订单详情') + A.empty('订单不存在', '请返回订单列表选择资料。') : '';
    const customer = customers.find(row => row.id === order.customerId);
    const missing = manualOrderDetailsMissing(order, customers, orderEvaluationTime());
    const appleLedger = order.appleIdId && A.canVisit('accounts/apple-balances') ? property('苹果 ID 流水',
      A.textAction('查看余额变动', 'apple-ledger', 'data-id="' + E(order.appleIdId) + '"'), true) : '';
    const content =
      activeTab === 'costs'
        ? costDetail(order)
        : activeTab === 'refunds'
          ? refundRecords(order)
          : activeTab === 'history'
            ? timeline(order.id)
            : activeTab === 'renewals'
              ? renewalChain(order)
              : `<div class="property-list">${property('订单编号', order.orderNo)}${order.rechargeCode || order.cdk ? property('充值码', order.rechargeCode || order.cdk) : ''}${property('来源入口', order.source)}${property('来源任务', order.taskId)}${property('产品 / 套餐', `${order.product} / ${order.plan}`)}${property('业务类型', order.businessType)}${property(personal ? '订阅账号' : '邮箱账号', orderIdentity(order))}${personal ? personalOrderProperties(order) : ''}${
                property('客户', customer?.name || '待补充客户')}${
                order.subscriptionEnded ? property('实际终止时间', missing?.end ? '待补实际时间' :
                  dateInput(order.subscriptionEndedAt).replace('T', ' ')) : ''}${
                automaticOrder(order) ? property('客户来源', order.customerSource || customer?.source) : ''}${
                [['wechat', '微信'], ['phone', '客户电话'], ['qq', 'QQ'], ['whatsapp', 'WhatsApp'], ['telegram', 'Telegram']]
                  .map(([key, label]) => contactProperty(label, key, orderContactValue(order, customer, key))).join('')
              }${property('支付方式', order.payment)}${order.payment === '银行卡' ? property('银行卡类型', order.cardTypeName) : ''}${order.payment === '外部采购' ? property('供应商', order.supplierName) : ''}${order.payment === '银行卡' ? canManageOrders() ? '' : property('银行卡号', bankNumberLabel(orderBankNumber(order))) :
                order.payment === '外部采购' ? '' : property('苹果 ID', order.paymentId)}${appleLedger}${proOrderProperties(order)}${property('订阅时间', order.start)}${property('到期时间', order.expiry)}${property('归属人', orderOwnerName(order))}${personal ? '' : property('租户', tenantLabel(order.tenantId)) + property('认证人', order.verifier) + property('认证电话', order.verifierPhone) + property('验证状态', order.kyc)}${property('付款状态', paymentStatus(order))}${property('历史付款证据', hasPaymentHistory(order) ? '已保留实际付款记录' : '未登记实际付款')}${property('资料完整性', orderStatus(order))}${property('订阅状态', subscriptionStatus(order))}${property('退款状态', refundStatus(order))}${property('账号运营状态', accountStatus(order))}${property('订单业务状态', orderBusinessStatus(order))}${property('资料缺项', completenessReasons(order).join('、') || '—')}${property('核算缺项', financialPendingReasons(order).filter(Boolean).join('、') || '—')}${traceProperties(order)}${property('备注', order.notes)}</div>`;
    const detailBody = `<div class="tabs" role="tablist"${asPage ? ' data-page-actions="tabs"' : ''}>${[
      ['details', '资料'],
      ['costs', '成本与汇率'],
      ['refunds', '退款记录'],
      ...(tracksAccount ? [['renewals', '同账号订单']] : []),
      ['history', '操作记录']
    ]
      .map(
        ([tab, title]) =>
          `<button role="tab" aria-selected="${tab === activeTab}" class="tab ${tab === activeTab ? 'active' : ''}" data-action="commerce-order-detail-tab" data-id="${id}" data-tab="${tab}">${title}</button>`
      )
      .join('')}</div><div class="form-section"${activeTab === 'costs' ? ` data-order-cost-detail="${E(id)}"` : ''}>${content}</div>`;
    const rechargeDetails = localData && automaticGptOrder(order) && !order.cancelled && !order.draft &&
      A.canVisit('workspace/order-completion') ? A.button('补充代充资料', 'commerce-order-complete', '', '', `data-id="${E(id)}"`) : '';
    const applePayment = canRecordApplePayment(order)
      ? A.button('登记 Apple 实付', 'commerce-order-apple-payment', '', '', `data-id="${E(id)}"`) : '';
    const actions = rechargeDetails + applePayment + renewalExpiryAction(order) + (canManageOrders() ? (canBackfillOriginalGptCard(order) ? A.button(
      '补录原付款卡', 'commerce-order-card-backfill', '', '', `data-id="${E(id)}"`
    ) : '') + (localData && missing && Object.values(missing).some(Boolean)
      ? A.button('补齐资料', 'commerce-order-fill-details', '', '', `data-id="${E(id)}"`) : '') + A.button(
      '编辑资料',
      'commerce-order-edit',
      'primary',
      '',
      `data-id="${id}" ${order.cancelled ? 'disabled' : ''}`
    ) + (independentOrderNotes(order)
      ? A.button('修改备注', 'commerce-order-notes', '', '', `data-id="${E(id)}"`) : '') : '');
    if (asPage) {
      const fromCompletion = window.history?.state?.orderDetailFromCompletion && A.canVisit('workspace/order-completion');
      return (
        A.header(
          '订单详情',
          `${order.orderNo} · 业务记录、费用和历史互相追溯。`,
          routeButton(
            fromCompletion ? '返回订单补全' : '返回订单列表',
            fromCompletion ? 'workspace/order-completion' : orderListRoute(order.product)
          ) + actions
        ) + `<section class="panel">${detailBody}</section>`
      );
    }
    A.openDrawer(
      '订单详情',
      `${order.orderNo} · 业务记录、费用和历史互相追溯。`,
      detailBody,
      A.button('关闭', 'drawer-close') + actions
    );
  }

  function quoteTime(iso) {
    const ms = parseDate(iso);
    return Number.isFinite(ms)
      ? new Date(ms + 8 * 3600000).toISOString().slice(0, 19).replace('T', ' ')
      : '待核对';
  }
  const accountingLabel = (basis) => basis === 'actual' ? '实账核算' : '参考核算';
  const quoteBasisLabel = (snapshot) => snapshot?.kind === 'automatic' || snapshot?.basis === 'reference'
    ? '历史市场参考报价' : snapshot?.basis === 'settlement' ? '实际结算凭据' : '历史登记报价';
  const historicalFeeAction = '更正历史付款费率';
  const historicalFeeKind = 'historical-card-fee';
  const rateIs = (value, fraction) => typeof value === 'string' && new RegExp(`^0\\.${fraction}0*$`).test(value);
  function canCorrectHistoricalFee(order) {
    return Boolean(localData && canManageOrders() && order && order.product === 'GPT' && order.payment === '银行卡' &&
      order.costBasis === 'standard' && !order.cancelled && order.source !== '线上代充' && !order.taskId &&
      !order.taskEvidenceId && !order.rechargeCompletedAt && order.costSettings?.version === 2 &&
      rateIs(order.costSettings.cardPercent, '08') &&
      !(order.corrections || []).some(item => item?.kind === historicalFeeKind));
  }
  function matchingHistoricalFeeRules(previous, next) {
    if (!next || !Number.isSafeInteger(next.version) || next.version <= 2 || !rateIs(next.cardPercent, '008')) return false;
    const keys = [...new Set([...Object.keys(previous || {}), ...Object.keys(next)])]
      .filter(key => !['version', 'cardPercent'].includes(key));
    return keys.every(key => Object.hasOwn(previous, key) && Object.hasOwn(next, key) &&
      JSON.stringify(previous[key]) === JSON.stringify(next[key]));
  }

  function localCostLine(order, result, row, amount, index = 0) {
    const rule = order.costSettings, rate = order.fxSnapshot?.rates;
    const currency = row.originalCurrency;
    const original = `${row.originalAmount} ${currency}`;
    const converted = currency === result.currency ? amount(row.amount) : `${original} · 折合 ${amount(row.amount)}`;
    let equation = statisticsFeeTypes.find(([key]) => key === row.key)?.[2];
    let conversionBase = original;
    if (row.key === 'payment-percent') {
      const percent = display(M.multiply(rule.cardPercent, '100'));
      const fee = `${order.paidAmount} ${order.paidCurrency} × ${percent}%`;
      conversionBase = `（${fee}）`;
      equation = `${fee} = ${original}。`;
    } else if (row.key === 'card-issue' && result.singleUseCardFee) {
      equation = row.label === '原单已登记开卡费'
        ? `使用本单已登记的开卡费 ${original}。`
        : `一次性虚拟卡按原单冻结的费用规则计一次开卡费 ${original}。`;
    } else if (row.key === 'card-issue' && result.cardIssue) {
      const { count, total, totalUsd } = result.cardIssue;
      equation = `${total ?? totalUsd} ${currency} ÷ 同卡成功开通 ${count} 单，分摊尾差后本单为 ${original}。`;
    } else if (row.key === 'subscription' && order.payment === '苹果内购' && isClaude(order)) {
      const discounted = `${order.paidAmount} ${order.paidCurrency} × ${rule.appleDiscount}`;
      conversionBase = `（${discounted}）`;
      equation = `${discounted} = ${original}。`;
    } else if (row.key === 'recovery' && order.payment === '苹果内购') {
      conversionBase = '到账回款按原单可收回比例计算的金额';
    }
    if (row.expenseReceipt) {
      const { source, reference } = row.expenseReceipt;
      const basis = `凭据 ${source} · ${reference}。`;
      equation = row.key === 'card-issue' ? basis + equation : basis + `用于本单核算的账单金额为 ${original}。`;
    }
    const conversion = currency !== result.currency && rate?.[currency] && rate?.[result.currency]
      ? ` ${conversionBase} ×（${rate[currency]} ÷ ${rate[result.currency]}）折合 ${amount(row.amount)}。` : '';
    return `<div class="property-row commerce-stat-cost-line"><div class="title-with-help"><span>${E(row.label)}</span>${A.titleInfo(
      row.label, (equation || '') + conversion, `order-cost-line-${row.key}-${index}`
    )}</div><strong>${E(converted)}</strong></div>`;
  }

  function localCostDetail(order) {
    const inStatistics = S.route === 'orders/statistics';
    const currency = inStatistics ? statisticsCurrency() : costSettings.currency;
    const clock = inStatistics ? moduleState.statsFilters.asOf || orderEvaluationTime() : Date.now();
    const expenseState = prepareExpenseReceipts();
    const expenses = statisticsExpenseAccounting(clock, expenseState);
    const { cost: result, revenue: receipt, gain, originalProfit, reasons: pending } = statisticsFact(order, currency, clock, expenses);
    const amount = value => `${display(value)} ${currencyLabel(currency)}`;
    const snapshot = order.fxSnapshot;
    const issue = result?.cardIssue;
    const issueCurrency = issue?.currency || 'USD';
    const allocation = issue && order.costBasis !== 'actual' ? property('开卡成本分摊依据',
      `同卡已确认开通 ${issue.count} 单 · 原卡费用 ${issue.total ?? issue.totalUsd} ${issueCurrency} · 本单份额 ${issue.amount ?? issue.amountUsd} ${issueCurrency} · 截至 ${quoteTime(issue.asOf)}`)
      : result?.cardIssueUnallocated ? property('开卡费用', result?.cardIssueUnallocatedReason || '原付款卡未记录，开卡费未分摊') : '';
    const output = result
      ? result.items.map((row, index) => localCostLine(order, result, row, amount, index)).join('') + allocation +
        property('原成本合计', amount(result.originalCost)) +
        (result.recoveryItem ? localCostLine(order, result, { ...result.recoveryItem, label: '实际收回成本' }, amount)
          : property('实际收回成本', amount(result.recoveredCost))) +
        property('回款后净成本', amount(result.netCost))
      : order.costBasis === 'actual' && order.actualCostAmount
        ? property('实际总成本', `${display(order.actualCostAmount)} ${currencyLabel(order.actualCostCurrency)}`) : '';
    const feeCorrection = (order.corrections || []).find(item => item?.kind === historicalFeeKind);
    const originalFeeRules = feeCorrection?.previous?.costSettings;
    const grossReceipt = isClaude(order) && order.source === '历史入库' && orderReceiptRecorded(order)
      ? property('客户实收（退款前）', `${display(order.saleAmount)} ${currencyLabel(order.saleCurrency)}`) : '';
    const paidAmount = !amountValid(order.paidAmount || '')
      ? '未登记' : `${display(order.paidAmount)} ${currencyLabel(order.paidCurrency)}`;
    const category = result?.cardIssueUnallocated || result?.partial ? '已知部分' : result ? accountingLabel(result.basis) : '计算缺项';
    return panelTitle('本单成本', '净成本 = 费用合计 − 渠道已到账回款。利润 = 客户确认净收款 − 净成本。' + statisticsQuoteHelp) +
      expenseStatus(expenseState) +
      `<div class="property-list">${property('代付金额', paidAmount)}${property('售卖金额', `${display(order.saleAmount)} ${currencyLabel(order.saleCurrency)}`)}${grossReceipt}${property('成本依据', order.costBasis === 'actual' ? '实际总成本' : '订单冻结的费用规则')}${property('核算类别', category)}${property('费用规则版本', order.costSettings?.version ? `V${order.costSettings.version}` : '待核对')}${feeCorrection ? property('历史付款费率更正', '8% → 0.8% · 原 V2 规则已保留') + property('历史原费用规则', `V2 · 付款费率 8% · 每笔 ${originalFeeRules?.cardPerPaymentUsd || '待核对'} 美元 · 开卡 ${originalFeeRules?.cardIssueUsd || '待核对'} 美元`) + property('更正依据', feeCorrection.reason) : ''}${property('客户累计退款', `${display(sum(order.refunds || [], (row) => row.amount))} ${currencyLabel(order.saleCurrency)}`)}${property('退款后净收款', receipt === null ? '待确认' : amount(receipt))}${output}${property(result?.cardIssueUnallocated ? '已知参考收益' : '本单自动计算利润', gain === null || order.cancelled ? '—' : amount(gain))}${originalProfit && !order.cancelled ? property('原币利润', `${display(originalProfit.amount)} ${currencyLabel(originalProfit.currency)}`) : ''}${property('计算缺项', [...pending, ...(result?.cardIssueUnallocated ? ['开卡费未分摊'] : [])].join('、') || '无')}${result?.appleLedgerNote ? property('Apple 台账', result.appleLedgerNote) : ''}</div>${canCorrectHistoricalFee(order) ? panelTitle('历史费用规则', '请先核实此订单的实际付款费率，再单独更正。', A.button('更正历史付款费率', 'commerce-order-fee-correction', '', '', `data-id="${E(order.id)}"`)) : ''}${
      panelTitle('订单汇率快照', '每 1 单位外币对应的人民币金额。仅使用本订单记录的汇率。', canManageOrders() && finance && !snapshot && !order.cancelled
        ? A.button('登记汇率快照', 'commerce-order-fx', 'primary', '', `data-id="${E(order.id)}"`) +
          (finance.requestAutomaticSnapshot && S.actor?.role !== 'employee'
            ? A.button('获取并冻结自动报价', 'commerce-order-auto-fx', '', '', `data-id="${E(order.id)}"`)
            : '')
        : '')
    }${snapshot ? `<div class="property-list">${property(snapshot.kind === 'automatic' ? '自动报价来源' : '手工登记来源', snapshot.source)}${property('汇率依据', quoteBasisLabel(snapshot))}${snapshot.fetchedAt ? property('采集时间（北京时间）', quoteTime(snapshot.fetchedAt)) : ''}${property('报价时点（北京时间）', quoteTime(snapshot.at))}${property('有效截止（北京时间）', quoteTime(snapshot.expiresAt))}${property('核算时点（北京时间）', quoteTime(snapshot.basisAt))}${Object.entries(snapshot.rates).map(([code, rate]) => property(currencyLabel(code), rate)).join('')}</div>`
      : result && order.saleCurrency === currency
        ? A.empty('本次按原币核算', '折算到其他币种时使用覆盖本次订阅时点的报价。')
        : A.empty('尚无订单汇率快照', finance?.requestAutomaticSnapshot
          ? '可获取覆盖本次订阅时点的有效报价，或根据原订单的凭据手工登记。'
          : '核对原订单的真实报价凭据后登记。当前使用手工来源。')}`;
  }
  async function openHistoricalFeeCorrection(id) {
    const order = orders.find(row => row.id === id), actorId = currentOperator().id;
    if (!canCorrectHistoricalFee(order) || !actorId) return;
    const orderVersion = order.version, route = S.route, context = S.drawerContext;
    historicalFeeReview = undefined;
    try {
      const snapshot = await localData.load('settings');
      if (currentOperator().id !== actorId || S.route !== route || S.drawerContext !== context ||
          orders.find(row => row.id === id)?.version !== orderVersion) return;
      const rules = { ...safeClone(costSettings), ...(snapshot.data?.costSettings || {}) };
      if (!matchingHistoricalFeeRules(order.costSettings, rules)) {
        A.notify('当前费用规则与本单原规则的其他项目不一致，暂不能更正，请先核对设置');
        return;
      }
      historicalFeeReview = { id, actorId, version: orderVersion, rules };
      const key = `commerce-fee-correction:${id}`, draft = S.drafts.get(key) || {};
      A.openDrawer('更正历史付款费率', `${order.orderNo} · 仅更正这笔订单。原 V2 规则和更正记录会保留。`,
        `<div class="property-list">${property('原付款手续费', '8%')}${property('核对后付款手续费', '0.8%')}${property('每笔固定手续费', `${rules.cardPerPaymentUsd} 美元`)}${property('开卡费规则', `${rules.cardIssueUsd} 美元`)}</div><form id="commerce-fee-correction-form" data-commerce-draft="${E(key)}" novalidate><input type="hidden" name="commerce-id" value="${E(id)}" /><input type="hidden" name="commerce-version" value="${E(draft['commerce-version'] || orderVersion)}" /><div class="commerce-field-grid">${field('核对依据', 'fee-reason', `<textarea id="commerce-fee-reason" name="commerce-fee-reason" rows="2" maxlength="200">${E(draft['commerce-fee-reason'] || '')}</textarea>`, true, '填写可核对的依据，不填写密码、密钥或完整卡号。', 'commerce-span-all')}</div></form>`,
        A.button('取消', 'drawer-close') + '<button type="submit" form="commerce-fee-correction-form" class="button primary">保存更正</button>', key);
    } catch { A.notify('费用规则读取失败，请稍后重试'); }
  }
  function saveHistoricalFeeCorrection(form) {
    if (!localData || !canManageOrders() || saving) return;
    const raw = A.readForm(form), id = value(raw, 'id'), reason = value(raw, 'fee-reason');
    const order = orders.find(row => row.id === id), review = historicalFeeReview;
    const validReason = reason && reason.length <= 200 && !/(?:\d[ -]?){12,19}/.test(reason);
    A.setError('commerce-fee-reason', validReason ? '' : '请填写核对依据，最多 200 字且不能包含完整卡号');
    if (!validReason) return;
    if (!review || review.id !== id || review.actorId !== currentOperator().id ||
        String(review.version) !== value(raw, 'version') || order?.version !== review.version ||
        !canCorrectHistoricalFee(order) || !matchingHistoricalFeeRules(order.costSettings, review.rules)) {
      A.notify('订单或核对资料已变化，请重新打开后核对');
      return;
    }
    const key = form.dataset.commerceDraft;
    persistCommerce(historicalFeeAction, () => {
      const current = orders.find(row => row.id === id);
      if (!current || current.version !== review.version || !canCorrectHistoricalFee(current)) {
        A.notify('订单已变化，请重新核对');
        return false;
      }
      const previous = safeClone(current), operator = currentOperator();
      delete previous.corrections; delete previous.refunds; delete previous.bankReturns;
      const version = current.version + 1;
      current.corrections = [...(current.corrections || []), { id: uid('commerce-correction'),
        kind: historicalFeeKind, verified: true, reason, previous, versionAfter: version,
        at: now(), actor: operator.name, actorId: operator.id }];
      Object.assign(current, { costSettings: safeClone(review.rules), version,
        updatedAt: now(), updatedBy: operator.name, updatedById: operator.id });
      log(historicalFeeAction, id, `${current.orderNo} · 原因：${reason}`);
    }, () => {
      historicalFeeReview = undefined;
      cleanClose(key);
      if (S.route.startsWith('orders/detail/')) A.render();
      else orderDetail(id, 'costs');
      A.notify('历史付款费率已更正，原规则已保留');
    });
  }
  async function freezeAutomaticSnapshot(id, trigger) {
    const order = orders.find((row) => row.id === id);
    if (!localData || !finance?.requestAutomaticSnapshot || !order || order.cancelled ||
        order.fxSnapshot || automaticSnapshotRequests.has(id)) return;
    const actorId = S.actor?.id;
    automaticSnapshotRequests.add(id);
    if (trigger) trigger.disabled = true;
    try {
      const result = await finance.requestAutomaticSnapshot(id, order.version);
      if (S.actor?.id !== actorId) return;
      acceptLocalCommerce(result);
      if (trigger?.isConnected && trigger.closest('#drawer')?.open) orderDetail(id, 'costs');
      if (S.route.startsWith('orders/')) A.render();
      if (trigger) A.notify('自动汇率快照已冻结');
    } catch (error) {
      if (trigger && S.actor?.id === actorId) A.notify(error.message || '暂时无法冻结自动报价');
    } finally {
      automaticSnapshotRequests.delete(id);
      if (trigger?.isConnected) trigger.disabled = false;
    }
  }
  function openFxSnapshot(id) {
    const order = orders.find((row) => row.id === id);
    if (!localData || !finance || !order || order.fxSnapshot || order.cancelled) return;
    const key = `commerce-fx:${id}`;
    const draft = S.drafts.get(key) || {};
    const v = (name) => value(draft, name);
    const required = finance.requiredQuoteCurrencies(order);
    const rateInputs = [...new Set([...currencies, ...required])].filter((code) => code !== 'CNY').map((code) => {
      const fieldId = `fx-${code}`;
      return field(currencyLabel(code), fieldId, input(fieldId, v(fieldId), 'inputmode="decimal"'), required.includes(code));
    }).join('');
    A.openDrawer(
      '登记订单汇率快照',
      `${order.orderNo} · 开通时点 ${quoteTime(finance.orderAccountingAt(order))}（北京时间）。保存后冻结。`,
      `<form id="commerce-fx-form" data-commerce-draft="${E(key)}" novalidate><input type="hidden" name="commerce-id" value="${E(id)}" /><input type="hidden" name="commerce-version" value="${E(v('version') || order.version)}" /><div class="commerce-field-grid">${field('汇率依据', 'fx-basis', select('fx-basis', [['reference', '历史参考报价'], ['settlement', '实际结算凭据']], v('fx-basis') || 'reference'), true)}${field('报价来源与凭据', 'fx-source', input('fx-source', v('fx-source'), 'maxlength="160"'), true, '填写可核对的真实来源与报价凭据编号。', 'commerce-span-all')}${field('报价时点', 'fx-at', input('fx-at', v('fx-at'), 'type="datetime-local"'), true)}${field('有效截止', 'fx-expiresAt', input('fx-expiresAt', v('fx-expiresAt'), 'type="datetime-local"'), true, '报价在该时刻起失效；时间均为北京时间。')}</div><section class="form-section"><h3>每 1 单位外币折合人民币</h3><p class="footnote">人民币基准固定为 1，马币用于统计切换。汇率最多八位小数。</p><div class="commerce-field-grid">${rateInputs}</div></section></form>`,
      A.button('取消', 'drawer-close') + '<button type="submit" form="commerce-fx-form" class="button primary">保存汇率快照</button>',
      key
    );
  }
  function saveFxSnapshot(form) {
    if (!localData || !finance || saving) return;
    saveDrafts();
    const raw = A.readForm(form);
    const order = orders.find((row) => row.id === value(raw, 'id'));
    const version = value(raw, 'version');
    if (!order || order.cancelled || order.fxSnapshot || String(order.version) !== version) {
      A.notify('订单版本已变化或已有快照，请重新核对');
      return;
    }
    let snapshot;
    try {
      snapshot = finance.createOrderSnapshot({
        source: value(raw, 'fx-source'),
        basis: value(raw, 'fx-basis') || 'reference',
        at: value(raw, 'fx-at'),
        expiresAt: value(raw, 'fx-expiresAt'),
        rates: Object.fromEntries([...new Set([...currencies, ...finance.requiredQuoteCurrencies(order)])].filter(code => code !== 'CNY').map(code => [code, value(raw, `fx-${code}`)]))
      }, order);
    } catch (error) {
      A.notify(error.message);
      return;
    }
    const key = form.dataset.commerceDraft;
    persistCommerce(finance.snapshotAction, () => {
      const current = orders.find((row) => row.id === order.id);
      if (!current || current.cancelled || current.fxSnapshot || String(current.version) !== version) {
        A.notify('订单版本已变化或已有快照，请重新核对');
        return false;
      }
      const operator = currentOperator();
      Object.assign(current, {
        fxSnapshot: snapshot, version: current.version + 1,
        updatedAt: now(), updatedBy: operator.name, updatedById: operator.id
      });
      log(finance.snapshotAction, current.id, current.orderNo);
    }, () => {
      cleanClose(key);
      if (S.route.startsWith('orders/detail/')) A.render();
      else orderDetail(order.id, 'costs');
      A.notify('订单汇率快照已冻结');
    }, [], undefined, '正在保存汇率快照');
  }
  function renderLocalFxSources(orders) {
    const rows = orders.filter((order) => order.fxSnapshot);
    if (!rows.length) return A.empty('暂无订单汇率快照', '可从订单详情的「成本与汇率」登记。');
    return tableList([
      { id: 'orderNo', label: '订单编号' },
      { id: 'source', label: '报价来源', render: (row) => E(row.fxSnapshot.source) },
      { id: 'basis', label: '汇率依据', render: (row) => E(quoteBasisLabel(row.fxSnapshot)) },
      { id: 'at', label: '报价时点', render: (row) => E(quoteTime(row.fxSnapshot.at)) },
      { id: 'expiresAt', label: '有效截止', render: (row) => E(quoteTime(row.fxSnapshot.expiresAt)) },
      { id: 'actions', label: '操作', action: true, render: (row) =>
        A.textAction('查看快照', 'commerce-order-fx-detail', `data-id="${E(row.id)}"`) }
    ], rows, 'commerce-stat-snapshots', '', row => row.fxSnapshot.at);
  }

  function costDetail(order) {
    if (localData) return localCostDetail(order);
    const cost = costsFor(order),
      pending = pendingReasons(order);
    return `<div class="property-list">${property('代付金额', `${display(order.paidAmount)} ${currencyLabel(order.paidCurrency)}`)}${property('售卖金额', `${display(order.saleAmount)} ${currencyLabel(order.saleCurrency)}`)}${property('核算依据', order.costBasis === 'actual' ? '实际总成本' : '标准费用规则')}${property('开卡费快照', order.issueFeeSnapshot?.applied ? `${order.issueFeeSnapshot.amountUsd} ${currencyLabel('USD')} · 已在本单一次计入` : '本单未计入开卡费')}${property('规则版本', `V${order.costSettings.version}`)}${property('汇率快照', order.rateAt)}${cost.items.map((row) => property(row.label, `${display(row.amount)} ${currencyLabel('CNY')}`)).join('')}${property('标准净成本合计', `${display(cost.standard)} ${currencyLabel('CNY')}`)}${property('实际净成本（已减 Apple 到账退回）', cost.actual === null ? '未录入' : `${display(cost.actual)} ${currencyLabel('CNY')}`)}${property('累计退款', `${display(sum(order.refunds, (row) => row.amount))} ${currencyLabel(order.saleCurrency)}`)}${property('本单核算收益', profit(order) === null ? '待核算' : `${display(shownCurrency(profit(order), costSettings.currency, order.rates))} ${currencyLabel(costSettings.currency)}`)}${property('核算缺口', pending.join('、') || '已确认')}${property('租金发放', '仅记发放状态，实际租金已计成本，不再次扣除')}</div>${panelTitle('订单采用的演示汇率')}${A.table(
      [
        { id: 'currency', label: '币种', render: (row) => E(currencyLabel(row.currency)) },
        { id: 'rate', label: '兑人民币' }
      ],
      Object.entries(order.rates).map(([currency, rate]) => ({ id: currency, currency, rate })),
      '',
      'commerce-order-rates'
    )}`;
  }
  function refundRecords(order) {
    const returns = A.modules.appleBalance?.listRefunds?.(order.id) || [];
    const canEdit = canManageOrders();
    const appleColumns =
      localData && (order.payment === '苹果内购' || returns.length)
        ? [
            { id: 'appleId', label: '原付款苹果 ID', render: (row) => E(row.appleId || '—') },
            {
              id: 'appleAmount',
              label: 'ID 回款金额',
              render: (row) =>
                row.appleAmount ? E(`${display(row.appleAmount)} ${currencyLabel('USD')}`) : '—'
            },
            { id: 'appleStatus', label: 'ID 回款状态', render: (row) => E(row.appleStatus || '—') }
          ]
        : [];
    const rows = (order.refunds || []).map((refund) => {
      const returned = returns.find((row) => row.id === refund.id);
      return {
        ...refund,
        appleId:
          returned &&
          (returned.appleEmail ||
            A.modules.appleBalance.get?.(returned.appleIdId)?.email ||
            order.paymentId),
        appleAmount: returned?.amount,
        appleStatus: { pending: '待回款', received: '已回款', none: '无需回款' }[returned?.status]
      };
    });
    const bankSection =
      localData && order.payment === '银行卡'
        ? `<section class="form-section">${panelTitle('银行卡实际回款', '', canEdit ? A.button('登记银行卡实际回款', 'commerce-bank-return', '', 'return', `data-id="${E(order.id)}" ${M.compare(bankReturnLimit(order), '0') > 0 ? '' : 'disabled'}`) : '')}<div class="commerce-cost-strip"><span>已实际回款 <strong>${display(bankReturned(order))} ${currencyLabel(order.paidCurrency)}</strong></span></div>${A.table(
            [
              { id: 'amount', label: '实际回款金额' },
              { id: 'currency', label: '币种', render: (row) => E(currencyLabel(row.currency)) },
              { id: 'at', label: '实际到账时间' },
              { id: 'reason', label: '到账依据' },
              { id: 'actor', label: '登记人' }
            ],
            window.IDListOrder.sortByRecordTime(order.bankReturns || [], row => row.at),
            '',
            'commerce-bank-returns'
          )}</section>`
        : '';
    return `<div class="commerce-cost-strip"><span>原实收 <strong>${display(order.saleAmount)} ${currencyLabel(order.saleCurrency)}</strong></span><span>可继续退款 <strong>${display(refundable(order))} ${currencyLabel(order.saleCurrency)}</strong></span></div>${
      canEdit && returns.some((row) => row.status === 'pending')
        ? `<div class="toolbar">${A.button('处理 Apple ID 回款', 'commerce-apple-refund', '', 'return', `data-id="${E(order.id)}"`)}</div>`
        : ''
    }${
      order.refunds.length
        ? A.table(
            [
              { id: 'amount', label: '退款金额' },
              { id: 'currency', label: '币种', render: (row) => E(currencyLabel(row.currency)) },
              { id: 'at', label: '退款时间' },
              { id: 'reason', label: '原因' },
              { id: 'actor', label: '登记人' },
              ...appleColumns
            ],
            window.IDListOrder.sortByRecordTime(rows, row => row.at),
            '',
            'commerce-refunds'
          )
        : A.empty('暂无退款记录', '登记实际退款后保留金额、时间、原因与操作人。')
    }${bankSection}`;
  }
  function renewalChain(order) {
    const rows = orders
      .filter(row => personalProduct(order.product) ? row.customerId === order.customerId &&
        (sameSubscriptionAccount(row, order, false) || order.previousSubscriptionOrderId === row.id ||
          row.previousSubscriptionOrderId === order.id) : isClaude(row) && sameSubscriptionAccount(row, order))
      .sort((a, b) => String(a.start).localeCompare(String(b.start)));
    return A.table(
      [
        { id: 'orderNo', label: '独立订单', render: row => A.textAction(row.orderNo,
          'commerce-order-detail', 'data-id="' + E(row.id) + '"') },
        { id: 'businessType', label: '业务类型' },
        { id: 'start', label: '订阅时间' },
        { id: 'expiry', label: '到期时间' }
      ],
      rows,
      '',
      'commerce-claude-history'
    );
  }

  function rentBatchStatus(batch) {
    const sent = batch.items.filter((row) => row.status === '已发放').length;
    return sent === batch.items.length
      ? '发放完毕'
      : sent > 0
        ? '部分完成'
        : batch.items.every((row) => row.status === '已取消')
          ? '已取消'
          : '待发放';
  }
  function renderRentList() {
    const rows = rentBatches.filter(
      (row) => !S.query || `${row.id} ${row.notes}`.includes(S.query)
    );
    return (
      A.header('付租批次', '', routeButton('返回 Claude 订单', claudeOrdersRoute, '', 'return')) +
      '<section class="panel">' + toolbar('搜索批次或备注') +
      (rows.length
        ? A.table(
            [
              { id: 'id', label: '付租批次' },
              { id: 'count', label: '明细数量', render: (row) => String(row.items.length) },
              {
                id: 'status',
                label: '发放状态',
                render: (row) =>
                  A.tag(
                    rentBatchStatus(row),
                    rentBatchStatus(row) === '发放完毕' ? 'success' : 'warning'
                  )
              },
              { id: 'at', label: '创建时间' },
              { id: 'notes', label: '备注', long: true },
              {
                id: 'actions',
                label: '操作',
                action: true,
                render: (row) =>
                  `<div class="action-links">${A.textAction('逐项处理', 'commerce-rent-detail', `data-id="${row.id}"`)}${A.textAction('复制明细', 'commerce-rent-copy', `data-id="${row.id}"`)}</div>`
              }
            ],
            window.IDListOrder.sortByRecordTime(rows, row => row.at),
            '',
            'commerce-rent-batches'
          )
        : A.empty('还没有付租批次', '已有批次会显示在这里。新续费请从「续费管理」送财务。')) +
      '</section>'
    );
  }
  function renderRentBatch(id) {
    const batch = rentBatches.find((row) => row.id === id);
    if (!batch)
      return A.header('付租批次') + A.empty('批次不存在', '请返回 Claude 订单查看现有批次。');
    return (
      A.header(
        '租金发放批次详情',
        `${batch.id} · 逐项登记发放状态，不重复扣除订单成本。`,
        routeButton('返回批次列表', claudeRentalsRoute) +
          A.button('复制明细', 'commerce-rent-copy', '', 'copy', `data-id="${batch.id}"`)
      ) +
      `<section class="panel">${panelTitle(batch.id, batch.notes, '', 'data-page-actions')}${A.table(
        [
          { id: 'email', label: '账号邮箱' },
          { id: 'tenantId', label: '发放对象', render: (row) => E(tenantLabel(row.tenantId)) },
          { id: 'period', label: '租赁期间' },
          {
            id: 'status',
            label: '发放状态',
            render: (row) =>
              A.tag(
                row.status,
                row.status === '已发放'
                  ? 'success'
                  : row.status === '发放失败'
                    ? 'danger'
                    : 'warning'
              )
          },
          { id: 'paidAt', label: '发放时间' },
          { id: 'notes', label: '备注', long: true },
          {
            id: 'actions',
            label: '操作',
            action: true,
            render: (row) =>
              `<div class="action-links">${row.status !== '已发放' && row.status !== '已取消' ? A.textAction('登记发放', 'commerce-rent-item', `data-batch="${batch.id}" data-id="${row.id}"`) : ''}${A.textAction('记录', 'commerce-rent-item-log', `data-batch="${batch.id}" data-id="${row.id}"`)}</div>`
          }
        ],
        batch.items,
        '',
        'commerce-rent-items'
      )}${panelTitle('批次记录')}${timeline(batch.id)}</section>`
    );
  }

  const statisticsBasis = { actual: '实账', reference: '参考', partial: '成本未核全' };
  const statisticsFeeTypes = [
    ['subscription', '订阅代付', '银行卡取本单确认的代付金额。Claude 苹果内购取订阅面额 × 本单冻结的苹果内购折扣。'],
    ['kyc', 'KYC 认证成本', '有本单 KYC 记录才计费。已核对的实付凭据可以替换规则金额，或从实际总成本中拆出。'],
    ['service', '代付服务费', 'Claude 真实卡订单按原单冻结的代付服务费（MYR）逐笔折算。'],
    ['card-issue', '开卡费', '一次性虚拟卡按原单规则逐单计费。共用卡的开卡费按同卡成功开通笔数分摊。已登记的发卡实付可替换原卡规则金额。'],
    ['payment-percent', '比例手续费', '银行卡订阅代付金额 × 本单冻结的付款费率，适用于虚拟卡等使用通用费用规则的订单。'],
    ['payment-fixed', '固定手续费', '每笔按本单冻结的固定手续费（USD）折算，适用于使用通用银行卡费用规则的订单。'],
    ['platform-fee', '平台手续费', '来源渠道为淘宝或咸鱼的订单，按净收款乘本单冻结的对应平台手续费率计算。'],
    ['email', '邮箱成本', '按本单确认的邮箱成本金额和原币折算。费用设置在有明确邮箱来源时用于录单，历史统计取原单金额。'],
    ['fx-fee', '独立换汇手续费', '已包含在实际总成本的手续费单独列出。经核对另扣的手续费加计到订单成本。'],
    ['actual-total', '实际总成本未拆分', '未拆分金额 = 原单退回前的实际总成本 − 已核对且包含在总成本中的同币种费用。'],
    ['recovery', '已到账回款', '作为成本抵减。银行卡取原单实际到账；苹果内购按订单折扣或实际成本中可收回部分折算。'],
    ['rounding', '折算尾差', '订单净成本与各项折算金额相加可能相差万分位，归到此行以便逐单对平。']
  ];
  const expenseCategories = [
    ['kyc', 'KYC 认证实付'], ['card-issue', '发卡实付'], ['fx-fee', '独立换汇手续费']
  ];
  const expenseCategoryName = Object.fromEntries(expenseCategories);
  const expenseModeLabel = {
    cash: '单独对账', included: '已含在实际总成本', 'add-fx': '另扣换汇费，加计成本',
    'replace-kyc': '用实付替换本单 KYC', 'replace-card': '用实付替换同卡开卡费'
  };
  const expenseScope = 'order-expense-receipts';
  const expenseQuery = 'receipts';
  let expenseReceipts;
  const statisticsAmount = amount => amount == null ? '—' : display(amount);
  const originalProfitText = ({ amount, currency }) => `原币利润 ${display(amount)} ${currency}`;
  const statisticsSum = (rows, get) => {
    const values = rows.map(get).filter(amount => amount != null);
    return values.length ? sum(values, amount => amount) : null;
  };
  const statisticsCurrency = () => moduleState.statsFilters.currency || costSettings.currency;
  const statisticsProduct = product => isClaude({ product }) ? 'Claude' : product;
  const statisticsEligible = order => !statisticsCancelled(order) && !order.draft &&
    order.entitlementStatus !== 'failed' && !['draft', 'failed', '草稿', '失败'].includes(order.status);
  const statisticsCancelled = order => order.cancelled || ['cancelled', '已撤单'].includes(order.status);
  const statisticsDate = (order, basis) => basis === 'opened'
    ? subscriptionTime(finance?.orderAccountingAt(order) || order.start)
    : subscriptionTime(order.createdAt);
  const statisticsMatchesProduct = (order, filter) => !filter || order.product === filter ||
    statisticsProduct(order.product) === filter ||
    (filter === '其他业务' && !Object.hasOwn(productPlans, order.product));
  const statisticsDateOnly = /^\d{4}-\d{2}-\d{2}$/;
  let statisticsLink;
  function applyStatisticsLink(search) {
    if (statisticsLink === search) return;
    statisticsLink = search;
    if (!search) return;
    const query = new URLSearchParams(search);
    const { from, to, dateBasis, currency, product } = Object.fromEntries(query);
    const cutoff = Number(query.get('until'));
    const asOf = Number(query.get('asOf'));
    moduleState.statsFilters = {
      from: statisticsDateOnly.test(from) ? from : '',
      to: statisticsDateOnly.test(to) ? to : '',
      dateBasis: dateBasis === 'opened' ? 'opened' : 'created',
      currency: ['CNY', 'MYR'].includes(currency) ? currency : '',
      product: Object.hasOwn(productPlans, product) || ['Claude', '其他业务'].includes(product) ? product : '',
      until: Number.isSafeInteger(cutoff) && cutoff > 0 ? cutoff : undefined,
      asOf: Number.isSafeInteger(asOf) && asOf > 0 && asOf <= Date.now() ? asOf : undefined
    };
    moduleState.statsTab = query.get('view') === 'gaps' ? 'pending' : 'overview';
    moduleState.statsSource = null;
    moduleState.statsExpanded = '';
    S.query = '';
    S.page = 1;
  }
  const statisticsPlanKey = (product, plan) => `${product}:${plan}`;
  const statisticsPlanLabel = (product, plan) => `${statisticsProduct(product)} ${plan || '套餐待归类'}`;
  const statisticsQuoteHelp = '跨币种折算金额 = 原币金额 ×（原币兑 CNY 汇率 ÷ 统计币兑 CNY 汇率）。逐笔使用原单冻结汇率，金额最多显示四位小数。';

  function statisticsPlan(order) {
    if (typeof order.plan !== 'string' || !order.plan.trim()) return '';
    const plan = claudeOrderPlan(order.product, order.plan.trim());
    return productPlans[order.product]?.includes(plan) || (order.product === 'GPT' && plan === 'Go') ? plan : '';
  }

  function statisticsChannel(order) {
    const payment = order.payment || '支付方式待核对';
    const region = order.payment === '苹果内购' && order.appleStoreRegion
      ? window.IDAppleFunding?.appleRegions?.[order.appleStoreRegion] || order.appleStoreRegion
      : order.billingCountry;
    return [payment, order.paidCurrency, region].filter(Boolean).join(' · ');
  }

  function statisticsFact(order, currency, clock, expenses) {
    let cost = null, gain = null, originalProfit, revenue, reasons;
    if (localData && finance) {
      const fact = orderAccountingFact(order, localAccountingOptions(order, currency, clock, expenses));
      ({ cost, gain, originalProfit, revenue } = fact);
      const { result } = fact;
      reasons = financialPendingReasons(order, result);
      if (revenue === null && orderReceiptRecorded(order)) reasons.push('净收款缺有效金额或折算汇率');
    } else if (localData) {
      revenue = null;
      reasons = financialPendingReasons(order);
      if (orderReceiptRecorded(order)) reasons.push('净收款缺有效金额或折算汇率');
    } else {
      const rates = order.rates || fxRates;
      const toDisplayCurrency = amount => shownCurrency(amount, currency, rates);
      const demo = costsFor(order);
      const demoProfit = profit(order);
      reasons = financialPendingReasons(order);
      revenue = orderReceiptRecorded(order) && amountValid(order.saleAmount || '')
        ? toDisplayCurrency(cny(refundable(order), order.saleCurrency, rates)) : null;
      if (paymentRecordedForAccounting(order) && demo.total !== null) {
        const items = demo.actual === null ? demo.items : [
          { key: 'actual-total', originalAmount: order.actualCostAmount, originalCurrency: order.actualCostCurrency,
            amount: cny(order.actualCostAmount, order.actualCostCurrency, rates) },
          ...demo.items.filter(item => item.key === 'recovery')
        ];
        cost = { basis: 'reference', netCost: toDisplayCurrency(demo.total),
          items: items.map(item => ({ ...item, amount: toDisplayCurrency(item.amount) })) };
        gain = demoProfit === null ? null : toDisplayCurrency(demoProfit);
      }
    }

    const plan = statisticsPlan(order);
    const basis = cost?.cardIssueUnallocated || cost?.partial ? 'partial' : cost?.basis;
    return { order, plan, group: statisticsPlanKey(order.product, plan), channel: statisticsChannel(order),
      cost, basis, gain, originalProfit, revenue, reasons, pending: gain === null };
  }

  function statisticsTotals(rows) {
    const included = rows.filter(row => row.cost);
    const netCost = statisticsSum(included, row => row.cost.netCost);
    return { count: included.length, netCost,
      average: netCost === null ? null : M.divide(netCost, String(included.length)),
      profit: statisticsSum(included, row => row.gain),
      profitCount: included.filter(row => row.gain !== null).length };
  }

  function setStatisticsDates({ preset, from, to }) {
    const filters = moduleState.statsFilters;
    Object.assign(filters, { preset, from, to, until: undefined, asOf: undefined });
    moduleState.statsExpanded = '';
    moduleState.statsSource = null;
    S.page = 1;
    const scrollLeft = $('.commerce-stat-order-controls', A.activePageRegion?.()).scrollLeft;
    A.render();
    $('.commerce-stat-order-controls', A.activePageRegion?.()).scrollLeft = scrollLeft;
  }

  function statisticsFilterBar(definitions, invalidDates, dates) {
    const f = moduleState.statsFilters;
    const inputId = key => 'commerce-stat-' + key;
    const field = (key, label, control) => `<div><label for="${inputId(key)}">${label}</label>${control}</div>`;
    const select = (key, label, values, selected = f[key] || '') => field(key, label,
      `<select id="${inputId(key)}" data-stat-filter="${key}">${A.options(values, selected)}</select>`);
    const productChoices = [...new Set(Object.keys(productPlans).flatMap(product => [statisticsProduct(product), product]))];
    if (orders.some(order => !Object.hasOwn(productPlans, order.product))) productChoices.push('其他业务');
    const planChoices = [...definitions].filter(([, row]) => statisticsMatchesProduct(row, f.product))
      .map(([key, row]) => [key, statisticsPlanLabel(row.product, row.plan)]);
    const operations = [...new Set(orders.map(row => row.businessType).filter(Boolean))];
    return `<section class="panel commerce-stat-filters" aria-label="订单统计筛选"><div class="toolbar commerce-stat-filter-controls commerce-stat-order-controls">
      ${select('dateBasis', '统计日期', [['created', '订单录入日'], ['opened', '实际开通日']], f.dateBasis || 'created')}
      ${field('date-select', '时间范围', window.IDDateFilter.render({ id: 'commerce-stat-date',
        value: f.preset || (dates.from || dates.to ? 'custom' : 'all'), ...dates, all: true, compact: true, allowOpen: true,
        now: orderEvaluationTime(), onSelect: setStatisticsDates }))}
      ${select('product', '产品', [['', '全部产品'], ...productChoices])}
      ${select('plan', '套餐', [['', '全部套餐'], ...planChoices])}
      ${select('payment', '支付渠道', [['', '全部渠道'], '银行卡', '苹果内购'])}
      ${select('operation', '业务类型', [['', '全部类型'], ...operations])}
      ${select('currency', '统计币种', [['CNY', '人民币 CNY'], ['MYR', '马币 MYR']], statisticsCurrency())}
      ${A.button('重置筛选', 'commerce-stat-reset')}
      </div>${invalidDates ? '<p class="field-error commerce-stat-filter-error" id="commerce-stat-date-error" role="alert">开始日期须早于或等于结束日期。</p>' : ''}</section>`;
  }

  function statisticsSummary(rows, currency) {
    const totals = statisticsTotals(rows);
    const metrics = [
      ['count', '订单数', String(rows.length), '笔', '筛选范围内已入账的订单笔数。'],
      ['revenue', '净收款', statisticsSum(rows, row => row.revenue), currency, '客户实收减客户退款，再按各单汇率折算。'],
      ['net-cost', '已知净成本', totals.netCost, currency, '把各项已知费用换成统计币种，加总后减去已到账的渠道回款。' + statisticsQuoteHelp],
      ['profit', '自动计算利润', totals.profit, currency, '逐单用净收款减已知净成本，再加总。一次性虚拟卡按原单规则计算，留空卡号的订单照常计入。'],
      ['card-unallocated', '开卡费未分摊', String(rows.filter(row => row.cost?.cardIssueUnallocated).length), '笔', '共用卡或代充记录的开卡费暂未分摊，其余费用和利润照常计入。'],
      ['pending', '计算缺项', String(rows.filter(row => row.pending).length), '笔', '缺少能计算利润的金额、成本或汇率。「计算缺项」逐笔显示原因，并保留可计算的原币利润。']
    ];
    return `<div class="summary-strip commerce-stat-summary">${metrics.map(([id, title, amount, unit, help]) =>
      `<div class="summary-item" data-stat-metric="${id}"><div class="summary-label"><span>${title}</span>${A.titleInfo(title, help, 'stat-metric-' + id)}</div><div class="summary-number">${unit === '笔' ? amount : statisticsAmount(amount)}${amount === null ? '' : `<small>${unit}</small>`}</div></div>`).join('')}</div>`;
  }

  function statisticsSourceButton(label, key, value, attributes = '') {
    return A.textAction(label, 'commerce-stat-source', `data-stat-source="${key}" data-value="${E(value)}" ${attributes}`);
  }

  function statisticsHeading(title, description) {
    return `<div class="section-title-row"><h2>${E(title)}</h2>${A.titleInfo(title, description, 'commerce-stat-heading')}</div>`;
  }

  function statisticsToolbar(controls) {
    return `<div class="content-toolbar commerce-stat-toolbar">${tabs([
      ['overview', '统计概览'], ['fees', '费用拆分'], ['details', '来源订单'], ['pending', '计算缺项'],
      ['rates', localData ? '汇率来源' : '演示汇率记录']
    ], moduleState.statsTab, 'commerce-stats-tab', 'aria-label="订单统计视图"')}
    <div class="toolbar-right" data-page-actions>${controls}</div></div>`;
  }

  function renderStatisticsPlans(definitions, facts, currency) {
    const rows = [];
    for (const [key, definition] of definitions) {
      const selected = facts.filter(fact => fact.group === key);
      if (!selected.length && !definition.showEmpty) continue;
      rows.push({ id: key, group: key, name: statisticsPlanLabel(definition.product, definition.plan), facts: selected });
      if (moduleState.statsExpanded !== key) continue;
      const channels = new Map();
      for (const fact of selected) {
        const matching = channels.get(fact.channel) || [];
        matching.push(fact);
        channels.set(fact.channel, matching);
      }
      for (const [channel, matching] of channels)
        rows.push({ id: `${key}:${channel}`, group: key, name: channel, channel, facts: matching });
    }
    return A.table([
      { id: 'name', label: '套餐 / 渠道', render: row =>
        row.channel ? `<span class="commerce-stat-channel">${E(row.name)}</span>` : E(row.name) },
      { id: 'count', align: 'end', label: '订单数', render: row => row.facts.length },
      { id: 'revenue', align: 'end', label: `净收款（${currency}）`, headerHelp: '客户实收减退款，按每笔订单的汇率折算。',
        render: row => statisticsAmount(statisticsSum(row.facts, fact => fact.revenue)) },
      { id: 'netCost', align: 'end', label: `已知净成本（${currency}）`, mobileSummary: true,
        headerHelp: '订阅代付、开卡、KYC、手续费等已知费用折算后相加，再减已到账回款。',
        render: row => {
          const total = statisticsTotals(row.facts);
          const unallocated = row.facts.filter(fact => fact.cost?.cardIssueUnallocated).length;
          return total.count ? `<div class="commerce-stat-amounts"><strong>${statisticsAmount(total.netCost)}</strong>
            <small>单均 ${statisticsAmount(total.average)} · ${total.count} 笔${unallocated ? ` · ${unallocated} 笔开卡费未分摊` : ''}</small></div>` : '—';
        } },
      { id: 'profit', align: 'end', label: `自动计算利润（${currency}）`, mobileSummary: true,
        headerHelp: '对有净收款和已知净成本的订单，逐笔相减后加总。',
        render: row => statisticsAmount(statisticsTotals(row.facts).profit) },
      { id: 'pending', align: 'end', label: '计算缺项', mobileSummary: true, render: row => row.facts.filter(fact => fact.pending).length },
      { id: 'actions', label: '操作', action: true, render: row => {
        if (!row.facts.length) return '';
        const expanded = moduleState.statsExpanded === row.group;
        const expand = row.channel ? '' : A.textAction(expanded ? '收起渠道' : '展开渠道', 'commerce-stat-expand',
          `data-group="${E(row.group)}" aria-expanded="${expanded}"`);
        return `<div class="action-links">${statisticsSourceButton('查看订单', 'plan', row.group,
          `data-channel="${E(row.channel || '')}"`)}${expand}</div>`;
      } }
    ], rows, '', 'commerce-plan-statistics', { title: '暂无对应订单', description: '可以调整统计筛选条件。' });
  }

  function statisticsFeeItems(fact) {
    if (!fact.cost) return [];
    const { items, recoveryItem, netCost } = fact.cost;
    const lines = items.filter(item => item.key !== 'email' || fact.order.emailCostAmount);
    if (recoveryItem) lines.push({ ...recoveryItem, amount: M.subtract('0', recoveryItem.amount),
      originalAmount: M.subtract('0', recoveryItem.originalAmount) });
    const residual = M.subtract(netCost, sum(lines, line => line.amount));
    if (M.compare(residual, '0') !== 0) lines.push({ key: 'rounding', amount: residual });
    return lines;
  }

  function renderStatisticsFees(facts, currency) {
    const ledger = facts.flatMap(fact => statisticsFeeItems(fact).map(line => ({ ...line, basis: fact.basis, orderId: fact.order.id })));
    const rows = statisticsFeeTypes.filter(([key]) => key !== 'rounding' || ledger.some(line => line.key === key))
      .map(([id, name, help]) => ({ id, name, help, lines: ledger.filter(line => line.key === id) }));
    const feeCell = (row, basis) => {
      const lines = row.lines.filter(line => line.basis === basis);
      if (!lines.length) return '—';
      const originals = new Map();
      for (const { originalCurrency, originalAmount } of lines) {
        if (originalCurrency) originals.set(originalCurrency,
          M.add(originals.get(originalCurrency) || '0', originalAmount));
      }
      const detail = [...originals].map(([unit, amount]) => `${statisticsAmount(amount)} ${unit}`).join(' · ');
      return `<div class="commerce-stat-amounts">${statisticsSourceButton(
        `${statisticsAmount(sum(lines, line => line.amount))} ${currency}`, 'fee', row.id,
        `data-basis="${basis}" aria-label="查看${statisticsBasis[basis]}${row.name}订单"`
      )}<small>${new Set(lines.map(line => line.orderId)).size} 笔订单${detail ? ` · ${E(detail)}` : ''}</small></div>`;
    };
    return A.table([
      { id: 'name', label: '费用项目', render: row => `<div class="title-with-help"><span>${row.name}</span>${A.titleInfo(row.name, row.help, 'stat-fee-' + row.id)}</div>` },
      { id: 'actual', align: 'end', label: '实账', mobileSummary: true, render: row => feeCell(row, 'actual') },
      { id: 'reference', align: 'end', label: '参考', mobileSummary: true, render: row => feeCell(row, 'reference') },
      { id: 'partial', align: 'end', label: '部分已知费用', mobileSummary: true, render: row => feeCell(row, 'partial') },
      { id: 'total', align: 'end', label: `费用合计（${currency}）`, mobileSummary: true,
        headerHelp: '按每笔订单的历史汇率把左侧各项折算到同一币种后相加。',
        render: row => statisticsAmount(statisticsSum(row.lines, line => line.amount)) }
    ], rows, '', 'commerce-fee-statistics');
  }

  function checkExpenseResponse(data) {
    if (!Number.isSafeInteger(data?.version) || !Array.isArray(data?.items)) throw new Error('费用凭据回执无效');
    return data;
  }

  function showingExpenseReceipts() {
    return S.route === 'orders/statistics' && moduleState.statsTab === 'fees';
  }

  const canReadExpenses = () => canManageOrders() || currentOperator().role === 'finance';
  const expenseCurrent = state => state === expenseReceipts && state.actorId === currentOperator().id && canReadExpenses();
  function renderExpenseChanges() {
    if (S.route === 'orders/statistics' || Object.hasOwn(orderListProducts, S.route) || S.route.startsWith('orders/detail/'))
      A.render();
    const costs = $('#drawer[open] [data-order-cost-detail]');
    const order = costs && orders.find(row => row.id === costs.dataset.orderCostDetail);
    if (order) {
      const focus = costs.contains(document.activeElement) ? document.activeElement.dataset.action : '';
      costs.innerHTML = costDetail(order);
      if (focus) Array.from(costs.querySelectorAll('button')).find(node => node.dataset.action === focus)?.focus({ preventScroll: true });
    }
  }

  function loadExpenseReceipts(state = expenseReceipts) {
    if (!state || !expenseCurrent(state)) return;
    const current = localData.queries.peek(expenseScope, expenseQuery);
    if (state.pending && current?.pending) return state.pending;
    const pending = localData.queries.read(expenseScope, expenseQuery,
      async () => checkExpenseResponse(await localData.expenseReceipts()), { refresh: true }).then(result => {
      if (!expenseCurrent(state) || state.pending !== pending) return false;
      const announced = localData.pendingChangeVersions([expenseScope])[expenseScope];
      if (announced && BigInt(announced) > BigInt(result.version)) {
        state.phase = 'error';
        return false;
      }
      if (state.version == null || result.version >= state.version) Object.assign(state, result);
      state.phase = 'ready';
      return true;
    }, error => {
      if (!expenseCurrent(state) || state.pending !== pending) return false;
      if ([401, 403].includes(error.status)) Object.assign(state, { version: null, items: [] });
      state.phase = 'error';
      return false;
    }).finally(() => {
      if (!expenseCurrent(state) || state.pending !== pending) return;
      state.pending = undefined;
      renderExpenseChanges();
    });
    state.pending = pending;
    return pending;
  }

  function prepareExpenseReceipts() {
    const actorId = currentOperator().id;
    if (!localData?.expenseReceipts || !actorId || !canReadExpenses()) return;
    if (expenseReceipts?.actorId !== actorId)
      expenseReceipts = { actorId, phase: 'idle', from: '', to: '', version: null, items: [] };
    if (!expenseReceipts.pending && ['idle', 'stale'].includes(expenseReceipts.phase)) loadExpenseReceipts(expenseReceipts);
    return expenseReceipts;
  }

  function statisticsExpenseAccounting(clock, state = prepareExpenseReceipts()) {
    if (state?.version == null || !finance?.activeExpenseReceipt) return;
    const active = state.items.filter(row => finance.activeExpenseReceipt(row, clock));
    const byOrder = new Map();
    for (const row of active) {
      const items = byOrder.get(row.orderId) || [];
      items.push(row);
      byOrder.set(row.orderId, items);
    }
    return { byOrder, allocations: active.some(row => row.accountingMode === 'replace-card')
      ? finance.buildCardIssueAllocations(orders, { clock, expenseReceipts: active }) : undefined };
  }

  function expenseStatus(state) {
    if (!state || (state.phase === 'ready' && !state.pending)) return '';
    const failed = state.phase === 'error' && !state.pending;
    const message = failed ? '费用凭据读取失败' : '正在更新费用凭据';
    return `<div class="panel-body commerce-stat-expense-status"><p class="footnote" role="status">${message}，${state.version === null
      ? '金额暂按原单核算' : '保留上次凭据用于核算'}。</p>${failed
      ? A.button('重读费用凭据', 'commerce-expense-refresh') : ''}</div>`;
  }

  function renderExpenseReceipts(currency, state) {
    if (!state) return '';
    const title = panelTitle('实付凭据', '按北京时间的实际扣款日统计。原币按币种分别加总。统计币金额只汇总同币扣款及有该币结算金额的凭据。产品或套餐筛选显示关联原单的 KYC 和换汇费。发卡费在全部产品中显示为卡级支出。凭据的核算方式决定如何用于套餐成本。', state.version !== null
      ? A.button('刷新凭据', 'commerce-expense-refresh') + (canManageOrders()
        ? A.button('登记实付凭据', 'commerce-expense-record', 'primary', 'plus') : '')
      : state.phase === 'error' ? A.button('重试', 'commerce-expense-refresh') : '');
    if (state.version === null)
      return '<section class="panel commerce-stat-filters">' + title + (state.phase === 'error'
        ? A.empty('费用凭据读取失败', '请重试读取账单记录。')
        : A.empty('正在读取费用凭据', '请稍候。')) + '</section>';
    const dates = filterDates(state.preset, state.from, state.to);
    const dateFilter = window.IDDateFilter.render({ id: 'commerce-expense-date', ...dates, all: true, compact: true,
      label: '扣款日期范围', value: state.preset || 'all', allowOpen: true, now: orderEvaluationTime(),
      onSelect(selection) {
        Object.assign(state, selection);
        S.page = 1;
        A.render();
      } });
    const byId = new Map(orders.map(order => [order.id, order]));
    const f = moduleState.statsFilters;
    const records = state.items.filter(row =>
      (!dates.from || row.chargedOn >= dates.from) && (!dates.to || row.chargedOn <= dates.to))
      .map(row => ({ ...row, order: byId.get(row.orderId) }))
      .filter(({ order, category }) => (!f.product && !f.plan) ||
        (order && category !== 'card-issue' &&
         statisticsMatchesProduct(order, f.product) &&
         (!f.plan || statisticsPlanKey(order.product, statisticsPlan(order)) === f.plan)))
      .sort((a, b) => b.chargedOn.localeCompare(a.chargedOn) || b.recordedAt.localeCompare(a.recordedAt));
    const amountInCurrency = row => row.currency === currency ? row.amount
      : row.settlementCurrency === currency ? row.settlementAmount : null;
    const summary = expenseCategories.map(([id, label]) => {
      const rows = records.filter(row => row.category === id && !row.voidedAt);
      const originals = new Map();
      for (const row of rows) originals.set(row.currency, M.add(originals.get(row.currency) || '0', row.amount));
      return { id, label, count: rows.length,
        original: [...originals].map(([code, amount]) => `${display(amount)} ${code}`).join(' · ') || '—',
        converted: statisticsAmount(statisticsSum(rows, amountInCurrency)),
        pending: rows.filter(row => amountInCurrency(row) === null).length };
    });
    return `<section class="panel commerce-stat-filters">${title}
      <div class="toolbar commerce-stat-filter-controls"><div><label for="commerce-expense-date-select">扣款日期范围</label>${dateFilter}</div></div>
      ${A.table([
        { id: 'label', label: '费用项目' }, { id: 'count', label: '有效凭据' },
        { id: 'original', label: '实付原币', mobileSummary: true },
        { id: 'converted', label: `已核实结算（${currency}）`, mobileSummary: true },
        { id: 'pending', label: '待补结算笔数', mobileSummary: true }
      ], summary, '', 'commerce-expense-summary')}
      ${panelTitle('凭据明细', '凭据编号用于追溯原账单。同一来源及编号只计入一笔有效凭据。作废记录保留核对依据。')}
      ${tableList([
        { id: 'chargedOn', label: '扣款日' },
        { id: 'category', label: '费用项目', render: row => E(expenseCategoryName[row.category]) },
        { id: 'receipt', label: '来源与编号', long: true, render: row =>
          `<div class="commerce-stat-amounts"><span>${E(row.source)}</span><small>${E(row.reference)}</small></div>` },
        { id: 'amount', label: '实付原币', mobileSummary: true, render: row => `${display(row.amount)} ${E(row.currency)}` },
        { id: 'settlement', label: '账单结算', render: row => row.settlementAmount
          ? `${display(row.settlementAmount)} ${E(row.settlementCurrency)}` : '—' },
        { id: 'order', label: '订单归属', render: row => {
          const label = row.category === 'card-issue' ? '卡级费用'
            : row.order ? statisticsPlanLabel(row.order.product, statisticsPlan(row.order)) : '未关联订单';
          return row.orderNo ? `<div class="commerce-stat-amounts"><span>${E(label)}</span><small>${E(row.orderNo)}</small></div>` : E(label);
        } },
        { id: 'mode', label: '核算方式', mobileSummary: true, render: row =>
          E(expenseModeLabel[row.accountingMode || 'cash'] || '待核对') },
        { id: 'status', label: '状态', mobileSummary: true, render: row => row.voidedAt
          ? `<div class="commerce-stat-amounts"><span>已作废</span><small>${E(row.voidReason)}</small></div>` : '已登记' },
        { id: 'actions', label: '操作', action: true, render: row => `<div class="action-links">${row.order
          ? A.textAction('查看原单', 'commerce-order-detail', `data-id="${E(row.order.id)}" data-tab="costs"`) : ''}
          ${canManageOrders() && !row.voidedAt && row.order && finance?.expenseAccountingModes
            ? A.textAction('核对计入', 'commerce-expense-account', `data-id="${E(row.id)}"`) : ''}
          ${row.voidedAt || !canManageOrders() ? '' : A.textAction('作废凭据', 'commerce-expense-void', `data-id="${E(row.id)}"`)}</div>` }
      ], records, 'commerce-expense-receipts')}</section>`;
  }

  function openExpenseReceipt(id, action) {
    if (!canManageOrders() || !expenseReceipts || expenseReceipts.version === null || !expenseCurrent(expenseReceipts)) return;
    const row = id && expenseReceipts.items.find(item => item.id === id && !item.voidedAt);
    if (id && !row) return;
    const modes = row && finance?.expenseAccountingModes?.[row.category];
    if (action === 'account' && !modes) return;
    const fields = action === 'account'
      ? field('核算方式', 'expense-mode', select('expense-mode', modes.map(mode => [mode, expenseModeLabel[mode]]),
        row.accountingMode || 'cash'), true)
      : row ? field('作废原因', 'expense-reason', input('expense-reason', '', 'required maxlength="150"'), true)
      : field('费用项目', 'expense-category', select('expense-category', expenseCategories, 'kyc'), true) +
        field('扣款日期', 'expense-chargedOn', input('expense-chargedOn', '', `type="date" required max="${now().slice(0, 10)}"`), true) +
        field('扣款来源', 'expense-source', input('expense-source', '', 'required maxlength="60"'), true) +
        field('凭据编号', 'expense-reference', input('expense-reference', '', 'required maxlength="100"'), true, '填写账单流水号或账单行号。') +
        field('实付原币金额', 'expense-amount', input('expense-amount', '', 'required inputmode="decimal" maxlength="21"'), true) +
        field('原币', 'expense-currency', select('expense-currency', currencyChoices(), 'CNY'), true) +
        field('账单结算金额', 'expense-settlementAmount', input('expense-settlementAmount', '', 'inputmode="decimal" maxlength="21"'), false,
          '仅在账单另列实际结算币种和金额时填写。') +
        field('账单结算币种', 'expense-settlementCurrency', select('expense-settlementCurrency', [['', '未另列'], ...currencyChoices()])) +
        field('原订单编号', 'expense-orderNo', input('expense-orderNo', '', 'maxlength="80"'), false,
          '计入订单成本时填写。同一张卡的开支按卡分摊。') +
        field('计入成本方式', 'expense-accountingMode', select('expense-accountingMode',
          (finance?.expenseAccountingModes?.kyc || ['cash']).map(mode => [mode, expenseModeLabel[mode]]), 'cash'), true);
    const form = 'commerce-expense-form';
    const key = `expense-receipt:${action}:${id || ''}`;
    const saved = S.drafts.get(key);
    const summary = row ? '<div class="property-list">' + property('凭据', `${row.source} · ${row.reference}`) +
      property('原币扣款', `${display(row.amount)} ${row.currency}`) +
      (row.settlementAmount ? property('账单结算', `${display(row.settlementAmount)} ${row.settlementCurrency}`) : '') +
      (row.orderNo ? property('原订单', row.orderNo) : '') + '</div>' : '';
    const title = { account: '核对实付凭据', void: '作废实付凭据', record: '登记实付凭据' };
    const help = { account: '已含费用只从原单实际总成本中拆出，须有同币金额。另扣换汇费经核实后加计。发卡费按账单金额及已核对的同卡开通记录分摊。',
      void: '作废后保留原记录和原因，从实付汇总及成本核算中移除。',
      record: '根据已发生的扣款登记。原币和结算金额均以账单为准。' };
    const button = { account: '确认核算方式', void: '确认作废', record: '确认登记' };
    A.openDrawer(title[action], help[action],
      `${summary}<form id="${form}" data-expense-draft="${E(key)}" data-expense-id="${E(id || '')}" data-expense-action="${action}">
        <input type="hidden" name="commerce-expense-version" value="${E(saved?.['commerce-expense-version'] ?? expenseReceipts.version)}"><div class="commerce-field-grid">${fields}</div>
        <p class="field-error" role="alert" hidden></p></form>`,
      A.button('取消', 'drawer-close') + '<button type="button" class="button" data-action="commerce-expense-review" hidden>重新读取并核对</button>' +
      `<button class="button primary" type="submit" form="${form}">${button[action]}</button>`, key);
    const node = $('#' + form);
    if (saved) for (const [name, input] of Object.entries(saved)) {
      const field = node.elements.namedItem(name);
      if (field) field.value = input;
    }
    if (saved && Number(saved['commerce-expense-version']) !== expenseReceipts.version) showExpenseConflict(node);
  }

  async function openAuditExpense(id, node, current) {
    if (!canManageOrders() || S.route !== 'settings/audit') return;
    const state = prepareExpenseReceipts();
    const loaded = state && await A.withActionFeedback(node, () => loadExpenseReceipts(state),
      { pending: '正在读取费用凭据…', failure: '费用凭据暂时无法读取，请重试' });
    if (!loaded || !current() || !expenseCurrent(state)) return;
    const matches = state.items.filter(row => row.id === id);
    if (matches.length !== 1) return A.notify('找不到唯一的费用凭据，请核对原操作。');
    const [row] = matches;
    const body = '<div class="property-list">' +
      property('凭据', row.source + ' · ' + row.reference) +
      property('扣款日', row.chargedOn) + property('扣款金额', display(row.amount) + ' ' + row.currency) +
      (row.settlementAmount ? property('账单结算', display(row.settlementAmount) + ' ' + row.settlementCurrency) : '') +
      (row.orderNo ? property('关联订单', row.orderNo) : '') +
      property('状态', row.voidedAt ? '已作废' : '已登记') +
      (row.voidedAt ? property('作废人', row.voidedBy) + property('作废时间', beijingClock.format(new Date(row.voidedAt))) +
        property('作废原因', row.voidReason) : '') + '</div>';
    A.openDrawer('费用凭据', '', body, A.button('关闭', 'drawer-close') +
      (row.voidedAt ? '' : A.button('作废凭据', 'commerce-expense-void', 'primary', '', `data-id="${E(row.id)}"`)));
  }

  function showExpenseConflict(form, message = '费用凭据已变化。当前输入已保留，请重新核对后提交。') {
    form.dataset.expenseConflict = 'yes';
    const notice = form.querySelector('[role="alert"]');
    notice.hidden = false;
    notice.textContent = message;
    const drawer = form.closest('dialog');
    drawer.querySelector('[data-action="commerce-expense-review"]').hidden = false;
    drawer.querySelector(`button[form="${form.id}"]`).disabled = true;
  }

  function reviewExpenseReceipt(trigger) {
    const form = $('#drawer[open] #commerce-expense-form'), state = expenseReceipts;
    if (!canManageOrders() || !form || !state) return;
    A.confirmAction('读取最新费用凭据', '继续会用最新凭据打开表单，并清除这份草稿。', () => {
      void A.withActionFeedback(trigger, async () => {
        const ready = await loadExpenseReceipts(state);
        if (!form.isConnected || !form.closest('dialog')?.open || !expenseCurrent(state)) return;
        if (!ready) {
          showExpenseConflict(form, '读取费用凭据失败，已保留当前填写。');
          return false;
        }
        const { expenseId, expenseAction, expenseDraft } = form.dataset;
        cleanClose(expenseDraft);
        if (expenseId && !state.items.some(row => row.id === expenseId && !row.voidedAt))
          return A.notify('该凭据已作废或不可用，请查看最新列表。');
        openExpenseReceipt(expenseId, expenseAction);
      }, { pending: '正在读取凭据…' });
    }, '读取最新凭据');
  }

  async function saveExpenseReceipt(form) {
    const state = expenseReceipts;
    if (!canManageOrders() || !state || !expenseCurrent(state) || state.saving || form.dataset.expenseConflict) return;
    const raw = A.readForm(form), error = form.querySelector('p[role="alert"]');
    const read = field => value(raw, 'expense-' + field);
    const keys = ['category', 'chargedOn', 'source', 'reference', 'amount', 'currency',
      'settlementAmount', 'settlementCurrency', 'orderNo', 'accountingMode'];
    const { expenseId: id, expenseAction: action } = form.dataset;
    const rawVersion = read('version'), version = Number(rawVersion);
    if (!rawVersion || version !== state.version) { showExpenseConflict(form); return; }
    const command = { action, version, ...(action === 'account' ? { id, mode: read('mode') }
      : action === 'void' ? { id, reason: read('reason') }
        : { entry: Object.fromEntries(keys.map(key => [key, read(key)])) }) };
    const submit = form.closest('dialog').querySelector(`button[form="${form.id}"]`);
    const submitted = JSON.stringify(A.readDraft(form));
    state.saving = true;
    submit.disabled = true;
    error.hidden = true;
    try {
      const result = checkExpenseResponse(await localData.saveExpenseReceipt(command));
      if (!expenseCurrent(state)) return;
      if (state.version === null || result.version >= state.version) Object.assign(state, result, { phase: 'ready' });
      const key = form.dataset.expenseDraft;
      const open = form.isConnected && form.closest('dialog').open;
      const current = open ? A.readDraft(form) : S.drafts.get(key);
      const unchanged = current && JSON.stringify(current) === submitted;
      if (unchanged) {
        if (open) { cleanClose(key); S.page = 1; }
        else S.drafts.delete(key);
      } else if (open) {
        showExpenseConflict(form, '本次已保存，后续输入已保留。请重新核对后提交。');
      }
      renderExpenseChanges();
      A.notify({ account: '凭据核算方式已保存', void: '实付凭据已作废', record: '实付凭据已登记' }[action]);
    } catch (failure) {
      if (!form.isConnected) return;
      if (failure.status === 409 || failure.code === 'WRITE_OUTCOME_UNKNOWN') {
        const message = ['DATA_SOURCE_CHANGED', 'WRITE_OUTCOME_UNKNOWN'].includes(failure.code) ? failure.message
          : failure.message + '。当前输入已保留，请重新核对后提交。';
        showExpenseConflict(form, message);
        if (expenseCurrent(state)) void loadExpenseReceipts(state);
      } else {
        error.textContent = failure.message;
        error.hidden = false;
      }
    } finally {
      state.saving = false;
      submit.disabled = Boolean(form.dataset.expenseConflict);
    }
  }

  function renderStatisticsOrders(facts, currency) {
    const { statsSource, statsTab } = moduleState;
    const pending = statsTab === 'pending';
    let selected = pending ? facts.filter(row => row.pending) : facts;
    let sourceLabel, feeScope;
    if (statsSource?.type === 'plan') {
      selected = selected.filter(row => row.group === statsSource.key && (!statsSource.channel || row.channel === statsSource.channel));
      const first = selected[0];
      sourceLabel = first ? statisticsPlanLabel(first.order.product, first.plan) : '所选套餐';
      if (statsSource.channel) sourceLabel += ' · ' + statsSource.channel;
    } else if (statsSource?.type === 'fee') {
      feeScope = statisticsFeeTypes.find(([key]) => key === statsSource.key);
      if (feeScope) {
        selected = selected.filter(row => row.basis === statsSource.basis)
          .map(row => ({ ...row, feeAmount: statisticsSum(
            statisticsFeeItems(row).filter(line => line.key === statsSource.key), line => line.amount) }))
          .filter(row => row.feeAmount !== null);
        sourceLabel = `${statisticsBasis[statsSource.basis]} · ${feeScope[1]}`;
      }
    }
    const query = S.query?.trim().toLowerCase();
    if (query) selected = selected.filter(({ order }) =>
      `${order.orderNo} ${orderIdentity(order)} ${customerLabel(order.customerId)}`.toLowerCase().includes(query));
    const sourceText = sourceLabel ? `${sourceLabel} · ${selected.length} 笔` : '';
    const source = sourceText ? `<div class="commerce-stat-source">
      <span class="toolbar-meta" id="commerce-stat-source-context" title="${E(sourceText)}">${E(sourceText)}</span>
      ${A.button('清除定位', 'commerce-stat-clear-source', 'commerce-stat-clear-source', 'close',
        `aria-describedby="commerce-stat-source-context" title="清除定位（${E(sourceText)}）"`)}
    </div>` : '';
    const records = selected.map(row => ({ ...row, id: row.order.id, orderNo: row.order.orderNo,
      email: orderIdentity(row.order), product: statisticsPlanLabel(row.order.product, row.plan) }));
    return { source, body: tableList([
      { id: 'orderNo', label: '来源订单' },
      { id: 'email', label: '账号' },
      { id: 'product', label: '套餐' },
      { id: 'reason', label: pending ? '缺少的计算资料' : '计算依据', mobileSummary: true, render: row =>
        E(row.reasons.join('、') || row.cost?.appleLedgerNote || (row.cost?.cardIssueUnallocated ? '已计算 · 开卡费未分摊'
          : row.cost?.singleUseCardFee ? '参考核算 · 一次性虚拟卡' : accountingLabel(row.basis))) },
      ...(feeScope ? [{ id: 'feeAmount', align: 'end', label: `${feeScope[1]}（${currency}）`, mobileSummary: true, render: row =>
        statisticsAmount(row.feeAmount) }] : []),
      { id: 'cardIssue', align: 'end', label: `开卡费（${currency}）`, headerHelp: statisticsFeeTypes.find(([key]) => key === 'card-issue')[2],
        render: row => row.cost?.cardIssueUnallocated ? '未分摊' : statisticsAmount(statisticsSum(
          statisticsFeeItems(row).filter(line => line.key === 'card-issue'), line => line.amount)) },
      { id: 'kyc', align: 'end', label: `KYC（${currency}）`, headerHelp: statisticsFeeTypes.find(([key]) => key === 'kyc')[2],
        render: row => statisticsAmount(statisticsSum(statisticsFeeItems(row).filter(line => line.key === 'kyc'), line => line.amount)) },
      { id: 'netCost', align: 'end', label: `已知净成本（${currency}）`, mobileSummary: true, render: row =>
        E(statisticsAmount(row.cost?.netCost)) },
      { id: 'revenue', align: 'end', label: `确认净收款（${currency}）`, render: row => statisticsAmount(row.revenue) },
      { id: 'amount', align: 'end', label: `利润（${currency}）`, render: row =>
        E(row.originalProfit ? originalProfitText(row.originalProfit)
          : statisticsAmount(row.gain) + (row.basis === 'partial' && row.gain !== null ? ' · 参考' : '')) },
      { id: 'actions', label: '操作', action: true, render: row =>
        A.textAction('查看原单', 'commerce-order-detail', `data-id="${E(row.id)}" data-tab="costs"`) }
    ], records, 'commerce-stat-detail', '', row => orderListTime(row.order)) };
  }

  function renderStatistics() {
    const currency = statisticsCurrency(), f = moduleState.statsFilters;
    const clock = f.asOf || orderEvaluationTime();
    const expenseState = prepareExpenseReceipts();
    const expenses = statisticsExpenseAccounting(clock, expenseState);
    const dates = filterDates(f.preset, f.from, f.to);
    const invalidDates = Boolean(dates.from && dates.to && dates.from > dates.to);
    const active = orders.filter(statisticsEligible);
    const definitions = new Map();
    const addPlan = (product, plan, showEmpty) => {
      const key = statisticsPlanKey(product, plan);
      if (!definitions.has(key)) definitions.set(key, { product, plan, showEmpty });
    };
    for (const [product, plans] of Object.entries(productPlans)) {
      if (!statisticsMatchesProduct({ product }, f.product)) continue;
      for (const plan of plans) addPlan(product, plan, !personalProduct(product) || f.product === product);
    }
    for (const order of active) {
      if (statisticsMatchesProduct(order, f.product)) addPlan(order.product, statisticsPlan(order), false);
    }
    const selected = invalidDates ? [] : active.filter(order => {
      if (!statisticsMatchesProduct(order, f.product)) return false;
      if (f.plan && statisticsPlanKey(order.product, statisticsPlan(order)) !== f.plan) return false;
      if (f.payment && order.payment !== f.payment) return false;
      if (f.operation && order.businessType !== f.operation) return false;
      if (!dates.from && !dates.to && !f.until && f.dateBasis !== 'opened') return true;
      const at = statisticsDate(order, f.dateBasis);
      if (!Number.isFinite(at) || (f.until && at > f.until)) return false;
      const date = beijingClock.format(at).slice(0, 10);
      return (!dates.from || date >= dates.from) && (!dates.to || date <= dates.to);
    });
    const facts = selected.map(order => statisticsFact(order, currency, clock, expenses));
    const partialCount = facts.filter(row => row.cost?.cardIssueUnallocated).length;
    let body, controls;
    if (moduleState.statsTab === 'overview') {
      const shownPlans = f.plan ? new Map([...definitions].filter(([key]) => key === f.plan)) : definitions;
      const chartRows = [...new Set(selected.map(order => statisticsProduct(order.product)))].map(product => {
        const group = facts.filter(row => statisticsProduct(row.order.product) === product);
        return { label: product, count: group.filter(row => !row.pending).length, pending: group.filter(row => row.pending).length };
      });
      controls = statisticsHeading('套餐成本', '同一套餐的已知金额全部汇总。点击「查看订单」可逐笔核对。');
      body = renderStatisticsPlans(shownPlans, facts, currency);
      if (chartRows.length) body += `<div class="statistics-visual">${window.IDCharts.bars({ title: '各产品利润自动计算', unit: '笔',
        rows: chartRows, series: [{ key: 'count', label: '已计算', tone: 'teal' }, { key: 'pending', label: '计算缺项', tone: 'amber' }] })}</div>`;
    } else if (moduleState.statsTab === 'fees') {
      controls = statisticsHeading('费用构成', '费用按原币列小计，并逐单折算后加总。实际账单未拆分的金额计入实际总成本未拆分。' + statisticsQuoteHelp);
      body = renderStatisticsFees(facts, currency);
    } else if (moduleState.statsTab === 'rates') {
      controls = localData ? statisticsHeading('订单汇率来源', finance?.requestAutomaticSnapshot
        ? '自动与手工报价分别记录。每笔订单保留自己的报价与有效期。'
        : '当前使用手工报价。每笔订单保留自己的报价与有效期。')
        : statisticsHeading('本次演示汇率', '固定示例用于演示。');
      body = localData ? renderLocalFxSources(selected) : A.table(
        [{ id: 'id', label: '币种' }, { id: 'rate', label: '兑人民币' }],
        Object.entries(fxRates).map(([id, rate]) => ({ id, rate })), '', 'commerce-stat-rates');
    } else {
      const list = renderStatisticsOrders(facts, currency);
      controls = list.source + searchField('搜索订单、客户或邮箱');
      body = list.body;
    }
    const apple = A.modules.appleBalance;
    const readsApple = localData && apple?.canReadAccounting() && selected.some(order => order.payment === '苹果内购');
    const appleStatus = !readsApple || apple.ready() ? '' : apple.readFailed()
      ? `<div class="footnote panel-body overview-warning"><span role="status">Apple 回款读取失败，利润按现有资料计算。</span>
        ${A.textAction('重读 Apple 回款', 'commerce-stat-apple-retry')}</div>`
      : '<p class="footnote panel-body" role="status">正在读取 Apple 回款，利润将随资料更新。</p>';
    return A.header('订单统计', '默认按北京时间订单录入日期统计，也可切换到实际开通日期。系统按已保存的实收、成本、费用凭据和订单汇率计算。' + statisticsQuoteHelp,
      A.canVisit('settings/costs') ? routeButton('费用设置', 'settings/costs', 'commerce-stat-settings', 'settings') : '') +
      expenseStatus(expenseState) + appleStatus +
      statisticsSummary(facts, currency) + statisticsFilterBar(definitions, invalidDates, dates) +
      (partialCount ? `<p class="footnote panel-body">${partialCount} 笔订单开卡费未分摊，已知费用单列。</p>` : '') +
      `<section class="panel">${statisticsToolbar(controls)}${body}</section>` +
      (showingExpenseReceipts() ? renderExpenseReceipts(currency, expenseState) : '');
  }

  function tenantPhoneKey(phone) {
    return contactKey(String(phone ?? ''), 'phone').replace(/^(?:\+|00)(?=\d+$)/, '');
  }
  function tenantPhoneDuplicateError(id, phone) {
    if (!phone) return '';
    const current = tenants.find(row => row.id === id);
    if (current && String(current.phone ?? '').trim() === phone) return '';
    const key = tenantPhoneKey(phone);
    return key && tenants.some(row => row.id !== id && tenantPhoneKey(row.phone) === key)
      ? '此联系电话已被其他租户使用。' : '';
  }
  function updateTenantPhoneError(form) {
    if (form.elements['commerce-kind']?.value !== 'tenant') return '';
    const phone = form.elements['commerce-phone'];
    const message = tenantPhoneDuplicateError(form.elements['commerce-id'].value, phone.value.trim());
    A.setError(phone.id, message, form);
    return message;
  }
  function showDuplicate({ row, key }) {
    const label = customerChannels.find(([name]) => name === key)[1];
    const fieldId = `commerce-contact-${key}`;
    A.setError(
      fieldId,
      row.active
        ? `已有同名客户使用此${label}，请在客户数据中查找或在订单中选择该客户。`
        : `已有同名客户使用此${label}，请在客户数据的“已停用”中核对并恢复。`
    );
    document.getElementById(fieldId)?.focus();
  }
  function showContactConflict(form) {
    if (!form?.isConnected) return;
    const raw = A.readForm(form), tenant = value(raw, 'kind') === 'tenant';
    const row = (tenant ? tenants : customers).find(entry => entry.id === value(raw, 'id'));
    if (!row || String(row.version) === value(raw, 'version')) return;
    const fields = [['name', '姓名'], ...customerChannels, ['source', '来源'], ['notes', '备注'],
      ...(!tenant ? [['tags', '客户标签']] : [])];
    const displayValue = (value, key) => {
      if (key === 'tags' && typeof value === 'string') {
        try { value = JSON.parse(value); } catch { /* Keep the original text for comparison. */ }
      }
      return Array.isArray(value) ? value.join('、') : String(value ?? '');
    };
    const differences = fields.flatMap(([key, label]) => {
      const saved = displayValue(row[key], key), draft = displayValue(raw[`commerce-${key}`], key);
      return saved === draft ? [] : [property(`已保存的${label}`, saved || '未填写') +
        property(`本次填写的${label}`, draft || '未填写')];
    }).join('');
    form.querySelector('[data-contact-conflict]')?.remove();
    form.insertAdjacentHTML?.('afterbegin', `<div class="inline-notice warning" data-contact-conflict role="alert"><div class="stack">
      <p>这条资料已被其他操作更新。本次输入已保留，尚未保存。</p>
      ${differences ? `<details><summary>查看填写差异</summary><div class="property-list">${differences}</div></details>` : ''}
      ${A.textAction('读取最新资料重新编辑', 'commerce-contact-reload')}</div></div>`);
  }
  function reloadContactEditor(form) {
    if (!form) return;
    const raw = A.readForm(form), key = form.dataset.commerceDraft, actorId = currentOperator().id;
    A.confirmAction('确认读取最新资料', '将清除这张表单的未保存填写，并载入最新资料。其他草稿保留。', () => {
      void (async () => {
        try {
          const result = localData ? await localData.load('commerce') : null;
          if (currentOperator().id !== actorId || !form.isConnected) return;
          if (JSON.stringify(A.readForm(form)) !== JSON.stringify(raw)) {
            A.notify('确认期间填写已变化，已保留输入，请重新核对');
            return;
          }
          if (result) acceptLocalCommerce(result);
          const tenant = value(raw, 'kind') === 'tenant', id = value(raw, 'id');
          if (!(tenant ? tenants : customers).some(row => row.id === id)) {
            A.notify('这条资料已不存在，当前输入已保留');
            return;
          }
          const standalone = Boolean(form.closest('#main'));
          cleanClose(key);
          if (standalone) A.render();
          else contactForm(tenant, id, value(raw, 'quick') === 'yes');
        } catch { A.notify('最新资料读取失败，当前输入已保留，请重试'); }
      })();
    });
  }
  function saveContact(form) {
    const raw = A.readForm(form),
      kind = value(raw, 'kind'),
      data = kind === 'tenant' ? tenants : customers;
    const id = value(raw, 'id'),
      existing = data.find((row) => row.id === id);
    const name = value(raw, 'name'),
      phone = value(raw, 'phone');
    const operator = currentOperator();
    if (!operator.id || !operator.name) {
      A.notify('当前登录身份不可用，请重新登录后保存');
      return;
    }
    let tags = [];
    if (kind !== 'tenant') {
      try {
        tags = JSON.parse(raw['commerce-tags'] || '[]');
        if (
          !Array.isArray(tags) ||
          tags.some((tag) => typeof tag !== 'string' || !tag.trim() || tag !== tag.trim() || tag.length > 40) ||
          new Set(tags).size !== tags.length
        ) throw new Error('无效的客户标签');
      } catch {
        A.setError('commerce-contact-tags', '客户标签格式无效，请重新选择。');
        return;
      }
      const previous = existing?.tags || [];
      const allowed = new Set([...(A.modules.operations?.getCustomerTags?.() || []), ...previous]);
      let error = '';
      if (tags.some((tag) => !allowed.has(tag))) {
        error = '可选标签已变化，请取消已停用的新选项。';
      } else if (tags.length > 20 && tags.some((tag) => !previous.includes(tag))) {
        error = '每位客户最多选择 20 个标签。';
      }
      A.setError('commerce-contact-tags', error);
      if (error) {
        form.querySelector('#commerce-contact-tags')?.focus();
        return;
      }
    }
    const tenant = kind === 'tenant';
    const initialCards = [];
    if (tenant && !existing) {
      const count = Number(raw['commerce-initial-card-count'] || 0), seen = new Set();
      if (!Number.isInteger(count) || count < 0 || count > 99) return A.notify('每位租户最多登记 99 张银行卡');
      for (let i = 0; i < count; i++) {
        const typedNumber = String(raw[`commerce-initial-card-${i}-number`] || '').trim();
        const label = String(raw[`commerce-initial-card-${i}-label`] || '').trim();
        const fieldId = `commerce-initial-card-${i}-number`;
        if (!typedNumber && !label) {
          A.setError(fieldId, '');
          continue;
        }
        const number = normalizeTenantNumber(typedNumber);
        const error = !/^\d{12,19}$/.test(number) ? '请输入有效银行卡号' :
          seen.has(number) ? '银行卡号重复' : label.length > 80 ? '名称最多 80 个字' : '';
        A.setError(fieldId, error);
        if (error) return;
        seen.add(number); initialCards.push({ number, label });
      }
    }
    const ownerId = tenant && !existing
      ? form.querySelector?.('select#commerce-contact-ownerId')?.value || value(raw, 'ownerId') || operator.id
      : '';
    if (tenant && !existing) {
      const valid = ownerId === operator.id || (canManageOrders() && orderOwners.some(row => row.id === ownerId));
      A.setError('commerce-contact-ownerId', valid ? '' : '请选择可用的租户归属人');
      if (!valid) return;
    }
    const contacts = Object.fromEntries(customerChannels.map(([key]) => [key, value(raw, key)]));
    const contactError = tenant ? tenantPhoneDuplicateError(id, phone) : '';
    for (const [key] of customerChannels)
      A.setError(`commerce-contact-${key}`, key === 'phone' ? contactError : '', form);
    A.setError('commerce-contact-name', name ? '' : '请填写姓名', form);
    if (!name || contactError) {
      document.getElementById(name ? 'commerce-contact-phone' : 'commerce-contact-name')?.focus();
      return;
    }
    if (existing && String(existing.version) !== value(raw, 'version')) {
      showContactConflict(form);
      A.notify('资料已发生变化，请核对原版本再保存');
      return;
    }
    const back = value(raw, 'quick') === 'yes' ? quickReturn : null;
    const duplicate = !tenant && duplicateCustomerContact(customers, { id, name, ...contacts }, existing);
    if (duplicate) {
      showDuplicate(duplicate);
      return;
    }
    if (!tenant) {
      const { numbers, error } = normalizeCustomerNumbers(contacts, existing);
      if (error) {
        const fieldId = 'commerce-contact-' + error.key;
        A.setError(fieldId, error.message, form);
        document.getElementById(fieldId)?.focus();
        return;
      }
      Object.assign(contacts, numbers);
    }
    const route = S.route;
    const key = form.dataset.commerceDraft;
    if (currentOperator().id !== operator.id) {
      A.notify('登录身份已变化，请重新核对后保存');
      return;
    }
    if (form.isConnected === false || S.route !== route || (back && quickReturn !== back))
      return;
    if (JSON.stringify(A.readForm(form)) !== JSON.stringify(raw)) {
      A.notify('确认期间资料已变化，请重新核对后保存');
      return;
    }
    const current = data.find(row => row.id === id);
    if (id && (!current || String(current.version) !== value(raw, 'version'))) {
      showContactConflict(form);
      A.notify('资料版本已变化，保存已停止');
      return;
    }
    const duplicatePhone = tenant && tenantPhoneDuplicateError(id, phone);
    if (duplicatePhone) {
      A.setError('commerce-contact-phone', duplicatePhone, form);
      $('#commerce-contact-phone', form)?.focus();
      return;
    }
    const editedAt = now();
    const snapshot = {
      name,
      ...(tenant ? { phone } : { ...contacts, tags, source: value(raw, 'source') }),
      notes: value(raw, 'notes'),
      ...(tenant && !current && {
        ownerId, owner: ownerId === operator.id ? operator.name : orderOwners.find(row => row.id === ownerId)?.name || ''
      }),
      ...(tenant && !current && initialCards.length ? { initialCards } : {}),
      updatedById: operator.id,
      updatedBy: operator.name,
      updatedAt: editedAt
    };
    let saved;
    persistCommerce(
      current ? '修改资料' : '新增资料',
      () => {
        if (current) {
          Object.assign(current, snapshot, { version: current.version + 1 });
          saved = current;
        } else {
          saved = {
            ...snapshot,
            id: uid(`commerce-${kind}`),
            version: 1,
            active: true,
            createdById: operator.id,
            createdBy: operator.name,
            createdAt: editedAt
          };
          data.unshift(saved);
        }
        log(
          current ? '修改资料' : '新增资料',
          saved.id,
          `${kind === 'tenant' ? '租户' : '客户'} ${name}`
        );
      },
      () => {
        if (back) quickReturn = null;
        cleanClose(key);
        if (back) {
          const draft = S.drafts.get(back.key) || {};
          draft[`commerce-${tenant ? back.target : 'customerId'}`] = saved.id;
          if (!tenant)
            for (const [orderField, customerField] of orderContactFields)
              draft[`commerce-${orderField}`] = saved[customerField];
          S.drafts.set(back.key, draft);
          if (back.main) {
            const typed = typedTenantCardNumber($('#main #commerce-tenantCardNumber'));
            A.render();
            const restored = $('#main #commerce-tenantCardNumber');
            if (typed && restored) {
              restored.value = typed;
              queueTenantCardLookup(restored);
            }
          } else orderEditor(back.orderId);
        } else {
          if (!current && !tenant && route === 'customers/list') {
            moduleState.customerMode = 'active';
            S.query = '';
            S.page = 1;
          }
          A.render();
        }
        A.notify(localData ? '资料已保存到服务器数据库' : '演示资料已保存');
      }
    );
  }
  function validateOrder(form, customerLookup, newCustomer) {
    const order = orderFromForm(form, true, newCustomer),
      existing = orders.find((row) => row.id === order.id);
    const personal = personalProduct(order.product);
    const auto = automaticOrder(existing);
    const changed = (...fields) => orderFieldChanged(order, existing, ...fields);
    let first = '';
    const error = (name, message) => {
      A.setError(`commerce-${name}`, message);
      if (message) {
        first ||= `commerce-${name}`;
        form.elements[`commerce-${name}`]?.closest?.('.order-submission-entry details')?.setAttribute('open', '');
      }
    };
    if (!existing) error('ownerId', form.dataset.accountOwnerId && form.dataset.accountOwnerId !== order.ownerId
      ? '请选择账号已登记的归属人' :
      order.ownerId && (order.ownerId === currentOperator().id || orderOwners.some(row => row.id === order.ownerId))
        ? '' : '请选择可用的订单归属人');
    const xLogin = order.product === 'Grok' && order.loginMethod === 'x';
    if (changed('email', 'xHandle', 'loginMethod', 'accountId')) {
      const invalid = (order.email && !validOrderEmail(order.email)) ||
        (order.xHandle && !validOrderXHandle(order.xHandle));
      error('email', invalid ? (xLogin ? '请填写有效的 X @账号' : '请填写有效邮箱') : '');
    }
    if (changed('businessType')) error('businessType', orderBusinessTypes(order.product).includes(order.businessType) ||
      (personal && order.businessType === '首次开通') ? '' : '请选择业务类型');
    if (changed('plan')) error('plan', orderPlanChoices(order.product, order.plan, existing).includes(order.plan)
      ? '' : '请选择有效的开通套餐');
    if (changed('customerId')) {
      const hasCustomer = newCustomer || customers.some(row => row.id === order.customerId && row.active !== false);
      if (customerLookup) {
        const { phone, whatsapp } = customerLookup.values;
        error('customerPhone', phone && !validOrderPhone(phone) ? '请填写带国际区号的有效联系电话' : '');
        error('whatsapp', whatsapp && !validOrderWhatsApp(whatsapp) ? '请填写带国际区号的有效 WhatsApp 号码' : '');
        const hasName = form.elements['commerce-customerName'].value.trim();
        error('customerName', !hasName ? '请填写客户姓名' : !customerLookup.decision ? '请核对上方匹配结果并选择客户' : '');
        error('wechat', '');
      } else error('customerId', hasCustomer ? '' : '请选择或核对客户');
    }
    if (changed('paidAmount', 'paidCurrency') && !auto)
      error('paidAmount', amountValid(order.paidAmount) && M.compare(order.paidAmount, '0') > 0 ? '' : '请填写大于零的实际代付金额');
    if (changed('saleAmount', 'saleCurrency'))
      error('saleAmount', amountValid(order.saleAmount, auto && !orderReceiptRecorded(order)) ? '' : '请填写有效的实际收款金额');
    if (changed('payment', 'plan')) error('payment', orderPaymentChoices(order.product, order.plan).includes(order.payment)
      ? '' : '请选择与套餐相符的充值方式');
    for (const name of ['paidCurrency', 'saleCurrency', 'emailCostCurrency', 'actualCostCurrency']) {
      if (!changed(name)) continue;
      const allowed = name === 'paidCurrency' ? paidCurrencyChoices(order.product, order.payment).map(([code]) => code)
        : name === 'saleCurrency' ? orderCurrencyCodes(order.product) : currencies;
      error(name, (auto && name === 'paidCurrency' && !order[name]) || allowed.includes(order[name]) ? '' : '请选择有效币种');
    }
    if (changed('emailCostAmount', 'emailCostCurrency')) error(
      'emailCostAmount',
      amountValid(order.emailCostAmount || '0') ? '' : '邮箱花费请填写 0 或更大的金额'
    );
    if (!window.IDAppleFunding && !personal && order.payment === '苹果内购' && order.businessType === '成品交付') {
      const [min, max] = appleMatch(order.plan, order.appleMatchMin, order.appleMatchMax);
      error('appleMatchMin', amountValid(min) ? '' : '请输入有效的美元余额下限');
      error('appleMatchMax', !max || (amountValid(max) && amountValid(min) && M.compare(max, min) >= 0)
        ? '' : '余额上限不能低于下限');
    }
    if (changed('start') && !auto)
      error('start', Number.isFinite(subscriptionTime(order.start)) ? '' : '请填写实际订阅时间');
    if ((changed('expiry') || (changed('start') && order.expiry)) && !auto) {
      const end = subscriptionTime(order.expiry), from = subscriptionTime(order.start);
      error('expiry', Number.isFinite(end) && (!order.start || end > from) ? '' : '到期时间必须晚于订阅时间');
    }
    if (order.costBasis === 'actual' && changed('costBasis', 'actualCostAmount', 'actualCostCurrency'))
      error('actualCostAmount', amountValid(order.actualCostAmount) ? '' : '请填写退款前的总花费');
    if (localData && order.appleRecoverableCostAmount && changed('appleRecoverableCostAmount', 'actualCostAmount', 'actualCostCurrency')) {
      const recoverable = order.appleRecoverableCostAmount;
      error(
        'appleRecoverableCostAmount',
        amountValid(recoverable) && amountValid(order.actualCostAmount) &&
          M.compare(recoverable, order.actualCostAmount) <= 0
          ? ''
          : '请填 0 到总花费之间的金额'
      );
    }
    const mode = proMaterialMode(order);
    if (orderCardSerialAvailable(order) && changed('proCardSerial', 'proMaterialMode'))
      error('proCardSerial', !order.proCardSerial || (order.proCardSerial.length <= 120 &&
        !/[\p{Cc}\p{Cf}]/u.test(order.proCardSerial)) ? '' : '卡序列号最多 120 个字，不能包含控制字符');
    if (mode === 'manual_card') {
      if (changed('proCardNumber', 'proMaterialMode'))
        error('proCardNumber', /^\d{12,19}$/.test(order.proCardNumber) ? '' : '请填写 12 至 19 位银行卡号');
    } else if (mode === 'people' && changed('proMaterialMode', 'tenantId', 'phone')) {
      error('proMaterialMode', hasProPeople(order) ? '' : '请选择认证人或填写订阅电话');
      const digits = order.phone.replace(/\D/g, '');
      error('phone', !order.phone || (/^\+?[0-9][0-9 ()-]{4,31}$/.test(order.phone) &&
        digits.length >= 5 && digits.length <= 20) ? '' : '请填写有效的订阅电话');
    } else if (mode === 'tenant_card' && order.tenantCardNumber && !order.cardId) {
      error('tenantCardNumber', !localData ? '请在业务系统中登记租户银行卡' :
        validTenantNumber(order.tenantCardNumber) ? '' : '请输入 12 至 19 位完整银行卡号');
      error('tenantId', order.tenantId ? '' : '请选择这张银行卡所属租户');
      A.setError('commerce-cardId', '');
    } else if (order.payment === '银行卡' && mode !== 'none' && changed('payment', 'proMaterialMode', 'cardId', 'tenantCardNumber', 'tenantId')) {
      const usePool = cardPoolProduct(order.product) || mode === 'pool_card';
      const selected = (usePool ? cards() : (tenantCards.get(order.tenantId)?.items || []))
        .find((row) => row.id === order.cardId);
      const historic = existing?.payment === order.payment && existing.cardId === order.cardId &&
        existing.paymentId === order.paymentId && existing.tenantId === order.tenantId;
      const optional = !order.cardId;
      if (mode === 'tenant_card') {
        error('tenantCardNumber', order.tenantCardNumber || order.cardId ? '' : '请选择银行卡或输入完整卡号');
        if (order.cardId) error('tenantId', order.tenantId ? '' : '请选择银行卡所属租户');
      }
      error(mode === 'pool_card' && !cardPoolProduct(order.product) ? 'proPoolCardId' : 'cardId', selected?.frozen && !existing?.paidConfirmed
        ? '所选银行卡已冻结，请更换可用银行卡' : selected?.used && !usePool && !historic
          ? '所选租户银行卡已经使用过' : auto || historic ? '' : !selected && (!optional || order.cardId)
        ? '请选择本次使用的银行卡' : selected && cardTail(selected) !== order.paymentId
          ? '尾号与所选银行卡不符，请重新选择' : '');
    } else if (order.payment === '外部采购') {
      const items = Array.isArray(currencySettings?.suppliers) ? currencySettings.suppliers : [];
      const validSupplier = items.some(item => item.id === order.supplierId && item.active !== false) ||
        (existing?.payment === '外部采购' && existing.supplierId === order.supplierId);
      error('supplierId', order.supplierId && validSupplier ? '' : '请选择供应商');
      error('notes', String(order.notes || '').trim() ? '' : '外部采购订单请在备注中填写采购资料');
    } else if (order.payment === '苹果内购' && order.appleIdId && changed('appleIdId', 'payment', 'paidAmount')) {
      const match = order.appleIdId && !existing?.paidConfirmed ? appleMatchCheck(A.modules.appleBalance?.get?.(order.appleIdId), order) : null;
      error(
        'appleIdId',
        match?.error || (A.modules.appleBalance?.get?.(order.appleIdId)
          ? ''
          : '请选择用于本次订阅的苹果 ID')
      );
    }
    if (order.payment === '银行卡' && mode !== 'tenant_card' && order.cardTypeId &&
        order.cardTypeId !== existing?.cardTypeId && bankCardTypesLoaded)
      error('cardTypeId', bankCardTypes.items.some(row => row.id === order.cardTypeId && row.active) ? '' : '请选择当前启用的银行卡类型');
    if (order.businessType === '成品交付' && order.accountId && (!existing || (personal && existing.entitlementStatus !== 'active'))) {
      const selected = availableStock(order.product, existing?.id).find(row => row.id === order.accountId);
      error('email', selected &&
        personalTarget(selected).toLowerCase() === personalTarget(order).toLowerCase()
        ? '' : '请搜索并选择本产品可用、未使用的账号');
      if (selected) {
        order.accountId = selected.id;
        order.accountVersion = selected.version;
        order.email = selected.email;
        if (!form.elements['commerce-emailCostManual']?.value && emailCostRule[selected.emailType]) {
          order.emailCostAmount = costSettings[emailCostRule[selected.emailType]];
          order.emailCostCurrency = 'CNY';
        }
      }
    }
    if (!personal && !existing && order.businessType === '续费') {
      const issue = inventoryRenewalIssue(order.email, order.customerId, order.product);
      if (issue) error('email', issue);
    }
    if (isExternal(order.source) && order.businessType === '成品交付')
      error('businessType', '外部充值只处理客户自有账号');
    if (existing) {
      error('correctionReason', order.correctionReason ? '' : '更正订单必须填写原因');
      if (existing.businessType !== order.businessType)
        error('businessType', '已保存的业务类型不直接切换，请登记独立新订单');
      if (
        existing.accountId &&
        (existing.accountId !== order.accountId ||
          (personal ? !sameSubscriptionAccount(existing, order, false) : existing.email !== order.email) ||
          existing.product !== order.product ||
          existing.businessType !== order.businessType)
      )
        error('email', '已交付账号的快照不可换成其他库存；请另建独立订单');
      if (
        existing.taskId &&
        (existing.email !== order.email ||
          existing.plan !== order.plan ||
          existing.payment !== order.payment)
      )
        error('payment', '任务已确认的账号、套餐及支付资料不可直接更换');
      if (
        existing.payment === '银行卡' &&
        hasPaymentHistory(existing) &&
        existing.payment !== order.payment
      )
        error('payment', '已确认付款的订单须保留原支付方式');
      if (existing.bankReturns?.length) {
        if (order.paidCurrency !== existing.paidCurrency)
          error('paidCurrency', '已有银行卡实际回款，需保留原代付币种');
        if (
          !order.paidConfirmed ||
          !amountValid(order.paidAmount) ||
          M.compare(order.paidAmount, bankReturned(existing)) < 0
        )
          error('paidAmount', '已确认代付金额不能低于已登记的银行卡实际回款');
      }
      if (existing.refunds?.length && order.saleCurrency !== existing.saleCurrency)
        error('saleCurrency', '已有客户退款，需保留原实收币种');
      if (
        amountValid(order.saleAmount || '0') &&
        M.compare(
          order.saleAmount || '0',
          sum(existing.refunds || [], (row) => row.amount)
        ) < 0
      )
        error('saleAmount', '更正实收不能低于已登记退款');
    }
    if (isClaude(order)) {
      const changedVerifier = Object.hasOwn(order, 'claudeVerifierId');
      if (order.businessType !== '续费') {
        const confirmed = order.kyc === 'KYC 认证';
        const previouslyConfirmed = existing?.kyc === order.kyc && !changedVerifier;
        error('claudeVerifierId', confirmed && !order.verifier && !previouslyConfirmed ? '请选择认证人' : '');
        error('verifierPhone', confirmed && order.verifier && !order.verifierPhone && !previouslyConfirmed
          ? '所选认证人缺少联系电话' : '');
      }
      if (order.phone && order.phone !== existing?.phone) {
        const digits = order.phone.replace(/\D/g, '');
        error('phone', /^\+?[0-9][0-9 ()-]{4,31}$/.test(order.phone) && digits.length >= 5 && digits.length <= 20
          ? '' : '请填写有效的订阅电话');
      }
    }
    const current =
      claudeAccountTracked(order) &&
      currentSubscriptions().find(
        (row) =>
          row.email.toLowerCase() === order.email.toLowerCase() &&
          row.id !== order.id &&
          subscriptionStatus(row) === '有效'
      );
    if (current && changed('email', 'customerId') && order.customerId && current.customerId !== order.customerId)
      error(customerLookup ? 'customerName' : 'customerId', 'Claude 账号在同一有效期间只属于一个客户');
    if (first) {
      const target = ['commerce-claudeVerifierId', 'commerce-customerId'].includes(first) ? first + '-picker' : first;
      const control = document.getElementById(target);
      const focus = first === 'commerce-email' && control?.hidden ? form.querySelector('#commerce-emailHistory-picker') : control;
      focus?.focus();
      return null;
    }
    return order;
  }
  function orderReceiptAction() {
    const receipt = orderReceipts.get(S.route);
    return receipt && receipt.actorId === currentOperator().id && orders.some(row => row.id === receipt.id)
      ? A.button('查看此订单', 'commerce-order-detail', '', '', 'data-id="' + E(receipt.id) + '"') : '';
  }
  function saveOrder(form, appleBalanceReady = false, tenantCardChecked = false) {
    if (!canManageOrders() || saving) return;
    let customerLookup = updateOrderCustomerLookup(form);
    const raw = A.readForm(form);
    const existing = orders.find((row) => row.id === value(raw, 'id'));
    const onlyNotes = orderNoteFields.get(form);
    if (onlyNotes && String(onlyNotes.order.version || 0) === value(raw, 'version') &&
        value(raw, 'notes') !== (onlyNotes.order.notes || '') &&
        JSON.stringify(onlyNotes.fields) === JSON.stringify(onlyNotes.read())) {
      void saveOrderNotes(form, onlyNotes);
      return;
    }
    const submission = form.elements['commerce-submissionId'] || { value: '' };
    const alreadySaved = !existing && submission.value && orders.find(row => row.id === submission.value);
    if (alreadySaved) {
      orderReceipts.set(S.route, { id: alreadySaved.id, actorId: currentOperator().id });
      cleanClose(form.dataset.commerceDraft);
      A.render();
      A.notify('订单已保存');
      return;
    }
    const tenantNumber = form.elements['commerce-tenantCardNumber'];
    if (localData && !tenantCardChecked && value(raw, 'proMaterialMode') === 'tenant_card' &&
        !value(raw, 'cardId') && validTenantNumber(tenantNumber?.value)) {
      void lookupTenantCardInput(tenantNumber).then(ready => {
        if (ready && form.isConnected) saveOrder(form, appleBalanceReady, true);
      });
      return;
    }
    const appleSelected = value(raw, 'payment') === '苹果内购' && value(raw, 'appleIdId');
    const hadApple = existing?.payment === '苹果内购' && existing.appleIdId;
    const changesAppleFunding = !preserveHistoricalApplePayment(existing) && (appleSelected || hadApple) &&
      (!existing || ['payment', 'appleIdId', 'paidAmount'].some(key => value(raw, key) !== String(existing[key] || '')));
    if (localData && !appleBalanceReady && changesAppleFunding) {
      const submitted = JSON.stringify(raw);
      void Promise.resolve(A.modules.appleBalance?.ensureReady?.())
        .then((ready) => {
          if (form.isConnected === false) return;
          if (!ready) {
            A.notify('未能读取苹果 ID 余额，本次未保存');
            return;
          }
          if (JSON.stringify(A.readForm(form)) === submitted) saveOrder(form, true);
          else A.notify('订单输入已变化，请核对当前资料后保存');
        })
        .catch(() => A.notify('未能读取苹果 ID 余额，本次未保存'));
      return;
    }
    const operator = currentOperator();
    if (!operator.id || !operator.name) {
      A.notify('当前登录身份不可用，请重新登录后保存');
      return;
    }
    saveDrafts();
    if (customerLookup && !customerLookup.decision && !customerLookup.staleEdit &&
        customerLookup.match.kind === 'review' && customerLookup.match.ids.length === 1 &&
        Object.keys(customerLookup.match.matches).some(key => key !== 'name')) {
      const candidate = customers.find(row => row.id === customerLookup.match.ids[0] && row.active !== false);
      if (candidate) {
        const matchKey = Object.keys(customerLookup.match.matches).find(key => key !== 'name') || 'name';
        setOrderCustomerSelection(form, {
          id: candidate.id,
          previous: customerLookup.entered,
          key: matchKey,
          version: candidate.version ?? 0,
          editing: true
        }, customerLookup.entered);
        customerLookup = readOrderCustomerLookup(form);
      }
    }
    const enteredAt = now();
    const calibrate = customerLookup?.decision === 'calibrate';
    const matchedVersion = customerLookup?.customer?.version ?? 0;
    const newCustomer = customerLookup?.decision === 'new' ? {
      id: uid('commerce-customer'), ...orderCustomerChanges(null, customerLookup.values),
      active: true, version: 1,
      createdById: operator.id, createdBy: operator.name, createdAt: enteredAt,
      updatedById: operator.id, updatedBy: operator.name, updatedAt: enteredAt
    } : null;
    const inputOrder = validateOrder(form, customerLookup, newCustomer);
    if (!inputOrder) return;
    if (customerLookup && localData) {
      inputOrder.customerMatchReview = { input: customerLookup.values, decision: customerLookup.decision,
        ...(newCustomer ? (customerLookup.choice === 'new' ? { confirmedSameName: true } : {})
          : { customerVersion: matchedVersion }) };
    }
    const renewalEntry = S.route.startsWith(renewalOrderPrefix) ? S.route : '';
    const linkedOrder = !existing && inputOrder.claudeRenewalId && orders.find(row => row.id === inputOrder.claudeRenewalId);
    const renewalSource = renewalEntry ? workbenchOrderSource(renewalEntry) : linkedOrder ? { order: linkedOrder } : null;
    if (renewalEntry && !renewalSource) {
      A.notify('这笔续费提醒已处理，请返回续费管理核对。');
      return;
    }
    if (renewalEntry) {
      const timeIssue = completedRenewalStartIssue(inputOrder.start, completedRenewalHealth(renewalSource.order),
        orderEvaluationTime(), renewalSource.order.start);
      if (timeIssue) {
        A.setError('commerce-start', timeIssue, form);
        form.elements['commerce-start'].focus();
        return;
      }
    }
    if (existing && String(Number(existing.version) || 0) !== inputOrder.version) {
      A.notify('订单版本已变化，请重新核对');
      return;
    }
    const expectedVersion = existing?.version,
      key = form.dataset.commerceDraft;
    const id = existing?.id || (submission.value ||= uid('commerce-order'));
    const settings = existing?.costSettings || safeClone(costSettings),
      rates = existing?.rates || (localData ? {} : safeClone(fxRates));
    const saved = {
      ...(existing || orderDefault(inputOrder.product)),
      ...inputOrder,
      id,
      orderNo: existing?.orderNo || orderNumber(),
      version: (Number(existing?.version) || 0) + 1,
      costSettings: settings,
      rates,
      rateAt:
        existing?.rateAt || (localData ? '汇率来源尚未接入' : '演示汇率 · 2026-11-03 09:00 UTC+8'),
      createdAt: existing ? existing.createdAt || '' : now(),
      createdBy: existing ? existing.createdBy || '' : operator.name,
      createdById: existing ? existing.createdById || '' : operator.id,
      updatedBy: operator.name,
      updatedById: operator.id,
      updatedAt: now(),
      refunds: existing?.refunds || [],
      bankReturns: existing?.bankReturns || [],
      corrections: existing?.corrections || [],
      cancelled: existing?.cancelled || false,
      issueFeeSnapshot: issueFeeSnapshot({ ...inputOrder, id }, settings),
      cancellationEvents: existing?.cancellationEvents || [],
      compensations: existing?.compensations || [],
      taskId: existing?.taskId || '',
      taskEvidenceId: existing?.taskEvidenceId || '',
      previousOrderId: renewalSource?.order.id || (personalProduct(inputOrder.product) ? inputOrder.previousOrderId || '' :
        existing?.previousOrderId || (!existing && renewalCardSource(inputOrder)?.id) || ''),
      ...(renewalSource && { renewalSourceVersion: renewalEntry ? Number(raw['commerce-renewalSourceVersion']) : renewalSource.order.version ?? 0 }),
      balanceReversalConfirmed: false
    };
    pruneProMaterialFields(saved);
    if (!Object.hasOwn(inputOrder, 'cardTypeId')) delete saved.cardTypeId;
    if (saved.cardTypeId !== existing?.cardTypeId) delete saved.cardTypeName;
    const personal = personalProduct(saved.product);
    const stock = Boolean(saved.accountId) && saved.businessType === '成品交付' && (personal
      ? saved.entitlementStatus === 'active' && existing?.entitlementStatus !== 'active' : !existing);
    const stockCheck = () =>
      stock
        ? A.modules.inventory?.canCommitAccountSale?.(saved.accountId, {
            orderId: id,
            expectedVersion: inputOrder.accountVersion
          }) || { ok: false, error: '库存模块未就绪' }
        : { ok: true };
    const balanceOptions = {
      allowReversal: Boolean(existing && inputOrder.correctionReason),
      reason: inputOrder.correctionReason || '订单代付已确认'
    };
    const usesBalance = changesAppleFunding && ((saved.payment === '苹果内购' && saved.appleIdId && (!personal || saved.paidConfirmed)) ||
      (hadApple && (!personal || existing.paidConfirmed)));
    const balanceService = usesBalance ? A.modules.appleBalance : null;
    const balanceCheck = () =>
      balanceService?.previewOrder?.(saved, balanceOptions) ||
      (usesBalance && saved.paidConfirmed
        ? { ok: false, error: '苹果余额模块未就绪' }
        : { ok: true, changes: [] });
    const initialStock = stockCheck(), initialBalance = balanceCheck();
    if (!initialStock.ok || !initialBalance.ok) {
      A.notify(initialStock.error || initialStock.message || initialBalance.error);
      return;
    }
    let committed = false;
    const submittedRoute = S.route;
    const submittedContext = S.drawerContext;
    const confirmationValues = () => {
      const fields = A.readForm(form);
      if (tenantNumber) fields['commerce-tenantCardNumber'] = typedTenantCardNumber(tenantNumber);
      return JSON.stringify(fields);
    };
    const submitted = confirmationValues();
    const submitOrder = () => {
        if (committed || !canManageOrders() || form.isConnected === false || S.route !== submittedRoute ||
            S.drawerContext !== submittedContext) return;
        if (confirmationValues() !== submitted) {
          if (customerLookup) A.notify('录单资料已变化，请重新核对。');
          return;
        }
        if (customerLookup) {
          const latest = readOrderCustomerLookup(form);
          if (latest.decision !== customerLookup.decision || latest.customer?.id !== customerLookup.customer?.id ||
              latest.choice !== customerLookup.choice || (latest.customer?.version ?? 0) !== matchedVersion ||
              JSON.stringify(latest.changes) !== JSON.stringify(customerLookup.changes)) {
            updateOrderCustomerLookup(form);
            saveDrafts();
            A.notify('客户资料已变化，请重新核对订单。');
            return;
          }
        }
        const currentSource = renewalEntry && workbenchOrderSource(renewalEntry);
        if (renewalEntry && (!currentSource || saved.renewalSourceVersion !== (currentSource.order.version ?? 0))) {
          saveDrafts();
          A.render();
          A.notify('这笔续费提醒已变化，请重新核对原单。');
          return;
        }
        if (renewalEntry) {
          const timeIssue = completedRenewalStartIssue(saved.start, completedRenewalHealth(currentSource.order),
            orderEvaluationTime(), currentSource.order.start);
          if (timeIssue) {
            A.setError('commerce-start', timeIssue, form);
            A.notify(timeIssue);
            return;
          }
        }
        if (currentOperator().id !== operator.id) {
          A.notify('登录身份已变化，请重新核对后保存');
          return;
        }
        if (!existing && !renewalEntry && saved.claudeRenewalId) {
          const source = currentSubscriptions().find(row => row.id === saved.claudeRenewalId);
          if (!source || !canShortcutRenew(source) || (source.version ?? 0) !== saved.proRenewalSourceVersion) {
            A.notify('当前 Claude 订单已变化，请重新打开快捷续费');
            return;
          }
        }
        if (
          existing &&
          (orders.find((row) => row.id === id) !== existing || existing.version !== expectedVersion)
        ) {
          A.notify('订单版本冲突，已停止保存');
          return;
        }
        if (!existing && inputOrder.includeIssueFee && cardIssueRecorded(inputOrder.cardId)) {
          A.notify('该卡开卡成本已被其他订单确认，草稿保留');
          return;
        }
        const freshStock = stockCheck(),
          freshBalance = balanceCheck();
        if (
          !freshStock.ok ||
          !freshBalance.ok ||
          (initialBalance.key && freshBalance.key !== initialBalance.key)
        ) {
          A.notify(
            freshStock.error ||
              freshStock.message ||
              freshBalance.error ||
              '余额版本已变化，请重新核对'
          );
          return;
        }
        const stockSale =
          localData && stock
            ? A.modules.inventory?.prepareAccountSale?.(saved.accountId, {
                orderId: id,
                expectedVersion: inputOrder.accountVersion
              })
            : null;
        if (localData && stock && (!stockSale?.ok || !localData.saveBatch)) {
          A.notify(stockSale?.error || stockSale?.message || '库存交付服务尚未就绪');
          return;
        }
        if (!existing) saved.orderNo = orderNumber();
        const preparedBalance =
          localData && balanceService
            ? balanceService.prepareOrder(saved, {
                ...balanceOptions,
                expectedPreview: initialBalance
              })
            : null;
        if (preparedBalance && !preparedBalance.ok) {
          A.notify(preparedBalance.error);
          return;
        }
        const inventory = A.modules.inventory;
        persistCommerce(
          newCustomer ? orderCustomerCreateAction : calibrate ? orderCustomerCalibrateAction : existing ? '更正订单' : '新增独立订单',
          () => {
            const balanceResult = localData
              ? { ok: true }
              : balanceService?.commitOrder?.(saved, {
                  ...balanceOptions,
                  expectedPreview: initialBalance
                }) || { ok: true };
            if (!balanceResult.ok) {
              A.notify(balanceResult.error);
              return false;
            }
            if (stock && !localData) {
              const committed = A.modules.inventory.commitAccountSale(saved.accountId, {
                orderId: id,
                expectedVersion: inputOrder.accountVersion
              });
              if (!committed.ok) {
                A.notify(
                  committed.error || committed.message || '库存状态异常，请核对余额流水与原提交'
                );
                return false;
              }
            }
            saved.financialEvidence = mergeFinancialEvidence(existing, saved);
            if (existing?.payment === '银行卡' && saved.payment === '银行卡' && existing.paidConfirmed &&
                saved.paidConfirmed && existing.paidAmount === saved.paidAmount && existing.paidCurrency === saved.paidCurrency)
              saved.financialEvidence = [...mergeFinancialEvidence(existing).filter(entry => entry.kind === 'payment'),
                ...saved.financialEvidence.filter(entry => entry.kind !== 'payment')];
            if (existing) {
              const previousValues = safeClone(existing);
              delete previousValues.corrections;
              delete previousValues.refunds;
              delete previousValues.bankReturns;
              saved.corrections.push({
                id: uid('commerce-correction'),
                at: now(),
                reason: inputOrder.correctionReason,
                actor: operator.name,
                actorId: operator.id,
                previous: previousValues,
                versionAfter: saved.version,
                appleLedgerAfter: safeClone(
                  preparedBalance
                    ? preparedBalance.allocation
                    : balanceService?.getOrderLedger?.(saved.id) || null
                ),
                appleWalletVersionAfter: preparedBalance
                  ? preparedBalance.walletVersion
                  : balanceService?.get?.(saved.appleIdId)?.version || null
              });
              const paymentChanged = personal && existing.payment !== saved.payment;
              Object.assign(existing, saved);
              if (paymentChanged) {
                for (const field of ['billingChannel', 'billingCountry', 'billingReceipt']) delete existing[field];
              }
              pruneProMaterialFields(existing);
            } else {
              if (newCustomer) {
                customers.unshift(newCustomer);
                log('新增资料', newCustomer.id, '随订单登记客户', saved.id);
              } else if (calibrate) {
                const customer = customers.find(row => row.id === saved.customerId);
                Object.assign(customer, customerLookup.changes, { version: matchedVersion + 1,
                  updatedById: operator.id, updatedBy: operator.name, updatedAt: enteredAt });
                log('修改资料', customer.id, '随订单校准' + Object.keys(customerLookup.changes).map(inlineLabel).join('、'), saved.id);
              }
              if (customerLookup) {
                const profile = newCustomer || customers.find(row => row.id === saved.customerId);
                for (const [orderField, key] of orderContactFields)
                  saved[orderField] = profile[key] || '';
              }
              orders.unshift(saved);
            }
            const renewalFrom = saved.previousOrderId || (renewalSource && !existing && saved.businessType === '续费' &&
                sameSubscriptionAccount(saved, renewalSource.order) ? renewalSource.order.id : '');
            if (renewalFrom && !existing) log('关联续费订单', renewalFrom, saved.orderNo, saved.id);
            if (claudeAccountTracked(saved) && !operating.has(saved.email.toLowerCase()))
              operating.set(saved.email.toLowerCase(), { status: 'active', at: now(), reason: '' });
            log(
              existing ? '更正订单' : '新增独立订单',
              saved.id,
              `${saved.orderNo} · ${saved.email} · ${saved.plan} · 归属人 ${orderOwnerName(saved)}${existing ? ` · 原因：${inputOrder.correctionReason}` : ''}`
            );
          },
          () => {
            committed = true;
            if (!existing) orderReceipts.set(submittedRoute, { id, actorId: operator.id });
            cleanClose(key);
            A.render();
            A.notify(existing ? '订单修改成功' : '订单提交成功');
          },
          [
            preparedBalance,
            stockSale && {
              entry: {
                domain: 'inventory',
                version: stockSale.version,
                data: stockSale.data,
                action: stockSale.action
              },
              apply: (result) => inventory.applyCommittedInventory(result),
              reload: () => inventory.refreshLocalInventory?.()
            }
          ],
          saved.paidConfirmed && orderReceiptRecorded(saved) && (saved.start || saved.rechargeCompletedAt) &&
            (!personal || saved.entitlementStatus === 'active')
            ? () => { void freezeAutomaticSnapshot(id); } : undefined,
          $('button[form="commerce-order-form"][type="submit"]', form.closest?.('#drawer[open]') || document),
          !existing ? id : undefined
        );
    };
    if (calibrate) {
      const customer = customerLookup.customer;
      const lines = Object.entries(customerLookup.changes).map(([key, next]) =>
        inlineLabel(key) + '：' + displayCustomerValue(customer[key]) + ' → ' + displayCustomerValue(next));
      A.confirmAction('确认更新客户资料', '客户 ' + customer.name + '\n' + lines.join('\n'), submitOrder, '确认更新并提交订单');
      const dialog = $('#confirm-dialog');
      dialog.querySelector('p').style.whiteSpace = 'pre-line';
      dialog.querySelector('[data-action="confirm-cancel"]').textContent = '返回修改';
    } else submitOrder();
  }
  function refundEditor(id) {
    const order = orders.find((row) => row.id === id);
    if (!order) return;
    if (!canRefundOrder(order)) {
      A.notify('当前订单没有可登记退款的已确认实收');
      return;
    }
    const key = `commerce-refund:${id}`,
      draft = S.drafts.get(key) || {};
    const refundAt = draft['commerce-refundAt'] ?? dateInput(now());
    const ending = Boolean(draft['commerce-endSubscription']);
    const terminationFields = order.subscriptionEnded ? '' :
      field('订阅标记', 'endSubscription', `<label class="checkbox-label"><input type="checkbox" name="commerce-endSubscription" ${ending ? 'checked' : ''} />同时标记本单订阅已终止</label>`, false, '', 'commerce-span-all') +
      `<div class="commerce-span-all" data-refund-end${ending ? '' : ' hidden'}>${field('实际终止时间', 'endAt',
        input('endAt', draft['commerce-endAt'] ?? refundAt, 'type="datetime-local"'), true, '按服务实际停止时间登记。')}</div>`;
    const apple = localData && order.payment === '苹果内购' && !order.externalApplePayment;
    const appleFields = apple
      ? `${field('原付款苹果 ID', 'refundAppleId', input('refundAppleId', order.paymentId, 'readonly'))}${field('本次 ID 回款金额', 'refundAppleAmount', input('refundAppleAmount', draft['commerce-refundAppleAmount'] ?? '', 'inputmode="decimal" placeholder="填写美元金额，0 表示无需回款"'), true, '单位为美元 USD。确认到账后才增加余额。')}`
      : '';
    A.openDrawer(
      '登记实际退款',
      `原实收 ${display(order.saleAmount)} ${currencyLabel(order.saleCurrency)}，累计退款不得超过原实收。`,
      `<form id="commerce-refund-form" data-commerce-draft="${key}" data-refund-at="${E(refundAt)}" novalidate><input type="hidden" name="commerce-id" value="${id}" /><input type="hidden" name="commerce-version" value="${E(draft['commerce-version'] || order.version)}" /><div class="commerce-field-grid">${field('客户退款金额', 'refundAmount', input('refundAmount', draft['commerce-refundAmount'] || '', 'inputmode="decimal"'), true, `当前最多 ${display(refundable(order))} ${currencyLabel(order.saleCurrency)}`)}${appleFields}${field('退款时间', 'refundAt', input('refundAt', refundAt, 'type="datetime-local"'), true)}${field('退款原因', 'refundReason', input('refundReason', draft['commerce-refundReason'] || ''), true, '', 'commerce-span-all')}${terminationFields}</div></form>`,
      A.button('取消', 'drawer-close') +
        '<button type="submit" form="commerce-refund-form" class="button primary">登记退款</button>',
      key
    );
  }
  function saveRefund(form, ledgerReady = false) {
    const raw = A.readForm(form),
      order = orders.find((row) => row.id === value(raw, 'id'));
    if (!order) return;
    if (!canRefundOrder(order)) {
      A.notify('当前订单没有可登记退款的已确认实收');
      return;
    }
    const amount = value(raw, 'refundAmount'),
      reason = value(raw, 'refundReason'),
      refundAt = value(raw, 'refundAt');
    const ending = !order.subscriptionEnded && raw['commerce-endSubscription'] === 'on';
    const endAt = ending ? value(raw, 'endAt') : '';
    const badEnd = ending && !Number.isFinite(orderTerminationTime({ ...order, subscriptionEnded: true,
      subscriptionEndedAt: endAt }, orderEvaluationTime()));
    const apple = localData && order.payment === '苹果内购' && !order.externalApplePayment ? A.modules.appleBalance : null;
    const appleAmount = value(raw, 'refundAppleAmount');
    const badAppleAmount = apple && !amountValid(appleAmount);
    const validTime = Number.isFinite(parseDate(refundAt));
    const badAmount =
      !amountValid(amount) ||
      M.compare(amount || '0', '0') <= 0 ||
      M.compare(amount || '0', refundable(order)) > 0;
    A.setError('commerce-refundAmount', badAmount ? '退款必须大于零且不超过剩余可退金额' : '');
    A.setError(
      'commerce-refundAppleAmount',
      badAppleAmount ? '请明确填写美元金额，0 表示无需回款' : ''
    );
    A.setError('commerce-refundReason', reason ? '' : '请填写退款原因');
    A.setError('commerce-refundAt', validTime ? '' : '请填写实际退款时间');
    A.setError('commerce-endAt', badEnd ? '终止时间须在开通后且不晚于当前时间' : '');
    if (badAmount || badAppleAmount || !reason || !validTime || badEnd) {
      const invalid = badAmount
        ? 'refundAmount'
        : badAppleAmount
          ? 'refundAppleAmount'
          : !reason
            ? 'refundReason'
            : !validTime ? 'refundAt' : 'endAt';
      document.getElementById(`commerce-${invalid}`)?.focus();
      return;
    }
    if (String(order.version) !== value(raw, 'version')) {
      A.notify('订单已变化，请重新核对可退款金额');
      return;
    }
    if (apple && !ledgerReady) {
      void Promise.resolve(apple?.ensureReady?.()).then((ok) => {
        if (ok && form.isConnected !== false) saveRefund(form, true);
        else if (!ok) A.notify('未能读取苹果 ID 余额，本次退款未登记');
      });
      return;
    }
    const refundId = uid('commerce-refund');
    const prepareApple = () => apple?.prepareRefund(order, { refundId, amount: appleAmount });
    const preview = prepareApple();
    if (preview && !preview.ok) {
      A.setError('commerce-refundAppleAmount', preview.error);
      document.getElementById('commerce-refundAppleAmount')?.focus();
      return;
    }
    const expectedVersion = order.version;
    let committed = false;
    if (committed) return;
    if (
      orders.find((row) => row.id === order.id) !== order ||
      order.version !== expectedVersion ||
      !canRefundOrder(order) ||
      M.compare(amount, refundable(order)) > 0
    ) {
      A.notify('可退款金额已变化，停止登记');
      return;
    }
    const prepared = prepareApple();
    if (prepared && !prepared.ok) {
      A.notify(prepared.error);
      return;
    }
    persistCommerce(
      '退款登记',
      () => {
        (order.refunds ||= []).push({
          id: refundId,
          amount: normalized(amount),
          currency: order.saleCurrency,
          payment: order.payment,
          reason,
          at: refundAt,
          actor: currentOperator().name || '历史未记录',
          actorId: currentOperator().id
        });
        if (ending) {
          order.subscriptionEnded = true;
          order.subscriptionEndedAt = endAt;
        }
        order.version++;
        log(
          '退款登记',
          order.id,
          `${display(amount)} ${currencyLabel(order.saleCurrency)} · ${reason}${ending ? ` · 实际终止 ${endAt.replace('T', ' ')}` : ''}`
        );
      },
      () => {
        committed = true;
        cleanClose(form.dataset.commerceDraft);
        A.render();
        orderDetail(order.id, 'refunds');
      },
      [prepared]
    );
  }
  function bankReturnEditor(id) {
    const order = orders.find((row) => row.id === id);
    if (!order || M.compare(bankReturnLimit(order), '0') <= 0) {
      A.notify('当前订单没有可登记回款的已确认银行卡代付');
      return;
    }
    const key = `commerce-bank-return:${id}`;
    const draft = S.drafts.get(key) || {};
    A.openDrawer(
      '登记银行卡实际回款',
      '按原代付币种登记实际到账，客户退款单独记录。',
      `<div class="property-list">${property('订单编号', order.orderNo)}${property(proMaterialMode(order) ? '原付款来源' : '原付款银行卡', bankReturnSource(order))}</div><form id="commerce-bank-return-form" data-commerce-draft="${key}" novalidate><input type="hidden" name="commerce-id" value="${E(id)}" /><input type="hidden" name="commerce-version" value="${E(draft['commerce-version'] || order.version)}" /><div class="commerce-field-grid">${field('实际回款金额', 'bankReturnAmount', input('bankReturnAmount', draft['commerce-bankReturnAmount'] || '', 'inputmode="decimal"'), true, `当前最多 ${display(bankReturnLimit(order))} ${currencyLabel(order.paidCurrency)}`)}${field('到账时间', 'bankReturnAt', input('bankReturnAt', draft['commerce-bankReturnAt'] ?? dateInput(now()), 'type="datetime-local"'), true)}${field('到账依据', 'bankReturnReason', input('bankReturnReason', draft['commerce-bankReturnReason'] || ''), true, '', 'commerce-span-all')}</div></form>`,
      A.button('取消', 'drawer-close') +
        '<button type="submit" form="commerce-bank-return-form" class="button primary">登记回款</button>',
      key
    );
  }
  function saveBankReturn(form) {
    if (!localData) return;
    const raw = A.readForm(form);
    const order = orders.find((row) => row.id === value(raw, 'id'));
    if (!order || String(order.version) !== value(raw, 'version')) {
      A.notify('订单版本已变化，请重新核对回款');
      return;
    }
    const amount = value(raw, 'bankReturnAmount');
    const at = value(raw, 'bankReturnAt');
    const reason = value(raw, 'bankReturnReason');
    const validAmount =
      amountValid(amount) &&
      M.compare(amount, '0') > 0 &&
      M.compare(amount, bankReturnLimit(order)) <= 0;
    const validTime = Number.isFinite(parseDate(at));
    A.setError(
      'commerce-bankReturnAmount',
      validAmount ? '' : '回款金额必须大于零且不超过剩余可回款金额'
    );
    A.setError('commerce-bankReturnAt', validTime ? '' : '请填写实际到账时间');
    A.setError('commerce-bankReturnReason', reason ? '' : '请填写到账依据');
    if (!validAmount || !validTime || !reason) return;
    if (
      orders.find((row) => row.id === order.id) !== order ||
      String(order.version) !== value(raw, 'version')
    ) {
      A.notify('订单已变化，请重新核对回款');
      return;
    }
    persistCommerce(
      '银行卡回款登记',
      () => {
        const operator = currentOperator();
        (order.bankReturns ||= []).push({
          id: uid('commerce-bank-return'),
          cardId: order.cardId,
          amount: normalized(amount),
          currency: order.paidCurrency,
          at,
          reason,
          actor: operator.name,
          actorId: operator.id
        });
        order.version++;
        log(
          '银行卡回款登记',
          order.id,
          `${display(amount)} ${currencyLabel(order.paidCurrency)} · ${reason}`
        );
      },
      () => {
        cleanClose(form.dataset.commerceDraft);
        A.render();
        orderDetail(order.id, 'refunds');
      }
    );
  }
  function hasDownstream(order) {
    return isClaude(order) && orders.some((row) => row.claudeRenewalId === order.id);
  }
  function currentFinancialEvidence(order) {
    const records = [];
    const previous = [...(order.corrections || [])].reverse().find(change => change.previous?.paidConfirmed &&
      change.previous.payment === '银行卡' && order.payment === '银行卡' &&
      change.previous.paidAmount === order.paidAmount && change.previous.paidCurrency === order.paidCurrency)?.previous;
    if (
      order.paidConfirmed &&
      amountValid(order.paidAmount || '') &&
      M.compare(order.paidAmount, '0') > 0
    )
      records.push({
        kind: 'payment',
        amount: order.paidAmount,
        currency: order.paidCurrency,
        payment: order.payment,
        cardId: previous?.financialEvidence?.find(item => item.kind === 'payment' &&
          item.amount === order.paidAmount && item.currency === order.paidCurrency)?.cardId ?? previous?.cardId ?? order.cardId ?? '',
        at: now()
      });
    if (
      orderReceiptRecorded(order) &&
      amountValid(order.saleAmount || '') &&
      M.compare(order.saleAmount, '0') > 0
    )
      records.push({
        kind: 'receipt',
        amount: order.saleAmount,
        currency: order.saleCurrency,
        at: now()
      });
    return records;
  }
  function financialEvidence(order) {
    return [
      ...(order.financialEvidence || []),
      ...currentFinancialEvidence(order),
      ...(order.corrections || []).flatMap((change) => currentFinancialEvidence(change.previous))
    ];
  }
  function hasPaymentHistory(order) {
    return financialEvidence(order).some((record) => record.kind === 'payment');
  }
  function canBackfillOriginalGptCard(order) {
    if (!order || order.product !== 'GPT' || order.payment !== '银行卡' || order.paidConfirmed !== true ||
        order.cardId || proMaterialMode(order) === 'manual_card' || order.cancelled || order.source === '线上代充' || order.taskId ||
        order.taskEvidenceId || order.rechargeCompletedAt || (order.refunds || []).length ||
        (order.bankReturns || []).length) return false;
    const history = [order, ...(order.corrections || []).map(item => item?.previous).filter(Boolean)];
    return !history.some(item => item.cardId || item.issueFeeSnapshot?.cardId || item.issueFeeSnapshot?.applied ||
      (item.financialEvidence || []).some(entry => entry?.kind === 'payment' && entry.cardId));
  }
  let historicalCardReview;
  async function openHistoricalCardBackfill(id) {
    const order = orders.find(row => row.id === id), actorId = currentOperator().id;
    if (!localData || !canManageOrders() || !actorId || !canBackfillOriginalGptCard(order)) return;
    const version = order.version, route = S.route, context = S.drawerContext;
    historicalCardReview = undefined;
    try {
      const snapshot = await localData.orderCards();
      if (currentOperator().id !== actorId || S.route !== route || S.drawerContext !== context ||
          orders.find(row => row.id === id)?.version !== version) return;
      const available = (snapshot.items || []).filter(card => card.active && /^recharge:.+/.test(card.id || '') &&
        /^\d{4}$/.test(card.last4 || '') && (!order.paymentId || order.paymentId === card.last4));
      if (!available.length) { A.notify('没有可匹配的原付款卡，请先核对银行卡资料'); return; }
      historicalCardReview = { id, actorId, version, cards: available };
      const key = `commerce-card-backfill:${id}`, draft = S.drafts.get(key) || {};
      const choices = [['', '选择经核实的原付款卡'], ...available.map(card =>
        [card.id, [card.label || card.name, bankNumberLabel(card.number)].filter(Boolean).join(' · ')])];
      A.openDrawer('补录原付款卡', `${order.orderNo} · 仅补录空白的原付款卡，不新增付款。`,
        `<form id="commerce-card-backfill-form" data-commerce-draft="${E(key)}" novalidate><input type="hidden" name="commerce-id" value="${E(id)}" /><input type="hidden" name="commerce-version" value="${E(draft['commerce-version'] || version)}" /><div class="commerce-field-grid">${field('原付款卡', 'backfill-card', select('backfill-card', choices, draft['commerce-backfill-card'] || ''), true)}${field('核对依据', 'backfill-reason', `<textarea id="commerce-backfill-reason" name="commerce-backfill-reason" rows="2" maxlength="200">${E(draft['commerce-backfill-reason'] || '')}</textarea>`, true, '填写历史付款依据，不填写密码、密钥或完整卡号。', 'commerce-span-all')}</div></form>`,
        A.button('取消', 'drawer-close') + '<button type="submit" form="commerce-card-backfill-form" class="button primary">保存原付款卡</button>', key);
    } catch { A.notify('银行卡资料读取失败，请稍后重试'); }
  }
  function saveHistoricalCardBackfill(form) {
    if (!localData || !canManageOrders() || saving) return;
    const raw = A.readForm(form), id = value(raw, 'id'), reason = value(raw, 'backfill-reason');
    const order = orders.find(row => row.id === id), review = historicalCardReview;
    const card = review?.cards.find(row => row.id === value(raw, 'backfill-card'));
    const validReason = reason && reason.length <= 200 && !/(?:\d[ -]?){12,19}/.test(reason);
    A.setError('commerce-backfill-card', card ? '' : '请选择经核实的原付款卡');
    A.setError('commerce-backfill-reason', validReason ? '' : '请填写核对依据，最多 200 字且不能包含完整卡号');
    if (!card || !validReason) return;
    if (!review || review.id !== id || review.actorId !== currentOperator().id ||
        String(review.version) !== value(raw, 'version') || order?.version !== review.version ||
        !canBackfillOriginalGptCard(order)) { A.notify('订单或核对资料已变化，请重新打开后核对'); return; }
    const key = form.dataset.commerceDraft;
    persistCommerce('更正订单', () => {
      const current = orders.find(row => row.id === id);
      if (!current || current.version !== review.version || !canBackfillOriginalGptCard(current)) {
        A.notify('订单已变化，请重新核对'); return false;
      }
      const previous = safeClone(current), operator = currentOperator(), version = current.version + 1;
      delete previous.corrections; delete previous.refunds; delete previous.bankReturns;
      current.corrections = [...(current.corrections || []), { id: uid('commerce-correction'),
        kind: 'historical-card-backfill', verified: true, at: now(), reason, actor: operator.name, actorId: operator.id,
        previous, versionAfter: version }];
      Object.assign(current, { cardId: card.id, paymentId: card.last4, cardBackfillConfirmed: true,
        correctionReason: reason, version, updatedAt: now(), updatedBy: operator.name, updatedById: operator.id });
      log('更正订单', id, `${current.orderNo} · 补录原付款卡 · 原因：${reason}`);
    }, () => {
      historicalCardReview = undefined;
      cleanClose(key);
      if (S.route.startsWith('orders/detail/')) A.render();
      else orderDetail(id);
      A.notify('原付款卡已补录，原付款记录已保留');
    });
  }
  function hasReceiptHistory(order) {
    return financialEvidence(order).some((record) => record.kind === 'receipt');
  }
  function mergeFinancialEvidence(...ordersToRead) {
    const records = new Map();
    const backfills = ordersToRead.filter(Boolean).flatMap(order => (order.corrections || [])
      .filter(change => change.kind === 'historical-card-backfill' && change.verified === true &&
        change.previous?.paidConfirmed && !change.previous.cardId)
      .map(change => ({ cardId: order.cardId, original: change.previous })));
    for (const order of ordersToRead.filter(Boolean))
      for (const entry of financialEvidence(order)) {
        const record = safeClone(entry);
        if (record.kind === 'payment' && backfills.some(({ cardId, original }) => cardId && record.cardId === cardId &&
            record.amount === original.paidAmount && record.currency === original.paidCurrency && record.payment === original.payment))
          record.cardId = '';
        const key = [
          record.kind,
          record.amount,
          record.currency,
          record.payment || '',
          record.cardId || ''
        ].join('|');
        if (!records.has(key)) records.set(key, record);
      }
    return [...records.values()];
  }
  function cancellationBlock(order) {
    if (order.taskId || order.taskEvidenceId)
      return '已有充值任务引用，不能直接业务撤单；任务付款与结果需先独立核对';
    if (hasDownstream(order)) return '存在 Claude 后续订阅记录，不能业务撤单覆盖历史';
    if (order.refunds.length) return '已有实际退款记录，不能通过业务撤单隐藏退款';
    if (hasPaymentHistory(order) || hasReceiptHistory(order))
      return '已有实际付款或实收，不能通过业务撤单移除财务记录；请分别处理更正、退款和订阅状态';
    return '';
  }
  function correctionBalanceConflict(order, change) {
    if (!change) return '';
    const previous = change.previous;
    const changesBalance = ['payment', 'appleIdId', 'paidAmount', 'paidConfirmed'].some(
      (name) => previous[name] !== order[name]
    );
    if (!changesBalance) return '';
    const current = A.modules.appleBalance?.getOrderLedger?.(order.id) || null;
    const expected = change.appleLedgerAfter || null;
    const fingerprint = (row) =>
      row ? JSON.stringify([row.appleIdId, row.amount, row.returned, row.version]) : '';
    return fingerprint(current) !== fingerprint(expected)
      ? '本单 Apple 余额台账在更正后已有退回或调整，不能按旧快照撤回；请登记独立更正并保留后续流水。'
      : '';
  }
  function reversalEditor(id, mode, expected) {
    const order = orders.find((row) => row.id === id);
    if (!order) return;
    const change = order.corrections.at(-1);
    const eventId = mode === 'undo' ? change?.id : order.cancellationEvents?.at(-1)?.id;
    if ((mode === 'cancel' && order.cancelled) || (mode === 'restore' && !order.cancelled) ||
        (expected && (expected.version !== order.version || (expected.eventId && expected.eventId !== eventId)))) {
      A.notify('订单已变化，请重新核对原操作');
      return;
    }
    if (mode === 'undo' && [historicalFeeKind, 'historical-card-backfill', 'apple-payment-entry'].includes(change?.kind)) {
      A.notify('已有独立财务记录，请通过相应的更正入口处理');
      return;
    }
    if (
      mode === 'undo' &&
      (!change || order.version !== change.versionAfter || hasDownstream(order))
    ) {
      A.notify('已有后续版本或续费引用，不能补偿撤销最近更正');
      return;
    }
    const blocked =
      mode === 'cancel'
        ? cancellationBlock(order)
        : mode === 'undo'
          ? localData && !A.modules.appleBalance?.ready?.()
            ? ''
            : correctionBalanceConflict(order, change)
          : '';
    if (blocked) {
      A.notify(blocked);
      return;
    }
    const title =
      mode === 'undo' ? '补偿撤销最近更正' : mode === 'restore' ? '恢复已撤业务订单' : '业务撤单';
    const key = `commerce-reversal:${mode}:${id}`,
      cachedDraft = S.drafts.get(key),
      draft = cachedDraft && (!expected || String(cachedDraft['commerce-version']) === String(expected.version)) ? cachedDraft : {};
    A.openDrawer(
      title,
      '操作分别记账，保留付款、退款、原更正和资源引用，不自动归还库存。',
      `<div class="property-list">${property('订单编号', order.orderNo)}</div><form id="commerce-reversal-form" data-commerce-draft="${key}" novalidate><input name="commerce-id" type="hidden" value="${E(id)}" /><input name="commerce-version" type="hidden" value="${E(draft['commerce-version'] ?? order.version)}" /><input name="commerce-reversalMode" type="hidden" value="${mode}" /><div class="commerce-field-grid">${field('独立操作原因', 'reversalReason', `<textarea id="commerce-reversalReason" name="commerce-reversalReason" rows="2">${E(draft['commerce-reversalReason'] || '')}</textarea>`, true, '', 'commerce-span-all')}${mode === 'undo' && (order.payment === '苹果内购' || change?.previous.payment === '苹果内购') ? field('余额补偿确认', 'balanceReversalConfirmed', `<label class="checkbox-label"><input type="checkbox" name="commerce-balanceReversalConfirmed" data-no-draft  />已核实允许本次撤回产生 Apple 余额补偿</label>`, false, '涉及余额退回的补偿需明确确认；不会删除原流水。', 'commerce-span-all') : ''}${mode === 'cancel' && order.payment === '苹果内购' && order.appleIdId && !order.paidConfirmed
        ? field('付款核对', 'appleUnpaidConfirmed', '<label class="checkbox-label"><input id="commerce-appleUnpaidConfirmed" type="checkbox" name="commerce-appleUnpaidConfirmed" data-no-draft />已核实本单未付款，可释放占用</label>', true) : ''}</div></form>`,
      A.button('取消', 'drawer-close') +
        '<button form="commerce-reversal-form" type="submit" class="button danger">核对并记录</button>',
      key
    );
  }
  function saveReversal(form, ledgerReady = false) {
    const raw = A.readForm(form),
      order = orders.find((row) => row.id === value(raw, 'id'));
    const mode = value(raw, 'reversalMode'),
      reason = value(raw, 'reversalReason');
    if (!order || !['undo', 'cancel', 'restore'].includes(mode)) return;
    A.setError('commerce-reversalReason', reason ? '' : '请填写本次操作的独立原因');
    if (!reason) return;
    const appleUnpaidConfirmed = raw['commerce-appleUnpaidConfirmed'] === 'on';
    if (mode === 'cancel' && order.payment === '苹果内购' && order.appleIdId && !order.paidConfirmed && !appleUnpaidConfirmed) {
      A.setError('commerce-appleUnpaidConfirmed', '请核实未付款后再释放占用');
      return;
    }
    const needsBalance =
      mode === 'undo' &&
      (order.payment === '苹果内购' || order.corrections.at(-1)?.previous?.payment === '苹果内购');
    const balance = needsBalance ? A.modules.appleBalance : null;
    if (localData && needsBalance && !ledgerReady) {
      void Promise.resolve(balance?.ensureReady?.()).then((ok) => {
        if (ok && form.isConnected !== false) saveReversal(form, true);
        else if (!ok) A.notify('未能读取苹果 ID 余额，本次未登记');
      });
      return;
    }
    const route = S.route, actorId = currentOperator().id;
    const check = () => {
      if (
        orders.find((row) => row.id === order.id) !== order ||
        String(order.version) !== value(raw, 'version')
      )
        return '订单版本已变化，请重新核对';
      if (
        mode === 'undo' &&
        (!order.corrections.length ||
          order.version !== order.corrections.at(-1).versionAfter ||
          hasDownstream(order))
      )
        return '存在后续变更或 Claude 续费记录，不能撤回';
      return mode === 'cancel'
        ? cancellationBlock(order)
        : mode === 'undo'
          ? correctionBalanceConflict(order, order.corrections.at(-1))
          : '';
    };
    const targetFor = () =>
      mode === 'undo'
        ? {
            ...order.corrections.at(-1).previous,
            id: order.id,
            orderNo: order.orderNo,
            refunds: order.refunds
          }
        : { ...order, cancelled: mode === 'cancel' };
    const options = { allowReversal: raw['commerce-balanceReversalConfirmed'] === 'on', reason };
    const balancePlan = () =>
      balance?.previewOrder?.(targetFor(), options) || { ok: true, changes: [] };
    const blocked = check(),
      initial = blocked ? null : balancePlan();
    const reversalControl = form.elements.namedItem('commerce-balanceReversalConfirmed');
    if (reversalControl) reversalControl.checked = false;
    if (blocked || !initial.ok) {
      A.notify(blocked || initial.error);
      return;
    }
    A.confirmAction(
      mode === 'undo'
        ? '确认补偿撤回更正'
        : mode === 'cancel'
          ? '确认业务撤单'
          : '确认恢复业务订单',
      `${order.orderNo} · 原因：${reason}。${initial.changes?.length ? `Apple 余额补偿 ${display(initial.balanceBefore)} → ${display(initial.balanceAfter)} ${currencyLabel('USD')}。` : '不自动退回余额或库存。'}原付款、客户退款和全部流水保留。`,
      () => {
        if (form.isConnected === false || form.closest?.('dialog')?.open === false ||
            S.route !== route || currentOperator().id !== actorId) return;
        const conflict = check();
        if (conflict) {
          A.notify(conflict);
          return;
        }
        const fresh = balancePlan();
        if (!fresh.ok || (initial.key && initial.key !== fresh.key)) {
          A.notify(fresh.error || '余额台账已变化，请重新核对');
          return;
        }
        const result = balance
          ? (localData ? balance.prepareOrder : balance.commitOrder)(targetFor(), {
              ...options,
              expectedPreview: initial
            })
          : { ok: true };
        if (!result.ok) {
          A.notify(result.error);
          return;
        }
        persistCommerce(
          mode === 'undo' ? '补偿撤回更正' : mode === 'cancel' ? '业务撤单' : '恢复业务订单',
          () => {
            if (mode === 'undo') {
              const change = order.corrections.at(-1);
              const preserved = {
                id: order.id,
                orderNo: order.orderNo,
                refunds: order.refunds,
                bankReturns: order.bankReturns || [],
                corrections: order.corrections,
                cancellationEvents: order.cancellationEvents || [],
                compensations: order.compensations || [],
                issueFeeSnapshot: order.issueFeeSnapshot,
                fxSnapshot: order.fxSnapshot,
                financialEvidence: mergeFinancialEvidence(order),
                version: order.version + 1
              };
              preserved.compensations.push({
                id: uid('commerce-compensation'),
                correctionId: change.id,
                reason,
                actor: currentOperator().name || '林管理员',
                at: now(),
                fromVersion: order.version,
                toVersion: preserved.version
              });
              if (order.payment === '银行卡' || change.previous.payment === '银行卡') {
                delete order.proMaterialMode;
                delete order.proCardNumber;
                delete order.proCardSerial;
              }
              Object.assign(order, change.previous, preserved, { balanceReversalConfirmed: false });
            } else {
              order.cancelled = mode === 'cancel';
              order.version++;
              (order.cancellationEvents ||= []).push({
                id: uid('commerce-cancel'),
                action: mode === 'cancel' ? '业务撤单' : '恢复业务订单',
                ...(appleUnpaidConfirmed && { appleUnpaidConfirmed: true }),
                reason,
                actor: currentOperator().name || '林管理员',
                at: now()
              });
            }
            log(
              mode === 'undo' ? '补偿撤回更正' : mode === 'cancel' ? '业务撤单' : '恢复业务订单',
              order.id,
              `${order.orderNo} · ${reason}`
            );
          },
          () => {
            cleanClose(form.dataset.commerceDraft);
            A.render();
          },
          localData ? [result] : [],
          undefined,
          document.querySelector('button[form="commerce-reversal-form"][type="submit"]')
        );
      }
    );
  }
  function moreOrder(id, node) {
    const order = orders.find((row) => row.id === id);
    if (!order) return;
    const ledger = A.modules.appleBalance?.getOrderLedger?.(id);
    const current = isClaude(order) && currentSubscriptions().find(row => row.id === id);
    const claude = current ? claudeOrderOperations(current) : '';
    const notes = independentOrderNotes(order) ? A.button('修改备注', 'commerce-order-notes', '', '', `data-id="${E(id)}"`) : '';
    const apple = localData
      ? order.payment === '苹果内购'
        ? `<div class="guide-item"><h3>Apple ID 回款</h3><div class="toolbar">${A.button('处理 Apple ID 回款', 'commerce-apple-refund', '', 'return', `data-id="${E(id)}"`)}</div></div>`
        : ''
      : ledger
        ? `<div class="guide-item"><h3>Apple 余额退回</h3><p>本单可确认退回 ${display(ledger.netAmount)} ${currencyLabel('USD')}，仅在 Apple 已实际返还时登记。</p><div class="toolbar">${A.button('确认 Apple 余额退回', 'commerce-apple-refund', '', 'return', `data-id="${id}" ${M.compare(ledger.netAmount, '0') <= 0 ? 'disabled' : ''}`)}</div></div>`
        : '';
    A.openActionMenu(node, `<div class="property-list">${property('订单编号', order.orderNo)}</div><div class="guide-list">${claude}<div class="guide-item"><h3>更正与补偿</h3><div class="toolbar">${A.button('更正订单资料', 'commerce-order-edit', '', '', `data-id="${id}" ${order.cancelled ? 'disabled' : ''}`)}${notes}${A.button('补偿撤回最近更正', 'commerce-order-undo', '', 'return', `data-id="${id}" ${order.corrections?.length ? '' : 'disabled'}`)}</div></div><div class="guide-item"><h3>客户退款</h3><div class="toolbar">${A.button('登记客户实际退款', 'commerce-order-refund', '', '', `data-id="${id}" ${canRefundOrder(order) ? '' : 'disabled'}`)}</div></div>${apple}<div class="guide-item"><div class="section-title-row"><h3>业务撤单</h3>${A.titleInfo('业务撤单', '已有实付、实收、退款或任务时不能通过撤单抹账；不自动归还库存或苹果余额。', 'commerce-more-cancel')}</div><div class="toolbar">${A.button(order.cancelled ? '恢复业务订单' : '业务撤单', 'commerce-order-cancel', order.cancelled ? '' : 'danger', '', `data-id="${id}"`)}</div></div></div>`);
  }

  const notesFormId = 'commerce-order-notes-form';
  const notesBases = new WeakMap(), orderNoteFields = new WeakMap();
  function editOrderNotes(id, { review = false } = {}) {
    const order = orders.find(row => row.id === id);
    if (!independentOrderNotes(order)) return;
    const key = 'commerce-order-notes:' + id, draft = S.drafts.get(key) || {};
    const version = String(order.version || 0);
    const changed = review || (draft['commerce-version'] !== undefined && version !== draft['commerce-version']);
    const notice = changed ? '<p class="inline-notice warning" role="status">请核对当前备注和已保留的输入，再保存。</p>' +
      property('当前备注', order.notes || '未填写') : '';
    A.openDrawer('修改订单备注', order.orderNo, `<form id="${notesFormId}" data-commerce-draft="${key}" novalidate>
      ${input('version', version, 'type="hidden"')}${notice}
      ${field('备注', 'notes', `<textarea id="commerce-notes" name="commerce-notes" rows="3" maxlength="4096">${E(draft['commerce-notes'] ?? order.notes ?? '')}</textarea>`)}
      ${field('修改原因', 'correctionReason', input('correctionReason', draft['commerce-correctionReason'] || '', 'maxlength="300"'), true)}
      </form>`, A.button('取消', 'drawer-close') +
      `<button type="submit" form="${notesFormId}" class="button primary">保存备注</button>`, key);
    const form = document.getElementById(notesFormId);
    if (form) notesBases.set(form, { order: safeClone(order), version: localVersion });
  }

  async function saveOrderNotes(form, base = notesBases.get(form)) {
    if (saving || !base || !independentOrderNotes(base.order)) return;
    const raw = A.readForm(form), notes = value(raw, 'notes'), reason = value(raw, 'correctionReason');
    A.setError('commerce-correctionReason', reason && reason.length <= 300 ? '' : '请填写修改原因，最多 300 字', form);
    if (!reason || reason.length > 300 || notes.length > 4096) return;
    if (notes === (base.order.notes || '')) return A.notify('备注没有变化');
    const button = document.querySelector(`#drawer [form="${form.id}"]`);
    const actor = currentOperator().id, key = form.dataset.commerceDraft;
    const current = () => form.isConnected && currentOperator().id === actor && S.drawerContext === key;
    saveDrafts();
    saving = true;
    form.inert = true;
    try {
      await A.withActionFeedback(button, async () => {
        const timing = window.IDSiteTiming?.start('order-save');
        let result;
        try {
          result = await localData.saveOrderNotes(base.version, base.order, notes, reason, { measure: 'order-save', timing });
          timing?.finish();
        } catch (error) {
          error.diagnostic = timing?.finish(error);
          throw error;
        }
        if (currentOperator().id !== actor) return;
        acceptLocalCommerce(result);
        if (current()) {
          cleanClose(key);
          A.render();
          if (form.id === notesFormId) orderDetail(base.order.id);
          A.notify('备注已保存', { kind: 'success' });
        }
      }, { pending: '正在保存备注…' });
    } catch (error) {
      if (!current()) return;
      if (error.status === 409 && await loadLocalCommerce(true, true) && current() && form.id === notesFormId)
        editOrderNotes(base.order.id, { review: true });
      A.notify(error.message || '备注暂未保存，输入已保留', { kind: 'error', diagnostic: error.diagnostic });
    } finally {
      form.inert = false;
      saving = false;
    }
  }
  function canShortcutRenew(row) {
    return row.operation.status === 'active' && claudeProductForPlan(claudeOrderPlan(row.product, row.plan)) === row.product &&
      !orders.some(order => order.claudeRenewalId === row.id || order.proRenewalSourceId === row.id);
  }
  function claudeOrderOperations(row) {
    const id = E(row.id);
    const actions = !localData?.authRequired && canShortcutRenew(row)
      ? A.button('续费', 'commerce-order-renew', '', 'return', `data-id="${id}"`) : '';
    const states = row.operation.status === 'active'
      ? A.button('冻结', 'commerce-subscription-state', '', '', `data-id="${id}" data-status="frozen"`) +
        A.button('弃用', 'commerce-subscription-state', 'danger', '', `data-id="${id}" data-status="abandoned"`)
      : A.button('恢复使用', 'commerce-subscription-state', '', '', `data-id="${id}" data-status="active"`);
    return `<div class="guide-item"><h3>账号运营</h3><div class="toolbar">${actions}${states}</div></div>`;
  }
  function rentItemEditor(batchId, id) {
    const batch = rentBatches.find((row) => row.id === batchId),
      item = batch?.items.find((row) => row.id === id);
    if (!item || ['已发放', '已取消'].includes(item.status)) return;
    const key = `commerce-rent-payment:${id}`,
      draft = S.drafts.get(key) || {};
    A.openDrawer(
      '逐项登记租金发放',
      '',
      `<div class="property-list">${property('邮箱账号', item.email)}${property('发放对象', tenantLabel(item.tenantId))}${property('租赁期间', item.period)}</div><form id="commerce-rent-payment-form" data-commerce-draft="${key}" novalidate><input type="hidden" name="commerce-batchId" value="${E(batchId)}" /><input type="hidden" name="commerce-id" value="${E(id)}" /><input type="hidden" name="commerce-version" value="${E(draft['commerce-version'] ?? item.version)}" /><div class="commerce-field-grid">${field('发放结果', 'rent-status', select('rent-status', ['已发放', '发放失败', '待发放', '已取消'], draft['commerce-rent-status'] || '已发放'), true)}${field('记录时间', 'rent-at', input('rent-at', draft['commerce-rent-at'] ?? dateInput(now()), 'type="datetime-local"'), true)}${field('备注', 'rent-result-notes', `<textarea id="commerce-rent-result-notes" name="commerce-rent-result-notes" rows="2">${E(draft['commerce-rent-result-notes'] || '')}</textarea>`, true, '', 'commerce-span-all')}</div></form>`,
      A.button('取消', 'drawer-close') +
        '<button type="submit" form="commerce-rent-payment-form" class="button primary">保存发放记录</button>',
      key
    );
  }
  function saveRentPayment(form) {
    const raw = A.readForm(form),
      batch = rentBatches.find((row) => row.id === value(raw, 'batchId')),
      item = batch?.items.find((row) => row.id === value(raw, 'id'));
    if (!item) return;
    const result = value(raw, 'rent-status'),
      notes = value(raw, 'rent-result-notes'),
      at = value(raw, 'rent-at');
    A.setError('commerce-rent-result-notes', notes ? '' : '请填写本次发放记录备注');
    A.setError('commerce-rent-at', at ? '' : '请填写记录时间');
    if (!notes || !at || !['已发放', '发放失败', '待发放', '已取消'].includes(result)) return;
    const valid = () =>
      String(item.version) === value(raw, 'version') && !['已发放', '已取消'].includes(item.status);
    if (!valid()) {
      A.notify('发放状态已变化，请重新核对');
      return;
    }
    persistCommerce(
      '租金发放登记',
      () => {
        item.status = result;
        item.version++;
        item.notes = notes;
        item.paidAt = result === '已发放' ? at : '';
        item.payments.push({
          status: result,
          at,
          actor: currentOperator().name || '历史未记录',
          actorId: currentOperator().id,
          notes
        });
        log('租金发放登记', batch.id, `${item.email} · ${result} · ${notes}`);
      },
      () => {
        cleanClose(form.dataset.commerceDraft);
        A.render();
      }
    );
  }
  function addRechargeOrder(task) {
    if (localData) return { ok: false, message: '充值订单自动入库尚未接入' };
    if (!task || !task.id || !task.email || !task.plan)
      return { ok: false, message: '任务编号、充值账号和套餐不可缺少' };
    const plan = normalizedPlan(task.plan);
    if (!productPlans.GPT.includes(plan))
      return { ok: false, message: '此任务套餐不属于当前 GPT 订单范围，保留任务待核对' };
    const existing = orders.find((row) => row.taskId === String(task.id));
    const source = String(task.source || '比特管理员');
    const customerOwned =
      isExternal(source) ||
      task.isCustomerOwned === true ||
      ['客户自有', 'customer'].includes(task.accountSource);
    if (
      existing &&
      (existing.email.toLowerCase() !== String(task.email).toLowerCase() || existing.plan !== plan)
    )
      return { ok: false, message: '同一任务的账号或套餐与原单不一致，未新建重复订单' };
    const paidAmount = amountValid(String(task.paidAmount ?? ''), true)
      ? String(task.paidAmount ?? '')
      : '';
    if (existing) {
      if (task.cardId && existing.cardId && String(task.cardId) !== existing.cardId)
        return { ok: false, message: '同一任务银行卡稳定编号不一致，请单独核对' };
      const oldEvidence = mergeFinancialEvidence(existing);
      if (paidAmount !== '') existing.paidAmount = paidAmount;
      if (currencies.includes(task.paidCurrency)) existing.paidCurrency = task.paidCurrency;
      if (task.paidConfirmed === true) existing.paidConfirmed = true;
      if (task.evidenceId) existing.taskEvidenceId = String(task.evidenceId);
      if (task.cardId && !existing.cardId) {
        existing.cardId = String(task.cardId);
        const card = cards().find((row) => row.id === existing.cardId);
        if (card) existing.paymentId = card.last6;
        existing.issueFeeSnapshot = {
          cardId: existing.cardId,
          applied:
            task.includeIssueFee === true && !cardIssueRecorded(existing.cardId, existing.id),
          amountUsd: existing.costSettings.cardIssueUsd,
          at: now()
        };
      }
      existing.financialEvidence = mergeFinancialEvidence({
        ...existing,
        financialEvidence: oldEvidence
      });
      return {
        ok: true,
        orderId: existing.id,
        orderNo: existing.orderNo,
        order: safeClone(existing),
        reused: true
      };
    }
    const order = {
      ...orderDefault('GPT'),
      id: uid('commerce-order'),
      orderNo: orderNumber(),
      taskId: String(task.id),
      taskEvidenceId: String(task.evidenceId || ''),
      email: String(task.email).trim(),
      plan,
      source,
      accountSource: customerOwned ? '客户自有' : '库存',
      accountId: customerOwned ? '' : String(task.accountId || ''),
      businessType: customerOwned ? '续费' : '成品交付',
      customerId: customers.some((row) => row.id === task.customerId) ? task.customerId : '',
      paidAmount,
      paidCurrency: currencies.includes(task.paidCurrency) ? task.paidCurrency : 'PHP',
      paidConfirmed: task.paidConfirmed === true,
      paymentId: String(
        task.cardTail || cards().find((row) => row.id === task.cardId)?.last6 || ''
      ),
      cardId: String(task.cardId || ''),
      includeIssueFee: task.includeIssueFee === true,
      previousOrderId: '',
      claudeRenewalId: '',
      payment: '银行卡',
      saleAmount: '',
      receiptConfirmed: false,
      costConfirmed: false,
      start: dateInput(task.createdAt || now()),
      expiry: dateInput(
        task.expiry || A.addCalendarMonth(dateInput(task.createdAt || now()))
      ),
      version: 1,
      rates: safeClone(fxRates),
      costSettings: safeClone(costSettings),
      rateAt: '演示汇率 · 2026-11-03 09:00 UTC+8',
      createdAt: String(task.createdAt || now()),
      createdBy: '比特任务',
      refunds: [],
      corrections: [],
      cancelled: false,
      notes: '付款成功后生成的原单，客户和售价待补全；不重复领取库存。'
    };
    order.issueFeeSnapshot = issueFeeSnapshot(order);
    order.financialEvidence = mergeFinancialEvidence(order);
    order.cancellationEvents = [];
    order.compensations = [];
    orders.unshift(order);
    log('充值生成待补全订单', order.id, `${order.orderNo} · 来源任务 ${task.id}`);
    return {
      ok: true,
      orderId: order.id,
      orderNo: order.orderNo,
      order: safeClone(order),
      reused: false
    };
  }
  function updateCostSettings(next) {
    if (!next || !['CNY', 'MYR'].includes(next.currency ?? costSettings.currency))
      return { ok: false, message: '统计币种只能选择人民币 CNY 或马币 MYR' };
    const known = [
      'claudeBankFeeMyr',
      'claudeAccountCostMyr',
      'gmailCostCny',
      'appleCostCny',
      'microsoftCostCny',
      'appleDiscount',
      'cardIssueUsd',
      'cardPercent',
      'cardPerPaymentUsd',
      'taobaoFeePercent',
      'xianyuFeePercent'
    ];
    for (const key of known)
      if (next[key] !== undefined && !amountValid(String(next[key])))
        return { ok: false, message: '费用金额必须为非负十进制，最多四位小数' };
    const discount = String(next.appleDiscount ?? costSettings.appleDiscount),
      percent = String(next.cardPercent ?? costSettings.cardPercent),
      taobaoPercent = String(next.taobaoFeePercent ?? costSettings.taobaoFeePercent),
      xianyuPercent = String(next.xianyuFeePercent ?? costSettings.xianyuFeePercent);
    if (
      M.compare(discount, '0') <= 0 ||
      M.compare(discount, '1') > 0 ||
      M.compare(percent, '1') > 0 ||
      M.compare(taobaoPercent, '1') > 0 ||
      M.compare(xianyuPercent, '1') > 0
    )
      return { ok: false, message: '折扣需大于零且不超过一，手续费比例不超过一' };
    if (next.currency) costSettings.currency = next.currency;
    for (const key of known) if (next[key] !== undefined) costSettings[key] = String(next[key]);
    costSettings.version++;
    log(
      '更新费用规则',
      'commerce-cost-settings',
      `规则版本 V${costSettings.version}，历史订单快照不变`
    );
    return { ok: true, settings: safeClone(costSettings) };
  }
  function quickCreate(tenant, node) {
    const form = node.closest('#commerce-order-form');
    if (!form) return;
    saveDrafts();
    quickReturn = {
      tenant,
      target: node.dataset.target || 'tenantId',
      route: S.route,
      key: form.dataset.commerceDraft,
      main: !form.closest('#drawer'),
      orderId: form.elements['commerce-id']?.value || ''
    };
    contactForm(tenant, '', true);
  }
  function onClick(action, node) {
    const id = node.dataset.id;
    if (action === 'commerce-order-toolbar-more') { orderToolbarMenu(node); return true; }
    if (action === 'commerce-order-filter-menu') { orderFilterMenu(node); return true; }
    if (action === 'commerce-stat-apple-retry') {
      void A.withActionFeedback(node, refreshStatisticsAppleBalance, { pending: '正在读取 Apple 回款…' });
      return true;
    }
    if (action === 'commerce-loss-open') {
      const view = node.dataset.view;
      if (!A.canVisit(customerLossRoute) || !['scheduled', 'recent', 'review'].includes(view)) return true;
      S.viewDrafts.set(customerLossRoute, { ...S.viewDrafts.get(customerLossRoute), ...customerLossScope(view) });
      A.go(customerLossRoute);
      return true;
    }
    if (!action.startsWith('commerce-')) return false;
    if (pagedOrders() && node.closest('[data-page-region]') &&
        ['commerce-order-detail', 'commerce-order-edit', 'commerce-order-refund',
          'commerce-order-more', 'commerce-claude-historical-sale'].includes(action)) {
      void A.withActionFeedback(node, async () => {
        const route = S.route, actor = currentOperator().id, context = S.drawerContext;
        const seen = orderPage.view().result?.rows.find(row => row.id === id);
        const [commerceReady, inventoryReady] = await Promise.all([
          loadLocalCommerce(true, true),
          canManageOrders() ? A.modules.inventory?.refreshLocalInventory?.({ keepContent: true, silent: true }) : true,
          seen?.payment === '苹果内购' && (canManageOrders() || currentOperator().role === 'finance')
            ? A.modules.appleBalance?.ensureReady?.() : true
        ]);
        if (!node.isConnected || route !== S.route || actor !== currentOperator().id || context !== S.drawerContext) return;
        if (!commerceReady || (action !== 'commerce-order-detail' && inventoryReady === false)) return false;
        if (id && !orders.some(row => row.id === id)) {
          A.notify('订单已变化，请刷新后核对');
          void orderPage.read(true);
          return;
        }
        if (action === 'commerce-order-detail') orderDetail(id, node.dataset.tab);
        else if (action === 'commerce-order-edit') orderEditor(id);
        else if (action === 'commerce-order-refund') refundEditor(id);
        else if (action === 'commerce-order-more') moreOrder(id, node);
        else await openClaudeHistoricalSale(node);
      }, { pending: '正在读取原单…', failure: '订单资料暂时无法读取，请重试' });
      return true;
    }
    if (action === 'commerce-renewal-history-scope') {
      const { selected, region } = currentRenewalHistory();
      if (selected && region?.contains(node) && ['account', 'customer'].includes(node.dataset.scope)) {
        const view = renewalHistoryView(selected.order.id);
        view.scope = node.dataset.scope;
        view.page = 1;
        refreshRenewalHistory();
      }
      return true;
    }
    if (action === 'commerce-renewal-select' || action === 'commerce-renewal-back') {
      if (S.route !== renewalRoute) return true;
      const list = $('[data-renewal-scroll]');
      if (list && action === 'commerce-renewal-select') renewalListTop = list.scrollTop;
      if (action === 'commerce-renewal-select' && renewalWorkbenchRows().some(row => row.id === id)) {
        renewalSelected = id;
        renewalMobileDetail = true;
        workbenchResource = workbenchFailure = undefined;
        void loadWorkbenchResource(id);
      } else {
        renewalSelected = '';
        renewalMobileDetail = false;
      }
      A.render();
      const next = $('[data-renewal-scroll]');
      if (next) next.scrollTop = renewalListTop;
      if (renewalMobileDetail && window.matchMedia('(max-width: 760px)').matches)
        $('[data-action="commerce-renewal-back"]')?.focus();
      return true;
    }
    if (action === 'commerce-renewal-card-group') { openBankCardGroup(node.dataset); return true; }
    if (action === 'commerce-renewal-resource-refresh') {
      const preview = node.closest('[data-renewal-order-preview]');
      if (preview) void loadRenewalWorktableDetailCard(preview, true);
      else void A.withActionFeedback(node, () => loadWorkbenchResource(id), { pending: '正在读取用卡资料…' });
      return true;
    }
    if (action === 'commerce-renewal-suffix') { void openRenewalSuffix(node); return true; }
    if (action === 'commerce-renewal-suffix-review') { void reviewRenewalSuffix(node); return true; }
    if (action === 'commerce-renewal-contact') { void copyRenewalContact(node); return true; }
    if (action === 'commerce-renewal-card-copy' || action === 'commerce-renewal-bind') {
      void openRenewalCardAction(node, action === 'commerce-renewal-bind');
      return true;
    }
    if (action === 'commerce-renewal-apple') {
      void A.modules.appleBalance?.openSubscriptionFunding?.(node.dataset.appleId);
      return true;
    }
    if (action === 'commerce-order-amount-options') {
      openOrderAmountOptions(node);
      return true;
    }
    if (action === 'commerce-order-price-reference') {
      openOrderPriceReference(node.closest('#commerce-order-form'), node.dataset.kind);
      return true;
    }
    if (action === 'commerce-order-price-reference-retry') {
      const panel = node.closest('#commerce-order-price-reference-panel');
      if (panel && orderPriceReferenceReturn) void loadOrderPriceReference(panel, orderPriceReferenceReturn.view);
      return true;
    }
    if (action === 'commerce-order-start-shortcut') {
      const start = node.closest('#commerce-order-form')?.elements['commerce-start'];
      const minutes = Number(node.dataset.minutes);
      if (start && !start.readOnly && [15, 60, 120].includes(minutes)) {
        start.value = dateInput(new Date(Date.now() - minutes * 60_000).toISOString());
        A.setError('commerce-start', '');
        start.dispatchEvent(new Event('change', { bubbles: true }));
      }
      return true;
    }
    if (action === 'commerce-entry-refresh') {
      void refreshEntryRecords(node);
      return true;
    }
    if (action === 'commerce-order-prices-retry') {
      const form = node.closest('#commerce-order-form');
      if (form?.dataset.priceReferenceStatus === 'error') {
        node.closest('.title-help').querySelector('summary').focus({ preventScroll: true });
        refreshOrderAmountReferences(form, 'loading');
        void loadPrices(form);
      }
      return true;
    }
    if (action === 'commerce-payment-settings-tab') {
      if (paymentSettingsActive() && paymentSettingsTabs.some(([id]) => id === node.dataset.tab)) {
        saveDrafts();
        paymentSettingsView().tab = node.dataset.tab;
        A.render();
        $(`[data-action="commerce-payment-settings-tab"][data-tab="${node.dataset.tab}"]`)?.focus();
      }
      return true;
    }
    if (action === 'commerce-paid-settings-retry' || action === 'commerce-paid-settings-reload') {
      if (!paymentSettingsActive() || paymentSettingsLoad) return true;
      const reload = resetDraft => {
        currencySettingsRevision++;
        priceLoad = null;
        void loadPaymentSettings(resetDraft);
      };
      if (action === 'commerce-paid-settings-retry') reload();
      else {
        const form = $('#commerce-paid-prices-form');
        A.confirmAction('读取最新代付价格', '放弃当前产品和国家／地区未保存的草稿，重新读取设置。', () => {
          if (paymentSettingsActive() && form?.isConnected)
            reload({ key: form.dataset.commerceDraft, submitted: JSON.stringify(readCommerceDraft(form)) });
        });
      }
      return true;
    }
    if (action === 'commerce-paid-rates-retry') {
      if (paymentSettingsActive()) {
        paymentRatesStale = true;
        void loadPaymentRates();
      }
      return true;
    }
    if (action === 'commerce-renewal-card-open') {
      openRenewalCardDrawer(node.dataset.id);
      return true;
    }
    if (action === 'commerce-renewal-card-refresh') {
      void loadRenewalCardDetails(node.closest('#commerce-renewal-card-panel'));
      return true;
    }
    if (action === 'commerce-renewal-card-copy-account') {
      copyRenewalCardAccount(node);
      return true;
    }
    if (action === 'commerce-copy-subscription-card') {
      if (node.closest('#commerce-renewal-card-panel')) void copySubscriptionBankCard(node.dataset.id, node);
      else if (S.route === subscriptionCardsRoute || S.route === renewalRoute) void openRenewalCardAction(node);
      else void copySubscriptionBankCard(node.dataset.id, node);
      return true;
    }
    if (action === 'commerce-subscription-card-refresh') {
      loadSubscriptionCardEstimates(true);
      return true;
    }
    if (action === 'commerce-subscription-card-tab') {
      if (!['groups', 'orders', 'dead', 'unlocking', 'frozen'].includes(node.dataset.tab)) return true;
      subscriptionCardTab = node.dataset.tab;
      S.page = 1;
      A.render();
      $(`[data-action="commerce-subscription-card-tab"][data-tab="${subscriptionCardTab}"]`)?.focus({ preventScroll: true });
      return true;
    }
    if (action === 'commerce-card-accounts') {
      void showBankCardAccounts(node);
      return true;
    }
    if (action === 'commerce-card-freeze-open') {
      openBankCardFreeze(node.dataset.id);
      return true;
    }
    if (action === 'commerce-card-freeze-save' || action === 'commerce-card-freeze-retry') {
      void saveBankCardFreeze(node, action === 'commerce-card-freeze-retry');
      return true;
    }
    if (action === 'commerce-order-replace-card') {
      const form = node.closest('#commerce-order-form');
      if (form) focusReplacementCard(form);
      return true;
    }
    if (action === 'commerce-card-health-open') { void editCardHealth(node); return true; }
    if (action === 'commerce-subscription-card-edit') {
      editSubscriptionCard(node.dataset.id, node);
      return true;
    }
    if (action === 'commerce-subscription-card-detail') {
      showSubscriptionCardHistory(node.dataset.id);
      return true;
    }
    if (action === 'commerce-subscription-card-type') {
      const row = subscriptionCardRows().find(item => item.order.id === node.dataset.id);
      if (row) void openBankCardTypeAssignment(row.cardId, { onClose: () => A.render() });
      return true;
    }
    if (action === 'commerce-card-type-edit') {
      void openBankCardTypeEditor(node.dataset.id);
      return true;
    }
    if (action === 'commerce-card-type-add') { void openBankCardTypeEditor(); return true; }
    if (action === 'commerce-card-type-settings-refresh') {
      if (paymentSettingsActive() && paymentSettingsView().tab === 'card-types') void loadBankCardTypeSettings(true);
      return true;
    }
    if (action === 'commerce-card-type-remove') { removeBankCardType(node.dataset.id); return true; }
    if (action === 'commerce-card-type-assign') { void openBankCardTypeAssignment(node.dataset.id); return true; }
    if (action === 'commerce-card-type-reload') { void openBankCardTypeEditor(node.dataset.id, true); return true; }
    if (action === 'commerce-card-type-assignment-reload') {
      void openBankCardTypeAssignment(node.dataset.id, { onClose: bankCardTypeReturn?.onClose, refreshVersion: true });
      return true;
    }
    if (action === 'commerce-supplier-settings') {
      captureOrderSettingsReturn();
      paymentSettingsView().tab = 'suppliers';
      A.go(paymentSettingsRoute);
      return true;
    }
    if (action === 'commerce-supplier-add') { openSupplierEditor(); return true; }
    if (action === 'commerce-supplier-edit') { openSupplierEditor(node.dataset.id); return true; }
    if (action === 'commerce-supplier-settings-refresh') {
      if (paymentSettingsActive() && paymentSettingsView().tab === 'suppliers') void loadPaymentSettings();
      return true;
    }
    if (action === 'commerce-supplier-toggle') {
      const id = node.dataset.id;
      const all = Array.isArray(currencySettings?.suppliers) ? currencySettings.suppliers : [];
      const existing = all.find(item => item.id === id);
      if (!existing) return true;
      const next = all.map(item => item.id === id ? { ...item, active: item.active === false } : item);
      void A.withActionFeedback(node, () => saveSuppliersList(next, existing.active === false ? '已启用供应商' : '已停用供应商'),
        { pending: '正在保存…', failure: '保存失败，请重试' });
      return true;
    }
    if (action === 'commerce-tenant-more') {
      if (canManageOrders()) {
        const tenant = tenants.find(row => row.id === node.dataset.id);
        if (tenant) A.openActionMenu(node, A.button('转交归属', 'commerce-tenant-owner-transfer', '', '', `data-id="${E(tenant.id)}"`) +
          A.button(tenant.active ? '停用' : '恢复', 'commerce-contact-disable', '', '', `data-id="${E(tenant.id)}" data-kind="tenant"`));
      }
      return true;
    }
    if (action === 'commerce-tenant-owner-transfer' || action === 'commerce-tenant-owner-reload') {
      if (canManageOrders()) void openTenantOwnerTransfer(node.dataset.id, action.endsWith('-reload'));
      return true;
    }
    if (action === 'commerce-order-owner-refresh') {
      if (canManageOrders()) void A.withActionFeedback(node,
        () => loadOrderOwners(node.closest('form'), true),
        { pending: '正在刷新归属人…', success: '归属人列表已刷新', failure: '人员读取失败，请重试' });
      return true;
    }
    if (action === 'commerce-picker-select') {
      const picker = node.closest('.commerce-search-picker');
      const select = picker.querySelector('select');
      if (select.disabled || ![...select.options].some(option => option.value === node.dataset.value && !option.disabled)) return true;
      select.value = node.dataset.value;
      const email = picker.querySelector('#commerce-email');
      const directEmail = email && !personalProduct(select.form?.elements['commerce-product']?.value);
      const stock = directEmail && select.form.elements['commerce-businessType'].value === '成品交付';
      if (directEmail) {
        email.value = select.value;
        const history = select.form.elements['order-customer-history-email'];
        if (history && !stock) history.value = select.value;
      }
      filterPicker(picker.querySelector('[data-commerce-picker]'));
      picker.querySelector('.commerce-picker-popover').hidePopover();
      (email && !email.hidden ? email : picker.querySelector('.commerce-picker-trigger')).focus({ preventScroll: true });
      (directEmail && !stock ? email : select).dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }
    if (!canManageOrders() && /^commerce-(?:new-product-order|order-(?:edit|refund|more|renew|pending|auto-fx|fx|fee-correction|card-backfill)|subscription-state|rent-|tenant-card)/.test(action)) return true;
    if (action === 'commerce-order-card-retry') {
      const form = node.closest('#commerce-order-form');
      if (form) void A.withActionFeedback(node, () => loadOrderCards(form, true),
        { pending: '正在刷新银行卡…', success: '银行卡列表已刷新', failure: '银行卡读取失败，请重试' });
      return true;
    }
    if (action === 'commerce-tenant-cards') {
      void openTenantCards(node.dataset.id);
      return true;
    }
    if (action === 'commerce-tenant-card-locate') {
      void locateTenantCard({ tenantId: node.dataset.tenant, cardId: node.dataset.card, orderId: node.dataset.order });
      return true;
    }
    if (action === 'commerce-tenant-card-reveal' || action === 'commerce-tenant-card-copy') {
      const form = node.closest('#commerce-order-form');
      if (form) {
        if (action.endsWith('copy')) void useTenantCard(form, 'copy');
        else void A.withActionFeedback(node, () => useTenantCard(form, 'reveal'),
          { pending: '正在读取银行卡…', success: '完整银行卡号已显示', failure: '银行卡未读取，请检查所选资料' });
      }
      return true;
    }
    if (action === 'commerce-tenant-card-deactivate') {
      A.confirmAction('停用租户银行卡', '停用后停止用于新单，历史订单仍可核对。', () => {
        void changeTenantCard(null, node.dataset.tenant, node.dataset.id);
      });
      return true;
    }
    if (action === 'commerce-currency-settings') { void openCurrencySettings(node.dataset.product); return true; }
    if (action === 'commerce-currency-reload') {
      if (canManageOrders()) A.confirmAction('读取最新币种', '替换当前币种设置草稿，订单输入会保留。', () => {
        void openCurrencySettings(node.dataset.product, true);
      });
      return true;
    }
    if (action === 'commerce-price-settings') {
      saveDrafts();
      void openPrices(node.dataset.product);
      return true;
    }
    if (action === 'commerce-price-type') {
      const form = $('#drawer[open] #commerce-prices-form');
      if (form) {
        selectSalePriceGroup(form, node.dataset.tab);
        saveDrafts();
      }
      return true;
    }
    if (action === 'commerce-local-retry') {
      void A.withActionFeedback(node, () => {
        const reading = loadLocalCommerce(true);
        A.render();
        return reading;
      },
        { pending: '正在读取业务资料…', success: '业务资料已重新读取', failure: '业务资料读取失败，请重试' });
      return true;
    }
    if (action === 'commerce-sync-orders-refresh') {
      void A.withActionFeedback(node, async () => {
        const ready = pagedOrders() ? await refreshAfterOrderSync() : await loadLocalCommerce(true, true);
        if (S.route === 'orders/gpt') A.render();
        return ready;
      }, { pending: '正在读取订单…', success: '订单已刷新', failure: '订单暂时无法读取，请重试' });
      return true;
    }
    if (action === 'commerce-renewal-tab' || action === 'commerce-loss-tab') {
      if (action === 'commerce-renewal-tab') {
        moduleState.renewalTab = node.dataset.tab;
        renewalSelected = '';
        renewalMobileDetail = false;
      }
      else S.status = node.dataset.tab;
      S.page = 1;
      A.render();
      return true;
    }
    if (action === 'commerce-renewal-settings') {
      if (canManageOrders()) {
        if (!localData || localPhase === 'ready') openRenewalSettings();
        else {
          const current = currentRenewalAction(node);
          void A.withActionFeedback(node, async () => {
            if (!await loadLocalCommerce(true)) return false;
            if (current()) openRenewalSettings();
          }, { pending: '正在读取提醒设置…', failure: '暂时无法读取提醒设置，请重试' });
        }
      }
      return true;
    }
    if (action === 'commerce-tenant-renewal-settings') {
      if (S.route === tenantRoute && canManageOrders()) openRenewalSettings(true);
      return true;
    }
    if (action === 'commerce-tenant-renewal-detail') {
      if (S.route === tenantRoute) openTenantRenewal(id);
      return true;
    }
    if (action === 'commerce-tenant-renewal-handle') {
      markTenantRenewalHandled(node);
      return true;
    }
    if (action === 'commerce-tenant-renewal-filter-open') {
      if (S.route === tenantRoute) {
        Object.assign(tenantView(), { tab: 'pending', tenantId: id });
        S.page = 1;
        A.render();
      }
      return true;
    }
    if (action === 'commerce-renewal-open' || action === 'commerce-renewal-record') {
      if (localData?.authRequired && (action !== 'commerce-renewal-record' ||
          S.route !== renewalHome)) return true;
      if (node.hasAttribute('data-renewal-card-renew')) {
        const panel = $('#commerce-renewal-card-panel');
        if (!node.isConnected || !renewalCardDrawerCurrent(panel) || !completedRenewalReminder(id)) return true;
        if (!localData?.authRequired && (!renewalCardActionCurrent(panel, node) ||
            renewalCardDrawers.get(panel)?.details?.order?.account?.canRenew === false)) return true;
      }
      if (id && canManageOrders()) openRenewalEntry(id);
      return true;
    }
    if (action === 'commerce-loss-history') {
      showCustomerLossHistory(id);
      return true;
    }
    if (action === 'commerce-loss-refresh') {
      refreshCustomerRetention(node);
      return true;
    }
    if (action === 'commerce-renewal-refuse' || action === 'commerce-renewal-restore') {
      changeRenewalDecision(id, action === 'commerce-renewal-restore');
      return true;
    }
    if (action === 'commerce-bank-return') {
      bankReturnEditor(id);
      return true;
    }
    if (action === 'commerce-go') {
      A.go(node.dataset.route);
      return true;
    }
    if (action === 'commerce-contact-entry-tab') {
      A.go(node.dataset.tab === 'tenant' ? 'customers/new/tenant' : 'customers/new');
      return true;
    }
    if (action === 'commerce-initial-card-add' || action === 'commerce-initial-card-remove') {
      const form = document.getElementById('commerce-contact-form');
      if (!form) return true;
      const raw = A.readForm(form);
      if (value(raw, 'kind') !== 'tenant' || value(raw, 'id')) return true;
      const count = Number(raw['commerce-initial-card-count'] || 0);
      if (!Number.isInteger(count) || count < 0 || count > 99) return true;
      const cards = Array.from({ length: count }, (_, i) => ({ number: raw[`commerce-initial-card-${i}-number`] || '', label: raw[`commerce-initial-card-${i}-label`] || '' }));
      if (action === 'commerce-initial-card-add') {
        if (count >= 99) { A.notify('每位租户最多登记 99 张银行卡'); return true; }
        cards.push({ number: '', label: '' });
      } else {
        const index = Number(node.dataset.index);
        if (!Number.isInteger(index) || index < 0 || index >= count) return true;
        cards.splice(index, 1);
      }
      for (const name of Object.keys(raw)) if (name.startsWith('commerce-initial-card-')) delete raw[name];
      raw['commerce-initial-card-count'] = String(cards.length);
      cards.forEach((card, i) => {
        raw[`commerce-initial-card-${i}-label`] = card.label;
        raw[`commerce-initial-card-${i}-number`] = card.number;
      });
      const key = form.dataset.commerceDraft, standalone = !form.closest('dialog');
      form.removeAttribute('data-commerce-draft');
      S.drafts.set(key, raw);
      if (standalone) A.render();
      else contactForm(true, '', value(raw, 'quick') === 'yes');
      const updated = document.getElementById('commerce-contact-form');
      for (const input of updated?.querySelectorAll('[data-tenant-card-input]') || []) queueTenantCardLookup(input);
      return true;
    }
    if (action === 'commerce-contact-add') {
      contactForm(node.dataset.kind === 'tenant');
      return true;
    }
    if (action === 'commerce-contact-reload') {
      reloadContactEditor(node.closest('form'));
      return true;
    }
    if (action === 'commerce-contact-edit') {
      contactForm(node.dataset.kind === 'tenant', id);
      return true;
    }
    if (action === 'commerce-contact-detail') {
      contactDetail(id, node.dataset.kind === 'tenant');
      return true;
    }
    if (action === 'commerce-contact-orders' || action === 'commerce-contact-services') {
      contactRecords(id, node.dataset.kind === 'tenant', action === 'commerce-contact-services');
      return true;
    }
    if (action === 'commerce-contact-tab') {
      if (S.route === tenantRoute) tenantView().tab = node.dataset.tab;
      else moduleState.customerMode = node.dataset.tab;
      S.page = 1;
      A.render();
      return true;
    }
    if (action === 'commerce-contact-disable') {
      const data = node.dataset.kind === 'tenant' ? tenants : customers,
        row = data.find((entry) => entry.id === id);
      if (!row) return true;
      const expectedVersion = row.version,
        operator = currentOperator();
      if (!operator.id || !operator.name) {
        A.notify('当前登录身份不可用');
        return true;
      }
      A.confirmAction(
        row.active ? '停用资料' : '恢复资料',
        `${row.name}：仅改变后续选择可用性，历史订单与付租记录保持。`,
        () => {
          if (row.version !== expectedVersion || currentOperator().id !== operator.id) {
            A.notify('资料版本或登录身份已变化，请重新核对');
            return;
          }
          persistCommerce(
            row.active ? '停用资料' : '恢复资料',
            () => {
              row.active = !row.active;
              row.updatedById = operator.id;
              row.updatedBy = operator.name;
              row.updatedAt = now();
              row.version++;
              log(row.active ? '恢复资料' : '停用资料', row.id, row.name);
            },
            A.render
          );
        }
      );
      return true;
    }
    if (action === 'commerce-order-customer-suggestion') {
      chooseOrderCustomerSuggestion(node);
      return true;
    }
    if (['commerce-order-customer-choose', 'commerce-order-customer-choose-update', 'commerce-order-customer-new',
      'commerce-order-customer-reselect', 'commerce-order-customer-continue', 'commerce-order-customer-update',
      'commerce-order-customer-cancel-update'].includes(action)) {
      const form = node.closest('#commerce-order-form');
      const lookup = readOrderCustomerLookup(form);
      if (!lookup) return true;
      const { selection, customer, profile, match, entered } = lookup;
      if (action === 'commerce-order-customer-continue') {
        focusOrderCustomerField(form, node.dataset.key);
      } else if (action === 'commerce-order-customer-choose') {
        const candidate = customers.find(row => row.id === id && row.active !== false);
        if (candidate && ['matched', 'review'].includes(match.kind) && match.ids.includes(id)) {
          useOrderCustomer(form, candidate, node.closest('.order-customer-candidate')?.querySelector('[data-key]')?.dataset.key || 'name');
          $('.order-customer-status-title', form)?.focus({ preventScroll: true });
        }
      } else if (action === 'commerce-order-customer-choose-update') {
        const candidate = customers.find(row => row.id === id && row.active !== false);
        if (candidate && ['matched', 'review'].includes(match.kind) && match.ids.includes(id)) {
          const key = node.closest('.order-customer-candidate')?.querySelector('[data-key]')?.dataset.key || 'name';
          setOrderCustomerSelection(form, { id: candidate.id, previous: entered, key, version: candidate.version ?? 0, editing: true }, entered);
          $('.order-customer-status-title', form)?.focus({ preventScroll: true });
        }
      } else if (action === 'commerce-order-customer-update' && (customer || lookup.staleEdit)) {
        const target = customer || profile;
        const previous = selection?.previous || entered;
        const changes = lookup.staleEdit ? entered : selection?.fromSearch ? {} : orderCustomerChanges(target, previous);
        setOrderCustomerSelection(form, { ...selection, id: target.id, previous, version: target.version ?? 0, editing: true }, changes);
        focusOrderCustomerField(form, Object.keys(changes)[0] || 'name');
      } else if (action === 'commerce-order-customer-cancel-update' && profile && selection?.editing) {
        setOrderCustomerSelection(form, { ...selection, editing: false }, {});
        $('.order-customer-status-title', form)?.focus({ preventScroll: true });
      } else if (action === 'commerce-order-customer-reselect') {
        const previous = selection?.previous || (lookup.choice === 'new' ? entered : {});
        setOrderCustomerSelection(form, null, previous);
        if (readOrderCustomerLookup(form)?.customer) setOrderCustomerSelection(form, null, {});
        focusOrderCustomerField(form, selection?.key || 'name');
      } else if (action === 'commerce-order-customer-new' && lookup.canSeparate) {
        form.elements['order-customer-choice'].value = 'new';
        updateOrderCustomerLookup(form, { editing: true });
        saveDrafts();
        focusOrderCustomerField(form, 'name');
      }
      return true;
    }
    if (action === 'commerce-quick-customer' || action === 'commerce-quick-tenant') {
      quickCreate(action.endsWith('tenant'), node);
      return true;
    }
    if (action === 'commerce-reload-renewal') {
      const source = workbenchOrderSource(S.route);
      if (source) S.drafts.delete('commerce-order:workbench:' + source.order.id);
      A.render();
      return true;
    }
    if (action === 'commerce-retry-customer-prefill') {
      customerPrefillRead = undefined;
      A.render();
      return true;
    }
    if (action === 'commerce-new-product-order') {
      const product = node.dataset.product;
      const key = entryDraft(product);
      if (product !== 'Claude' && !S.drafts.has(key)) S.drafts.set(key, {
        'commerce-product': product,
        'commerce-plan': productPlans[product][0]
      });
      A.go(entryRoute(product));
      return true;
    }
    if (action === 'commerce-use-historical-apple') {
      const form = $('#commerce-order-form');
      if (!form) return true;
      const email = form.querySelector('#commerce-email').value.trim().toLowerCase();
      const history = orders
        .filter((row) => row.payment === '苹果内购' && row.email.toLowerCase() === email)
        .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
      const wallet = history
        .map(
          (row) =>
            A.modules.appleBalance?.get?.(row.appleIdId) ||
            appleAccounts().find(
              (item) => item.email.toLowerCase() === String(row.paymentId).toLowerCase()
            )
        )
        .find(
          (candidate) =>
            candidate &&
            (!localData || (candidate.status === '正常' && candidate.health === 'normal'))
        );
      if (!wallet) {
        A.notify('本邮箱暂无已记录的苹果 ID，请自行选择正确 ID；无需关联原订单。');
        return true;
      }
      form.querySelector('#commerce-appleIdId').value = wallet.id;
      saveDrafts();
      A.notify(`已选择历史使用 ID：${wallet.email}`);
      return true;
    }
    if (action === 'commerce-apple-refund') {
      const apple = A.modules.appleBalance;
      if (localData && !apple?.ready?.()) {
        const route = S.route,
          drawerContext = S.drawerContext;
        void Promise.resolve(apple?.ensureReady?.()).then((ok) => {
          if (ok && S.route === route && S.drawerContext === drawerContext)
            apple.openOrderRefund(id);
          else if (!ok) A.notify('未能读取苹果 ID 回款记录，请重试');
        });
      } else apple?.openOrderRefund?.(id);
      return true;
    }
    if (action === 'commerce-order-fx-detail') {
      orderDetail(id, 'costs');
      return true;
    }
    if (action === 'commerce-order-auto-fx') {
      void freezeAutomaticSnapshot(id, node);
      return true;
    }
    if (action === 'commerce-order-fx') {
      openFxSnapshot(id);
      return true;
    }
    if (action === 'commerce-order-fee-correction') {
      void openHistoricalFeeCorrection(id);
      return true;
    }
    if (action === 'commerce-order-card-backfill') {
      void openHistoricalCardBackfill(id);
      return true;
    }
    if (action === 'commerce-order-detail') {
      orderDetail(id, node.dataset.tab);
      return true;
    }
    if (action === 'commerce-order-detail-tab') {
      if (S.route.startsWith('orders/detail/')) {
        moduleState.detailTab = node.dataset.tab;
        A.render();
      } else orderDetail(id, node.dataset.tab);
      return true;
    }
    if (action === 'commerce-order-complete') {
      const source = pagedOrders() && node.closest('[data-page-region]') ? orderPage.view().result?.rows : orders;
      if (source?.some(row => row.id === id && automaticGptOrder(row) && !row.cancelled && !row.draft))
        A.modules.orderCompletion?.open(id);
      return true;
    }
    if (action === 'commerce-order-edit') {
      orderEditor(id);
      return true;
    }
    if (action === 'commerce-order-notes') {
      editOrderNotes(id);
      return true;
    }
    if (action === 'commerce-order-apple-payment') {
      openApplePaymentEntry(id);
      return true;
    }
    if (action === 'commerce-order-fill-details') {
      manualOrderDetailsEditor(id);
      return true;
    }
    if (action === 'commerce-renewal-expiry') {
      openRenewalExpiry(id);
      return true;
    }
    if (action === 'commerce-order-refund') {
      refundEditor(id);
      return true;
    }
    if (action === 'commerce-order-more') {
      moreOrder(id, node);
      return true;
    }
    if (action === 'commerce-order-renew') {
      if (localData?.authRequired) return true;
      const order = currentSubscriptions().find(row => row.id === id);
      if (!order || !canShortcutRenew(order)) {
        A.notify('当前订单不可快捷续费，请核对最新订单。');
        return true;
      }
      openRenewalEntry(id);
      return true;
    }
    if (action === 'commerce-order-tab') {
      setOrderListTab(orderListProducts[S.route], node.dataset.tab);
      S.page = 1;
      A.render();
      return true;
    }
    if (action === 'commerce-claude-historical-sale') {
      if (localData?.claudeHistoricalSaleAccounts && canManageOrders()) void openClaudeHistoricalSale(node);
      return true;
    }
    if (action === 'commerce-order-undo') {
      reversalEditor(id, 'undo');
      return true;
    }
    if (action === 'commerce-order-cancel') {
      const order = orders.find((row) => row.id === id);
      if (order) reversalEditor(id, order.cancelled ? 'restore' : 'cancel');
      return true;
    }
    if (action === 'commerce-subscription-state') {
      const row = currentSubscriptions().find((order) => order.id === id);
      if (!row) return true;
      const label = { active: '恢复使用', frozen: '冻结', abandoned: '弃用' }[node.dataset.status];
      A.confirmAction(
        `确认${label}`,
        `${row.email}：保留订单、金额与历史，${label}不自动退款或更改外部订阅。`,
        () => {
          const current = currentSubscriptions().find(order => order.id === id);
          if (!current || current.operation.status !== row.operation.status) {
            A.notify('账号运营状态已变化，请重新核对');
            return;
          }
          persistCommerce(
            label,
            () => {
              operating.set(row.email.toLowerCase(), {
                status: node.dataset.status,
                at: now(),
                reason: label
              });
              log(label, row.id, row.email);
            },
            () => {
              cleanClose();
              A.render();
            }
          );
        }
      );
      return true;
    }
    if (action === 'commerce-rent-detail') {
      A.go(`${claudeRentalsRoute}/${encodeURIComponent(id)}`);
      return true;
    }
    if (action === 'commerce-rent-copy') {
      const batch = rentBatches.find((row) => row.id === id);
      if (batch)
        A.copyText(
          `${batch.id}\n发放对象\t账号\t期间\t状态\n${batch.items.map((item) => `${tenantLabel(item.tenantId)}\t${item.email}\t${item.period}\t${item.status}`).join('\n')}`
        );
      return true;
    }
    if (action === 'commerce-rent-item') {
      rentItemEditor(node.dataset.batch, id);
      return true;
    }
    if (action === 'commerce-rent-item-log') {
      const batch = rentBatches.find((row) => row.id === node.dataset.batch),
        item = batch?.items.find((row) => row.id === id);
      if (item)
        A.openDrawer(
          '逐项付租记录',
          '',
          `<div class="property-list">${property('邮箱账号', item.email)}${property('发放对象', tenantLabel(item.tenantId))}${property('租赁期间', item.period)}${property('发放时间', item.paidAt)}${property('状态', item.status)}${property('备注', item.notes)}</div>${
            item.payments.length
              ? A.table(
                  [
                    { id: 'status', label: '发放状态' },
                    { id: 'at', label: '时间' },
                    { id: 'actor', label: '登记人' },
                    { id: 'notes', label: '备注', long: true }
                  ],
                  item.payments.map((row, index) => ({ ...row, id: String(index) })),
                  '',
                  'commerce-rent-payments'
                )
              : A.empty('暂无发放记录', '待发放和发放失败不记为已经发放。')
          }`,
          A.button('关闭', 'drawer-close')
        );
      return true;
    }
    if (action === 'commerce-stats-tab') {
      moduleState.statsTab = node.dataset.tab;
      moduleState.statsSource = null;
      S.query = '';
      S.page = 1;
      A.render();
      return true;
    }
    if (action === 'commerce-expense-refresh') {
      void loadExpenseReceipts();
      renderExpenseChanges();
      return true;
    }
    if (action === 'commerce-expense-review') {
      reviewExpenseReceipt(node);
      return true;
    }
    if (['commerce-expense-record', 'commerce-expense-void', 'commerce-expense-account'].includes(action)) {
      openExpenseReceipt(node.dataset.id, action.slice('commerce-expense-'.length));
      return true;
    }
    if (action === 'commerce-stat-source') {
      moduleState.statsSource = { type: node.dataset.statSource, key: node.dataset.value,
        channel: node.dataset.channel, basis: node.dataset.basis };
      moduleState.statsTab = 'details';
      S.query = '';
      S.page = 1;
      A.render();
      return true;
    }
    if (action === 'commerce-stat-expand') {
      const group = node.dataset.group;
      moduleState.statsExpanded = moduleState.statsExpanded === group ? '' : group;
      A.render();
      $(`[data-action="commerce-stat-expand"][data-group="${CSS.escape(group)}"]`)?.focus({ preventScroll: true });
      return true;
    }
    if (action === 'commerce-stat-reset' || action === 'commerce-stat-clear-source') {
      if (action === 'commerce-stat-reset') {
        moduleState.statsFilters = {};
        moduleState.statsExpanded = '';
      }
      moduleState.statsSource = null;
      S.query = '';
      S.page = 1;
      A.render();
      return true;
    }
    return false;
  }
  function onSubmit(form) {
    if (form.id === notesFormId) { void saveOrderNotes(form); return true; }
    if (['commerce-renewal-suffix-form', 'commerce-renewal-bind-form'].includes(form.id)) {
      void saveRenewalForm(form);
      return true;
    }
    if (form.id === 'commerce-expense-form') { void saveExpenseReceipt(form); return true; }
    if (form.id === 'commerce-claude-historical-sale-form') { void saveClaudeHistoricalSale(form); return true; }
    if (form.id === 'commerce-card-health-form') { saveCardHealth(form); return true; }
    if (form.id === 'commerce-card-freeze-form') {
      const button = $('[data-action="commerce-card-freeze-save"]:not(:disabled)', form.closest('dialog'));
      if (button) void saveBankCardFreeze(button);
      return true;
    }
    if (form.id === 'commerce-paid-prices-form') { void savePaidPrices(form); return true; }
    if (['commerce-card-type-form', 'commerce-card-type-assignment-form'].includes(form.id)) {
      void saveBankCardType(form);
      return true;
    }
    if (form.id === 'commerce-supplier-form') {
      const raw = A.readForm(form), id = value(raw, 'supplier-id'), name = value(raw, 'supplier-name');
      if (!name || name.length > 60 || /[\r\n]/.test(name)) {
        A.setError('commerce-supplier-name', '请输入 1 至 60 字的供应商名称', form);
        return true;
      }
      const all = Array.isArray(currencySettings?.suppliers) ? currencySettings.suppliers : [];
      if (all.some(item => item.id !== id && item.name.toLowerCase() === name.toLowerCase())) {
        A.setError('commerce-supplier-name', '供应商名称已存在', form);
        return true;
      }
      const next = id
        ? all.map(item => item.id === id ? { ...item, name } : item)
        : [...all, { id: uid('SUP'), name, active: true }];
      void A.withActionFeedback($('[type="submit"]', form) || form, async () => {
        await saveSuppliersList(next, id ? '供应商已修改' : '供应商已添加');
        S.drafts.delete(form.dataset.commerceDraft);
        $('#drawer')?.close();
      }, { pending: '正在保存…', failure: '保存失败，请重试' });
      return true;
    }
    if (form.id === 'commerce-tenant-owner-form') { void saveTenantOwnerTransfer(form); return true; }
    if (form.id === 'commerce-renewal-settings' || form.id === 'commerce-tenant-renewal-settings') {
      saveRenewalSettings(form);
      return true;
    }
    if (form.id === 'commerce-fx-form') {
      saveFxSnapshot(form);
      return true;
    }
    if (form.id === 'commerce-fee-correction-form') {
      saveHistoricalFeeCorrection(form);
      return true;
    }
    if (form.id === 'commerce-card-backfill-form') {
      saveHistoricalCardBackfill(form);
      return true;
    }
    if (form.id === 'commerce-reversal-form') {
      saveReversal(form);
      return true;
    }
    if (form.id === 'commerce-currencies-form') { void saveCurrencySettings(form); return true; }
    if (form.id === 'commerce-contact-form') {
      saveContact(form);
      return true;
    }
    if (form.id === 'commerce-order-form') {
      saveOrder(form);
      return true;
    }
    if (form.id === 'commerce-order-completion-form') {
      void saveManualOrderDetails(form);
      return true;
    }
    if (form.id === 'commerce-apple-payment-form') {
      void saveApplePaymentEntry(form);
      return true;
    }
    if (form.id === 'commerce-renewal-expiry-form') {
      void saveRenewalExpiry(form);
      return true;
    }
    if (form.id === 'commerce-refund-form') {
      saveRefund(form);
      return true;
    }
    if (form.id === 'commerce-bank-return-form') {
      saveBankReturn(form);
      return true;
    }
    if (form.id === 'commerce-tenant-cards-form') {
      void changeTenantCard(form, form.elements['tenant-id'].value);
      return true;
    }
    if (form.id === 'commerce-prices-form') {
      void savePrices(form);
      return true;
    }
    if (form.id === 'commerce-rent-payment-form') {
      saveRentPayment(form);
      return true;
    }
    return false;
  }
  const emailCostRule = {
    google: 'gmailCostCny', '谷歌邮箱': 'gmailCostCny',
    apple: 'appleCostCny', relay: 'appleCostCny', '苹果邮箱': 'appleCostCny', '苹果隐藏邮箱': 'appleCostCny',
    microsoft: 'microsoftCostCny', '微软邮箱': 'microsoftCostCny'
  };
  const orderValueObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(entries => {
    // Adding a readout can resize the form. Defer it until after observer delivery.
    window.requestAnimationFrame(() => {
      for (const { target } of entries) {
        if (target.isConnected) updateOrderValueReadout(target);
        else orderValueObserver.unobserve(target);
      }
    });
  }) : null;
  let orderValueMeasure;
  function updateOrderValueReadout(control) {
    const fieldControl = control.closest('.field-control');
    const current = fieldControl?.querySelector('.order-value-readout');
    let value = '';
    if (control.clientWidth && control.tagName === 'SELECT') {
      const label = control.selectedOptions[0]?.textContent || '';
      const style = getComputedStyle(control);
      orderValueMeasure ??= document.createElement('canvas').getContext('2d');
      orderValueMeasure.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      orderValueMeasure.letterSpacing = style.letterSpacing === 'normal' ? '0px' : style.letterSpacing;
      // The custom select arrow is drawn inside the right padding.
      const reserved = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
      if (orderValueMeasure.measureText(label).width > control.clientWidth - reserved)
        value = label;
    } else if (control.clientWidth && control.scrollWidth > control.clientWidth + 1) {
      value = control.value;
    }
    if (!value || !fieldControl) {
      current?.remove();
      return;
    }
    const readout = current || document.createElement('p');
    if (readout.textContent !== value) readout.textContent = value;
    if (!current) {
      readout.className = 'footnote order-value-readout';
      readout.setAttribute('aria-hidden', 'true');
      fieldControl.querySelector('.field-error').before(readout);
    }
  }
  const stockForms = new WeakSet();
  function updateCustomerEmailHistory(form, match = false) {
    if (personalProduct(form.elements['commerce-product'].value)) return refreshPersonalAccounts(form, match);
    const email = form.querySelector('#commerce-email');
    const select = form.querySelector('#commerce-emailHistory');
    if (!email || !select) return;
    const stock = form.elements['commerce-businessType'].value === '成品交付';
    const choices = stock ? stockChoices(form.elements['commerce-product'].value)
      : customerEmailChoices(form.elements['commerce-customerId'].value, form.elements['commerce-product'].value);
    const current = email.value.trim().toLowerCase();
    const history = form.elements['order-customer-history-email'];
    const wasHistory = history ? Boolean(history.value && history.value.trim().toLowerCase() === current)
      : [...select.options].some(option => option.value && option.value.toLowerCase() === current);
    if (match && !form.elements['commerce-id'].value && !stock && !email.readOnly && (!current || wasHistory)) {
      email.value = choices.slice(1).find(([value]) => !inventoryRenewalIssue(value, form.elements['commerce-customerId'].value, form.elements['commerce-product'].value))?.[0] || '';
      if (history) history.value = email.value;
    }
    const selected = choices.find(([value]) => value.toLowerCase() === email.value.trim().toLowerCase())?.[0] || '';
    renderOrderAccountPicker(form, choices, selected, stock, email.readOnly);
  }
  function renderOrderAccountPicker(form, choices, selected, stock, locked, historyLabel = '历史邮箱') {
    const email = form.querySelector('#commerce-email');
    const select = form.querySelector('#commerce-emailHistory');
    const picker = select.closest('.commerce-search-picker');
    const trigger = picker.querySelector('.commerce-picker-trigger');
    select.innerHTML = A.options(choices, selected);
    select.disabled = locked || (!stock && choices.length === 1);
    trigger.hidden = locked;
    email.hidden = false;
    picker.classList.toggle('commerce-email-history', !stock);
    const search = picker.querySelector('[data-commerce-picker]');
    const label = stock ? '可用账号' : `客户${historyLabel}`;
    trigger.setAttribute('aria-label', label);
    search.setAttribute('aria-label', `搜索${label}`);
    search.placeholder = `搜索${label}`;
    picker.querySelector('[role="listbox"]').setAttribute('aria-label', label);
    picker.querySelector('.commerce-picker-empty').textContent = `没有匹配的${label}`;
    if (!stock) trigger.querySelector('.commerce-picker-label').textContent = historyLabel;
    form.querySelector('[data-commerce-field="email"] label')?.setAttribute('for', email.hidden ? trigger.id : email.id);
    const help = form.querySelector('[data-commerce-field="email"] .field-title-help .title-description');
    if (help) {
      help.textContent = stock
        ? locked ? '已保存的交付账号可在订单详情中查看。' : '搜索本产品的可用库存账号，确认交付时登记使用。'
        : '优先匹配所选客户在当前产品最近使用的账号，也可直接填写。';
      const helpTrigger = help.closest('.field-title-help');
      helpTrigger.hidden = locked && !stock;
      if (helpTrigger.hidden) helpTrigger.open = false;
    }
    if (select.disabled && picker.querySelector('.commerce-picker-popover').matches(':popover-open'))
      picker.querySelector('.commerce-picker-popover').hidePopover();
    filterPicker(search);
    for (const control of form.querySelectorAll('#commerce-email, #commerce-ownerId[readonly], #commerce-paidCurrency, #commerce-saleCurrency, #commerce-cardTypeId')) {
      orderValueObserver?.observe(control);
      updateOrderValueReadout(control);
    }
  }
  function refreshPersonalAccounts(form, match = false) {
    const controls = form.elements;
    const product = controls['commerce-product'].value;
    const existing = orders.find(row => row.id === controls['commerce-id'].value);
    const stock = controls['commerce-businessType'].value === '成品交付';
    const account = controls['commerce-accountId'];
    const history = controls['commerce-personalHistoryId'];
    const email = controls['commerce-email'];
    const customer = controls['commerce-customerId'].value;
    const choices = stock ? personalStockChoices(product, existing, account.value) : personalHistoryChoices(customer, product);
    if (!stock && !existing) {
      const selected = history.value && orders.find(row => row.id === history.value);
      const current = email.value.trim().toLowerCase();
      const matchesSelected = selected && (selected.email || selected.xHandle || '').trim().toLowerCase() === current;
      if (match && (!current || matchesSelected)) {
        const recent = orders.find(row => row.id === choices[1]?.[0]);
        history.value = recent?.id || '';
        fillPersonalAccount(form, recent, recent?.accountId);
      } else if (selected && (!matchesSelected || !choices.some(([id]) => id === selected.id))) {
        history.value = '';
        fillPersonalAccount(form, { email: email.value });
      }
    }
    email.readOnly = Boolean(existing?.accountId);
    if (product === 'Grok') {
      controls['commerce-loginMethod'].disabled = email.readOnly;
      controls['commerce-xHandle'].readOnly = email.readOnly;
    }
    renderOrderAccountPicker(form, choices, stock ? account.value : history.value, stock,
      Boolean(existing && (!stock || existing.accountId)), product === 'Grok' ? '历史账号' : '历史邮箱');
    if (localData && stock && !stockForms.has(form)) {
      stockForms.add(form);
      void A.modules.inventory?.refreshLocalInventory?.().then((ready) => {
        if (!ready) stockForms.delete(form);
        else if (form.isConnected) refreshPersonalAccounts(form);
      });
    }
  }
  function fillPersonalAccount(form, record, accountId = '') {
    const controls = form.elements;
    controls['commerce-accountId'].value = accountId;
    controls['commerce-email'].value = record?.email || record?.xHandle || '';
    if (controls['commerce-xHandle']) {
      controls['commerce-xHandle'].value = record?.xHandle || '';
      controls['commerce-loginMethod'].value = record?.loginMethod || 'email';
      controls['commerce-xLinkState'].value = record?.xLinkState || 'unknown';
    }
  }
  function updateGrokOrderIdentity(form) {
    const controls = form?.elements;
    if (controls?.['commerce-product']?.value !== 'Grok') return;
    const identity = controls['commerce-email'].value.trim();
    const original = orders.find(row => row.id === controls['commerce-id'].value) ||
      (controls['commerce-accountId'].value && A.modules.inventory?.getAsset?.(controls['commerce-accountId'].value)) ||
      orders.find(row => row.id === controls['commerce-personalHistoryId'].value);
    const same = value => Boolean(value) && value.trim().toLowerCase() === identity.toLowerCase();
    if (original && same(original.email)) {
      controls['commerce-loginMethod'].value = original.loginMethod || 'email';
      controls['commerce-xHandle'].value = original.xHandle || '';
      controls['commerce-xLinkState'].value = original.xLinkState || 'unknown';
      return;
    }
    const target = window.IDOrderOpening.grokOrderAccount(identity);
    controls['commerce-loginMethod'].value = target.loginMethod;
    controls['commerce-xHandle'].value = target.xHandle;
    controls['commerce-xLinkState'].value = target.xHandle && same(original?.xHandle)
      ? original.xLinkState || 'unknown' : 'unknown';
  }
  function updateStockSearch(form) {
    if (personalProduct(form.elements['commerce-product'].value)) return refreshPersonalAccounts(form);
    const email = form.querySelector('#commerce-email');
    if (!email) return;
    const controls = form.elements;
    const stock = controls['commerce-businessType'].value === '成品交付';
    const existing = orders.find((row) => row.id === controls['commerce-id'].value);
    const account = controls['commerce-accountId'];
    let selected;
    if (stock && !existing) {
      if (localData && !stockForms.has(form)) {
        stockForms.add(form);
        void A.modules.inventory?.refreshLocalInventory?.().then((ready) => {
          if (!ready) stockForms.delete(form);
          else if (form.isConnected) updateStockSearch(form);
        });
      }
      email.placeholder = '选填，可搜索库存或录入系统外账号';
      selected = availableStock(controls['commerce-product'].value).find(
        row => row.id === account.value && row.email.toLowerCase() === email.value.trim().toLowerCase()
      );
      if (!selected) account.value = '';
    } else {
      email.removeAttribute('list');
      email.placeholder = '选填，可选择历史邮箱或手动填写';
      if (!existing?.accountId) account.value = '';
    }
    const cost = controls['commerce-emailCostAmount'];
    if (!existing && !controls['commerce-claudeRenewalId'].value && !controls['commerce-emailCostManual']?.value && cost) {
      const key = selected && emailCostRule[selected.emailType];
      cost.value = (key && costSettings[key]) || '0';
      controls['commerce-emailCostCurrency'].value = 'CNY';
    }
    updateCustomerEmailHistory(form);
  }
  function updateOrderVisibility(form) {
    const order = orderFromForm(form),
      actual = order.costBasis === 'actual',
      bank = order.payment === '银行卡', mode = proMaterialMode(order);
    const toggle = (name, show) => {
      const node = form.querySelector(`[data-commerce-field="${name}"]`);
      if (node) node.hidden = !show;
    };
    toggle('actualCostAmount', actual);
    toggle('actualCostCurrency', actual);
    toggle('appleRecoverableCostAmount', actual && order.payment === '苹果内购');
    toggle('cardId', bank && (!mode || mode === 'tenant_card' || (mode === 'pool_card' && cardPoolProduct(order.product))));
    toggle('proPoolCardId', mode === 'pool_card');
    toggle('cardTypeId', order.payment === '银行卡');
    toggle('proMaterialMode', bank);
    toggle('proCardNumber', mode === 'manual_card');
    toggle('tenantCardNumber', mode === 'tenant_card');
    toggle('proCardSerial', orderCardSerialAvailable(order));
    toggle('selectedCardNumber', mode !== 'tenant_card' && Boolean(orderCardSource(form)));
    toggle('tenantId', isClaude(order) && bank && usesOrderTenant(mode));
    toggle('supplierId', order.payment === '外部采购');
    toggle('appleIdId', order.payment === '苹果内购');
    toggle('appleStoreRegion', order.payment === '苹果内购');
    const notesControl = form.elements['commerce-notes'];
    const notesLabel = form.querySelector('label[for="commerce-notes"]');
    const supplierRequired = order.payment === '外部采购';
    if (notesControl) notesControl.setAttribute('aria-required', String(supplierRequired));
    if (notesLabel) {
      const asterisk = notesLabel.querySelector('.required');
      if (asterisk) asterisk.hidden = !supplierRequired;
      else if (supplierRequired) notesLabel.insertAdjacentHTML('beforeend', '<span class="required">*</span>');
    }
    const appStore = order.payment === '苹果内购';
    const priorApple = appStore && order.businessType === '续费' ? previousAppleOrder(order) : null;
    toggle('appleOriginalVerified', !window.IDAppleFunding && appStore && order.businessType === '续费' && !priorApple);
    toggle('appleOriginalReceipt', !window.IDAppleFunding && appStore && order.businessType === '续费' && !priorApple);
    toggle('appleMatchMin', order.payment === '苹果内购' && order.businessType === '成品交付');
    toggle('appleMatchMax', order.payment === '苹果内购' && order.businessType === '成品交付');
    refreshAppleOptions(form);
    const certification = form.querySelector('[data-claude-certification]');
    if (certification) {
      certification.hidden = order.businessType === '续费';
      const confirmed = !certification.hidden && order.kyc === 'KYC 认证';
      const picker = form.querySelector('#commerce-claudeVerifierId-picker');
      picker.setAttribute('aria-required', String(confirmed));
      const label = certification.querySelector('label[for="commerce-claudeVerifierId-picker"]');
      const asterisk = label?.querySelector('.required');
      if (asterisk) asterisk.hidden = !confirmed;
      else if (label && confirmed) label.insertAdjacentHTML('beforeend', '<span class="required">*</span>');
    }
    refreshOrderCardType(form);
    refreshOrderCardSelection(form);
    updateStockSearch(form);
    void updateRenewalCardHint(form);
  }
  function orderPeriodEnd(start, previous) {
    const originalExpiry = subscriptionTime(previous?.expiry);
    const base = originalExpiry > Math.max(orderEvaluationTime(), subscriptionTime(start))
      ? dateInput(previous.expiry) : start;
    if (previous?.billingCycle !== 'year') return A.addCalendarMonth(base);
    if (!base) return '';
    const year = Number(base.slice(0, 4)) + 1;
    const month = Number(base.slice(5, 7));
    const day = Math.min(Number(base.slice(8, 10)), new Date(Date.UTC(year, month, 0)).getUTCDate());
    return year + base.slice(4, 8) + String(day).padStart(2, '0') + base.slice(10);
  }
  function updateOrderPeriod(form) {
    const fields = form.elements;
    if (fields['commerce-id'].value || fields['commerce-expiryManual'].value) return;
    const previous = workbenchOrderSource(S.route)?.order ||
      orders.find(row => row.id === fields['commerce-claudeRenewalId'].value);
    fields['commerce-expiry'].value = orderPeriodEnd(fields['commerce-start'].value, previous);
  }
  function onChange(node, fromCustomerLookup = false) {
    if (node.id === 'commerce-expense-category') {
      const mode = node.form.elements['commerce-expense-accountingMode'];
      const choices = finance?.expenseAccountingModes?.[node.value] || ['cash'];
      mode.innerHTML = A.options(choices.map(value => [value, expenseModeLabel[value]]), 'cash');
      return true;
    }
    if (node.name === 'commerce-endSubscription' && node.form?.id === 'commerce-refund-form') {
      node.form.querySelector('[data-refund-end]').hidden = !node.checked;
      return true;
    }
    if (node.id === 'commerce-card-type-status' && paymentSettingsActive() && ['all', 'active', 'inactive'].includes(node.value)) {
      paymentSettingsView().cardStatus = node.value;
      S.page = 1;
      A.render();
      $('#commerce-card-type-status')?.focus({ preventScroll: true });
      return true;
    }
    if (node.id === 'commerce-supplier-status' && (paymentSettingsActive() || S.route === 'settings/dropdowns') &&
        ['all', 'active', 'inactive'].includes(node.value)) {
      paymentSettingsView().supplierStatus = node.value;
      S.page = 1;
      A.render();
      $('#commerce-supplier-status')?.focus({ preventScroll: true });
      return true;
    }
    if (node.id === 'commerce-tenant-renewal-filter') {
      tenantView().tenantId = node.value;
      S.page = 1;
      A.render();
      return true;
    }
    if (node.closest('.commerce-entry-layout') && node.matches('input:not([type="hidden"]), select'))
      updateOrderValueReadout(node);
    const orderFilter = node.id?.match(/^commerce-order-filter-(plan|payment|expiry|operation)$/)?.[1];
    const listProduct = orderListProducts[S.route];
    if (listProduct && node.matches('.order-tab-select')) {
      setOrderListTab(listProduct, node.value);
      S.page = 1;
      A.render();
      $('#main .order-tab-select')?.focus({ preventScroll: true });
      return true;
    }
    if (orderFilter && listProduct) {
      const product = listProduct;
      S.drafts.set('commerce-order-filters:' + product, { ...orderListFilters(product), [orderFilter]: node.value });
      S.page = 1;
      A.render();
      const field = document.getElementById(node.id);
      (field?.getClientRects().length ? field : $('#main .order-list-more'))?.focus({ preventScroll: true });
      return true;
    }
    if (S.route === customerLossRoute) {
      const filter = node.id?.match(/^commerce-loss-(plan|age|count|sort)$/)?.[1];
      if (filter) {
        S.drafts.set(retentionFiltersKey, { ...retentionView(), [filter]: node.value });
        S.page = 1;
        A.render();
        $(`#commerce-loss-${filter}`)?.focus({ preventScroll: true });
        return true;
      }
    }
    if (node.id === 'commerce-price-currency' && node.form?.id === 'commerce-prices-form') {
      selectSalePriceGroup(node.form, node.form.elements['commerce-price-type'].value);
      saveDrafts();
      return true;
    }
    if (node.id === 'commerce-apple-price-region' && paymentSettingsActive() && window.IDAppleFunding?.appleRegion(node.value)) {
      saveDrafts();
      paymentSettingsView().appleRegion = node.value;
      A.render();
      return true;
    }
    const paidSetting = node.id === 'commerce-paid-country' ? 'currency' : node.id === 'commerce-paid-product' ? 'product' : '';
    if (paidSetting && paymentSettingsActive() && Object.hasOwn(paidSetting === 'currency' ? paymentCountries : productPlans, node.value)) {
      saveDrafts();
      paymentSettingsView()[paidSetting] = node.value;
      A.render();
      $(`#${node.id}`)?.focus();
      return true;
    }
    const cardFilter = node.id?.match(/^commerce-subscription-card-(state|purpose|type|plan)$/)?.[1];
    if (cardFilter) {
      subscriptionCardFilters[cardFilter] = node.value;
      S.page = 1;
      A.render();
      return true;
    }
    if (node.dataset?.commercePicker) return true;
    if (node.id === 'commerce-contact-ownerId') A.setError(node.id, '');
    if (node.id === 'commerce-renewal-product') {
      S.status = node.value;
      S.page = 1;
      A.render();
      return true;
    }
    if (node.dataset?.orderContactPrefix || isOrderCustomerLookupInput(node)) {
      if (!composingCustomerFields.has(node)) editOrderCustomer(node.form, node.dataset.orderCustomerKey || node.dataset.orderContactPrefix);
      return true;
    }
    if (node.dataset?.customerTag !== undefined) {
      const picker = node.closest('[data-customer-tag-picker]');
      const tags = [...picker.querySelectorAll('[data-customer-tag]:checked')].map((input) => input.value);
      picker.querySelector('input[type="hidden"]').value = JSON.stringify(tags);
      picker.querySelector('[data-customer-tag-summary]').textContent = tags.join('、') || '请选择标签（可多选）';
      if (picker.closest('.order-customer-fields')) editOrderCustomer(node.form, 'tags');
      else A.setError('commerce-contact-tags', '');
      return true;
    }
    const statFilter = node.dataset?.statFilter;
    if (S.route === 'orders/statistics' && ['dateBasis', 'product', 'plan', 'payment', 'operation', 'currency'].includes(statFilter)) {
      const filters = moduleState.statsFilters;
      filters[statFilter] = node.value;
      if (statFilter === 'dateBasis') {
        delete filters.until;
        delete filters.asOf;
      }
      if (statFilter === 'product') filters.plan = '';
      if (statFilter !== 'currency') {
        moduleState.statsExpanded = '';
        moduleState.statsSource = null;
      }
      S.page = 1;
      const scrollLeft = node.closest('.commerce-stat-order-controls').scrollLeft;
      A.render();
      const field = document.getElementById(node.id);
      if (field) {
        field.closest('.commerce-stat-order-controls').scrollLeft = scrollLeft;
        field.focus({ preventScroll: true });
      }
      return true;
    }
    const form = node.closest('#commerce-order-form');
    if (form) {
      const controls = form.elements;
      if (node.id === 'commerce-plan' && form.dataset?.chooseClaudePlan !== undefined) {
        const product = claudeProductForPlan(node.value);
        if (product) controls['commerce-product'].value = product;
        updateCustomerEmailHistory(form);
      }
      const product = controls['commerce-product'].value;
      const personal = personalProduct(product);
      const payment = controls['commerce-payment'];
      const previousPayment = payment.value;
      if (!personal && node.id === 'commerce-emailHistory' && controls['commerce-businessType'].value === '成品交付') {
        const account = availableStock(product).find(row => row.email === node.value);
        controls['commerce-accountId'].value = account?.id || '';
      }
      if (personal) {
        if (node.id === 'commerce-emailHistory') {
          if (controls['commerce-businessType'].value === '成品交付') {
            const selected = availableStock(product, controls['commerce-id'].value).find(row => row.id === node.value);
            fillPersonalAccount(form, selected, selected?.id);
          } else {
            const past = orders.find(row => row.id === node.value && row.customerId === controls['commerce-customerId'].value);
            controls['commerce-personalHistoryId'].value = past?.id || '';
            fillPersonalAccount(form, past, past?.accountId);
            if (past) {
              controls['commerce-plan'].value = past.plan;
              payment.innerHTML = A.options(orderPaymentChoices(product, past.plan), past.payment);
              controls['commerce-appleIdId'].value = '';
              controls['commerce-appleOriginalVerified'].checked = false;
              applyOrderPrice(form);
            }
          }
        }
        if (node.id === 'commerce-email') updateGrokOrderIdentity(form);
        if (node.id === 'commerce-plan' && payment.tagName === 'SELECT')
          payment.innerHTML = A.options(orderPaymentChoices(product, node.value), previousPayment);
      }
      const nextPayment = payment.value;
      const paymentChanged = node.id === 'commerce-payment' || nextPayment !== previousPayment;
      if (node.id === 'commerce-cardTypeId') form.elements['commerce-card-type-touched'].value = 'yes';
      if (node.id === 'commerce-ownerId') A.setError('commerce-ownerId', '');
      if (node.id === 'commerce-businessType') {
        form.querySelector('#commerce-claudeRenewalId').value = '';
        form.querySelector('#commerce-accountId').value = '';
        if (personal) {
          if (!controls['commerce-id'].value) {
            controls['commerce-personalHistoryId'].value = '';
            fillPersonalAccount(form, null);
          }
        } else if (node.value === '成品交付' && !form.querySelector('#commerce-id').value)
          form.querySelector('#commerce-email').value = '';
        updateOrderPeriod(form);
        applyOrderPrice(form);
      }
      if (node.id === 'commerce-plan' || node.id === 'commerce-product') {
        if (!personal) {
          if (!window.IDAppleFunding) {
            const [min, max] = appleMatch(form.elements['commerce-plan'].value);
            form.elements['commerce-appleMatchMin'].value = min;
            form.elements['commerce-appleMatchMax'].value = max;
          }
          form.elements['commerce-appleIdId'].value = '';
        }
        applyOrderPrice(form);
      }
      if (node.id === 'commerce-customerId') {
        if (!fromCustomerLookup) {
          const customer = customers.find(row => row.id === node.value);
          for (const [orderField, customerField] of orderContactFields)
            form.querySelector('#commerce-' + orderField).value = customer?.[customerField] || '';
        }
        updateCustomerEmailHistory(form, true);
      }
      if (node.id === 'commerce-businessType') updateCustomerEmailHistory(form, true);
      if (paymentChanged) {
        const paid = form.querySelector('#commerce-paidCurrency'),
          amount = form.querySelector('#commerce-paidAmount');
        const nextCurrency =
          nextPayment === '苹果内购'
            ? 'USD'
            : nextPayment === '外部采购'
              ? 'CNY'
              : form.querySelector('#commerce-product').value === 'GPT'
                ? 'PHP'
                : 'MYR';
        if (paid.value !== nextCurrency && (!controls['commerce-id'].value || !controls['commerce-paidManual'].value)) {
          if (controls['commerce-paidManual'].value && amount.value)
            A.notify('代付币种已变化，请核对本次实际金额');
          amount.value = '';
          controls['commerce-paidManual'].value = '';
        }
        paid.innerHTML = A.options(
          paidCurrencyChoices(form.elements['commerce-product'].value, nextPayment, nextCurrency),
          nextCurrency
        );
        refreshCurrencyFields(form);
        if (nextPayment === '苹果内购') {
          if (
            !form.elements['commerce-saleCurrencyChosen'].value &&
            !form.querySelector('#commerce-saleAmount').value
          )
            form.querySelector('#commerce-saleCurrency').value = 'USD';
          clearRevealedCard(form);
          loadAppleOptions(form, true);
        } else if (nextPayment === '外部采购') {
          clearRevealedCard(form);
          refreshSupplierOptions(form);
        } else {
          void loadOrderCards(form, true);
          void loadOrderCardType(form);
        }
      }
      if (node.id === 'commerce-proMaterialMode') {
        clearRevealedCard(form);
        for (const name of ['proMaterialMode', 'proCardNumber', 'proCardSerial', 'proPoolCardId', 'tenantId', 'phone', 'verifierPhone', 'cardId'])
          A.setError(`commerce-${name}`, '');
        void loadOrderCards(form, true);
      }
      if (['commerce-plan', 'commerce-product', 'commerce-payment', 'commerce-paidCurrency', 'commerce-appleStoreRegion'].includes(node.id))
        applyPaidPrice(form);
      if (node.id === 'commerce-saleCurrency') {
        form.elements['commerce-saleCurrencyChosen'].value = 'yes';
        applyOrderPrice(form);
      }
      if (['commerce-cardId', 'commerce-proPoolCardId'].includes(node.id)) {
        const tenantId = form.elements['commerce-tenantId']?.value;
        const product = form.elements['commerce-product'].value;
        const pool = cardPoolProduct(product) || node.id === 'commerce-proPoolCardId';
        const options = pool ? cards() : tenantCards.get(tenantId)?.items || [];
        form.elements['commerce-paymentId'].value = cardTail(options.find((row) => row.id === node.value));
        clearRevealedCard(form);
        if (cardPoolProduct(product)) refreshPoolUsage(form);
        else if (!pool && node.value) void useTenantCard(form, 'reveal');
      }
      if (node.id === 'commerce-claudeVerifierId') {
        const historical = orders.find(row => row.id === controls['commerce-id'].value);
        const verifier = tenants.find(row => row.id === node.value);
        controls['commerce-verifierPhone'].value = (node.value === 'keep' ? historical?.verifierPhone : verifier?.phone) || '';
      }
      if (node.id === 'commerce-tenantId') {
        delete form.dataset.tenantCardAutoTenant;
        const number = form.elements['commerce-tenantCardNumber'];
        const typed = typedTenantCardNumber(number);
        const card = form.elements['commerce-cardId'];
        if (card?.tagName === 'SELECT') card.innerHTML = A.options(cardChoices('Claude', node.value, ''), '');
        form.elements['commerce-paymentId'].value = '';
        clearRevealedCard(form);
        if (typed && number) {
          number.value = typed;
          queueTenantCardLookup(number);
        }
        void loadOrderCards(form, true);
      }
      if (node.id === 'commerce-expiry') controls['commerce-expiryManual'].value = 'yes';
      if (node.id === 'commerce-start') updateOrderPeriod(form);
      updateOrderVisibility(form);

      if (['commerce-product', 'commerce-plan', 'commerce-businessType', 'commerce-customerId',
        'commerce-accountId', 'commerce-emailHistory', 'commerce-personalHistoryId',
        'commerce-email', 'commerce-loginMethod', 'commerce-xHandle'].includes(node.id))
        lookupLinkedAccountOwner(form);
      if (['commerce-product', 'commerce-plan', 'commerce-businessType', 'commerce-payment', 'commerce-paidCurrency', 'commerce-saleCurrency'].includes(node.id))
        refreshOrderAmountReferences(form);
      for (const search of form.querySelectorAll('[data-commerce-picker]')) filterPicker(search);
      if (['commerce-email', 'commerce-paidAmount', 'commerce-appleMatchMin', 'commerce-appleMatchMax',
        'commerce-appleStoreRegion', 'commerce-customerId', 'commerce-plan', 'commerce-appleIdId',
        'commerce-businessType', 'commerce-payment', 'commerce-emailHistory'].includes(node.id)) {
        refreshAppleOptions(form);
        refreshOrderAmountReferences(form);
      }
      saveDrafts();
      return true;
    }
    if (node.closest('form[data-commerce-draft]')) {
      saveDrafts();
      return true;
    }
    return false;
  }
  function onInput(node) {
    if (node.hasAttribute?.('data-tenant-card-input')) {
      if (node.id === 'commerce-tenantCardNumber') {
        delete node.dataset.fromSelection;
        const form = node.form;
        const tenant = form.elements['commerce-tenantId'];
        if (tenant?.value === form.dataset.tenantCardAutoTenant) {
          tenant.value = '';
          delete form.dataset.tenantCardAutoTenant;
          filterPicker(form.querySelector('[data-commerce-picker="tenantId"]'));
        }
        const card = form.elements['commerce-cardId'];
        card.value = '';
        card.innerHTML = A.options(cardChoices('Claude', tenant?.value, ''), '');
        form.elements['commerce-paymentId'].value = '';
        filterPicker(form.querySelector('[data-commerce-picker="cardId"]'));
        refreshOrderCardType(form);
        A.setError('commerce-cardId', '', form);
      }
      A.setError(node.id, '', node.form);
      queueTenantCardLookup(node);
      if (!node.hasAttribute('data-no-draft')) saveDrafts();
      return true;
    }
    if (node.name === 'commerce-refundAt' && node.form?.id === 'commerce-refund-form') {
      const end = node.form.elements['commerce-endAt'];
      if (end && (!end.value || end.value === node.form.dataset.refundAt)) end.value = node.value;
      node.form.dataset.refundAt = node.value;
      return true;
    }
    if (node.id === 'commerce-card-type-search' && paymentSettingsActive()) {
      const cursor = node.selectionStart;
      paymentSettingsView().cardSearch = node.value;
      S.page = 1;
      A.render();
      const search = $('#commerce-card-type-search');
      search?.focus({ preventScroll: true });
      search?.setSelectionRange(cursor, cursor);
      return true;
    }
    if (node.id === 'commerce-supplier-search' && (paymentSettingsActive() || S.route === 'settings/dropdowns')) {
      const cursor = node.selectionStart;
      paymentSettingsView().supplierSearch = node.value;
      S.page = 1;
      A.render();
      const search = $('#commerce-supplier-search');
      search?.focus({ preventScroll: true });
      search?.setSelectionRange(cursor, cursor);
      return true;
    }
    if (node.closest('.commerce-entry-layout') && node.matches('input:not([type="hidden"])'))
      updateOrderValueReadout(node);
    if (node.dataset?.commercePicker) {
      filterPicker(node);
      return true;
    }
    if (node.id === 'commerce-search') {
      const cursor = node.selectionStart;
      S.query = node.value;
      S.page = 1;
      A.render();
      const search = $('#commerce-search');
      search?.focus();
      search?.setSelectionRange(cursor, cursor);
      return true;
    }
    if (isOrderCustomerLookupInput(node)) {
      if (!composingCustomerFields.has(node)) {
        editOrderCustomer(node.form, node.dataset.orderCustomerKey);
        if (isOrderCustomerSuggestionInput(node)) updateOrderCustomerSuggestions(node);
      }
      return true;
    }
    if (node.closest('form[data-commerce-draft]')) {
      if (node.id === 'commerce-contact-phone') updateTenantPhoneError(node.form);
      if (node.id === 'commerce-email') {
        const orderForm = node.closest('#commerce-order-form');
        const controls = orderForm.elements;
        const history = controls['order-customer-history-email'];
        if (history && controls['commerce-businessType'].value !== '成品交付') {
          history.value = '';
          if (controls['commerce-personalHistoryId']?.value) {
            controls['commerce-personalHistoryId'].value = '';
            controls['commerce-accountId'].value = '';
          }
        }
        updateStockSearch(orderForm);
        updateGrokOrderIdentity(orderForm);
      }
      if (['commerce-email', 'commerce-xHandle'].includes(node.id)) lookupLinkedAccountOwner(node.closest('#commerce-order-form'), 300);
      if (node.id === 'commerce-saleAmount') node.form.elements['commerce-saleManual'].value = 'yes';
      if (node.id === 'commerce-paidAmount') node.form.elements['commerce-paidManual'].value = 'yes';
      if (node.id === 'commerce-expiry' && node.form.elements['commerce-expiryManual']) node.form.elements['commerce-expiryManual'].value = 'yes';
      if (node.hasAttribute?.('data-paid-price')) node.form.dataset.paidPriceDirty = 'yes';
      if (['commerce-emailCostAmount', 'commerce-emailCostCurrency'].includes(node.id) && node.form.elements['commerce-emailCostManual'])
        node.form.elements['commerce-emailCostManual'].value = 'yes';
      saveDrafts();
      if (node.hasAttribute?.('data-paid-price')) updatePaymentBudgets();
      const form = node.closest('#commerce-order-form');
      if (form && ['commerce-email', 'commerce-paidAmount', 'commerce-appleMatchMin', 'commerce-appleMatchMax'].includes(node.id))
        refreshAppleOptions(form);
      return true;
    }
    return false;
  }
  function matches(route) {
    return (
      [
        'customers/new',
        'customers/new/tenant',
        'customers/list',
        tenantRoute,
        renewalRoute,
        customerLossRoute,
        subscriptionCardsRoute,
        ...Object.keys(orderListProducts),
        claudeRentalsRoute,
        'orders/statistics',
        paymentSettingsRoute
      ].includes(route) ||
      isOrderEntry(route) ||
      route.startsWith(claudeRentalsRoute + '/') ||
      route.startsWith('orders/detail/')
    );
  }
  function render() {
    if (S.route === paymentSettingsRoute) return renderPaymentSettings();
    if (pagedOrders()) return renderOrders(orderListProducts[S.route]);
    if (S.route === renewalRoute) return renderRenewals();
    const lossPage = S.route === customerLossRoute;
    const tenantPage = S.route === tenantRoute;
    if (localData && localPhase !== 'ready') {
      const orderEntryPage = isOrderEntry(S.route);
      const contactEntryPage = ['customers/new', 'customers/new/tenant'].includes(S.route);
      if (orderEntryPage || contactEntryPage) {
        const tenant = S.route === 'customers/new/tenant';
        const kind = orderEntryPage ? 'order' : tenant ? 'tenant' : 'customer';
        const route = sourceProductRoute(S.route) || S.route;
        const product = personalEntries[route] || (route === claudeOrderRoute ? 'Claude Pro' : 'GPT');
        const title = orderEntryPage ? '订单提交' : tenant ? '租户录入' : '客户录入';
        return A.header(title, '') + entryWorkspace(
          `<section class="panel form-panel"><div class="entry-loading-form">${entryLoadingState(orderEntryPage ? '订单资料' : tenant ? '租户资料' : '客户资料')}</div></section>`,
          kind, orderEntryPage ? product : '');
      }
      const notice = localPhase === 'error'
        ? A.empty(lossPage ? '无法读取业务资料' : '无法读取本机业务资料',
          lossPage ? '请重试读取客户与订单资料。' : '请确认本机服务后重试。') +
          A.button('重试', 'commerce-local-retry', 'primary') + '<span data-order-list-diagnostic></span>'
        : A.empty(lossPage ? '正在读取客户与订单资料' : '正在读取本机业务资料', '请稍候。');
      return (
        A.header(orderListProducts[S.route] ? orderListProducts[S.route] + ' 订单' :
          lossPage ? '客户流失' : tenantPage ? '租户数据' : '本机业务资料', '') +
        `<section class="panel">${notice}</section>`
      );
    }
    if (S.route === 'customers/new' || S.route === 'customers/new/tenant') {
      const tenant = S.route === 'customers/new/tenant';
      return (
        A.header(
          tenant ? '租户录入' : '客户录入',
          tenant
            ? '保存成功后可继续录入。录入人和修改人自动记录。'
            : '保存成功后可继续录入。录入人和修改人自动记录，关联订单和历史开通业务可从列表直接打开。'
        ) + contactForm(tenant, '', false, true)
      );
    }
    if (S.route === 'customers/list') return renderContacts(false);
    if (tenantPage) return renderContacts(true);
    if (isOrderEntry(S.route)) return renderOrderPage();
    if (S.route === subscriptionCardsRoute) return renderSubscriptionCards();
    if (lossPage) {
      if (localData && (!requestedAccountLifecycle || accountLifecycleReading) &&
          !A.modules.inventory?.accountLifecycleReady?.() && orders.some(retentionStockOrder))
        return A.header('客户流失', '') +
          `<section class="panel">${A.empty('正在核对库存使用关系', '请稍候。')}</section>`;
      return renderCustomerLoss();
    }
    if (S.route.startsWith('orders/detail/'))
      return orderDetail(S.route.split('/').at(-1), moduleState.detailTab, true);
    if (S.route === 'orders/statistics') return renderStatistics();
    if (S.route === claudeRentalsRoute) return renderRentList();
    if (S.route.startsWith(claudeRentalsRoute + '/')) return renderRentBatch(S.route.slice(claudeRentalsRoute.length + 1));
    return renderOrders(orderListProducts[S.route] || 'GPT');
  }
  function overviewSummary(asOf, { custom, dateBasis = 'created', currency = 'CNY' } = {}) {
    if (localPhase !== 'ready' || !localData || !A.canVisit('orders/statistics')) return null;
    const hour = 3_600_000;
    const day = 24 * hour;
    const midnight = parseDate(beijingClock.format(asOf).slice(0, 10) + 'T00:00');
    const accountingTotal = () => ({ amount: '0', accounted: 0, pending: 0, reference: 0, unallocatedCardFees: 0, singleUseCardFees: 0 });
    const period = (start, end, step) => {
      const slots = step ? Array.from({ length: Math.floor((end - start) / step) + 1 },
        (_, index) => start + index * step) : [];
      return {
        activity: {
          start, end, asOf, orders: 0, cancelled: 0, customers: 0, receiptConfirmedOrders: 0,
          receipts: {}, refunds: {}, products: {},
          series: slots.map(at => ({ at, orders: 0, cancelled: 0 }))
        },
        profit: {
          start, end, ...accountingTotal(), products: {},
          series: slots.map(at => ({ at, ...accountingTotal() }))
        },
        step
      };
    };
    const ranges = Object.fromEntries(window.IDDateFilter.presets.map(([key]) => {
      const { from, to } = window.IDDateFilter.range(key, asOf);
      const start = parseDate(from + 'T00:00');
      const last = parseDate(to + 'T00:00');
      const end = Math.min(asOf, last + day - 1);
      const days = (last - start) / day + 1;
      return [key, {
        current: period(start, end, days === 1 ? hour : day),
        previous: period(start - days * day, end - days * day)
      }];
    }));
    if (custom) {
      const [from, to] = custom;
      const start = parseDate(from + 'T00:00');
      const last = parseDate(to + 'T00:00');
      const days = (last - start) / day + 1;
      if (Number.isSafeInteger(days) && days > 0 && last <= midnight) {
        const end = Math.min(asOf, last + day - 1);
        const daysPerPoint = Math.ceil(days / 30);
        const current = period(start, end, day * daysPerPoint);
        current.activity.daysPerPoint = current.profit.daysPerPoint = daysPerPoint;
        ranges.custom = { current, previous: period(start - days * day, end - days * day) };
      }
    }
    const periods = Object.values(ranges).flatMap(({ current, previous }) => [current, previous]);
    const periodsAt = timestamp => periods.filter(({ activity }) =>
      timestamp >= activity.start && timestamp <= activity.end);
    const addOriginal = (amounts, currency, amount) => {
      if (!/^[A-Z]{3}$/.test(currency) || !amountValid(amount)) return;
      amounts[currency] = M.add(amounts[currency] || '0', amount);
    };
    const addProfit = (total, gain, accounting) => {
      if (gain === null) total.pending++;
      else {
        total.accounted++;
        if (accounting.basis !== 'actual') total.reference++;
        if (accounting.cardIssueUnallocated) total.unallocatedCardFees++;
        if (accounting.singleUseCardFee) total.singleUseCardFees++;
        total.amount = M.add(total.amount, gain);
      }
    };
    const incomplete = {};
    const expenses = statisticsExpenseAccounting(asOf);
    for (const order of orders) {
      for (const refund of order.refunds || []) {
        for (const { activity } of periodsAt(parseDate(refund.at)))
          addOriginal(activity.refunds, refund.currency || order.saleCurrency, refund.amount);
      }
      const product = Object.hasOwn(productPlans, order.product) ? order.product : '其他业务';
      if (!order.cancelled && orderStatus(order) === '待补全')
        incomplete[product] = (incomplete[product] || 0) + 1;

      const at = statisticsDate(order, dateBasis);
      const matching = periodsAt(at);
      if (!matching.length) continue;
      const cancelled = statisticsCancelled(order);
      if (!cancelled && !statisticsEligible(order)) continue;
      const fact = cancelled ? null : statisticsFact(order, currency, asOf, expenses);
      for (const { activity, profit: totals, step } of matching) {
        const index = step ? Math.floor((at - activity.start) / step) : -1;
        const slot = activity.series[index];
        if (cancelled) {
          activity.cancelled++;
          if (slot) slot.cancelled++;
          continue;
        }
        activity.orders++;
        activity.products[product] = (activity.products[product] || 0) + 1;
        if (slot) slot.orders++;
        if (orderReceiptRecorded(order)) {
          activity.receiptConfirmedOrders++;
          addOriginal(activity.receipts, order.saleCurrency, order.saleAmount);
        }
        const accounting = fact.cost || {};
        addProfit(totals, fact.gain, accounting);
        addProfit(totals.products[product] ??= accountingTotal(), fact.gain, accounting);
        if (step) addProfit(totals.series[index], fact.gain, accounting);
      }
    }
    const countedCustomers = new Set();
    for (const customer of customers) {
      if (!customer.id || countedCustomers.has(customer.id)) continue;
      countedCustomers.add(customer.id);
      for (const { activity } of periodsAt(parseDate(customer.createdAt))) activity.customers++;
    }
    return {
      commerce: {
        incomplete,
        pendingRentItems: rentBatches.reduce((total, batch) =>
          total + batch.items.filter(item => item.status === '待发放' || item.status === '发放失败').length, 0),
        ranges: Object.fromEntries(Object.entries(ranges).map(([key, { current, previous }]) =>
          [key, { current: current.activity, previous: previous.activity }]))
      },
      profit: Object.fromEntries(Object.entries(ranges).map(([key, { current, previous }]) => [key, {
        current: current.profit, previous: previous.profit,
        expenseReadFailed: expenseReceipts?.phase === 'error',
        hasExpenseSnapshot: expenseReceipts?.version != null
      }]))
    };
  }
  function overviewCustomerSummary(asOf) {
    if (localPhase !== 'ready' || !localData || !A.canVisit('orders/statistics')) return null;
    const pending = renewalProjection(asOf).reminders.filter(row => row.state !== 'processed');
    const retention = customerRetentionProjection(asOf);
    return {
      renewals: pending.length,
      active: retention.active,
      followUp: new Set(pending.map(row => row.identity).filter(Boolean)).size,
      lost: retention.lost.length,
      scheduled: retention.scheduled.length,
      recentlyLost: retention.lost.filter(profile => profile.days < 7).length,
      review: retention.review.length
    };
  }
  let requestedAccountLifecycle = false, accountLifecycleReading = false;
  A.modules.commerce = {
    customerProfileFields,
    orderPlansFor: product => [...(productPlans[product] || [])],
    orderPaymentChoices, sourceProductRoute, isOrderEntry,
    openBankCardTypeAssignment, subscriptionCenterNav, renewalActions, subscriptionContacts, openAuditExpense,
    openRenewalWorktableDetails, renewalWorktableActions, runRenewalWorktableAction,
    async openAuditOrder(reference, reverse, node) {
      if (!localData?.authRequired || !canManageOrders() || !reference?.id) return;
      const actorId = currentOperator().id;
      const current = () => S.route === 'settings/audit' && currentOperator().id === actorId && node.isConnected;
      const result = await A.withActionFeedback(node, async () => {
        if (!await loadLocalCommerce(true, true)) return false;
        return true;
      }, { pending: '正在读取原订单…', failure: '原订单暂时无法读取，请重试' });
      if (!result || !current()) return;
      if (!orders.some(row => row.id === reference.id)) { A.notify('原订单已不存在，请核对原操作'); return; }
      if (reverse && ['cancel', 'restore', 'undo'].includes(reference.mode))
        reversalEditor(reference.id, reference.mode, reference);
      else orderDetail(reference.id, 'history');
    },
    openCustomerOrder(result, orderId) {
      const values = result?.values;
      const product = values?.product;
      if (!canManageOrders() || !Object.hasOwn(productPlans, product) || !values.customerId)
        throw new Error('客户或订单产品待核对');
      const route = entryRoute(product) + '/customer/' + encodeURIComponent(values.customerId) +
        (orderId ? '/order/' + encodeURIComponent(orderId) : '/product/' + encodeURIComponent(product));
      orderReceipts.delete(route);
      rememberCustomerPrefill(route, values);
      A.go(route);
    },
    renderSupplierSettings() {
      return renderSupplierSettings();
    },
    appleFundingData({ includeSubscriptions = false } = {}) {
      const at = orderEvaluationTime();
      const data = { orders, settings: currencySettings, ready: !localData || localPhase === 'ready',
        customer: order => customerForOrder(order, order.customerId), now: at, renewalWarningHours };
      if (!data.ready || !includeSubscriptions) return data;
      const identities = identifyOrderCustomers();
      const byId = new Map(orders.map(order => [order.id, order]));
      const opened = orders.filter(order => Object.hasOwn(productPlans, order.product) && hasOpeningEvidence(order, at));
      data.subscriptions = opened.map(order => {
        const end = subscriptionTime(order.expiry);
        return { order, key: renewalSubscriptionKey(order, identities.get(order.id), byId),
          account: subscriptionEmail(order) ? orderIdentity(order).trim() : '',
          start: subscriptionTime(order.start), end, expiry: Number.isFinite(end) ? beijingClock.format(end) : '',
          status: subscriptionPeriodState({ start: order.start, expiry: order.expiry, confirmed: true,
            ended: order.subscriptionEnded || order.cancelled || ['cancelled', '已撤单'].includes(order.status) ||
              endedInventoryOrder(order) }, at) };
      });
      return data;
    },
    async refreshAppleFundingData() {
      if (localData) {
        currencySettingsRevision++;
        priceLoad = null;
      }
      const [commerce, prices] = await Promise.all([loadLocalCommerce(true, true), loadPrices()]);
      return !localData || Boolean(commerce && prices);
    },
    openAppleRenewal(orderId) {
      const row = orders.find(order => order.id === orderId && order.payment === '苹果内购' && !order.cancelled);
      if (!row) return A.notify('原苹果内购订单已变化，请重新读取');
      if (canManageOrders()) openRenewalEntry(orderId);
    },
    refreshCustomerTagOptions,
    refreshCommerce: () => loadLocalCommerce(true, true),
    async refreshOverview() {
      const state = prepareExpenseReceipts();
      const [ready] = await Promise.all([loadLocalCommerce(true, true),
        state?.phase === 'ready' || state?.phase === 'error' ? loadExpenseReceipts() : state?.pending]);
      return ready;
    },
    refreshAfterOrderSync,
    setOrderListTab,
    applyListScope(route) {
      if (route === customerLossRoute) {
        const scope = customerLossScope('lost');
        Object.assign(S, scope);
        S.viewDrafts.set(route, { ...S.viewDrafts.get(route), ...scope });
        return;
      }
      const product = orderListProducts[route];
      if (!product) return;
      S.drafts.set('commerce-order-filters:' + product, { tab: 'pending' });
      window.IDSearchInput?.discardPage(route, 'commerce-search');
      Object.assign(S, { page: 1, query: '' });
      S.viewDrafts.set(route, { ...S.viewDrafts.get(route), scrollY: 0 });
    },
    overviewSummary,
    applyStatisticsLink,
    overviewCustomerSummary,
    hasPendingPersonalDelivery: accountId => orders.some(order => personalProduct(order.product) &&
      order.accountId === accountId && order.businessType === '成品交付' && !order.cancelled &&
      order.entitlementStatus !== 'active'),
    addRechargeOrder,
    getCostSettings: () => safeClone(costSettings),
    updateCostSettings,
    replaceCostSettings(snapshot) {
      if (!snapshot || typeof snapshot !== 'object') return;
      for (const key of Object.keys(costSettings))
        if (Object.hasOwn(snapshot, key)) costSettings[key] = snapshot[key];
    },
    getFxRates: () => (localData ? {} : safeClone(fxRates)),
    installFinance(module) {
      finance = module;
      cardIssueContext = undefined;
      if (localData && localPhase === 'ready' && matches(S.route)) A.render();
    },
    getCustomers: () => safeClone(customers),
    getTenants: () => safeClone(tenants),
    getOrder: (id) => safeClone(orders.find((row) => row.id === id) || null),
    renewalReminderCount: () => {
      if (localData && !A.usesSharedBusinessData(S.route) && sidebarReminder) return sidebarReminder.count;
      return localPhase === 'ready' ? renewalProjection().reminders.filter(row => row.state !== 'processed').length : 0;
    },
    getOrderStatuses: (id) => {
      const order = orders.find((row) => row.id === id);
      return order ? independentStatuses(order) : null;
    },
    listOrders: () => safeClone(orders),
    getRentalBatches: () =>
      safeClone(rentBatches.map((batch) => ({ ...batch, status: rentBatchStatus(batch) }))),
    getCurrentSubscription: (email) =>
      safeClone(
        currentSubscriptions().find(
          (row) => row.email.toLowerCase() === String(email).toLowerCase()
        ) || null
      )
  };
  function updateRenewalReminder() {
    const badge = $('#renewal-reminder-count');
    const count = A.modules.commerce.renewalReminderCount();
    if (badge && badge.textContent !== String(count)) badge.textContent = String(count);
    if (badge) badge.hidden = count === 0;
  }
  let commerceDeadlineTimer, sidebarDeadlineTimer, sidebarReminder, timeRefreshPending = false;
  const usesSidebarSummary = () => localData && ['admin', 'super'].includes(S.actor?.role) &&
    A.canVisit('workspace/renewals/reminders') && !A.usesSharedBusinessData(S.route);
  async function refreshSidebarReminder(refresh = false) {
    if (!usesSidebarSummary()) return true;
    try {
      const result = await localData.queries.read('renewal-sidebar', {}, localData.renewalSidebar, { refresh });
      if (!usesSidebarSummary()) return true;
      if (!Number.isSafeInteger(result?.count) || result.count < 0) return false;
      sidebarReminder = result;
      updateRenewalReminder();
      window.clearTimeout(sidebarDeadlineTimer);
      if (Number.isFinite(result.nextAt) && result.nextAt > Date.now()) {
        sidebarDeadlineTimer = window.setTimeout(() => void refreshSidebarReminder(true),
          Math.min(2_147_000_000, result.nextAt - Date.now() + 10));
      }
      return true;
    } catch (error) {
      return error?.code === 'READ_SUPERSEDED' || !usesSidebarSummary();
    }
  }
  function refreshTimeDependentView() {
    if (!timeRefreshPending || !A.usesSharedBusinessData(S.route) || document.hidden || $('#confirm-dialog')?.open ||
        document.activeElement?.closest('input, select, textarea') || $('#main form[novalidate]')) return;
    timeRefreshPending = false;
    updateRenewalReminder();
    if ([renewalRoute, customerLossRoute, subscriptionCardsRoute, 'subscriptions/apple-ids'].includes(S.route) &&
        localPhase === 'ready') A.render();
  }
  function scheduleCommerceDeadline() {
    if (!localData || !window.setTimeout) return;
    window.clearTimeout(commerceDeadlineTimer);
    if (!A.usesSharedBusinessData(S.route)) return;
    const at = Date.now();
    let next = Infinity;
    const consider = value => { if (Number.isFinite(value) && value > at) next = Math.min(next, value); };
    for (const order of orders) {
      if (order.cancelled || order.subscriptionEnded) continue;
      const expiry = parseDate(order.expiry);
      consider(parseDate(order.start));
      consider(expiry);
      consider(expiry - renewalWarningHours * 3_600_000);
      consider(expiry - (tenantRenewalWarningHours ?? defaultWarningHours) * 3_600_000);
      // Remaining-day labels change at these exact boundaries, not every minute.
      if (expiry > at) consider(expiry - (Math.ceil((expiry - at) / 86_400_000) - 1) * 86_400_000);
    }
    if (Number.isFinite(next)) commerceDeadlineTimer = window.setTimeout(() => {
      if (Date.now() >= next) {
        timeRefreshPending = true;
        refreshTimeDependentView();
      }
      scheduleCommerceDeadline();
    }, Math.min(2_147_000_000, next - at + 10));
  }
  document.addEventListener?.('visibilitychange', refreshTimeDependentView);
  document.addEventListener?.('focusout', () => queueMicrotask(refreshTimeDependentView));
  document.addEventListener?.('close', refreshTimeDependentView, true);
  document.addEventListener?.('beforetoggle', event => {
    const popup = event.target;
    if (popup.matches?.('.order-customer-suggestions')) {
      const input = popup.previousElementSibling;
      input.setAttribute('aria-expanded', String(event.newState === 'open'));
      if (event.newState === 'closed') {
        input.removeAttribute('aria-activedescendant');
        popup.textContent = '';
      }
      return;
    }
    if (!popup.matches?.('.commerce-picker-popover')) return;
    const open = event.newState === 'open';
    if (!open) {
      popup.closest('.commerce-search-picker').querySelector('.commerce-picker-trigger').setAttribute('aria-expanded', 'false');
      return;
    }
    popup.style.visibility = 'hidden';
    const search = popup.querySelector('[data-commerce-picker]');
    if (popup.closest('.commerce-email-history')) search.value = '';
    filterPicker(search, true);
  }, true);
  document.addEventListener?.('toggle', (event) => {
    const popup = event.target;
    if (!popup.matches?.('.commerce-picker-popover')) return;
    if (event.newState !== 'open' || !popup.matches(':popover-open')) return;
    positionPicker(popup);
    if (!popup.matches(':popover-open')) return;
    popup.style.removeProperty('visibility');
    popup.closest('.commerce-search-picker').querySelector('.commerce-picker-trigger').setAttribute('aria-expanded', 'true');
    // A queued toggle can arrive after the user has already focused a matching option.
    if (!popup.contains(document.activeElement))
      popup.querySelector('[data-commerce-picker]').focus({ preventScroll: true });
  }, true);
  document.addEventListener?.('compositionstart', event => {
    if (isOrderCustomerLookupInput(event.target)) {
      composingCustomerFields.add(event.target);
      if (isOrderCustomerSuggestionInput(event.target)) event.target.nextElementSibling.hidePopover();
    }
  });
  document.addEventListener?.('compositionend', event => {
    if (!composingCustomerFields.delete(event.target) || !event.target.form) return;
    editOrderCustomer(event.target.form, event.target.dataset.orderCustomerKey);
    if (isOrderCustomerSuggestionInput(event.target)) updateOrderCustomerSuggestions(event.target);
  });
  document.addEventListener?.('keydown', (event) => {
    if (event.isComposing || composingCustomerFields.has(event.target)) return;
    if (isOrderCustomerSuggestionInput(event.target) && handleOrderCustomerSuggestionKey(event)) return;
    if (event.key === 'Enter' && event.target.tagName === 'INPUT' && isOrderCustomerLookupInput(event.target)) {
      event.preventDefault();
      editOrderCustomer(event.target.form, event.target.dataset.orderCustomerKey);
      return;
    }
    const popup = event.target.closest('.commerce-picker-popover');
    if (!popup) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      popup.hidePopover();
      popup.closest('.commerce-search-picker').querySelector('.commerce-picker-trigger').focus({ preventScroll: true });
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter'].includes(event.key)) return;
    const search = popup.querySelector('[data-commerce-picker]');
    if (event.target === search && !['ArrowDown', 'ArrowUp', 'Enter'].includes(event.key)) return;
    if (event.key === 'Enter' && event.target !== search) return;
    event.preventDefault();
    const options = [...popup.querySelectorAll('[role="option"]:not(:disabled)')];
    if (event.key === 'Enter') {
      const option = event.target === search ? options.find(option => option.dataset.value) : event.target;
      option?.click();
      return;
    }
    const index = options.indexOf(event.target);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 :
      event.key === 'ArrowDown' ? Math.min(index + 1, options.length - 1) :
        index < 0 ? options.length - 1 : Math.max(0, index - 1);
    options[next]?.focus({ preventScroll: true });
    options[next]?.scrollIntoView({ block: 'nearest' });
  });
  document.addEventListener?.('focusin', (event) => {
    for (const popup of document.querySelectorAll('.commerce-picker-popover:popover-open'))
      if (!popup.closest('.commerce-search-picker').contains(event.target)) popup.hidePopover();
    for (const popup of document.querySelectorAll('.order-customer-suggestions:popover-open'))
      if (popup.previousElementSibling !== event.target && !popup.contains(event.target)) popup.hidePopover();
    reopenOrderCustomerSuggestions(event.target);
  });
  document.addEventListener?.('click', event => reopenOrderCustomerSuggestions(event.target));
  const positionOpenPickers = () => {
    for (const popup of document.querySelectorAll('.commerce-picker-popover:popover-open, .order-customer-suggestions:popover-open'))
      positionPicker(popup);
  };
  window.addEventListener?.('resize', positionOpenPickers);
  window.addEventListener?.('scroll', positionOpenPickers, { capture: true, passive: true });
  window.visualViewport?.addEventListener('resize', positionOpenPickers);
  window.visualViewport?.addEventListener('scroll', positionOpenPickers, { passive: true });
  const drawer = $('#drawer');
  function clearRenewalCardSecrets() {
    const panel = $('#commerce-renewal-card-panel');
    clearRenewalCardNumbers(panel);
    if (panel) renewalCardDrawers.delete(panel);
    clearSubscriptionCardCopyFallback?.();
  }
  window.addEventListener?.('pagehide', () => {
    const openSensitiveDrawer = $('#drawer[open] #commerce-renewal-card-panel') || clearSubscriptionCardCopyFallback;
    clearRenewalCardSecrets();
    if (openSensitiveDrawer && drawer.open) A.closeDrawer();
  });
  drawer?.addEventListener('close', () => {
    if (drawer.open) return;
    if (orderPriceReferenceReturn) {
      const back = orderPriceReferenceReturn;
      orderPriceReferenceReturn = null;
      if (S.route === back.route && currentOperator().id === back.actorId) {
        if (!back.main) orderEditor(back.orderId);
        const form = $(`${back.main ? '#main' : '#drawer[open]'} #commerce-order-form`);
        form?.querySelector(`[data-action="commerce-order-price-reference"][data-kind="${back.view.kind}"]`)?.focus({ preventScroll: true });
      }
      return;
    }
    if (bankCardTypeReturn) {
      const back = bankCardTypeReturn;
      bankCardTypeReturn = null;
      if (S.route === back.route && currentOperator().id === back.actorId) {
        if (back.onClose) back.onClose();
        else if (!back.order) A.render();
        else if (back.order.main) refreshOrderCardType($('#main #commerce-order-form'));
        else orderEditor(back.order.id);
      }
      return;
    }
    const closedOrder = drawer.querySelector('#commerce-order-form');
    if (closedOrder) clearRevealedCard(closedOrder);
    const cardInput = drawer.querySelector('#commerce-tenant-card-number');
    if (cardInput) cardInput.value = '';
    if (!quickReturn) return;
    const back = quickReturn;
    quickReturn = null;
    if (!back.main && back.route === S.route) orderEditor(back.orderId);
  });
  document.addEventListener?.('id-pagination-change', ({ detail, target }) => {
    if (detail.id !== 'commerce-renewal-history') return;
    const { selected, region } = currentRenewalHistory();
    if (!selected || !region?.contains(target)) return;
    const view = renewalHistoryView(selected.order.id);
    view.page = detail.page;
    view.pageSize = detail.pageSize;
    refreshRenewalHistory();
  });
  window.IDDesignModules.push({
    id: 'commerce',
    matches,
    deactivate(region) {
      orderToolbarObserver?.disconnect();
      if (!pagedOrders()) orderPage?.clear();
      if (customerPrefillRead?.route !== S.route) customerPrefillRead = undefined;
      if (region?.dataset.pageRegion === renewalRoute && S.route !== renewalRoute)
        workbenchRead = workbenchResource = workbenchFailure = undefined;
    },
    clearPageState() {
      orderPage?.clear();
      customerPrefillRead = undefined;
      orderReceipts.clear();
      orderViewTiming = undefined;
      listDiagnostic = undefined;
      window.clearTimeout?.(commerceDeadlineTimer);
      window.clearTimeout?.(sidebarDeadlineTimer);
      sidebarReminder = undefined;
      timeRefreshPending = false;
      clearRenewalCardSecrets();
      renewalDetailOpening = undefined;
      subscriptionCardRequestGeneration++;
      subscriptionEstimateRequest = undefined;
      subscriptionEstimateKey = undefined;
      retentionRefreshFailed = false;
      bankCardStatuses.clear();
      expenseReceipts = undefined;
      workbenchRead = workbenchResource = workbenchFailure = undefined;
      frozenBankCards = undefined;
      subscriptionEstimateKey = undefined;
    },
    render,
    beforeNavigate(route) {
      if (route !== renewalHome) renewalDetailOpening = undefined;
      orderViewTiming = !pagedOrders() && Object.hasOwn(orderListProducts, route) ? window.IDSiteTiming?.start('order-list') : undefined;
      window.clearTimeout(sidebarDeadlineTimer);
      if (usesSidebarSummary()) {
        void refreshSidebarReminder(true);
      } else if (A.usesSharedBusinessData(route) &&
          (!localData?.authRequired || ['super', 'admin', 'finance'].includes(S.actor?.role))) {
        void loadLocalCommerce();
      }
      scheduleCommerceDeadline();
    },
    onClick,
    onSubmit,
    onChange,
    onInput,
    preserveDraft: saveDrafts,
    refreshCustomerTagOptions,
    afterRender({ routeChanged } = {}) {
      if (orderListProducts[S.route]) mountOrderToolbar();
      if (pagedOrders()) {
        void orderPage.read();
        window.IDSiteTiming?.show(document.querySelector('[data-order-list-diagnostic]'), orderPage.view().error?.diagnostic);
        if (!$('#drawer[open]')) { updateRenewalReminder(); return; }
      }
      bindEntryRecords();
      if (routeChanged && S.route === renewalRoute && renewalSelected) void loadWorkbenchResource(renewalSelected);
      if (paymentSettingsActive()) {
        if (routeChanged) {
          paymentRatesStale = true;
          if (localData) {
            currencySettingsRevision++;
            priceLoad = null;
            void loadPaymentSettings();
          }
        }
        if (paymentSettingsView().tab === 'paid') {
          if (paymentSettingsVersion === null && !paymentSettingsError) void loadPaymentSettings();
          updatePaymentBudgets();
          void loadPaymentRates();
        } else if (paymentSettingsView().tab === 'card-types') {
          if (!bankCardTypesLoaded && !bankCardTypeSettingsError) void loadBankCardTypeSettings();
          else cardTypeSettingsProgress();
        }
        return;
      }
      for (const form of document.querySelectorAll('#commerce-order-form')) {
        updateOrderCustomerLookup(form);
        if (personalProduct(form.elements['commerce-product'].value)) updateOrderVisibility(form);
        else {
          updateCustomerEmailHistory(form);
        }

        lookupLinkedAccountOwner(form);
      }
      for (const search of document.querySelectorAll('[data-commerce-picker]')) filterPicker(search);
      for (const control of document.querySelectorAll('.commerce-entry-layout input:not([type="hidden"]):not([type="checkbox"]), .commerce-entry-layout select:not([hidden])')) {
        orderValueObserver?.observe(control);
        updateOrderValueReadout(control);
      }
      if (routeChanged && orderViewTiming && localPhase === 'ready' && !orderSyncRead) {
        orderViewTiming.finish();
        orderViewTiming = undefined;
      }
      if (!pagedOrders()) loadLocalCommerce(false, routeChanged && Boolean(orderSyncRead));
      if (localPhase === 'error' && Object.hasOwn(orderListProducts, S.route))
        window.IDSiteTiming?.show(document.querySelector('[data-order-list-diagnostic]'), listDiagnostic);
      if (localData && !pagedOrders() && canManageOrders() && !requestedAccountLifecycle && !A.modules.inventory?.accountLifecycleReady?.()) {
        requestedAccountLifecycle = true;
        accountLifecycleReading = true;
        const route = S.route;
        void A.modules.inventory?.refreshLocalInventory?.({ keepContent: true }).then(ready => {
          accountLifecycleReading = false;
          if (S.route === customerLossRoute) {
            if (!retentionRefresh) A.render();
            return;
          }
          if (!ready || route !== S.route) return;
          const form = $('#commerce-order-form');
          if (form) {
            updateCustomerEmailHistory(form);
            updateCompletedRenewalTimeHelp(form);
          }
          else A.render();
        });
      }
      updateRenewalReminder();
      if (!localData || localPhase !== 'ready') return;
      if (S.route === subscriptionCardsRoute) loadSubscriptionCardEstimates();
      if (S.route === 'orders/statistics') {
        const apple = A.modules.appleBalance;
        if (apple && (routeChanged || (!apple.ready() && !apple.readFailed())))
          void refreshStatisticsAppleBalance();
      }
      for (const form of document.querySelectorAll('#main #commerce-contact-form, #drawer[open] #commerce-contact-form')) void loadOrderOwners(form);
      if (isOrderEntry(S.route)) {
        if (customerEntryPath.test(S.route)) void restoreCustomerPrefill(S.route);
        const form = $('#commerce-order-form');
        if (routeChanged) {
          currencySettingsRevision++;
          priceLoad = null;
        }
        if (!form && S.route.startsWith(renewalOrderPrefix) && window.IDAppleFunding) {
          const apple = A.modules.appleBalance, route = S.route;
          if (apple && !apple.ready()) void apple.ensureReady().then(ok => {
            if (ok && S.route === route) A.render();
          });
        }
        if (form) void loadOrderOwners(form);
        if (form?.elements['commerce-payment']?.value === '苹果内购') loadAppleOptions(form);
        else if (form) {
          void loadOrderCards(form);
          void loadOrderCardType(form);
        }
        if (form) {
          void loadPrices(form);
          void updateRenewalCardHint(form);
          updateCompletedRenewalTimeHelp(form);
        }
      } else if (S.route !== 'orders/statistics' && S.route.startsWith('orders/')) {
        const apple = A.modules.appleBalance;
        if (!apple?.ready?.()) {
          const route = S.route;
          void apple?.ensureReady?.().then((ok) => {
            if (ok && S.route === route) A.render();
          });
        }
      }
    },
    async onDataChanges(scopes) {
      let updated = await orderPage?.changes(scopes) !== false;
      if (scopes.some(scope => ['commerce', 'inventory', 'subscription-management'].includes(scope))) {
        if (usesSidebarSummary() && !(await refreshSidebarReminder())) updated = false;
        scheduleCommerceDeadline();
      } else if (scopes.includes('settings')) scheduleCommerceDeadline();
      if (scopes.includes('appleBalance') && !(await refreshStatisticsAppleBalance())) updated = false;
      if (scopes.includes(expenseScope) && (S.route === 'orders/statistics' || (!pagedOrders() && Object.hasOwn(orderListProducts, S.route)) ||
          S.route.startsWith('orders/detail/') ||
          $('#drawer[open] [data-order-cost-detail]')) && (await loadExpenseReceipts(prepareExpenseReceipts())) === false) updated = false;
      if (scopes.includes('card-types')) {
        bankCardTypesLoaded = false;
        if (paymentSettingsActive() && paymentSettingsView().tab === 'card-types' &&
          (await loadBankCardTypeSettings(true)) === false) updated = false;
      }
      if (S.route === customerLossRoute && (scopes.includes('commerce') || scopes.includes('inventory'))) {
        if (scopes.includes('commerce') && !scopes.includes('inventory') && orders.some(retentionStockOrder))
          await A.modules.inventory?.refreshLocalInventory?.({ keepContent: true });
        if (S.route === customerLossRoute && !retentionRefresh) A.render();
      }
      if (scopes.includes('settings')) {
        currencySettingsRevision++;
        priceLoad = null;
        if (paymentSettingsActive()) await loadPaymentSettings();
        else if (canManageOrders()) {
          const form = $('#commerce-order-form');
          if (form) await loadPrices(form);
        }
      }
      if (S.route === subscriptionCardsRoute && ['card-types', 'finance-rates', 'settings', 'order-card-freeze',
        'order-cards', 'tenant-cards', 'subscription-management'].some(scope => scopes.includes(scope)) &&
        (await loadSubscriptionCardEstimates(true)) === false) updated = false;
      const panel = $('#commerce-renewal-card-panel');
      if (scopes.some(scope => renewalResourceScopes.includes(scope))) {
        const preview = S.route === renewalHome && $('#drawer[open] [data-renewal-order-preview]');
        const reads = await Promise.all([
          S.route === renewalRoute && renewalSelected ? loadWorkbenchResource(renewalSelected) : undefined,
          preview ? loadRenewalWorktableDetailCard(preview, true) : undefined,
          renewalCardDrawerCurrent(panel) ? loadRenewalCardDetails(panel) : undefined
        ]);
        if (reads.includes(false)) updated = false;
      }
      const form = $('#drawer[open] #commerce-order-form') || $('#main #commerce-order-form');
      if (form && scopes.includes('inventory')) updateCompletedRenewalTimeHelp(form);
      if (form && scopes.some(scope => ['order-card-freeze', 'card-types'].includes(scope))) {
        await Promise.all([updateRenewalCardHint(form, true), loadOrderCards(form, true)]);
      } else if (form && scopes.includes('tenant-cards') && orderCardSource(form)?.pool === false) {
        await loadOrderCards(form, true);
      }
      if (!updated) return false;
    }
  });
  // Quote updates change only the displayed estimate, including while an amount is being edited.
  localData?.subscribeChanges?.((scopes, { behind = false } = {}) => {
    if (behind) return;
    if (scopes.includes(expenseScope) && expenseReceipts) expenseReceipts.phase = 'stale';
    if (scopes.some(scope => renewalResourceScopes.includes(scope))) localData.queries.invalidate('renewal-card-resource');
    if (!scopes.includes('finance-rates')) return;
    const notice = localData.pendingChangeVersions?.(['finance-rates'])['finance-rates'];
    if (notice && notice === paymentRateNotice) return;
    paymentRateNotice = notice;
    paymentRatesStale = true;
    if (paymentSettingsActive() && paymentSettingsView().tab === 'paid') void loadPaymentRates();
  });
})();
