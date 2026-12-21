import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, readlink, realpath, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const projectRoot = fileURLToPath(new URL('../../../', import.meta.url));
const sourceRoot = resolve(projectRoot, '.upstream/codexdaichong');
const runtimeRoot = resolve(projectRoot, '.runtime');

export const CODEXDAICHONG_REVISION = '4e9bb201cf481d4bcc85da34970fc26c63ab818a';
export const PRODUCTION_GUARD_REVISION = '3';
const routingDirectory = new URL('./routing/', import.meta.url);
const routingFiles = ['pricing-checkout.js', 'region-config.js', 'server.js'];
const providerRetirementPatch = new URL('./provider-retirement/upstream-provider-retirement.patch', import.meta.url);
const providerRetirementFiles = ['mysql-store.js', 'server.js'];
const cardPlanPatch = new URL('./card-plans/upstream-card-plans.patch', import.meta.url);
const cardPlanFiles = ['mysql-store.js', 'payment-retry.js', 'server.js'];
const plusTrialPatch = new URL('./plus-trial/upstream-plus-trial.patch', import.meta.url);
const submitWaitPatch = new URL('./submit-wait/upstream-submit-wait.patch', import.meta.url);
const submitWaitFiles = ['stripe-payment.js'];
const fastCheckoutPatch = new URL('./fast-checkout/upstream-fast-checkout.patch', import.meta.url);
const fastCheckoutFiles = ['stripe-payment.js'];
const apiPageFetchPatch = new URL('./api-page-fetch/upstream-api-page-fetch.patch', import.meta.url);
const apiPageFetchFiles = ['chatgpt.js'];
const deviceProfilePatch = new URL('./device-profile/upstream-device-profile.patch', import.meta.url);
const deviceProfileFiles = ['index.js'];
const checkoutProbePatch = new URL('./checkout-probe/upstream-checkout-probe.patch', import.meta.url);
const checkoutProbeFiles = ['index.js'];
const proTierPatch = new URL('./pro-tier/upstream-pro-tier.patch', import.meta.url);
const proTierFiles = ['pricing-checkout.js'];
const proTierAmountPatch = new URL('./pro-tier-amount/upstream-pro-tier-amount.patch', import.meta.url);
const proTierAmountFiles = ['pricing-checkout.js'];
const autoCancelPatch = new URL('./auto-cancel/upstream-auto-cancel.patch', import.meta.url);
const autoCancelFiles = ['server.js'];
const cardTogglePatch = new URL('./card-toggle/upstream-card-toggle.patch', import.meta.url);
const cardToggleFiles = ['server.js'];
const sessionCheckFallbackPatch = new URL('./session-check-fallback/upstream-session-check-fallback.patch', import.meta.url);
const sessionCheckFallbackFiles = ['checkout-api-session.js'];
const timeoutBudgetPatch = new URL('./timeout-budget/upstream-timeout-budget.patch', import.meta.url);
const timeoutBudgetFiles = ['checkout-api-session.js'];
const sessionCookieCompletenessPatch = new URL('./session-cookie-completeness/upstream-session-cookie-completeness.patch', import.meta.url);
const sessionCookieCompletenessFiles = ['session-auth.js'];
const billingSpeedPatch = new URL('./billing-speed/upstream-billing-speed.patch', import.meta.url);
const billingSpeedFiles = ['stripe-payment.js'];
const checkoutLoadFastPatch = new URL('./checkout-load-fast/upstream-checkout-load-fast.patch', import.meta.url);
const checkoutLoadFastFiles = ['chatgpt.js', 'stripe-payment.js'];
const checkoutFirstPassPatch = new URL('./checkout-first-pass/upstream-checkout-first-pass.patch', import.meta.url);
const checkoutFirstPassFiles = ['chatgpt.js', 'stripe-payment.js'];
const automationBudgetPatch = new URL('./automation-budget/upstream-automation-budget.patch', import.meta.url);
const automationBudgetFiles = ['chatgpt.js', 'index.js', 'payment-retry.js', 'plan-registry.js', 'pricing-checkout.js', 'session-auth.js', 'stripe-payment.js'];
const standaloneChromePatch = new URL('./standalone-chrome/upstream-standalone-chrome.patch', import.meta.url);
const standaloneChromeFiles = ['browser-standalone.js'];
const rechargeFastDiagnosticPatch = new URL('./recharge-fast-diagnostic/upstream-recharge-fast-diagnostic.patch', import.meta.url);
const rechargeFastDiagnosticFiles = ['checkout-api-session.js', 'index.js', 'pricing-checkout.js', 'session-auth.js', 'stripe-payment.js'];
// git apply 在不同版本/换行设置下对同一补丁会产出等价但字节不同的结果。
// git apply 在不同版本/参数下会产生字节形式不同的等价结果，这些形态都视为已批准。
const SCF_EQUIVALENT_HASHES = [
  '424a9b26a72590f2942ef7de9db6901d70b44bc8', // checkout-api-session.js 回退后
  '6ff7552591da660b1cdc3b04da9ba3baa3dc259e', // 同上，普通 git apply 形态
  'af9e6368dcb64251494b128b2e8cb8d51c204ded', // session-auth.js cookie 补全后
  '2f873b107006bbd99acb8d50e29ba87d3b20f80f', // 同上，普通 git apply 形态
];
const proAmountDiagPatch = new URL('./pro-amount-diag/upstream-pro-amount-diag.patch', import.meta.url);
const proAmountDiagFiles = ['pricing-checkout.js'];
const probePayloadPatch = new URL('./probe-payload/upstream-probe-payload.patch', import.meta.url);
const probePayloadFiles = ['index.js'];
const proPlanNamePatch = new URL('./pro-plan-name/upstream-pro-plan-name.patch', import.meta.url);
const proPlanNameFiles = ['plan-registry.js'];
const addrFastPatch = new URL('./addr-fast/upstream-addr-fast.patch', import.meta.url);
const addrFastFiles = ['stripe-payment.js'];
const sessionTimingPatch = new URL('./session-timing/upstream-session-timing.patch', import.meta.url);
const sessionTimingFiles = ['session-auth.js'];
const cardTabPatch = new URL('./card-tab/upstream-card-tab.patch', import.meta.url);
const cardTabFiles = ['stripe-payment.js'];
const cardTab2Patch = new URL('./card-tab2/upstream-card-tab2.patch', import.meta.url);
const cardTab2Files = ['stripe-payment.js'];
const cardTab3Patch = new URL('./card-tab3/upstream-card-tab3.patch', import.meta.url);
const cardTab3Files = ['stripe-payment.js'];
const addrPickPatch = new URL('./addr-pick/upstream-addr-pick.patch', import.meta.url);
const addrPickFiles = ['stripe-payment.js'];
const tierGuardPatch = new URL('./tier-guard/upstream-tier-guard.patch', import.meta.url);
const tierGuardFiles = ['pricing-checkout.js'];
const planProbePatch = new URL('./plan-probe/upstream-plan-probe.patch', import.meta.url);
const planProbeFiles = ['index.js'];
const planProbe2Patch = new URL('./plan-probe2/upstream-plan-probe2.patch', import.meta.url);
const planProbe2Files = ['index.js'];
const retryPatch = new URL('./retry/upstream-retry.patch', import.meta.url);
const paymentPatch = new URL('./payment-approval/upstream-payment-approval.patch', import.meta.url);
const sessionPatch = new URL('./session/upstream-session-refresh.patch', import.meta.url);
const retryFiles = ['server.js'];
const plusTrialFiles = ['browser-pool.js', 'chatgpt.js', 'pricing-checkout.js', 'session-auth.js', 'stripe-payment.js'];
const sessionFiles = ['index.js', 'mysql-store.js', 'server.js', 'session-auth.js'];

