export async function clickMailboxCommand(page, name) {
  const toolbar = page.locator('#ops-mailbox-pool .mailbox-pool-toolbar');
  await toolbar.waitFor();
  const button = toolbar.getByRole('button', { name, exact: true });
  if (await button.isVisible()) return button.click();
  await toolbar.getByRole('button', { name: '邮箱池更多操作', exact: true }).click();
  await page.getByRole('menuitem', { name, exact: true }).click();
}

export async function selectMailboxFilter(page, field, value) {
  const pool = page.locator('#ops-mailbox-pool');
  const select = pool.locator('#ops-mailbox-filter-' + field);
  if (await select.isVisible()) return select.selectOption(value);
  if (await select.inputValue() === value) return;
  const name = await select.getAttribute('aria-label');
  const current = await select.locator('option:checked').textContent();
  const option = await select.locator(`option[value="${value}"]`).textContent();
  await pool.getByRole('button', { name: '邮箱池更多操作', exact: true }).click();
  await page.getByRole('menuitem', { name: name + ' · ' + current, exact: true }).click();
  await page.getByRole('menuitem', { name: option, exact: true }).click();
}
