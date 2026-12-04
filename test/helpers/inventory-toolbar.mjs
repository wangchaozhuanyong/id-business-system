import { settle } from './offline-design.mjs';

// Use the same visible control an operator gets at the current sidebar and viewport width.
export async function clickInventoryCommand(page, action) {
  const original = page.locator(`#main .panel [data-action="${action}"]`).first();
  await original.waitFor({ state: 'attached' });
  await settle(page);
  if (await original.isVisible()) return original.click();
  const desktop = page.getByRole('button', { name: '更多库存操作', exact: true });
  const trigger = await desktop.isVisible() ? desktop : original.locator('..').locator('[data-action="mobile-list-actions"]');
  await trigger.click();
  await page.getByRole('menuitem').and(page.locator(`[data-action="${action}"]`)).click();
}

export async function selectInventoryView(page, value) {
  const select = page.locator('#inventory-view-tab');
  await select.waitFor({ state: 'attached' });
  await settle(page);
  if (await select.isVisible()) return select.selectOption(value);
  await page.locator(`#main [data-action="inventory-tab"][data-tab="${value}"]`).click();
}
