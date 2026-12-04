"""在导航 ChatGPT 之前把授权 JSON 的会话写入工作区浏览器。

该模块不导入 worker 的主程序（因此不需要 X11、fcntl 或容器挂载），
便于在任意平台单测注入顺序与 Cookie 规则。
"""

import json
import time

WORKSPACE_ORIGIN = "https://chatgpt.com/"
SESSION_COOKIE = "__Secure-next-auth.session-token"
SESSION_CHUNK = 3936
SAME_SITE_VALUES = {"Strict", "Lax", "None"}

# 与自动代充的结账判定和地区设定保持一致：既显示结账失败原因，也用页面可见的
# 币种标记核对“线路国家”和“定价地区”是否一致，不依赖未公开接口。
CHECKOUT_DIAGNOSTIC_SCRIPT = r"""
(() => {
  const EXPECTED = __EXPECTED_COUNTRY__;
  const CURRENCY = {
    PH: { label: 'PHP', marks: ['₱', 'PHP'] },
    EG: { label: 'EGP', marks: ['EGP', 'E£'] },
    US: { label: 'USD', marks: ['USD', 'US$'] }
  };
  const FAILURES = [
    ['Checkout could not be completed', '结账未能完成：通常是出口 IP 被风控，或出口国家与所选套餐国家不一致。请回到工作台更换线路并重新测速。'],
    ['checkout session has expired', '结账会话已过期：请返回定价页重新发起，或回工作台换线路重试。'],
    ['You already have a subscription', '该账号已有未到期订阅：不能重复购买，请核对账号或改用手动续费流程。'],
    ['Your account is not eligible', '该账号不符合当前套餐或地区条件：请确认出口 IP 国家与套餐国家一致。']
  ];
  const VERIFY = [
    'Verify you are human',
    'Just a moment',
    'Checking your browser',
    'Complete the security check',
    'Enable JavaScript and cookies to continue'
  ];
  let failureShown = false;
  const detail = [];
  const bar = document.createElement('div');
  bar.setAttribute('data-lcs-region-check', '1');
  bar.style.cssText = 'position:fixed;left:0;right:0;top:0;z-index:2147483646;' +
    'font:13px/1.5 system-ui,-apple-system,sans-serif;padding:6px 12px;color:#fff;' +
    'background:#374151;box-shadow:0 2px 8px rgba(0,0,0,.25)';
  const fail = document.createElement('div');
  fail.setAttribute('data-lcs-checkout-diagnostic', '1');
  fail.style.cssText = 'position:fixed;left:16px;right:16px;bottom:16px;z-index:2147483647;' +
    'background:#1f2937;color:#fff;font:14px/1.6 system-ui,-apple-system,sans-serif;' +
    'padding:12px 16px;border-radius:10px;box-shadow:0 8px 30px rgba(0,0,0,.35);white-space:pre-line;display:none';
  const mount = () => {
    if (!document.documentElement) return false;
    if (!bar.isConnected) document.documentElement.appendChild(bar);
    if (!fail.isConnected) document.documentElement.appendChild(fail);
    return true;
  };
  const paint = (text, ok) => {
    bar.textContent = text;
    bar.style.background = ok === true ? '#166534' : ok === false ? '#991b1b' : '#374151';
  };
  const scan = () => {
    if (!mount() || !document.body) return;
    const text = document.body.innerText || '';
    if (!failureShown) {
      const verify = VERIFY.find((flag) => text.includes(flag)) ||
        (document.querySelector('iframe[src*="challenges.cloudflare.com"], iframe[src*="hcaptcha"]') ? '人机验证' : '');
      if (verify) {
        failureShown = true;
        fail.textContent = '当前线路触发了人机验证（' + verify + '）：请在窗口内完成验证。' +
          '若反复出现或一直无法通过，说明该线路 IP 已被标记，请回工作台更换住宅线路后重试。';
        fail.style.display = 'block';
      }
      for (const [flag, message] of FAILURES) {
        if (text.includes(flag)) {
          failureShown = true;
          fail.textContent = message + (detail.length ? '\n\n接口诊断：' + detail.join('\n') : '');
          fail.style.display = 'block';
          break;
        }
      }
    }
    if (!EXPECTED || !CURRENCY[EXPECTED]) return;
    const expected = CURRENCY[EXPECTED];
    const hasExpected = expected.marks.some((mark) => text.includes(mark));
    const other = Object.entries(CURRENCY)
      .filter(([code]) => code !== EXPECTED)
      .find(([, item]) => item.marks.some((mark) => text.includes(mark)));
    if (hasExpected) {
      paint('线路 ' + EXPECTED + ' · 页面币种 ' + expected.label + ' · 一致', true);
    } else if (other) {
      paint('线路 ' + EXPECTED + ' · 页面币种 ' + other[1].label + ' · 不一致：请回工作台更换 ' +
        EXPECTED + ' 线路并重新测速', false);
    } else {
      paint('线路 ' + EXPECTED + ' · 尚未识别页面币种（打开定价页后自动核对）', null);
    }
  };
  (() => {
    const original = window.fetch;
    if (!original) return;
    window.fetch = function (...args) {
      return original.apply(this, args).then((response) => {
        try {
          const url = String((args[0] && args[0].url) || args[0] || '');
          if (url.indexOf('/backend-api/payments/checkout') >= 0) {
            const clone = response.clone();
            clone.text().then((body) => {
              detail.push('checkout ' + response.status + ' ' + body.replace(/\s+/g, ' ').slice(0, 260));
              scan();
            }).catch(() => {});
          }
        } catch (error) {}
        return response;
      });
    };
    original('https://chatgpt.com/cdn-cgi/trace').then((r) => r.text()).then((text) => {
      const loc = (text.match(/^loc=([A-Za-z]{2})/m) || [])[1];
      if (loc) { detail.push('出口国家 ' + loc); scan(); }
    }).catch(() => {});
  })();
  setInterval(scan, 2500);
  new MutationObserver(scan).observe(document.documentElement, { childList: true, subtree: true });
})();
"""