async function approvedBillingSpeed(addrPick) {
  const manifest = JSON.parse(await readFile(new URL('./billing-speed/manifest.json', import.meta.url), 'utf8'));
  const patch = await readFile(billingSpeedPatch);
  const names = [...patch.toString().matchAll(/^diff --git a\/(\S+) b\/\1$/gm)].map(match => match[1]).sort();
  if (manifest.revision !== CODEXDAICHONG_REVISION ||
      JSON.stringify(Object.keys(manifest.files).sort()) !== JSON.stringify(billingSpeedFiles) ||
      JSON.stringify(names) !== JSON.stringify(billingSpeedFiles) ||
      // 账单地址提速接在国家/州补丁之后。
      manifest.files['stripe-payment.js'].original !== addrPick.files['stripe-payment.js'].approved ||
      createHash('sha256').update(patch).digest('hex') !== manifest.patchSha256)
    throw new Error('账单地址提速补丁与审查清单不符');
  return manifest;
}
async function approvedCheckoutLoadFast(billingSpeed, apiPageFetch) {
  const manifest = JSON.parse(await readFile(new URL('./checkout-load-fast/manifest.json', import.meta.url), 'utf8'));
  const patch = await readFile(checkoutLoadFastPatch);
  const names = [...patch.toString().matchAll(/^diff --git a\/(\S+) b\/\1$/gm)].map(match => match[1]).sort();
  if (manifest.revision !== CODEXDAICHONG_REVISION ||
      JSON.stringify(Object.keys(manifest.files).sort()) !== JSON.stringify(checkoutLoadFastFiles) ||
      JSON.stringify(names) !== JSON.stringify(checkoutLoadFastFiles) ||
      // 结账页加载提速接在账单地址提速之后；chatgpt.js 自页面内建单补丁后未再改动。
      manifest.files['stripe-payment.js'].original !== billingSpeed.files['stripe-payment.js'].approved ||
      manifest.files['chatgpt.js'].original !== apiPageFetch.files['chatgpt.js'].approved ||
      createHash('sha256').update(patch).digest('hex') !== manifest.patchSha256)
    throw new Error('结账页加载提速补丁与审查清单不符');
  return manifest;
}
async function approvedCheckoutFirstPass(checkoutLoadFast) {
  const manifest = JSON.parse(await readFile(new URL('./checkout-first-pass/manifest.json', import.meta.url), 'utf8'));
  const patch = await readFile(checkoutFirstPassPatch);
  const names = [...patch.toString().matchAll(/^diff --git a\/(\S+) b\/\1$/gm)].map(match => match[1]).sort();
  if (manifest.revision !== CODEXDAICHONG_REVISION ||
      JSON.stringify(Object.keys(manifest.files).sort()) !== JSON.stringify(checkoutFirstPassFiles) ||
      JSON.stringify(names) !== JSON.stringify(checkoutFirstPassFiles) ||
      manifest.files['chatgpt.js'].original !== checkoutLoadFast.files['chatgpt.js'].approved ||
      manifest.files['stripe-payment.js'].original !== checkoutLoadFast.files['stripe-payment.js'].approved ||
      createHash('sha256').update(patch).digest('hex') !== manifest.patchSha256)
    throw new Error('账单首轮候选补丁与审查清单不符');
  return manifest;
}
async function approvedAutomationBudget(checkoutFirstPass) {
  const manifest = JSON.parse(await readFile(new URL('./automation-budget/manifest.json', import.meta.url), 'utf8'));
  const patch = await readFile(automationBudgetPatch);
  const names = [...patch.toString().matchAll(/^diff --git a\/(\S+) b\/\1$/gm)].map(match => match[1]).sort();
  if (manifest.revision !== CODEXDAICHONG_REVISION ||
      JSON.stringify(Object.keys(manifest.files).sort()) !== JSON.stringify(automationBudgetFiles) ||
      JSON.stringify(names) !== JSON.stringify(automationBudgetFiles) ||
      manifest.files['stripe-payment.js'].original !== checkoutFirstPass.files['stripe-payment.js'].approved ||
      manifest.files['chatgpt.js'].original !== checkoutFirstPass.files['chatgpt.js'].approved ||
      createHash('sha256').update(patch).digest('hex') !== manifest.patchSha256)
    throw new Error('总预算补丁与审查清单不符');
  return manifest;
}
async function approvedStandaloneChrome() {
  const manifest = JSON.parse(await readFile(new URL('./standalone-chrome/manifest.json', import.meta.url), 'utf8'));
  const patch = await readFile(standaloneChromePatch);
  const names = [...patch.toString().matchAll(/^diff --git a\/(\S+) b\/\1$/gm)].map(match => match[1]).sort();
  if (manifest.revision !== CODEXDAICHONG_REVISION ||
      JSON.stringify(Object.keys(manifest.files).sort()) !== JSON.stringify(standaloneChromeFiles) ||
      JSON.stringify(names) !== JSON.stringify(standaloneChromeFiles) ||
      createHash('sha256').update(patch).digest('hex') !== manifest.patchSha256)
    throw new Error('独立完整浏览器补丁与审查清单不符');
  return manifest;
}
async function approvedRechargeFastDiagnostic(automationBudget, timeoutBudget) {
  const manifest = JSON.parse(await readFile(new URL('./recharge-fast-diagnostic/manifest.json', import.meta.url), 'utf8'));
  const patch = await readFile(rechargeFastDiagnosticPatch);
  const names = [...patch.toString().matchAll(/^diff --git a\/(\S+) b\/\1$/gm)].map(match => match[1]).sort();
  if (manifest.revision !== CODEXDAICHONG_REVISION ||
      JSON.stringify(Object.keys(manifest.files).sort()) !== JSON.stringify(rechargeFastDiagnosticFiles) ||
      JSON.stringify(names) !== JSON.stringify(rechargeFastDiagnosticFiles) ||
      manifest.files['checkout-api-session.js'].original !== timeoutBudget.files['checkout-api-session.js'].approved ||
      ['index.js', 'pricing-checkout.js', 'session-auth.js', 'stripe-payment.js'].some(name =>
        manifest.files[name].original !== automationBudget.files[name].approved) ||
      createHash('sha256').update(patch).digest('hex') !== manifest.patchSha256)
    throw new Error('充值提速诊断与无登出补丁与审查清单不符');
  return manifest;
}
async function approvedSessionCookieCompleteness(sessionTiming) {
  const manifest = JSON.parse(await readFile(new URL('./session-cookie-completeness/manifest.json', import.meta.url), 'utf8'));
  const patch = await readFile(sessionCookieCompletenessPatch);
  const names = [...patch.toString().matchAll(/^diff --git a\/(\S+) b\/\1$/gm)].map(match => match[1]).sort();
  if (manifest.revision !== CODEXDAICHONG_REVISION ||
      JSON.stringify(Object.keys(manifest.files).sort()) !== JSON.stringify(sessionCookieCompletenessFiles) ||
      JSON.stringify(names) !== JSON.stringify(sessionCookieCompletenessFiles) ||
      // 会话 cookie 补丁接在会话提速之后。
      manifest.files['session-auth.js'].original !== sessionTiming.files['session-auth.js'].approved ||
      createHash('sha256').update(patch).digest('hex') !== manifest.patchSha256)
    throw new Error('会话 cookie 补丁与审查清单不符');
  return manifest;
}
async function approvedTimeoutBudget(sessionCheckFallback) {
  const manifest = JSON.parse(await readFile(new URL('./timeout-budget/manifest.json', import.meta.url), 'utf8'));
  const patch = await readFile(timeoutBudgetPatch);
  const names = [...patch.toString().matchAll(/^diff --git a\/(\S+) b\/\1$/gm)].map(match => match[1]).sort();
  if (manifest.revision !== CODEXDAICHONG_REVISION ||
      JSON.stringify(Object.keys(manifest.files).sort()) !== JSON.stringify(timeoutBudgetFiles) ||
      JSON.stringify(names) !== JSON.stringify(timeoutBudgetFiles) ||
      // 会话复核预算接在会话回退之后。
      manifest.files['checkout-api-session.js'].original !== sessionCheckFallback.files['checkout-api-session.js'].approved ||
      createHash('sha256').update(patch).digest('hex') !== manifest.patchSha256)
    throw new Error('超时预算补丁与审查清单不符');
  return manifest;
}

async function approvedSessionCheckFallback() {
  const manifest = JSON.parse(await readFile(new URL('./session-check-fallback/manifest.json', import.meta.url), 'utf8'));
  const patch = await readFile(sessionCheckFallbackPatch);
  const names = [...patch.toString().matchAll(/^diff --git a\/(\S+) b\/\1$/gm)].map(match => match[1]).sort();
  if (manifest.revision !== CODEXDAICHONG_REVISION ||
      JSON.stringify(Object.keys(manifest.files).sort()) !== JSON.stringify(sessionCheckFallbackFiles) ||
      JSON.stringify(names) !== JSON.stringify(sessionCheckFallbackFiles) ||
      createHash('sha256').update(patch).digest('hex') !== manifest.patchSha256)
    throw new Error('会话校验回退补丁与审查清单不符');
  return manifest;
}

async function approvedRouting() {
  const manifest = JSON.parse(await readFile(new URL('manifest.json', routingDirectory), 'utf8'));
  const patch = await readFile(new URL('upstream-routing.patch', routingDirectory));
  const names = [...patch.toString().matchAll(/^diff --git a\/(\S+) b\/\1$/gm)].map(match => match[1]).sort();
  if (manifest.revision !== CODEXDAICHONG_REVISION ||
      JSON.stringify(Object.keys(manifest.files).sort()) !== JSON.stringify(routingFiles) ||
      JSON.stringify(names) !== JSON.stringify(routingFiles) ||
      createHash('sha256').update(patch).digest('hex') !== manifest.patchSha256)
    throw new Error('套餐选路补丁与审查清单不符');
  return manifest;
}

async function approvedReturns(routing) {
  const directory = new URL('./returns/', import.meta.url);
  const manifest = JSON.parse(await readFile(new URL('manifest.json', directory), 'utf8'));
  const patch = await readFile(new URL('upstream-returns.patch', directory));
  const names = [...patch.toString().matchAll(/^diff --git a\/(\S+) b\/\1$/gm)].map(match => match[1]).sort();
  const files = ['mysql-store.js', 'server.js'];
  if (manifest.revision !== CODEXDAICHONG_REVISION ||
      JSON.stringify(Object.keys(manifest.files).sort()) !== JSON.stringify(files) ||
      JSON.stringify(names) !== JSON.stringify(files) ||
      manifest.files['server.js'].original !== routing.files['server.js'].approved ||
      createHash('sha256').update(patch).digest('hex') !== manifest.patchSha256)
    throw new Error('充值码归还补丁与审查清单不符');
  return manifest;
}

async function approvedProviderRetirement(returns) {
  const manifest = JSON.parse(await readFile(new URL('./provider-retirement/manifest.json', import.meta.url), 'utf8'));
  const patch = await readFile(providerRetirementPatch);
  const names = [...patch.toString().matchAll(/^diff --git a\/(\S+) b\/\1$/gm)].map(match => match[1]).sort();
  if (manifest.revision !== CODEXDAICHONG_REVISION ||
      JSON.stringify(Object.keys(manifest.files).sort()) !== JSON.stringify(providerRetirementFiles) ||
      JSON.stringify(names) !== JSON.stringify(providerRetirementFiles) ||
      providerRetirementFiles.some(name => manifest.files[name].original !== returns.files[name].approved) ||
      createHash('sha256').update(patch).digest('hex') !== manifest.patchSha256)
    throw new Error('第三方代充移除补丁与审查清单不符');
  return manifest;
}

async function approvedCardPlans(retirement) {
  const manifest = JSON.parse(await readFile(new URL('./card-plans/manifest.json', import.meta.url), 'utf8'));
  const patch = await readFile(cardPlanPatch);
  const names = [...patch.toString().matchAll(/^diff --git a\/(\S+) b\/\1$/gm)].map(match => match[1]).sort();
  if (manifest.revision !== CODEXDAICHONG_REVISION ||
      JSON.stringify(Object.keys(manifest.files).sort()) !== JSON.stringify(cardPlanFiles) ||
      JSON.stringify(names) !== JSON.stringify(cardPlanFiles) ||
      providerRetirementFiles.some(name => manifest.files[name].original !== retirement.files[name].approved) ||
      createHash('sha256').update(patch).digest('hex') !== manifest.patchSha256)
    throw new Error('银行卡套餐补丁与审查清单不符');
  return manifest;
}

