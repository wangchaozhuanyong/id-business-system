import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { toggleDesignTheme, interceptDesign, origin as offlineOrigin } from './helpers/offline-design.mjs';
import { startCodexdaichongDemoSite } from '../modules/recharge/codexdaichong/demo-site.mjs';

async function emptyTableCenter(viewport) {
  return viewport.evaluate(node => {
    const measure = () => {
      const view = node.getBoundingClientRect();
      const header = node.querySelector('thead').getBoundingClientRect();
      const left = view.left + node.clientLeft;
      const right = left + node.clientWidth;
      const top = header.height ? header.bottom : view.top + node.clientTop;
      const bottom = view.top + node.clientTop + node.clientHeight;
      const children = [...node.querySelector('.empty-state').children]
        .filter(child => child.getClientRects().length).map(child => child.getBoundingClientRect());
      const groupLeft = Math.min(...children.map(child => child.left));
      const groupRight = Math.max(...children.map(child => child.right));
      const groupTop = children[0].top;
      const groupBottom = children.at(-1).bottom;
      return {
        x: (groupLeft + groupRight - left - right) / 2,
        y: (groupTop + groupBottom - top - bottom) / 2,
        bodyHeight: bottom - top,
        withinWindow: bottom <= innerHeight + 1,
        visible: groupLeft >= left - 1 && groupRight <= right + 1 && groupTop >= top - 1 && groupBottom <= bottom + 1
      };
    };
    const originalScroll = node.scrollLeft;
    node.scrollLeft = 0;
    const start = measure();
    node.scrollLeft = node.scrollWidth;
    const end = measure();
    const scroll = node.scrollLeft;
    node.scrollLeft = originalScroll;
    return { start, end, scroll };
  });
}

