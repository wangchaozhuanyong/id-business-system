import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import test from 'node:test';

const readText = (path) => readFile(new URL(path, import.meta.url), 'utf8');

function assertBalancedCss(css, label) {
  let depth = 0;
  let quote = '';
  let inComment = false;
  for (let i = 0; i < css.length; i++) {
    const ch = css[i];
    const next = css[i + 1];
    if (inComment) {
      if (ch === '*' && next === '/') {
        inComment = false;
        i++;
      }
      continue;
    }
    if (quote) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '/' && next === '*') {
      inComment = true;
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      assert(depth >= 0, `${label}: 存在多余的闭合花括号`);
    }
  }
  assert.equal(inComment, false, `${label}: 存在未闭合注释`);
  assert.equal(quote, '', `${label}: 存在未闭合引号`);
  assert.equal(depth, 0, `${label}: 花括号未闭合 (depth=${depth})`);
}

function loadPrototypeApi(source) {
  const noop = () => {};
  const makeNode = () => ({
    hidden: false,
    className: '',
    innerHTML: '',
    textContent: '',
    value: '',
    dataset: {},
    style: { setProperty: noop, removeProperty: noop },
    classList: { toggle: noop, add: noop, remove: noop, contains: () => false },
    setAttribute: noop,
    removeAttribute: noop,
    addEventListener: noop,
    removeEventListener: noop,
    append: noop,
    prepend: noop,
    before: noop,
    after: noop,
    remove: noop,
    replaceChildren: noop,
    focus: noop,
    matches: () => false,
    closest: () => null,
    querySelector: () => makeNode(),
    querySelectorAll: () => [],
    getBoundingClientRect: () => ({ top: 0, right: 0, bottom: 0, left: 0, width: 0, height: 0 }),
    getClientRects: () => []
  });
  const doc = {
    documentElement: makeNode(),
    body: makeNode(),
    activeElement: null,
    addEventListener: noop,
    querySelector: () => makeNode(),
    querySelectorAll: () => [],
    createElement: () => makeNode(),
    createComment: () => ({ isConnected: false, before: noop, after: noop, remove: noop })
  };
  const win = {
    location: { hash: '#/overview', search: '' },
    history: { replaceState: noop },
    localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
    matchMedia: () => ({ matches: false, addEventListener: noop }),
    addEventListener: noop,
    innerHeight: 900,
    innerWidth: 390,
    IDPagination: { defaultPageSize: 10, render: () => '' },
    IDTabNavigation: { capture: () => null, restore: noop },
    IDListOrder: { sortByRecordTime: (rows) => rows },
    IDOrderOpening: {},
    IDDesignModules: []
  };
  win.document = doc;
  win.window = win;
  runInNewContext(source, {
    window: win,
    document: doc,
    localStorage: win.localStorage,
    matchMedia: win.matchMedia,
    location: win.location,
    history: win.history,
    navigator: { clipboard: { writeText: async () => {} } },
    ResizeObserver: class { observe() {} disconnect() {} },
    URLSearchParams,
    requestAnimationFrame: (fn) => 0,
    setTimeout,
    clearTimeout,
    Date,
    Map,
    Set,
    BigInt
  });
  return win.IDDesignAPI;
}

test('移动端布局与对齐 CSS 规则完整、花括号平衡且兼容工具栏测宽', async () => {
  const prototypeCss = await readText('./prototype.css');
  const mobileCss = await readText('./mobile-layout.css');
  const siteCss = await readText('./site-management.css');
  const rechargeShellCss = await readText('../modules/recharge/codexdaichong/shell.css');

  assertBalancedCss(prototypeCss, 'prototype.css');
  assertBalancedCss(mobileCss, 'mobile-layout.css');
  assertBalancedCss(siteCss, 'site-management.css');
  assertBalancedCss(rechargeShellCss, 'shell.css');

  // Card header & selection checkbox stay ordered in row 1 without floating over summary rows.
  assert.match(prototypeCss, /\.mobile-records td\[data-mobile-field='identity'\][^}]*order:\s*-1;/);
  assert.match(
    prototypeCss,
    /\.mobile-records--selectable tbody > tr:has\(> td\.check-cell:not\(:empty\)\)\s*\{\s*grid-template-columns:\s*36px minmax\(0, 1fr\);/
  );
  assert.match(
    prototypeCss,
    /\.mobile-records--selectable tbody td\.check-cell\s*\{[^}]*position:\s*static;[^}]*order:\s*-2;[^}]*grid-column:\s*1;[^}]*grid-row:\s*1;/
  );
  assert.match(
    prototypeCss,
    /\.mobile-records--selectable tbody > tr:has\(> td\.check-cell:not\(:empty\)\) > td\[data-mobile-field='identity'\]\s*\{[^}]*grid-column:\s*2;[^}]*grid-row:\s*1;[^}]*padding-left:\s*0;/
  );

  // Label/value rows align on baseline for text and center vertically when controls/badges/copy exist.
  assert.match(
    prototypeCss,
    /\.mobile-records td\[data-mobile-field='summary'\],\s*\.mobile-records tr\[data-mobile-expanded='true'\] td\[data-mobile-field='secondary'\]\s*\{[^}]*align-items:\s*baseline;/
  );
  assert.match(
    prototypeCss,
    /\.mobile-records td:is\(\[data-mobile-field='summary'\], \[data-mobile-field='secondary'\]\):has\([^)]*\.table-copyable-cell[^)]*\)\s*\{\s*align-items:\s*center;\s*\}/
  );
  assert.match(prototypeCss, /\.mobile-records \.table-copyable-cell\s*\{\s*min-width:\s*0;/);
  assert.match(
    prototypeCss,
    /\.mobile-records td:is\(\[data-mobile-field='identity'\], \[data-mobile-field='summary'\], \[data-mobile-field='secondary'\]\) \.text-button:not\(\.mobile-record-toggle\)\s*\{[^}]*min-width:\s*44px;[^}]*min-height:\s*44px;[^}]*padding-inline:\s*0;/
  );

  // Toolbar button rows stretch evenly across full row while keeping fitMobileActions measurement untouched.
  assert.match(
    mobileCss,
    /\.mobile-action-group:not\(\.mobile-actions-measuring\) > :is\(button, a\.button\):not\(\[hidden\],\.mobile-secondary-action\)\s*\{\s*flex:\s*1 1 0;\s*min-width:\s*max-content;\s*\}/
  );
  assert.match(
    mobileCss,
    /\.mobile-action-group\.mobile-actions-measuring > \.button\s*\{\s*flex:\s*0 0 auto;\s*\}/
  );
  assert.match(
    prototypeCss,
    /\.toolbar-right\.mobile-action-group:not\(\.mobile-actions-measuring\) > :is\(button, a\.button\):not\(\[hidden\], \.mobile-secondary-action\)\s*\{\s*flex:\s*1 1 0;\s*min-width:\s*max-content;\s*\}/
  );
  assert.match(
    mobileCss,
    /\.drawer-body \.property-row:has\(\.button, \.text-button, \.tag, \.action-links\)\s*\{\s*align-items:\s*center;\s*\}/
  );
  assert.match(
    siteCss,
    /\.site-management-table td:has\(\.button, \.tag, \.text-button\)\s*\{\s*align-items:\s*center;\s*\}/
  );
});