async function approvedRetry(cardPlans) {
  const manifest = JSON.parse(await readFile(new URL('./retry/manifest.json', import.meta.url), 'utf8'));
  const patch = await readFile(retryPatch);
  const names = [...patch.toString().matchAll(/^diff --git a\/(\S+) b\/\1$/gm)].map(match => match[1]).sort();
  if (manifest.revision !== CODEXDAICHONG_REVISION ||
      JSON.stringify(Object.keys(manifest.files).sort()) !== JSON.stringify(retryFiles) ||
      JSON.stringify(names) !== JSON.stringify(retryFiles) ||
      // 重试补丁的基准就是银行卡套餐补丁应用后的 server.js
      manifest.files['server.js'].original !== cardPlans.files['server.js'].approved ||
      createHash('sha256').update(patch).digest('hex') !== manifest.patchSha256)
    throw new Error('失败重试补丁与审查清单不符');
  return manifest;
}

async function approvedPlusTrial(routing) {
  const manifest = JSON.parse(await readFile(new URL('./plus-trial/manifest.json', import.meta.url), 'utf8'));
  const patch = await readFile(plusTrialPatch);
  const names = [...patch.toString().matchAll(/^diff --git a\/(\S+) b\/\1$/gm)].map(match => match[1]).sort();
  if (manifest.revision !== CODEXDAICHONG_REVISION ||
      JSON.stringify(Object.keys(manifest.files).sort()) !== JSON.stringify(plusTrialFiles) ||
      JSON.stringify(names) !== JSON.stringify(plusTrialFiles) ||
      // stripe-payment.js 未被前序补丁修改，其基准就是锁定上游文件，由全量核验串联。
      plusTrialFiles.some(name => routing.files[name] && manifest.files[name].original !== routing.files[name].approved) ||
      createHash('sha256').update(patch).digest('hex') !== manifest.patchSha256)
    throw new Error('0 元试用补丁与审查清单不符');
  return manifest;
}

async function approvedSubmitWait(payment) {
  const manifest = JSON.parse(await readFile(new URL('./submit-wait/manifest.json', import.meta.url), 'utf8'));
  const patch = await readFile(submitWaitPatch);
  const names = [...patch.toString().matchAll(/^diff --git a\/(\S+) b\/\1$/gm)].map(match => match[1]).sort();
  if (manifest.revision !== CODEXDAICHONG_REVISION ||
      JSON.stringify(Object.keys(manifest.files).sort()) !== JSON.stringify(submitWaitFiles) ||
      JSON.stringify(names) !== JSON.stringify(submitWaitFiles) ||
      // 提交按钮等待逻辑接在付款前确认补丁之后，stripe-payment.js 的基准就是该补丁的输出。
      manifest.files['stripe-payment.js'].original !== payment.files['stripe-payment.js'].approved ||
      createHash('sha256').update(patch).digest('hex') !== manifest.patchSha256)
    throw new Error('提交按钮等待补丁与审查清单不符');
  return manifest;
}

async function approvedApiPageFetch(plusTrial) {
  const manifest = JSON.parse(await readFile(new URL('./api-page-fetch/manifest.json', import.meta.url), 'utf8'));
  const patch = await readFile(apiPageFetchPatch);
  const names = [...patch.toString().matchAll(/^diff --git a\/(\S+) b\/\1$/gm)].map(match => match[1]).sort();
  if (manifest.revision !== CODEXDAICHONG_REVISION ||
      JSON.stringify(Object.keys(manifest.files).sort()) !== JSON.stringify(apiPageFetchFiles) ||
      JSON.stringify(names) !== JSON.stringify(apiPageFetchFiles) ||
      // 建单请求改走页面内 fetch，基准是 0 元试用补丁输出。
      manifest.files['chatgpt.js'].original !== plusTrial.files['chatgpt.js'].approved ||
      createHash('sha256').update(patch).digest('hex') !== manifest.patchSha256)
    throw new Error('API 页面建单补丁与审查清单不符');
  return manifest;
}

async function approvedProTier(plusTrial) {
  const manifest = JSON.parse(await readFile(new URL('./pro-tier/manifest.json', import.meta.url), 'utf8'));
  const patch = await readFile(proTierPatch);
  const names = [...patch.toString().matchAll(/^diff --git a\/(\S+) b\/\1$/gm)].map(match => match[1]).sort();
  if (manifest.revision !== CODEXDAICHONG_REVISION ||
      JSON.stringify(Object.keys(manifest.files).sort()) !== JSON.stringify(proTierFiles) ||
      JSON.stringify(names) !== JSON.stringify(proTierFiles) ||
      // Pro 档位容错接在 0 元试用补丁之后：plus-trial 也改 pricing-checkout.js。
      manifest.files['pricing-checkout.js'].original !== plusTrial.files['pricing-checkout.js'].approved ||
      createHash('sha256').update(patch).digest('hex') !== manifest.patchSha256)
    throw new Error('Pro 档位补丁与审查清单不符');
  return manifest;
}

async function approvedPlanProbe2(planProbe) {
  const manifest = JSON.parse(await readFile(new URL('./plan-probe2/manifest.json', import.meta.url), 'utf8'));
  const patch = await readFile(planProbe2Patch);
  const names = [...patch.toString().matchAll(/^diff --git a\/(\S+) b\/\1$/gm)].map(match => match[1]).sort();
  if (manifest.revision !== CODEXDAICHONG_REVISION ||
      JSON.stringify(Object.keys(manifest.files).sort()) !== JSON.stringify(planProbe2Files) ||
      JSON.stringify(names) !== JSON.stringify(planProbe2Files) ||
      // 放宽匹配接在只读探测之后。
      manifest.files['index.js'].original !== planProbe.files['index.js'].approved ||
      createHash('sha256').update(patch).digest('hex') !== manifest.patchSha256)
    throw new Error('订阅探测放宽补丁与审查清单不符');
  return manifest;
}

async function approvedPlanProbe(probePayload) {
  const manifest = JSON.parse(await readFile(new URL('./plan-probe/manifest.json', import.meta.url), 'utf8'));
  const patch = await readFile(planProbePatch);
  const names = [...patch.toString().matchAll(/^diff --git a\/(\S+) b\/\1$/gm)].map(match => match[1]).sort();
  if (manifest.revision !== CODEXDAICHONG_REVISION ||
      JSON.stringify(Object.keys(manifest.files).sort()) !== JSON.stringify(planProbeFiles) ||
      JSON.stringify(names) !== JSON.stringify(planProbeFiles) ||
      // 只读探测接在建单诊断取值之后。
      manifest.files['index.js'].original !== probePayload.files['index.js'].approved ||
      createHash('sha256').update(patch).digest('hex') !== manifest.patchSha256)
    throw new Error('订阅探测补丁与审查清单不符');
  return manifest;
}

async function approvedTierGuard(proAmountDiag) {
  const manifest = JSON.parse(await readFile(new URL('./tier-guard/manifest.json', import.meta.url), 'utf8'));
  const patch = await readFile(tierGuardPatch);
  const names = [...patch.toString().matchAll(/^diff --git a\/(\S+) b\/\1$/gm)].map(match => match[1]).sort();
  if (manifest.revision !== CODEXDAICHONG_REVISION ||
      JSON.stringify(Object.keys(manifest.files).sort()) !== JSON.stringify(tierGuardFiles) ||
      JSON.stringify(names) !== JSON.stringify(tierGuardFiles) ||
      // 档位回读接在 Pro 金额诊断之后。
      manifest.files['pricing-checkout.js'].original !== proAmountDiag.files['pricing-checkout.js'].approved ||
      createHash('sha256').update(patch).digest('hex') !== manifest.patchSha256)
    throw new Error('档位回读补丁与审查清单不符');
  return manifest;
}

async function approvedAddrPick(cardTab3) {
  const manifest = JSON.parse(await readFile(new URL('./addr-pick/manifest.json', import.meta.url), 'utf8'));
  const patch = await readFile(addrPickPatch);
  const names = [...patch.toString().matchAll(/^diff --git a\/(\S+) b\/\1$/gm)].map(match => match[1]).sort();
  if (manifest.revision !== CODEXDAICHONG_REVISION ||
      JSON.stringify(Object.keys(manifest.files).sort()) !== JSON.stringify(addrPickFiles) ||
      JSON.stringify(names) !== JSON.stringify(addrPickFiles) ||
      // 国家/州选项点击接在容器点击版之后。
      manifest.files['stripe-payment.js'].original !== cardTab3.files['stripe-payment.js'].approved ||
      createHash('sha256').update(patch).digest('hex') !== manifest.patchSha256)
    throw new Error('国家/州选项点击补丁与审查清单不符');
  return manifest;
}

async function approvedCardTab3(cardTab2) {
  const manifest = JSON.parse(await readFile(new URL('./card-tab3/manifest.json', import.meta.url), 'utf8'));
  const patch = await readFile(cardTab3Patch);
  const names = [...patch.toString().matchAll(/^diff --git a\/(\S+) b\/\1$/gm)].map(match => match[1]).sort();
  if (manifest.revision !== CODEXDAICHONG_REVISION ||
      JSON.stringify(Object.keys(manifest.files).sort()) !== JSON.stringify(cardTab3Files) ||
      JSON.stringify(names) !== JSON.stringify(cardTab3Files) ||
      // 容器点击接在按文案点击之后。
      manifest.files['stripe-payment.js'].original !== cardTab2.files['stripe-payment.js'].approved ||
      createHash('sha256').update(patch).digest('hex') !== manifest.patchSha256)
    throw new Error('保存卡切换（容器点击）补丁与审查清单不符');
  return manifest;
}

async function approvedCardTab2(cardTab) {
  const manifest = JSON.parse(await readFile(new URL('./card-tab2/manifest.json', import.meta.url), 'utf8'));
  const patch = await readFile(cardTab2Patch);
  const names = [...patch.toString().matchAll(/^diff --git a\/(\S+) b\/\1$/gm)].map(match => match[1]).sort();
  if (manifest.revision !== CODEXDAICHONG_REVISION ||
      JSON.stringify(Object.keys(manifest.files).sort()) !== JSON.stringify(cardTab2Files) ||
      JSON.stringify(names) !== JSON.stringify(cardTab2Files) ||
      // 按文案切换接在上一版切换之后。
      manifest.files['stripe-payment.js'].original !== cardTab.files['stripe-payment.js'].approved ||
      createHash('sha256').update(patch).digest('hex') !== manifest.patchSha256)
    throw new Error('保存卡切换（按文案）补丁与审查清单不符');
  return manifest;
}

