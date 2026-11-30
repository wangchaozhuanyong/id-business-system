"""在导航 ChatGPT 之前把授权 JSON 的会话写入工作区浏览器。

该模块不导入 worker 的主程序（因此不需要 X11、fcntl 或容器挂载），
便于在任意平台单测注入顺序与 Cookie 规则。
"""

import time

WORKSPACE_ORIGIN = "https://chatgpt.com/"
SESSION_COOKIE = "__Secure-next-auth.session-token"
SESSION_CHUNK = 3936
SAME_SITE_VALUES = {"Strict", "Lax", "None"}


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
        target = proof.command("Target.createTarget", {"url": "about:blank"}, deadline)["targetId"]
        page = proof.command("Target.attachToTarget", {"targetId": target, "flatten": True}, deadline)["sessionId"]
        proof.command("Network.enable", {}, deadline, page)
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