test('table 渲染将空白字符单元格兜底为占位符并正确标注 identity 角色', async () => {
  const source = await readText('./prototype.js');
  const api = loadPrototypeApi(source);
  const html = api.table(
    [
      { id: 'emailType', label: '邮箱类型' },
      { id: 'email', label: '账号 / 邮箱' },
      { id: 'phone', label: '联系电话' },
      { id: 'count', label: '数量' },
      { id: 'actions', label: '操作', action: true, render: () => '<div class="action-links">详情</div>' }
    ],
    [{ id: 'row-1', emailType: '苹果隐藏邮箱', email: 'user@icloud.com', phone: '', count: 0 }],
    'inventory',
    '测试账号表'
  );

  assert.match(html, /class="table-viewport mobile-records mobile-records--selectable"/);
  assert.match(html, /data-column="emailType" data-mobile-field="summary"/);
  assert.match(html, /data-column="email" data-mobile-field="identity"/);
  assert.match(html, /data-column="phone"[^>]*data-label="联系电话"><div class="mobile-record-value">—<\/div>/);
  assert.match(html, /data-column="count"[^>]*data-label="数量"><div class="mobile-record-value">0<\/div>/);
});

test('客户微信号为空字符串时输出兜底占位符而非空白', async () => {
  const source = await readText('./commerce-prototype.js');
  const tables = [];
  const api = {
    state: { route: 'customers/list', query: '', demoOrders: [], drafts: new Map(), actor: { id: 'demo', name: '演示员' } },
    modules: {},
    money: { compare: () => 0 },
    newId: (p) => `${p}-1`,
    nowText: () => '2026-11-03 10:30',
    esc: (v = '') => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]),
    icon: () => '',
    button: (label) => `<button>${label}</button>`,
    textAction: (label) => label,
    tag: (label) => label,
    header: (_t, _d, a = '') => a,
    summary: () => '',
    empty: () => '',
    titleInfo: () => '',
    pagination: () => '',
    select: () => '',
    canVisit: () => true,
    pageRows: (rows) => rows,
    getSelection: () => new Set(),
    table: (columns, rows, scope, id) => {
      tables.push({ columns, rows, scope, id });
      return `<table data-table="${id}"></table>`;
    }
  };
  const modules = [];
  const context = {
    window: {
      IDListOrder: await import('./list-order.mjs'),
      IDOrderOpening: await import('./order-opening.mjs'),
      IDRenewalReminders: await import('../modules/orders/renewal-reminders.mjs'),
      IDDesignAPI: api,
      IDDesignModules: modules,
      IDPagination: { defaultPageSize: 10, render: () => '' }
    },
    document: { querySelector: () => null, querySelectorAll: () => [] },
    structuredClone: globalThis.structuredClone,
    Date,
    Map,
    Set
  };
  runInNewContext(source, context);
  const commerce = modules.find((m) => m.id === 'commerce');
  commerce.render();
  const captured = tables.find((entry) => entry.id === 'commerce-customers');
  assert(captured);
  const wechatColumn = captured.columns.find((col) => col.id === 'wechat');
  assert.equal(wechatColumn.render({ wechat: '' }), '—');
  assert.equal(wechatColumn.render({ wechat: '   ' }), '—');
  assert.match(wechatColumn.render({ wechat: 'DHRxm1014' }), /table-copyable-cell.*DHRxm1014/);
});