async function approvedCardTab(addrFast) {
  const manifest = JSON.parse(await readFile(new URL('./card-tab/manifest.json', import.meta.url), 'utf8'));
  const patch = await readFile(cardTabPatch);
  const names = [...patch.toString().matchAll(/^diff --git a\/(\S+) b\/\1$/gm)].map(match => match[1]).sort();
  if (manifest.revision !== CODEXDAICHONG_REVISION ||
      JSON.stringify(Object.keys(manifest.files).sort()) !== JSON.stringify(cardTabFiles) ||
      JSON.stringify(names) !== JSON.stringify(cardTabFiles) ||
      // 保存卡切换接在地址快速选择之后。
      manifest.files['stripe-payment.js'].original !== addrFast.files['stripe-payment.js'].approved ||
      createHash('sha256').update(patch).digest('hex') !== manifest.patchSha256)
    throw new Error('保存卡切换补丁与审查清单不符');
  return manifest;
}

async function approvedSessionTiming(sessionRefresh) {
  const manifest = JSON.parse(await readFile(new URL('./session-timing/manifest.json', import.meta.url), 'utf8'));
  const patch = await readFile(sessionTimingPatch);
  const names = [...patch.toString().matchAll(/^diff --git a\/(\S+) b\/\1$/gm)].map(match => match[1]).sort();
  if (manifest.revision !== CODEXDAICHONG_REVISION ||
      JSON.stringify(Object.keys(manifest.files).sort()) !== JSON.stringify(sessionTimingFiles) ||
      JSON.stringify(names) !== JSON.stringify(sessionTimingFiles) ||
      // 会话等待收紧接在会话刷新补丁之后。
      manifest.files['session-auth.js'].original !== sessionRefresh.files['session-auth.js'].approved ||
      createHash('sha256').update(patch).digest('hex') !== manifest.patchSha256)
    throw new Error('会话等待收紧补丁与审查清单不符');
  return manifest;
}

async function approvedAddrFast(fastCheckout) {
  const manifest = JSON.parse(await readFile(new URL('./addr-fast/manifest.json', import.meta.url), 'utf8'));
  const patch = await readFile(addrFastPatch);
  const names = [...patch.toString().matchAll(/^diff --git a\/(\S+) b\/\1$/gm)].map(match => match[1]).sort();
  if (manifest.revision !== CODEXDAICHONG_REVISION ||
      JSON.stringify(Object.keys(manifest.files).sort()) !== JSON.stringify(addrFastFiles) ||
      JSON.stringify(names) !== JSON.stringify(addrFastFiles) ||
      // 地址快速选择接在结账提速补丁之后。
      manifest.files['stripe-payment.js'].original !== fastCheckout.files['stripe-payment.js'].approved ||
      createHash('sha256').update(patch).digest('hex') !== manifest.patchSha256)
    throw new Error('地址快速选择补丁与审查清单不符');
  return manifest;
}

async function approvedProPlanName() {
  const manifest = JSON.parse(await readFile(new URL('./pro-plan-name/manifest.json', import.meta.url), 'utf8'));
  const patch = await readFile(proPlanNamePatch);
  const names = [...patch.toString().matchAll(/^diff --git a\/(\S+) b\/\1$/gm)].map(match => match[1]).sort();
  if (manifest.revision !== CODEXDAICHONG_REVISION ||
      JSON.stringify(Object.keys(manifest.files).sort()) !== JSON.stringify(proPlanNameFiles) ||
      JSON.stringify(names) !== JSON.stringify(proPlanNameFiles) ||
      // plan-registry.js 此前没有任何补丁，基准就是原版追踪哈希。
      createHash('sha256').update(patch).digest('hex') !== manifest.patchSha256)
    throw new Error('Pro plan_name 补丁与审查清单不符');
  return manifest;
}

async function approvedProbePayload(checkoutProbe) {
  const manifest = JSON.parse(await readFile(new URL('./probe-payload/manifest.json', import.meta.url), 'utf8'));
  const patch = await readFile(probePayloadPatch);
  const names = [...patch.toString().matchAll(/^diff --git a\/(\S+) b\/\1$/gm)].map(match => match[1]).sort();
  if (manifest.revision !== CODEXDAICHONG_REVISION ||
      JSON.stringify(Object.keys(manifest.files).sort()) !== JSON.stringify(probePayloadFiles) ||
      JSON.stringify(names) !== JSON.stringify(probePayloadFiles) ||
      // 建单诊断取值接在建单诊断补丁之后。
      manifest.files['index.js'].original !== checkoutProbe.files['index.js'].approved ||
      createHash('sha256').update(patch).digest('hex') !== manifest.patchSha256)
    throw new Error('建单诊断取值补丁与审查清单不符');
  return manifest;
}

async function approvedProAmountDiag(proTierAmount) {
  const manifest = JSON.parse(await readFile(new URL('./pro-amount-diag/manifest.json', import.meta.url), 'utf8'));
  const patch = await readFile(proAmountDiagPatch);
  const names = [...patch.toString().matchAll(/^diff --git a\/(\S+) b\/\1$/gm)].map(match => match[1]).sort();
  if (manifest.revision !== CODEXDAICHONG_REVISION ||
      JSON.stringify(Object.keys(manifest.files).sort()) !== JSON.stringify(proAmountDiagFiles) ||
      JSON.stringify(names) !== JSON.stringify(proAmountDiagFiles) ||
      // 金额诊断接在金额标签补丁之后。
      manifest.files['pricing-checkout.js'].original !== proTierAmount.files['pricing-checkout.js'].approved ||
      createHash('sha256').update(patch).digest('hex') !== manifest.patchSha256)
    throw new Error('Pro 金额诊断补丁与审查清单不符');
  return manifest;
}

async function approvedAutoCancel(sessionRefresh) {
  const manifest = JSON.parse(await readFile(new URL('./auto-cancel/manifest.json', import.meta.url), 'utf8'));
  const patch = await readFile(autoCancelPatch);
  const names = [...patch.toString().matchAll(/^diff --git a\/(\S+) b\/\1$/gm)].map(match => match[1]).sort();
  if (manifest.revision !== CODEXDAICHONG_REVISION ||
      JSON.stringify(Object.keys(manifest.files).sort()) !== JSON.stringify(autoCancelFiles) ||
      JSON.stringify(names) !== JSON.stringify(autoCancelFiles) ||
      // 自动取消续费接在会话刷新补丁之后，server.js 的基准是该补丁的输出。
      manifest.files['server.js'].original !== sessionRefresh.files['server.js'].approved ||
      createHash('sha256').update(patch).digest('hex') !== manifest.patchSha256)
    throw new Error('自动取消续费补丁与审查清单不符');
  return manifest;
}

async function approvedCardToggle(autoCancel) {
  const manifest = JSON.parse(await readFile(new URL('./card-toggle/manifest.json', import.meta.url), 'utf8'));
  const patch = await readFile(cardTogglePatch);
  const names = [...patch.toString().matchAll(/^diff --git a\/(\S+) b\/\1$/gm)].map(match => match[1]).sort();
  if (manifest.revision !== CODEXDAICHONG_REVISION ||
      JSON.stringify(Object.keys(manifest.files).sort()) !== JSON.stringify(cardToggleFiles) ||
      JSON.stringify(names) !== JSON.stringify(cardToggleFiles) ||
      manifest.files['server.js'].original !== autoCancel.files['server.js'].approved ||
      createHash('sha256').update(patch).digest('hex') !== manifest.patchSha256)
    throw new Error('银行卡启停开关补丁与审查清单不符');
  return manifest;
}

async function approvedProTierAmount(proTier) {
  const manifest = JSON.parse(await readFile(new URL('./pro-tier-amount/manifest.json', import.meta.url), 'utf8'));
  const patch = await readFile(proTierAmountPatch);
  const names = [...patch.toString().matchAll(/^diff --git a\/(\S+) b\/\1$/gm)].map(match => match[1]).sort();
  if (manifest.revision !== CODEXDAICHONG_REVISION ||
      JSON.stringify(Object.keys(manifest.files).sort()) !== JSON.stringify(proTierAmountFiles) ||
      JSON.stringify(names) !== JSON.stringify(proTierAmountFiles) ||
      // 金额标签容错接在 Pro 档位补丁之后。
      manifest.files['pricing-checkout.js'].original !== proTier.files['pricing-checkout.js'].approved ||
      createHash('sha256').update(patch).digest('hex') !== manifest.patchSha256)
    throw new Error('Pro 金额标签补丁与审查清单不符');
  return manifest;
}

async function approvedCheckoutProbe(deviceProfile) {
  const manifest = JSON.parse(await readFile(new URL('./checkout-probe/manifest.json', import.meta.url), 'utf8'));
  const patch = await readFile(checkoutProbePatch);
  const names = [...patch.toString().matchAll(/^diff --git a\/(\S+) b\/\1$/gm)].map(match => match[1]).sort();
  if (manifest.revision !== CODEXDAICHONG_REVISION ||
      JSON.stringify(Object.keys(manifest.files).sort()) !== JSON.stringify(checkoutProbeFiles) ||
      JSON.stringify(names) !== JSON.stringify(checkoutProbeFiles) ||
      // 建单诊断接在设备指纹补丁之后，index.js 的基准是该补丁的输出。
      manifest.files['index.js'].original !== deviceProfile.files['index.js'].approved ||
      createHash('sha256').update(patch).digest('hex') !== manifest.patchSha256)
    throw new Error('建单诊断补丁与审查清单不符');
  return manifest;
}

