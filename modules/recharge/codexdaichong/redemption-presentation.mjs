export const redemptionPlanLabels = Object.freeze({ plus: 'Plus', pro100: 'Pro 100', pro200: 'Pro 200', pro500: 'Pro 500' });

export function createRedemptionPresentation(labels) {
  const time = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric',
    month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
  const textTime = at => Number.isSafeInteger(at) && at > 0 && at <= 8.64e15 ? time.format(at) : '未取得';
  const validEmail = value => typeof value === 'string' && value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);

  function planLabel(value, unknown = '') {
    const key = typeof value === 'string' ? value.toLowerCase().replace(/[\s_-]+/g, '')
      .replace(/^chatgpt/, '').replace(/plan$/, '') : '';
    if (Object.hasOwn(labels, key)) return labels[key];
    const aliases = { free: '免费用户', pro5x: labels.pro100, prolite: labels.pro100,
      pro20x: labels.pro200, pro50x: labels.pro500, pro: 'Pro（档位未注明）' };
    return Object.hasOwn(aliases, key) ? aliases[key] : unknown;
  }

  function accountSummary(session, { decodeClaims, validatedEmail, emptyLabel = '填写后显示' } = {}) {
    const email = [session?.user?.email, validatedEmail].find(validEmail) || '';
    let claims;
    if (session && decodeClaims) {
      try {
        claims = decodeClaims(String(session.accessToken || session.access_token || '').split('.')[1])?.['https://api.openai.com/auth'];
      } catch { /* The summary can use the account's declared plan. */ }
    }
    const account = session?.account;
    const raw = account?.planType || account?.plan_type || session?.planType || session?.plan_type || claims?.chatgpt_plan_type;
    const entitlement = account?.entitlement || session?.entitlement;
    const tier = entitlement?.has_active_subscription === false ? '' : planLabel(entitlement?.subscription_plan);
    const reported = planLabel(raw);
    const detailed = tier || planLabel(claims?.chatgpt_plan_type);
    const proDetail = [labels.pro100, labels.pro200, labels.pro500].includes(detailed);
    const plan = (reported === 'Pro（档位未注明）' && proDetail ? detailed : reported) ||
      (!raw && detailed) || (session ? (raw ? '未识别' : '未提供') : emptyLabel);
    return { email, plan };
  }

  function orderText(v) {
    const account = validEmail(v.account) ? v.account[0] + '***' + v.account.slice(v.account.indexOf('@')) : '未取得';
    return ['订单：' + v.orderNo, '套餐：' + v.plan, '充值方式：' + v.method, '卡尾：' + v.cardTail,
      '记录时间：' + v.recordedAt, '状态：' + v.status, '账号：' + account,
      '页面参考号（非订单号）：' + v.reference].join('\n');
  }

  return { accountSummary, orderText, planLabel, textTime };
}