test('dense lists retain pagination and drawer controls within their visible boundaries', async t => {
  assert(process.env.ID_RECHARGE_QA_PLAYWRIGHT, '请指定已有 Playwright 模块入口');
  const module = await import(pathToFileURL(process.env.ID_RECHARGE_QA_PLAYWRIGHT).href);
  const { chromium } = module.default || module;
  const fixture = JSON.parse(await readFile(new URL('../docs/audits/2026-11-06-design-review/visual-fixtures.json', import.meta.url), 'utf8'));
  const customers = fixture.commerce.data.customers;
  for (let i = customers.length; i < 257; i++) customers.push({ ...customers[0], id: `visual-dense-${i}`, name: `隔离长名单客户 ${i}`, phone: '', wechat: `visual-${i}` });
  for (const [type, assets] of [['microsoft', fixture.inventory.data.mailboxes],
    ['gemini', fixture.inventory.data.accounts], ['grok', fixture.inventory.data.accounts]]) {
    for (let i = 0; i < 25; i++) assets.push({
      id: `layout-${type}-${i}`, email: `layout-${type}-${i}@example.test`, type, country: '马来西亚',
      inventoryState: 'available', health: 'normal', status: '正常', registered: '2026-11-01T08:00'
    });
  }
  const offline = process.env.ID_LAYOUT_QA_OFFLINE === '1';
  const host = offline ? { url: offlineOrigin + '/' } : await startCodexdaichongDemoSite(0);
  if (!offline) t.after(() => new Promise(resolve => { host.server.close(resolve); host.server.closeAllConnections(); }));
  const browser = await chromium.launch({ channel: process.env.ID_RECHARGE_QA_BROWSER_CHANNEL });
  t.after(() => browser.close());
  const origin = new URL(host.url).origin;
  const output = process.env.ID_LAYOUT_QA_OUTPUT;
  if (output) await mkdir(output, { recursive: true });
  const results = [];
  const inventoryRoutes = ['mailboxes/google', 'mailboxes/microsoft', 'accounts/gpt', 'accounts/claude', 'accounts/gemini', 'accounts/grok'];
  const routes = ['customers/list', 'customers/tenants', ...inventoryRoutes, 'accounts/apple-balances', 'orders/gpt', 'orders/claude'];
  for (const width of [1440, 768, 390, 320]) for (const dark of [false, true]) {
    await t.test(`${width}px ${dark ? 'dark' : 'light'}`, { timeout: 60_000 }, async () => {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      if (offline) await interceptDesign(page.context(), { localFixtures: fixture });
      page.setDefaultTimeout(6000);
      await page.route('**/*', route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.origin !== origin || !['GET', 'HEAD'].includes(request.method())) return route.abort();
        const data = url.pathname.startsWith('/api/local/') && fixture[url.pathname.slice('/api/local/'.length)];
        return data ? route.fulfill({ json: data }) : (offline ? route.fallback() : route.continue());
      });
      const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const inspect = () => page.locator('#main .pagination').evaluate(n => {
        const outer = n.getBoundingClientRect();
        const controls = n.querySelector('.pagination-controls');
        const bounds = controls.getBoundingClientRect();
        const strip = n.querySelector('.pagination-pages')?.getBoundingClientRect();
        const active = n.querySelector('[aria-current="page"]')?.getBoundingClientRect();
        const outside = [...controls.querySelectorAll('select, button, summary')].filter(x => {
          if (!x.getClientRects().length) return false;
          const r = x.getBoundingClientRect(); return r.left < outer.left || r.right > outer.right;
        }).map(x => x.getAttribute('aria-label') || x.textContent.trim());
        const viewport = document.querySelector('#main .table-viewport');
        const filters = document.querySelector('#main :is(#inventory-list-query, #apple-list-search)')?.closest('.toolbar');
        const inventoryGaps = filters && viewport ? (() => {
          const compact = filters.closest('.inventory-list-controls[data-compact]');
          const boxes = [...(compact || filters).querySelectorAll('input, select, button')]
            .filter(control => control.checkVisibility() && !control.closest('.tabs')).map(control => control.getBoundingClientRect());
          const bounds = compact?.getBoundingClientRect();
          return {
            top: Math.min(...boxes.map(box => box.top)) - (bounds?.top ?? filters.previousElementSibling.getBoundingClientRect().bottom),
            bottom: (bounds?.bottom ?? viewport.getBoundingClientRect().top) - Math.max(...boxes.map(box => box.bottom))
          };
        })() : null;
        return { outerWidth: outer.width, controlsWidth: bounds.width, controlsOutside: bounds.left < outer.left || bounds.right > outer.right,
          outside, page: Number(n.dataset.page),
          activeClipped: !!strip?.width && (active.left < strip.left - 1 || active.right > strip.right + 1),
          pages: Math.max(1, Math.ceil(Number(n.dataset.total) / Number(n.dataset.pageSize))),
          numericButtons: n.querySelectorAll('.pagination-pages button').length,
          pageOverflow: document.documentElement.scrollWidth > innerWidth,
          tableHeight: viewport?.getBoundingClientRect().height,
          tableScrollsVertically: viewport && viewport.scrollHeight > viewport.clientHeight + 1,
          inventoryGaps };
      });
      try {
        await page.goto(origin + '/#/customers/list');
        if (dark) await toggleDesignTheme(page);
        for (const route of routes) {
          await page.evaluate(route => { location.hash = '#/' + route; }, route);
          await page.locator(`#main[data-layout-route="${route}"]`).waitFor();
          await page.locator('#main tr[data-row-id]').first().waitFor();
          await settle();
          if (inventoryRoutes.includes(route) || route === 'accounts/apple-balances') {
            const region = page.locator(`[data-page-region="${route}"]`);
            assert.equal(await region.locator('.summary-strip').count(), 0, route);
            const panel = region.locator(':scope > .panel').first();
            assert(await panel.evaluate(node => Math.abs(node.getBoundingClientRect().top - node.parentElement.getBoundingClientRect().top) <= 1),
              `${route} 的列表面板应紧贴内容区顶部`);
            const activeTab = panel.locator('.content-toolbar [role="tab"][aria-selected="true"]');
            const viewSelect = panel.locator('#inventory-view-tab');
            if (await viewSelect.isVisible()) {
              assert.equal(await viewSelect.inputValue(), await activeTab.getAttribute('data-tab'), route);
              assert.equal((await viewSelect.locator('option:checked').innerText()).replace(/\s+/g, ''),
                (await activeTab.textContent()).replace(/\s+/g, ''), route + ' 分类下拉保留视图名称和数量');
            } else {
              assert(await activeTab.locator('.tab-count').isVisible(), route);
              if (width > 900 && route.startsWith('mailboxes/')) {
                assert(await panel.getByRole('tablist').evaluate(tabs => tabs.scrollWidth <= tabs.clientWidth + 1),
                  route + ' 展开的库存页签均可见');
              }
            }
          }
          if (route === 'customers/list') {
            const title = await page.locator('.topbar-page-title h1').evaluate(n => ({ height: n.getBoundingClientRect().height, line: parseFloat(getComputedStyle(n).lineHeight) }));
            assert(title.height <= title.line + 1, '短页面标题不应被右侧按钮挤成两行');
          }
          const first = await inspect();
          if (first.controlsOutside || first.outside.length) {
            if (output) await page.screenshot({ path: join(output, `pagination-before-${width}-${dark ? 'dark' : 'light'}.png`) });
          }
          assert(!first.pageOverflow && !first.controlsOutside && !first.outside.length && !first.activeClipped, `${route}: ${JSON.stringify(first)}`);
          const lastPage = first.pages;
          assert(first.numericButtons <= 7, `${route}: 页码按钮过多`);
          if (lastPage > 1) {
            const number = page.locator(`#main .pagination button[data-page="${lastPage}"]`);
            if (await number.isVisible()) await number.click();
            else {
              await page.locator('#main .pagination summary').click();
              const target = page.locator('#main [data-pagination-target]');
              await target.fill(String(lastPage));
              await target.press('Enter');
            }
          }
          await settle();
          const last = await inspect();
          assert.equal(last.page, lastPage);
          assert(!last.controlsOutside && !last.outside.length && !last.pageOverflow && !last.activeClipped, `${route}: ${JSON.stringify(last)}`);
          if (width > 900) {
            assert(Math.abs(last.tableHeight - first.tableHeight) <= 1, `${route}: 末页表格突然缩小`);
          } else {
            assert(!first.tableScrollsVertically && !last.tableScrollsVertically, `${route}: 窄屏表格应随页面纵向滚动`);
            assert(last.tableHeight <= first.tableHeight + 1, `${route}: 手机末页不应保留空白卡片高度`);
          }
          if (route === 'customers/list') {
            await page.locator('#main .pagination button[aria-label="上一页"]').press('Enter');
            await settle();
            const previous = await inspect();
            assert.equal(previous.page, lastPage - 1);
            assert(!previous.activeClipped && !previous.outside.length);
            await page.locator('#main .pagination button[aria-label="下一页"]').press('Enter');
            await settle();
            assert.equal((await inspect()).page, lastPage);
          }
          if (output && route === 'customers/list') await page.screenshot({ path: join(output, `pagination-after-${width}-${dark ? 'dark' : 'light'}.png`) });
          const detail = page.locator('#main tbody tr').first().getByRole('button', { name: /^(详情|记录)$/ });
          if (await detail.count()) {
            await detail.first().click();
            await page.locator('#drawer[open]').waitFor();
            const drawer = await page.locator('#drawer').evaluate(n => ({
              overflow: n.scrollWidth > n.clientWidth,
              width: n.getBoundingClientRect().width,
              footer: n.querySelector('.drawer-footer')?.getBoundingClientRect().bottom,
              outside: [...n.querySelectorAll('input:not([type=hidden]),select,textarea')].filter(x => x.getClientRects().length).filter(x => {
                const r = x.getBoundingClientRect();return r.left < 0 || r.right > innerWidth + 1;
              }).map(x => x.id)
            }));
            assert(!drawer.overflow && !drawer.outside.length && drawer.footer <= 901, `${route}: ${JSON.stringify(drawer)}`);
            await page.locator('#drawer button[data-action="drawer-close"]').last().click();
          }
          const search = page.locator('#main .search-field input').first();
          let empty = null;
          if (await search.count()) {
            await search.fill('layout-no-match-190736');
            await page.locator('#main tr[data-row-id]').first().waitFor({ state: 'detached' });
            await settle();
            if (await page.locator('#main .pagination').count()) {
              empty = await inspect();
              assert(!empty.controlsOutside && !empty.outside.length && !empty.pageOverflow && !empty.activeClipped);
              assert.equal(empty.page, 1);
              assert.equal(await page.locator('#main .pagination button[data-pagination-page]').count(), 0);
              const viewport = page.locator('#main .table-viewport:visible').first();
              const center = async () => {
                const position = await emptyTableCenter(viewport);
                for (const { x, y, visible } of [position.start, position.end])
                  assert(visible && Math.abs(x) <= 1 && Math.abs(y) <= 1,
                    `${route}: 空状态须在可见表身水平和垂直居中 ${JSON.stringify(position)}`);
                return position;
              };
              empty.center = await center();
              if (route === 'mailboxes/google' && width === 1440 && !dark) {
                assert(empty.center.scroll > 0 && empty.center.start.withinWindow);
                await page.setViewportSize({ width: 1280, height: 650 });
                await settle();
                const shorter = await center();
                assert(shorter.scroll > 0 && shorter.start.withinWindow && shorter.start.bodyHeight < empty.center.start.bodyHeight);
                await page.setViewportSize({ width, height: 900 });
                await settle();
              }
            }
            await search.fill('');
            await page.locator('#main tr[data-row-id]').first().waitFor();
          }
          if (inventoryRoutes.includes(route) || route === 'accounts/apple-balances') for (const [state, layout] of Object.entries({ first, last, empty })) {
            const gaps = layout?.inventoryGaps;
            assert(gaps && Math.abs(gaps.top - 12) <= 1 && Math.abs(gaps.bottom - 12) <= 1,
              `${route}/${state} 库存工具栏实际留白应为上下各 12px，实测 ${JSON.stringify(gaps)}`);
          }
          results.push({ route, width, theme: dark ? 'dark' : 'light', first, last, empty });
        }
        if (output) await page.screenshot({ path: join(output, `dense-lists-${width}-${dark ? 'dark' : 'light'}.png`) });
      } finally { await page.close(); }
    });
  }
  if (output) await writeFile(join(output, 'dense-list-results.json'), JSON.stringify(results, null, 2));
});