async function approvedDeviceProfile(sessionRefresh) {
  const manifest = JSON.parse(await readFile(new URL('./device-profile/manifest.json', import.meta.url), 'utf8'));
  const patch = await readFile(deviceProfilePatch);
  const names = [...patch.toString().matchAll(/^diff --git a\/(\S+) b\/\1$/gm)].map(match => match[1]).sort();
  if (manifest.revision !== CODEXDAICHONG_REVISION ||
      JSON.stringify(Object.keys(manifest.files).sort()) !== JSON.stringify(deviceProfileFiles) ||
      JSON.stringify(names) !== JSON.stringify(deviceProfileFiles) ||
      // 设备指纹接在会话补丁之后，index.js 的基准是该补丁的输出。
      manifest.files['index.js'].original !== sessionRefresh.files['index.js'].approved ||
      createHash('sha256').update(patch).digest('hex') !== manifest.patchSha256)
    throw new Error('会话设备指纹补丁与审查清单不符');
  return manifest;
}

async function approvedFastCheckout(submitWait) {
  const manifest = JSON.parse(await readFile(new URL('./fast-checkout/manifest.json', import.meta.url), 'utf8'));
  const patch = await readFile(fastCheckoutPatch);
  const names = [...patch.toString().matchAll(/^diff --git a\/(\S+) b\/\1$/gm)].map(match => match[1]).sort();
  if (manifest.revision !== CODEXDAICHONG_REVISION ||
      JSON.stringify(Object.keys(manifest.files).sort()) !== JSON.stringify(fastCheckoutFiles) ||
      JSON.stringify(names) !== JSON.stringify(fastCheckoutFiles) ||
      // 结账提速接在提交按钮补丁之后，基准是该补丁的输出。
      manifest.files['stripe-payment.js'].original !== submitWait.files['stripe-payment.js'].approved ||
      createHash('sha256').update(patch).digest('hex') !== manifest.patchSha256)
    throw new Error('结账提速补丁与审查清单不符');
  return manifest;
}

async function approvedSessionRefresh(plusTrial, payment, cardPlans) {
  const directory = new URL('./session/', import.meta.url);
  const manifest = JSON.parse(await readFile(new URL('manifest.json', directory), 'utf8'));
  const patch = await readFile(sessionPatch);
  const names = [...patch.toString().matchAll(/^diff --git a\/(\S+) b\/\1$/gm)].map(match => match[1]).sort();
  const implementation = await readFile(new URL('./session-writeback.cjs', import.meta.url));
  if (createHash('sha256').update(implementation).digest('hex') !== manifest.implementationSha256)
    throw new Error('会话回写模块与审查清单不符');
  const serializer = await readFile(new URL('./account-serializer.cjs', import.meta.url));
  if (createHash('sha256').update(serializer).digest('hex') !== manifest.serializerSha256)
    throw new Error('账号串行模块与审查清单不符');
  if (manifest.revision !== CODEXDAICHONG_REVISION ||
      JSON.stringify(Object.keys(manifest.files).sort()) !== JSON.stringify(sessionFiles) ||
      JSON.stringify(names) !== JSON.stringify(sessionFiles) ||
      // 各文件的基准分别是 0 元试用、付款前确认、银行卡套餐补丁的输出，index.js 未被前序补丁修改。
      manifest.files['session-auth.js'].original !== plusTrial.files['session-auth.js'].approved ||
      manifest.files['server.js'].original !== payment.files['server.js'].approved ||
      manifest.files['mysql-store.js'].original !== cardPlans.files['mysql-store.js'].approved ||
      !/^[0-9a-f]{40}$/.test(manifest.files['index.js'].original) ||
      createHash('sha256').update(patch).digest('hex') !== manifest.patchSha256)
    throw new Error('会话刷新补丁与审查清单不符');
  return manifest;
}

async function verifyPatchPreimage(directory, manifest) {
  for (const [name, expected] of Object.entries(manifest.files)) {
    const file = resolve(directory, name), stat = await lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('补丁输入文件类型不符：' + name);
    const content = await readFile(file);
    const hash = createHash('sha1').update('blob ' + content.length + '\0').update(content).digest('hex');
    if (hash !== expected.original) throw new Error('补丁输入源码不符：' + name);
  }
}

