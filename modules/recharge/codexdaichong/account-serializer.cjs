'use strict';

// 同一账号同一时刻只允许一个自动充值任务。串行器只保存账号键与持有者标识，
// 不保存邮箱、Session 或任务正文；进程重启后由既有崩溃检测接管。

function createAccountSerializer() {
    const owners = new Map();
    return {
        /** 抢占账号；已被占用时返回 false。调用方必须同步完成，避免检查与占用之间出现 await。 */
        acquire(accountKey, owner) {
            const key = String(accountKey || '').trim();
            const name = String(owner || '').trim();
            if (!key || !name || owners.has(key)) return false;
            owners.set(key, name);
            return true;
        },
        /** 任务创建后把临时持有者换成正式 jobKey；持有者不再是 previous 时返回 false。 */
        adopt(accountKey, previous, owner) {
            const key = String(accountKey || '').trim();
            if (!key || owners.get(key) !== String(previous || '').trim()) return false;
            owners.set(key, String(owner || '').trim());
            return true;
        },
        /** 只有当前持有者能释放，避免迟到的旧任务误删新任务的占用。 */
        release(accountKey, owner) {
            const key = String(accountKey || '').trim();
            if (!key || owners.get(key) !== String(owner || '').trim()) return false;
            owners.delete(key);
            return true;
        },
        isBusy(accountKey) {
            return owners.has(String(accountKey || '').trim());
        },
        owner(accountKey) {
            return owners.get(String(accountKey || '').trim()) || '';
        },
        size() {
            return owners.size;
        }
    };
}

module.exports = { createAccountSerializer };
