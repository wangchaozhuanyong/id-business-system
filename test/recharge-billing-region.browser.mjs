import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { after, before, test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { prepareCodexdaichong } from '../modules/recharge/codexdaichong/prepare.mjs';

// check-ui-contract 会把所有 browser 用例一次性传给 node --test，此时 argv[2] 是另一个测试文件。
// 只认显式的 stripe-payment.js 路径或 ID_CODEXDAICHONG_STRIPE_FILE；都没有且默认产物不存在时，
// 在 .runtime 下 prepare 一份（CI 不生成 .runtime/codexdaichong）。
const override = process.argv.slice(2).find(name => name.endsWith('stripe-payment.js'));
const runtimeRoot = fileURLToPath(new URL('../.runtime/', import.meta.url));
const defaultPrepared = fileURLToPath(new URL('../.runtime/codexdaichong/stripe-payment.js', import.meta.url));
let preparedDir = null;
let file = process.env.ID_CODEXDAICHONG_STRIPE_FILE || override || defaultPrepared;
if (!existsSync(file)) {
  await mkdir(runtimeRoot, { recursive: true });
  preparedDir = join(runtimeRoot, `billing-region-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`);
  try {
    await prepareCodexdaichong(preparedDir);
  } catch (error) {
    preparedDir = null;
    throw new Error('需要先准备充值引擎（本地可执行 npm run prepare:codexdaichong）：' + String(error.message).slice(0, 160));
  }
  file = join(preparedDir, 'stripe-payment.js');
}
const source = await readFile(file, 'utf8');
function section(first, next) {
  const start = source.indexOf(first);
  const end = source.indexOf(next, start + first.length);
  assert(start >= 0 && end > start, first);
  return source.slice(start, end);
}

const selection = section('const OPENAI_BILLING_FIELD_SELECTORS', 'async function resolveElementTag')
  + section('const US_STATE_LABELS', 'async function fillInputLocator')
  + section('const BILLING_REGION_WAIT_MS', 'async function fillBillingByDomOrder');
let browser;
before(async () => { browser = await chromium.launch(); });
after(async () => {
  await browser?.close();
  if (preparedDir) await rm(preparedDir, { recursive: true, force: true });
});

async function withPage(html, check) {
  const page = await browser.newPage({ offline: true });
  try {
    await page.setContent(html);
    await check(page);
  } finally {
    await page.close();
  }
}

const VM_SHIM = "function automationTimeout(fallback) { return fallback; }\nasync function verifyCardNumberInput() { return true; }\n";
const region = runInNewContext(VM_SHIM + selection + '({ selectBillingRegions, selectBillingRegion, billingRegionMatches });');
const states = [
  '<option value="NY">New York</option>',
  '<option value="DE">Delaware</option>'
].join('');
const country = `<label>Country or region<select name="country">
  <option value="CA">Canada</option><option value="US">United States</option>
</select></label>`;

test('native state is found after country replaces its choices', async () => {
  await withPage(`<form>${country}<div id="state"></div></form><script>
    document.querySelector('select').onchange = () => setTimeout(() => {
      document.querySelector('#state').innerHTML = '<label>State<select autocomplete="billing address-level1">${states}</select></label>';
    }, 120);
  </script>`, async page => {
    const started = performance.now();
    assert.equal(await region.selectBillingRegions(page, { state: 'DE' }, Date.now() + 4000), null);
    assert.equal(await page.getByRole('combobox', { name: 'State' }).inputValue(), 'DE');
    assert(performance.now() - started < 3000);
  });
});

test('custom selectors use the associated popup in the control frame', async () => {
  await withPage('<div role="listbox"><div role="option">United States</div><div role="option">Delaware</div></div><iframe></iframe>', async page => {
    const frame = page.frames().find(frame => frame !== page.mainFrame());
    await frame.setContent(`
      <div role="listbox"><div role="option">United States</div></div>
      <button role="combobox" aria-label="Country or region" aria-controls="country" aria-expanded="false">Canada</button>
      <div id="country" role="listbox" hidden><div role="option">United States</div></div>
      <div id="state-slot"></div>
      <script>
        function bind(trigger, popup, choice, after) {
          trigger.onclick = () => { popup.hidden = false; trigger.setAttribute('aria-expanded', 'true'); };
          popup.firstElementChild.onclick = () => {
            trigger.textContent = choice;
            trigger.setAttribute('aria-expanded', 'false');
            popup.hidden = true;
            after?.();
          };
        }
        const trigger = document.querySelector('button');
        bind(trigger, document.querySelector('#country'), 'United States', () => {
          document.querySelector('#state-slot').innerHTML = '<button aria-haspopup="listbox" aria-label="State / Province" aria-controls="province" aria-expanded="false">New York</button><div id="province" role="listbox" hidden><div role="option">Delaware</div></div>';
          bind(document.querySelector('#state-slot button'), document.querySelector('#province'), 'Delaware');
        });
      </script>`);
    const started = performance.now();
    assert.equal(await region.selectBillingRegions(page, { state: 'DE' }, Date.now() + 4000), null);
    assert.equal(await frame.getByRole('button', { name: 'State / Province' }).innerText(), 'Delaware');
    assert(performance.now() - started < 3000);
  });
});

test('a timed-out picker does not click an option that appears afterward', async () => {
  await withPage(`<button role="combobox" aria-label="State" aria-controls="region" aria-expanded="false">New York</button>
    <div id="region" role="listbox" hidden></div><script>
    const trigger = document.querySelector('button');
    trigger.onclick = () => {
      trigger.setAttribute('aria-expanded', 'true');
      document.querySelector('#region').hidden = false;
    };
  </script>`, async page => {
    assert.equal(await region.selectBillingRegion(page, 'state', ['Delaware', 'DE'], Date.now() + 250), false);
    await page.evaluate(() => {
      const option = document.createElement('div');
      option.setAttribute('role', 'option');
      option.textContent = 'Delaware';
      option.onclick = () => { document.querySelector('button').textContent = 'Delaware'; };
      document.querySelector('#region').append(option);
    });
    await page.waitForTimeout(150);
    assert.equal(await page.getByRole('combobox', { name: 'State' }).innerText(), 'New York');
  });
});

test('clicking an option without committing its value does not count as selection', async () => {
  await withPage(`<button role="combobox" aria-label="State" aria-controls="region" aria-expanded="false">New York</button>
    <div id="region" role="listbox" hidden><div role="option">Delaware</div></div><script>
    const trigger = document.querySelector('button');
    const list = document.querySelector('#region');
    trigger.onclick = () => { list.hidden = false; trigger.setAttribute('aria-expanded', 'true'); };
    list.firstElementChild.onclick = () => { list.hidden = true; trigger.setAttribute('aria-expanded', 'false'); };
  </script>`, async page => {
    assert.equal(await region.selectBillingRegion(page, 'state', ['Delaware', 'DE'], Date.now() + 600), false);
    assert.equal(await page.getByRole('combobox', { name: 'State' }).innerText(), 'New York');
  });
});

test('typeahead text and a conflicting submitted value do not pass readback', async () => {
  await withPage('<input role="combobox" aria-label="State" value="Delaware" aria-controls="states" aria-expanded="false"><div id="states" role="listbox" hidden></div>', async page => {
    const target = ['Delaware', 'DE'];
    assert.equal(await region.billingRegionMatches(page, 'state', target), false);
    const field = page.getByRole('combobox', { name: 'State' });
    await field.evaluate(node => { node.dataset.value = 'NY'; });
    assert.equal(await region.billingRegionMatches(page, 'state', target), false);
    await field.evaluate(node => { node.dataset.value = 'DE'; });
    assert.equal(await region.billingRegionMatches(page, 'state', target), true);
  });
});

test('a listbox elsewhere in the same frame is not a fallback for the billing field', async () => {
  await withPage(`<button role="combobox" aria-label="State" aria-expanded="false">New York</button>
    <div role="listbox" id="unrelated"><div role="option">Delaware</div></div><script>
    const trigger = document.querySelector('button');
    trigger.onclick = () => { trigger.setAttribute('aria-expanded', 'true'); };
    document.querySelector('#unrelated').onclick = () => { document.body.dataset.clicked = 'yes'; };
  </script>`, async page => {
    assert.equal(await region.selectBillingRegion(page, 'state', ['Delaware', 'DE'], Date.now() + 600), false);
    assert.equal(await page.locator('body').getAttribute('data-clicked'), null);
  });
});

test('country and state from different frames cannot satisfy one address', async () => {
  await withPage(`${country}<iframe></iframe>`, async page => {
    const field = page.getByRole('combobox', { name: 'Country or region' });
    await field.selectOption('US');
    const frame = page.frames().find(frame => frame !== page.mainFrame());
    await frame.setContent('<label>State<select autocomplete="billing address-level1"><option value="DE">Delaware</option></select></label>');
    assert.equal(await region.selectBillingRegions(page, { state: 'DE' }, Date.now() + 450), 'state');
  });
});

test('a neighboring form cannot supply the missing billing state', async () => {
  await withPage(`<form>${country}</form><form><label>State<select autocomplete="address-level1"><option value="DE">Delaware</option></select></label></form>`, async page => {
    await page.getByRole('combobox', { name: 'Country or region' }).selectOption('US');
    assert.equal(await region.selectBillingRegions(page, { state: 'DE' }, Date.now() + 450), 'state');
  });
});

const billingAddress = { line1: '1 Test Street', city: 'Test City', postal_code: '19901', state: 'DE' };
const cardFixture = '<iframe srcdoc="<input>"></iframe>'.repeat(3);
const fillCard = runInNewContext(
  VM_SHIM +
  section('function normalizeCardExpiry', 'async function findVisibleInput')
  + section('async function typeIntoFrameLocator', 'function isOpenAiCustomCheckout')
  + 'fillCardFieldsOpenAiCheckout', {
    prepareCheckoutCardSection: async () => {},
    console: { log() {} }
  });
const billingFixture = `
  <label>全名（可选）<input value="Optional name"></label>
  <section><h2>账单地址</h2><label>全名<input></label>
  ${country}<div id="address"></div><div id="details"></div></section>
  <script>
    document.querySelector('select[name=country]').onchange = () => {
      document.querySelector('#address').innerHTML = '<label>地址<input></label>';
      document.querySelector('#address input').oninput = () => setTimeout(() => {
        document.querySelector('#details').innerHTML = '<label>城市<input></label><label>邮编<input></label>'
          + '<label>地址第 2 行<input></label><label>州<select>${states}</select></label>';
        document.querySelector('#details select').onchange = () => {
          document.querySelector('label input').value = 'Optional name';
          document.querySelector('section > label input').value = '';
        };
      }, 120);
    };
  </script>`;

function billingHarness(context = {}) {
  return runInNewContext(VM_SHIM + selection
    + section('const OPENAI_BILLING_TEXT', 'async function findBillingControl')
    + section('async function fillOpenAiCheckoutBilling', 'const BILLING_FULL_NAME_SELECTORS')
    + 'fillOpenAiCheckoutBilling', {
    console: { log() {}, warn() {} },
    readCheckoutDueAmount: async () => null,
    ensureCheckoutTaxFreeAmount: async () => ({ ok: true }),
    resolveBillingDueResult: async () => ({}),
    ...context
  });
}

for (const plan of ['Plus', 'Pro100', 'Pro200', 'Pro500']) {
  test(`${plan} fills the expanded Chinese billing form on the first pass`, async () => {
    for (let attempt = 1; attempt <= 3; attempt++) {
      await withPage(cardFixture + billingFixture, async page => {
        const messages = [];
        const started = performance.now();
        const card = await fillCard(page, { number: '4242424242424242', expiry: '1230', cvc: '123' }, 5000);
        assert.equal(card.ok, true);
        const billingStarted = performance.now();
        const fill = billingHarness({ console: { log: msg => messages.push(msg) } });
        const result = await fill(page, billingAddress, 'Billing Name');
        assert.equal(result.ok, true, result.error);
        assert.equal(await page.getByLabel('全名', { exact: true }).inputValue(), 'Billing Name');
        assert.equal(await page.getByLabel('全名（可选）', { exact: true }).inputValue(), 'Optional name');
        assert.equal(await page.getByLabel('地址第 2 行', { exact: true }).inputValue(), '');
        assert.equal(await page.getByLabel('城市', { exact: true }).inputValue(), billingAddress.city);
        assert.equal(await page.getByLabel('邮编', { exact: true }).inputValue(), billingAddress.postal_code);
        assert.equal(messages.some(message => message.includes('仍需补填')), false);
        const billingElapsed = Math.round(performance.now() - billingStarted);
        const total = Math.round(performance.now() - started);
        assert(billingElapsed < 7000, `Billing took ${billingElapsed}ms`);
        assert(total < 15000, `Card and billing took ${total}ms`);
        console.log(`[fixture] ${plan} ${attempt}/3 billing=${billingElapsed}ms total=${total}ms`);
      });
    }
  });
}

test('a state that resets after typing cannot reach the amount guard', async () => {
  await withPage(billingFixture, async page => {
    await page.evaluate(() => {
      document.addEventListener('input', event => {
        const state = document.querySelector('#details select');
        if (event.target.matches('#details input') && state) state.value = 'NY';
      });
      document.addEventListener('blur', event => {
        if (event.target.matches('#details input') && event.target.value) event.target.value = '';
      }, true);
    });
    let amountChecks = 0;
    const fill = billingHarness({
      ensureCheckoutTaxFreeAmount: async () => { amountChecks++; return { ok: true }; }
    });
    const result = await fill(page, billingAddress, 'Billing Name');
    assert.equal(result.ok, false);
    assert.match(result.error, /city|postal/);
    assert.equal(amountChecks, 0);
  });
});

test('a redraw after the postal write repairs only the changed billing name', async () => {
  await withPage(billingFixture, async page => {
    await page.evaluate(() => {
      window.billingWrites = [];
      document.querySelector('section').addEventListener('input', event => {
        window.billingWrites.push(event.target.parentElement.textContent.trim());
      });
      document.querySelector('section').addEventListener('blur', event => {
        if (event.target.parentElement.textContent.trim() === '邮编') {
          document.querySelector('section > label input').value = '';
        }
      }, true);
    });
    let checked = false;
    const fill = billingHarness({
      readCheckoutDueAmount: async () => ({ amount: 112, currency: 'PHP' }),
      ensureCheckoutTaxFreeAmount: async (candidate, address, baseline) => {
        assert.equal(candidate, page);
        assert.deepEqual(address, billingAddress);
        assert.equal(baseline, 112);
        assert.equal(await page.getByLabel('全名', { exact: true }).inputValue(), 'Billing Name');
        checked = true;
        return { ok: true };
      }
    });
    assert.equal((await fill(page, billingAddress, 'Billing Name')).ok, true);
    assert.equal(checked, true);
    const writes = await page.evaluate(() => window.billingWrites);
    assert.equal(writes.filter(label => label === '全名').length, 2);
    assert.equal(writes.filter(label => label === '邮编').length, 1);
  });
});

test('checkout shortcut requires a live card input on the current checkout', async () => {
  const isReady = runInNewContext(section('async function isCustomCheckoutCardReady', 'async function completeStripeCardPayment')
    + 'isCustomCheckoutCardReady', {
    URL,
    isHumanVerificationVisible: page => page.getByText('Verify you are human').isVisible(),
    require: () => ({ isCheckoutLoginGate: async () => false, hasVisibleLoginChrome: async () => false })
  });
  await withPage('<h1>Due today</h1><input type="email"><input autocomplete="cc-number" disabled>', async page => {
    const url = 'https://chatgpt.com/checkout/openai_llc/test123';
    const fixture = {
      url: () => url,
      locator: page.locator.bind(page),
      getByText: page.getByText.bind(page),
      frames: page.frames.bind(page),
      mainFrame: page.mainFrame.bind(page)
    };
    assert.equal(await isReady(fixture), false);
    await page.locator('[autocomplete="cc-number"]').evaluate(input => { input.disabled = false; });
    assert.equal(await isReady(fixture, url + 'other'), false);
    assert.equal(await isReady(fixture), true);
    await page.locator('body').evaluate(body => body.insertAdjacentHTML('beforeend', '<dialog open>Verify you are human</dialog>'));
    assert.equal(await isReady(fixture), false);
    await page.setContent('<h1>Due today</h1><p>Something went wrong</p><input autocomplete="cc-number">');
    assert.equal(await isReady(fixture), false);
  });
});