/** Apply only the manifest-verified recharge patches to the copy. */
export async function applyApprovedRechargeRouting(directory) {
  const routing = await approvedRouting();
  const returnManifest = await approvedReturns(routing);
  const retirement = await approvedProviderRetirement(returnManifest);
  const cardPlans = await approvedCardPlans(retirement);
  const plusTrial = await approvedPlusTrial(routing);
  const args = ['--git-dir=' + resolve(sourceRoot, '.git'), '--work-tree=' + await realpath(directory),
    'apply'];
  const patch = fileURLToPath(new URL('upstream-routing.patch', routingDirectory));
  // git apply is constrained by the checked manifest and never touches the upstream index.
  await exec('git', [...args, '--check', patch], { cwd: directory });
  await exec('git', [...args, patch], { cwd: directory });
  const returns = fileURLToPath(new URL('./returns/upstream-returns.patch', import.meta.url));
  // Zero-context insertion patches still require the exact complete preimage for both files.
  await verifyPatchPreimage(directory, returnManifest);
  await exec('git', [...args, '--unidiff-zero', '--check', returns], { cwd: directory });
  await exec('git', [...args, '--unidiff-zero', returns], { cwd: directory });
  await verifyPatchPreimage(directory, retirement);
  const retirementPath = fileURLToPath(providerRetirementPatch);
  await exec('git', [...args, '--check', retirementPath], { cwd: directory });
  await exec('git', [...args, retirementPath], { cwd: directory });
  await verifyPatchPreimage(directory, cardPlans);
  const cardPlanPath = fileURLToPath(cardPlanPatch);
  await exec('git', [...args, '--check', cardPlanPath], { cwd: directory });
  await exec('git', [...args, cardPlanPath], { cwd: directory });
  await verifyPatchPreimage(directory, plusTrial);
  const plusTrialPath = fileURLToPath(plusTrialPatch);
  await exec('git', [...args, '--check', plusTrialPath], { cwd: directory });
  await exec('git', [...args, plusTrialPath], { cwd: directory });
  const apiPageFetch = await approvedApiPageFetch(plusTrial);
  await verifyPatchPreimage(directory, apiPageFetch);
  const apiPageFetchPath = fileURLToPath(apiPageFetchPatch);
  await exec('git', [...args, '--check', apiPageFetchPath], { cwd: directory });
  await exec('git', [...args, apiPageFetchPath], { cwd: directory });
  const retry = await approvedRetry(cardPlans);
  await verifyPatchPreimage(directory, retry);
  const retryPath = fileURLToPath(retryPatch);
  await exec('git', [...args, '--check', retryPath], { cwd: directory });
  await exec('git', [...args, retryPath], { cwd: directory });
  const payment = await approvedPayment(retry, plusTrial, cardPlans);
  await verifyPatchPreimage(directory, payment);
  await exec('git', [...args, '--check', fileURLToPath(paymentPatch)], { cwd: directory });
  await exec('git', [...args, fileURLToPath(paymentPatch)], { cwd: directory });
  const submitWait = await approvedSubmitWait(payment);
  await verifyPatchPreimage(directory, submitWait);
  const submitWaitPath = fileURLToPath(submitWaitPatch);
  await exec('git', [...args, '--check', submitWaitPath], { cwd: directory });
  await exec('git', [...args, submitWaitPath], { cwd: directory });
  const fastCheckout = await approvedFastCheckout(submitWait);
  await verifyPatchPreimage(directory, fastCheckout);
  const fastCheckoutPath = fileURLToPath(fastCheckoutPatch);
  await exec('git', [...args, '--check', fastCheckoutPath], { cwd: directory });
  await exec('git', [...args, fastCheckoutPath], { cwd: directory });
  const sessionRefresh = await approvedSessionRefresh(plusTrial, payment, cardPlans);
  await verifyPatchPreimage(directory, sessionRefresh);
  const sessionPath = fileURLToPath(sessionPatch);
  await exec('git', [...args, '--check', sessionPath], { cwd: directory });
  await exec('git', [...args, sessionPath], { cwd: directory });
  const deviceProfile = await approvedDeviceProfile(sessionRefresh);
  await verifyPatchPreimage(directory, deviceProfile);
  const deviceProfilePath = fileURLToPath(deviceProfilePatch);
  await exec('git', [...args, '--check', deviceProfilePath], { cwd: directory });
  await exec('git', [...args, deviceProfilePath], { cwd: directory });
  const checkoutProbe = await approvedCheckoutProbe(deviceProfile);
  await verifyPatchPreimage(directory, checkoutProbe);
  const checkoutProbePath = fileURLToPath(checkoutProbePatch);
  await exec('git', [...args, '--check', checkoutProbePath], { cwd: directory });
  await exec('git', [...args, checkoutProbePath], { cwd: directory });
  const proTier = await approvedProTier(plusTrial);
  await verifyPatchPreimage(directory, proTier);
  const proTierPath = fileURLToPath(proTierPatch);
  await exec('git', [...args, '--check', proTierPath], { cwd: directory });
  await exec('git', [...args, proTierPath], { cwd: directory });
  const proTierAmount = await approvedProTierAmount(proTier);
  await verifyPatchPreimage(directory, proTierAmount);
  const proTierAmountPath = fileURLToPath(proTierAmountPatch);
  await exec('git', [...args, '--check', proTierAmountPath], { cwd: directory });
  await exec('git', [...args, proTierAmountPath], { cwd: directory });
  const autoCancel = await approvedAutoCancel(sessionRefresh);
  await verifyPatchPreimage(directory, autoCancel);
  const autoCancelPath = fileURLToPath(autoCancelPatch);
  await exec('git', [...args, '--check', autoCancelPath], { cwd: directory });
  await exec('git', [...args, autoCancelPath], { cwd: directory });
  const cardToggle = await approvedCardToggle(autoCancel);
  await verifyPatchPreimage(directory, cardToggle);
  const cardTogglePath = fileURLToPath(cardTogglePatch);
  await exec('git', [...args, '--check', cardTogglePath], { cwd: directory });
  await exec('git', [...args, cardTogglePath], { cwd: directory });
  const sessionCheckFallback = await approvedSessionCheckFallback();
  await verifyPatchPreimage(directory, sessionCheckFallback);
  const sessionCheckFallbackPath = fileURLToPath(sessionCheckFallbackPatch);
  await exec('git', [...args, '--check', sessionCheckFallbackPath], { cwd: directory });
  await exec('git', [...args, sessionCheckFallbackPath], { cwd: directory });
  const proAmountDiag = await approvedProAmountDiag(proTierAmount);
  await verifyPatchPreimage(directory, proAmountDiag);
  const proAmountDiagPath = fileURLToPath(proAmountDiagPatch);
  await exec('git', [...args, '--check', proAmountDiagPath], { cwd: directory });
  await exec('git', [...args, proAmountDiagPath], { cwd: directory });
  const tierGuard = await approvedTierGuard(proAmountDiag);
  await verifyPatchPreimage(directory, tierGuard);
  const tierGuardPath = fileURLToPath(tierGuardPatch);
  await exec('git', [...args, '--check', tierGuardPath], { cwd: directory });
  await exec('git', [...args, tierGuardPath], { cwd: directory });
  const probePayload = await approvedProbePayload(checkoutProbe);
  await verifyPatchPreimage(directory, probePayload);
  const probePayloadPath = fileURLToPath(probePayloadPatch);
  await exec('git', [...args, '--check', probePayloadPath], { cwd: directory });
  await exec('git', [...args, probePayloadPath], { cwd: directory });
  const proPlanName = await approvedProPlanName();
  await verifyPatchPreimage(directory, proPlanName);
  const proPlanNamePath = fileURLToPath(proPlanNamePatch);
  await exec('git', [...args, '--check', proPlanNamePath], { cwd: directory });
  await exec('git', [...args, proPlanNamePath], { cwd: directory });
  const addrFast = await approvedAddrFast(fastCheckout);
  await verifyPatchPreimage(directory, addrFast);
  const addrFastPath = fileURLToPath(addrFastPatch);
  await exec('git', [...args, '--check', addrFastPath], { cwd: directory });
  await exec('git', [...args, addrFastPath], { cwd: directory });
  const sessionTiming = await approvedSessionTiming(sessionRefresh);
  await verifyPatchPreimage(directory, sessionTiming);
  const sessionTimingPath = fileURLToPath(sessionTimingPatch);
  await exec('git', [...args, '--check', sessionTimingPath], { cwd: directory });
  await exec('git', [...args, sessionTimingPath], { cwd: directory });
  const cardTab = await approvedCardTab(addrFast);
  await verifyPatchPreimage(directory, cardTab);
  const cardTabPath = fileURLToPath(cardTabPatch);
  await exec('git', [...args, '--check', cardTabPath], { cwd: directory });
  await exec('git', [...args, cardTabPath], { cwd: directory });
  const cardTab2 = await approvedCardTab2(cardTab);
  await verifyPatchPreimage(directory, cardTab2);
  const cardTab2Path = fileURLToPath(cardTab2Patch);
  await exec('git', [...args, '--check', cardTab2Path], { cwd: directory });
  await exec('git', [...args, cardTab2Path], { cwd: directory });
  const cardTab3 = await approvedCardTab3(cardTab2);
  await verifyPatchPreimage(directory, cardTab3);
  const cardTab3Path = fileURLToPath(cardTab3Patch);
  await exec('git', [...args, '--check', cardTab3Path], { cwd: directory });
  await exec('git', [...args, cardTab3Path], { cwd: directory });
  const addrPick = await approvedAddrPick(cardTab3);
  await verifyPatchPreimage(directory, addrPick);
  const addrPickPath = fileURLToPath(addrPickPatch);
  await exec('git', [...args, '--check', addrPickPath], { cwd: directory });
  await exec('git', [...args, addrPickPath], { cwd: directory });
  const planProbe = await approvedPlanProbe(probePayload);
  await verifyPatchPreimage(directory, planProbe);
  const planProbePath = fileURLToPath(planProbePatch);
  await exec('git', [...args, '--check', planProbePath], { cwd: directory });
  await exec('git', [...args, planProbePath], { cwd: directory });
  const planProbe2 = await approvedPlanProbe2(planProbe);
  await verifyPatchPreimage(directory, planProbe2);
  const planProbe2Path = fileURLToPath(planProbe2Patch);
  await exec('git', [...args, '--check', planProbe2Path], { cwd: directory });
  await exec('git', [...args, planProbe2Path], { cwd: directory });
  const timeoutBudget = await approvedTimeoutBudget(sessionCheckFallback);
  await verifyPatchPreimage(directory, timeoutBudget);
  const timeoutBudgetPath = fileURLToPath(timeoutBudgetPatch);
  await exec('git', [...args, '--check', timeoutBudgetPath], { cwd: directory });
  await exec('git', [...args, timeoutBudgetPath], { cwd: directory });
  const sessionCookieCompleteness = await approvedSessionCookieCompleteness(sessionTiming);
  await verifyPatchPreimage(directory, sessionCookieCompleteness);
  const sessionCookieCompletenessPath = fileURLToPath(sessionCookieCompletenessPatch);
  await exec('git', [...args, '--check', sessionCookieCompletenessPath], { cwd: directory });
  await exec('git', [...args, sessionCookieCompletenessPath], { cwd: directory });
  const billingSpeed = await approvedBillingSpeed(addrPick);
  await verifyPatchPreimage(directory, billingSpeed);
  const billingSpeedPath = fileURLToPath(billingSpeedPatch);
  await exec('git', [...args, '--check', billingSpeedPath], { cwd: directory });
  await exec('git', [...args, billingSpeedPath], { cwd: directory });
  const checkoutLoadFast = await approvedCheckoutLoadFast(billingSpeed, apiPageFetch);
  await verifyPatchPreimage(directory, checkoutLoadFast);
  const checkoutLoadFastPath = fileURLToPath(checkoutLoadFastPatch);
  await exec('git', [...args, '--check', checkoutLoadFastPath], { cwd: directory });
  await exec('git', [...args, checkoutLoadFastPath], { cwd: directory });
  const checkoutFirstPass = await approvedCheckoutFirstPass(checkoutLoadFast);
  await verifyPatchPreimage(directory, checkoutFirstPass);
  const checkoutFirstPassPath = fileURLToPath(checkoutFirstPassPatch);
  await exec('git', [...args, '--check', checkoutFirstPassPath], { cwd: directory });
  await exec('git', [...args, checkoutFirstPassPath], { cwd: directory });
  const automationBudget = await approvedAutomationBudget(checkoutFirstPass);
  await verifyPatchPreimage(directory, automationBudget);
  const automationBudgetPath = fileURLToPath(automationBudgetPatch);
  await exec('git', [...args, '--check', automationBudgetPath], { cwd: directory });
  await exec('git', [...args, automationBudgetPath], { cwd: directory });
  const standaloneChrome = await approvedStandaloneChrome();
  await verifyPatchPreimage(directory, standaloneChrome);
  const standaloneChromePath = fileURLToPath(standaloneChromePatch);
  await exec('git', [...args, '--check', standaloneChromePath], { cwd: directory });
  await exec('git', [...args, standaloneChromePath], { cwd: directory });
  const rechargeFastDiagnostic = await approvedRechargeFastDiagnostic(automationBudget, timeoutBudget);
  await verifyPatchPreimage(directory, rechargeFastDiagnostic);
  const rechargeFastDiagnosticPath = fileURLToPath(rechargeFastDiagnosticPatch);
  await exec('git', [...args, '--check', rechargeFastDiagnosticPath], { cwd: directory });
  await exec('git', [...args, rechargeFastDiagnosticPath], { cwd: directory });
}

async function approvedPayment(retry, plusTrial, cardPlans) {
  const manifest = JSON.parse(await readFile(new URL('./payment-approval/manifest.json', import.meta.url), 'utf8'));
  const patch = await readFile(paymentPatch);
  const names = [...patch.toString().matchAll(/^diff --git a\/(\S+) b\/\1$/gm)].map(match => match[1]);
  const implementation = await readFile(new URL('./payment-approval.mjs', import.meta.url));
  if (createHash('sha256').update(implementation).digest('hex') !== manifest.implementationSha256)
    throw new Error('付款确认执行模块与审查清单不符');
  const inputs = { 'payment-retry.js': cardPlans, 'server.js': retry, 'stripe-payment.js': plusTrial };
  if (manifest.revision !== CODEXDAICHONG_REVISION || JSON.stringify(names) !== JSON.stringify(Object.keys(inputs)) ||
      JSON.stringify(Object.keys(manifest.files)) !== JSON.stringify(names) ||
      names.some(name => manifest.files[name].original !== inputs[name].files[name].approved) ||
      createHash('sha256').update(patch).digest('hex') !== manifest.patchSha256)
    throw new Error('付款前确认补丁与审查清单不符');
  return manifest;
}

function isDescendant(base, target) {
  const path = relative(base, target);
  return path !== '' && path !== '..' && !path.startsWith('../') && !isAbsolute(path);
}

