import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { loadCodexdaichongAssets } from '../../modules/recharge/codexdaichong/assets.mjs';
export const root = fileURLToPath(new URL('../../', import.meta.url));
export const origin = 'https://design-layout.invalid';
let rechargeAssets;
export async function interceptDesign(context, { beforeDirectory, localFixtures, actor, changeEvents = false, dataVersions,
  documentDelta = false, businessLists = false, skipRechargeAssets = false,
  scrollbarSelector = '', manualRechargeWorkspace = false, siteTelemetry = false, localAuthUi = false, rechargePartnerApi = false } = {}) {
  const unavailable = [],
    external = [];
  if (!skipRechargeAssets) rechargeAssets ??= await loadCodexdaichongAssets();
  const handle = async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) {
      external.push(url.origin);
      return route.abort();
    }
    const json = (body) => route.fulfill({ json: body });
    const prefix = '/integrations/codexdaichong';
    if (url.pathname === prefix + '/status') return json({ ready: true, admin: true });
    if (url.pathname.startsWith(prefix + '/api/')) {
      const resource = url.pathname.slice((prefix + '/api/').length);
      const fixtures = {
        'admin/session': { success: true, email: 'layout@example.test' },
        'admin/data': { stats: { total: 0, success: 0, failed: 0 }, config: {}, logs: [] },
        'admin/cdks': [],
        'admin/cards': { cards: [], planPolicy: { version: 0, strict: false } },
        'workspace/stock': { plans: ['plus', 'pro100', 'pro200', 'pro500'].map(plan => ({ plan, availableCards: 0, remainingUses: 0 })) },
        'admin/proxies': { proxies: [] },
        'admin/addresses': { addresses: [] },
        'admin/sessions': { items: [], total: 0 },
        'admin/task-logs': { tasks: [] },
        'admin/activation-manual-holds': { holds: [] },
        'admin/runtime-logs': { entries: [], nextAfter: 0 },
        'admin/login-logs': { logs: [] },
        'admin/ip-bans': { bans: [], activeCount: 0 },
        'admin/checkout/plans': { plans: {} },
        'admin/region': { region: 'PH', label: '离线合成地区', currency: 'PHP' },
        'admin/recharge-routing': {
          version: 1,
          regions: { PH: { label: '菲律宾', currency: 'PHP' }, EG: { label: '埃及', currency: 'EGP' } },
          plans: { plus: 'PH', pro100: 'EG', pro200: 'PH', pro500: 'EG' },
          checks: [], audit: [], auditCount: 0,
          proxyCountries: [
            { code: 'PH', name: '菲律宾' }, { code: 'EG', name: '埃及' }, { code: 'MX', name: '墨西哥' }
          ],
          proxyLabels: [], proxyTypes: []
        },
        'admin/orbitcard/config': { config: {} },
        'public/runtime': { runtime: { active_foreground_jobs: 0, max_foreground_jobs: 1 } },
        'public/payment-region': { region: 'PH', label: '离线合成地区', currency: 'PHP' }
      };
      return json(
        Array.isArray(fixtures[resource])
          ? fixtures[resource]
          : { success: true, ...fixtures[resource] }
      );
    }
    if (url.pathname.startsWith(prefix + '/')) {
      const asset = rechargeAssets?.get(url.pathname.slice(prefix.length));
      if (asset)
        return route.fulfill({
          body: asset.body,
          contentType: asset.type,
          headers: asset.csp ? { 'content-security-policy': asset.csp } : {}
        });
    }
    if (url.pathname.startsWith('/api/')) {
      const resource = url.pathname.slice('/api/local/'.length);
      if (resource === 'auth/session' && localAuthUi) return json({ configured: true, actor: actor || null });
      if (resource === 'auth/activity' && localAuthUi) return json({ expiresAt: Date.now() + 3_600_000, remembered: false });
      if (resource === 'apple-relay/status')
        return json(localFixtures?.[resource] ?? { configured: true, codeQueryConfigured: true, parentIds: [], aliasIds: [] });
      if (resource === 'audit') return json([]);
      if (resource === 'native-workbench-prototype/ip-options')
        return json({ version: 0, choices: [] });
      if (resource === 'staff/finance/cards/pending') return json(localFixtures?.[resource] ?? { pending: [] });
      if (resource === 'subscriptions/lookup' && !localFixtures?.[resource])
        return json({ ownerId: '', ownerName: '' });
      if (resource === 'native-browser-workbench' && url.searchParams.get('action') === 'renewals' && !localFixtures?.[resource])
        return json({ version: 0, page: 1, pageSize: 20, items: [], total: 0,
          summary: { total: 0, statuses: { pending_renewal: 0, active: 0, expired: 0, unknown: 0 }, plans: [] } });
      if (resource === 'renewals' && !localFixtures?.[resource])
        return json({ version: 0, candidates: [], items: [] });
      return json(localFixtures?.[resource] ?? { version: 0, data: null, items: [] });
    }
    let file = path.join(
      root,
      'frontend',
      url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname)
    );
    if (url.pathname === '/mailbox-query')
      file = path.join(root, 'frontend/apple-relay-public.html');
    if (url.pathname === '/integrations/bitbrowser/local-login')
      file = path.join(root, 'frontend/bitbrowser-local.html');
    if (url.pathname === '/integrations/native-workbench/prototype')
      file = path.join(root, 'frontend/native-workbench-prototype.html');
    if (url.pathname.startsWith('/assets/native-workbench/'))
      file = path.join(root, 'frontend/native-workbench-' + path.basename(url.pathname));
    if (url.pathname.startsWith('/assets/bitbrowser/')) {
      const suffix = url.pathname.slice('/assets/bitbrowser/'.length);
      file = path.join(
        root,
        suffix === 'local.mjs'
          ? 'frontend/bitbrowser-local.mjs'
          : suffix === 'proxies.mjs' ? 'frontend/bitbrowser-proxies.mjs'
          : 'modules/recharge/bitbrowser/' + suffix
      );
    }
    if (url.pathname.startsWith('/assets/finance/'))
      file = path.join(root, 'modules/finance', path.basename(url.pathname));
    if (url.pathname === '/assets/website/pages.mjs') file = path.join(root, 'modules/website/pages.mjs');
    if (url.pathname.startsWith('/assets/website/pages/'))
      file = path.join(root, 'frontend', path.basename(url.pathname));
    if (['/modules/orders/order-opening.mjs', '/modules/orders/list-order.mjs', '/modules/orders/renewal-reminders.mjs',
      '/modules/orders/renewal-account-reference.mjs', '/modules/orders/order-customer-match.mjs', '/modules/orders/order-whatsapp.mjs',
      '/modules/orders/order-list.mjs', '/modules/inventory/list.mjs', '/modules/data/document-delta.mjs',
      '/modules/data/record-edit.mjs', '/modules/finance/accounting.mjs',
      '/modules/finance/apple-funding.mjs', '/modules/recharge/codexdaichong/card-import-preview.mjs'].includes(url.pathname))
      file = path.join(root, url.pathname);
    if (url.pathname === '/assets/tools/totp.mjs') file = path.join(root, 'modules/tools/totp.mjs');
    if (
      beforeDirectory &&
      [
        'prototype.css',
        'prototype.js',
        'apple-relay-prototype.js',
        'operations-prototype.js'
      ].includes(path.basename(file))
    )
      file = path.join(beforeDirectory, path.basename(file));
    try {
      let body = await readFile(file);
      if (url.pathname === '/integrations/native-workbench/prototype' && url.searchParams.get('embedded') === '1')
        body = body.toString().replace('<body class="proto-body">', '<body class="proto-body" data-workbench-embedded>');
      // Custom scrollbars reserve layout space even when the headless browser uses overlay scrollbars.
      if (scrollbarSelector && path.basename(file) === 'prototype.css')
        body = body.toString() + `\n${scrollbarSelector} { scrollbar-width: auto !important; }\n${scrollbarSelector}::-webkit-scrollbar { display: block !important; width: 12px; height: 12px; }\n`;
      if (url.pathname === '/' && localFixtures)
        body = body
          .toString()
          .replace('<head>', manualRechargeWorkspace ? '<head><meta name="id-manual-recharge-workspace" content="enabled">' : '<head>')
          .replace('<head>', siteTelemetry ? '<head><meta name="id-site-observations" content="enabled">' : '<head>')
          .replace('<head>', changeEvents ? '<head><meta name="id-local-data-events" content="enabled">' : '<head>')
          .replace('<head>', documentDelta ? '<head><meta name="id-document-delta" content="enabled">' : '<head>')
          .replace('<head>', businessLists ? '<head><meta name="id-business-lists" content="enabled">' : '<head>')
          .replace('<head>', rechargePartnerApi ? '<head><meta name="id-recharge-partner-api" content="enabled">' : '<head>')
          .replace('<head>', dataVersions
            ? `<head><meta name="id-data-versions" content="${encodeURIComponent(JSON.stringify(dataVersions))}">` : '<head>')
          .replace('<head>', actor
            ? `<head><meta name="id-local-auth" content="required"><meta name="id-local-actor" content="${encodeURIComponent(JSON.stringify(actor))}">`
            : '<head>')
          .replace(
            '    <script src="./prototype.js',
            '    <link rel="stylesheet" href="/local-auth.css">\n' +
              '    <script src="/local-data.js" defer></script><script src="/toolbox-local.js" defer></script>' +
              (localAuthUi ? '<script src="/local-auth.js" defer></script>' : '') + '\n    <script src="./prototype.js'
          )
          .replace(
            '</head>',
            '<script type="module" src="/assets/finance/browser.mjs"></script></head>'
          );
      return route.fulfill({
        body,
        contentType:
          {
            '.html': 'text/html',
            '.js': 'text/javascript',
            '.mjs': 'text/javascript',
            '.css': 'text/css',
            '.svg': 'image/svg+xml'
          }[path.extname(file)] || 'application/octet-stream'
      });
    } catch {
      unavailable.push(url.pathname);
      return route.fulfill({ status: 404, body: 'Offline fixture unavailable' });
    }
  };
  await context.route('**/*', handle);
  if (context.routeWebSocket) await context.routeWebSocket('**/*', (socket) => socket.close());
  return { unavailable, external, handle };
}
export async function settle(page) {
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  );
}
export async function interceptRenewalWorktable(context, { actor, localFixtures, clock = Date.now }) {
  const { createRenewalHandoff, renewalHandoffPath } = await import('../../server/renewal-handoff.mjs');
  const load = domain => localFixtures[domain] || { version: 0, data: null };
  const handler = createRenewalHandoff({
    store: { load, featureDocument: load, orderCardFingerprint: () => '' },
    publicOrigin: origin, getAuth: () => ({ orderOwners: () => [], teamFor: () => [] }), clock
  });
  await context.route(url => url.pathname === renewalHandoffPath && url.searchParams.get('view') === 'staff', async route => {
    const request = route.request();
    if (request.method() !== 'GET') return route.fallback();
    let status, body;
    await handler({ method: 'GET', url: request.url(), headers: { origin } }, {
      writeHead(value) { status = value; }, end(value) { body = value; }
    }, actor);
    await route.fulfill({ status, contentType: 'application/json', body });
  });
}
export async function separatorSnapshot(page, scope = '#main') {
  return page.locator(scope).evaluate((root) => {
    const visible = node => node.checkVisibility() && node.getBoundingClientRect().width > 0;
    // Measure painted portions inside scrollports, not off-screen rows beneath their pagination.
    const paintedRect = node => {
      const rect = node.getBoundingClientRect().toJSON();
      for (let parent = node.parentElement; parent && parent !== root; parent = parent.parentElement) {
        const style = getComputedStyle(parent), box = parent.getBoundingClientRect();
        if (/^(auto|scroll|hidden|clip)$/.test(style.overflowY)) {
          rect.top = Math.max(rect.top, box.top); rect.bottom = Math.min(rect.bottom, box.bottom);
        }
        if (/^(auto|scroll|hidden|clip)$/.test(style.overflowX)) {
          rect.left = Math.max(rect.left, box.left); rect.right = Math.min(rect.right, box.right);
        }
      }
      return rect.right > rect.left && rect.bottom > rect.top ? rect : null;
    };
    const controls = [...root.querySelectorAll('.button,input:not([type=hidden]),select,textarea,summary')]
      .filter(node => visible(node) && !node.closest('table,.table-viewport,.title-description,[popover]'));
    const findings = [];
    let measurements = 0;
    for (const region of root.querySelectorAll('.list-controls,.content-toolbar,.panel-heading,.toolbar,.form-footer,.tool-header-row,.pagination,.form-section,.tabs')) {
      if (!visible(region)) continue;
      const painted = paintedRect(region);
      if (!painted) continue;
      const box = region.getBoundingClientRect(), style = getComputedStyle(region);
      for (const side of ['Top', 'Bottom']) {
        if (!(parseFloat(style[`border${side}Width`]) > 0) || style[`border${side}Style`] === 'none') continue;
        const line = side === 'Top' ? box.top : box.bottom;
        if (line < painted.top || line > painted.bottom) continue;
        for (const control of controls) {
          if (control.contains(region)) continue;
          const rect = paintedRect(control);
          if (!rect || rect.right <= painted.left || rect.left >= painted.right) continue;
          const distance = Math.max(rect.top - line, line - rect.bottom);
          if (distance >= 24) continue;
          measurements++;
          if (distance < 8 - 0.5) findings.push({
            region: region.className, side, control: control.id || control.getAttribute('aria-label') || control.textContent.trim().slice(0, 40),
            distance: Math.round(distance * 100) / 100
          });
        }
      }
    }
    return { measurements, findings };
  });
}
export async function spacingSnapshot(page, scope = '#main') {
  const result = await page.locator(scope).evaluate((root) => {
    const findings = [],
      cards = [];
    const visible = (el) => el.checkVisibility() && el.getBoundingClientRect().width > 0;
    // Only the visible part of a horizontally scrollable row can touch a panel edge.
    const horizontalInsets = (box, node, panel, rect) => {
      let { left, right } = box;
      if (left - rect.left < 10 || rect.right - right < 10) {
        for (let el = node.parentElement; el && el !== panel; el = el.parentElement) {
          if (el.scrollWidth <= el.clientWidth || !/^(auto|scroll)$/.test(getComputedStyle(el).overflowX)) continue;
          const start = el.getBoundingClientRect().left + el.clientLeft;
          if (el.scrollLeft > 0) left = Math.max(left, start);
          if (el.scrollLeft + el.clientWidth < el.scrollWidth) right = Math.min(right, start + el.clientWidth);
        }
      }
      return { left: left - rect.left, right: rect.right - right };
    };
    const inVerticalScrollport = (node, panel) => {
      for (let parent = node.parentElement; parent && parent !== panel; parent = parent.parentElement) {
        if (parent.scrollHeight > parent.clientHeight + 1 && /^(auto|scroll)$/.test(getComputedStyle(parent).overflowY))
          return true;
      }
      return false;
    };
    for (const panel of root.querySelectorAll('.panel')) {
      if (!visible(panel)) continue;
      const rect = panel.getBoundingClientRect(),
        style = getComputedStyle(panel);
      cards.push({
        class: panel.className,
        padding: style.padding,
        children: [...panel.children].map((n) => n.tagName.toLowerCase() + '.' + n.className)
      });
      const walker = document.createTreeWalker(panel, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const node = walker.currentNode,
          parent = node.parentElement;
        if (
          !node.textContent.trim() ||
          !visible(parent) ||
          parent.closest('.panel') !== panel ||
          parent.closest(
            'table,.title-description,svg,option,.tabs,.recharge-integration__nav,.empty-state'
          )
        )
          continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        const box = range.getBoundingClientRect();
        if (!box.width || box.right < rect.left || box.left > rect.right) continue;
        const { left, right } = horizontalInsets(box, parent, panel, rect);
        const bottom = rect.bottom - box.bottom;
        // Scrollable content can lie below the outer panel. Its horizontal
        // padding still counts; reachability is checked by the owning page.
        if (left < 10 || right < 10 || (bottom < 7 && !inVerticalScrollport(parent, panel)))
          findings.push({
            text: node.textContent.trim().slice(0, 55),
            parent: parent.tagName + '.' + parent.className,
            panel: panel.className,
            left,
            right,
            bottom
          });
      }
      for (const control of panel.querySelectorAll(
        '.button,input:not([type=hidden]),textarea,select'
      )) {
        if (
          !visible(control) ||
          control.closest('.panel') !== panel ||
          control.closest('table,.tabs,.recharge-integration__nav')
        )
          continue;
        const box = control.getBoundingClientRect();
        const { left, right } = horizontalInsets(box, control, panel, rect);
        const bottom = rect.bottom - box.bottom;
        if (left < 10 || right < 10 || (bottom < 7 && !inVerticalScrollport(control, panel)))
          findings.push({
            control: control.id || control.textContent.slice(0, 45),
            panel: panel.className,
            left,
            right,
            bottom
          });
      }
    }
    return { findings, cards, overflow: document.documentElement.scrollWidth > innerWidth + 1 };
  });
  const separators = await separatorSnapshot(page, scope);
  return { ...result, separators, findings: [...result.findings, ...separators.findings] };
}

// Follow the same compact mobile tools menu used by people.
export async function toggleDesignTheme(page) {
  await settle(page);
  const mobile = !(await page.locator('#theme-toggle').isVisible());
  if (mobile) await page.locator('#mobile-tools-toggle').click();
  await page.locator('#theme-toggle').click();
  if (mobile) await page.locator('#mobile-tools-toggle').click();
}
