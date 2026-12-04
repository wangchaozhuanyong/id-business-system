(() => {
  'use strict';

  const prefix = '/api/local/auth/';
  const required = document.querySelector('meta[name="id-local-auth"]')?.content === 'required';
  const setupEmail = document.querySelector('meta[name="id-local-admin-setup"]')?.content;
  const actorMeta = document.querySelector('meta[name="id-local-actor"]')?.content;
  const challengeSiteKey = document.querySelector('meta[name="id-turnstile-site-key"]')?.content;
  const roles = { super: '超级管理员', admin: '管理员', supervisor: '主管', finance: '财务', registrar: '注册员', employee: '员工' };
  const roleAccess = {
    super: '员工权限、登录安全、系统设置与日常管理',
    admin: '日常业务管理、数据与监控、操作记录',
    supervisor: '本组工作汇总、登记业务 IP',
    finance: '充值银行卡、套餐用卡、对账，查看订单与统计',
    registrar: '邮箱及账号登记、查询邮件验证码、保存动态验证码',
    employee: '快速操作与本人负责的客户业务'
  };
  function isKnownActor(candidate) {
    return candidate?.id && Object.hasOwn(roles, candidate.role);
  }
  let actor = null;
  if (required && actorMeta) {
    try {
      const candidate = JSON.parse(decodeURIComponent(actorMeta));
      if (isKnownActor(candidate)) actor = candidate;
    } catch {
      // An invalid identity must open the login screen.
    }
  }

  const state = Object.freeze({
    status: setupEmail ? 'setup' : !required ? 'unconfigured' : actor ? 'signed-in' : 'signed-out',
    actor
  });
  const restoredEntry = window.history.state?.idSessionRestore === true;
  if (restoredEntry) {
    const { idSessionRestore, ...otherState } = window.history.state;
    window.history.replaceState(otherState, '');
  }
  let reloading = false;
  const $ = (selector, root = document) => root.querySelector(selector);

  function concealBusiness() {
    window.IDDesignAPI?.clearPageRegions?.();
    window.IDLocalData?.queries?.clear();
    const shell = $('.app-shell');
    if (shell) shell.hidden = true;
    const skipLink = $('.skip-link');
    if (skipLink) skipLink.hidden = true;
    for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
  }

  function reload() {
    if (reloading) return;
    reloading = true;
    concealBusiness();
    window.location.reload();
  }

  function lock(reason = 'invalid') {
    if (state.status !== 'signed-in' || reloading) return;
    const url = new URL(window.location.href);
    url.searchParams.set('auth_reason', ['expired', 'revoked', 'logout', 'network', 'device'].includes(reason) ? reason : 'invalid');
    window.history.replaceState(null, '', url);
    reload();
  }

  async function request(path, method = 'GET', body, timing) {
    const serialized = body === undefined ? undefined : JSON.stringify(body);
    const send = () => window.fetch(prefix + path, {
      method,
      cache: 'no-store',
      credentials: 'same-origin',
      ...(method === 'GET' && { signal: AbortSignal.timeout(12_000) }),
      ...(body === undefined
        ? {}
        : { headers: { 'Content-Type': 'application/json' }, body: serialized })
    });
    let response = await send();
    let result = await response.json().catch(() => null);
    if (method !== 'GET' && response.status === 403 && result?.code === 'SECURITY_CONFIRMATION_REQUIRED' &&
        await window.IDAccountSecurity?.verify()) {
      response = await send();
      result = await response.json().catch(() => null);
    }
    timing?.response(response);
    if (!response.ok || result === null) {
      if (response.status === 401 && path !== 'login') lock(result?.reason);
      const error = new Error(result?.error || '本机账户服务暂不可用，请重试。');
      error.status = response.status;
      throw error;
    }
    return result;
  }

  async function refresh() {
    const result = await request('session');
    if (
      result.configured !== required ||
      result.actor?.id !== state.actor?.id ||
      result.actor?.role !== state.actor?.role
    ) {
      if (!result.actor && state.status === 'signed-in') lock(result.reason);
      else reload();
    }
    else if (result.actor && (result.actor.name !== actor.name || result.actor.nicknameSet !== actor.nicknameSet))
      acceptActorLabel(result.actor);
    return state;
  }

  function acceptActorLabel(next) {
    actor = next;
    const api = window.IDDesignAPI;
    if (api) api.state.actor = next;
    const profile = $('#profile-button');
    if (profile) {
      $('.avatar', profile).textContent = Array.from(next.name)[0] || '本';
      $('.profile-name', profile).textContent = next.name;
    }
    void window.IDLocalData?.refreshOperatorLabels();
  }

  async function logout() {
    await request('logout', 'POST', {});
    lock('logout');
  }

  function showLogin() {
    concealBusiness();
    const setup = Boolean(setupEmail);
    const submitLabel = setup ? '设置密码并登录' : '登录';
    const gate = document.createElement('main');
    gate.id = 'local-auth-gate';
    gate.setAttribute('aria-labelledby', 'local-auth-title');
    gate.innerHTML = `
      <header class="local-auth-header">
        <div class="local-auth-brand">
          <img class="local-auth-mark" src="/brand/ai-subscription-mark.png" width="36" height="36" alt="" />
          <span class="local-auth-brand-name">AI订阅管理系统</span>
        </div>
        <span class="local-auth-badge"><svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 4.5 6v6c0 4.5 7.5 9 7.5 9s7.5-4.5 7.5-9V6z"/><path d="m8.5 12 2.3 2.3 4.7-4.7"/></svg>内部专网</span>
      </header>
      <aside class="local-auth-story" aria-label="品牌视觉">
        <p class="local-auth-story-eyebrow">AI SUBSCRIPTION / WORKSPACE</p>
        <p class="local-auth-story-copy"><span>让工作，</span><span>回到从容。</span></p>
        <svg class="local-auth-art" viewBox="0 0 520 340" fill="none" aria-hidden="true">
          <defs>
            <linearGradient id="auth-orbit-jade" x1="98" y1="70" x2="410" y2="280" gradientUnits="userSpaceOnUse">
              <stop stop-color="#9eafa0"/><stop offset=".23" stop-color="#567865"/><stop offset=".52" stop-color="#264b3c"/><stop offset=".78" stop-color="#739381"/><stop offset="1" stop-color="#b7c8b4"/>
            </linearGradient>
            <linearGradient id="auth-orbit-sage" x1="165" y1="50" x2="360" y2="300" gradientUnits="userSpaceOnUse">
              <stop stop-color="#e0e2c7"/><stop offset=".28" stop-color="#9ea98a"/><stop offset=".6" stop-color="#5c7258"/><stop offset="1" stop-color="#bec5a9"/>
            </linearGradient>
            <radialGradient id="auth-orbit-shadow">
              <stop stop-color="#203e2f" stop-opacity=".16"/><stop offset="1" stop-color="#203e2f" stop-opacity="0"/>
            </radialGradient>
          </defs>
          <g class="local-auth-art-guide" stroke="currentColor" stroke-width=".7">
            <circle cx="260" cy="162" r="145"/><circle cx="260" cy="162" r="170" stroke-dasharray="2 8"/>
            <path d="M260 4v24m0 268v24M78 162h24m316 0h24M91 33v14H77m352-14v14h14M91 291v-14H77m352 14v-14h14"/>
          </g>
          <ellipse cx="262" cy="293" rx="178" ry="31" fill="url(#auth-orbit-shadow)"/>
          <g transform="rotate(-28 260 158)">
            <ellipse cx="260" cy="158" rx="163" ry="86" stroke="#203f31" stroke-width="31"/>
            <ellipse cx="260" cy="154" rx="163" ry="86" stroke="url(#auth-orbit-jade)" stroke-width="28"/>
            <ellipse cx="260" cy="154" rx="150" ry="73" stroke="#e5ebdb" stroke-opacity=".46" stroke-width="1"/>
          </g>
          <g transform="rotate(48 260 158)">
            <ellipse cx="260" cy="158" rx="134" ry="78" stroke="#53674c" stroke-width="24"/>
            <ellipse cx="260" cy="154" rx="134" ry="78" stroke="url(#auth-orbit-sage)" stroke-width="21"/>
            <ellipse cx="260" cy="152" rx="134" ry="69" stroke="#f4f3de" stroke-opacity=".6" stroke-width="1"/>
          </g>
          <g transform="rotate(-28 260 158)">
            <path d="M97 158a163 86 0 0 0 326 0" stroke="#203f31" stroke-width="31"/>
            <path d="M97 154a163 86 0 0 0 326 0" stroke="url(#auth-orbit-jade)" stroke-width="28"/>
            <path d="M110 154a150 73 0 0 0 300 0" stroke="#d7e4d2" stroke-opacity=".45" stroke-width="1"/>
          </g>
          <circle cx="413" cy="86" r="5" fill="#8e9a77"/><circle cx="109" cy="242" r="3" fill="#8e9a77"/>
        </svg>
        <div class="local-auth-story-bottom"><p class="local-auth-story-caption">账号 / 订阅 / 订单</p><span aria-hidden="true">有序连接 · 从容掌握</span></div>
      </aside>
      <div class="local-auth-panel"><section class="local-auth-card">
        <p class="local-auth-kicker">${setup ? 'WELCOME' : 'WELCOME BACK'}</p>
        <h1 id="local-auth-title">${setup ? '设置本机管理员密码' : '工作台'}</h1>
        ${setup ? '' : `<div id="local-auth-session-check">
          <p role="status">正在检查此设备的登录状态…</p>
          <button type="button" class="button" hidden>重新检查</button>
        </div>`}
        <template id="local-auth-login-template">
        <p class="local-auth-intro">${setup ? '首次设置只在本机进行。完成后可在系统设置中管理员工。' : '受控内部业务中枢 · 仅限授权人员登录访问。'}</p>
        <form class="local-auth-form">
          <fieldset class="local-auth-stage" id="local-auth-credentials">
          <div class="local-auth-field">
          <label for="local-auth-email">登录邮箱</label>
          <input id="local-auth-email" name="email" type="email" autocomplete="username" placeholder="请输入登录邮箱" required maxlength="254" ${setup ? 'readonly' : ''} />
          </div>
          <div class="local-auth-field">
          <label for="local-auth-password">${setup ? '新密码' : '密码'}</label>
          <div class="local-auth-password-wrapper">
            <input id="local-auth-password" name="password" type="password" autocomplete="${setup ? 'new-password' : 'current-password'}" placeholder="${setup ? '请设置密码' : '请输入密码'}" required ${setup ? 'aria-describedby="local-auth-password-hint" maxlength="256"' : ''} />
            <button type="button" class="local-auth-password-toggle" aria-label="显示密码">
              <svg class="icon icon-eye" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path><circle cx="12" cy="12" r="3"></circle></svg>
            </button>
          </div>
          ${setup ? '<p id="local-auth-password-hint">请输入至少 12 个字符。</p>' : ''}
          </div>
          ${setup ? `<div class="local-auth-field">
          <label for="local-auth-confirmation">确认密码</label>
          <div class="local-auth-password-wrapper">
            <input id="local-auth-confirmation" name="confirmation" type="password" autocomplete="new-password" placeholder="请再次输入密码" required maxlength="256" />
            <button type="button" class="local-auth-password-toggle" aria-label="显示密码">
              <svg class="icon icon-eye" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path><circle cx="12" cy="12" r="3"></circle></svg>
            </button>
          </div></div>` : ''}
          <div class="local-auth-remember-row"><label class="local-auth-remember" for="local-auth-remember"><input id="local-auth-remember" name="remember" type="checkbox" checked />在此设备保持登录</label></div>
          ${challengeSiteKey ? '<div id="local-auth-challenge" aria-label="真人验证"><p role="status">正在载入真人验证…</p></div>' : ''}
          </fieldset>
          <fieldset class="local-auth-stage" id="local-auth-second-factor" hidden>
            <label for="local-auth-code">六位动态验证码或恢复码</label>
            <input id="local-auth-code" name="code" type="text" autocomplete="one-time-code" autocapitalize="characters" spellcheck="false" maxlength="32" disabled />
            <button type="button" class="button" id="local-auth-back">返回邮箱和密码</button>
          </fieldset>
          <p class="local-auth-reason" role="status" hidden></p>
          <p class="local-auth-error" role="alert" hidden></p>
          <button type="submit" class="button primary">${submitLabel}</button>
        </form></template>
        <button type="button" class="local-auth-tool-entry" id="local-auth-totp-open" aria-haspopup="dialog" aria-controls="local-auth-totp-dialog">
          <span class="local-auth-tool-icon"><svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="3" width="14" height="18" rx="3"/><path d="M9 8h6M9 12h2m2 0h2m-6 4h2m2 0h2"/></svg></span>
          <span class="local-auth-tool-label">2FA 验证码查询<span>无需登录，即时获取动态验证码</span></span>
          <svg class="icon local-auth-tool-arrow" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14m-6-6 6 6-6 6"/></svg>
        </button>
        <p class="local-auth-footnote"><svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="10" width="12" height="10" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></svg>仅限授权人员访问</p>
      </section></div>
      <footer class="local-auth-footer"><span>账号 · 订阅 · 订单</span><span>内部工作台</span></footer>
      <dialog class="local-auth-totp-dialog" id="local-auth-totp-dialog" aria-labelledby="local-auth-totp-title">
        <header class="local-auth-totp-heading"><h2 id="local-auth-totp-title">2FA 验证码查询</h2><button type="button" class="local-auth-totp-close" aria-label="关闭验证码查询"><svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M6 18 18 6"/></svg></button></header>
        <p class="local-auth-totp-intro">输入 Base32 密钥或 otpauth:// 验证器链接，验证码会按有效期自动更新。密钥仅在当前浏览器计算，不上传、不保存，关闭窗口即清空。已保存的个人验证器请登录后使用。</p>
        <form class="local-auth-totp-form" autocomplete="off" novalidate>
          <div class="local-auth-field"><label for="local-auth-totp-secret">2FA 密钥</label><textarea id="local-auth-totp-secret" rows="3" maxlength="2048" placeholder="粘贴密钥或 otpauth:// 链接" autocomplete="off" autocapitalize="off" spellcheck="false" data-no-draft aria-describedby="local-auth-totp-error"></textarea><p class="local-auth-error" id="local-auth-totp-error" role="alert" hidden></p></div>
          <button type="submit" class="button primary">获取验证码</button>
        </form>
        <div class="local-auth-totp-result" hidden>
          <div class="local-auth-totp-result-heading"><span>当前验证码</span><span>剩余 <span data-totp-countdown>—</span> 秒</span></div>
          <div class="local-auth-totp-code-row"><output class="local-auth-totp-code" aria-label="当前验证码">—</output><button type="button" class="button" data-totp-copy disabled>复制验证码</button></div>
        </div>
        <p class="local-auth-totp-status" role="status"></p>
        <p class="local-auth-totp-privacy"><svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 4.5 6v6c0 4.5 7.5 9 7.5 9s7.5-4.5 7.5-9V6z"/><path d="m8.5 12 2.3 2.3 4.7-4.7"/></svg>仅在此浏览器计算</p>
      </dialog>`;
    document.body.append(gate);
    bindLoginTotp(gate);
    const openForm = reason => {
      $('#local-auth-session-check', gate)?.remove();
      const template = $('#local-auth-login-template', gate);
      template.replaceWith(template.content);
      const title = $('#local-auth-title', gate);
      if (!setup) title.textContent = '登录工作台';
      window.IDTitleHelp?.attach(title, $('.local-auth-intro', gate));
      bindLoginForm(gate, setup, submitLabel, reason);
    };
    if (setup) openForm();
    else checkSavedSession(gate, openForm);
  }

  function checkSavedSession(gate, openForm) {
    const panel = $('#local-auth-session-check', gate);
    const status = $('[role="status"]', panel);
    const retry = $('button', panel);
    async function check(alreadyRestored) {
      retry.hidden = true;
      status.textContent = '正在检查此设备的登录状态…';
      let result;
      try {
        result = await request('session');
      } catch {
        // A failed read cannot establish that the session has expired.
      }
      if (result?.configured === true && result.actor === null) {
        openForm(result.reason);
        return;
      }
      if (result?.configured === true && isKnownActor(result.actor)) {
        if (!alreadyRestored) {
          // The first cross-site navigation may omit the Strict cookie. Fetch the workspace from this origin.
          window.history.replaceState({ ...window.history.state, idSessionRestore: true }, '');
          reload();
          return;
        }
        status.textContent = '当前设备已登录，工作台暂未打开。请重试。';
      } else {
        status.textContent = '暂时无法确认登录状态，请检查网络后重试。';
      }
      retry.hidden = false;
    }
    retry.addEventListener('click', () => void check(false));
    void check(restoredEntry);
  }

  function bindLoginForm(gate, setup, submitLabel, sessionReason) {
    const help = document.createElement('span');
    help.textContent = '勾选后从登录起保持10天，闲置或关闭浏览器不会提前到期。取消勾选时登录有效期为8小时。';
    window.IDTitleHelp?.attach($('.local-auth-remember', gate), help, 'field-help');
    const reasons = { expired: '登录已到期，请重新登录。', revoked: '账号密码、权限或启用状态已变化，请重新登录。',
      invalid: '登录已失效或已在其他设备退出，请重新登录。', logout: '已安全退出登录。',
      network: '当前网络尚未获准访问，请连接允许的网络。', device: '这台设备的登录许可已变化，请重新登录。' };
    const reason = reasons[new URL(window.location.href).searchParams.get('auth_reason')] || reasons[sessionReason];
    if (reason) { $('.local-auth-reason', gate).textContent = reason; $('.local-auth-reason', gate).hidden = false; }

    const form = $('.local-auth-form', gate);
    gate.querySelectorAll('.local-auth-password-toggle').forEach(btn => {
      btn.addEventListener('click', () => {
        const input = btn.closest('.local-auth-password-wrapper')?.querySelector('input');
        if (!input) return;
        const isPassword = input.type === 'password';
        input.type = isPassword ? 'text' : 'password';
        btn.setAttribute('aria-label', isPassword ? '隐藏密码' : '显示密码');
        btn.classList.toggle('active', isPassword);
      });
    });
    const submit = $('button[type="submit"]', form);
    const email = $('#local-auth-email', form);
    const password = $('#local-auth-password', form);
    const confirmation = $('#local-auth-confirmation', form);
    if (setup) email.value = setupEmail;
    const notice = $('.local-auth-error', form);
    const credentials = $('#local-auth-credentials', form);
    const secondFactor = $('#local-auth-second-factor', form);
    const code = $('#local-auth-code', form);
    const challenge = $('#local-auth-challenge', form);
    let widget, challengeToken = '', verification, timing, pendingDevice = false;
    if (challenge) {
      submit.disabled = true;
      const script = document.createElement('script');
      script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      script.async = true;
      const challengeError = () => {
        challengeToken = '';
        if (!verification) {
          submit.disabled = true;
          notice.textContent = '真人验证暂时无法加载，请刷新页面后重试。';
          notice.hidden = false;
        }
      };
      script.addEventListener('error', challengeError);
      script.addEventListener('load', () => {
        if (!window.turnstile) return challengeError();
        window.turnstile.ready(() => {
          challenge.replaceChildren();
          widget = window.turnstile.render(challenge, {
            sitekey: challengeSiteKey, action: 'login', language: 'zh-cn',
            size: challenge.clientWidth < 300 ? 'compact' : 'flexible',
            callback(token) {
              challengeToken = token;
              if (!pendingDevice && !form.hasAttribute('aria-busy')) submit.disabled = false;
            },
            'expired-callback'() {
              challengeToken = '';
              if (!verification) submit.disabled = true;
            },
            'error-callback': challengeError
          });
        });
      });
      document.head.append(script);
    }
    function showCredentials() {
      verification = undefined;
      pendingDevice = false;
      timing?.finish();
      timing = undefined;
      code.disabled = true;
      code.value = '';
      secondFactor.hidden = true;
      credentials.hidden = false;
      credentials.disabled = false;
      submit.disabled = Boolean(challenge && !challengeToken);
      submit.textContent = submitLabel;
      password.focus();
    }
    $('#local-auth-back', form).addEventListener('click', () => {
      notice.hidden = true;
      showCredentials();
    });
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (submit.disabled || pendingDevice || !verification && challenge && !challengeToken) return;
      notice.hidden = true;
      form.setAttribute('aria-busy', 'true');
      submit.disabled = true;
      submit.textContent = setup ? '正在设置密码…' : verification ? '正在验证…' : '正在登录…';
      const verifyingCode = Boolean(verification);
      let configured = false;
      try {
        if (setup) {
          await request('setup', 'POST', { password: password.value, confirmation: confirmation.value });
          configured = true;
        }
        timing = window.IDSiteTiming?.start('login');
        const result = verifyingCode
          ? await request('login/verify', 'POST', { verification, code: code.value.trim() }, timing)
          : await request('login', 'POST', {
          email: email.value.trim(),
          password: password.value,
          remember: $('#local-auth-remember', form).checked,
          ...(challenge ? { challenge: challengeToken } : {})
        }, timing);
        if (result.needsCode) {
          verification = result.verification;
          credentials.disabled = true;
          credentials.hidden = true;
          secondFactor.hidden = false;
          code.disabled = false;
          return;
        }
        if (result.pendingDevice) {
          pendingDevice = true;
          code.disabled = true;
          notice.textContent = '已提交设备申请。请在已批准的设备上确认，或请超级管理员批准，再在这里登录。';
          notice.hidden = false;
          timing?.finish();
          return;
        }
        if (!result.actor?.id) throw new Error('登录未完成，请重试。');
        timing?.finish();
        const url = new URL(window.location.href);
        url.searchParams.delete('auth_reason');
        window.history.replaceState(null, '', url);
        reload();
      } catch (error) {
        const diagnostic = timing?.finish(error);
        if (verifyingCode && error.status === 410) showCredentials();
        if (configured || (setup && error.status === 409 && error.message.includes('请直接登录'))) reload();
        else {
          notice.textContent = error.status ? error.message || '登录未完成，请重试。' : '暂时无法连接网站，请检查网络后重试。';
          notice.hidden = false;
          window.IDSiteTiming?.show(notice, diagnostic);
        }
      } finally {
        password.value = '';
        code.value = '';
        if (confirmation) confirmation.value = '';
        if (!verifyingCode && widget !== undefined && !reloading) {
          challengeToken = '';
          window.turnstile.reset(widget);
        }
        if (!reloading) {
          form.removeAttribute('aria-busy');
          submit.disabled = pendingDevice || Boolean(!verification && challenge && !challengeToken);
          submit.textContent = pendingDevice ? '等待设备批准' : verification ? '验证并登录' : submitLabel;
          if (!pendingDevice) (verification ? code : password).focus();
        }
      }
    });
    if (!gate.querySelector('dialog[open]') && document.activeElement === document.body) (setup ? password : email).focus();
  }

  function bindLoginTotp(gate) {
    const dialog = $('#local-auth-totp-dialog', gate);
    const opener = $('#local-auth-totp-open', gate);
    const form = $('.local-auth-totp-form', dialog);
    const input = $('#local-auth-totp-secret', form);
    const submit = $('button[type="submit"]', form);
    const notice = $('#local-auth-totp-error', form);
    const result = $('.local-auth-totp-result', dialog);
    const code = $('.local-auth-totp-code', result);
    const countdown = $('[data-totp-countdown]', result);
    const copy = $('[data-totp-copy]', result);
    const status = $('.local-auth-totp-status', dialog);
    let module, attempt = 0, revision = 0, timer, generate, current;
    window.IDTitleHelp?.attach($('#local-auth-totp-title', dialog), $('.local-auth-totp-intro', dialog));

    function clearResult() {
      revision++;
      window.clearTimeout(timer);
      generate = current = undefined;
      result.hidden = true;
      code.textContent = countdown.textContent = '—';
      copy.disabled = true;
      notice.hidden = true;
      input.removeAttribute('aria-invalid');
      status.textContent = '';
      submit.disabled = false;
      submit.textContent = '获取验证码';
      form.removeAttribute('aria-busy');
    }
    function clear() {
      clearResult();
      input.value = '';
      for (const help of dialog.querySelectorAll('details[open]')) help.open = false;
    }
    function showError(message) {
      notice.textContent = message;
      notice.hidden = false;
      input.setAttribute('aria-invalid', 'true');
    }
    const active = version => version === revision && dialog.open;
    async function update(version) {
      if (!active(version) || !generate) return;
      try {
        if (!current || current.expiresAt <= Date.now()) {
          copy.disabled = true;
          code.textContent = '—';
          const next = await generate(Date.now());
          if (!active(version)) return;
          current = next;
          code.textContent = next.code;
        }
        const remaining = Math.max(0, Math.ceil((current.expiresAt - Date.now()) / 1000));
        countdown.textContent = String(remaining);
        result.hidden = false;
        copy.disabled = remaining === 0;
        timer = window.setTimeout(() => void update(version), 250);
      } catch {
        if (!active(version)) return;
        clearResult();
        showError('无法更新验证码，请重新获取。');
      }
    }
    opener.addEventListener('click', () => {
      clear();
      dialog.showModal();
      input.focus();
    });
    $('.local-auth-totp-close', dialog).addEventListener('click', () => dialog.close());
    dialog.addEventListener('click', event => {
      if (event.target !== dialog) return;
      const bounds = dialog.getBoundingClientRect();
      if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) dialog.close();
    });
    dialog.addEventListener('close', clear);
    window.addEventListener('pagehide', () => { clear(); if (dialog.open) dialog.close(); });
    input.addEventListener('input', clearResult);
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (submit.disabled) return;
      clearResult();
      const version = revision;
      let source = input.value.trim();
      if (!source) { showError('请输入 2FA 密钥或验证器链接。'); input.focus(); return; }
      submit.disabled = true;
      submit.textContent = '正在计算…';
      form.setAttribute('aria-busy', 'true');
      try {
        module ??= import(`/assets/tools/totp.mjs?v=20261108&login-attempt=${++attempt}`).catch(() => {
          module = undefined;
          throw new Error('验证码组件加载失败，请重新点击获取验证码。');
        });
        const { prepareTotpBatch } = await module;
        if (!active(version)) return;
        // This uses the existing calculator only; saved accounts remain behind login.
        const { accounts, errors } = await prepareTotpBatch(source);
        source = '';
        if (!active(version)) return;
        if (errors.length) throw new Error(errors[0].replace(/^第 \d+ 行：/, ''));
        if (accounts.length !== 1) throw new Error('每次请输入一个密钥或验证器链接。');
        generate = accounts[0].generate;
        await update(version);
      } catch (error) {
        if (active(version)) showError(error.message || '无法计算验证码，请核对密钥后重试。');
      } finally {
        source = '';
        if (active(version)) {
          submit.disabled = false;
          submit.textContent = '获取验证码';
          form.removeAttribute('aria-busy');
        }
      }
    });
    copy.addEventListener('click', async () => {
      if (copy.disabled || !generate) return;
      const version = revision;
      copy.disabled = true;
      status.textContent = '';
      try {
        // Check expiry at the user's click, including after a suspended tab resumes.
        const next = await generate(Date.now());
        if (!active(version)) return;
        current = next;
        code.textContent = next.code;
        countdown.textContent = String(Math.max(0, Math.ceil((next.expiresAt - Date.now()) / 1000)));
        await navigator.clipboard.writeText(next.code);
        if (active(version)) status.textContent = '验证码已复制。';
      } catch {
        if (active(version)) status.textContent = '复制未完成，请选择验证码手动复制。';
      } finally {
        if (active(version)) copy.disabled = !current || current.expiresAt <= Date.now();
      }
    });
  }

  function openProfile() {
    const api = window.IDDesignAPI;
    if (!actor || !api) return;
    const nickname = actor.nicknameSet ? '' : `<form id="local-auth-nickname" class="form-section">${api.field('设置昵称', 'self-nickname', api.input('self-nickname', '', 'required maxlength="80" autocomplete="off"'), true, '首次保存后由管理员修改。')}<div class="form-footer"><button type="submit" class="button primary">保存昵称</button></div></form>`;
    api.openDrawer(
      '我的账号',
      '登录设备只显示本账号的会话。新签发的保持登录会话有效10天，普通登录有效8小时。退出某个设备会立即撤销该设备的访问权限。',
      `<div class="property-list"><div class="property-row"><span>昵称</span><strong>${api.esc(actor.name)}</strong></div><div class="property-row"><span>登录邮箱</span><strong>${api.esc(actor.email)}</strong></div><div class="property-row"><span>角色</span><strong>${roles[actor.role]}</strong></div></div>${nickname}<section class="local-auth-devices"><div class="section-title-row"><h3>账号安全</h3>${api.titleInfo('账号安全', '两步验证用于登录和重要操作。启用设备限制后，每台新电脑和浏览器都需要批准。', 'local-profile-security-help')}</div><div id="local-auth-personal-security" aria-live="polite"></div></section><section class="local-auth-devices" aria-labelledby="local-auth-devices-title"><div class="section-heading"><h3 id="local-auth-devices-title">登录设备</h3><button type="button" class="button" id="local-auth-devices-refresh">刷新</button></div><div id="local-auth-device-list" aria-live="polite"></div></section>`,
      `${api.button('关闭', 'drawer-close')}<button type="button" id="local-auth-sign-out" class="button danger">退出登录</button>`
    );
    const deviceList = $('#local-auth-device-list');
    const deviceRefresh = $('#local-auth-devices-refresh');
    void window.IDAccountSecurity?.personal($('#local-auth-personal-security'));
    async function loadDevices() {
      if (deviceRefresh.disabled) return;
      deviceRefresh.disabled = true;
      deviceList.setAttribute('aria-busy', 'true');
      if (!deviceList.children.length) deviceList.textContent = '正在读取登录设备…';
      try {
        const { items } = await request('devices');
        if (!deviceList.isConnected) return;
        const date = value => new Date(value).toLocaleString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' });
        deviceList.innerHTML = items.map(row => `<article class="local-auth-device"><div><strong>${api.esc(row.device)}${row.current ? '（当前设备）' : ''}</strong><p>${row.remembered ? '保持登录' : '普通登录'} · 最近使用 ${api.esc(date(row.lastUsedAt))}</p><p>有效至 ${api.esc(date(row.expiresAt))}</p></div><button type="button" class="button danger" data-device-id="${api.esc(row.id)}">退出此设备</button></article>`).join('') || '<p>暂无其他登录设备。</p>';
        for (const button of deviceList.querySelectorAll('[data-device-id]')) button.addEventListener('click', () => {
          api.confirmAction('退出登录设备', '该设备将立即失去访问权限，需要重新登录才能继续使用。', async () => {
            await api.withActionFeedback(button, async () => {
              const result = await request('devices/' + button.dataset.deviceId, 'DELETE');
              if (result.current) lock('logout');
              else await loadDevices();
              return true;
            }, { pending: '正在退出设备…', success: '已退出该登录设备', failure: '退出未完成，请重试' });
          }, '退出此设备');
        });
      } catch (error) {
        if (deviceList.isConnected) deviceList.textContent = error.message || '登录设备读取失败，请点击刷新重试。';
      } finally {
        deviceRefresh.disabled = false;
        deviceList.removeAttribute('aria-busy');
      }
    }
    deviceRefresh.addEventListener('click', () => void loadDevices());
    void loadDevices();
    $('#local-auth-nickname')?.addEventListener('submit', async (event) => {
      event.preventDefault();
      event.stopPropagation();
      const form = event.currentTarget;
      const submit = $('button[type=submit]', form);
      if (submit.disabled) return;
      submit.disabled = true;
      try {
        const result = await request('nickname', 'POST', { nickname: form.elements['self-nickname'].value.trim() });
        acceptActorLabel(result.actor);
        if (form.isConnected) openProfile();
        api.notify('昵称已保存');
      } catch (error) {
        api.notify(error.message || '昵称未保存，请重试');
      } finally {
        submit.disabled = false;
      }
    });
    const button = $('#local-auth-sign-out');
    button.addEventListener('click', async () => {
      if (button.disabled) return;
      button.disabled = true;
      try {
        await logout();
      } catch (error) {
        api.notify(error.message || '退出未完成，请重试。');
      } finally {
        if (!reloading) button.disabled = false;
      }
    });
  }

  const staff = { rows: [], status: 'idle', error: '', saving: false, loading: false, tab: 'accounts' };
  let employeeRead;
  const employeeDraftKey = (id) => `local-staff:${id || 'new'}`;

  function bindEmployeeRead(api) {
    const region = $('#main [data-employee-region]');
    if (!region || employeeRead?.region === region) return;
    employeeRead?.finish();
    employeeRead = api.beginRegionRead(region, region.querySelector('[data-employee-progress]'), {
      refreshButton: $('[data-action="ops-local-staff-reload"]', region)
    });
  }
  async function loadEmployees(api, force = false) {
    if (actor?.role !== 'super') return;
    if (staff.loading) {
      bindEmployeeRead(api);
      return;
    }
    if (!force && staff.status !== 'idle') return;
    staff.loading = true;
    bindEmployeeRead(api);
    try {
      const { employees } = await request('employees');
      if (!Array.isArray(employees)) throw new Error('未收到员工账户资料。');
      staff.rows = employees;
      staff.status = 'ready';
      staff.error = '';
      return true;
    } catch (error) {
      if (staff.status !== 'ready') staff.status = 'error';
      staff.error = error.message || '无法载入员工账户。';
      return false;
    } finally {
      employeeRead?.finish();
      employeeRead = undefined;
      staff.loading = false;
      if (!reloading && api.state.route === 'settings/accounts') {
        if (staff.status === 'ready' && staff.error) {
          const notice = $('#main [data-employee-error]');
          if (notice) {
            notice.textContent = staff.error + ' 已保留上次员工列表。';
            notice.hidden = false;
          }
        } else api.render();
      }
    }
  }

  function renderEmployees(api) {
    const {
      header,
      empty,
      button,
      esc,
      textAction,
      tag,
      pageRows,
      table,
      pagination,
      state: view
    } = api;
    const title = header('员工与权限', '由超级管理员管理本机员工账户和角色。');
    if (state.status === 'unconfigured')
      return (
        title +
        `<section class="panel">${empty('尚未启用员工登录', '请先在本机初始化超级管理员。')}${button('查看操作记录', 'ops-go', '', 'orders', 'data-route="settings/audit"')}</section>`
      );
    if (actor?.role !== 'super')
      return (
        title +
        `<section class="panel">${empty('无权管理员工', '此功能仅向超级管理员开放。')}</section>`
      );
    const region = '<section class="panel design-async-region" data-employee-region><div data-employee-progress role="status" hidden></div>';
    if (staff.status === 'idle')
      return (
        title +
        `${region}<div class="design-loading-rows" aria-label="员工账户"><div class="design-loading-row"></div><div class="design-loading-row"></div><div class="design-loading-row"></div></div></section>`
      );
    if (staff.status === 'error')
      return (
        title +
        `${region}${empty('员工账户载入失败', staff.error)}${button('重试', 'ops-local-staff-reload')}</section>`
      );

    const tabs = `<div class="tabs" role="tablist" aria-label="员工与权限">${[
      ['accounts', '员工账户'],
      ['roles', '角色权限']
    ]
      .map(
        ([tab, label]) =>
          `<button type="button" class="tab ${staff.tab === tab ? 'active' : ''}" role="tab" aria-selected="${staff.tab === tab}" data-action="ops-local-staff-tab" data-id="${tab}">${label}</button>`
      )
      .join('')}</div>`;
    if (staff.tab === 'roles')
      return (
        title +
        `${region}${tabs}${table(
          [
            { id: 'name', label: '角色' },
            { id: 'access', label: '本机权限' }
          ],
          [
            ...Object.entries(roles).map(([id, name]) => ({ id, name, access: roleAccess[id] }))
          ],
          '',
          'local-employee-roles'
        )}</section>`
      );

    const query = String(view.query || '')
      .trim()
      .toLowerCase();
    const rows = staff.rows.filter(({ name, email }) =>
      `${name} ${email}`.toLowerCase().includes(query)
    );
    const list = rows.length
      ? table(
          [
            { id: 'name', label: '昵称' },
            { id: 'email', label: '登录邮箱' },
            { id: 'role', label: '角色', render: (row) => esc(roles[row.role] || '未知') },
            {
              id: 'active',
              label: '状态',
              render: (row) => tag(row.active ? '启用' : '停用', row.active ? 'success' : '')
            },
            {
              id: 'actions',
              label: '操作',
              action: true,
              render: (row) =>
                `<div class="action-links">${textAction('编辑', 'ops-local-staff-edit', `data-id="${esc(row.id)}"`)}${row.role === 'super' ? '' : textAction(row.active ? '停用' : '启用', 'ops-local-staff-toggle', `data-id="${esc(row.id)}"`)}</div>`
            }
          ],
          pageRows(rows, row => row.createdAt),
          '',
          'local-employee-accounts'
        ) + pagination(rows.length)
      : empty('未找到员工', '可调整关键词或新增员工。');
    return (
      title +
      `${region}${tabs}<div class="toolbar"><div class="toolbar-left"><div class="search-field">${api.icon('search')}<input data-auto-search id="ops-list-search" type="search" aria-label="搜索员工" value="${esc(view.query || '')}" placeholder="搜索姓名或邮箱" /></div></div><div class="toolbar-right">${button('刷新', 'ops-local-staff-reload')}${button('新增员工', 'ops-local-staff-add', 'primary', 'plus')}</div></div><div class="inline-notice warning" data-employee-error role="status" ${staff.error ? '' : 'hidden'}>${staff.error ? `${esc(staff.error)} 已保留上次员工列表。` : ''}</div>${list}</section>`
    );
  }

  function editEmployee(api, id = '') {
    if (actor?.role !== 'super' || staff.saving) return;
    const original = staff.rows.find((row) => row.id === id);
    if (id && !original) return;
    const context = employeeDraftKey(id);
    const cached = api.state.drafts.get(context);
    const stale = original && cached && Number(cached['staff-version']) !== original.version;
    const draft = cached;
    const superAccount = original?.role === 'super';
    const teamLeads = staff.rows.filter(row => row.role === 'supervisor' && row.active).map(row => [row.id, row.name]);
    const { field, input, select, openDrawer, button, esc } = api;
    const fields =
      field(
        '员工昵称',
        'local-staff-name',
        input(
          'local-staff-name',
          draft?.['local-staff-name'] ?? original?.name ?? '',
          'maxlength="80"'
        ),
        true
      ) +
      field(
        '登录邮箱',
        'local-staff-email',
        input(
          'local-staff-email',
          draft?.['local-staff-email'] ?? original?.email ?? '',
          `type="email" autocomplete="off" maxlength="254" ${original ? 'readonly' : ''}`
        ),
        true
      ) +
      field(
        '角色',
        'local-staff-role',
        superAccount
          ? input('local-staff-role', roles.super, 'readonly')
          : select(
              'local-staff-role',
              Object.entries(roles).filter(([role]) => role !== 'super'),
              draft?.['local-staff-role'] ?? original?.role ?? 'employee'
            ),
        true
      ) +
      (superAccount ? '' : field('所属主管', 'local-staff-team-lead',
        select('local-staff-team-lead', [['', teamLeads.length ? '暂不分配' : '暂无启用的主管'], ...teamLeads],
        draft?.['local-staff-team-lead'] ?? original?.teamLeadId ?? ''), false, '分配后，主管可查看这名员工的小组订单与客户统计，并办理其名下订单的续费。')) +
      field(
        original ? '新密码' : '登录密码',
        'local-staff-password',
        input(
          'local-staff-password',
          '',
          'type="password" autocomplete="new-password" data-no-draft'
        ),
        !original,
        original ? '留空保留原密码。新密码需为 12–128 个字符。' : '请使用 12–128 个字符。'
      );
    openDrawer(
      original ? '编辑员工' : '新增员工',
      original ? '保存后会更新该账户的本机登录资料。' : '账户启用后即可在本机登录。',
      `<form id="ops-local-staff-form" novalidate><input type="hidden" name="staff-id" value="${esc(id)}" /><input type="hidden" name="staff-version" value="${esc(draft?.['staff-version'] ?? original?.version ?? '')}" /><div class="form-grid">${fields}</div><p class="local-auth-error" role="alert" hidden></p></form>`,
      `${button('取消', 'drawer-close')}<button type="submit" class="button primary" form="ops-local-staff-form">核对并保存</button>`,
      context
    );
    if (!superAccount) {
      const role = $('#local-staff-role'), lead = $('#local-staff-team-lead');
      const updateTeamField = () => {
        lead.disabled = role.value !== 'employee';
        lead.closest('.field').hidden = lead.disabled;
      };
      updateTeamField();
      role.addEventListener('change', updateTeamField);
    }
    if (stale) api.notify('账户资料已变化，未提交的输入已保留；保存时将再次核对版本。');
  }

  function readEmployeeDetails(form) {
    const value = (name) => form.elements.namedItem(name)?.value || '';
    return {
      id: value('staff-id'),
      version: Number(value('staff-version')),
      name: value('local-staff-name').trim(),
      email: value('local-staff-email').trim(),
      role: value('local-staff-role'),
      teamLeadId: value('local-staff-team-lead')
    };
  }

  function reportSaveError(api, form, error) {
    const message = error.message || '未能保存员工账户，请重试。';
    const notice = form && $('.local-auth-error', form);
    if (notice?.isConnected) {
      notice.textContent = message;
      notice.hidden = false;
    } else {
      api.notify(message);
    }
    if (error.status === 409) void loadEmployees(api, true);
  }

  async function persistEmployee(api, payload, original, form) {
    if (staff.saving || staff.loading) return;
    const context = employeeDraftKey(original?.id);
    const submittedDraft = form ? JSON.stringify(api.readDraft(form)) : null;
    staff.saving = true;
    const submit = $('button[form="ops-local-staff-form"]');
    if (submit) submit.disabled = true;
    try {
      const path = original ? 'employees/' + encodeURIComponent(original.id) : 'employees';
      const { employee } = await request(path, original ? 'PATCH' : 'POST', payload);
      if (!employee?.id) throw new Error('未收到已保存的员工账户。');
      if (original?.id === actor.id) {
        reload();
        return;
      }
      const currentForm = api.state.drawerContext === context
        ? document.querySelector('#drawer[open] #ops-local-staff-form') : null;
      if (currentForm) api.state.drafts.set(context, api.readDraft(currentForm));
      const draft = api.state.drafts.get(context);
      if (form?.isConnected && currentForm === form &&
          JSON.stringify(api.readDraft(form)) === submittedDraft) api.closeDrawer();
      if (submittedDraft && JSON.stringify(draft) === submittedDraft)
        api.state.drafts.delete(context);
      else if (submittedDraft && draft && original) {
        // This save advanced our own version; retain edits made while it was pending.
        draft['staff-version'] = String(employee.version);
        if (currentForm) currentForm.elements.namedItem('staff-version').value = String(employee.version);
      }
      api.notify('员工账户已保存');
      await loadEmployees(api, true);
    } catch (error) {
      reportSaveError(api, form, error);
    } finally {
      staff.saving = false;
      if (submit?.isConnected) submit.disabled = false;
    }
  }

  function submitEmployee(api, form) {
    if (actor?.role !== 'super' || staff.saving || staff.loading) return;
    const details = readEmployeeDetails(form);
    const original = staff.rows.find(({ id }) => id === details.id);
    if (details.id && !original) return;
    const passwordControl = form.elements.namedItem('local-staff-password');
    const password = passwordControl.value;
    const length = Array.from(password).length;
    const validPassword = !password
      ? Boolean(original)
      : length >= 12 && length <= 128 && !/[\0\r\n]/u.test(password);
    const validEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(details.email);
    const role = original?.role === 'super' ? 'super' : details.role;
    const validRole = Object.hasOwn(roles, role) && (role !== 'super' || original?.role === 'super');
    api.setError('local-staff-name', details.name ? '' : '请填写员工昵称');
    api.setError('local-staff-email', validEmail ? '' : '请输入有效邮箱');
    api.setError('local-staff-password', validPassword ? '' : '密码需为 12–128 个字符');
    api.setError('local-staff-role', validRole ? '' : '请选择有效角色');
    if (!details.name || !validEmail || !validPassword || !validRole) return;
    const fields = { name: details.name, role, ...(role === 'employee' && { teamLeadId: details.teamLeadId }),
      ...(password ? { password } : {}) };
    const payload = original
      ? { ...fields, version: details.version, active: original.active }
      : { ...fields, email: details.email };
    api.confirmAction('确认保存员工账户', `${details.name} · ${roles[role]}`, () => {
      passwordControl.value = '';
      void persistEmployee(api, payload, original, form);
    });
  }

  function employeeAction(api, action, id) {
    if (actor?.role !== 'super' || staff.saving) return;
    if (action === 'ops-local-staff-tab' && (id === 'accounts' || id === 'roles')) {
      staff.tab = id;
      api.render();
    } else if (action === 'ops-local-staff-add') editEmployee(api);
    else if (action === 'ops-local-staff-edit') editEmployee(api, id);
    else if (action === 'ops-local-staff-reload') void api.withActionFeedback(null,
      () => loadEmployees(api, true),
      { pending: '正在刷新员工列表…', success: '员工列表已刷新', failure: '员工列表读取失败，请重试' });
    else if (action === 'ops-local-staff-toggle') {
      const original = staff.rows.find((row) => row.id === id);
      if (!original || original.role === 'super') return;
      const active = !original.active;
      api.confirmAction(
        active ? '启用员工账户' : '停用员工账户',
        active ? `${original.name} 可以重新登录。` : `${original.name} 的当前登录会话将失效。`,
        () =>
          void persistEmployee(
            api,
            {
              name: original.name,
              role: original.role,
              active,
              version: original.version
            },
            original
          )
      );
    }
  }

  window.IDLocalAuth = Object.freeze({
    getState: () => state,
    ready: () => Promise.resolve(state),
    lock,
    refresh,
    logout,
    openProfile,
    accountRequest: request,
    renderEmployees,
    loadEmployees,
    submitEmployee,
    employeeAction
  });

  if (state.status === 'signed-out' || state.status === 'setup') showLogin();
  if (state.status === 'signed-in') {
    let activityPending = false, lastActivity = 0;
    let reconnectBanner;
    const watchedDocuments = new WeakSet();
    function placeConnectionStatus() {
      if (!reconnectBanner) return;
      const modals = [...document.querySelectorAll('dialog[open]')].filter(node => node.matches(':modal'));
      const focusedModal = document.activeElement?.closest('dialog');
      const host = modals.includes(focusedModal) ? focusedModal : modals.at(-1) || document.body;
      if (reconnectBanner.parentElement === host) return;
      const footer = host.querySelector(':scope > .drawer-footer, :scope > .confirm-actions');
      host.insertBefore(reconnectBanner, footer);
    }
    new MutationObserver(placeConnectionStatus).observe(document.body, {
      childList: true, subtree: true, attributes: true, attributeFilter: ['open']
    });
    document.addEventListener('focusin', placeConnectionStatus);
    function connectionStatus(failed) {
      if (!failed) { reconnectBanner?.remove(); reconnectBanner = undefined; return; }
      if (reloading) return;
      if (reconnectBanner) { placeConnectionStatus(); return; }
      const banner = reconnectBanner = document.createElement('div');
      banner.id = 'local-auth-connection';
      banner.setAttribute('role', 'status');
      banner.innerHTML = '<span>连接暂时中断，已保留当前页面，请稍后重试。</span><button type="button" class="button">重新连接</button>';
      placeConnectionStatus();
      $('button', banner).addEventListener('click', async event => {
        event.currentTarget.disabled = true;
        try { await refresh(); connectionStatus(false); }
        catch { if (banner.isConnected) $('button', banner).disabled = false; }
      });
    }
    async function activity(event) {
      // Timers, SSE/polling, synthetic events and a merely open tab never renew a session.
      if (!event.isTrusted || document.hidden || activityPending || reloading || Date.now() - lastActivity < 120_000) return;
      activityPending = true;
      lastActivity = Date.now();
      try { await request('activity', 'POST', {}); connectionStatus(false); }
      catch { connectionStatus(true); lastActivity = Date.now() - 110_000; }
      finally { activityPending = false; }
    }
    function watchDocument(target) {
      if (!target || watchedDocuments.has(target)) return;
      watchedDocuments.add(target);
      target.addEventListener('pointerdown', activity, { passive: true, capture: true });
      target.addEventListener('keydown', activity, { passive: true, capture: true });
    }
    watchDocument(document);
    document.addEventListener('load', event => {
      if (event.target.tagName !== 'IFRAME') return;
      try { watchDocument(event.target.contentDocument); } catch { /* Cross-origin frames are not inspected. */ }
    }, true);
    const checkConnection = () => void refresh().then(() => connectionStatus(false), () => connectionStatus(true));
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) checkConnection();
    });
    window.addEventListener('online', checkConnection);
    window.addEventListener('pageshow', (event) => {
      if (event.persisted) checkConnection();
    });
  }
})();
