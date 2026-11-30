'use strict';

// 任务结束前把浏览器实际使用的会话交还业务库，下一次任务不必再用导出时的旧 Cookie。
// 该模块只接收已解析的对象，不读取环境变量，也不打印凭据。

const CHATGPT_DOMAIN = /(^|\.)chatgpt\.com$/i;
const TOKEN_NAME = '__Secure-next-auth.session-token';

/** NextAuth 超过 3936 字符会把 session-token 拆成 .0/.1…，回写时必须按序拼回一个值。 */
function sessionTokenFromCookies(cookies) {
    const list = Array.isArray(cookies) ? cookies : [];
    const base = list.find((cookie) => cookie.name === TOKEN_NAME);
    if (base) return base.value;
    return list
        .filter((cookie) => /^__Secure-next-auth\.session-token\.\d+$/.test(cookie.name))
        .sort((left, right) => Number(left.name.split('.').pop()) - Number(right.name.split('.').pop()))
        .map((cookie) => cookie.value)
        .join('');
}

/**
 * @param {{ updateTaskLog: (jobKey: string, patch: object) => Promise<unknown> }} store
 * @param {string} jobKey
 * @param {{ storageState?: () => Promise<{cookies?: object[]}> }} context
 * @param {object|null} sessionData
 * @returns {Promise<object|null>} 已回写的会话；不需要或失败时为 null。
 */
async function persistRefreshedSession(store, jobKey, context, sessionData) {
    const key = String(jobKey || '').trim();
    if (!key || !sessionData || !store || typeof store.updateTaskLog !== 'function' ||
        typeof context?.storageState !== 'function') return null;
    try {
        const state = await context.storageState();
        const cookies = (state?.cookies || []).filter((cookie) =>
            cookie && cookie.name && cookie.value &&
            CHATGPT_DOMAIN.test(String(cookie.domain || '')));
        if (!cookies.length) return null;
        const merged = { ...sessionData, cookies };
        const sessionToken = sessionTokenFromCookies(cookies);
        if (sessionToken) merged.sessionToken = sessionToken;
        await store.updateTaskLog(key, { sessionPayload: JSON.stringify(merged) });
        return merged;
    } catch (_) {
        return null;
    }
}

module.exports = { persistRefreshedSession, sessionTokenFromCookies };