def cookie_spec(name, value, *, domain=None, path="/", secure=None, http_only=None,
                same_site=None, host_only=False):
    same_site = same_site if same_site in SAME_SITE_VALUES else "Lax"
    if secure is None:
        secure = same_site == "None" or name.startswith("__Host-") or name.startswith("__Secure-")
    spec = {"name": name, "value": value, "secure": bool(secure),
            "httpOnly": True if http_only is None else bool(http_only), "sameSite": same_site}
    if name.startswith("__Host-") or name.startswith("__Secure-"):
        # Prefixed cookies only accept a url, never a domain or path.
        spec["url"] = WORKSPACE_ORIGIN
        return spec
    bare = (domain or "chatgpt.com").strip().lower().lstrip(".") or "chatgpt.com"
    spec["domain"] = bare if host_only else "." + bare
    spec["path"] = path or "/"
    return spec


def session_cookie_specs(session):
    """Mirror the pinned engine's cookie rules so the desktop sees the exported login."""
    if not session:
        return []
    specs, names = [], set()

    def add(spec):
        if spec and spec["name"] and spec["value"]:
            specs.append(spec)
            names.add(spec["name"])

    exported = {(cookie.get("name") or "").strip() for cookie in session.get("cookies", [])}
    has_token = any(name == SESSION_COOKIE or name.startswith(SESSION_COOKIE + ".") for name in exported)
    token = session.get("token") or ""
    if token and not has_token:
        chunks = [token[index:index + SESSION_CHUNK] for index in range(0, len(token), SESSION_CHUNK)]
        for index, chunk in enumerate(chunks):
            suffix = ".%d" % index if len(chunks) > 1 else ""
            add(cookie_spec(SESSION_COOKIE + suffix, chunk, secure=True, http_only=True))
    if session.get("deviceId") and "oai-did" not in names:
        add(cookie_spec("oai-did", session["deviceId"], secure=True, http_only=False))
    if session.get("accountId") and "_account" not in names:
        add(cookie_spec("_account", session["accountId"], secure=True, http_only=True))
    if session.get("csrfToken") and "__Host-next-auth.csrf-token" not in names:
        add(cookie_spec("__Host-next-auth.csrf-token", session["csrfToken"], secure=True, http_only=True))
    for pair in (session.get("cookieHeader") or "").split(";"):
        name, separator, value = pair.partition("=")
        name, value = name.strip(), value.strip()
        if separator and name and value and name not in names:
            add(cookie_spec(name, value))
    for cookie in session.get("cookies", []):
        name = (cookie.get("name") or "").strip()
        value = cookie.get("value") or ""
        domain = (cookie.get("domain") or "chatgpt.com").strip().lower().lstrip(".")
        if not name or not value or (domain != "chatgpt.com" and not domain.endswith(".chatgpt.com")):
            continue
        add(cookie_spec(name, value, domain=domain or "chatgpt.com", path=cookie.get("path") or "/",
                        secure=cookie.get("secure"), http_only=cookie.get("httpOnly"),
                        same_site=cookie.get("sameSite"), host_only=cookie.get("hostOnly") is True))
    return specs


def apply_workspace_session(proof):
    """Write the exported cookies before the first navigation. Returns True when applied."""
    if not getattr(proof, "startup_target", None):
        return False
    with proof.lock:
        deadline = time.monotonic() + 15
        if (getattr(proof, "config", None) or {}).get("existingProfile"):
            # The profile owns this history. Never extract or replay its URLs in the workbench.
            proof.command("Target.createTarget", {"url": "chrome://history/"}, deadline)
            proof.command("Target.closeTarget", {"targetId": proof.startup_target}, deadline)
            proof.startup_target = None
            return True
        target = proof.command("Target.createTarget", {"url": "about:blank"}, deadline)["targetId"]
        page = proof.command("Target.attachToTarget", {"targetId": target, "flatten": True}, deadline)["sessionId"]
        proof.command("Network.enable", {}, deadline, page)
        # 结账失败的诊断提示要在首个文档加载前注册，否则长会话里只刷新页面看不到。
        country = str((getattr(proof, "config", None) or {}).get("expectedCountry") or "").upper()
        source = CHECKOUT_DIAGNOSTIC_SCRIPT.replace("__EXPECTED_COUNTRY__", json.dumps(country))
        proof.command("Page.addScriptToEvaluateOnNewDocument",
                      {"source": source}, deadline, page)
        # Cookies are written before the first navigation so the page opens
        # already signed in; an unusable export leaves the window on the login UI.
        for spec in session_cookie_specs(proof.session):
            try:
                proof.command("Network.setCookie", spec, deadline, page)
            except (KeyError, TimeoutError, ValueError):
                continue
        proof.command("Page.navigate", {"url": WORKSPACE_ORIGIN}, deadline, page)
        proof.command("Target.closeTarget", {"targetId": proof.startup_target}, time.monotonic() + 2)
        proof.startup_target = None
    return True