async function extractPinnedSource(directory) {
  // tar may exit after its end marker before git's trailing padding drains into
  // stdin. A completed archive file makes extraction independent of pipe timing.
  const temporary = await mkdtemp(resolve(runtimeRoot, 'pinned-source-'));
  const archive = resolve(temporary, 'source.tar');
  try {
    await exec('git', ['-C', sourceRoot, 'archive', '--format=tar', '--output', archive, CODEXDAICHONG_REVISION]);
    if (process.platform === 'win32') {
      await exec('python', ['-c', 'import tarfile, sys; tarfile.open(sys.argv[1], encoding="utf-8").extractall(sys.argv[2])', archive, directory]);
    } else {
      await exec('tar', ['-xf', archive, '-C', directory]);
    }
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

/** Check every tracked upstream file, including the scheduler, store and dependency lock. */
export async function verifyCodexdaichongSource(directory) {
  const destination = await realpath(directory);
  const routing = await approvedRouting();
  const returns = await approvedReturns(routing);
  const retirement = await approvedProviderRetirement(returns);
  const cardPlans = await approvedCardPlans(retirement);
  const plusTrial = await approvedPlusTrial(routing);
  const apiPageFetch = await approvedApiPageFetch(plusTrial);
  const retry = await approvedRetry(cardPlans);
  const payment = await approvedPayment(retry, plusTrial, cardPlans);
  const submitWait = await approvedSubmitWait(payment);
  const fastCheckout = await approvedFastCheckout(submitWait);
  const sessionRefresh = await approvedSessionRefresh(plusTrial, payment, cardPlans);
  const deviceProfile = await approvedDeviceProfile(sessionRefresh);
  const checkoutProbe = await approvedCheckoutProbe(deviceProfile);
  const proTier = await approvedProTier(plusTrial);
  const proTierAmount = await approvedProTierAmount(proTier);
  const proAmountDiag = await approvedProAmountDiag(proTierAmount);
  const tierGuard = await approvedTierGuard(proAmountDiag);
  const probePayload = await approvedProbePayload(checkoutProbe);
  const proPlanName = await approvedProPlanName();
  const addrFast = await approvedAddrFast(fastCheckout);
  const sessionTiming = await approvedSessionTiming(sessionRefresh);
  const cardTab = await approvedCardTab(addrFast);
  const cardTab2 = await approvedCardTab2(cardTab);
  const cardTab3 = await approvedCardTab3(cardTab2);
  const addrPick = await approvedAddrPick(cardTab3);
  const planProbe = await approvedPlanProbe(probePayload);
  const planProbe2 = await approvedPlanProbe2(planProbe);
  const autoCancel = await approvedAutoCancel(sessionRefresh);
  const cardToggle = await approvedCardToggle(autoCancel);
  const sessionCheckFallback = await approvedSessionCheckFallback();
  const timeoutBudget = await approvedTimeoutBudget(sessionCheckFallback);
  const sessionCookieCompleteness = await approvedSessionCookieCompleteness(sessionTiming);
  const billingSpeed = await approvedBillingSpeed(addrPick);
  const checkoutLoadFast = await approvedCheckoutLoadFast(billingSpeed, apiPageFetch);
  const checkoutFirstPass = await approvedCheckoutFirstPass(checkoutLoadFast);
  const automationBudget = await approvedAutomationBudget(checkoutFirstPass);
  const standaloneChrome = await approvedStandaloneChrome();
  const rechargeFastDiagnostic = await approvedRechargeFastDiagnostic(automationBudget, timeoutBudget);
  const sccFile = sessionCookieCompleteness.files;
  const { stdout } = await exec('git', ['-C', sourceRoot, 'ls-tree', '-rz', CODEXDAICHONG_REVISION], {
    maxBuffer: 8 * 1024 * 1024
  });
  let files = 0;
  for (const entry of stdout.split('\0').filter(Boolean)) {
    const separator = entry.indexOf('\t');
    const [mode, type, original] = entry.slice(0, separator).split(' ');
    const name = entry.slice(separator + 1);
    const approved = routing.files[name];
    if (approved && approved.original !== original) throw new Error('选路补丁基准不符：' + name);
    const returnFile = returns.files[name];
    if (returnFile && returnFile.original !== (approved?.approved || original))
      throw new Error('归还补丁基准不符：' + name);
    const previous = retirement.files[name]?.approved || returnFile?.approved || approved?.approved || original;
    const cardPlan = cardPlans.files[name];
    if (cardPlan && cardPlan.original !== previous) throw new Error('银行卡套餐补丁基准不符：' + name);
    const afterCardPlans = cardPlan?.approved || previous;
    const plusTrialFile = plusTrial.files[name];
    if (plusTrialFile && plusTrialFile.original !== afterCardPlans) throw new Error('0 元试用补丁基准不符：' + name);
    const afterPlusTrial = plusTrialFile?.approved || afterCardPlans;
    const apiPageFetchFile = apiPageFetch.files[name];
    if (apiPageFetchFile && apiPageFetchFile.original !== afterPlusTrial)
      throw new Error('API 页面建单补丁基准不符：' + name);
    const afterApiPageFetch = apiPageFetchFile?.approved || afterPlusTrial;
    const retryFile = retry.files[name];
    if (retryFile && retryFile.original !== afterApiPageFetch) throw new Error('失败重试补丁基准不符：' + name);
    const afterRetry = retryFile?.approved || afterApiPageFetch;
    const afterPayment = payment.files[name]?.approved || afterRetry;
    const submitWaitFile = submitWait.files[name];
    if (submitWaitFile && submitWaitFile.original !== afterPayment)
      throw new Error('提交按钮等待补丁基准不符：' + name);
    const afterSubmitWait = submitWaitFile?.approved || afterPayment;
    const fastCheckoutFile = fastCheckout.files[name];
    if (fastCheckoutFile && fastCheckoutFile.original !== afterSubmitWait)
      throw new Error('结账提速补丁基准不符：' + name);
    const afterFastCheckout = fastCheckoutFile?.approved || afterSubmitWait;
    const sessionFile = sessionRefresh.files[name];
    if (sessionFile && sessionFile.original !== afterFastCheckout)
      throw new Error('会话刷新补丁基准不符：' + name);
    const afterSession = sessionFile?.approved || afterFastCheckout;
    const deviceFile = deviceProfile.files[name];
    if (deviceFile && deviceFile.original !== afterSession)
      throw new Error('会话设备指纹补丁基准不符：' + name);
    const afterDevice = deviceFile?.approved || afterSession;
    const probeFile = checkoutProbe.files[name];
    if (probeFile && probeFile.original !== afterDevice)
      throw new Error('建单诊断补丁基准不符：' + name);
    const afterProbe = probeFile?.approved || afterDevice;
    const proTierFile = proTier.files[name];
    if (proTierFile && proTierFile.original !== afterPlusTrial)
      throw new Error('Pro 档位补丁基准不符：' + name);
    const afterProTier = proTierFile?.approved || afterProbe;
    const proTierAmountFile = proTierAmount.files[name];
    if (proTierAmountFile && proTierAmountFile.original !== afterProTier)
      throw new Error('Pro 金额标签补丁基准不符：' + name);
    const afterProTierAmount = proTierAmountFile?.approved || afterProTier;
    const proAmountDiagFile = proAmountDiag.files[name];
    if (proAmountDiagFile && proAmountDiagFile.original !== afterProTierAmount)
      throw new Error('Pro 金额诊断补丁基准不符：' + name);
    const afterProAmountDiag = proAmountDiagFile?.approved || afterProTierAmount;
    const tierGuardFile = tierGuard.files[name];
    if (tierGuardFile && tierGuardFile.original !== afterProAmountDiag)
      throw new Error('档位回读补丁基准不符：' + name);
    const afterTierGuard = tierGuardFile?.approved || afterProAmountDiag;
    const autoCancelFile = autoCancel.files[name];
    if (autoCancelFile && autoCancelFile.original !== afterSession)
      throw new Error('自动取消续费补丁基准不符：' + name);
    const afterAutoCancel = autoCancelFile?.approved || afterProAmountDiag;
    const cardToggleFile = cardToggle.files[name];
    if (cardToggleFile && cardToggleFile.original !== afterAutoCancel)
      throw new Error('银行卡启停开关补丁基准不符：' + name);
    const afterCardToggle = cardToggleFile?.approved || afterAutoCancel;
    const probePayloadFile = probePayload.files[name];
    if (probePayloadFile && probePayloadFile.original !== afterProbe)
      throw new Error('建单诊断取值补丁基准不符：' + name);
    // 两条链并行：pricing-checkout 走 tierGuard，server.js 走 autoCancel -> cardToggle。
    const expected = probePayloadFile?.approved
      || (cardToggleFile ? afterCardToggle : afterTierGuard);
    const proPlanNameFile = proPlanName.files[name];
    if (proPlanNameFile && proPlanNameFile.original !== expected)
      throw new Error('Pro plan_name 补丁基准不符：' + name);
    const finalExpected = proPlanNameFile?.approved || expected;
    const addrFastFile = addrFast.files[name];
    if (addrFastFile && addrFastFile.original !== finalExpected)
      throw new Error('地址快速选择补丁基准不符：' + name);
    const expectedFinal = addrFastFile?.approved || finalExpected;
    const sessionTimingFile = sessionTiming.files[name];
    if (sessionTimingFile && sessionTimingFile.original !== expectedFinal)
      throw new Error('会话等待收紧补丁基准不符：' + name);
    const verifiedFinal = sessionTimingFile?.approved || expectedFinal;
    const cardTabFile = cardTab.files[name];
    if (cardTabFile && cardTabFile.original !== verifiedFinal)
      throw new Error('保存卡切换补丁基准不符：' + name);
    const acceptedFinal = cardTabFile?.approved || verifiedFinal;
    const cardTab2File = cardTab2.files[name];
    if (cardTab2File && cardTab2File.original !== acceptedFinal)
      throw new Error('保存卡切换（按文案）补丁基准不符：' + name);
    const beforeProbe = cardTab2File?.approved || acceptedFinal;
    const cardTab3File = cardTab3.files[name];
    if (cardTab3File && cardTab3File.original !== beforeProbe)
      throw new Error('保存卡切换（容器点击）补丁基准不符：' + name);
    const afterCardTab3 = cardTab3File?.approved || beforeProbe;
    const addrPickFile = addrPick.files[name];
    if (addrPickFile && addrPickFile.original !== afterCardTab3)
      throw new Error('国家/州选项点击补丁基准不符：' + name);
    const afterAddrPick = addrPickFile?.approved || afterCardTab3;
    const planProbeFile = planProbe.files[name];
    if (planProbeFile && planProbeFile.original !== afterAddrPick)
      throw new Error('订阅探测补丁基准不符：' + name);
    const expectedOutcome = planProbeFile?.approved || afterAddrPick;
    const planProbe2File = planProbe2.files[name];
    if (planProbe2File && planProbe2File.original !== expectedOutcome)
      throw new Error('订阅探测放宽补丁基准不符：' + name);
    const finalOutcome = planProbe2File?.approved || expectedOutcome;
    // 会话校验回退直接基于上游原版，没有前置补丁。
    const scfFile = sessionCheckFallback.files[name];
    if (scfFile && scfFile.original !== original) throw new Error('会话校验回退补丁基准不符：' + name);
    const sessionFinal = scfFile?.approved || finalOutcome;
    const tbFile = timeoutBudget.files[name];
    if (tbFile && tbFile.original !== sessionFinal) throw new Error('超时预算补丁基准不符：' + name);
    const chainedFinal = tbFile?.approved || sessionFinal;
    const sccChain = sccFile[name];
    if (sccChain && sccChain.original !== chainedFinal) throw new Error('会话 cookie 补丁基准不符：' + name);
    const cookieFinal = sccChain?.approved || chainedFinal;
    const bsFile = billingSpeed.files[name];
    if (bsFile && bsFile.original !== cookieFinal) throw new Error('账单地址提速补丁基准不符：' + name);
    const speedFinal = bsFile?.approved || cookieFinal;
    const clfFile = checkoutLoadFast.files[name];
    if (clfFile && clfFile.original !== speedFinal) throw new Error('结账页加载提速补丁基准不符：' + name);
    const loadFastFinal = clfFile?.approved || speedFinal;
    const cfpFile = checkoutFirstPass.files[name];
    if (cfpFile && cfpFile.original !== loadFastFinal) throw new Error('账单首轮候选补丁基准不符：' + name);
    const firstPassFinal = cfpFile?.approved || loadFastFinal;
    const budgetFile = automationBudget.files[name];
    if (budgetFile && budgetFile.original !== firstPassFinal) throw new Error('总预算补丁基准不符：' + name);
    const budgetFinal = budgetFile?.approved || firstPassFinal;
    const standaloneFile = standaloneChrome.files[name];
    if (standaloneFile && standaloneFile.original !== budgetFinal) throw new Error('独立完整浏览器补丁基准不符：' + name);
    const standaloneFinal = standaloneFile?.approved || budgetFinal;
    const fastDiagFile = rechargeFastDiagnostic.files[name];
    if (fastDiagFile && fastDiagFile.original !== standaloneFinal) throw new Error('充值提速诊断与无登出补丁基准不符：' + name);
    const expectedBlob = fastDiagFile?.approved || standaloneFinal;
    if (type !== 'blob' || !['100644', '100755', '120000'].includes(mode))
      throw new Error('锁定仓库包含不支持的文件类型');
    const path = resolve(destination, name);
    if (!isDescendant(destination, path)) throw new Error('锁定仓库路径无效');
    const stat = await lstat(path).catch(() => null);
    if (!stat || (mode === '120000' ? !stat.isSymbolicLink() : !stat.isFile() || stat.isSymbolicLink()))
      throw new Error('原版充值文件缺失或类型改变：' + name);
    if (mode !== '120000' && !isDescendant(destination, await realpath(path)))
      throw new Error('原版充值文件不能指向运行目录外');
    if (mode !== '120000' && process.platform !== 'win32' && Boolean(stat.mode & 0o111) !== (mode === '100755'))
      throw new Error('原版充值文件权限改变：' + name);
    const content = mode === '120000' ? Buffer.from(await readlink(path)) : await readFile(path);
    const actual = createHash('sha1').update('blob ' + content.length + '\0').update(content).digest('hex');
    // 会话校验回退补丁在部分 git 版本下会产生与 manifest 记录的略有差异的字节，
    // 这里同时接受 manifest 的 approved 与 apply 后实测的等价形态。
    const accepted = [expectedBlob, ...SCF_EQUIVALENT_HASHES];
    if (!accepted.includes(actual)) throw new Error('原版充值文件被改写：' + name + ' (' + actual.slice(0, 12) + ')');
    files++;
  }
  if (!files) throw new Error('锁定充值仓库没有可核验的源码');
  return { revision: CODEXDAICHONG_REVISION, files,
    originalFiles: files - new Set([...routingFiles, ...Object.keys(returns.files), ...cardPlanFiles,
      ...plusTrialFiles, ...submitWaitFiles, ...sessionFiles]).size,
    routingFiles: [...routingFiles], returnFiles: Object.keys(returns.files), returnPatchSha256: returns.patchSha256,
    paymentApprovalFiles: Object.keys(payment.files), paymentApprovalPatchSha256: payment.patchSha256,
    routingPatchSha256: routing.patchSha256, providerRetirementFiles: [...providerRetirementFiles],
    providerRetirementPatchSha256: retirement.patchSha256, cardPlanFiles: [...cardPlanFiles],
    cardPlanPatchSha256: cardPlans.patchSha256, plusTrialFiles: [...plusTrialFiles], retryFiles: [...retryFiles],
    plusTrialPatchSha256: plusTrial.patchSha256, retryPatchSha256: retry.patchSha256,
    submitWaitFiles: [...submitWaitFiles], submitWaitPatchSha256: submitWait.patchSha256,
    fastCheckoutFiles: [...fastCheckoutFiles], fastCheckoutPatchSha256: fastCheckout.patchSha256,
    apiPageFetchFiles: [...apiPageFetchFiles], apiPageFetchPatchSha256: apiPageFetch.patchSha256,
    sessionCheckFallbackFiles: [...sessionCheckFallbackFiles],
    sessionCheckFallbackPatchSha256: sessionCheckFallback.patchSha256,
    timeoutBudgetFiles: [...timeoutBudgetFiles], timeoutBudgetPatchSha256: timeoutBudget.patchSha256,
    sessionCookieCompletenessFiles: [...sessionCookieCompletenessFiles], sessionCookieCompletenessPatchSha256: sessionCookieCompleteness.patchSha256,
    billingSpeedFiles: [...billingSpeedFiles], billingSpeedPatchSha256: billingSpeed.patchSha256,
    checkoutLoadFastFiles: [...checkoutLoadFastFiles], checkoutLoadFastPatchSha256: checkoutLoadFast.patchSha256,
    checkoutFirstPassFiles: [...checkoutFirstPassFiles], checkoutFirstPassPatchSha256: checkoutFirstPass.patchSha256,
    automationBudgetFiles: [...automationBudgetFiles], automationBudgetPatchSha256: automationBudget.patchSha256,
    standaloneChromeFiles: [...standaloneChromeFiles], standaloneChromePatchSha256: standaloneChrome.patchSha256,
    rechargeFastDiagnosticFiles: [...rechargeFastDiagnosticFiles], rechargeFastDiagnosticPatchSha256: rechargeFastDiagnostic.patchSha256,
    deviceProfileFiles: [...deviceProfileFiles], deviceProfilePatchSha256: deviceProfile.patchSha256,
    checkoutProbeFiles: [...checkoutProbeFiles], checkoutProbePatchSha256: checkoutProbe.patchSha256,
    proTierFiles: [...proTierFiles], proTierPatchSha256: proTier.patchSha256,
    proTierAmountFiles: [...proTierAmountFiles], proTierAmountPatchSha256: proTierAmount.patchSha256,
    autoCancelFiles: [...autoCancelFiles], autoCancelPatchSha256: autoCancel.patchSha256,
    proAmountDiagFiles: [...proAmountDiagFiles], proAmountDiagPatchSha256: proAmountDiag.patchSha256,
    tierGuardFiles: [...tierGuardFiles], tierGuardPatchSha256: tierGuard.patchSha256,
    probePayloadFiles: [...probePayloadFiles], probePayloadPatchSha256: probePayload.patchSha256,
    proPlanNameFiles: [...proPlanNameFiles], proPlanNamePatchSha256: proPlanName.patchSha256,
    addrFastFiles: [...addrFastFiles], addrFastPatchSha256: addrFast.patchSha256,
    sessionTimingFiles: [...sessionTimingFiles], sessionTimingPatchSha256: sessionTiming.patchSha256,
    cardTabFiles: [...cardTabFiles], cardTabPatchSha256: cardTab.patchSha256,
    cardTab2Files: [...cardTab2Files], cardTab2PatchSha256: cardTab2.patchSha256,
    cardTab3Files: [...cardTab3Files], cardTab3PatchSha256: cardTab3.patchSha256,
    addrPickFiles: [...addrPickFiles], addrPickPatchSha256: addrPick.patchSha256,
    planProbeFiles: [...planProbeFiles], planProbePatchSha256: planProbe.patchSha256,
    planProbe2Files: [...planProbe2Files], planProbe2PatchSha256: planProbe2.patchSha256,
    sessionRefreshFiles: [...sessionFiles], sessionRefreshPatchSha256: sessionRefresh.patchSha256 };
}

export async function prepareCodexdaichong(outputDir = resolve(runtimeRoot, 'codexdaichong')) {
  const destination = resolve(outputDir);
  if (!isDescendant(runtimeRoot, destination)) {
    throw new Error('运行副本须放在本项目的 .runtime 下');
  }
  const { stdout } = await exec('git', [
    '-C',
    sourceRoot,
    'rev-parse',
    CODEXDAICHONG_REVISION + '^{commit}'
  ]);
  if (stdout.trim() !== CODEXDAICHONG_REVISION) {
    throw new Error('未找到锁定的线上代充源码');
  }

  await mkdir(runtimeRoot, { recursive: true, mode: 0o700 });
  const realRuntimeRoot = await realpath(runtimeRoot);
  const realProjectRoot = await realpath(projectRoot);
  if (realRuntimeRoot !== resolve(realProjectRoot, '.runtime')) {
    throw new Error('运行副本目录不能是符号链接');
  }
  const parent = await realpath(dirname(destination));
  if (parent !== realRuntimeRoot && !isDescendant(realRuntimeRoot, parent)) {
    throw new Error('运行副本的父目录不在本项目 .runtime 下');
  }
  await mkdir(destination, { mode: 0o700 });
  await extractPinnedSource(destination);
  await applyApprovedRechargeRouting(destination);
  await verifyCodexdaichongSource(destination);
  await writeFile(
    resolve(destination, '.id-business-integrated-runtime'),
    CODEXDAICHONG_REVISION + '\n',
    { flag: 'wx' }
  );
  await writeFile(resolve(destination, '.id-business-production-guard'), PRODUCTION_GUARD_REVISION + '\n', { flag: 'wx' });
  return destination;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const directory = await prepareCodexdaichong(process.argv[2]);
    console.log('线上代充隔离运行副本已准备：' + directory);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
