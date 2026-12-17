import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, randomUUID } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { financeReconciliation } from '../modules/website/pages.mjs';
import { describeWriteOperation, checkWriteReceipt, WriteOperationError } from './write-operation.mjs';
import { checkCustomerContactDuplicate, mergeContactWrite, prepareCustomerContactWrites } from './contact-write.mjs';
import {
  captureContactRecovery, contactRecoveryAction, contactRecoveryLabel, contactRecoveryPreview,
  contactRecoveryWindow, prepareContactRecovery, recoveryReasonOptions
} from './contact-recovery.mjs';
import {
  archiveAction, archiveDomain, archivePreview, archiveReasons, archiveReceiptDomain, archiveRestoreProblem,
  checkInventoryArchiveChanges, InventoryArchiveError, prepareArchive, restoreArchiveAction, restoreArchivedInventory,
  restoreArchiveReasons
} from './inventory-archive.mjs';
import {
  captureInventoryHealthRecovery, inventoryHealthAction, inventoryHealthRecoveryLabel, inventoryHealthRecoveryPreview,
  inventoryHealthRecoveryReasons, prepareInventoryHealthRecovery, recordInventoryHealthRecovery, restoreInventoryHealthAction
} from './inventory-health-recovery.mjs';
import { captureOrderAudit, checkOrderReversal, isOrderReversalAction, orderAuditDecision } from './order-recovery.mjs';
import { applyDocumentDelta, documentDelta, validDocumentDelta } from '../modules/data/document-delta.mjs';
import { recordFingerprintInput, validRecordEdit } from '../modules/data/record-edit.mjs';
import { mergeRecordEdit } from './record-edit.mjs';
import { businessListQuery, inventoryPageDomain, ordersPageDomain, ordersPageRoles, readInventoryPage, readOrdersPage } from './business-lists.mjs';
import { matchRechargeRenewal, renewalAssociationIssue, renewalExpiryIssue } from './recharge-renewal.mjs';
import { rechargeAdmissionConflict, rechargeCodeKey } from './recharge-order-admission.mjs';
import { prepareRechargeDebugRemoval } from './recharge-debug-cleanup.mjs';
import { validOrderCurrencies, validOrderCurrencyGroups, retainOrderSettings } from './order-currency-settings.mjs';
import { isDeepStrictEqual } from 'node:util';
import { canManageManualRenewals, employeeCommerce, feeAndPriceSettingsChanged, financeCommerce, isManualRenewalRequest, managesBusiness, protectedSettingsChanged, registrarInventory } from './access-roles.mjs';
import {
  applyOrderCompletion, assignMissingManualOrderOwners, fillManualOrderDetails,
  OrderCompletionError, readOrderCompletion, rechargeOrderEmailConflict, rechargePriceSnapshot, requireCompletionActor
} from './order-completion.mjs';
import { checkTenantTransferHistory, planTenantOwnerTransfer, tenantOwnerTransferView, TenantOwnerTransferError } from './tenant-owner-transfer.mjs';
import { prepareTenantRenewalWrite, tenantRenewalHandledAction, tenantRenewalSettingsAction } from './tenant-renewal-reminders.mjs';
import { toV2DateTimeInput } from '../modules/time/dateTime.ts';
import { validCurrencyCode, snapshotAction } from '../modules/finance/accounting.mjs';
import { appleAmountUnits } from '../modules/finance/apple-funding.mjs';
import { checkFinanceSnapshots, historicalFeeAction } from './finance/snapshot-integrity.mjs';
import { orderExpenseDomain } from './finance/expense-receipts.mjs';
import { appendWebsiteVisit, getWebsiteVisitIp, reportWebsiteUniqueIps, reportWebsiteVisits, storefrontVisitSites,
  websiteVisitDocument, websiteVisitsDomain } from './tools/website-visits.mjs';
import {
  applyMailboxPoolWrite, defaultMailboxValidDays, findMailboxQuery, inventoryMailboxPool, mailboxPoolCodePage,
  availableRegistrationMailbox, mailboxPoolItems, mailboxPoolMetadata, mailboxRegistrationAssignment,
  mailboxRotationProblem, managedMailboxDomain, MailboxPoolError, planMailboxRotations, prepareVerifiedMailboxWrite,
  registrationMailboxSource
} from './tools/mailbox-pool.mjs';
import {
  applyTotpWrite, generateSavedCode, generateSavedCodePage, revealSavedTotpSecret, savedTotpDomain,
  savedTotpMetadata, SavedTotpError, validateTotpWrite
} from './tools/saved-totp.mjs';
import {
  BitBrowserAddressError,
  bitBrowserAddressDomain,
  deleteUsedBitBrowserAddresses,
  generateBitBrowserAddresses,
  isBitBrowserAddressId,
  listBitBrowserAddresses,
  updateBitBrowserAddress
} from './bitbrowser-addresses.mjs';
import {
  BitBrowserConnectionError,
  bitBrowserConnectionDomain,
  readBitBrowserConnectionSecrets,
  summarizeBitBrowserConnections,
  validateBitBrowserConnectionWrite,
  writeBitBrowserConnection
} from './bitbrowser-connections.mjs';
import { bitBrowserWindowDomain, BitBrowserWindowError, readWindowRecord, writeWindowRecord } from './bitbrowser-login-windows.mjs';
import {
  nativeWorkbenchDomain,
  NativeWorkbenchError,
  queryWorkbenchAccounts,
  upsertWorkbenchAccount,
  updateWorkbenchNote,
  updateAccountSessionJson,
  removeWorkbenchAccount,
  launchWorkbenchBrowser,
  closeWorkbenchBrowser
} from './native-browser-workbench.mjs';
import { manualDesktopWorkspaceKey } from './manual-desktop-workspace.mjs';
import { browserWindowsDomain, createManualBrowserRecords } from './manual-browser-records.mjs';
import { editRenewalRecord, listRenewalPage, manualRenewalRecords, ManualRenewalError, requireRenewalRecord } from './manual-renewal-records.mjs';
import { NativeBrowserError, closeNativeBrowser, operatorBrowserProfileKey } from './native-chrome-runner.mjs';
import {
  resolveWorkbenchProxy,
  resolveProxySessionOnce,
  verifyProxyExitCountry,
  verifyOwnedWorkbenchLogin
} from './native-browser-session.mjs';
import { bitBrowserProxyDomain, validateBitBrowserProxyWrite, summarizeBitBrowserProxies, readBitBrowserProxy } from './bitbrowser-proxies.mjs';
import { checkAppleIdHealthChanges, checkInventoryHistory } from './inventory-history.mjs';
import { createRelayDeliveryJournal } from './apple-relay/code-reset.mjs';
import { prepareMailboxPlatformMarks } from './mailbox-registration-platform.mjs';
import { planHistoricalIntake, requireHistoricalIntake, stageHistoricalIntake } from './apple-relay/historical-intake.mjs';
import {
  ClaudeHistoryIntakeError, claudeHistoricalSales, claudeHistoryPreview, planClaudeHistoryIntake,
  recordClaudeHistoricalSale, stageClaudeHistoryIntake
} from './claude-history-intake.mjs';
import { validMailExtractionSettings } from './inventory-extraction-settings.mjs';
import { checkInventoryEntryFields } from './inventory-entry-fields.mjs';
import { personalOrderError, personalProduct, preparePersonalInventory } from './personal-subscriptions.mjs';
import { stageInitialTenantCards, stageOrderTenantCard, stageTenantCardUses, TenantCardError } from './tenant-initial-cards.mjs';
import { checkTenantKycRecovery, checkTenantKycWrite, isDeadAccountCorrection } from './tenant-kyc.mjs';
import { AccountLifecycleError, accountLifecycleSummaries, changeAccountLifecycle, checkInventoryRenewals,
  applyAccountOrderLifecycle, completedInventoryRenewalIssue } from './account-lifecycle.mjs';
import { applyInventoryUsage, correctInventoryUsage, inspectInventoryUsage, usageReviewRows } from './inventory-usage.mjs';
import { checkRegistrationChanges } from './inventory-registration.mjs';
import { attributeInventory, defaultInventoryRegistrationTimes } from './inventory-attribution.mjs';
import { applyInlineOrderCustomer } from './order-customer-write.mjs';
import { checkAccountLocations } from './inventory-account-location.mjs';
import { renewalSidebar } from './renewal-sidebar.mjs';
import { emptyAppleLedger, stageAppleOpenings, stageAppleOrderFunding, stageConfirmedAppleDebit, stageConfirmedRenewalDebit,
  pendingRenewalPayments, renewalLedgerCommerce } from './apple-funding.mjs';
import { capturePaidRenewalSource, directRenewalSource, renewalHandoffDomain, renewalRole } from './renewal-handoff.mjs';
import {
  bankRenewalSource, cardFreezeDocument, cardTypeDocument, cardTypeSnapshot, frozenOrderCard, frozenRenewalCard,
  orderCardArchiveDocument, blockedOrderCard, orderCardHealth, orderCardHealthReference
} from './card-management.mjs';
import { claudeGoogleCopyDomainPrefix, validateClaudeGoogleCopySettings } from './claude-google-subscriptions.mjs';
import { legacyOpeningOrderIds, ownerForSubscriptionOrder, subscriptionDomain } from './subscription-management.mjs';
import {
  automaticGptOrder, manualBusinessOrder, matchOrderCustomer, orderCustomerCalibrateAction, orderCustomerCreateAction, orderFieldChanged, rechargeOrderOwner, rechargeRenewalExpiryPending,
  existingSubscriptionRenewalMessage, orderSaleCurrencyAllowed, subscriptionChainRoot, subscriptionTime, validOrderEmail, validOrderXHandle
} from '../modules/orders/order-opening.mjs';
import {
  assignOrderOwner, assignTenantOwner, checkClaudeProMaterialHistory,
  checkClaudeProRenewalSource, checkManualRenewalLink, checkNewOrder, checkSubscriptionTermination, deriveCardIssueFee, historicalGptCardBackfillError,
  isOrderBankMaterials, manualOrderDetailsAction, nextOrderNo, normalizeClaudeCertification, normalizeClaudeProMaterials,
  redactClaudeProOrderMaterials, retainOrderCardNumber, normalizePaymentEvidence,
  validClaudePaidPrices, validGptPaidPrices, validMoney, validOrderPrices, validPersonalPaidPrices, validApplePaidPrices
} from './order-policy.mjs';
import {
  pendingRelayClaimIds,
  RelayClaimError,
  requireVerifiedRelayClaimIds
} from './relay-claim-integrity.mjs';
import {
  checkAppleLedger,
  checkBankReturns,
  checkCustomerReferences,
  checkOrderFinancialHistory,
  checkOrderFinancialRevision,
  checkOrderExpenseReferences,
  checkRentHistory,
  checkRelayInventory,
  checkStockDeliveries
} from './local-business-integrity.mjs';

export const bitBrowserDefaultsDomain = 'bitbrowser-defaults';
const bitBrowserDefaultKeys = {
  [bitBrowserConnectionDomain]: 'connectionId',
  [bitBrowserProxyDomain]: 'proxyId'
};

const domainLabels = {
  inventory: '库存',
  commerce: '客户与订单',
  settings: '业务设置',
  appleBalance: '苹果 ID 余额'
};
const allowedDomains = new Set(Object.keys(domainLabels));
const verifiedAppleRelayPrimaries = Symbol('verifiedAppleRelayPrimaries');
const stagedRelayIntake = Symbol('stagedRelayIntake');
const inventoryLists = [
  'mailboxes', 'accounts', 'batches', 'returnRecords', 'importRecords',
  'registrationRecords', 'tableSettings', 'undo'
];
const inventoryActions = {
  inventory_edit: '修改库存资料',
  inventory_create: '新增库存资料',
  inventory_extract: '提取库存',
  inventory_return: '归还库存',
  inventory_use: '确认使用库存',
  inventory_import: '批量导入库存',
  [inventoryHealthAction]: '变更库存状态',
  inventory_undo: '撤回库存修改',
  inventory_delete: '删除库存资料',
  inventory_table_settings: '保存库存表设置',
  inventory_registration_result: '登记注册结果',
  inventory_order_sale: '成品交付占用库存',
  inventory_reconcile_usage: '核对库存使用关联',
  inventory_relay_parent_save: '保存苹果主邮箱',
  inventory_relay_alias_save: '登记苹果隐藏邮箱',
  inventory_relay_alias_import: '批量登记苹果隐藏邮箱',
  inventory_relay_history_import: '历史入库苹果隐藏邮箱'
};
const settingsActions = {
  customer_tags_save: '保存客户标签设置',
  customer_sources_save: '保存客户来源设置',
  mailbox_category_save: '保存邮箱分类',
  mailbox_category_reorder: '调整邮箱分类排序',
  fee_rules_save: '保存费用规则',
  statistics_currency_save: '更改统计币种',
  order_prices_save: '保存订单套餐售价',
  order_currencies_save: '保存订单币种设置',
  apple_paid_prices_save: '保存苹果内购代付价',
  gpt_paid_prices_save: '保存 GPT 代付价格',
  claude_paid_prices_save: '保存 Claude 代付价格',
  personal_paid_prices_save: '保存 Gemini／Grok 代付价格',
  suppliers_save: '保存供应商设置'
};
const appleBalanceActions = {
  apple_order_charge: '登记苹果内购扣款或冲正',
  apple_refund_schedule: '登记 Apple 待回款',
  apple_refund_correct: '更正 Apple 待回款',
  apple_refund_receive: '确认 Apple 回款到账',
  apple_adjust: '登记苹果 ID 余额变动',
  apple_opening: '登记苹果 ID 期初余额',
  apple_topup: '登记苹果 ID 充值到账',
  apple_adjust_undo: '补偿撤回苹果 ID 余额变动'
};
const actionsByDomain = {
  inventory: new Set(Object.keys(inventoryActions)),
  commerce: new Set([
    '新增资料',
    '修改资料',
    '停用资料',
    '恢复资料',
    '新增独立订单',
    orderCustomerCreateAction,
    orderCustomerCalibrateAction,
    '更新续费提醒设置',
    tenantRenewalSettingsAction,
    tenantRenewalHandledAction,
    '拒续费',
    '恢复续费提醒',
    snapshotAction,
    historicalFeeAction,
    '更正订单',
    '退款登记',
    '银行卡回款登记',
    '补偿撤回更正',
    '业务撤单',
    '恢复业务订单',
    '建立租金发放批次',
    '租金发放登记',
    '恢复使用',
    '冻结',
    '弃用'
  ]),
  settings: new Set(Object.keys(settingsActions)),
  appleBalance: new Set(Object.keys(appleBalanceActions))
};
const actionLabels = {
  inventory: inventoryActions,
  settings: settingsActions,
  appleBalance: appleBalanceActions
};
const sessionEventLabels = {
  auth_nickname_set: '设置员工昵称',
  auth_login: '员工登录',
  auth_logout: '退出登录',
  auth_session_revoke: '退出登录设备',
  auth_employee_create: '新增员工账号',
  auth_employee_update: '修改员工账号',
  auth_mfa_bind: '绑定两步验证',
  auth_mfa_replace: '更换两步验证',
  auth_step_up: '通过安全确认',
  auth_action_password: '通过重要操作密码确认',
  auth_recovery_used: '使用登录恢复码',
  auth_device_requested: '申请新的登录设备',
  auth_device_policy: '更新允许登录的设备',
  auth_network_policy: '更新允许登录的网络',
  auth_security_recovered: '恢复账号登录权限',
  finance_card_import: '导入自动代充银行卡',
  finance_card_plans: '更新自动代充用卡规则',
  finance_card_stop: '停用自动代充银行卡',
  finance_card_requested: '提交自动代充银行卡维护',
  finance_card_reconciled: '核对自动代充银行卡维护结果',
  finance_card_unconfirmed: '登记银行卡维护结果未确认',
  supervisor_proxy_add: '登记自动代充业务 IP',
  registration_code_read: '查询登记邮箱验证码',
  registration_totp_read: '查看登记账号动态验证码',
  relay_test: '测试苹果主邮箱连接',
  relay_test_failed: '苹果主邮箱连接测试失败',
  relay_sync: '同步苹果隐藏邮箱邮件',
  relay_query: '查询苹果隐藏邮箱',
  relay_public_query: '公开查询隐藏邮箱',
  relay_read_code: '查看苹果邮箱查询码',
  relay_reset_code: '重置苹果邮箱查询码',
  relay_mail_reassign: '分配苹果邮箱邮件归属',
  relay_history_preview: '预检苹果邮箱历史邮件归属'
};
const orderFeatureDomains = new Set([
  'recharge-codes', 'recharge-partners', 'recharge-partner-requests', 'recharge-activity', 'tenant-cards', 'order-sync', 'finance-rates', cardTypeDocument, orderCardArchiveDocument,
  cardFreezeDocument, 'system-monitoring-config', 'system-monitoring-state', subscriptionDomain, orderExpenseDomain, renewalHandoffDomain
]);
const renewalAuditLabels = { renewal_submit: '提交续费给财务', renewal_claim: '领取续费申请',
  renewal_withdraw: '撤回续费申请', renewal_payment_review: '标记续费付款待核对',
  renewal_paid: '登记续费实付', renewal_return: '退回续费申请', renewal_finish: '提交续费新订单',
  renewal_transfer: '移交续费待处理', renewal_review_source: '核对续费原订单与付款' };
const financeCardPendingDomain = 'finance-card-pending';
const orderFeatureAuditLabels = {
  order_expense_record: '登记费用实付凭据',
  order_expense_account: '核对费用凭据的入账方式',
  order_expense_void: '作废费用实付凭据',
  monitor_settings: '保存监控与通知设置',
  monitor_test: '提交 Telegram 测试投递',
  monitor_acknowledge: '确认监控告警',
  monitor_close_recharge_review: '登记代充付款告警结案',
  monitor_legacy_import: '导入原代充通知订阅',
  monitor_legacy_begin: '开始接管原代充通知',
  monitor_legacy_finish: '确认接管原代充通知',
  monitor_verified: '登记已核实的监控事件',
  recharge_code_request: '申请充值码',
  recharge_partner_create: '发放合作方 API 凭证',
  recharge_partner_disable: '停用合作方 API 凭证',
  recharge_partner_rotate: '更换合作方 API 密钥',
  recharge_partner_request_recover: '撤销未受理的合作方授权',
  recharge_partner_issue: '发放合作方兑换码',
  recharge_code_approve: '批准充值码申请',
  recharge_code_reject: '驳回充值码申请',
  recharge_code_import_started: '提交充值码批次',
  recharge_code_issue_pending: '充值码发放待核对',
  recharge_code_issued: '确认发放充值码',
  recharge_code_storefront_admitted: '补录 MOYAO 商城充值码',
  recharge_code_return_started: '登记充值码归还',
  recharge_code_return_pending: '核对充值码归还结果',
  recharge_code_returned: '确认充值码归还'
};
const linkedAuditDomains = {
  [renewalHandoffDomain]: { kind: 'renewal', actions: Object.keys(renewalAuditLabels) },
  [orderExpenseDomain]: { kind: 'finance', actions: ['order_expense_record', 'order_expense_account', 'order_expense_void'] },
  appleBalance: { kind: 'finance', actions: ['apple_adjust', 'apple_topup', 'apple_adjust_undo'] }
};
const verifiedOrderCards = Symbol('verifiedOrderCards');
const verifiedRenewalHandoff = Symbol('verifiedRenewalHandoff');
const singleRecordEdit = Symbol('singleRecordEdit');
const staffOrderReceipt = Symbol('staffOrderReceipt');
const rechargeEvidenceFields = [
  'source', 'taskId', 'email', 'product', 'plan', 'businessType', 'payment', 'paymentId',
  'cardId', 'paidAmount', 'paidCurrency', 'start', 'expiry', 'paidConfirmed', 'rechargeCompletedAt', 'entitlementStatus',
  'accountSource', 'accountId', 'rechargeOwnerId', 'rechargePriceSnapshot', 'rechargeOwnerAssignment'
];
const defaultOrderCosts = Object.freeze({
  currency: 'CNY', version: 1, claudeBankFeeMyr: '100', claudeAccountCostMyr: '50',
  gmailCostCny: '15', appleCostCny: '25', microsoftCostCny: '5', appleDiscount: '0.8',
  cardIssueUsd: '0.5', cardPercent: '0.008', cardPerPaymentUsd: '0.3'
});
const optionalOrderCostFields = ['taobaoFeePercent', 'xianyuFeePercent'];
const maximumBodyBytes = 12 * 1024 * 1024;
const columnPreferencesDomain = 'column-preferences';
export const columnPreferencesRoute = '/api/local/' + columnPreferencesDomain;
const columnPreferencesBytes = 64 * 1024;
const validColumnPreferenceKey = (value) => typeof value === 'string' && value.length > 0 &&
  value.length <= 128 && value === value.trim() && !/[\u0000-\u001f\u007f]/.test(value);
const localToolboxActor = { id: 'local-operator', name: '本机操作员' };
const verifiedRelayClaimIds = Symbol('verifiedRelayClaimIds');

function auditSummary(label, actor, targetId, metadata) {
  return actor
    ? JSON.stringify({ label, actorId: actor.id, actorName: actor.name, targetId, ...metadata })
    : label;
}

const auditOrderNumber = orderNo => typeof orderNo === 'string' && /^[A-Za-z\d_-]{1,60}$/.test(orderNo) ? { orderNo } : undefined;

function auditedBalanceMovement(previous, data, action) {
  const kinds = { apple_adjust: 'manual', apple_topup: 'topup', apple_adjust_undo: 'manual-undo' };
  const before = previous?.movements || [];
  if (data.movements.length !== before.length + 1) return;
  const ids = new Set(before.map(row => row.id));
  const added = data.movements.filter(row => !ids.has(row.id));
  if (added.length === 1 && added[0].kind === kinds[action]) return added[0].id;
}

function readAuditRow(row) {
  if (!row.summary.startsWith('{')) return row;
  const { label, actorId, actorName, targetId, recoveryKind: savedKind, recoveryOf, orderNo, eventId, targetVersion } = JSON.parse(row.summary);
  const link = linkedAuditDomains[row.domain];
  const recoveryKind = savedKind || (targetId && link?.actions.includes(row.action) ? link.kind : undefined);
  return { ...row, summary: label, actorId, actorName, targetId,
    ...(recoveryKind && { recoveryKind }), ...(recoveryOf && { recoveryOf }),
    ...(orderNo && { orderNo }), ...(eventId && { eventId }), ...(targetVersion && { targetVersion }) };
}


const auditDomainLabels = {
  inventory: '库存',
  commerce: '客户与订单',
  settings: '系统设置',
  auth: '员工与权限',
  toolbox: '个人工具箱',
  appleBalance: '苹果 ID 余额',
  'recharge-codes': '充值码审核',
  'recharge-partners': '充值 API 合作方',
  'tenant-cards': '租户银行卡',
  [orderCardArchiveDocument]: '订单银行卡留存',
  [cardFreezeDocument]: '银行卡冻结',
  'order-sync': '代充订单同步',
  'finance-rates': '汇率采集',
  'subscription-management': '订阅管理',
  'system-monitoring-config': '监控与通知',
  'system-monitoring-state': '监控中心',
  [renewalHandoffDomain]: '续费管理',
  [orderExpenseDomain]: '费用凭据',
  'site-export': '数据中心'
};
const auditActionLabels = {
  customer_tags_save: '保存客户标签设置',
  customer_sources_save: '保存客户来源设置',
  mailbox_category_save: '保存邮箱分类',
  mailbox_category_reorder: '调整邮箱分类顺序',
  fee_rules_save: '保存费用规则',
  monitor_settings: '保存监控通知设置',
  order_prices_save: '保存套餐售价',
  order_currencies_save: '保存订单币种设置',
  site_export: '下载资料',
  [archiveAction]: '归档库存资料',
  [restoreArchiveAction]: '恢复归档资料',
  [restoreInventoryHealthAction]: inventoryHealthRecoveryLabel,
  ...renewalAuditLabels,
  statistics_currency_save: '修改统计币种'
};
const auditDate = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai',
  dateStyle: 'short',
  timeStyle: 'medium'
});
const recoveryDocument = id => 'contact-recovery:' + id;
const inventoryHealthRecoveryDocument = id => 'inventory-health-recovery:' + id;
const recoveryCutoff = now => new Date(now.getTime() - contactRecoveryWindow).toISOString();

function requireRecoveryManager(actor) {
  if (!actor?.id) throw new LocalDataError(401, '请先登录');
  if (!managesBusiness(actor) || actor.active === false)
    throw new LocalDataError(403, '只有管理员可以查看或撤回资料操作');
}

const recoverySubjects = { customer: '客户资料', tenant: '租户资料', account: '账号库存', mailbox: '邮箱库存',
  order: '订单', renewal: '续费管理', finance: '财务' };

function auditPageItem({ id, at, domain, action, summary, actorName, targetId, recoveryKind, recoveryOf, orderNo }) {
  const date = new Date(at);
  return {
    id: String(id),
    time: Number.isNaN(date.valueOf()) ? '未知' : auditDate.format(date),
    actor: actorName || '本机操作',
    action: auditActionLabels[action] || summary || '保存资料',
    subject: (recoveryKind === 'finance' ? auditDomainLabels[domain] : recoverySubjects[recoveryKind]) ||
      auditDomainLabels[domain] || domain,
    result: recoveryOf ? (action === restoreArchiveAction ? '已恢复归档 #' : '已撤回原操作 #') + recoveryOf : summary || '已保存',
    ...(recoveryKind && { targetId, recovery: recoveryOf ? 'receipt' : 'original' }),
    ...(orderNo && { orderNo })
  };
}

export function pageAuditRows(rows, search) {
  const view = search.get('view') ?? 'audit';
  const module = search.get('module') ?? '';
  const pageSize = Number(search.get('pageSize') ?? 10);
  const requestedPage = Number(search.get('page') ?? 1);
  const query = (search.get('query') ?? '').toLowerCase().trim();
  const exactId = /^#([1-9]\d*)$/.exec(query)?.[1];
  const currentSnapshot = rows[0]?.id ?? 0;
  const requestedSnapshot = Number(search.get('snapshot') ?? currentSnapshot);
  if (![...search.keys()].every(key =>
    ['view', 'module', 'pageSize', 'page', 'query', 'snapshot'].includes(key) && search.getAll(key).length === 1
  ) || !['audit', 'login', 'recovery'].includes(view) || ![10, 20, 50].includes(pageSize) ||
      (module && (view !== 'recovery' || !Object.hasOwn(recoverySubjects, module))) ||
      !Number.isSafeInteger(requestedPage) || requestedPage < 1 ||
      !Number.isSafeInteger(requestedSnapshot) || requestedSnapshot < 0 ||
      (search.get('query')?.length ?? 0) > 120)
    throw new LocalDataError(400, '日志查询条件无效');
  const snapshot = Math.min(currentSnapshot, requestedSnapshot);
  const matches = rows.filter(({ id, domain, action, recoveryKind }) =>
    id <= snapshot && (view !== 'login' ||
      (domain === 'auth' && action.startsWith('auth_'))) && (view !== 'recovery' || recoveryKind) &&
      (!module || recoveryKind === module))
    .map(auditPageItem)
    .filter(({ recovery, ...searchable }) => exactId ? searchable.id === exactId :
      !query || Object.values(searchable).some(value => String(value).toLowerCase().includes(query)));
  const total = matches.length;
  const page = Math.min(requestedPage, Math.max(1, Math.ceil(total / pageSize)));
  return { items: matches.slice((page - 1) * pageSize, page * pageSize), total, page, pageSize, snapshot };
}

function tenantPhoneKey(phone) {
  const normalized = phone.normalize('NFKC').trim().toLowerCase();
  if (!/^\+?[\d\s().-]+$/.test(normalized)) return normalized;
  return normalized.replace(/[\s().-]/g, '').replace(/^(?:\+|00)(?=\d+$)/, '');
}

function checkTenantWrites(tenants, previous = []) {
  checkTenantTransferHistory(tenants, previous);
  const previousPhones = new Map(previous.map(row => [row.id, String(row.phone ?? '').trim()]));
  const seen = new Map();
  for (const row of tenants) {
    const phone = String(row.phone ?? '').trim();
    const key = tenantPhoneKey(phone);
    if (!key) continue;
    // Existing duplicate numbers do not block unrelated saves.
    const changed = phone !== previousPhones.get(row.id);
    if (seen.has(key) && (changed || seen.get(key)))
      throw new LocalDataError(409, '此联系电话已被其他租户使用。');
    seen.set(key, changed);
  }
}

export function attributeCommerce(data, previous, actor, owners, subscriptions, inventory) {
  checkTenantWrites(data.tenants, previous?.tenants);
  let ownerDirectory = Array.isArray(owners) ? owners : undefined;
  const attributeNew = (rows = [], before = []) => {
    const known = new Set(Array.isArray(before) ? before.map((row) => row?.id) : []);
    for (const row of rows) {
      if (row && typeof row === 'object' && !known.has(row.id) && 'actorId' in row) {
        row.actorId = actor.id;
        row.actor = actor.name;
      }
    }
  };
  for (const key of ['customers', 'tenants', 'orders', 'operating', 'rentBatches']) {
    const before = new Map((previous?.[key] || []).map((row) => [row.id, row]));
    for (const row of data[key]) {
      const prior = before.get(row.id);
      const tenantChanged = key === 'tenants' && (!prior || !isDeepStrictEqual(row, prior));
      if (key === 'orders' || key === 'tenants') {
        const accountOwner = key === 'orders' && !prior && ownerForSubscriptionOrder(row, subscriptions, previous || {}, inventory);
        if (accountOwner) {
          if (row.ownerId && row.ownerId !== accountOwner.ownerId)
            throw new LocalDataError(409, '账号归属已变化，请重新读取并核对订单归属');
          row.ownerId = accountOwner.ownerId;
          row.owner = accountOwner.ownerName;
        }
        const assign = key === 'tenants' ? assignTenantOwner : assignOrderOwner;
        if (!prior && typeof row.ownerId === 'string' && row.ownerId && row.ownerId !== actor.id &&
            ['admin', 'super'].includes(actor.role) && !ownerDirectory) {
          try { ownerDirectory = owners?.() || []; }
          catch { throw new LocalDataError(503, '暂时无法核对归属人，请稍后重试'); }
        }
        const error = assign(row, prior, actor, ownerDirectory);
        if (error) throw new LocalDataError(error.status, error.message);
      }
      if (!prior && (key === 'orders' || key === 'tenants' || 'createdById' in row)) {
        row.createdById = actor.id;
        row.createdBy = actor.name;
      } else if (prior && (key === 'orders' || key === 'tenants' || 'createdById' in prior)) {
        for (const field of ['createdById', 'createdBy']) {
          if (Object.hasOwn(prior, field)) row[field] = prior[field];
          else delete row[field];
        }
      }
      if (tenantChanged || ('updatedById' in row && row.version !== prior?.version)) {
        row.updatedById = actor.id;
        row.updatedBy = actor.name;
      }
      for (const list of ['refunds', 'corrections', 'bankReturns', 'items']) {
        if (Array.isArray(row[list])) attributeNew(row[list], prior?.[list]);
      }
    }
  }
  attributeNew(data.logs, previous?.logs);
}

class LocalDataError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    if (code) this.code = code;
  }
}

const positiveOrderAmount = (amount) => validMoney(amount) && /[1-9]/.test(amount);
const hasBankPayment = (order) => order?.payment === '银行卡' && (
  order.paidConfirmed === true || (Array.isArray(order.financialEvidence) &&
    order.financialEvidence.some((item) => item?.kind === 'payment' && item.payment === '银行卡')) ||
  (Array.isArray(order.corrections) && order.corrections.some(({ previous }) =>
    previous?.payment === '银行卡' && previous.paidConfirmed === true)));
const needsOrderCardCheck = (row, prior) => row.payment === '银行卡' &&
  (['cardId', 'tenantId', 'product', 'payment'].some(field => (row[field] || '') !== (prior?.[field] || '')) ||
    (row.paidConfirmed && !prior?.paidConfirmed && !hasBankPayment(prior) && !prior?.proCardNumber));
const usesRechargeCard = (row) =>
  (row.product === 'GPT' || personalProduct(row.product) || row.proMaterialMode === 'pool_card') &&
  typeof row.cardId === 'string' && row.cardId.startsWith('recharge:');

function orderCostSnapshot(settings) {
  const snapshot = { ...defaultOrderCosts };
  for (const key of [...Object.keys(snapshot), ...optionalOrderCostFields]) {
    if (!Object.hasOwn(settings || {}, key)) continue;
    const value = settings[key];
    const valid = key === 'version' ? Number.isSafeInteger(value) && value > 0 :
      key === 'currency' ? ['CNY', 'MYR'].includes(value) : validMoney(value);
    if (!valid) throw new LocalDataError(400, '费用规则格式不正确，请先核对设置');
    snapshot[key] = value;
  }
  return snapshot;
}

function retainOrderField(row, prior, field) {
  if (prior && Object.hasOwn(prior, field)) row[field] = prior[field];
  else delete row[field];
}

function normalizeOrderCardType(row, prior, restorePrior, action, types) {
  delete row.cardTypeName;
  if (row.payment === '银行卡') {
    try {
      const { id, name } = cardTypeSnapshot(types, {
        cardId: row.cardId, cardTypeId: restorePrior ? restorePrior.cardTypeId : row.cardTypeId,
        prior: restorePrior || prior,
        tenantCard: !restorePrior && (!prior || action === '更正订单') && row.proMaterialMode === 'tenant_card'
      });
      if (id) {
        row.cardTypeId = id;
        row.cardTypeName = name;
      } else delete row.cardTypeId;
    } catch (error) {
      if (error.status === 400) throw new LocalDataError(400, error.message);
      throw error;
    }
  } else {
    if (row.cardTypeId !== undefined && row.cardTypeId !== '')
      throw new LocalDataError(400, '只有银行卡付款可登记银行卡类型');
    delete row.cardTypeId;
  }
  if (prior && (row.cardTypeId || '') !== (prior.cardTypeId || '') &&
      (row.version !== prior.version + 1 || (action !== '更正订单' && !restorePrior)))
    throw new LocalDataError(409, '请通过订单更正更新银行卡类型，并重新核对订单版本');
  if (!Array.isArray(row.corrections)) return;
  for (const [index, correction] of row.corrections.entries()) {
    if (!correction?.previous || typeof correction.previous !== 'object') continue;
    const original = prior?.corrections?.[index]?.previous;
    const before = original || (['更正订单', historicalFeeAction].includes(action) && correction.previous.version === prior?.version &&
      correction.versionAfter === row.version ? prior : undefined);
    for (const field of ['cardTypeId', 'cardTypeName']) retainOrderField(correction.previous, before, field);
  }
}

function checkToolbox({ version, data }) {
  if (
    !Number.isSafeInteger(version) ||
    version < 0 ||
    version >= Number.MAX_SAFE_INTEGER ||
    !Array.isArray(data?.shortcuts) ||
    !Array.isArray(data?.phrases)
  ) {
    throw new LocalDataError(400, '个人工具箱资料格式不正确');
  }
  if (data.shortcuts.length > 20) {
    throw new LocalDataError(400, '个人工具最多保存 20 个');
  }
  function normalizeRows(rows, validate) {
    const ids = new Set();
    return rows.map((row) => {
      if (
        typeof row?.id !== 'string' ||
        !/^[a-zA-Z0-9._-]{1,120}$/.test(row.id) ||
        ids.has(row.id)
      ) {
        throw new LocalDataError(400, '个人工具箱的资料编号无效或重复');
      }
      ids.add(row.id);
      return { id: row.id, ...validate(row) };
    });
  }
  const shortcuts = normalizeRows(data.shortcuts, (row) => {
    const name = typeof row.name === 'string' ? row.name.trim() : '';
    if (!name || name.length > 60) {
      throw new LocalDataError(400, '网址名称需为 1 至 60 字');
    }
    const url = typeof row.url === 'string' ? row.url.trim() : null;
    if (url === null || url.length > 2048) {
      throw new LocalDataError(400, '网址不能超过 2048 字');
    }
    if (url) {
      const parsed = URL.parse(url);
      if (
        !parsed ||
        !['http:', 'https:'].includes(parsed.protocol) ||
        parsed.username ||
        parsed.password
      ) {
        throw new LocalDataError(400, '请填写不包含账号密码的 HTTP 或 HTTPS 网址');
      }
    }
    return { name, url };
  });
  const phrases = normalizeRows(data.phrases, (row) => {
    const title = typeof row.title === 'string' ? row.title.trim() : '';
    const text = typeof row.text === 'string' ? row.text.trim() : '';
    if (
      !title ||
      title.length > 60 ||
      !text ||
      text.length > 5000 ||
      typeof row.deleted !== 'boolean'
    ) {
      throw new LocalDataError(400, '话术需填写 1 至 60 字标题、1 至 5000 字内容及有效状态');
    }
    if (!row.deleted && row.id.startsWith('renewal-remark-') &&
        (text.length > 160 || /[\p{Cc}\p{Cf}]/u.test(text) || /(?:\d[ -]?){12}/.test(text)))
      throw new LocalDataError(400, '常用备注每条最多 160 字，请检查内容和格式');
    return { title, text, deleted: row.deleted };
  });
  return { shortcuts, phrases };
}

function openKey(databasePath) {
  if (databasePath === ':memory:') return randomBytes(32);
  mkdirSync(dirname(databasePath), { recursive: true, mode: 0o700 });
  const keyPath = databasePath + '.key';
  try {
    if (!existsSync(databasePath)) {
      writeFileSync(keyPath, randomBytes(32), { flag: 'wx', mode: 0o600 });
    }
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  for (const path of [databasePath, keyPath]) {
    if (existsSync(path) && !lstatSync(path).isFile()) {
      throw new Error('本机数据路径必须是普通文件');
    }
  }
  const key = readFileSync(keyPath);
  if (key.length !== 32) throw new Error('本机数据密钥无效');
  chmodSync(keyPath, 0o600);
  return key;
}

function context(domain, version) {
  return Buffer.from(`${domain}:${version}`);
}

function encrypt(key, domain, version, text) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(context(domain, version));
  const ciphertext = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]);
}

function decrypt(key, domain, version, value) {
  const bytes = Buffer.from(value);
  const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
  decipher.setAAD(context(domain, version));
  decipher.setAuthTag(bytes.subarray(12, 28));
  return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]));
}

export function verifyBusinessDocumentPayloads(databasePath, key, { countBusinessRecords = false } = {}) {
  let checkedRecords = 0;
  const db = new DatabaseSync(databasePath, { readOnly: true, timeout: 4000 });
  try {
    const documents = db.prepare('SELECT domain, version, payload FROM business_document');
    for (const { domain, version, payload } of documents.iterate()) {
      const data = decrypt(key, domain, version, payload);
      if (!data || typeof data !== 'object') throw new Error('无效的业务文档');
      if (countBusinessRecords) {
        const names = domain === 'commerce' ? ['customers', 'tenants', 'orders'] :
          domain === 'inventory' ? ['accounts', 'mailboxes'] : [];
        for (const name of names) if (Array.isArray(data[name]))
          checkedRecords += data[name].filter(row => typeof row?.id === 'string' && row.id).length;
      }
    }
    return checkedRecords;
  } finally {
    db.close();
  }
}

export function readBusinessAuditDocuments(databasePath, key) {
  const db = new DatabaseSync(databasePath, { readOnly: true, timeout: 4000 });
  const domains = { inventory: 'inventory', commerce: 'commerce', appleBalance: 'appleBalance',
    expenseReceipts: orderExpenseDomain, renewalHandoffs: renewalHandoffDomain };
  try {
    const rows = db.prepare('SELECT domain, version, payload FROM business_document WHERE domain IN (?, ?, ?, ?, ?)')
      .all(...Object.values(domains));
    const byDomain = new Map(rows.map(row => [row.domain, row]));
    return Object.fromEntries(Object.entries(domains).map(([name, domain]) => {
      const row = byDomain.get(domain);
      return [name, row
        ? { version: row.version, data: decrypt(key, domain, row.version, row.payload) }
        : { version: 0, data: null }];
    }));
  } finally {
    db.close();
  }
}

function readCleanupDocuments(db, key) {
  const rows = db.prepare('SELECT domain, version, payload FROM business_document').all();
  return Object.fromEntries(rows.map(({ domain, version, payload }) =>
    [domain, { version, data: decrypt(key, domain, version, payload) }]));
}

export function readRechargeDebugCleanupDocuments(databasePath) {
  const key = readFileSync(databasePath + '.key');
  try {
    if (key.length !== 32) throw new Error('本机数据密钥无效');
    const db = new DatabaseSync(databasePath, { readOnly: true, timeout: 4000 });
    try { return readCleanupDocuments(db, key); }
    finally { db.close(); }
  } finally { key.fill(0); }
}

function checkDomain(domain) {
  if (!allowedDomains.has(domain)) throw new LocalDataError(404, '没有这个本机数据模块');
}

function validCustomerOptions(tags) {
  return Array.isArray(tags) && tags.length <= 100 &&
    tags.every((tag) =>
      typeof tag === 'string' && tag === tag.trim() && tag.length > 0 &&
      tag.length <= 40 && !/[\r\n]/.test(tag)
    ) &&
    new Set(tags.map((tag) => tag.toLowerCase())).size === tags.length;
}

function validSuppliers(suppliers) {
  if (!Array.isArray(suppliers) || suppliers.length > 200) return false;
  const ids = new Set(), names = new Set();
  for (const item of suppliers) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
    if (Object.keys(item).some(k => !['id', 'name', 'active'].includes(k))) return false;
    if (typeof item.id !== 'string' || !item.id || item.id.length > 64 || /[\r\n]/.test(item.id)) return false;
    if (typeof item.name !== 'string' || item.name !== item.name.trim() || !item.name || item.name.length > 60 || /[\r\n]/.test(item.name)) return false;
    if (typeof item.active !== 'boolean') return false;
    if (ids.has(item.id) || names.has(item.name.toLowerCase())) return false;
    ids.add(item.id);
    names.add(item.name.toLowerCase());
  }
  return true;
}

function checkCustomerTagAssignments(previous, next, options) {
  const priorTags = new Map((previous?.customers ?? []).map((row) => [row.id, row.tags]));
  const configured = new Set(options);
  for (const row of next.customers) {
    const existing = priorTags.get(row.id);
    if (row.tags == null || JSON.stringify(row.tags) === JSON.stringify(existing)) continue;
    if (!Array.isArray(row.tags)) throw new LocalDataError(400, '客户标签格式不正确');
    const historical = new Set(Array.isArray(existing) ? existing : []);
    const added = row.tags.filter((tag) => !historical.has(tag));
    if (!added.length) continue;
    if (row.tags.length > 20 || new Set(row.tags).size !== row.tags.length) {
      throw new LocalDataError(400, '每位客户最多选择 20 个标签，标签不得重复');
    }
    if (added.some((tag) => !configured.has(tag))) {
      throw new LocalDataError(409, '客户标签已变化，请刷新后重新选择');
    }
  }
}

function prepareOrderCustomerWrite(previous, next, actor, checkedAt) {
  const previousCustomers = previous?.customers || [];
  const knownCustomerIds = new Set(previousCustomers.map(row => row.id));
  const added = next.customers.filter(row => !knownCustomerIds.has(row.id));
  const knownOrderIds = new Set((previous?.orders || []).map(row => row.id));
  const newOrders = next.orders.filter(row => !knownOrderIds.has(row.id));
  const [customer] = added, [order] = newOrders;
  if (added.length !== 1 || newOrders.length !== 1 || !customer.id || typeof customer.id !== 'string' ||
      order.source !== '管理员手工' || order.customerId !== customer.id || customer.active !== true || customer.version !== 1)
    throw new LocalDataError(400, '随单建档须关联本次新增的一笔订单');
  if (!isDeepStrictEqual(next.customers.filter(row => knownCustomerIds.has(row.id)), previousCustomers))
    throw new LocalDataError(409, '客户资料已变化，请重新核对订单');

  const name = typeof customer.name === 'string' ? customer.name.trim() : '';
  const wechat = typeof customer.wechat === 'string' ? customer.wechat.trim() : '';
  const match = matchOrderCustomer(previousCustomers, name, wechat);
  if (['empty', 'invalid'].includes(match.kind))
    throw new LocalDataError(400, '随单建档须填写有效的客户姓名');
  if (match.kind !== 'new')
    throw new LocalDataError(409, '姓名或微信已存在，请核对已有客户后再提交');

  const at = new Date(checkedAt).toISOString();
  const createdById = actor?.id ?? customer.createdById;
  const createdBy = actor?.name ?? customer.createdBy;
  next.customers[next.customers.indexOf(customer)] = {
    id: customer.id, name, wechat, version: 1, active: true,
    createdById, createdBy, createdAt: at, updatedById: createdById, updatedBy: createdBy, updatedAt: at
  };
}

function checkWrite(entry) {
  if (!entry || typeof entry !== 'object') throw new LocalDataError(400, '保存资料格式不正确');
  const { domain, version, data, action } = entry;
  checkDomain(domain);
  if (
    !Number.isSafeInteger(version) ||
    version < 0 ||
    !data ||
    typeof data !== 'object' ||
    Array.isArray(data)
  ) {
    throw new LocalDataError(400, '保存资料格式不正确');
  }
  // The local preview has no separate sign-in, so accept only the application's document shape.
  const arrayKeys = {
    inventory: inventoryLists,
    commerce: ['customers', 'tenants', 'orders', 'operating', 'rentBatches', 'logs'],
    settings: ['mailboxTypes'],
    appleBalance: ['wallets', 'allocations', 'movements', 'refunds']
  }[domain];
  if (!arrayKeys.every((name) => Array.isArray(data[name]))) {
    throw new LocalDataError(400, '本机资料结构不正确');
  }
  if (domain === 'inventory' && !validMailExtractionSettings(data.tableSettings))
    throw new LocalDataError(400, '邮箱提取用途设置格式不正确');
  if (domain === 'commerce' && 'renewalWarningDays' in data &&
      (!Number.isInteger(data.renewalWarningDays) || data.renewalWarningDays < 1 || data.renewalWarningDays > 365))
    throw new LocalDataError(400, '提前提醒天数必须是 1–365 的整数');
  if (domain === 'commerce' && 'renewalWarningHours' in data &&
      (!Number.isInteger(data.renewalWarningHours) || data.renewalWarningHours < 1 ||
        data.renewalWarningHours > 365 * 24))
    throw new LocalDataError(400, '提前提醒小时数必须是 1 至 8760 的整数');
  if (
    domain === 'settings' && Object.hasOwn(data, 'costSettings') &&
    (!data.costSettings ||
      typeof data.costSettings !== 'object' ||
      Array.isArray(data.costSettings))
  ) {
    throw new LocalDataError(400, '费用规则格式不正确');
  }
  if (domain === 'settings' && 'customerTags' in data && !validCustomerOptions(data.customerTags)) {
    throw new LocalDataError(400, '客户标签设置格式不正确');
  }
  if (domain === 'settings' && 'customerSources' in data && !validCustomerOptions(data.customerSources)) {
    throw new LocalDataError(400, '客户来源设置格式不正确');
  }
  if (domain === 'settings' && 'orderPrices' in data && !validOrderPrices(data.orderPrices))
    throw new LocalDataError(400, '套餐售价设置格式不正确');
  if (domain === 'settings' && 'stockOrderPrices' in data && !validOrderPrices(data.stockOrderPrices))
    throw new LocalDataError(400, '成品号售价设置格式不正确');
  if (domain === 'settings' && 'applePaidPrices' in data && !validApplePaidPrices(data.applePaidPrices))
    throw new LocalDataError(400, '苹果内购代付价格式不正确');
  if (domain === 'settings' && 'gptPaidPrices' in data && !validGptPaidPrices(data.gptPaidPrices))
    throw new LocalDataError(400, 'GPT 代付价格格式不正确');
  if (domain === 'settings' && 'claudePaidPrices' in data && !validClaudePaidPrices(data.claudePaidPrices))
    throw new LocalDataError(400, 'Claude 代付价格格式不正确');
  if (domain === 'settings' && 'personalPaidPrices' in data && !validPersonalPaidPrices(data.personalPaidPrices))
    throw new LocalDataError(400, 'Gemini／Grok 代付价格格式不正确');
  if (domain === 'settings' && (('orderCurrencies' in data && !validOrderCurrencies(data.orderCurrencies)) ||
      ('orderCurrenciesByProduct' in data && !validOrderCurrencyGroups(data.orderCurrenciesByProduct))))
    throw new LocalDataError(400, '订单币种设置格式不正确');
  if (domain === 'settings' && 'suppliers' in data && !validSuppliers(data.suppliers))
    throw new LocalDataError(400, '供应商设置格式不正确');
  return {
    domain,
    version,
    data,
    action: actionsByDomain[domain].has(action) ? action : 'local_save',
    ...(entry.recordChange && { recordChange: entry.recordChange })
  };
}

function checkWrites(entries) {
  if (!Array.isArray(entries) || !entries.length || entries.length > allowedDomains.size) {
    throw new LocalDataError(400, '保存批次格式不正确');
  }
  const writes = entries.map(checkWrite);
  if (new Set(writes.map((entry) => entry.domain)).size !== writes.length) {
    throw new LocalDataError(400, '同一批次不可重复保存同一模块');
  }
  return writes;
}

function checkedRelayClaims(priorInventory, write, actor) {
  const relayError = checkRelayInventory(write.data);
  if (relayError) throw new LocalDataError(400, relayError);
  return pendingRelayClaimIds(priorInventory, write.data, { action: write.action, actor });
}

async function saveHttpWrites(store, entries, actor, operationId, {
  verifyRelayExtraction, readOrderCards, readOrderOwners, requireRenewalHandoff,
  confirmFeeAndPriceSettings
}, deltaResponse) {
  if (Array.isArray(entries) && entries.some(entry => entry && Object.hasOwn(entry, 'recordEdit'))) {
    if (actor && !['admin', 'super'].includes(actor.role)) throw new LocalDataError(403, '当前账号无权保存此资料');
    if (!deltaResponse || entries.length !== 1) throw new LocalDataError(400, '此资料须单独保存');
    const [{ domain, version, action, recordEdit, ...extra }] = entries;
    if (Object.keys(extra).length || !Number.isSafeInteger(version) ||
        version < 1 || !validRecordEdit(domain, action, recordEdit))
      throw new LocalDataError(400, '保存资料格式不正确');
    const operation = describeWriteOperation(operationId, actor, [{ domain, version, action, recordEdit }]);
    return store.saveBatch([], { actor: actor || localToolboxActor, operation, readOrderOwners, requireRenewalHandoff,
      [verifiedOrderCards]: new Map(), [singleRecordEdit]: { domain, action, edit: recordEdit, version } });
  }
  const sparse = Array.isArray(entries) && entries.some(entry => entry && Object.hasOwn(entry, 'delta'));
  let writes;
  let sparseOperation, sparseSnapshot;
  if (sparse) {
    const [entry] = entries;
    if (actor && !['admin', 'super'].includes(actor.role))
      throw new LocalDataError(403, '当前账号无权保存此资料');
    if (entries.length !== 1 || Object.hasOwn(entry, 'data') || Object.hasOwn(entry, 'recordChange') ||
        !Number.isSafeInteger(entry.version) || entry.version < 1 || !validDocumentDelta(entry.domain, entry.delta))
      throw new LocalDataError(400, '保存资料格式不正确');
    const { domain, version, delta } = entry;
    const action = actionsByDomain[domain].has(entry.action) ? entry.action : 'local_save';
    sparseOperation = describeWriteOperation(operationId, actor, [{ domain, version, action, delta }]);
    const replay = sparseOperation && store.replayWrite?.(sparseOperation);
    if (replay) return replay;
    sparseSnapshot = store.load(domain);
    const data = sparseSnapshot.version === version && applyDocumentDelta(domain, sparseSnapshot.data, delta);
    if (!data) throw new LocalDataError(409, domain === 'commerce'
      ? '订单已在其他页面更新，请刷新后重试' : '库存资料已在其他页面更新，请刷新后重试');
    writes = checkWrites([{ domain, version, action, data }]);
    if (deltaResponse) deltaResponse.before = structuredClone(sparseSnapshot.data);
  } else {
    writes = checkWrites(entries);
  }
  const settings = writes.find(({ domain }) => domain === 'settings');
  if (actor?.role === 'super' && settings && confirmFeeAndPriceSettings && !confirmFeeAndPriceSettings()) {
    const current = store.load('settings').data;
    if (feeAndPriceSettingsChanged(retainSettingsForWrite(settings.data, current), current))
      throw new LocalDataError(403, '请先完成安全确认，再继续这项操作', 'SECURITY_CONFIRMATION_REQUIRED');
  }
  const operation = sparse ? sparseOperation : describeWriteOperation(operationId, actor, writes);
  if (!sparse && operation) {
    const replay = store.replayWrite?.(operation);
    if (replay) return replay;
  }
  let contactSnapshot;
  if (writes.some(write => write.recordChange)) {
    if (writes.length !== 1) throw new WriteOperationError(400, '关联业务必须按整个批次核对版本');
    contactSnapshot = store.load(writes[0].domain);
    writes = writes.map(write => mergeContactWrite(write, contactSnapshot));
  }
  const commerce = writes.find(({ domain }) => domain === 'commerce');
  const orderCards = new Map();
  if (commerce) {
    const current = contactSnapshot || sparseSnapshot || store.load('commerce');
    if (current.version !== commerce.version)
      throw new LocalDataError(409, '订单已在其他页面更新，请刷新后重试');
    const previous = new Map((current.data?.orders || []).map((row) => [row.id, row]));
    const needPool = commerce.data.orders.some((row) => {
      const prior = previous.get(row.id);
      return commerce.action !== '补偿撤回更正' && usesRechargeCard(row) &&
        (needsOrderCardCheck(row, prior) || row.cardBackfillConfirmed === true);
    });
    if (needPool) {
      try {
        for (const card of await readOrderCards()) orderCards.set(card.id, card);
      } catch {
        throw new LocalDataError(503, '暂时无法核对代充卡池，草稿已保留');
      }
    }
  }
  const options = { actor, readOrderOwners, operation, requireRenewalHandoff, [verifiedOrderCards]: orderCards };
  const inventory = writes.find(({ domain }) => domain === 'inventory');
  if (!inventory) return store.saveBatch(writes, options);
  const current = sparseSnapshot || store.load('inventory');
  if (current.version !== inventory.version) {
    throw new LocalDataError(409, '库存资料已在其他页面更新，请刷新后重试');
  }
  const locationError = checkAccountLocations(current.data, inventory.data);
  if (locationError) throw new LocalDataError(400, locationError);
  const ids = checkedRelayClaims(current.data, inventory, actor);
  if (!ids.length) return store.saveBatch(writes, options);
  const registrationError = checkRegistrationChanges(current.data, inventory.data, inventory.action, actor);
  if (registrationError) throw new LocalDataError(409, registrationError);
  if (typeof verifyRelayExtraction !== 'function') requireVerifiedRelayClaimIds(ids);
  let verifiedIds;
  try {
    verifiedIds = await verifyRelayExtraction(Object.freeze(ids), actor);
  } catch {
    throw new LocalDataError(503, '暂时无法核验苹果隐藏邮箱提取资格，请稍后重试');
  }
  requireVerifiedRelayClaimIds(ids, verifiedIds);
  return store.saveBatch(writes, { ...options, [verifiedRelayClaimIds]: verifiedIds });
}

export function orderCardNumberProjection(store) {
  const context = {
    archive: store.featureDocument(orderCardArchiveDocument).data,
    tenantCards: store.featureDocument('tenant-cards').data?.items || []
  };
  return order => {
    const { number, conflict } = orderCardHealthReference(order, context);
    return conflict ? '' : number;
  };
}

function commerceForActor(store, snapshot, actor, includeCardNumbers = false) {
  if (actor?.role === 'finance') return financeCommerce(snapshot, orderCardNumberProjection(store));
  if (actor?.role === 'employee') return employeeCommerce(snapshot, actor, orderCardNumberProjection(store));
  const profiles = store.featureDocument(subscriptionDomain).data;
  const result = redactClaudeProOrderMaterials(snapshot, actor);
  const view = { ...result, legacyOpeningOrderIds: legacyOpeningOrderIds(result.data?.orders, profiles) };
  if (!includeCardNumbers || !managesBusiness(actor)) return view;
  const numberFor = orderCardNumberProjection(store);
  return { ...view, bankCardNumbers: (result.data?.orders || []).flatMap(order => {
    if (order.payment !== '银行卡') return [];
    const number = numberFor(order);
    return number !== (order.proCardNumber || '') ? [{ id: order.id, version: order.version, number }] : [];
  }) };
}

export function createLocalBusinessStore(databasePath) {
  const key = openKey(databasePath);
  const db = new DatabaseSync(databasePath, { timeout: 4000 });
  if (databasePath !== ':memory:') chmodSync(databasePath, 0o600);
  db.exec(`
    PRAGMA busy_timeout=4000;
    PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS business_document (
      domain TEXT PRIMARY KEY NOT NULL,
      version INTEGER NOT NULL,
      payload BLOB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS business_audit (
      id INTEGER PRIMARY KEY,
      at TEXT NOT NULL,
      domain TEXT NOT NULL,
      action TEXT NOT NULL,
      summary TEXT NOT NULL,
      version INTEGER NOT NULL
    );
  `);
  const get = db.prepare('SELECT version, payload FROM business_document WHERE domain = ?');
  const put = db.prepare(`
    INSERT INTO business_document (domain, version, payload) VALUES (?, ?, ?)
    ON CONFLICT(domain) DO UPDATE SET version=excluded.version, payload=excluded.payload
  `);
  const logStatement = db.prepare(`
    INSERT INTO business_audit (at, domain, action, summary, version) VALUES (?, ?, ?, ?, ?)
  `);
  const audit = db.prepare(
    'SELECT id, at, domain, action, summary, version FROM business_audit ORDER BY id DESC LIMIT 1000'
  );
  const auditById = db.prepare('SELECT id, at, domain, action, summary, version FROM business_audit WHERE id = ?');
  const auditJson = 'CASE WHEN json_valid(summary) THEN summary END';
  const linkedAudit = Object.entries(linkedAuditDomains).map(([domain, { actions }]) =>
    `(domain = '${domain}' AND action IN (${actions.map(action => `'${action}'`).join(', ')}))`).join(' OR ');
  const recoveryAudit = db.prepare(`
    SELECT id, at, domain, action, summary, version FROM business_audit
    WHERE (json_extract(${auditJson}, '$.recoveryKind') IN ('customer', 'tenant', 'account', 'mailbox', 'order')
      AND ((domain = 'inventory' AND action IN ('${archiveAction}', '${restoreArchiveAction}'))
        OR (at >= ?1 AND (domain = 'commerce' OR (domain = 'inventory' AND
          action IN ('${inventoryHealthAction}', '${restoreInventoryHealthAction}'))))))
      OR (at >= ?1 AND json_type(${auditJson}, '$.targetId') = 'text' AND (${linkedAudit}))
    ORDER BY id DESC
  `);
  const revision = db.prepare('SELECT version FROM business_document WHERE domain = ?');
  const auditRevision = db.prepare('SELECT COALESCE(MAX(id), 0) AS version FROM business_audit');
  const relayRevision = db.prepare("SELECT COALESCE(MAX(id), 0) AS version FROM business_audit WHERE action IN ('relay_reset_code', 'relay_sync', 'relay_mail_reassign')");
  const changeListeners = new Set();
  const notifyChanges = () => {
    for (const listener of changeListeners) {
      try { listener(); } catch { /* Notification failures cannot undo a committed write. */ }
    }
  };
  let inTransaction = false;
  const log = { run(...values) {
    const result = logStatement.run(...values);
    if (!inTransaction) notifyChanges();
    return result;
  } };

  function requireUnchangedWorkbenchLaunchTarget(records, original, updatesAuthorization = false) {
    const latest = records.find(row => row.id === original.id);
    if (!latest) throw new NativeWorkbenchError(404, '该账号记录不存在');
    const fields = ['email', 'token', 'deviceId', 'proxyRegion', 'proxyUrl'];
    if (updatesAuthorization) fields.push('accountId', 'userId', 'currentPlan', 'status');
    if (fields.some(field => latest[field] !== original[field])) {
      throw new NativeWorkbenchError(409, '账号资料已更新，请刷新后重新打开');
    }
    return latest;
  }

  function closeUncommittedWorkbenchLaunch(launch, ownerId) {
    const { pid, profileKey } = launch?.result ?? {};
    if (Number.isSafeInteger(pid) && pid > 0) closeNativeBrowser(profileKey, ownerId, pid);
  }

  function readRenewalRegistry(actor) {
    if (!actor?.id) throw new LocalDataError(401, '请先登录');
    if (!canManageManualRenewals(actor)) throw new LocalDataError(403, '无权管理续费登记');
    const domain = `manual-renewal-records:${actor.id}`;
    const legacy = readDocument(`${nativeWorkbenchDomain}:${actor.id}`);
    const manual = readDocument(domain);
    return { domain, legacy: legacy.data || [], registry: manual.data || [],
      registryVersion: manual.version, version: legacy.version + manual.version };
  }

  function writeRenewalRegistry(batch, entry) {
    const registry = batch.registry.filter(row => row.id !== entry.id);
    registry.push(entry);
    const nextVersion = batch.registryVersion + 1;
    put.run(batch.domain, nextVersion, encrypt(key, batch.domain, nextVersion, JSON.stringify(registry)));
    return { version: batch.version + 1, record: requireRenewalRecord(manualRenewalRecords(batch.legacy, registry), entry.id) };
  }

  function readDocument(domain) {
    const row = get.get(domain);
    return row
      ? { version: row.version, data: decrypt(key, domain, row.version, row.payload) }
      : { version: 0, data: null };
  }

  function readBitBrowserDefault(scope, actor, choices) {
    const { data } = readDocument(`${bitBrowserDefaultsDomain}:${actor.id}`);
    const defaultId = data?.[bitBrowserDefaultKeys[scope]];
    return choices.some(({ id }) => id === defaultId) ? { defaultId } : {};
  }

  function writeTransaction(save) {
    db.exec('BEGIN IMMEDIATE');
    inTransaction = true;
    let result;
    try {
      result = save();
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    } finally {
      inTransaction = false;
    }
    notifyChanges();
    return result;
  }

  function inventoryAccountSummaries(inventory, commerce, actor) {
    const cardNumberFor = managesBusiness(actor) ? orderCardNumberProjection({ featureDocument: readDocument }) : undefined;
    return accountLifecycleSummaries(inventory, commerce, undefined, cardNumberFor);
  }

  function replayWrite(operation, actor, { receiptResult = false } = {}) {
    if (!operation) return null;
    const receipt = readDocument(operation.domain).data;
    const domains = checkWriteReceipt(receipt, operation);
    if (!domains) return null;
    if (receiptResult) return receipt.result ?? {};
    const commerce = readDocument('commerce');
    return domains.map(domain => {
      const snapshot = readDocument(domain);
      return { domain, ...snapshot, ...(domain === 'inventory' && {
        commerceVersion: commerce.version,
        accountSummaries: inventoryAccountSummaries(snapshot.data, commerce.data, actor),
        usageReview: usageReviewRows(inspectInventoryUsage(snapshot.data, commerce.data))
      }) };
    });
  }

  const mailboxActivity = db.prepare(`
    SELECT json_extract(summary, '$.targetId') AS id, max(at) AS at
    FROM business_audit
    WHERE domain = ? AND action = 'managed_mailbox_query' AND json_valid(summary)
    GROUP BY id
  `);

  function mailboxPoolView(snapshot) {
    const metadata = mailboxPoolMetadata(snapshot);
    const activity = new Map(mailboxActivity.all(managedMailboxDomain).map((row) => [row.id, row.at]));
    const previous = new Map(mailboxPoolItems(snapshot).map((row) => [row.id, row.lastQueriedAt]));
    return inventoryMailboxPool({ ...metadata, items: metadata.items.map((row) => ({
      ...row, lastQueriedAt: activity.get(row.id) || previous.get(row.id) || null
    })) }, readDocument('inventory'));
  }

  function commitMailboxWrite(current, body, plan, actor) {
    const { id, items, issuedCode, defaultValidDays, batch } = plan;
    if (batch && !batch.some((row) => row.success))
      return { ...mailboxPoolView(current), batch };
    const now = new Date().toISOString();
    const version = current.version + 1;
    const data = { items, defaultValidDays };
    put.run(managedMailboxDomain, version, encrypt(key, managedMailboxDomain, version, JSON.stringify(data)));
    const labels = {
      create: '登记邮箱池资料', credential: '更新邮箱授权', status: '更新邮箱状态',
      rotate: '更换邮箱查询码', settings: '保存默认查询码有效期', batch: '批量登记邮箱池资料',
      'registration-access': '更新注册员收信授权'
    };
    log.run(now, managedMailboxDomain, `managed_mailbox_${body.action}`, auditSummary(labels[body.action], actor, id), version);
    return {
      ...mailboxPoolView({ version, data }),
      ...(issuedCode && { issuedCode }),
      ...(batch && { batch })
    };
  }

  const deliveryKeys = ['relayQuery', 'googleCredentials', 'managedQuery',
    'gptAccount', 'claudeAccount', 'appleBalance', 'geminiAccount', 'grokAccount'];
  const deliveryView = ({ version, data }) => ({ version, ...Object.fromEntries(deliveryKeys.map(key => [key, data?.delivery?.[key] || ''])) });
  const codeDigest = code => createHash('sha256').update(code).digest('hex');

  function putDocument(domain, version, data) {
    put.run(domain, version, encrypt(key, domain, version, JSON.stringify(data)));
  }

  function contactFingerprint(row) {
    return createHmac('sha256', key).update('contact-recovery\0')
      .update(recordFingerprintInput('commerce', row)).digest('hex');
  }

  function inventoryHealthFingerprint(row) {
    return createHmac('sha256', key).update('inventory-health-recovery\0')
      .update(recordFingerprintInput('inventory', row)).digest('hex');
  }

  function readRecoveryAudit(id) {
    const row = auditById.get(Number(id));
    if (!row) throw new LocalDataError(404, '操作记录不存在，请刷新日志');
    return readAuditRow(row);
  }

  function validateRecoveredContact(data, previous, kind, prior, next) {
    const reactivating = prior.active === false && next.active === true;
    if (kind === 'customer') {
      checkCustomerContactDuplicate(data.customers, next, reactivating ? null : prior);
      checkCustomerTagAssignments(previous, data, readDocument('settings').data?.customerTags);
    } else {
      checkTenantWrites(data.tenants, previous.tenants);
      const phone = tenantPhoneKey(String(next.phone ?? ''));
      if (reactivating && phone && data.tenants.some(row => row.id !== next.id && tenantPhoneKey(String(row.phone ?? '')) === phone))
        throw new LocalDataError(409, '此联系电话已被其他租户使用。');
    }
  }

  function requireRecentRecoveryAudit(row, now) {
    if (row.at < recoveryCutoff(now)) throw new LocalDataError(409, '这条操作已超过 30 天的撤回期限。');
  }

  function archiveDependencies() {
    return [readDocument('commerce').data, mailboxPoolItems(readDocument(managedMailboxDomain))];
  }

  function prepareStockRecovery(inventory, entry) {
    return prepareInventoryHealthRecovery(inventory, entry, inventoryHealthFingerprint, ...archiveDependencies(),
      readDocument(subscriptionDomain).data?.owners);
  }

  function recordInventoryArchive(command, actor, operationId) {
    if (!command || typeof command !== 'object' || Array.isArray(command) || Object.keys(command).length !== 4 || typeof command.id !== 'string' ||
        !Number.isSafeInteger(command.version) || command.version < 1 ||
        !Number.isSafeInteger(command.assetVersion) || command.assetVersion < 0 ||
        typeof command.reason !== 'string' || !Object.hasOwn(archiveReasons, command.reason) || !operationId)
      throw new LocalDataError(400, '请预览库存资料并选择归档原因。');
    const operation = describeWriteOperation(operationId, actor, { action: archiveAction, command });
    return writeTransaction(() => {
      const previousReceipt = readDocument(operation.domain).data;
      if (checkWriteReceipt(previousReceipt, operation)) return previousReceipt.result;
      const snapshot = readDocument('inventory');
      const { asset, data, collection, kind } = prepareArchive(snapshot, ...archiveDependencies(), command);
      const domain = archiveDomain(asset.id);
      const prior = readDocument(domain);
      if (prior.data?.asset) throw new LocalDataError(409, '此资料已归档，请查看原记录。');
      const version = snapshot.version + 1;
      const logged = log.run(new Date().toISOString(), 'inventory', archiveAction,
        auditSummary(auditActionLabels[archiveAction], actor, asset.id, { recoveryKind: kind }), version);
      const id = String(logged.lastInsertRowid);
      const reason = archiveReasons[command.reason];
      const result = { version, auditId: id };
      putDocument('inventory', version, data);
      putDocument(domain, prior.version + 1, { asset, collection, id, reason });
      putDocument(archiveReceiptDomain(id), 1, { reason });
      putDocument(operation.domain, 1, { fingerprint: operation.fingerprint, domains: ['inventory'], result });
      return result;
    });
  }

  function previewArchivedInventory(row, record) {
    const originalId = row.recoveryOf || record.id;
    const { data: history } = readDocument(archiveReceiptDomain(originalId));
    if (row.recoveryOf) return history?.receipt?.record.id === record.id ? history.receipt :
      { status: 'unavailable', record, message: '找不到对应的恢复回执，请核对原操作。' };
    if (history?.receipt) return { status: 'recovered', record, receipt: history.receipt, archiveReason: history.reason };
    const { data: entry } = readDocument(archiveDomain(row.targetId));
    if (entry?.id !== originalId || !entry.asset)
      return { status: 'unavailable', record, message: '归档资料不存在，请核对原操作。' };
    const snapshot = readDocument('inventory');
    const message = archiveRestoreProblem(entry, snapshot.data, ...archiveDependencies());
    if (message) return { status: 'unavailable', record, message, archiveReason: entry.reason };
    const health = ({ dead: '死号', unlocking: '解封中', sold: '已出售', normal: '正常' })[entry.asset.health || 'normal'] ||
      entry.asset.health || '待核对';
    return { status: 'available', record, version: snapshot.version, restoreInventory: true, archiveReason: entry.reason,
      changes: [{ label: '库存位置', current: '已归档', restore: '原库存' },
        { label: '健康状态', current: health, restore: health }], reasons: Object.entries(restoreArchiveReasons) };
  }

  function restoreArchive(row, command, actor) {
    if (row.action !== archiveAction || row.recoveryOf) throw new LocalDataError(409, '请从原归档记录恢复资料。');
    if (!Object.hasOwn(restoreArchiveReasons, command.reason)) throw new LocalDataError(400, '请选择恢复归档的原因。');
    const snapshot = readDocument('inventory');
    if (snapshot.version !== command.version) throw new LocalDataError(409, '库存已更新，请重新预览。');
    const domain = archiveDomain(row.targetId);
    const { data: entry, version: entryVersion } = readDocument(domain);
    const originalId = String(row.id);
    if (!entry?.asset || entry.id !== originalId) throw new LocalDataError(409, '这条归档已恢复或资料已变化，请重新预览。');
    const message = archiveRestoreProblem(entry, snapshot.data, ...archiveDependencies());
    if (message) throw new LocalDataError(409, message);
    const now = new Date(), version = snapshot.version + 1;
    const logged = log.run(now.toISOString(), 'inventory', restoreArchiveAction,
      auditSummary(auditActionLabels[restoreArchiveAction], actor, row.targetId,
        { recoveryKind: row.recoveryKind, recoveryOf: originalId }), version);
    const receipt = { status: 'receipt', record: auditPageItem(readRecoveryAudit(String(logged.lastInsertRowid))),
      originalId, restoreInventory: true, reason: restoreArchiveReasons[command.reason] };
    putDocument('inventory', version, restoreArchivedInventory(entry, snapshot.data, actor, now));
    putDocument(domain, entryVersion + 1, { restored: true });
    putDocument(archiveReceiptDomain(originalId), 2, { reason: entry.reason, receipt });
    return receipt;
  }

  function previewLinkedAudit(auditRow, record) {
    const unavailable = message => ({ status: 'unavailable', record, message });
    if (auditRow.at < recoveryCutoff(new Date())) return unavailable('这条操作已超过 30 天，请到原业务页面核对。');
    const { targetId, domain } = auditRow;
    const data = readDocument(domain).data;
    if (domain === renewalHandoffDomain) {
      const matches = (data?.items || []).filter(row => row.id === targetId);
      const row = matches.length === 1 && matches[0];
      if (!row?.order?.id || !['pending', 'processing', 'paid', 'returned', 'withdrawn', 'complete'].includes(row.status))
        return unavailable('找不到唯一的续费办理记录，请到续费管理核对。');
      const orders = readDocument('commerce').data?.orders || [];
      const matchingOrder = orders.filter(order => order.id === row.order.id);
      const message = row.status === 'returned' ? '这笔申请已退回，可查看退回记录。'
        : row.status === 'withdrawn' ? '提交人已撤回这笔续费申请，可查看办理记录。'
        : row.status === 'complete' ? '这笔续费已生成新订单，可查看办理记录。'
          : row.status === 'paid' ? '这笔申请已有实付记录，请在财务续费核对原单和付款依据。'
            : row.paymentReview === true ? '付款结果待核对，请由经办人核对付款凭证。'
            : '请在财务续费核对付款情况，确认未付款后可由经办人退回。';
      return { status: 'business', record, message, renewal: { id: row.id, state: row.status },
        ...(matchingOrder.length === 1 && { order: { id: row.order.id } }) };
    }
    if (domain === orderExpenseDomain) {
      const matches = (data?.items || []).filter(row => row.id === targetId);
      const row = matches.length === 1 && matches[0];
      if (!row) return unavailable('找不到唯一的费用凭据，请到费用拆分核对。');
      return { status: 'business', record, expense: { id: row.id },
        message: row.voidedAt ? '这笔凭据已作废，可查看原金额和作废原因。'
          : '请核对原费用凭据。确认误登时，可从凭据详情作废。' };
    }
    const matches = (data?.movements || []).filter(row => row.id === targetId &&
      ['manual', 'topup', 'manual-undo'].includes(row.kind));
    const row = matches.length === 1 && matches[0];
    if (!row) return unavailable('找不到唯一的余额变动，请到苹果 ID 余额核对。');
    return { status: 'business', record, apple: { id: row.id },
      message: row.undoneBy || row.kind === 'manual-undo' ? '这笔变动已补偿，可查看原流水和反向流水。'
        : '请查看原流水。仅最近一笔符合条件的变动可登记反向补偿。' };
  }

  function previewAuditRecovery(id) {
    const auditRow = readRecoveryAudit(id);
    const record = auditPageItem(auditRow);
    const unavailable = message => ({ status: 'unavailable', record, message });
    if (!auditRow.recoveryKind) return unavailable('这条操作没有可恢复的资料。');
    if (auditRow.action === archiveAction || auditRow.action === restoreArchiveAction) return previewArchivedInventory(auditRow, record);
    if (['renewal', 'finance'].includes(auditRow.recoveryKind)) return previewLinkedAudit(auditRow, record);
    if (auditRow.recoveryKind === 'order') {
      const orders = readDocument('commerce').data?.orders || [];
      const matching = orders.filter(row => row.id === auditRow.targetId);
      const order = matching.length === 1 ? matching[0] : null;
      const decision = auditRow.at < recoveryCutoff(new Date()) && order
        ? { message: '这条操作已超过 30 天，请查看原订单历史。' }
        : orderAuditDecision(auditRow, order, orders, readDocument(renewalHandoffDomain).data?.items);
      return { status: 'business', record, ...(order && { order: { id: order.id, ...decision } }),
        ...(decision.message && { message: decision.message }) };
    }
    const stock = [inventoryHealthAction, restoreInventoryHealthAction].includes(auditRow.action);
    const document = stock ? inventoryHealthRecoveryDocument : recoveryDocument;
    const { data: entry } = readDocument(document(auditRow.recoveryOf || id));
    if (!entry) return unavailable('找不到这条操作的恢复资料，请到原业务页面核对。');
    if (auditRow.recoveryOf) {
      if (entry.receipt?.record.id === id) return entry.receipt;
      return unavailable('找不到对应的恢复回执，请核对原操作。');
    }
    if (entry.receipt) return { status: 'recovered', record, receipt: entry.receipt };
    try {
      requireRecentRecoveryAudit(auditRow, new Date());
      if (stock) {
        const { prior } = prepareStockRecovery(readDocument('inventory').data, entry);
        return { status: 'available', record, version: entry.version, restoreInventory: true,
          ...inventoryHealthRecoveryPreview(entry, prior), reasons: Object.entries(inventoryHealthRecoveryReasons) };
      }
      const { prior } = prepareContactRecovery(readDocument('commerce').data, entry, contactFingerprint, validateRecoveredContact);
      return { status: 'available', record, targetName: prior.name, version: entry.version, changes: contactRecoveryPreview(entry),
        reasons: recoveryReasonOptions(auditRow.action) };
    } catch (error) {
      if (error instanceof LocalDataError || error instanceof WriteOperationError || error instanceof TenantOwnerTransferError)
        return unavailable(error.message);
      throw error;
    }
  }

  function recoverAuditOperation(id, command, actor, operationId) {
    if (!command || typeof command !== 'object' || Array.isArray(command) || Object.keys(command).length !== 2 ||
        !Number.isSafeInteger(command.version) || command.version < 1 ||
        typeof command.reason !== 'string' || !operationId)
      throw new LocalDataError(400, '请预览原操作，选择撤回原因后再提交');
    return writeTransaction(() => {
      const auditRow = readRecoveryAudit(id);
      if (auditRow.recoveryKind === 'order') throw new LocalDataError(409, '请从原订单的专用业务入口处理。');
      if (['renewal', 'finance'].includes(auditRow.recoveryKind))
        throw new LocalDataError(409, '请从对应的续费或财务业务入口处理。');
      const archived = auditRow.action === archiveAction;
      const stock = auditRow.action === inventoryHealthAction;
      const action = archived ? restoreArchiveAction : stock ? restoreInventoryHealthAction : contactRecoveryAction;
      const operation = describeWriteOperation(operationId, actor, { action, id, ...command });
      const previousReceipt = readDocument(operation.domain).data;
      if (checkWriteReceipt(previousReceipt, operation)) return previousReceipt.result;
      if (archived) {
        const result = restoreArchive(auditRow, command, actor);
        putDocument(operation.domain, 1, { fingerprint: operation.fingerprint, domains: ['inventory'], result });
        return result;
      }
      const kinds = stock ? ['account', 'mailbox'] : ['customer', 'tenant'];
      if (!kinds.includes(auditRow.recoveryKind) || auditRow.recoveryOf)
        throw new LocalDataError(409, '这条操作没有可恢复的资料。');
      const historyDomain = stock ? inventoryHealthRecoveryDocument(id) : recoveryDocument(id);
      const history = readDocument(historyDomain);
      const entry = history.data;
      if (!entry || entry.version !== command.version)
        throw new LocalDataError(409, '恢复资料已变化，请重新预览。');
      if (entry.receipt) throw new LocalDataError(409, '这条操作已撤回，请查看恢复回执。');
      const now = new Date();
      requireRecentRecoveryAudit(auditRow, now);
      const reasons = stock ? Object.entries(inventoryHealthRecoveryReasons) : recoveryReasonOptions(auditRow.action);
      const reason = reasons.find(([code]) => code === command.reason)?.[1];
      if (!reason)
        throw new LocalDataError(400, '请选择适用于这条操作的撤回原因');
      const domain = stock ? 'inventory' : 'commerce';
      const label = stock ? inventoryHealthRecoveryLabel : contactRecoveryLabel;
      const { version, data: previous } = readDocument(domain);
      const { data, next } = stock ? prepareStockRecovery(previous, entry)
        : prepareContactRecovery(previous, entry, contactFingerprint, validateRecoveredContact);
      const summary = auditSummary(label, actor, entry.targetId, { recoveryKind: entry.kind, recoveryOf: id });
      const logged = log.run(now.toISOString(), domain, action, summary, version + 1);
      const receiptId = String(logged.lastInsertRowid);
      if (stock) recordInventoryHealthRecovery(next, actor, now, reason, id);
      else {
        const businessTime = toV2DateTimeInput(now).replace('T', ' ');
        Object.assign(next, { version: next.version + 1, updatedAt: businessTime, updatedById: actor.id, updatedBy: actor.name });
        data.logs = [{ id: 'contact-recovery-' + receiptId, type: label, entityId: entry.targetId,
          detail: '撤回原操作 #' + id, at: businessTime, actorId: actor.id, actor: actor.name }, ...previous.logs];
      }
      const receipt = { status: 'receipt', record: auditPageItem(readRecoveryAudit(receiptId)), originalId: id,
        reason, ...(stock && { restoreInventory: true }) };
      putDocument(domain, version + 1, data);
      putDocument(historyDomain, history.version + 1, { version: entry.version, receipt });
      putDocument(operation.domain, 1, { fingerprint: operation.fingerprint, domains: [domain], result: receipt });
      return receipt;
    });
  }

  function postManualApplePayment(order, commerce, inventory, actor, at, label) {
    const ledger = readDocument('appleBalance');
    const previous = ledger.data ?? emptyAppleLedger();
    const settings = readDocument('settings').data;
    const nextCommerce = { ...commerce, orders: commerce.orders.some(row => row.id === order.id)
      ? commerce.orders.map(row => row.id === order.id ? order : row) : [order, ...commerce.orders] };
    const pending = readDocument(renewalHandoffDomain).data?.items;
    const before = renewalLedgerCommerce(commerce, pending), after = renewalLedgerCommerce(nextCommerce, pending);
    const fundingError = stageAppleOrderFunding(before.orders, after.orders, previous,
      inventory, settings, label, commerce.customers);
    if (fundingError) throw new LocalDataError(409, fundingError);
    const asset = inventory?.mailboxes?.find(row => row.id === order.appleIdId && row.type === 'apple');
    if (asset) order.paymentId = asset.email;
    const next = stageConfirmedAppleDebit(previous, order, actor, at);
    const ledgerError = checkAppleLedger(previous, next, inventory, after, before);
    if (ledgerError) throw new LocalDataError(409, ledgerError);
    putDocument('appleBalance', ledger.version + 1, next);
    log.run(at, 'appleBalance', 'apple_order_charge', auditSummary(label, actor, order.id), ledger.version + 1);
  }

  return {
    relayDeliveryJournal: createRelayDeliveryJournal({ read: readDocument, write: putDocument, transaction: writeTransaction,
      inventoryVersion: () => revision.get('inventory')?.version ?? 0,
      audit: (actor, id) => log.run(new Date().toISOString(), 'inventory', 'relay_reset_code',
        auditSummary(sessionEventLabels.relay_reset_code, actor, id), 0) }),
    tenantOwnerTransferView(tenantId) {
      return tenantOwnerTransferView(readDocument('commerce'), tenantId);
    },
    transferTenantOwner(command, actor, readOwners) {
      return writeTransaction(() => {
        const result = planTenantOwnerTransfer(readDocument('commerce'), command, actor, readOwners);
        if (result.replayed) return result;
        put.run('commerce', result.version, encrypt(key, 'commerce', result.version, JSON.stringify(result.data)));
        log.run(result.receipt.at, 'commerce', 'tenant_owner_transfer',
          auditSummary('转交租户归属', actor, command.tenantId), result.version);
        return result;
      });
    },
    load(domain) {
      checkDomain(domain);
      return readDocument(domain);
    },
    withSubscriptions(actor, operation) {
      if (!actor?.id || !['admin', 'super'].includes(actor.role))
        throw new LocalDataError(403, '只有管理员可以查看或管理订阅资料');
      return writeTransaction(() => {
        const snapshots = {
          commerce: readDocument('commerce'), inventory: readDocument('inventory'),
          mailboxes: readDocument(managedMailboxDomain), subscriptions: readDocument(subscriptionDomain)
        };
        const audit = (action, ids) => {
          const label = { view: '查看订阅资料', copy: '复制订阅资料', contact_copy: '复制续费联系资料',
            renewal_card_copy: '复制续费用卡号码' }[action];
          if (!label) throw new TypeError('未知订阅资料操作');
          for (const id of ids)
            log.run(new Date().toISOString(), subscriptionDomain, `subscription_${action}`,
              auditSummary(label, actor, id), snapshots.subscriptions.version);
        };
        let saved = false;
        const save = (data, action, id) => {
          const label = { subscription_owner: '设置账号归属', subscription_confirm: '确认订阅已开通',
            subscription_renewal_suffix: '保存续费联系后缀', subscription_renewal_card: '设置续费用卡' }[action];
          if (saved || !label) throw new TypeError('未知订阅资料保存');
          saved = true;
          const version = snapshots.subscriptions.version + 1;
          put.run(subscriptionDomain, version, encrypt(key, subscriptionDomain, version, JSON.stringify(data)));
          log.run(new Date().toISOString(), subscriptionDomain, action, auditSummary(label, actor, id), version);
        };
        return operation(snapshots, audit, save);
      });
    },
    withClaudeGoogleSubscriptions(actor, operation) {
      if (!actor?.id || !['admin', 'super'].includes(actor.role))
        throw new LocalDataError(403, '只有管理员可以查看或复制订阅资料');
      return writeTransaction(() => {
        const commerce = readDocument('commerce');
        const snapshots = { commerce, inventory: readDocument('inventory'), mailboxes: readDocument(managedMailboxDomain) };
        const audit = (action, orderIds) => {
          const labels = { view: '查看谷歌订阅资料', copy_1: '复制谷歌订阅资料 1', copy_2: '复制谷歌订阅资料 2' };
          const label = labels[action];
          if (!label) throw new TypeError('未知谷歌订阅资料操作');
          const now = new Date().toISOString();
          for (const id of orderIds)
            log.run(now, 'commerce', 'claude_google_subscription_' + action, auditSummary(label, actor, id), commerce.version);
        };
        return operation(snapshots, audit);
      });
    },
    loadClaudeGoogleCopySettings(actor) {
      if (!actor?.id || !['admin', 'super'].includes(actor.role))
        throw new LocalDataError(403, '只有管理员可以读取订阅复制后缀');
      const { version, data } = readDocument(claudeGoogleCopyDomainPrefix + actor.id);
      return { version, copy1: data?.copy1 || '', copy2: data?.copy2 || '' };
    },
    saveClaudeGoogleCopySettings(body, actor) {
      if (!actor?.id || !['admin', 'super'].includes(actor.role))
        throw new LocalDataError(403, '只有管理员可以保存订阅复制后缀');
      const data = validateClaudeGoogleCopySettings(body);
      return writeTransaction(() => {
        const domain = claudeGoogleCopyDomainPrefix + actor.id;
        const current = readDocument(domain);
        if (body.version !== current.version)
          throw new LocalDataError(409, '复制后缀已变化，请刷新后重新核对');
        const version = current.version + 1;
        put.run(domain, version, encrypt(key, domain, version, JSON.stringify({ ...current.data, ...data })));
        log.run(new Date().toISOString(), domain, 'claude_google_copy_settings',
          auditSummary('保存谷歌订阅复制后缀', actor), version);
        return { version, ...data };
      });
    },
    mailboxDeliverySettings(actor) {
      return deliveryView(readDocument(claudeGoogleCopyDomainPrefix + actor.id));
    },
    saveMailboxDeliverySettings(body, actor) {
      if (!body || !deliveryKeys.every(key => body[key] === undefined || (typeof body[key] === 'string' && body[key].length <= 2000)))
        throw new LocalDataError(400, '复制后缀最多 2000 字');
      return writeTransaction(() => {
        const domain = claudeGoogleCopyDomainPrefix + actor.id, current = readDocument(domain);
        if (current.version !== body.version) throw new LocalDataError(409, '复制设置已更新，请重新读取');
        const version = current.version + 1;
        const delivery = Object.fromEntries(deliveryKeys.map(key => [
          key,
          (body[key] === undefined ? current.data?.delivery?.[key] || '' : body[key]).replace(/\r\n?/g, '\n')
        ]));
        const data = { ...current.data, delivery };
        put.run(domain, version, encrypt(key, domain, version, JSON.stringify(data)));
        log.run(new Date().toISOString(), domain, 'mailbox_delivery_settings', auditSummary('保存邮箱复制设置', actor), version);
        return deliveryView({ version, data });
      });
    },
    copyGoogleMailboxCredentials(body, actor) {
      const snapshot = readDocument('inventory');
      const asset = snapshot.data?.mailboxes?.find(row => row.id === body?.id && row.type === 'google' && !row.deleted);
      if (!asset || asset.version !== body.version) throw new LocalDataError(409, '谷歌邮箱资料已变化，请重新读取');
      const settings = this.mailboxDeliverySettings(actor);
      const fields = [asset.email, asset.password || '', asset.totp || ''];
      const text = fields.join('----') + (settings.googleCredentials.trim() ? '\n' + settings.googleCredentials : '');
      log.run(new Date().toISOString(), 'inventory', 'mailbox_delivery_credentials',
        auditSummary('复制谷歌邮箱账密', actor, asset.id), snapshot.version);
      return { text, missing: ['邮箱密码', '2FA 密钥'].filter((_, index) => !fields[index + 1]) };
    },
    inventorySnapshot(actor) {
      const snapshot = readDocument('inventory');
      const commerce = readDocument('commerce');
      const review = usageReviewRows(inspectInventoryUsage(snapshot.data, commerce.data));
      if (actor?.id && snapshot.data?.mailboxes?.some(row => row?.type === 'microsoft')) {
        log.run(new Date().toISOString(), 'inventory', 'inventory_microsoft_read',
          auditSummary('读取含微软邮箱的库存资料', actor), snapshot.version);
      }
      return { ...snapshot, ...(review.length && { usageReview: review }), commerceVersion: commerce.version,
        accountSummaries: inventoryAccountSummaries(snapshot.data, commerce.data, actor) };
    },
    businessList(domain, params, actor, owners) {
      if (domain === inventoryPageDomain) {
        const inventory = readDocument('inventory');
        const page = readInventoryPage(params, inventory, readDocument('commerce').data);
        if (params.type === 'google') {
          const pool = inventoryMailboxPool(mailboxPoolMetadata(readDocument(managedMailboxDomain)), inventory);
          const addresses = new Set(page.rows.map(row => String(row.email || '').trim().toLowerCase()).filter(Boolean));
          page.mailboxPool = { version: pool.version, inventoryVersion: inventory.version,
            items: pool.items.filter(row => addresses.has(row.email.trim().toLowerCase())).map(({ id, email, active, authFailed,
              authorizationPending, associationConflict, expiresAt }) =>
              ({ id, email, active, authFailed, authorizationPending, associationConflict, expiresAt })) };
          page.mailboxTotal = (inventory.data?.mailboxes || []).filter(row => row.type === 'google' && !row.deleted).length;
        }
        if (actor?.id && params.type === 'microsoft' && params.tab !== 'imports' && page.rows.length)
          log.run(new Date().toISOString(), 'inventory', 'inventory_microsoft_read',
            auditSummary('读取微软邮箱库存资料', actor), inventory.version);
        return page;
      }
      const managers = !actor || ['admin', 'super'].includes(actor.role);
      const accounting = managers || actor?.role === 'finance';
      const snapshot = commerceForActor(this, readDocument('commerce'), actor);
      const settings = accounting ? readDocument('settings').data : null;
      return readOrdersPage(params, {
        snapshot, managers, ...(managers && { cardNumberFor: orderCardNumberProjection(this) }),
        inventory: managers ? readDocument('inventory').data : undefined, owners: owners?.() || [],
        currency: settings?.costSettings?.currency === 'MYR' ? 'MYR' : 'CNY',
        expenseReceipts: accounting ? readDocument(orderExpenseDomain).data?.items || [] : [],
        appleLedger: accounting ? readDocument('appleBalance').data : undefined
      });
    },
    saveAccountLifecycle(body, actor) {
      return writeTransaction(() => {
        const inventory = readDocument('inventory');
        const commerce = readDocument('commerce');
        const command = body?.data;
        const existing = inventory.data?.accounts?.find(account => account.id === command?.assetId)
          ?.accountLifecycleEvents?.some(event => event.id === command?.commandId);
        if (!existing && (inventory.version !== body?.version || commerce.version !== body?.commerceVersion))
          throw new LocalDataError(409, '库存或客户订单已变化，请重新打开核对');
        const now = new Date();
        const result = changeAccountLifecycle(inventory.data, commerce.data, command, actor, now);
        if (result.changed) {
          const version = inventory.version + 1;
          put.run('inventory', version, encrypt(key, 'inventory', version, JSON.stringify(inventory.data)));
          log.run(now.toISOString(), 'inventory', 'inventory_account_lifecycle',
            auditSummary(command.action === 'release' ? '恢复账号可用库存' : '账号停止复用', actor, command.assetId), version);
        }
        return this.inventorySnapshot(actor);
      });
    },
    planAppleRelayIntake(input) {
      return planHistoricalIntake(input, readDocument('inventory'), readDocument('commerce'));
    },
    previewClaudeHistory(input) {
      return claudeHistoryPreview(planClaudeHistoryIntake(input, readDocument('inventory'), readDocument('commerce')));
    },
    claudeHistoricalSales() {
      return claudeHistoricalSales(readDocument('inventory'), readDocument('commerce'));
    },
    saveClaudeHistoricalSale(input, actor) {
      return writeTransaction(() => {
        const commerce = readDocument('commerce');
        const inventory = readDocument('inventory');
        const time = new Date();
        const { order, created } = recordClaudeHistoricalSale(input, inventory, commerce, actor,
          time, orderCostSnapshot(readDocument('settings').data?.costSettings), readDocument('order-sync').data?.orderSequenceFloor);
        const version = commerce.version + Number(created);
        if (created) {
          const label = '补录 Claude 历史销售';
          normalizePaymentEvidence(order, null, false);
          if (order.appleIdId) postManualApplePayment(order, commerce.data, inventory.data, actor, time.toISOString(), label);
          commerce.data.orders.unshift(order);
          (commerce.data.logs ||= []).unshift({
            id: 'commerce-log-' + randomUUID(), type: label, entityId: order.id, detail: order.orderNo,
            at: auditDate.format(time).slice(0, 16), actor: actor.name, actorId: actor.id
          });
          put.run('commerce', version, encrypt(key, 'commerce', version, JSON.stringify(commerce.data)));
          log.run(time.toISOString(), 'commerce', 'claude_historical_sale', auditSummary(label, actor, order.id), version);
        }
        return { orderId: order.id, orderNo: order.orderNo, created, version };
      });
    },
    saveClaudeHistory(input, actor) {
      return writeTransaction(() => {
        const current = readDocument('inventory');
        const time = new Date();
        const plan = planClaudeHistoryIntake(input, current, readDocument('commerce'), time.getTime());
        const inventory = current.data ? structuredClone(current.data) : Object.fromEntries(inventoryLists.map(key => [key, []]));
        const result = stageClaudeHistoryIntake(plan, input.inventoryVersion, inventory, actor, time);
        if (result.imported) {
          const error = checkRegistrationChanges(current.data, inventory, 'inventory_claude_history_import');
          if (error) throw new LocalDataError(409, error);
          const imported = new Set(inventory.accounts.filter(row => row.importId === result.batchId).map(row => row.id));
          const usage = inspectInventoryUsage(inventory, readDocument('commerce').data, time.getTime());
          applyInventoryUsage(new Map([...usage].filter(([, match]) => imported.has(match.evidence.accountId))),
            actor, time, inventory);
          const version = current.version + 1;
          put.run('inventory', version, encrypt(key, 'inventory', version, JSON.stringify(inventory)));
          log.run(time.toISOString(), 'inventory', 'inventory_claude_history_import',
            auditSummary('Claude 历史入库 ' + result.imported + ' 条', actor, result.batchId), version);
        }
        return { ...result, inventory: this.inventorySnapshot(actor) };
      });
    },
    saveAppleRelayPrimaries(rows, actor, aliases = [], registration) {
      const { version, data } = readDocument('inventory');
      const history = registration?.history;
      const commerce = history && readDocument('commerce');
      if (history) requireHistoricalIntake(history, { inventoryVersion: version, commerceVersion: commerce.version });
      const inventory = data ?? Object.fromEntries(inventoryLists.map((key) => [key, []]));
      const relay = inventory.appleRelay ??= { parents: [], imports: [], events: [] };
      const { parents } = relay;
      const time = new Date().toISOString();
      const batchId = registration?.batch ? `relay-import-${randomUUID()}` : '';
      const aliasAction = history ? 'inventory_relay_history_import' : registration && !registration.batch
        ? 'inventory_relay_alias_save' : 'inventory_relay_alias_import';
      if (registration && !parents.some((row) => row.id === registration.parentId &&
          (row.version || 1) === registration.parentVersion && row.status === 'ACTIVE' && !row.deleted)) {
        throw new LocalDataError(409, '主邮箱已更新，本系统尚未入库。刷新后可按相同内容重试');
      }
      for (const { expectedVersion, imported, sourceCreatedAt, ...row } of rows) {
        const index = parents.findIndex(({ id }) => id === row.id);
        const before = parents[index];
        if (
          (before ? (before.version || 1) : null) !== expectedVersion ||
          parents.some((other) => other.id !== row.id &&
            (String(other.email || '').trim().toLowerCase() === row.email || other.remotePrimaryId === row.remotePrimaryId))
        ) throw new LocalDataError(409, '主邮箱登记资料已变化');
        const saved = {
          ...before, ...row,
          version: (expectedVersion ?? 0) + 1,
          ...(before ? {} : imported
            ? { createdAt: typeof sourceCreatedAt === 'string' ? sourceCreatedAt : '' }
            : { createdAt: time, createdById: actor.id, createdBy: actor.name }),
          updatedAt: time, lastOperatedAt: time, lastOperatedById: actor.id, lastOperatedBy: actor.name
        };
        if (index === -1) parents.unshift(saved);
        else parents[index] = saved;
      }
      for (const { expectedVersion, sourceCreatedAt, ...row } of aliases) {
        const index = inventory.mailboxes.findIndex(({ id }) => id === row.id);
        const before = inventory.mailboxes[index];
        if ((before ? (before.version || 1) : null) !== expectedVersion ||
            inventory.mailboxes.some((other) => other.id !== row.id && other.type === 'relay' &&
              (String(other.email || '').trim().toLowerCase() === row.email || other.remoteAliasId === row.remoteAliasId)))
          throw new LocalDataError(409, '隐藏邮箱登记资料已变化');
        if (history && before?.remoteAliasId === row.remoteAliasId) continue;
        const saved = before
          ? { ...before, remoteAliasId: row.remoteAliasId }
          : {
              ...row, aliasId: row.id, type: 'relay', source: '原收件服务',
              relayStatus: 'ACTIVE', health: 'normal', status: '正常',
              inventoryState: 'available', used: false, inventoryHistory: [], usageLinks: [],
              createdAt: typeof sourceCreatedAt === 'string' ? sourceCreatedAt : '', importedAt: time
            };
        if (registration && !before) Object.assign(saved, {
          source: history ? '历史入库' : 'Apple 主邮箱登记', importId: batchId,
          createdAt: time, createdById: actor.id, createdBy: actor.name,
          inventoryHistory: [{
            id: `relay-asset-event-${randomUUID()}`, action: history ? '历史入库' : '登记隐藏邮箱', detail: row.parentMailboxId,
            actorId: actor.id, actor: actor.name, time
          }]
        });
        if (registration && before) Object.assign(saved, {
          codeResetIntervalDays: row.codeResetIntervalDays, queryExpiry: row.queryExpiry,
          inventoryHistory: [...(before.inventoryHistory || []), {
            id: `relay-asset-event-${randomUUID()}`, action: '接入收件服务', detail: row.parentMailboxId,
            actorId: actor.id, actor: actor.name, time
          }]
        });
        Object.assign(saved, {
          version: (expectedVersion ?? 0) + 1, lastOperatedAt: time,
          lastOperatedById: actor.id, lastOperatedBy: actor.name
        });
        if (index === -1) inventory.mailboxes.unshift(saved);
        else inventory.mailboxes[index] = saved;
      }
      if (batchId) {
        const imports = relay.imports ??= [];
        imports.unshift({
          id: batchId, type: 'relay', types: ['relay'], parentId: registration.parentId, time,
          actor: actor.name, actorId: actor.id, total: aliases.length, success: aliases.length,
          failed: 0, status: '已登记',
          results: aliases.map(({ id, email, notes }, index) => ({
            id: `row-${index + 1}`, line: index + 1, email, note: notes, error: '', assetId: id
          }))
        });
      }
      const staged = history && stageHistoricalIntake(history, inventory, commerce.data, actor, time);
      const writes = [{ domain: 'inventory', version, data: inventory, action: registration ? aliasAction : 'inventory_relay_parent_save' }];
      if (staged?.orders.length) writes.push({
        domain: 'commerce', version: commerce.version, data: commerce.data, action: '新增独立订单'
      });
      const saved = this.saveBatch(writes, { actor, [verifiedAppleRelayPrimaries]: [
          ...rows.map(({ id }) => ({ id, action: 'inventory_relay_parent_save' })),
          ...aliases.map(({ id }) => ({ id, action: aliasAction }))
        ], ...(staged && { [stagedRelayIntake]: { ...staged, commerceVersion: commerce.version },
          [verifiedOrderCards]: new Map() }) });
      if (!staged) return saved[0];
      return {
        inventory: saved[0], processed: history.pending.length, reused: history.rows.length - history.pending.length,
        accountsCreated: staged.accountsCreated, ordersCreated: staged.orders.length
      };
    },
    saveInventoryUsageCorrection(body, actor) {
      if (actor && !['admin', 'super'].includes(actor.role))
        throw new LocalDataError(403, '只有管理员可以更正库存使用关联');
      const operator = actor ?? localToolboxActor;
      const { assetId, linkIndex, reason } = body.data || {};
      if (!Number.isSafeInteger(body.version) || body.version < 0 ||
        typeof assetId !== 'string' || !assetId ||
        !Number.isSafeInteger(linkIndex) || linkIndex < 0 ||
        typeof reason !== 'string' || !reason.trim() || reason.trim().length > 300)
        throw new LocalDataError(400, '请填写有效的更正理由并重新核对原关联');
      return writeTransaction(() => {
        const snapshot = readDocument('inventory');
        if (!snapshot.data || snapshot.version !== body.version)
          throw new LocalDataError(409, '库存已变化，请重新打开详情后更正');
        const commerce = readDocument('commerce').data;
        const now = new Date();
        if (!correctInventoryUsage(snapshot.data, commerce, assetId, linkIndex, reason.trim(), operator, now))
          throw new LocalDataError(409, '该记录不是可更正的自动关联，或已经更正');
        const version = snapshot.version + 1;
        put.run('inventory', version, encrypt(key, 'inventory', version, JSON.stringify(snapshot.data)));
        log.run(now.toISOString(), 'inventory', 'inventory_usage_correction',
          auditSummary('更正库存使用关联', operator, assetId), version);
        const usageReview = usageReviewRows(inspectInventoryUsage(snapshot.data, commerce, now.getTime()));
        return { version, data: snapshot.data, usageReview,
          commerceVersion: readDocument('commerce').version,
          accountSummaries: inventoryAccountSummaries(snapshot.data, commerce, actor) };
      });
    },
    appendWebsiteVisit(event, time) {
      return writeTransaction(() => {
        const domain = websiteVisitDocument(event.host);
        const current = readDocument(domain);
        const rows = appendWebsiteVisit(current.data || [], event, time);
        if (rows) {
          const version = current.version + 1;
          put.run(domain, version, encrypt(key, domain, version, JSON.stringify(rows)));
        }
      });
    },
    searchWebsiteVisits(input, time) {
      return reportWebsiteVisits(readDocument(websiteVisitsDomain).data || [], input, time);
    },
    searchWebsiteUniqueIps(query, time) {
      return reportWebsiteUniqueIps(readDocument(websiteVisitDocument(query.site)).data || [], query, time);
    },
    revealWebsiteVisit(id, time, actor) {
      const snapshot = readDocument(websiteVisitsDomain);
      const result = getWebsiteVisitIp(snapshot.data || [], id, time);
      log.run(new Date(time).toISOString(), websiteVisitsDomain, 'website_visit_reveal',
        auditSummary('查看网站访问 IP', actor, id), snapshot.version);
      return result;
    },
    loadWebsiteVisitBackup() {
      const snapshot = readDocument(websiteVisitsDomain);
      return { version: snapshot.version, count: snapshot.data?.length ?? 0 };
    },
    loadManagedMailboxPool() {
      return mailboxPoolView(readDocument(managedMailboxDomain));
    },
    registrationMailboxChoices(id, isRegistrar) {
      const pool = readDocument(managedMailboxDomain);
      const item = mailboxPoolItems(pool).find(row => row.id === id);
      if (!item) throw new MailboxPoolError(404, '找不到邮箱池记录');
      const inventory = readDocument('inventory');
      const rows = (inventory.data?.mailboxes || []).filter(row => row.type !== 'relay' &&
        availableRegistrationMailbox(row) && isRegistrar(row.createdById) && row.email.toLowerCase() === item.email.toLowerCase());
      return {
        version: pool.version, inventoryVersion: inventory.version, selected: item.registrationAssetId || '',
        items: rows.map(row => ({ id: row.id, name: row.createdBy || '注册员', type: row.type }))
      };
    },
    assignRegistrationMailbox(body, actor, isRegistrar) {
      return writeTransaction(() => {
        const current = readDocument(managedMailboxDomain);
        const inventory = readDocument('inventory');
        if (body.version !== current.version || body.inventoryVersion !== inventory.version)
          throw new MailboxPoolError(409, '邮箱资料已更新，请重新打开授权操作');
        const items = mailboxPoolItems(current);
        const item = items.find(row => row.id === body.id);
        if (!item) throw new MailboxPoolError(404, '找不到邮箱池记录');
        const assigned = mailboxRegistrationAssignment(item, inventory.data?.mailboxes || [], body.assetId, isRegistrar);
        return commitMailboxWrite(current, body, { id: item.id, items: items.map(row => row === item ? assigned : row),
          defaultValidDays: current.data?.defaultValidDays ?? defaultMailboxValidDays }, actor);
      });
    },
    saveManagedMailboxPool(body, actor, microsoftRefreshToken) {
      return writeTransaction(() => {
        const current = readDocument(managedMailboxDomain);
        const plan = applyMailboxPoolWrite(current, body, Date.now(), microsoftRefreshToken);
        return commitMailboxWrite(current, body, plan, actor);
      });
    },
    async saveVerifiedManagedMailboxPool(body, actor, verify) {
      const before = readDocument(managedMailboxDomain);
      const plan = await prepareVerifiedMailboxWrite(before, body, verify);
      return writeTransaction(() => {
        const current = readDocument(managedMailboxDomain);
        if (current.version !== before.version) throw new MailboxPoolError(409, '邮箱池已更新，请重新读取');
        return commitMailboxWrite(current, body, plan, actor);
      });
    },
    rotateManagedMailboxDelivery(body, actor, operationId) {
      const operation = describeWriteOperation(operationId, actor, [managedMailboxDomain, 'delivery', body]);
      if (!operation) throw new MailboxPoolError(400, '重置操作编号无效，请重新打开页面');
      return writeTransaction(() => {
        const current = readDocument(managedMailboxDomain);
        const receipt = readDocument(operation.domain).data;
        if (checkWriteReceipt(receipt, operation)) {
          const view = mailboxPoolView(current);
          const item = receipt.issued && mailboxPoolItems(current).find(row => row.id === receipt.issued.id);
          const binding = item && view.items.find(row => row.id === item.id);
          const issuedCode = item?.queryCode && !mailboxRotationProblem(binding) && codeDigest(item.queryCode) === receipt.issued.digest
            ? item.queryCode : '';
          return { ...view, results: receipt.results, ...(issuedCode && { issuedCode }), replayed: true };
        }
        const plan = planMailboxRotations(current, readDocument('inventory'), body);
        const changed = plan.results.some(row => row.status === 'success');
        const version = changed ? current.version + 1 : current.version;
        const data = changed ? { items: plan.items, defaultValidDays: plan.validDays } : current.data;
        if (changed) {
          put.run(managedMailboxDomain, version, encrypt(key, managedMailboxDomain, version, JSON.stringify(data)));
          const at = new Date().toISOString();
          for (const { id, status } of plan.results) if (status === 'success')
            log.run(at, managedMailboxDomain, 'managed_mailbox_rotate', auditSummary('更换邮箱查询码', actor, id), version);
        }
        const result = { fingerprint: operation.fingerprint, domains: [managedMailboxDomain], results: plan.results,
          ...(plan.issued && { issued: { id: plan.issued.id, digest: codeDigest(plan.issued.queryCode) } }) };
        put.run(operation.domain, 1, encrypt(key, operation.domain, 1, JSON.stringify(result)));
        return { ...mailboxPoolView({ version, data }), results: plan.results,
          ...(plan.issued && { issuedCode: plan.issued.queryCode }) };
      });
    },
    managedMailboxDeliveryReceipt(actor, operationId) {
      const operation = describeWriteOperation(operationId, actor, []);
      if (!operation) throw new MailboxPoolError(400, '缺少要核对的操作编号');
      const receipt = readDocument(operation.domain).data;
      return receipt?.domains?.includes(managedMailboxDomain) && Array.isArray(receipt.results)
        ? { ...mailboxPoolView(readDocument(managedMailboxDomain)), status: 'saved', results: receipt.results }
        : { status: 'pending' };
    },
    copyManagedMailboxCode(id, actor) {
      const current = readDocument(managedMailboxDomain);
      const code = mailboxPoolItems(current).find((row) => row.id === id)?.queryCode;
      if (!code) throw new MailboxPoolError(404, '查询码无法读取，可重新生成');
      log.run(new Date().toISOString(), managedMailboxDomain, 'managed_mailbox_code_read',
        auditSummary('读取买家查询码', actor, id), current.version);
      return { code };
    },
    readManagedMailboxCodePage(page, actor) {
      return writeTransaction(() => {
        const result = mailboxPoolCodePage(readDocument(managedMailboxDomain), page);
        const at = new Date().toISOString();
        for (const { id, code } of result.items) {
          if (code) log.run(at, managedMailboxDomain, 'managed_mailbox_code_read',
            auditSummary('读取买家查询码', actor, id), result.version);
        }
        return result;
      });
    },
    markManagedMailboxAuthFailed(id, expectedVersion) {
      return writeTransaction(() => {
        const current = readDocument(managedMailboxDomain);
        if (current.version !== expectedVersion) return;
        const items = mailboxPoolItems(current);
        if (!items.some((row) => row.id === id && !row.authFailed)) return;
        const now = new Date().toISOString();
        const version = current.version + 1;
        const data = {
          defaultValidDays: current.data?.defaultValidDays ?? defaultMailboxValidDays,
          items: items.map((row) => row.id === id ? { ...row, authFailed: true, updatedAt: now } : row)
        };
        put.run(managedMailboxDomain, version, encrypt(key, managedMailboxDomain, version, JSON.stringify(data)));
        log.run(now, managedMailboxDomain, 'managed_mailbox_auth_failed', '收信服务拒绝邮箱授权', version);
      });
    },
    findManagedMailbox(code, clock) {
      return findMailboxQuery(readDocument(managedMailboxDomain), code, clock);
    },
    registrationMailbox(assetId, actor) {
      const asset = readDocument('inventory').data?.mailboxes?.find(row => row.id === assetId);
      return registrationMailboxSource(readDocument(managedMailboxDomain), asset, actor);
    },
    rotateMicrosoftRefreshToken(id, expectedVersion, refreshToken) {
      return writeTransaction(() => {
        const current = readDocument(managedMailboxDomain);
        if (current.version !== expectedVersion) return false;
        const items = mailboxPoolItems(current);
        if (!items.some((row) => row.id === id && row.provider === 'microsoft')) return false;
        const version = current.version + 1;
        const updated = { items: items.map((row) => row.id === id ? { ...row, refreshToken } : row),
          defaultValidDays: current.data?.defaultValidDays ?? defaultMailboxValidDays };
        put.run(managedMailboxDomain, version, encrypt(key, managedMailboxDomain, version, JSON.stringify(updated)));
        return true;
      });
    },
    recordManagedMailboxQuery(id) {
      log.run(new Date().toISOString(), managedMailboxDomain, 'managed_mailbox_query',
        JSON.stringify({ label: '邮箱查询成功', targetId: id }), 0);
    },
    loadSavedTotp(actor) {
      return savedTotpMetadata(readDocument(`${savedTotpDomain}:${actor.id}`));
    },
    revealSavedTotp(body, actor) {
      return revealSavedTotpSecret(body, actor, {
        readSnapshot: readDocument,
        recordView: (id, version) => log.run(new Date().toISOString(), savedTotpDomain, 'saved_totp_view',
          auditSummary('查看 2FA 密钥', actor, id), version)
      });
    },
    async saveSavedTotp(body, actor) {
      const command = await validateTotpWrite(body);
      const domain = `${savedTotpDomain}:${actor.id}`;
      return writeTransaction(() => {
        const now = new Date().toISOString();
        const current = readDocument(domain);
        const { id, items } = applyTotpWrite(current, command, now);
        const version = current.version + 1;
        put.run(domain, version, encrypt(key, domain, version, JSON.stringify(items)));
        const labels = { create: '新增 2FA 账号', update: '修改 2FA 账号', delete: '删除 2FA 账号' };
        log.run(now, savedTotpDomain, `saved_totp_${command.action}`,
          auditSummary(labels[command.action], actor, id), version);
        return savedTotpMetadata({ version, data: items });
      });
    },
    async useSavedTotp(id, actor) {
      const snapshot = readDocument(`${savedTotpDomain}:${actor.id}`);
      const result = await generateSavedCode(snapshot, id);
      if (readDocument(`${savedTotpDomain}:${actor.id}`).version !== snapshot.version)
        throw new SavedTotpError(409, '账号已更新，请重新获取验证码');
      log.run(new Date().toISOString(), savedTotpDomain, 'saved_totp_use',
        auditSummary('查看 2FA 验证码', actor, id), snapshot.version);
      return result;
    },
    async readSavedTotpCodePage(page, actor) {
      const domain = `${savedTotpDomain}:${actor.id}`;
      const result = await generateSavedCodePage(readDocument(domain), page);
      return writeTransaction(() => {
        if ((revision.get(domain)?.version ?? 0) !== result.version)
          throw new SavedTotpError(409, '账号列表已更新，请刷新列表');
        const at = new Date().toISOString();
        for (const { id, code } of result.items) {
          if (code) log.run(at, savedTotpDomain, 'saved_totp_use',
            auditSummary('查看 2FA 验证码', actor, id), result.version);
        }
        return result;
      });
    },
    loadToolbox(actor = localToolboxActor) {
      const { version, data } = readDocument(`toolbox:${actor.id}`);
      return { version, data: data ?? { shortcuts: [], phrases: [] } };
    },
    loadColumnPreferences(actor = localToolboxActor) {
      return readDocument(`${columnPreferencesDomain}:${actor.id}`).data ?? [];
    },
    saveColumnPreference(body, actor = localToolboxActor) {
      const { actorId, tableId, columnId, visible, reset } = body ?? {};
      if (!body || typeof body !== 'object' || Array.isArray(body) ||
          !validColumnPreferenceKey(actorId) || !validColumnPreferenceKey(tableId) ||
          (reset === true ? Object.keys(body).length !== 3 :
            Object.keys(body).length !== 4 || !validColumnPreferenceKey(columnId) || typeof visible !== 'boolean'))
        throw new LocalDataError(400, '列设置格式不正确');
      if (actorId !== actor.id)
        throw new LocalDataError(409, '登录账号已切换，请刷新页面后重新设置列');
      const domain = `${columnPreferencesDomain}:${actor.id}`;
      return writeTransaction(() => {
        const current = readDocument(domain);
        const tables = new Map(current.data ?? []);
        const previous = tables.get(tableId);
        const hidden = new Set(reset ? [] : previous);
        if (!reset) {
          if (visible) hidden.delete(columnId);
          else hidden.add(columnId);
        }
        const values = [...hidden];
        if (!isDeepStrictEqual(previous, values)) {
          tables.set(tableId, values);
          const payload = JSON.stringify([...tables]);
          if (Buffer.byteLength(payload) > columnPreferencesBytes)
            throw new LocalDataError(400, '个人列设置已超出保存容量');
          const version = current.version + 1;
          put.run(domain, version, encrypt(key, domain, version, payload));
        }
        return { tableId, hidden: values };
      });
    },
    saveToolbox(body, actor = localToolboxActor) {
      const data = checkToolbox(body);
      const domain = `toolbox:${actor.id}`;
      return writeTransaction(() => {
        const current = readDocument(domain);
        if (current.version !== body.version) {
          throw new LocalDataError(409, '个人工具箱已在其他页面更新，请刷新后重试');
        }
        const ids = new Set(data.phrases.map((row) => row.id));
        if (current.data?.phrases.some((row) => !ids.has(row.id))) {
          throw new LocalDataError(400, '已保存的话术只能软删除');
        }
        const previous = new Map((current.data?.phrases || []).map((row) => [row.id, row]));
        const now = new Date().toISOString();
        for (const row of data.phrases) {
          const before = previous.get(row.id);
          if (!before || row.title !== before.title || row.text !== before.text || row.deleted !== before.deleted)
            row.updatedAt = now;
          else if (before.updatedAt) row.updatedAt = before.updatedAt;
        }
        const version = current.version + 1;
        put.run(domain, version, encrypt(key, domain, version, JSON.stringify(data)));
        log.run(
          new Date().toISOString(),
          'toolbox',
          'toolbox_save',
          auditSummary('保存个人工具箱', actor),
          version
        );
        return { version, data };
      });
    },
    loadBitBrowserConnections(actor = localToolboxActor) {
      const { version, data } = readDocument(`${bitBrowserConnectionDomain}:${actor.id}`);
      const profiles = summarizeBitBrowserConnections(data ?? []);
      return { version, profiles, ...readBitBrowserDefault(bitBrowserConnectionDomain, actor, profiles) };
    },
    loadBitBrowserDefaults(actor) {
      return readDocument(`${bitBrowserDefaultsDomain}:${actor.id}`);
    },
    saveBitBrowserDefault(scope, body, actor) {
      if (!actor?.id) throw new LocalDataError(401, '请先登录');
      const field = bitBrowserDefaultKeys[scope];
      if (!Object.hasOwn(bitBrowserDefaultKeys, scope) || !body || Object.keys(body).length !== 1 ||
          !Object.hasOwn(body, 'defaultId') || (body.defaultId !== null && typeof body.defaultId !== 'string'))
        throw new LocalDataError(400, '默认选项无效');
      const { defaultId } = body;
      const domain = `${bitBrowserDefaultsDomain}:${actor.id}`;
      return writeTransaction(() => {
        const current = readDocument(domain);
        const { data: choices } = readDocument(`${scope}:${actor.id}`);
        if (defaultId !== null && !choices?.some(({ id }) => id === defaultId))
          throw new LocalDataError(404, '该选项不在你的资料中，请刷新后重试');
        if ((current.data?.[field] ?? null) === defaultId) return { defaultId };
        const version = current.version + 1;
        const data = { ...current.data, [field]: defaultId };
        put.run(domain, version, encrypt(key, domain, version, JSON.stringify(data)));
        log.run(new Date().toISOString(), bitBrowserDefaultsDomain, 'bitbrowser_default_save',
          auditSummary(field === 'connectionId' ? '修改个人默认比特账号' : '修改个人默认执行 IP', actor, defaultId),
          version);
        return { defaultId };
      });
    },
    useBitBrowserConnectionSecrets(body, actor) {
      const domain = `${bitBrowserConnectionDomain}:${actor.id}`;
      return readBitBrowserConnectionSecrets(readDocument(domain), body, (id, sealed) =>
        decrypt(key, `${domain}:static-proxy:${id}`, 1, Buffer.from(sealed, 'base64url'))
      );
    },
    saveBitBrowserConnection(body, actor = localToolboxActor) {
      const command = validateBitBrowserConnectionWrite(body);
      const domain = `${bitBrowserConnectionDomain}:${actor.id}`;
      return writeTransaction(() => {
        // Older versions expose extra profile fields in summaries, so proxy secrets must remain sealed there.
        const result = writeBitBrowserConnection(readDocument(domain), command, (id, credentials) =>
          encrypt(key, `${domain}:static-proxy:${id}`, 1, JSON.stringify(credentials)).toString('base64url')
        );
        const { version, profiles, savedId } = result;
        put.run(domain, version, encrypt(key, domain, version, JSON.stringify(profiles)));
        log.run(
          new Date().toISOString(),
          bitBrowserConnectionDomain,
          command.profile.id ? 'bitbrowser_connection_update' : 'bitbrowser_connection_create',
          auditSummary(command.profile.id ? '修改比特连接配置' : '保存比特连接配置', actor, savedId),
          version
        );
        return { version, profiles: summarizeBitBrowserConnections(profiles), savedId,
          ...readBitBrowserDefault(bitBrowserConnectionDomain, actor, profiles) };
      });
    },
    loadBitBrowserWindow(body, actor) {
      return { record: readWindowRecord(readDocument(`${bitBrowserWindowDomain}:${actor.id}`).data, body) };
    },
    saveBitBrowserWindow(body, actor) {
      const domain = `${bitBrowserWindowDomain}:${actor.id}`;
      return writeTransaction(() => {
        const current = readDocument(domain);
        const { record, rows } = writeWindowRecord(current.data, body);
        const version = current.version + 1;
        put.run(domain, version, encrypt(key, domain, version, JSON.stringify(rows)));
        log.run(new Date().toISOString(), bitBrowserWindowDomain, 'bitbrowser_window_save',
          auditSummary('保存比特原窗口关联', actor, record.sourceJobId), version);
        return { record };
      });
    },
    ...createManualBrowserRecords({ readDocument, putDocument, writeTransaction }),
    listManualRenewals(query, actor) {
      const { legacy, registry, version } = readRenewalRegistry(actor);
      return { version, ...listRenewalPage(manualRenewalRecords(legacy, registry), query) };
    },
    getManualRenewalRecord(id, actor) {
      const { legacy, registry } = readRenewalRegistry(actor);
      return requireRenewalRecord(manualRenewalRecords(legacy, registry), id);
    },
    resolveManualWorkspace(id, actor) {
      const record = this.getManualRenewalRecord(id, actor);
      return { key: manualDesktopWorkspaceKey({ operatorId: actor.id, accountId: record.id }) };
    },
    saveManualRenewalRecord(command, actor) {
      return writeTransaction(() => {
        const batch = readRenewalRegistry(actor);
        const rows = manualRenewalRecords(batch.legacy, batch.registry);
        const entry = editRenewalRecord(rows, batch.registry, command, new Date().toISOString());
        if (entry.unchanged) return { version: batch.version, record: requireRenewalRecord(rows, entry.id) };
        const result = writeRenewalRegistry(batch, entry);
        log.run(entry.updatedAt, 'manual-renewal-records', 'manual_renewal_save',
          auditSummary('人工登记账号续费状态和套餐', actor, entry.id), result.version);
        return result;
      });
    },
    markManualRenewalOpened(id, actor) {
      return writeTransaction(() => {
        const batch = readRenewalRegistry(actor);
        const row = requireRenewalRecord(manualRenewalRecords(batch.legacy, batch.registry), id);
        const entry = batch.registry.find(item => item.id === id) || { id: row.id, origin: 'legacy' };
        return writeRenewalRegistry(batch, { ...entry, lastOpenedAt: new Date().toISOString() });
      });
    },
    loadNativeWorkbenchAccounts(query, actor = localToolboxActor) {
      const { version, data } = readDocument(`${nativeWorkbenchDomain}:${actor.id}`);
      const items = queryWorkbenchAccounts(data ?? [], query, actor.id);
      return { version, items, total: (data ?? []).length };
    },
    saveNativeWorkbenchAccount(body, actor = localToolboxActor) {
      const domain = `${nativeWorkbenchDomain}:${actor.id}`;
      return writeTransaction(() => {
        const current = readDocument(domain);
        const { record, records } = upsertWorkbenchAccount(current.data ?? [], body);
        const version = current.version + 1;
        put.run(domain, version, encrypt(key, domain, version, JSON.stringify(records)));
        log.run(new Date().toISOString(), nativeWorkbenchDomain, 'native_workbench_save',
          auditSummary('保存代充账号资料', actor, record.id), version);
        return { version, record: { ...record, profileKey: operatorBrowserProfileKey('chatgpt', actor.id, record.id) } };
      });
    },
    updateNativeWorkbenchNote(body, actor = localToolboxActor) {
      const domain = `${nativeWorkbenchDomain}:${actor.id}`;
      return writeTransaction(() => {
        const current = readDocument(domain);
        const { record, records } = updateWorkbenchNote(current.data ?? [], body);
        const version = current.version + 1;
        put.run(domain, version, encrypt(key, domain, version, JSON.stringify(records)));
        log.run(new Date().toISOString(), nativeWorkbenchDomain, 'native_workbench_note',
          auditSummary('更新代充续费备注', actor, record.id), version);
        return { version, record: { ...record, profileKey: operatorBrowserProfileKey('chatgpt', actor.id, record.id) } };
      });
    },
    deleteNativeWorkbenchAccount(body, actor = localToolboxActor) {
      const domain = `${nativeWorkbenchDomain}:${actor.id}`;
      const result = writeTransaction(() => {
        const current = readDocument(domain);
        const { records } = removeWorkbenchAccount(current.data ?? [], body?.id);
        const version = current.version + 1;
        put.run(domain, version, encrypt(key, domain, version, JSON.stringify(records)));
        log.run(new Date().toISOString(), nativeWorkbenchDomain, 'native_workbench_delete',
          auditSummary('移除代充账号记录', actor, body?.id), version);
        return { version, ok: true };
      });
      closeNativeBrowser(operatorBrowserProfileKey('chatgpt', actor.id, body.id), actor.id);
      return result;
    },
    async launchNativeWorkbenchBrowser(body, actor = localToolboxActor) {
      const domain = `${nativeWorkbenchDomain}:${actor.id}`;
      const target = readDocument(domain).data?.find(row => row.id === body?.id);
      if (!target) throw new NativeWorkbenchError(404, '该账号记录不存在');
      const { launchRes, exitInfo, loginVerification } = await this._launchWorkbenchSession(target, {
        proxyRegion: body?.proxyRegion ?? target.proxyRegion ?? 'auto',
        proxyUrl: body?.proxyUrl || '',
        actor
      });
      try {
        writeTransaction(() => {
          const current = readDocument(domain);
          const latest = requireUnchangedWorkbenchLaunchTarget(current.data ?? [], target);
          const now = new Date().toISOString();
          const records = current.data.map(row => row === latest
            ? { ...latest, lastOpenedAt: launchRes.account.lastOpenedAt, updatedAt: now } : row);
          const version = current.version + 1;
          put.run(domain, version, encrypt(key, domain, version, JSON.stringify(records)));
          log.run(now, nativeWorkbenchDomain, 'native_browser_launch',
            auditSummary('拉起原生代充浏览器', actor, target.id), version);
        });
      } catch (error) {
        closeUncommittedWorkbenchLaunch(launchRes, actor.id);
        throw error;
      }
      return {
        ok: true,
        profileKey: launchRes.account.profileKey,
        account: launchRes.account,
        exitInfo,
        loginVerification,
        result: launchRes.result
      };
    },
    async _launchWorkbenchSession(target, { proxyRegion = 'auto', proxyUrl = '', actor = localToolboxActor } = {}) {
      let resolvedProxyUrl = '';
      let exitInfo = null;
      if (String(proxyRegion).toLowerCase() !== 'direct') {
        const proxyConfig = resolveWorkbenchProxy({
          proxyRegion,
          customProxyUrl: proxyUrl,
          savedProxyUrl: target.proxyUrl || ''
        });
        if (proxyConfig.proxyUrl) {
          resolvedProxyUrl = resolveProxySessionOnce(proxyConfig.proxyUrl);
          exitInfo = await verifyProxyExitCountry({
            proxyUrl: resolvedProxyUrl,
            expectedCountry: proxyConfig.expectedCountry
          });
          exitInfo = { ...exitInfo, region: proxyConfig.region, regionLabel: proxyConfig.regionLabel };
        }
      }
      const launchRes = await launchWorkbenchBrowser([target], target.id, {
        customProxyUrl: resolvedProxyUrl,
        ownerId: actor.id,
        windowSize: '1280,800',
        exitInfo,
        skipSessionRotation: Boolean(resolvedProxyUrl)
      });
      let loginVerification;
      try {
        loginVerification = await verifyOwnedWorkbenchLogin({
          profileKey: launchRes.account.profileKey,
          ownerId: actor.id,
          expectedPid: launchRes.result.pid,
          expectedEmail: launchRes.account.email
        });
      } catch (err) {
        if (err instanceof NativeBrowserError && err.status === 404) {
          throw new NativeWorkbenchError(409, '浏览器已关闭，请重新打开');
        }
        loginVerification = {
          status: 'error',
          loggedIn: false,
          message: err?.message || '登录核验失败'
        };
      }
      return { launchRes, exitInfo, loginVerification };
    },
    closeNativeWorkbenchBrowser(body, actor = localToolboxActor) {
      const domain = `${nativeWorkbenchDomain}:${actor.id}`;
      const current = readDocument(domain);
      const res = closeWorkbenchBrowser(current.data ?? [], body?.id, actor.id);
      log.run(new Date().toISOString(), nativeWorkbenchDomain, 'native_browser_close',
        auditSummary('关闭原生代充浏览器', actor, body?.id), current.version);
      return res;
    },
    async updateNativeWorkbenchJson(body, actor = localToolboxActor) {
      const domain = `${nativeWorkbenchDomain}:${actor.id}`;
      const id = body?.id;
      const sessionJson = body?.sessionJson;
      let original;
      let launchSession = null;
      if (body?.autoLaunch) {
        const before = readDocument(domain).data ?? [];
        const { record } = updateAccountSessionJson(before, id, sessionJson);
        original = before.find(row => row.id === id);
        launchSession = await this._launchWorkbenchSession(record, {
          proxyRegion: body.proxyRegion ?? record.proxyRegion ?? 'auto',
          proxyUrl: body.proxyUrl || '',
          actor
        });
      }

      let record;
      try {
        record = writeTransaction(() => {
          const current = readDocument(domain);
          const currentRecords = current.data ?? [];
          if (launchSession) requireUnchangedWorkbenchLaunchTarget(currentRecords, original, true);
          const updated = updateAccountSessionJson(currentRecords, id, sessionJson);
          if (launchSession) updated.record.lastOpenedAt = launchSession.launchRes.account.lastOpenedAt;
          const version = current.version + 1;
          put.run(domain, version, encrypt(key, domain, version, JSON.stringify(updated.records)));
          log.run(updated.record.updatedAt, nativeWorkbenchDomain, 'native_workbench_update_json',
            auditSummary('更换账号授权凭据' + (launchSession ? '并启动' : ''), actor, id), version);
          return { ...updated.record, profileKey: operatorBrowserProfileKey('chatgpt', actor.id, id) };
        });
      } catch (error) {
        closeUncommittedWorkbenchLaunch(launchSession?.launchRes, actor.id);
        throw error;
      }

      return {
        ok: true,
        record,
        launch: launchSession
          ? {
              ok: true,
              profileKey: launchSession.launchRes.account.profileKey,
              account: launchSession.launchRes.account,
              exitInfo: launchSession.exitInfo,
              loginVerification: launchSession.loginVerification
            }
          : null
      };
    },
    loadNativeWorkbenchPreferences(actor = localToolboxActor) {
      const { data } = readDocument(`${nativeWorkbenchDomain}:pref:${actor.id}`);
      return {
        defaultProxyRegion: data?.defaultProxyRegion || 'auto',
        availableRegions: [
          { code: 'PH', label: '菲律宾 (PH · 自动代充 IP 池)' },
          { code: 'EG', label: '埃及 (EG · 自动代充 IP 池)' }
        ]
      };
    },
    saveNativeWorkbenchPreferences(body, actor = localToolboxActor) {
      const domain = `${nativeWorkbenchDomain}:pref:${actor.id}`;
      return writeTransaction(() => {
        const current = readDocument(domain);
        const defaultProxyRegion = typeof body?.defaultProxyRegion === 'string' && body.defaultProxyRegion.trim()
          ? body.defaultProxyRegion.trim()
          : 'auto';
        const version = current.version + 1;
        const payload = { defaultProxyRegion, updatedAt: new Date().toISOString() };
        put.run(domain, version, encrypt(key, domain, version, JSON.stringify(payload)));
        log.run(new Date().toISOString(), nativeWorkbenchDomain, 'native_workbench_pref_save',
          auditSummary('保存代充个人专属默认IP', actor, defaultProxyRegion), version);
        return { version, defaultProxyRegion };
      });
    },
    loadBitBrowserProxies(actor) {
      const { version, data } = readDocument(`${bitBrowserProxyDomain}:${actor.id}`);
      const items = summarizeBitBrowserProxies(data ?? []);
      return { version, items, ...readBitBrowserDefault(bitBrowserProxyDomain, actor, items) };
    },
    loadBitBrowserProxiesWithLinks(actor) {
      const { version, data } = readDocument(`${bitBrowserProxyDomain}:${actor.id}`);
      const items = (data ?? []).map(item => {
        let endpoint = '';
        try {
          endpoint = new URL(item?.link || '').host;
        } catch {
          endpoint = '';
        }
        return { ...item, endpoint };
      });
      return { version, items };
    },
    recordBitBrowserProxyAccess(id, version, actor) {
      writeTransaction(() => {
        log.run(new Date().toISOString(), bitBrowserProxyDomain, 'bitbrowser_proxy_access',
          auditSummary('取用比特执行 IP', actor, id), version);
      });
    },
    useBitBrowserProxy(body, actor) {
      return writeTransaction(() => {
        const proxy = readBitBrowserProxy(readDocument(`${bitBrowserProxyDomain}:${actor.id}`), body);
        log.run(new Date().toISOString(), bitBrowserProxyDomain, 'bitbrowser_proxy_access',
          auditSummary('取用比特执行 IP', actor, proxy.id), body.version);
        return proxy;
      });
    },
    saveBitBrowserProxy(body, actor) {
      const domain = `${bitBrowserProxyDomain}:${actor.id}`;
      return writeTransaction(() => {
        const current = readDocument(domain);
        const previous = current.data?.find(item => item.id === body?.id);
        const { version, proxy } = validateBitBrowserProxyWrite(body, previous);
        if (version !== current.version) throw new BitBrowserConnectionError(409, 'IP 列表已更新，请核对最新资料，输入已保留');
        if (!previous && (current.data?.length ?? 0) >= 500) throw new BitBrowserConnectionError(400, '个人 IP 列表最多保存 500 条');
        const items = previous ? current.data.map(item => item.id === proxy.id ? proxy : item) : [...(current.data ?? []), proxy];
        put.run(domain, version + 1, encrypt(key, domain, version + 1, JSON.stringify(items)));
        log.run(new Date().toISOString(), bitBrowserProxyDomain, previous ? 'bitbrowser_proxy_update' : 'bitbrowser_proxy_create',
          auditSummary('保存比特执行 IP', actor, proxy.id), version + 1);
        return { version: version + 1, items: summarizeBitBrowserProxies(items), savedId: proxy.id,
          ...readBitBrowserDefault(bitBrowserProxyDomain, actor, items) };
      });
    },
    listBitBrowserAddresses(search, actor = localToolboxActor) {
      const { version, data } = readDocument(`${bitBrowserAddressDomain}:${actor.id}`);
      return { ...listBitBrowserAddresses(data ?? [], search), version };
    },
    loadBitBrowserAddressBackup(domain) {
      const prefix = `${bitBrowserAddressDomain}:`;
      const owner = domain.startsWith(prefix) ? domain.slice(prefix.length) : '';
      if (owner !== localToolboxActor.id && !isBitBrowserAddressId(owner)) {
        throw new LocalDataError(404, '地址资料文档编号无效');
      }
      const snapshot = readDocument(domain);
      if (!Array.isArray(snapshot.data)) throw new LocalDataError(404, '找不到地址资料文档');
      return snapshot;
    },
    saveBitBrowserAddresses(body, actor = localToolboxActor) {
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        throw new LocalDataError(400, '地址操作格式不正确');
      }
      const generating = Object.hasOwn(body, 'count');
      const deleting = Object.hasOwn(body, 'deleteUsed');
      const keys = generating ? ['count']
        : deleting ? ['deleteUsed', 'version'] : ['id', 'status', 'expectedStatus'];
      if (
        Object.keys(body).length !== keys.length ||
        !keys.every((key) => Object.hasOwn(body, key))
      ) {
        throw new LocalDataError(400, '地址操作格式不正确');
      }
      const domain = `${bitBrowserAddressDomain}:${actor.id}`;
      return writeTransaction(() => {
        const current = readDocument(domain);
        const previous = current.data ?? [];
        const now = new Date().toISOString();
        let write;
        let action;
        let label;
        if (generating) {
          write = generateBitBrowserAddresses(previous, body.count, now);
          action = 'bitbrowser_address_generate';
          label = `生成比特账单地址 ${write.result.count} 条`;
        } else if (deleting) {
          write = deleteUsedBitBrowserAddresses(previous, body, current.version);
          action = 'bitbrowser_address_delete_used';
          label = `删除已使用比特地址 ${write.result.deleted} 条`;
        } else {
          write = updateBitBrowserAddress(previous, body, now);
          action = 'bitbrowser_address_status';
          label = '标记比特地址已使用';
        }
        const { rows, result } = write;
        if (rows === previous) return result;
        let version = current.version;
        if (rows !== previous) {
          version++;
          put.run(domain, version, encrypt(key, domain, version, JSON.stringify(rows)));
        }
        log.run(
          now,
          bitBrowserAddressDomain,
          action,
          auditSummary(label, actor, result.id),
          version
        );
        return result;
      });
    },
    replayWrite,
    declineRenewalOrders(versions, orders, actor, at, operation) {
      return writeTransaction(() => {
        if (replayWrite(operation)) return;
        for (const [domain, expected] of Object.entries(versions)) {
          if ((revision.get(domain)?.version ?? 0) !== expected)
            throw new LocalDataError(409, '续费或订单资料已更新，请刷新后核对');
        }
        const commerce = readDocument('commerce'), next = commerce.version + 1;
        const decisions = orders.map(({ id, orderNo }) => ({
          id: 'commerce-log-' + randomUUID(), type: '拒续费', entityId: id, detail: orderNo || id, at,
          actor: actor.name, actorId: actor.id
        }));
        putDocument('commerce', next, { ...commerce.data, logs: [...decisions, ...(commerce.data.logs || [])] });
        for (const order of orders) {
          log.run(at, 'commerce', '拒续费', auditSummary('登记拒绝续费', actor, order.id, auditOrderNumber(order.orderNo)), next);
        }
        putDocument(operation.domain, 1, { fingerprint: operation.fingerprint, domains: ['commerce'] });
      });
    },
    saveRenewalQueue(version, commerceVersion, items, { action, actor, ids, operation, sourceVersions = {} }) {
      return writeTransaction(() => {
        const replay = replayWrite(operation, actor, { receiptResult: true });
        if (replay) return replay;
        const renewals = readDocument(renewalHandoffDomain), commerce = readDocument('commerce');
        const stale = renewals.version !== version || commerce.version !== commerceVersion ||
          Object.entries(sourceVersions).some(([domain, expected]) => readDocument(domain).version !== expected);
        const domains = [renewalHandoffDomain];
        if (stale) {
          const attempted = action === 'renewal_paid' && ids.length === 1 && items.find(row => row.id === ids[0]);
          const current = attempted && renewals.data?.items?.find(row => row.id === attempted.id);
          if (!current || current.status !== 'processing' || current.processingBy?.id !== actor.id ||
              attempted.version !== current.version + 1)
            throw new LocalDataError(409, '续费或订单资料已更新，请刷新后核对');
          if (!current.paymentReview) {
            const nextVersion = renewals.version + 1;
            const reviewed = { ...current, version: current.version + 1, paymentReview: true };
            const nextItems = renewals.data.items.map(row => row.id === current.id ? reviewed : row);
            putDocument(renewalHandoffDomain, nextVersion, { items: nextItems });
            log.run(new Date().toISOString(), renewalHandoffDomain, 'renewal_payment_review',
              auditSummary(renewalAuditLabels.renewal_payment_review, actor, current.id, auditOrderNumber(current.order?.number)),
              nextVersion);
          }
          const result = { paymentReview: true };
          putDocument(operation.domain, 1, { fingerprint: operation.fingerprint, domains, result });
          return result;
        }
        items = structuredClone(items);
        if (action === 'renewal_paid') {
          const paid = items.find(row => row.id === ids[0]);
          const previous = renewals.data?.items?.find(row => row.id === paid?.id);
          const source = commerce.data?.orders?.find(row => row.id === paid?.order?.id);
          if (ids.length !== 1 || !source || previous?.status !== 'processing' || paid.status !== 'paid' ||
              paid.version !== previous.version + 1 || paid.funding?.actor.id !== actor.id)
            throw new LocalDataError(409, '续费付款资料已变化，请刷新后核对');
          paid.paidSource = capturePaidRenewalSource(source);
          if (paid.funding.payment === '苹果内购' && paid.funding.appleIdId) {
            paid.funding.ledgerPosted = true;
            const ledger = readDocument('appleBalance');
            const payment = pendingRenewalPayments([paid])[0];
            const nextLedger = stageConfirmedRenewalDebit(ledger.data, payment, paid.funding.actor, paid.funding.at);
            const issue = checkAppleLedger(ledger.data, nextLedger, readDocument('inventory').data,
              renewalLedgerCommerce(commerce.data, items), renewalLedgerCommerce(commerce.data, renewals.data?.items));
            if (issue) throw new LocalDataError(409, issue);
            putDocument('appleBalance', ledger.version + 1, nextLedger);
            log.run(paid.funding.at, 'appleBalance', 'apple_order_charge',
              auditSummary('登记续费实付及余额扣款', actor, paid.id), ledger.version + 1);
            domains.push('appleBalance');
          }
        }
        const next = version + 1;
        putDocument(renewalHandoffDomain, next, { items });
        const byId = new Map(items.map(row => [row.id, row]));
        for (const id of ids) {
          const orderNo = byId.get(id)?.order?.number;
          log.run(new Date().toISOString(), renewalHandoffDomain, action,
            auditSummary(renewalAuditLabels[action], actor, id, auditOrderNumber(orderNo)), next);
        }
        putDocument(operation.domain, 1, { fingerprint: operation.fingerprint, domains });
      });
    },
    finishRenewal({ snapshot, commerce, sourceVersions, item, order, actor, operation, owners }) {
      const { version, data } = readDocument('appleBalance');
      const ledger = item.funding.ledgerPosted === true ? structuredClone(data)
        : stageConfirmedRenewalDebit(data, order, item.funding.actor, item.funding.at);
      const writes = [{ domain: 'commerce', version: commerce.version, action: '新增独立订单',
        data: { ...commerce.data, orders: [order, ...commerce.data.orders] } }];
      if (ledger) writes.push({ domain: 'appleBalance', version, action: 'apple_order_charge', data: ledger });
      const card = item.funding.card;
      const updated = this.saveBatch(writes, { actor, readOrderOwners: owners, operation,
        [verifiedOrderCards]: new Map(card ? [[card.id, card]] : []),
        [verifiedRenewalHandoff]: { version: snapshot.version, sourceVersions, item, id: order.id } });
      return updated.find(entry => entry.domain === 'commerce')?.data.orders.find(row => row.id === order.id)?.orderNo;
    },
    saveStaffOrder(write, actor, operation, savedId) {
      if (actor?.role !== 'employee' || write.domain !== 'commerce' || write.action !== '新增独立订单')
        throw new LocalDataError(403, '当前账号无权登记这类订单');
      return this.saveBatch([write], { actor, operation, requireRenewalHandoff: true,
        [verifiedOrderCards]: new Map(), [staffOrderReceipt]: savedId });
    },
    saveBatch(entries, {
      actor, verifyAutomaticSnapshot, readOrderOwners, operation, requireRenewalHandoff, [verifiedRelayClaimIds]: verifiedIds,
      [verifiedAppleRelayPrimaries]: primaryTargets, [verifiedOrderCards]: cards, [stagedRelayIntake]: relayIntake,
      [verifiedRenewalHandoff]: handoff, [singleRecordEdit]: recordEdit, [staffOrderReceipt]: savedStaffOrderId
    } = {}) {
      const staffOrderResult = savedStaffOrderId && { savedId: savedStaffOrderId };
      // Preserve the caller's retry snapshot when normalizing transient input.
      let writes = recordEdit ? [] : checkWrites(entries).map(write => (write.domain === 'commerce' &&
        (write.action === orderCustomerCreateAction ||
          write.data.tenants.some(row => Object.hasOwn(row, 'initialCards')) ||
          write.data.orders.some(row => Object.hasOwn(row, 'tenantCardNumber') || Object.hasOwn(row, 'customerMatchReview')))) ||
        (write.domain === 'inventory' && write.data.mailboxes.some(row => Object.hasOwn(row, 'appleOpeningBalance'))) ||
        (write.domain === 'appleBalance' && write.action === 'apple_topup')
        ? { ...write, data: structuredClone(write.data) } : write);
      return writeTransaction(() => {
        const replay = replayWrite(operation, actor, { receiptResult: Boolean(staffOrderResult) });
        if (replay) return replay;
        if (recordEdit) {
          const { domain, action, version, edit } = recordEdit;
          const latest = readDocument(domain);
          if (version > latest.version) throw new LocalDataError(409, '资料版本已变化，请重新读取');
          writes = checkWrites([mergeRecordEdit(domain, action, edit, latest, actor,
            domain === 'commerce' ? readDocument('appleBalance').data : undefined)]);
          if (domain === 'inventory') requireVerifiedRelayClaimIds(checkedRelayClaims(latest.data, writes[0], actor), []);
        }
        const renewals = handoff && readDocument(renewalHandoffDomain);
        if (handoff && (renewals.version !== handoff.version ||
            Object.entries(handoff.sourceVersions).some(([domain, expected]) => readDocument(domain).version !== expected)))
          throw new LocalDataError(409, '续费、库存或订阅资料已更新，请刷新后核对');
        if (writes.some(write => write.recordChange)) {
          if (writes.length !== 1) throw new WriteOperationError(400, '关联业务必须按整个批次核对版本');
          writes = writes.map(write => mergeContactWrite(write, readDocument(write.domain)));
        }
        if (relayIntake && (get.get('commerce')?.version ?? 0) !== relayIntake.commerceVersion)
          throw new LocalDataError(409, '订单或客户资料已变化，请重新预检');
        for (const { domain, version } of writes) {
          if ((get.get(domain)?.version ?? 0) !== version) {
            throw new LocalDataError(
              409,
              `${domainLabels[domain]}资料已在其他页面更新，请刷新后重试`
            );
          }
        }
        const current = (domain) => readDocument(domain).data;
        const settings = writes.find(({ domain }) => domain === 'settings');
        if (settings) {
          const savedSettings = current('settings');
          settings.data = retainSettingsForWrite(settings.data, savedSettings);
          if (actor?.role === 'admin' && (['mailbox_category_save', 'mailbox_category_reorder'].includes(settings.action) ||
              protectedSettingsChanged(settings.data, savedSettings)))
            throw new LocalDataError(403, '只有超级管理员可以修改邮箱分类或代付国家设置');
        }
        const incoming = new Map(writes.map(({ domain, data }) => [domain, data]));
        const checksStock = incoming.has('inventory') || incoming.has('commerce');
        const priorInventory = checksStock ? current('inventory') : null;
        const priorCommerce = checksStock ? current('commerce') : null;
        let inventory = incoming.get('inventory') ?? priorInventory;
        const commerce = incoming.get('commerce') ?? priorCommerce;
        if (writes.some(write => write.domain === 'commerce' && write.action === '拒续费')) {
          const queued = new Set((current(renewalHandoffDomain)?.items || [])
            .filter(item => !['returned', 'withdrawn'].includes(item.status)).map(item => item.order.id));
          const previous = new Set((priorCommerce?.logs || []).map(entry => entry.id));
          if ((commerce.logs || []).some(entry => entry.type === '拒续费' && !previous.has(entry.id) && queued.has(entry.entityId)))
            throw new LocalDataError(409, '原订单已进入续费办理，请核对办理记录');
        }
        const inventoryWrite = writes.find(({ domain }) => domain === 'inventory');
        const tenantCardDocument = incoming.has('commerce') ? readDocument('tenant-cards') : null;
        const existingTenantCards = tenantCardDocument?.data?.items || [];
        const stagedTenantCards = [...existingTenantCards];
        let initialTenantCards, tenantCardArchive;
        const priorUsage = checksStock ? inspectInventoryUsage(priorInventory, priorCommerce) : null;
        const returnedBatches = new Set();
        let isolatedHistoricalOrderCorrection = false;
        if (inventoryWrite) {
          const write = inventoryWrite;
          if (write.action === 'inventory_reconcile_usage') {
            if (!priorInventory || writes.length !== 1)
              throw new LocalDataError(409, '请单独核对当前库存使用关联');
            inventory = write.data = structuredClone(priorInventory);
          }
          const ids = checkedRelayClaims(priorInventory, write, actor);
          requireVerifiedRelayClaimIds(ids, verifiedIds);
          const relayParents = inventory.appleRelay?.parents ?? [];
          const existingParents = priorInventory?.appleRelay?.parents ?? [];
          const links = (rows) => new Map(rows.filter((row) => row.remotePrimaryId)
            .map(({ id, remotePrimaryId, email }) => [id, { remotePrimaryId, email }]));
          const aliasLinks = (rows) => new Map(rows.filter((row) => row.remoteAliasId)
            .map(({ id, remoteAliasId, email, parentMailboxId, type }) =>
              [id, { remoteAliasId, email, parentMailboxId, type }]));
          if (relayParents.some((row) => Object.hasOwn(row, 'appPassword')) ||
              (!primaryTargets && (!isDeepStrictEqual(links(relayParents), links(existingParents)) ||
                !isDeepStrictEqual(aliasLinks(inventory.mailboxes), aliasLinks(priorInventory?.mailboxes ?? []))))) {
            throw new LocalDataError(409, '请通过主邮箱授权入口修改收件连接');
          }
          const entryError = checkInventoryEntryFields(priorInventory, inventory, write.action);
          if (entryError) throw new LocalDataError(400, entryError);
          const personalEntryError = preparePersonalInventory(priorInventory, inventory, write.action, actor, new Date(), priorUsage);
          if (personalEntryError) throw new LocalDataError(409, personalEntryError);
          const platformError = prepareMailboxPlatformMarks(priorInventory, inventory, write.action, actor);
          if (platformError) throw new LocalDataError(409, platformError);
          const attributionError = attributeInventory(priorInventory, inventory, actor, write.action);
          if (attributionError) throw new LocalDataError(409, attributionError);
          defaultInventoryRegistrationTimes(priorInventory, inventory);
          const historyError = checkInventoryHistory(priorInventory, inventory) ||
            checkAppleIdHealthChanges(priorInventory, inventory, write.action, actor);
          if (historyError) throw new LocalDataError(409, historyError);
          const archiveIssue = checkInventoryArchiveChanges(priorInventory, inventory, id => readDocument(archiveDomain(id)).data?.asset);
          if (archiveIssue) throw new LocalDataError(409, archiveIssue);
          const registrationError = checkRegistrationChanges(priorInventory, inventory, write.action, actor);
          if (registrationError) throw new LocalDataError(409, registrationError);
          const existingUsage = incoming.has('commerce')
            ? inspectInventoryUsage(priorInventory, commerce) : new Map(priorUsage);
          if (priorInventory && write.action === 'inventory_return') {
            const currentEvidence = { ...priorInventory, accounts: inventory.accounts,
              registrationRecords: inventory.registrationRecords };
            for (const [id, match] of inspectInventoryUsage(currentEvidence, commerce))
              existingUsage.set(id, match);
          }
          const nextAssets = new Map([...inventory.mailboxes, ...inventory.accounts].map((row) => [row?.id, row]));
          for (const { asset, claim } of existingUsage.values()) {
            const next = nextAssets.get(asset.id);
            const nextState = next?.inventoryState || (next?.used ? 'used' : 'available');
            if (!next || next.email !== asset.email || next.type !== asset.type ||
              (asset.inventoryState === 'claimed' &&
                (next.claimId !== asset.claimId || nextState === 'available')) ||
              (asset.inventoryState !== 'claimed' && nextState === 'claimed') ||
              (claim && write.action === 'inventory_order_sale' && nextState === 'used' &&
                priorUsage.has(asset.id))) {
              throw new LocalDataError(409, '存在账号、订单或待核对的使用关联，请刷新后重新核对库存');
            }
          }
          if (write.action === 'inventory_return') {
            const pending = new Set((priorInventory?.batches || []).flatMap((batch) =>
              (batch?.items || []).filter((item) => item?.status === 'pending').map((item) => item.id)
            ));
            for (const batch of inventory.batches || []) {
              if ((batch?.items || []).some((item) =>
                pending.has(item?.id) && ['returned', 'abnormal'].includes(item.status)))
                returnedBatches.add(batch.id);
            }
          }
        }
        const completedCustomerOrders = new Set();
        if (incoming.has('commerce')) {
          if (!('renewalWarningHours' in commerce) && priorCommerce?.renewalWarningHours !== undefined)
            commerce.renewalWarningHours = priorCommerce.renewalWarningHours;
          if ('renewalWarningHours' in commerce) delete commerce.renewalWarningDays;
          else if (!('renewalWarningDays' in commerce) && priorCommerce?.renewalWarningDays !== undefined)
            commerce.renewalWarningDays = priorCommerce.renewalWarningDays;
          const { action } = writes.find((write) => write.domain === 'commerce');
          if (actor?.id) {
            if (isOrderReversalAction(action)) requireRecoveryManager(actor);
            const reversalIssue = checkOrderReversal(priorCommerce, commerce, action,
              () => current(renewalHandoffDomain)?.items, actor, new Date());
            if (reversalIssue) throw new LocalDataError(409, reversalIssue);
          }
          const subscriptions = current(subscriptionDomain);
          const checkedAt = Date.now();
          if (action === '新增资料' || action === '修改资料')
            prepareCustomerContactWrites(commerce.customers, priorCommerce?.customers);
          const inlineOrder = applyInlineOrderCustomer(priorCommerce, commerce, action, actor, checkedAt);
          if (!inlineOrder && action === orderCustomerCreateAction)
            prepareOrderCustomerWrite(priorCommerce, commerce, actor, checkedAt);
          const legacyOpening = action === tenantRenewalHandledAction
            ? new Set(legacyOpeningOrderIds(priorCommerce?.orders, subscriptions)) : undefined;
          try { prepareTenantRenewalWrite(priorCommerce, commerce, action, actor, new Date(checkedAt), legacyOpening); }
          catch (error) { throw new LocalDataError(error.status || 400, error.message); }
          checkCustomerTagAssignments(
            priorCommerce, commerce, (incoming.get('settings') ?? current('settings'))?.customerTags
          );
          const renewalError = checkInventoryRenewals(priorCommerce, commerce, inventory, {
            action, actor, priorInventory, completedCustomerOrders
          });
          if (renewalError) throw new LocalDataError(409, renewalError);
          if (actor) attributeCommerce(commerce, priorCommerce, actor, readOrderOwners, subscriptions, inventory);
          else checkTenantWrites(commerce.tenants, priorCommerce?.tenants);
          if (action === historicalFeeAction && (writes.length !== 1 || !actor?.id ||
              !['admin', 'super'].includes(actor.role)))
            throw new LocalDataError(403, '历史费率更正须由管理员单独核对');
          const oldOrders = priorCommerce?.orders || [];
          const oldRentBatches = new Set((priorCommerce?.rentBatches || []).map(row => row.id));
          if (actor && (action === '建立租金发放批次' || commerce.rentBatches.some(row => !oldRentBatches.has(row.id))))
            throw new LocalDataError(403, '请从续费管理提交给财务');
          for (const row of commerce.orders) {
            if (typeof row.tenantCardNumber === 'string' && !row.tenantCardNumber.trim()) delete row.tenantCardNumber;
          }
          tenantCardArchive = stagedTenantCards.length || commerce.tenants.some(row => row.initialCards?.length) ||
            commerce.orders.some(row => Object.hasOwn(row, 'tenantCardNumber')) ? current(orderCardArchiveDocument) : null;
          try {
            initialTenantCards = stageInitialTenantCards(priorCommerce, commerce, stagedTenantCards, undefined, tenantCardArchive);
            stagedTenantCards.push(...initialTenantCards.additions);
          } catch (error) {
            if (error instanceof TenantCardError) throw error;
            throw new LocalDataError(400, error.message);
          }
          const priorById = new Map(oldOrders.map((row) => [row.id, row]));
          const nextById = new Map(commerce.orders.map((row) => [row.id, row]));
          const cardBackfillRequests = commerce.orders.filter(row => Object.hasOwn(row, 'cardBackfillConfirmed'));
          const changedOrderCount = commerce.orders.filter(row => !isDeepStrictEqual(row, priorById.get(row.id))).length +
            oldOrders.filter(row => !nextById.has(row.id)).length + Number(nextById.size !== commerce.orders.length);
          if (cardBackfillRequests.length && (writes.length !== 1 || cardBackfillRequests.length !== 1 ||
              [...new Set([...Object.keys(priorCommerce || {}), ...Object.keys(commerce)])].some(key =>
                !['orders', 'logs'].includes(key) && !isDeepStrictEqual(priorCommerce?.[key], commerce[key]))))
            throw new LocalDataError(409, '原付款卡补录须单独进行，请保留其他资料');
          if (cardBackfillRequests.length && (!actor?.id || !['admin', 'super'].includes(actor.role)))
            throw new LocalDataError(403, '原付款卡补录须由管理员核对');
          if (!cards && cardBackfillRequests.length)
            throw new LocalDataError(503, '暂时无法核对原付款卡，请稍后重试');
          let verifiedCardBackfillId;
          let cardTypes;
          const legacyOpened = legacyOpeningOrderIds(oldOrders, current(subscriptionDomain));
          // A note-only edit has no payment, identity or subscription changes to normalize.
          const ordersToValidate = recordEdit ? [] : commerce.orders;
          for (const row of ordersToValidate) {
            const prior = priorById.get(row.id);
            if (prior && isDeepStrictEqual(row, prior)) continue;
            if (Object.hasOwn(row, 'tenantCardNumber')) {
              if (!cards || !['admin', 'super'].includes(actor?.role))
                throw new LocalDataError(403, '只有管理员可以登记订单租户银行卡');
              stageOrderTenantCard(row, stagedTenantCards, commerce, priorCommerce, tenantCardArchive);
            }
            const terminationError = checkSubscriptionTermination(row, prior, action, checkedAt, !cards);
            if (terminationError) throw new LocalDataError(409, terminationError);
            const manualCreate = !prior && row.source === '管理员手工' &&
              (inlineOrder === row.id || action === orderCustomerCreateAction || (cards && action === '新增独立订单'));
            if (manualCreate) {
              if (row.draft || row.cancelled || ['draft', 'failed', '草稿', '失败'].includes(row.status) ||
                  !positiveOrderAmount(row.paidAmount) || !validMoney(row.saleAmount) ||
                  !validCurrencyCode(row.paidCurrency) || !validCurrencyCode(row.saleCurrency))
                throw new LocalDataError(400, '请填写本单实际代付、客户实收及币种');
              if (!orderSaleCurrencyAllowed(incoming.get('settings') ?? current('settings'), row.product, row.saleCurrency))
                throw new LocalDataError(400, '实收币种已变化，请刷新并选择当前产品可用的币种');
              if (!(subscriptionTime(row.expiry) > subscriptionTime(row.start)))
                throw new LocalDataError(400, '请填写有效的订阅起止时间');
              if (!commerce.customers.some(customer => customer.id === row.customerId && customer.active !== false))
                throw new LocalDataError(400, '请选择订单客户');
              row.paidConfirmed = true;
              row.receiptConfirmed = true;
              row.entitlementStatus = 'active';
              if (row.payment === '苹果内购' && !row.appleIdId && row.paidCurrency === 'USD') row.externalApplePayment = true;
              else delete row.externalApplePayment;
              if (requireRenewalHandoff && !handoff) {
                const sourceId = directRenewalSource(oldOrders, row, new Set(legacyOpened));
                if (sourceId) {
                  const items = (current(renewalHandoffDomain)?.items || []).filter(item =>
                    item.order?.id === sourceId && ['pending', 'processing', 'paid'].includes(item.status));
                  if (items.length) throw new LocalDataError(409, '原单已有进行中的续费，请在已有记录上继续办理');
                  if (row.businessType !== '续费') throw new LocalDataError(409, existingSubscriptionRenewalMessage);
                  row.previousOrderId = sourceId;
                  row.renewalSourceVersion ??= priorById.get(sourceId)?.version ?? 0;
                }
              }
              const renewalIssue = checkManualRenewalLink(row, priorById, nextById, checkedAt, legacyOpened);
              if (renewalIssue) throw new LocalDataError(409, renewalIssue);
              if (!handoff && row.businessType === '续费') {
                const openingIssue = completedInventoryRenewalIssue(row, priorInventory, checkedAt,
                  priorById.get(row.previousOrderId)?.start);
                if (openingIssue) throw new LocalDataError(409, openingIssue);
              }
            } else if (cards && !personalProduct(row.product) && row.source !== '线上代充' && prior?.source !== '线上代充') {
              retainOrderField(row, prior, 'entitlementStatus');
            }
            if (!manualCreate && cards) {
              const manualPaymentEntry = action === '更正订单' && manualBusinessOrder(prior) && !prior.paidConfirmed &&
                !prior.taskId && row.paidConfirmed && row.payment === '苹果内购' && !row.appleIdId &&
                row.paidCurrency === 'USD' && positiveOrderAmount(row.paidAmount);
              if (manualPaymentEntry) row.externalApplePayment = true;
              else retainOrderField(row, prior, 'externalApplePayment');
            }
            if (cards || action === manualOrderDetailsAction) {
              retainOrderField(row, prior, 'subscriptionAnchor');
              const hadIdentity = prior && (validOrderEmail(prior.email) || validOrderXHandle(prior.xHandle));
              if (prior && !hadIdentity && !prior.subscriptionAnchor &&
                  (validOrderEmail(row.email) || validOrderXHandle(row.xHandle))) {
                row.subscriptionAnchor = subscriptionChainRoot(prior, priorById).id;
              }
            }
            if (cards && prior && action !== '补偿撤回更正') {
              if (orderFieldChanged(row, prior, 'paidAmount', 'paidCurrency') &&
                  (!positiveOrderAmount(row.paidAmount) || !validCurrencyCode(row.paidCurrency)))
                throw new LocalDataError(400, '请填写有效的实际代付及币种');
              if (orderFieldChanged(row, prior, 'saleAmount', 'saleCurrency') &&
                  (!validMoney(row.saleAmount) || !validCurrencyCode(row.saleCurrency)))
                throw new LocalDataError(400, '请填写有效的客户实收及币种');
              if (action === '更正订单' && orderFieldChanged(row, prior, 'start', 'expiry') &&
                  (['start', 'expiry'].some(field => orderFieldChanged(row, prior, field) &&
                    !Number.isFinite(subscriptionTime(row[field]))) ||
                   (row.start && row.expiry && !(subscriptionTime(row.expiry) > subscriptionTime(row.start)))))
                throw new LocalDataError(400, '请填写有效的订阅起止时间');
            }
            if (cards && prior) {
              const issue = checkOrderFinancialRevision(prior, row, action);
              if (issue) throw new LocalDataError(409, issue);
            }
            if (personalProduct(row.product) || personalProduct(prior?.product)) {
              if (prior && prior.product !== row.product) throw new LocalDataError(409, '原订单产品不可更换');
              const issue = personalOrderError(row, prior, commerce.orders, commerce.customers);
              if (issue) throw new LocalDataError(400, issue);
              if (!prior) {
                const entryIssue = checkNewOrder(row);
                if (entryIssue) throw new LocalDataError(400, entryIssue);
              }
            }
            const lastCorrection = prior?.corrections?.at(-1);
            const restorePrior = action === '补偿撤回更正' && lastCorrection?.versionAfter === prior?.version
              ? lastCorrection?.previous : undefined;
            const historicalKycCorrection = isDeadAccountCorrection(prior, row, inventory, action);
            if (historicalKycCorrection && restorePrior) {
              for (const field of ['kyc', 'verifier', 'verifierPhone', 'claudeVerifierId'])
                retainOrderField(row, restorePrior, field);
            }
            // HTTP writes always supply the verified card map. Internal imports may contain historical Pro rows.
            const compatibility = { allowLegacyCreate: !cards && !prior };
            const checkCard = action !== '更正订单' || orderFieldChanged(row, prior, 'payment', 'proMaterialMode', 'proCardNumber',
              'proCardSerial', 'cardId', 'tenantId', 'phone');
            const materialError = (checkCard && normalizeClaudeProMaterials(row, restorePrior || prior, compatibility)) ||
              normalizeClaudeCertification(row, restorePrior || prior, commerce.tenants, {
                ...compatibility, allowHistoricalCorrection: action === '更正订单' && historicalKycCorrection
              });
            if (materialError) throw new LocalDataError(400, materialError);
            if (hasBankPayment(prior) && row.payment !== prior.payment)
              throw new LocalDataError(409, '已确认银行卡付款的原订单不可更换支付方式');
            if (cardTypes === undefined) cardTypes = current(cardTypeDocument);
            if (action === historicalFeeAction || row.cardBackfillConfirmed === true) {
              retainOrderField(row, prior, 'cardTypeId');
              retainOrderField(row, prior, 'cardTypeName');
            } else normalizeOrderCardType(row, prior, restorePrior, action, cardTypes);
            const historyError = checkClaudeProMaterialHistory(row, prior, action) ||
              checkClaudeProRenewalSource(row, prior, priorById, nextById, compatibility);
            if (historyError) throw new LocalDataError(409, historyError);
          }
          if (cards) {
            const nextIds = new Set(commerce.orders.map(({ id }) => id));
            if (oldOrders.some((row) => row.source === '线上代充' && !nextIds.has(row.id)))
              throw new LocalDataError(409, '请使用既有业务撤单流程处理代充订单');
            const seen = [...oldOrders];
            const settledThisWrite = [];
            const tenantCards = stagedTenantCards;
            const freezes = current(cardFreezeDocument);
            for (const row of ordersToValidate) {
              const prior = priorById.get(row.id);
              if (prior && isDeepStrictEqual(row, prior)) continue;
              const automatic = prior?.source === '线上代充';
              if ((!automatic && row.source === '线上代充') || (row.taskId ?? '') !== (prior?.taskId ?? '') ||
                  (automatic && rechargeEvidenceFields.filter(field =>
                    !['更正订单', '补偿撤回更正'].includes(action) || !['cardId', 'paymentId'].includes(field)).some((field) =>
                    !isDeepStrictEqual(prior[field] ?? '', row[field] ?? ''))))
                throw new LocalDataError(409, '线上代充来源只能由服务端登记');
              if (prior) {
                for (const field of ['orderNo', 'createdAt', 'cardUsedAt', 'issueFeeSnapshot',
                  ...(action === historicalFeeAction ? [] : ['costSettings'])])
                  retainOrderField(row, prior, field);
                if (automatic) {
                  if (row.customerId === prior.customerId) retainOrderField(row, prior, 'customerSource');
                  else {
                    const source = commerce.customers.find((customer) => customer.id === row.customerId)?.source;
                    if (source) row.customerSource = source;
                    else delete row.customerSource;
                  }
                }
                if (prior.product && row.product !== prior.product)
                  throw new LocalDataError(409, '原订单产品不可更换');
              }
              if (!prior) {
                if (!row.product || !['银行卡', '苹果内购', '外部采购'].includes(row.payment))
                  throw new LocalDataError(400, '请填写订单产品和付款方式');
                const error = checkNewOrder(row);
                if (error) throw new LocalDataError(400, error);
                row.orderNo = nextOrderNo(seen, readDocument('order-sync').data?.orderSequenceFloor);
                row.costSettings = orderCostSnapshot(current('settings')?.costSettings);
                delete row.issueFeeSnapshot;
                delete row.cardUsedAt;
                seen.push(row);
                for (const movement of incoming.get('appleBalance')?.movements || [])
                  if (movement.orderId === row.id) movement.orderNo = row.orderNo;
              }
              const recordsNewUse = row.payment === '银行卡' && !hasBankPayment(prior) &&
                (!prior || row.paidConfirmed || needsOrderCardCheck(row, prior) || row.proCardNumber !== prior.proCardNumber);
              const renewal = (!prior || recordsNewUse) ? bankRenewalSource(row, oldOrders) : undefined;
              if (!prior && row.businessType === '续费' && !personalProduct(row.product) && row.renewalSourceVersion === undefined) {
                if (renewal) row.previousOrderId = renewal.id;
                else delete row.previousOrderId;
              } else if (prior && !personalProduct(row.product)) retainOrderField(row, prior, 'previousOrderId');
              if (recordsNewUse && row.cardBackfillConfirmed !== true) {
                const selected = cards.get(row.cardId) || tenantCards.find(card => card.id === row.cardId);
                const number = selected?.number || row.proCardNumber;
                const fingerprint = this.orderCardFingerprint(number);
                if (frozenOrderCard(freezes, row.cardId, fingerprint))
                  throw new LocalDataError(409, '所选银行卡已冻结，请更换可用银行卡');
                if (row.source !== '管理员手工' && row.paidConfirmed && !fingerprint && !row.cardId &&
                    frozenRenewalCard(this, freezes, renewal))
                  throw new LocalDataError(409, '原银行卡已冻结，请登记可用的新银行卡后再提交');
              }
              if (!automatic && row.payment === '银行卡' && row.paidConfirmed === true &&
                  (!prior?.paidConfirmed || row.paidAmount !== prior.paidAmount || row.paidCurrency !== prior.paidCurrency) &&
                  (!positiveOrderAmount(row.paidAmount) || !validCurrencyCode(row.paidCurrency)))
                throw new LocalDataError(400, '请登记实际银行卡代付金额与币种');
              if (row.payment === '外部采购') {
                const suppliers = current('settings')?.suppliers || [];
                const supplierId = typeof row.supplierId === 'string' ? row.supplierId.trim() : '';
                const matched = suppliers.find(item => item.id === supplierId);
                const kept = prior?.payment === '外部采购' && prior.supplierId && prior.supplierId === supplierId;
                if (!supplierId || (!matched?.active && !kept))
                  throw new LocalDataError(400, '请选择当前启用的供应商');
                row.supplierId = supplierId;
                row.supplierName = matched?.name || prior?.supplierName || supplierId;
                if (!String(row.notes || '').trim())
                  throw new LocalDataError(400, '外部采购订单必须在备注中填写采购资料');
                if (!automatic && row.paidConfirmed === true &&
                    (!prior?.paidConfirmed || row.paidAmount !== prior.paidAmount || row.paidCurrency !== prior.paidCurrency) &&
                    (!positiveOrderAmount(row.paidAmount) || !validCurrencyCode(row.paidCurrency)))
                  throw new LocalDataError(400, '请登记实际外部采购代付金额与币种');
                for (const key of ['cardId', 'cardTypeId', 'cardTypeName', 'proCardNumber', 'proCardSerial', 'proMaterialMode', 'appleIdId', 'appleStoreRegion'])
                  delete row[key];
              } else {
                delete row.supplierId;
                delete row.supplierName;
              }
              let cardBackfilled = false;
              if (Object.hasOwn(row, 'cardBackfillConfirmed')) {
                // Do not infer or rewrite the historical card type or first-use fee.
                retainOrderField(row, prior, 'cardTypeId');
                retainOrderField(row, prior, 'cardTypeName');
                const card = cards.get(row.cardId);
                const issue = historicalGptCardBackfillError(prior, row, {
                  action, card, changedOrderCount, previousLogs: priorCommerce?.logs || [], nextLogs: commerce.logs, actor
                });
                if (issue) throw new LocalDataError(409, issue);
                delete row.cardBackfillConfirmed;
                row.paymentId = card.last4;
                retainOrderCardNumber(row, prior, card);
                if (!row.proCardNumber)
                  throw new LocalDataError(503, '银行卡完整资料未能核对，请刷新后重试');
                cardBackfilled = true;
                verifiedCardBackfillId = row.id;
              }
              if (!cardBackfilled && !automatic && action !== '补偿撤回更正' && row.payment === '银行卡' &&
                  (!prior || prior.payment !== row.payment || row.cardId !== prior.cardId ||
                    (row.proMaterialMode === 'manual_card' && row.proCardNumber !== prior.proCardNumber) ||
                    (row.paidConfirmed && !hasBankPayment(prior)))) {
                const originalCard = row.source === '管理员手工' ? {}
                  : orderCardHealthReference(renewal, { archive: current(orderCardArchiveDocument), tenantCards });
                const verifiedNumber = row.proMaterialMode === 'manual_card' ? row.proCardNumber
                  : cards.get(row.cardId)?.number || tenantCards.find(item => item.id === row.cardId)?.number ||
                    (row.cardId && row.cardId === prior?.cardId ? prior.proCardNumber : '');
                const health = row.cardId || verifiedNumber ? orderCardHealth(cardTypes, row.cardId, verifiedNumber)
                  : orderCardHealth(cardTypes, originalCard.id, originalCard.number);
                if (blockedOrderCard(health))
                  throw new LocalDataError(409, health === 'dead' ? '此银行卡已标记为死卡，请更换银行卡' : '此银行卡解封中，请更换银行卡');
              }
              if (cardBackfilled) {
                // This only associates existing evidence; it neither creates a payment
                // nor records a new card use or an unverified opening fee.
              } else if (action === '补偿撤回更正' && row.payment === '银行卡' &&
                  prior?.corrections?.at(-1)?.versionAfter === prior.version) {
                const original = prior.corrections.at(-1).previous;
                row.paymentId = original.paymentId;
                retainOrderCardNumber(row, original);
              } else if (isOrderBankMaterials(row) && !row.cardId) {
                // Manual materials were normalized above and live in the encrypted order document.
              } else if (needsOrderCardCheck(row, prior)) {
                if (usesRechargeCard(row)) {
                  const card = cards.get(row.cardId);
                  if (!card?.active) throw new LocalDataError(409, '请选择当前可用的代充卡池银行卡');
                  if (!/^\d{12,19}$/.test(card.number || '') || !card.number.endsWith(card.last4))
                    throw new LocalDataError(503, '银行卡完整资料未能核对，请刷新重试或手动填写');
                  row.paymentId = card.last4;
                  retainOrderCardNumber(row, prior, card);
                  if (!hasBankPayment(prior)) {
                    const fee = deriveCardIssueFee(row, prior, [...oldOrders, ...settledThisWrite], card);
                    if (fee) row.issueFeeSnapshot = fee;
                    else delete row.issueFeeSnapshot;
                    if (row.paidConfirmed) row.cardUsedAt = new Date().toISOString();
                  }
                } else if (row.product?.startsWith('Claude') && typeof row.cardId === 'string' && row.cardId.startsWith('tenant:')) {
                  const card = tenantCards.find((item) => item.id === row.cardId && item.tenantId === row.tenantId && item.active);
                  if (!card || (row.proMaterialMode === 'tenant_card' &&
                      !commerce.tenants.some((item) => item.id === row.tenantId && item.active !== false)))
                    throw new LocalDataError(409, '请选择当前用卡人名下的银行卡');
                  row.paymentId = card.number.slice(-4);
                  retainOrderCardNumber(row, prior, card);
                } else if ((row.product === 'GPT' || row.source === '管理员手工') && !row.cardId) {
                  row.cardId = '';
                  row.paymentId = prior?.payment === '银行卡' && !prior.cardId ? prior.paymentId || '' : '';
                  if (row.paidConfirmed) row.issueFeeSnapshot = { cardId: '', applied: false, pending: true };
                } else if (row.cardId || row.paidConfirmed) {
                  throw new LocalDataError(409, '请选择对应来源的银行卡');
                } else row.paymentId = '';
              } else if (row.payment === '银行卡') {
                retainOrderField(row, prior, 'paymentId');
                retainOrderCardNumber(row, prior);
              }
              delete row.renewalSourceVersion;
              if (action !== snapshotAction && action !== historicalFeeAction && !cardBackfilled)
                normalizePaymentEvidence(row, prior, automatic);
              if (row.payment === '银行卡' && row.paidConfirmed) settledThisWrite.push(row);
            }
          }
          const error =
            checkCustomerReferences(priorCommerce, commerce) ||
            checkRentHistory(priorCommerce, commerce, action) ||
            checkBankReturns(priorCommerce, commerce) ||
            checkOrderFinancialHistory(priorCommerce, commerce) ||
            checkOrderExpenseReferences(priorCommerce, commerce, current(orderExpenseDomain)?.items) ||
            checkFinanceSnapshots(priorCommerce, commerce, { action, verifyAutomaticSnapshot, actor, verifiedCardBackfillId,
              currentCostSettings: action === historicalFeeAction ? orderCostSnapshot(current('settings')?.costSettings) : undefined });
          if (error) throw new LocalDataError(409, error);
          const kycIssue = checkTenantKycWrite(priorCommerce, commerce, inventory, { requireVerifier: Boolean(cards), action });
          if (kycIssue) throw new LocalDataError(409, kycIssue);
          isolatedHistoricalOrderCorrection = action === historicalFeeAction || Boolean(verifiedCardBackfillId);
        }
        if (inventoryWrite) {
          const kycIssue = checkTenantKycRecovery(commerce, priorInventory, inventory);
          if (kycIssue) throw new LocalDataError(409, kycIssue);
        }
        if (checksStock) {
          // Previously delivered accounts can be new to this system. Validate their transition in memory.
          const deliveryInventory = relayIntake?.deliveryAccounts.length ? {
            ...priorInventory, accounts: [...(priorInventory?.accounts || []), ...relayIntake.deliveryAccounts]
          } : priorInventory;
          const error = checkStockDeliveries(priorCommerce, commerce, deliveryInventory, inventory, actor ?? localToolboxActor);
          if (error) throw new LocalDataError(409, error);
        }
        if (checksStock || incoming.has('appleBalance')) {
          const previous = current('appleBalance');
          const balanceWrite = writes.find(write => write.domain === 'appleBalance');
          let ledger = balanceWrite?.data ?? previous ?? emptyAppleLedger();
          if (balanceWrite) {
            const priorIds = new Set((previous?.movements || []).map(item => item.id));
            const additions = ledger.movements.filter(item => !priorIds.has(item.id));
            if (additions.some(item => item.kind === 'opening') ||
                (balanceWrite.action === 'apple_topup' &&
                  (additions.length !== 1 || additions[0].kind !== 'topup')) ||
                additions.some(item => item.kind === 'topup' && balanceWrite.action !== 'apple_topup'))
              throw new LocalDataError(409, '请通过对应入口登记苹果 ID 期初余额或充值');
            for (const item of additions.filter(row => row.kind === 'topup')) {
              item.actor = (actor || localToolboxActor).name;
              item.actorId = (actor || localToolboxActor).id;
              item.at = toV2DateTimeInput(new Date()).replace('T', ' ');
              item.label = '充值到账';
            }
          }
          if (inventoryWrite) {
            const opened = stageAppleOpenings(priorInventory, inventory, ledger, actor || localToolboxActor, new Date(), priorCommerce?.orders);
            if (opened.error) throw new LocalDataError(400, opened.error);
            if (opened.changed) {
              if (balanceWrite) throw new LocalDataError(409, '期初余额由新增苹果 ID 操作一并登记');
              ledger = opened.ledger;
              writes.push({ domain: 'appleBalance', version: readDocument('appleBalance').version,
                data: ledger, action: 'apple_opening' });
            }
          }
          if (incoming.has('commerce') && !recordEdit) {
            const error = stageAppleOrderFunding(priorCommerce?.orders, commerce.orders, previous,
              inventory, current('settings'), writes.find(write => write.domain === 'commerce').action, commerce.customers,
              completedCustomerOrders, handoff?.item.funding.ledgerPosted === true ? handoff.id : undefined);
            if (error) throw new LocalDataError(409, error);
          }
          const error = checkAppleLedger(
            previous,
            ledger,
            checksStock ? inventory : current('inventory'),
            renewalLedgerCommerce(checksStock ? commerce : current('commerce'), current(renewalHandoffDomain)?.items),
            renewalLedgerCommerce(checksStock ? priorCommerce : current('commerce'), current(renewalHandoffDomain)?.items),
            { completedRenewalId: handoff?.item.funding.ledgerPosted === true ? handoff.id : undefined }
          );
          if (error) throw new LocalDataError(409, error);
        }
        const now = new Date().toISOString();
        if (inventory && (inventoryWrite || incoming.has('commerce')) && !isolatedHistoricalOrderCorrection && !recordEdit) {
          const next = inventoryWrite ? inventory : structuredClone(inventory);
          const matches = inspectInventoryUsage(next, commerce, Date.parse(now));
          const oldRegistrationIds = new Set((priorInventory?.registrationRecords || []).map(row => row.id));
          if ((next.registrationRecords || []).some(row => row.accountId &&
              (['Gemini', 'Grok'].includes(row.product) ||
                next.accounts.some(account => account.id === row.accountId && account.sourceMailboxId === row.assetId)) &&
              !oldRegistrationIds.has(row.id) && (matches.get(row.assetId)?.status !== 'used' ||
                matches.get(row.assetId)?.evidence.registrationId !== row.id)))
            throw new LocalDataError(409, '邮箱使用结果待核对，账号和领用资料尚未保存');
          if (relayIntake) {
            for (const id of matches.keys()) if (!relayIntake.aliasIds.has(id)) matches.delete(id);
          } else if (inventoryWrite?.action !== 'inventory_reconcile_usage') {
            const originalMailboxes = new Map((priorInventory?.mailboxes || []).map(asset => [asset.id, asset]));
            const originalAccounts = new Set((priorInventory?.accounts || []).map(account => account.id));
            for (const [id, match] of matches) {
              const prior = priorUsage.get(id);
              if (match.asset.type === 'microsoft' && match.evidence.kind === 'registration' &&
                  originalAccounts.has(match.evidence.accountId)) {
                matches.delete(id);
                continue;
              }
              if (match.evidence.kind === 'registration' && match.status === 'used' &&
                  !originalMailboxes.get(id)?.usageLinks?.some(link => link.kind === 'registration' && link.accountId === match.evidence.accountId))
                continue;
              if (prior?.status === 'used' && !returnedBatches.has(match.claim?.batch.id) &&
                prior.evidence.accountId === match.evidence.accountId &&
                prior.evidence.orderId === match.evidence.orderId &&
                prior.evidence.registrationId === match.evidence.registrationId) matches.delete(id);
            }
          }
          const usageChanged = applyInventoryUsage(matches, actor, new Date(now), next);
          if (usageChanged && inventoryWrite) {
            const priorAccountIds = new Set((priorInventory?.accounts || []).map(row => row.id));
            const newAccounts = new Map(next.accounts.filter(row => !priorAccountIds.has(row.id)).map(row => [row.id, row]));
            for (const { asset, evidence, status } of matches.values()) {
              const account = status === 'used' && evidence.kind === 'registration' && newAccounts.get(evidence.accountId);
              if (account) account.emailType = asset.type;
            }
          }
          if (relayIntake && next.mailboxes.some(row => relayIntake.aliasIds.has(row.id) &&
              (row.inventoryState || (row.used ? 'used' : 'available')) !== 'used'))
            throw new LocalDataError(409, '存在无法确认注册使用的隐藏邮箱，请核对原资料后重新预检');
          const lifecycleChanged = incoming.has('commerce') && applyAccountOrderLifecycle(priorCommerce, commerce, next, actor, new Date(now));
          if (usageChanged || lifecycleChanged) {
            const error = checkInventoryHistory(priorInventory, next, { trustedAccountLifecycle: true });
            if (error) throw new LocalDataError(409, error);
            if (!inventoryWrite) writes.push({
              domain: 'inventory', version: readDocument('inventory').version,
              data: next, action: 'inventory_reconcile_usage'
            });
            inventory = next;
          }
        }
        let nextTenantCards = existingTenantCards;
        if (tenantCardDocument && !recordEdit) {
          try {
            nextTenantCards = stageTenantCardUses(stagedTenantCards,
              priorCommerce?.orders || [], commerce.orders, now, tenantCardArchive);
          } catch (error) { throw new LocalDataError(409, error.message); }
        }
        const canCaptureRecovery = actor?.id && !handoff && writes.length === 1;
        const result = [];
        for (const { domain, version, data, action } of writes) {
          const next = version + 1;
          const label =
            actionLabels[domain]?.[action] ||
            (action === 'local_save' ? `保存${domainLabels[domain]}资料` : action);
          const movementId = canCaptureRecovery && domain === 'appleBalance' && linkedAuditDomains.appleBalance.actions.includes(action)
            ? auditedBalanceMovement(current('appleBalance'), data, action) : undefined;
          put.run(domain, next, encrypt(key, domain, next, JSON.stringify(data)));
          if (domain === 'inventory' && primaryTargets) {
            for (const target of primaryTargets)
              log.run(now, domain, target.action, auditSummary(inventoryActions[target.action], actor, target.id), next);
          } else {
            const stock = domain === 'inventory' && action === inventoryHealthAction;
            let recoverable;
            if (canCaptureRecovery && stock)
              recoverable = captureInventoryHealthRecovery(priorInventory, data, inventoryHealthFingerprint);
            else if (canCaptureRecovery && domain === 'commerce' && isDeepStrictEqual(existingTenantCards, nextTenantCards))
              recoverable = captureContactRecovery(priorCommerce, commerce, action, contactFingerprint);
            const orderRecord = actor?.id && domain === 'commerce' && captureOrderAudit(priorCommerce, data, action);
            const summary = auditSummary(label, actor, recoverable?.targetId ?? orderRecord?.targetId ?? recordEdit?.edit.id ?? movementId,
              recoverable ? { recoveryKind: recoverable.kind } : orderRecord || undefined);
            const logged = log.run(now, domain, action, summary, next);
            if (recoverable) {
              const document = stock ? inventoryHealthRecoveryDocument : recoveryDocument;
              putDocument(document(logged.lastInsertRowid), 1, recoverable);
            }
          }
          const review = domain === 'inventory'
            ? usageReviewRows(inspectInventoryUsage(inventory, commerce, Date.parse(now)))
            : [];
          result.push({ domain, version: next, data, ...(review.length && { usageReview: review }),
            ...(domain === 'inventory' && { accountSummaries: inventoryAccountSummaries(data, commerce, actor),
              commerceVersion: writes.find(write => write.domain === 'commerce')?.version + 1 || readDocument('commerce').version }) });
        }
        if (handoff) {
          const order = commerce.orders.find(row => row.id === handoff.id);
          // The finalized order holds the encrypted card record; retain only the handoff receipt.
          const { number, serial, card, ...funding } = handoff.item.funding;
          const completed = { ...handoff.item, funding, status: 'complete', newOrderId: order.id, newOrderNo: order.orderNo,
            completedAt: now, completedBy: { id: actor.id, name: actor.name } };
          putDocument(renewalHandoffDomain, renewals.version + 1,
            { items: renewals.data.items.map(row => row.id === completed.id ? completed : row) });
          log.run(now, renewalHandoffDomain, 'renewal_finish',
            auditSummary(renewalAuditLabels.renewal_finish, actor, completed.id, auditOrderNumber(order.orderNo)), renewals.version + 1);
        }
        if (!isDeepStrictEqual(existingTenantCards, nextTenantCards)) {
          const version = tenantCardDocument.version + 1;
          const data = { ...tenantCardDocument.data, items: nextTenantCards };
          put.run('tenant-cards', version, encrypt(key, 'tenant-cards', version, JSON.stringify(data)));
          for (const id of initialTenantCards.targets)
            log.run(now, 'tenant-cards', 'tenant_initial_cards', auditSummary('随租户新增登记银行卡', actor, id), version);
          const used = new Set(existingTenantCards.filter(card => card.firstUse).map(card => card.id));
          for (const card of nextTenantCards.filter(card => card.firstUse && !used.has(card.id)))
            log.run(now, 'tenant-cards', 'tenant_card_first_use', auditSummary('登记租户银行卡首次使用', actor, card.id), version);
        }
        let extraction;
        if (operation && inventoryWrite?.action === 'inventory_extract') {
          const previousBatches = new Set((priorInventory?.batches || []).map(batch => batch.id));
          const added = inventory.batches.filter(batch => !previousBatches.has(batch.id) &&
            batch.actorId === (actor || localToolboxActor).id);
          if (added.length === 1) extraction = { batchId: added[0].id };
        }
        if (operation) put.run(operation.domain, 1, encrypt(key, operation.domain, 1, JSON.stringify({
          fingerprint: operation.fingerprint, domains: result.map(entry => entry.domain),
          ...(staffOrderResult && { result: staffOrderResult }), ...(extraction && { extraction })
        })));
        return staffOrderResult || result;
      });
    },
    loginAuthenticatorKey: () => Buffer.from(hkdfSync('sha256', key, '', 'id-business/login-authenticator/v1', 32)),
    financeCardIdentity(value) {
      return createHmac('sha256', key).update('finance-card-import\0').update(value).digest('hex');
    },
    orderCardFingerprint(number) {
      return typeof number === 'string' && /^\d{12,19}$/.test(number)
        ? createHmac('sha256', key).update('order-card-number\0').update(number).digest('hex') : '';
    },
    featureDocument(domain) {
      if (!orderFeatureDomains.has(domain)) throw new TypeError('未知订单附属资料');
      return readDocument(domain);
    },
    rechargePartnerTicket(requestId) {
      return createHmac('sha256', key).update('recharge-partner-ticket\0').update(requestId).digest('base64url');
    },
    rechargePartnerKeyHash(apiKey) {
      return createHmac('sha256', key).update('recharge-partner-api-key\0').update(apiKey).digest('hex');
    },
    saveRechargePartnerBatch(version, inventoryVersion, batch, actor) {
      return writeTransaction(() => {
        const partners = readDocument('recharge-partners');
        const inventory = readDocument('recharge-codes');
        if (partners.version !== version || inventory.version !== inventoryVersion)
          throw new LocalDataError(409, '合作方或充值码库存已更新，请重试');
        putDocument('recharge-partners', version + 1,
          { ...partners.data, batches: [...(partners.data?.batches ?? []), batch] });
        putDocument('recharge-codes', inventoryVersion + 1, { ...inventory.data,
          partnerReservedCodes: [...(inventory.data?.partnerReservedCodes ?? []), ...batch.codes.map(row => row.nativeCode)] });
        log.run(new Date().toISOString(), 'recharge-partners', 'recharge_partner_issue',
          auditSummary(orderFeatureAuditLabels.recharge_partner_issue, actor, batch.id), version + 1);
      });
    },
    saveFeatureDocument(domain, version, data, { action, actor, targetId, commerceVersion, operation } = {}) {
      if (!orderFeatureDomains.has(domain)) throw new TypeError('未知订单附属资料');
      return writeTransaction(() => {
        const replay = replayWrite(operation);
        if (replay) return replay[0];
        if (readDocument(domain).version !== version) throw new LocalDataError(409, '资料已更新，请刷新后重试');
        if (domain === 'finance-rates' && commerceVersion !== undefined && readDocument('commerce').version !== commerceVersion)
          throw new LocalDataError(409, '订单报价引用已更新，请重新预览清理范围');
        if ([cardFreezeDocument, cardTypeDocument].includes(domain) && commerceVersion !== undefined && readDocument('commerce').version !== commerceVersion)
          throw new LocalDataError(409, '订单已变化，请刷新后核对用卡');
        if (domain === 'tenant-cards' && commerceVersion !== undefined && readDocument('commerce').version !== commerceVersion)
          throw new LocalDataError(409, '订单已变化，请重新查询卡号');
        if (domain === orderExpenseDomain && commerceVersion !== undefined && readDocument('commerce').version !== commerceVersion)
          throw new LocalDataError(409, '原订单或成本已变化，请刷新后重新核对费用凭据');
        const next = version + 1;
        put.run(domain, next, encrypt(key, domain, next, JSON.stringify(data)));
        if (operation) putDocument(operation.domain, 1, { fingerprint: operation.fingerprint, domains: [domain] });
        if (action) log.run(new Date().toISOString(), domain, action,
          auditSummary(orderFeatureAuditLabels[action] || action, actor, targetId), next);
        return { version: next, data };
      });
    },
    recordSiteExport(actor, operation, prepare) {
      function existingFile() {
        const receipt = readDocument(operation.domain).data;
        if (!receipt) return null;
        if (receipt.domains?.includes('site-export') && !receipt.result) {
          const { legacyOperation, metadata } = prepare();
          checkWriteReceipt(receipt, legacyOperation);
          return metadata;
        }
        checkWriteReceipt(receipt, operation);
        return receipt.result;
      }
      const existing = existingFile();
      if (existing) return existing;
      const { label, metadata } = prepare();
      return writeTransaction(() => {
        const replay = existingFile();
        if (replay) return replay;
        putDocument(operation.domain, 1, { fingerprint: operation.fingerprint, domains: ['site-export'], result: metadata });
        log.run(new Date().toISOString(), 'site-export', 'site_export', auditSummary(label, actor), 0);
        return metadata;
      });
    },
    pendingFinanceCardOperations() { return readDocument(financeCardPendingDomain).data?.items || []; },
    financeCardOperation(operation) {
      const receipt = readDocument(operation.domain).data;
      if (receipt) checkWriteReceipt(receipt, operation);
      if (receipt?.result) return receipt.result;
      if (receipt?.pending)
        throw new LocalDataError(409, '此笔维护已提交，请先核对处理结果');
      return null;
    },
    startFinanceCardOperation(actor, operation, action, expectedVersion, actualVersion, evidence) {
      return writeTransaction(() => {
        if (this.financeCardOperation(operation))
          throw new LocalDataError(409, '此笔维护已提交，请先核对处理结果');
        if (!Number.isSafeInteger(expectedVersion) || expectedVersion !== actualVersion)
          throw new LocalDataError(409, '资料已更新，请刷新后重新核对，输入已保留');
        const prior = readDocument(operation.domain);
        const current = readDocument(financeCardPendingDomain);
        const items = current.data?.items || [];
        if (items.some(row => row.action === action && row.evidence.intent === evidence.intent))
          throw new LocalDataError(409, '相同的银行卡维护仍待核对，请先核对原操作');
        putDocument(operation.domain, prior.version + 1, { fingerprint: operation.fingerprint, domains: [], pending: true });
        const id = randomUUID();
        const item = { id, domain: operation.domain, actorId: actor.id, actorName: actor.name,
          action, at: new Date().toISOString(), evidence };
        putDocument(financeCardPendingDomain, current.version + 1, { items: [item, ...items] });
        this.recordAuthEvent({ action: 'finance_card_requested', actor, targetId: id });
      });
    },
    finishFinanceCardOperation(actor, domain, { audit, result }) {
      return writeTransaction(() => {
        const prior = readDocument(domain);
        const pending = readDocument(financeCardPendingDomain);
        const items = pending.data?.items || [];
        const item = items.find(row => row.domain === domain);
        if (!prior.data?.pending || !item)
          throw new LocalDataError(409, '银行卡维护记录已变化，请刷新核对');
        if (audit) this.recordAuthEvent({ action: audit[0], actor, targetId: item.id, detail: audit[1] });
        putDocument(domain, prior.version + 1, { fingerprint: prior.data.fingerprint, domains: [],
          ...(result && { result }) });
        putDocument(financeCardPendingDomain, pending.version + 1, { items: items.filter(row => row.domain !== domain) });
      });
    },
    auditFeature(domain, version, { action, actor, targetId }) {
      if (!orderFeatureDomains.has(domain)) throw new TypeError('未知订单附属资料');
      log.run(new Date().toISOString(), domain, action, auditSummary(action, actor, targetId), version);
    },
    rememberRechargeSessions(jobKeys, scanOffset, firstPendingAt = Date.now()) {
      return writeTransaction(() => {
        const current = readDocument('order-sync');
        const known = new Set(current.data.rows.map(({ jobKey }) => jobKey));
        const rows = [...current.data.rows, ...jobKeys.filter((id) => !known.has(id)).map((jobKey) => ({
          jobKey, needs: ['等待获取成功回执'], firstPendingAt
        }))];
        if (rows.length === current.data.rows.length && scanOffset === current.data.scanOffset) return current.data;
        const data = { ...current.data, rows, scanOffset };
        const version = current.version + 1;
        put.run('order-sync', version, encrypt(key, 'order-sync', version, JSON.stringify(data)));
        return data;
      });
    },
    rememberRechargeSubmitter(jobKey, employeeId) {
      if (typeof jobKey !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(jobKey) ||
          typeof employeeId !== 'string' || !employeeId.trim()) return null;
      return writeTransaction(() => {
        const current = readDocument('order-sync');
        const base = current.data || { since: Date.now(), rows: [] };
        const entries = Object.entries(base.submitters || {}).filter(([id]) => id !== jobKey);
        entries.push([jobKey, employeeId.trim()]);
        const submitters = Object.fromEntries(entries.slice(-200));
        const data = { ...base, submitters };
        const version = current.version + 1;
        put.run('order-sync', version, encrypt(key, 'order-sync', version, JSON.stringify(data)));
        return data;
      });
    },
    orderCompletionView(actor, params, readOrderOwners) {
      return readOrderCompletion(readDocument('commerce').data, readDocument('settings').data, actor, params, readOrderOwners, {
        archive: readDocument(orderCardArchiveDocument).data,
        tenantCards: readDocument('tenant-cards').data?.items || []
      });
    },
    saveOrderCompletion(actor, command, readOrderOwners, operationId) {
      requireCompletionActor(actor);
      const operation = describeWriteOperation(operationId, actor, ['order-completion', command]);
      return writeTransaction(() => {
        const replay = replayWrite(operation, actor, { receiptResult: true });
        if (replay) return replay;
        const complete = (result, domains = ['commerce']) => {
          if (operation) putDocument(operation.domain, 1, { fingerprint: operation.fingerprint, domains, result });
          return result;
        };
        const current = readDocument('commerce');
        const data = current.data;
        const at = new Date().toISOString();
        const version = current.version + 1;
        if (command?.action === 'record-apple-payment') {
          if (!['admin', 'super'].includes(actor?.role) || !actor.id)
            throw new LocalDataError(403, '当前账号无权登记历史订单实付');
          const { orderId, version: expectedVersion, amount } = command;
          if (Object.keys(command).some(key => !['action', 'orderId', 'version', 'amount'].includes(key)) ||
              typeof orderId !== 'string' || !Number.isSafeInteger(expectedVersion) ||
              typeof amount !== 'string' || !positiveOrderAmount(amount))
            throw new LocalDataError(400, '请填写大于零的实际扣款金额');
          const prior = data?.orders?.find(row => row.id === orderId);
          if (!manualBusinessOrder(prior) || prior.payment !== '苹果内购' || !prior.appleIdId ||
              prior.taskId || prior.taskEvidenceId || prior.rechargeCompletedAt)
            throw new LocalDataError(404, '没有找到关联 Apple ID 的手工订单');
          if (prior.paidConfirmed || prior.appleFunding?.bound) {
            const ledger = readDocument('appleBalance').data;
            const allocation = ledger?.allocations?.find(row => row.orderId === prior.id);
            if (prior.paidConfirmed && allocation?.appleIdId === prior.appleIdId &&
                appleAmountUnits(allocation.amount) === appleAmountUnits(amount) &&
                appleAmountUnits(prior.paidAmount) === appleAmountUnits(amount) &&
                ledger?.movements?.some(row => row.orderId === prior.id && row.appleIdId === prior.appleIdId && row.kind === 'order-charge'))
              return complete({ orderId, version: current.version });
            throw new LocalDataError(409, '原单已有付款记录，请在订单详情查看');
          }
          if (expectedVersion !== (prior.version ?? 0))
            throw new LocalDataError(409, '订单已更新，请重新打开原单，当前输入已保留');
          const label = '登记 Apple 实付';
          const order = { ...prior, paidAmount: amount, paidCurrency: 'USD', paidConfirmed: true,
            version: expectedVersion + 1, updatedAt: at, updatedById: actor.id, updatedBy: actor.name };
          if (order.product === 'Gemini') order.appleGoogleVerified = true;
          const { corrections, refunds, bankReturns, compensations, ...previous } = prior;
          order.corrections = [...(corrections || []), { id: randomUUID(), kind: 'apple-payment-entry',
            at, previous: { ...previous, version: expectedVersion }, reason: label, versionAfter: order.version,
            actor: actor.name, actorId: actor.id }];
          normalizePaymentEvidence(order, prior, false);
          const financeError = checkOrderFinancialHistory({ orders: [prior] }, { orders: [order] });
          if (financeError) throw new LocalDataError(409, financeError);
          postManualApplePayment(order, data, readDocument('inventory').data, actor, at, label);
          const detail = `${order.orderNo} · ${amount} USD`;
          data.orders = data.orders.map(row => row.id === order.id ? order : row);
          data.logs = [{ id: 'commerce-log-' + randomUUID(), type: label, entityId: orderId, detail,
            at: auditDate.format(new Date(at)).slice(0, 16), actor: actor.name, actorId: actor.id }, ...(data.logs || [])];
          putDocument('commerce', version, data);
          log.run(at, 'commerce', 'order_completion_record_apple_payment', auditSummary(label, actor, order.id), version);
          return complete({ orderId, version }, ['commerce', 'appleBalance']);
        }
        if (command?.action === 'assign-manual-owners') {
          const assigned = assignMissingManualOrderOwners(data, actor, command, readOrderOwners, at);
          if (!assigned.length) return complete({ assigned: 0, version: current.version });
          const byId = new Map(assigned.map(order => [order.id, order]));
          const label = '补齐手工订单归属';
          data.orders = data.orders.map(row => byId.get(row.id) || row);
          data.logs = [...assigned.map(order => ({
            id: 'commerce-log-' + randomUUID(), type: label, entityId: order.id, detail: order.orderNo,
            at: auditDate.format(new Date(at)).slice(0, 16), actor: actor.name, actorId: actor.id
          })), ...(data.logs || [])];
          put.run('commerce', version, encrypt(key, 'commerce', version, JSON.stringify(data)));
          for (const order of assigned)
            log.run(at, 'commerce', 'order_completion_assign_manual_owner', auditSummary(label, actor, order.id), version);
          return complete({ assigned: assigned.length, version });
        }
        const manual = command?.action === 'fill-manual-details';
        const prior = data?.orders?.find(row => row.id === command?.orderId);
        const legacyConfirmed = manual && prior && legacyOpeningOrderIds([prior], readDocument(subscriptionDomain).data).length > 0;
        const inventory = manual ? readDocument('inventory').data : null;
        const { order, customer, createdCustomer, costReason, completion } = manual
          ? fillManualOrderDetails(data, inventory, actor, command, at, legacyConfirmed)
          : applyOrderCompletion(data, readDocument('settings').data, actor, command, readOrderOwners, at);
        const result = { orderId: order.id, version, ...(completion && { state: completion.state, missing: completion.missing }) };
        if (order === prior && !customer) return complete({ ...result, version: current.version });
        if (!prior.subscriptionAnchor && !validOrderEmail(prior.email) && !validOrderXHandle(prior.xHandle) &&
            (validOrderEmail(order.email) || validOrderXHandle(order.xHandle))) {
          order.subscriptionAnchor = subscriptionChainRoot(prior, new Map(data.orders.map(row => [row.id, row]))).id;
        }
        const orders = data.orders.map((row) => row.id === order.id ? order : row);
        if (manual) {
          const kycIssue = checkTenantKycWrite(data, { ...data, orders }, inventory);
          if (kycIssue) throw new LocalDataError(409, kycIssue);
        }
        const addedReceipt = order.receiptConfirmed &&
          (!prior.receiptConfirmed || order.saleAmount !== prior.saleAmount || order.saleCurrency !== prior.saleCurrency);
        if (completion && addedReceipt) {
          const financeIssue = checkOrderFinancialHistory({ orders: [prior] }, { orders: [order] });
          if (financeIssue) throw new LocalDataError(409, financeIssue);
        }
        data.orders = orders;
        if (customer) {
          const customers = data.customers || [];
          data.customers = createdCustomer ? [customer, ...customers]
            : customers.map((row) => row.id === customer.id ? customer : row);
        }
        const confirmedExpiry = command.action === 'confirm-renewal-expiry';
        const label = confirmedExpiry ? '登记实际续费到期时间'
          : manual ? manualOrderDetailsAction : command.action === 'assign' ? '确认代充订单归属' : '保存代充订单资料';
        const detail = [order.orderNo,
          ...(confirmedExpiry ? [order.expiry.replace('T', ' ')] : []),
          ...(costReason ? [`实际总成本 ${order.actualCostAmount} ${order.actualCostCurrency}`, costReason] : []),
          ...(addedReceipt ? [`${manual ? '按原售价确认全额实收' : '登记客户实收'} ${order.saleAmount} ${order.saleCurrency}`] : []),
          ...(completion && order.rechargeOwnerAssignment !== prior.rechargeOwnerAssignment
            ? [`归属人 ${order.owner} · ${order.rechargeOwnerAssignment.reason}`] : [])
        ].join(' · ');
        data.logs = [{
          id: 'commerce-log-' + randomUUID(), type: label, entityId: order.id, detail,
          at: auditDate.format(new Date(at)).slice(0, 16), actor: actor.name, actorId: actor.id
        }, ...(data.logs || [])];
        put.run('commerce', version, encrypt(key, 'commerce', version, JSON.stringify(data)));
        if (confirmedExpiry) {
          const status = readDocument('order-sync');
          if (status.data?.rows?.some(row => row.jobKey === order.taskId && row.needs?.includes(renewalExpiryIssue))) {
            const rows = status.data.rows.map(row => row.jobKey === order.taskId
              ? { ...row, needs: (row.needs || []).filter(issue => issue !== renewalExpiryIssue) } : row);
            const next = status.version + 1;
            put.run('order-sync', next, encrypt(key, 'order-sync', next, JSON.stringify({ ...status.data, rows })));
          }
        }
        log.run(at, 'commerce', 'order_completion_' + command.action, auditSummary(label, actor, order.id), version);
        if (customer) log.run(at, 'commerce', createdCustomer ? 'order_completion_customer_create' : 'order_completion_customer_fill',
          auditSummary(createdCustomer ? '补全订单时新增客户' : '补齐客户资料', actor, customer.id), version);
        return complete(result);
      });
    },
    removeRechargeDebugOrders({ verified, orderNos, confirmation, restoredBackup }) {
      return writeTransaction(() => {
        const documents = readCleanupDocuments(db, key);
        const removal = prepareRechargeDebugRemoval(documents, verified, orderNos, confirmation, restoredBackup);
        const version = documents.commerce.version + 1;
        putDocument('commerce', version, removal.commerce);
        putDocument('order-sync', documents['order-sync'].version + 1, removal.status);
        const actor = { id: 'recharge-debug-cleanup', name: '充值调试清理工具' };
        log.run(new Date().toISOString(), 'commerce', 'recharge_debug_order_removal',
          auditSummary('清除充值调试误入订单 ' + removal.removed.length + ' 笔', actor, null, { confirmation }), version);
        return { removed: removal.removed.map(row => row.orderNo), version };
      });
    },
    applyRechargeOrder({ since, row, order, admission, firstUse, codeRenewal }) {
      const codeKey = rechargeCodeKey(order?.rechargeCode);
      if (order && (!automaticGptOrder(order) || order.taskId !== row.jobKey || !codeKey ||
          rechargeCodeKey(admission?.code) !== codeKey || admission.type !== '自助' ||
          admission.status !== 'used' || admission.session_job_key !== row.jobKey || row.excluded))
        throw new LocalDataError(409, '缺少已核实的充值码成功回执');
      return writeTransaction(() => {
        const status = readDocument('order-sync');
        const commerce = readDocument('commerce');
        const data = commerce.data || { customers: [], tenants: [], orders: [], operating: [], rentBatches: [], logs: [] };
        const previous = status.data?.rows || [];
        const previousResult = previous.find(item => item.jobKey === row.jobKey);
        if (previousResult?.excluded) return previousResult;
        const sameTask = data.orders.filter(item => item.taskId === row.jobKey && automaticGptOrder(item));
        const [old] = sameTask;
        const result = { ...row };
        const oldCode = rechargeCodeKey(old?.rechargeCode || old?.cdk);
        if (order && (sameTask.length > 1 || oldCode && oldCode !== codeKey || data.orders.some(item =>
          item.taskId !== row.jobKey && automaticGptOrder(item) && rechargeCodeKey(item.rechargeCode || item.cdk) === codeKey))) {
          result.needs = [rechargeAdmissionConflict];
          order = undefined;
        }
        let changed;
        if (old) {
          result.orderNo = old.orderNo;
          const priorEmail = validOrderEmail(old.email) ? old.email.trim() : '';
          if (order && (!order.email || !priorEmail || order.email.toLowerCase() === priorEmail.toLowerCase()) &&
              (!order.plan || !old.plan || order.plan === old.plan)) {
            const next = { ...old, entitlementStatus: 'active' };
            if (!priorEmail && order.email) {
              if (rechargeOrderEmailConflict(data.orders, old, order.email)) {
                result.needs = [...result.needs, '账号邮箱归属待核对'];
              } else {
                next.email = order.email;
                if (!old.subscriptionAnchor) next.subscriptionAnchor = old.id;
              }
            }
            if (!old.plan && order.plan) {
              next.plan = order.plan;
              const price = rechargePriceSnapshot(readDocument('settings'), order.plan, new Date().toISOString());
              next.rechargePriceSnapshot = price;
              if (!old.saleAmount && !old.receiptConfirmed) next.saleAmount = price.saleAmount;
            }
            if (!old.ownerId && !old.rechargeOwnerId && !old.createdById && order.rechargeOwnerId)
              next.rechargeOwnerId = order.rechargeOwnerId;
            if (!old.paidConfirmed && !old.paidAmount && !old.paidCurrency && order.paidConfirmed) {
              for (const field of ['paidAmount', 'paidCurrency', 'paidConfirmed']) next[field] = order[field];
              next.financialEvidence = [...(old.financialEvidence || []), ...order.financialEvidence];
            }
            if (!old.start && !old.expiry && order.start) {
              for (const field of ['start', 'expiry', 'rechargeCompletedAt']) next[field] = order[field];
            }
            if (!old.rechargeCode && order.rechargeCode) next.rechargeCode = order.rechargeCode;
            if (!old.paymentId && order.paymentId) next.paymentId = order.paymentId;
            if (!old.cardId && order.cardId && next.paymentId === order.paymentId && old.proMaterialMode !== 'manual_card') next.cardId = order.cardId;
            if (!old.proCardNumber && order.proCardNumber && next.cardId === order.cardId && next.paymentId === order.paymentId)
              next.proCardNumber = order.proCardNumber;
            if (!old.fxSnapshot && order.fxSnapshot && next.start === order.start &&
                next.paidCurrency === order.paidCurrency && next.saleCurrency === order.saleCurrency)
              next.fxSnapshot = order.fxSnapshot;
            const recordedFirst = next.cardId && data.orders.some((item) =>
              item.id !== next.id && item.cardId === next.cardId && item.issueFeeSnapshot?.applied);
            if (JSON.stringify(next) !== JSON.stringify(old) ||
                (next.paidConfirmed && next.issueFeeSnapshot?.pending && (typeof firstUse === 'boolean' || recordedFirst))) {
              next.version = (old.version ?? 0) + 1;
              data.orders[data.orders.indexOf(old)] = next;
              changed = next;
            }
          } else if (order) result.needs = ['成功回执与已有订单不一致'];
        } else if (order) {
          const id = 'commerce-order-' + randomUUID();
          const orderNo = nextOrderNo(data.orders, status.data?.orderSequenceFloor);
          const price = rechargePriceSnapshot(readDocument('settings'), order.plan, new Date().toISOString());
          changed = { ...order, id, orderNo, entitlementStatus: 'active', saleAmount: price.saleAmount, rechargePriceSnapshot: price };
          data.orders.unshift(changed);
          result.orderNo = orderNo;
        }
        const imported = changed || old;
        if (codeRenewal && order && imported && !imported.previousOrderId && imported.entitlementStatus === 'active' &&
            validOrderEmail(imported.email) && imported.email.trim().toLowerCase() === order.email.toLowerCase() &&
            imported.plan === order.plan && imported.rechargeCompletedAt === order.rechargeCompletedAt) {
          const match = matchRechargeRenewal(imported, data, readDocument('inventory').data,
            legacyOpeningOrderIds(data.orders, readDocument(subscriptionDomain).data));
          if (match.kind === 'matched' && (!imported.expiry || imported.expiry === order.expiry)) {
            changed = { ...imported, customerId: match.prior.customerId, previousOrderId: match.prior.id, expiry: '',
              version: imported === old ? (old.version ?? 0) + 1 : imported.version };
            data.orders[data.orders.indexOf(imported)] = changed;
            data.logs = [{
              id: 'commerce-log-' + randomUUID(), type: '关联续费订单', entityId: match.prior.id,
              relatedOrderId: changed.id, detail: changed.orderNo, actorId: 'order-reconciliation', actor: '自动充值',
              at: auditDate.format(new Date(changed.rechargeCompletedAt)).slice(0, 16)
            }, ...(data.logs || [])];
          } else if (match.kind !== 'none') result.needs.push(renewalAssociationIssue);
        } else if (!imported?.previousOrderId && previousResult?.needs?.includes(renewalAssociationIssue)) {
          result.needs.push(renewalAssociationIssue);
        }
        if (changed) {
          if (changed.cardId && !old?.cardId && !changed.cardTypeId) {
            const { id, name } = cardTypeSnapshot(readDocument(cardTypeDocument).data, { cardId: changed.cardId });
            if (id) {
              changed.cardTypeId = id;
              changed.cardTypeName = name;
            }
          }
          if (changed.cardId && changed.issueFeeSnapshot?.pending) {
            const earlierFee = data.orders.some((item) => item.id !== changed.id &&
              item.cardId === changed.cardId && item.issueFeeSnapshot?.applied);
            if (earlierFee || (typeof firstUse === 'boolean' && changed.paidConfirmed)) {
              changed.issueFeeSnapshot = {
                cardId: changed.cardId, applied: !earlierFee && firstUse === true, amountUsd: changed.costSettings.cardIssueUsd,
                at: new Date().toISOString()
              };
            }
          }
          const next = commerce.version + 1;
          put.run('commerce', next, encrypt(key, 'commerce', next, JSON.stringify(data)));
          const actor = { id: 'order-reconciliation', name: '自动充值' };
          log.run(new Date().toISOString(), 'commerce', 'recharge_order_import',
            auditSummary(old ? '补齐代充订单回执' : '同步代充成功订单', actor, changed.id), next);
        }
        const currentOrder = changed || old;
        if (currentOrder) {
          const filled = {
            '邮箱证据待核对': currentOrder.email,
            '套餐证据待核对': currentOrder.plan,
            '开通时间待核对': currentOrder.rechargeCompletedAt,
            '实扣金额待核对': currentOrder.paidConfirmed,
            '卡尾待核对': currentOrder.paymentId,
            '银行卡归属待核对': currentOrder.cardId,
            '首次开卡费待核对': currentOrder.issueFeeSnapshot && !currentOrder.issueFeeSnapshot.pending,
            '订单汇率尚未取得': currentOrder.fxSnapshot
          };
          result.needs = result.needs.filter(issue => !filled[issue]);
          if (rechargeRenewalExpiryPending(currentOrder)) result.needs.push(renewalExpiryIssue);
        }
        const version = status.version + 1;
        const records = { ...status.data, since: status.data?.since ?? since,
          rows: [...previous.filter((item) => item.jobKey !== row.jobKey), result] };
        put.run('order-sync', version, encrypt(key, 'order-sync', version, JSON.stringify(records)));
        return result;
      });
    },
    subscribeChanges(listener) {
      changeListeners.add(listener);
      return () => changeListeners.delete(listener);
    },
    notifyChanges,
    changeVersions(actor) {
      const version = domain => String(revision.get(domain)?.version ?? 0);
      const versions = {};
      if (renewalRole(actor))
        versions[renewalHandoffDomain] = [renewalHandoffDomain, subscriptionDomain, 'inventory', 'commerce', 'settings'].map(version).join(':');
      if (['finance', 'super'].includes(actor.role))
        versions['recharge-card-plans'] = version(financeCardPendingDomain);
      if (financeReconciliation.roles.includes(actor.role))
        versions[financeReconciliation.scope] = [cardTypeDocument, orderCardArchiveDocument].map(version).join(':');
      if (['admin', 'super', 'registrar'].includes(actor.role)) versions.inventory = version('inventory');
      if (['admin', 'super', 'employee', 'finance'].includes(actor.role)) versions.commerce = version('commerce');
      if (actor.role === 'employee') versions.commerce += ':' + version('settings');
      if (['admin', 'super', 'employee'].includes(actor.role)) versions['recharge-codes'] = version('recharge-codes');
      if (actor.role === 'super') versions['recharge-partners'] = version('recharge-partners');
      if (actor.role === 'finance') {
        versions.settings = version('settings');
        versions['finance-rates'] = version('finance-rates');
        versions.appleBalance = version('appleBalance');
        versions[orderExpenseDomain] = version(orderExpenseDomain);
      }
      if (actor.role === 'registrar') versions['apple-relay'] = String(relayRevision.get().version);
      if (actor.role === 'registrar')
        versions.inventory += ':' + version(managedMailboxDomain);
      for (const scope of ['toolbox', savedTotpDomain, bitBrowserConnectionDomain, bitBrowserProxyDomain])
        versions[scope] = version(`${scope}:${actor.id}`);
      if (canManageManualRenewals(actor)) {
        versions[bitBrowserAddressDomain] = version(`${bitBrowserAddressDomain}:${actor.id}`);
        versions['manual-renewal-records'] = String(Number(version(`manual-renewal-records:${actor.id}`)) +
          Number(version(`${nativeWorkbenchDomain}:${actor.id}`)));
      }
      if (['admin', 'super'].includes(actor.role)) {
        versions[browserWindowsDomain] = version(browserWindowsDomain + ':' + actor.id);
        for (const scope of ['settings', 'appleBalance', 'tenant-cards', 'recharge-codes', 'order-sync', 'finance-rates',
          cardTypeDocument, cardFreezeDocument, subscriptionDomain, orderExpenseDomain]) versions[scope] = version(scope);
        versions['system-monitoring'] = `${version('system-monitoring-config')}:${version('system-monitoring-state')}`;
        versions['tools/mailbox-pool'] = version(managedMailboxDomain);
        versions['tools/mailbox-delivery'] = version(claudeGoogleCopyDomainPrefix + actor.id);
        versions['tools/website-visits'] = [websiteVisitsDomain, ...storefrontVisitSites.map(websiteVisitDocument)]
          .map(version).join(':');
        versions['apple-relay'] = String(relayRevision.get().version);
        versions.audit = String(auditRevision.get().version);
      }
      return versions;
    },
    audit: () => audit.all().map(readAuditRow),
    auditPage: (search) => {
      const rows = search.get('view') === 'recovery' ? recoveryAudit.all(recoveryCutoff(new Date())) : audit.all();
      return pageAuditRows(rows.map(readAuditRow), search);
    },
    previewAuditRecovery(id, actor) {
      requireRecoveryManager(actor);
      return previewAuditRecovery(id);
    },
    recoverAuditOperation(id, command, actor, operationId) {
      requireRecoveryManager(actor);
      return recoverAuditOperation(id, command, actor, operationId);
    },
    previewInventoryArchive(id, actor) {
      requireRecoveryManager(actor);
      return archivePreview(readDocument('inventory'), ...archiveDependencies(), id);
    },
    inventoryExtractionReceipt(actor, operationId) {
      const operation = describeWriteOperation(operationId, actor, []);
      if (!operation) throw new LocalDataError(400, '缺少要核对的操作编号');
      const receipt = readDocument(operation.domain).data;
      return receipt?.domains?.includes('inventory') && receipt.extraction?.batchId
        ? { status: 'saved', batchId: receipt.extraction.batchId }
        : { status: 'pending' };
    },
    archiveInventory(command, actor, operationId) {
      requireRecoveryManager(actor);
      return recordInventoryArchive(command, actor, operationId);
    },
    recordAuthEvent({ action, actor, targetId, detail }) {
      if (sessionEventLabels[action])
        log.run(
          new Date().toISOString(),
          action.startsWith('relay_') ? 'inventory' : 'auth',
          action,
          auditSummary(sessionEventLabels[action] + (detail ? ' · ' + detail : ''), actor, targetId),
          0
        );
    },
    recordAuthEvents(events) {
      return writeTransaction(() => {
        for (const event of events) this.recordAuthEvent(event);
      });
    },
    close: () => { changeListeners.clear(); db.close(); }
  };
}

export async function readJson(request, limit = maximumBodyBytes) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] || '')) {
    throw new LocalDataError(415, '请提交 JSON 资料');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) {
      request.resume();
      throw new LocalDataError(413, '本机保存资料超过大小限制');
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new LocalDataError(400, '无法读取 JSON 资料');
  }
}

function json(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(body));
}

function retainSettingsForWrite(data, previous) {
  const next = retainOrderSettings(data, previous);
  for (const key of ['customerTags', 'customerSources', 'costSettings', 'orderPrices', 'stockOrderPrices',
    'gptPaidPrices', 'claudePaidPrices', 'applePaidPrices', 'suppliers']) {
    if (!Object.hasOwn(next, key) && previous && Object.hasOwn(previous, key)) next[key] = previous[key];
  }
  return next;
}

function sendSensitiveConfirmation(response) {
  return json(response, 403, { error: '请先完成安全确认，再继续这项操作', code: 'SECURITY_CONFIRMATION_REQUIRED' });
}

function codeReadPage(body) {
  const { ids, version } = body;
  if (Object.keys(body).length !== 2 || !Number.isSafeInteger(version) || version < 0 ||
      !Array.isArray(ids) || ids.length < 1 || ids.length > 50 || new Set(ids).size !== ids.length ||
      ids.some(id => typeof id !== 'string' || !id.trim() || id.length > 128))
    throw new LocalDataError(400, '请核对本页账号编号及列表版本');
  return { ids, version };
}

export async function handleLocalBusiness(
  request,
  response,
  route,
  store,
  actor,
  options = {}
) {
  const { verifyManagedMailbox, publicOrigin, readOrderOwners, readOperatorLabels, isRegistrar } = options;
  try {
    const domain = route.slice('/api/local/'.length);
    if (domain === 'commerce' || domain === 'batch') response.setHeader('Cache-Control', 'private, no-store');
    const origin = publicOrigin || `http://${request.headers.host}`;
    if (
      (request.headers['sec-fetch-site'] && request.headers['sec-fetch-site'] !== 'same-origin') ||
      (request.headers.origin && request.headers.origin !== origin)
    ) {
      throw new LocalDataError(403, '仅允许从本机页面访问');
    }
    if (domain.startsWith('audit/') && domain.endsWith('/recovery')) {
      requireRecoveryManager(actor);
      response.setHeader('Cache-Control', 'private, no-store');
      const id = /^audit\/([1-9]\d*)\/recovery$/.exec(domain)?.[1];
      if (!id || !Number.isSafeInteger(Number(id))) throw new LocalDataError(400, '操作记录编号无效');
      if (request.method === 'GET') return json(response, 200, store.previewAuditRecovery(id, actor));
      if (request.method !== 'POST') throw new LocalDataError(405, '此接口只支持预览或撤回操作');
      if (request.headers.origin !== origin) throw new LocalDataError(403, '请从当前页面操作');
      return json(response, 200, store.recoverAuditOperation(id, await readJson(request, 4096), actor, request.headers['x-id-operation']));
    }
    if (domain === 'inventory/archive') {
      requireRecoveryManager(actor);
      response.setHeader('Cache-Control', 'private, no-store');
      if (request.method === 'GET')
        return json(response, 200, store.previewInventoryArchive(new URL(request.url, origin).searchParams.get('id'), actor));
      if (request.method !== 'POST') throw new LocalDataError(405, '此接口只支持预览或归档资料');
      if (request.headers.origin !== origin) throw new LocalDataError(403, '请从当前页面操作');
      return json(response, 200, store.archiveInventory(await readJson(request, 4096), actor, request.headers['x-id-operation']));
    }
    if (domain === 'inventory/extraction-receipt' || domain === 'tools/mailbox-pool/delivery-receipt') {
      const extraction = domain === 'inventory/extraction-receipt';
      if (!extraction || actor) requireRecoveryManager(actor);
      response.setHeader('Cache-Control', 'private, no-store');
      if (request.method !== 'GET') throw new LocalDataError(405, '此接口只支持读取原操作回执');
      const operationId = request.headers['x-id-operation'];
      return json(response, 200, extraction ? store.inventoryExtractionReceipt(actor, operationId) :
        store.managedMailboxDeliveryReceipt(actor, operationId));
    }
    if (route === columnPreferencesRoute) {
      response.setHeader('Cache-Control', 'private, no-store');
      if (request.method !== 'PATCH') throw new LocalDataError(405, '列设置接口不支持此操作');
      if (request.headers.origin !== origin) throw new LocalDataError(403, '仅允许从当前页面保存列设置');
      return json(response, 200, store.saveColumnPreference(await readJson(request, 4096), actor));
    }
    if (domain === ordersPageDomain || domain === inventoryPageDomain) {
      response.setHeader('Cache-Control', 'private, no-store');
      const roles = domain === ordersPageDomain ? ordersPageRoles : ['admin', 'super'];
      if (actor && !roles.includes(actor.role)) throw new LocalDataError(403, '当前账号无权查看此列表');
      if (request.method !== 'POST') throw new LocalDataError(405, '此接口仅支持分页查询');
      if (request.headers.origin !== origin) throw new LocalDataError(403, '仅允许从当前页面查询');
      const params = businessListQuery(domain, await readJson(request, 8192));
      if (!params) throw new LocalDataError(400, '请核对列表筛选条件');
      return json(response, 200, store.businessList(domain, params, actor, readOperatorLabels));
    }
    if (domain === 'renewal-sidebar') {
      response.setHeader('Cache-Control', 'private, no-store');
      if (actor && !['admin', 'super'].includes(actor.role))
        throw new LocalDataError(403, '当前账号无权查看续费提醒数量');
      if (request.method !== 'GET') throw new LocalDataError(405, '续费提醒仅支持读取');
      return json(response, 200, renewalSidebar(store));
    }
    if (domain === 'order-completion') {
      response.setHeader('Cache-Control', 'private, no-store');
      requireCompletionActor(actor);
      if (request.method === 'GET')
        return json(response, 200, store.orderCompletionView(actor, new URL(request.url, origin).searchParams, readOrderOwners));
      if (request.method !== 'POST') throw new LocalDataError(405, '不支持此补全操作');
      if (request.headers.origin !== origin) throw new LocalDataError(403, '仅允许从当前页面保存补全资料');
      return json(response, 200, store.saveOrderCompletion(actor, await readJson(request), readOrderOwners,
        request.headers['x-id-operation']));
    }
    if (domain === 'claude-history-intake') {
      response.setHeader('Cache-Control', 'private, no-store');
      if (!actor?.id || !['admin', 'super'].includes(actor.role))
        throw new LocalDataError(403, '只有管理员可以进行 Claude 历史入库');
      if (request.method !== 'POST') throw new LocalDataError(405, '不支持此历史入库操作');
      if (request.headers.origin !== origin) throw new LocalDataError(403, '仅允许从当前页面操作');
      const body = await readJson(request);
      if (!body || typeof body !== 'object' || Array.isArray(body))
        throw new LocalDataError(400, '请核对历史入库资料');
      const { mode, ...input } = body;
      if (mode === 'preview') return json(response, 200, store.previewClaudeHistory(input));
      if (mode === 'confirm') return json(response, 200, store.saveClaudeHistory(input, actor));
      if (mode === 'sales-candidates') return json(response, 200, store.claudeHistoricalSales());
      if (mode === 'record-sale') return json(response, 200, store.saveClaudeHistoricalSale(input, actor));
      throw new LocalDataError(400, '请选择预检或确认入库');
    }
    if (domain === 'tenant-owner-transfer') {
      if (!actor?.id || !['admin', 'super'].includes(actor.role))
        throw new LocalDataError(403, '只有管理员可以转交租户归属');
      response.setHeader('Cache-Control', 'private, no-store');
      if (request.method === 'GET')
        return json(response, 200, store.tenantOwnerTransferView(new URL(request.url, origin).searchParams.get('tenantId')));
      if (request.method !== 'POST') throw new LocalDataError(405, '不支持此归属操作');
      if (request.headers.origin !== origin) throw new LocalDataError(403, '仅允许从当前页面转交归属');
      return json(response, 200, store.transferTenantOwner(await readJson(request), actor, readOrderOwners));
    }
    if (domain === 'tools/mailbox-delivery') {
      if (!actor?.id || !['admin', 'super'].includes(actor.role)) throw new LocalDataError(403, '只有管理员可以使用邮箱复制设置');
      response.setHeader('Cache-Control', 'private, no-store');
      if (request.method === 'GET') return json(response, 200, store.mailboxDeliverySettings(actor));
      if (request.headers.origin !== origin) throw new LocalDataError(403, '仅允许从当前页面操作');
      if (request.method === 'PUT') return json(response, 200, store.saveMailboxDeliverySettings(await readJson(request), actor));
      if (request.method === 'POST') {
        return json(response, 200, store.copyGoogleMailboxCredentials(await readJson(request), actor));
      }
      throw new LocalDataError(405, '不支持此邮箱复制操作');
    }
    if (domain === 'tools/mailbox-pool/registration-access') {
      if (!['admin', 'super'].includes(actor?.role) || !isRegistrar)
        throw new LocalDataError(403, '只有管理员可以分配注册收信权限');
      response.setHeader('Cache-Control', 'private, no-store');
      if (request.method === 'GET') {
        const { searchParams } = new URL(request.url, origin);
        return json(response, 200, store.registrationMailboxChoices(searchParams.get('id'), isRegistrar));
      }
      if (request.method !== 'POST') throw new LocalDataError(405, '请从邮箱池操作');
      if (request.headers.origin !== origin) throw new LocalDataError(403, '请从当前页面操作');
      const body = await readJson(request, 4096);
      if (!body || typeof body.id !== 'string' || (body.assetId !== null && typeof body.assetId !== 'string'))
        throw new LocalDataError(400, '请核对邮箱和收信授权');
      return json(response, 200, store.assignRegistrationMailbox({ ...body, action: 'registration-access' }, actor, isRegistrar));
    }
    if (domain === 'tools/mailbox-pool') {
      if (!['admin', 'super'].includes(actor?.role)) throw new LocalDataError(403, '只有管理员可以管理邮箱池');
      response.setHeader('Cache-Control', 'private, no-store');
      if (request.method === 'GET') return json(response, 200, store.loadManagedMailboxPool());
      if (request.headers.origin !== origin) throw new LocalDataError(403, '仅允许从本机页面使用');
      if (request.method === 'POST') {
        const body = await readJson(request);
        if (body?.ids !== undefined)
          return json(response, 200, store.readManagedMailboxCodePage(codeReadPage(body), actor));
        return json(response, 200, store.copyManagedMailboxCode(body?.id, actor));
      }
      if (request.method === 'PUT') {
        const body = await readJson(request);
        if (body?.action === 'rotate-delivery')
          return json(response, 200, store.rotateManagedMailboxDelivery(body, actor, request.headers['x-id-operation']));
        return json(response, 200, await store.saveVerifiedManagedMailboxPool(body, actor, verifyManagedMailbox));
      }
      throw new LocalDataError(405, '本机接口不支持此操作');
    }
    if ([savedTotpDomain, savedTotpDomain + '/code', savedTotpDomain + '/secret'].includes(domain)) {
      if (!actor) throw new LocalDataError(401, '请先登录');
      response.setHeader('Cache-Control', 'private, no-store');
      if (domain === savedTotpDomain && request.method === 'GET')
        return json(response, 200, store.loadSavedTotp(actor));
      if (request.headers.origin !== origin) throw new LocalDataError(403, '仅允许从本机页面使用');
      if (domain === savedTotpDomain && request.method === 'PUT')
        return json(response, 200, await store.saveSavedTotp(await readJson(request), actor));
      if (domain === savedTotpDomain + '/code' && request.method === 'POST') {
        const body = await readJson(request);
        if (body?.ids !== undefined)
          return json(response, 200, await store.readSavedTotpCodePage(codeReadPage(body), actor));
        return json(response, 200, await store.useSavedTotp(body?.id, actor));
      }
      if (domain === savedTotpDomain + '/secret' && request.method === 'POST') {
        return json(response, 200, store.revealSavedTotp(await readJson(request), actor));
      }
      throw new LocalDataError(405, '本机接口不支持此操作');
    }
    if (domain === bitBrowserAddressDomain && actor && !canManageManualRenewals(actor))
      throw new LocalDataError(403, '无权管理地址');
    if (actor?.role && [bitBrowserConnectionDomain, bitBrowserProxyDomain, bitBrowserWindowDomain].includes(domain) &&
        (!managesBusiness(actor) || actor.active === false))
      throw new LocalDataError(403, '无权使用此工作台接口');
    if (domain === nativeWorkbenchDomain) {
      response.setHeader('Cache-Control', 'private, no-store');
      if (publicOrigin && !actor?.id) throw new LocalDataError(401, '请先登录');
      const effectiveActor = actor?.id ? actor : localToolboxActor;
      if (request.headers.origin && request.headers.origin !== origin) throw new LocalDataError(403, '仅允许从当前页面操作');
      const url = new URL(request.url, origin);
      const action = url.searchParams.get('action') || '';
      if (action === 'renewals' || action === 'renewal-record') {
        if (!actor?.id) throw new LocalDataError(401, '请先登录');
        if (!canManageManualRenewals(actor)) throw new LocalDataError(403, '无权管理续费登记');
        if (!isManualRenewalRequest(request.method, url.searchParams))
          throw new LocalDataError(405, '续费登记不支持此操作');
        if (action === 'renewals') {
          return json(response, 200, store.listManualRenewals(url.searchParams, actor));
        }
        if (request.headers.origin !== origin) throw new LocalDataError(403, '请从当前页面提交');
        return json(response, 200, store.saveManualRenewalRecord(await readJson(request, 16_384), actor));
      }
      if (actor && (!managesBusiness(actor) || actor.active === false)) throw new LocalDataError(403, '无权使用此工作台接口');
      if (request.method === 'GET') {
        if (action === 'preferences') {
          return json(response, 200, store.loadNativeWorkbenchPreferences(effectiveActor));
        }
        const search = url.searchParams.get('search') || '';
        const status = url.searchParams.get('status') || '';
        return json(response, 200, store.loadNativeWorkbenchAccounts({ search, status }, effectiveActor));
      }
      if (request.method === 'POST') {
        const body = await readJson(request);
        if (publicOrigin && (action === 'launch' || action === 'close' || (action === 'update-json' && body?.autoLaunch))) {
          return json(response, 503, {
            code: 'CLOUD_WORKBENCH_PAUSED',
            error: '正式站云端操作窗暂不可用，仍可保存账号资料和凭据'
          });
        }
        if (action === 'preferences') {
          return json(response, 200, store.saveNativeWorkbenchPreferences(body, effectiveActor));
        }
        if (action === 'launch') {
          return json(response, 200, await store.launchNativeWorkbenchBrowser(body, effectiveActor));
        }
        if (action === 'close') {
          return json(response, 200, store.closeNativeWorkbenchBrowser(body, effectiveActor));
        }
        if (action === 'update-json') {
          return json(response, 200, await store.updateNativeWorkbenchJson(body, effectiveActor));
        }
        if (action === 'note') {
          return json(response, 200, store.updateNativeWorkbenchNote(body, effectiveActor));
        }
        if (action === 'delete') {
          return json(response, 200, store.deleteNativeWorkbenchAccount(body, effectiveActor));
        }
        return json(response, 200, store.saveNativeWorkbenchAccount(body, effectiveActor));
      }
      throw new LocalDataError(405, '代充工作台接口不支持该操作');
    }
    if (domain === bitBrowserWindowDomain) {
      if (!actor?.id) throw new LocalDataError(401, '请先登录');
      response.setHeader('Cache-Control', 'private, no-store');
      if (request.headers.origin !== origin) throw new LocalDataError(403, '仅允许从当前页面操作');
      if (request.method === 'POST') return json(response, 200, store.loadBitBrowserWindow(await readJson(request), actor));
      if (request.method === 'PUT') return json(response, 200, store.saveBitBrowserWindow(await readJson(request), actor));
      throw new LocalDataError(405, '原窗口接口不支持该操作');
    }
    if (request.method === 'PATCH' && Object.hasOwn(bitBrowserDefaultKeys, domain)) {
      if (!actor?.id) throw new LocalDataError(401, '请先登录');
      if (request.headers.origin !== origin) throw new LocalDataError(403, '仅允许从当前页面操作');
      response.setHeader('Cache-Control', 'private, no-store');
      return json(response, 200, store.saveBitBrowserDefault(domain, await readJson(request), actor));
    }
    if (domain === bitBrowserProxyDomain) {
      if (!actor?.id) throw new LocalDataError(401, '请先登录');
      response.setHeader('Cache-Control', 'private, no-store');
      if (request.method === 'GET') return json(response, 200, store.loadBitBrowserProxies(actor));
      if (request.headers.origin !== origin) throw new LocalDataError(403, '仅允许从当前页面操作');
      if (request.method === 'PUT') return json(response, 200, store.saveBitBrowserProxy(await readJson(request), actor));
      if (request.method === 'POST') return json(response, 200, store.useBitBrowserProxy(await readJson(request), actor));
      throw new LocalDataError(405, '此 IP 接口不支持该操作');
    }
    if (domain === bitBrowserConnectionDomain && request.method === 'POST') {
      if (!actor?.id) throw new LocalDataError(401, '请先登录');
      if (request.headers.origin !== origin) throw new LocalDataError(403, '仅允许从本机页面使用');
      response.setHeader('Cache-Control', 'private, no-store');
      return json(response, 200, store.useBitBrowserConnectionSecrets(await readJson(request), actor));
    }
    if (request.method === 'GET') {
      if (domain === 'toolbox') return json(response, 200, store.loadToolbox(actor));
      if (domain === bitBrowserConnectionDomain) {
        response.setHeader('Cache-Control', 'private, no-store');
        if (actor?.id) response.setHeader('X-ID-BitBrowser-Token-Storage', 'enabled');
        return json(response, 200, store.loadBitBrowserConnections(actor));
      }
      if (domain === bitBrowserAddressDomain) {
        const { searchParams } = new URL(request.url, origin);
        return json(response, 200, store.listBitBrowserAddresses(searchParams, actor));
      }
      if (domain === 'audit/page') {
        const { searchParams } = new URL(request.url, origin);
        if (searchParams.get('view') === 'recovery') {
          requireRecoveryManager(actor);
          response.setHeader('Cache-Control', 'private, no-store');
        }
        return json(response, 200, store.auditPage(searchParams));
      }
    if (domain === 'inventory') {
        response.setHeader('Cache-Control', 'private, no-store');
        if (actor?.role === 'registrar') return json(response, 200, registrarInventory(store.load(domain), actor));
        return json(response, 200, store.inventorySnapshot(actor));
      }
      if (domain === 'commerce') return json(response, 200, commerceForActor(store, store.load(domain), actor, true));
      if (domain === 'appleBalance' && actor?.role === 'finance') {
        const { version, data } = store.load(domain);
        const allocations = (data?.allocations || []).map(({ orderId, appleIdId, amount, returned }) =>
          ({ orderId, appleIdId, amount, returned }));
        const refunds = (data?.refunds || []).map(({ id, orderId, amount, status }) => ({ id, orderId, amount, status }));
        return json(response, 200, { version, data: { allocations, refunds, wallets: [], movements: [] } });
      }
      return json(response, 200, domain === 'audit' ? store.audit() : store.load(domain));
    }
    if (request.method !== 'PUT') throw new LocalDataError(405, '本机接口不支持此操作');
    if (request.headers.origin !== origin) {
      throw new LocalDataError(403, '仅允许从本机页面保存');
    }
    const body = await readJson(request);
    const writeOptions = { ...options, confirmFeeAndPriceSettings: () => options.confirmFeeAndPriceSettings?.(request) ?? true };
    if (domain === 'batch') {
      const entries = await saveHttpWrites(store, body, actor, request.headers['x-id-operation'], writeOptions);
      return json(response, 200, entries.map((entry) =>
        entry.domain === 'commerce' ? commerceForActor(store, entry, actor) : entry));
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new LocalDataError(400, '保存资料格式不正确');
    }
    if (domain === 'inventory/usage-correction') return json(response, 200, store.saveInventoryUsageCorrection(body, actor));
    if (domain === 'inventory/account-lifecycle') return json(response, 200, store.saveAccountLifecycle(body, actor));
    if (domain === 'toolbox') return json(response, 200, store.saveToolbox(body, actor));
    if (domain === bitBrowserConnectionDomain) {
      if ((Object.hasOwn(body, 'interfaceToken') || Object.hasOwn(body, 'staticProxyCredentials')) && !actor?.id)
        throw new LocalDataError(401, '请先登录再保存连接凭据');
      if (actor?.id) response.setHeader('X-ID-BitBrowser-Token-Storage', 'enabled');
      return json(response, 200, store.saveBitBrowserConnection(body, actor));
    }
    if (domain === bitBrowserAddressDomain) {
      return json(response, 200, store.saveBitBrowserAddresses(body, actor));
    }
    const deltaResponse = {};
    const [entry, ...related] = await saveHttpWrites(store, [{ ...body, domain }], actor,
      request.headers['x-id-operation'], writeOptions, deltaResponse);
    const inventory = related.find(item => item.domain === 'inventory');
    const appleBalance = related.find(item => item.domain === 'appleBalance');
    const result = {
      version: entry.version, data: entry.data,
      ...(entry.accountSummaries && { accountSummaries: entry.accountSummaries, commerceVersion: entry.commerceVersion }),
      ...(entry.usageReview && { usageReview: entry.usageReview }),
      ...(inventory && { inventory }),
      ...(appleBalance && { appleBalance })
    };
    const snapshot = entry.domain === 'commerce' ? commerceForActor(store, result, actor) : result;
    const delta = deltaResponse.before && entry.version === body.version + 1 &&
      documentDelta(domain, deltaResponse.before, snapshot.data);
    if (delta) {
      const { data, ...metadata } = snapshot;
      return json(response, 200, { ...metadata, delta });
    }
    return json(response, 200, snapshot);
  } catch (error) {
    if (response.destroyed) return;
    if (error instanceof LocalDataError && error.code === 'SECURITY_CONFIRMATION_REQUIRED')
      return sendSensitiveConfirmation(response);
    if (error instanceof TenantCardError) return json(response, error.status, { error: error.message, matches: error.matches });
    if (
      error instanceof LocalDataError ||
      error instanceof WriteOperationError ||
      error instanceof TenantOwnerTransferError ||
      error instanceof OrderCompletionError ||
      error instanceof ClaudeHistoryIntakeError ||
      error instanceof AccountLifecycleError ||
      error instanceof InventoryArchiveError ||
      error instanceof RelayClaimError ||
      error instanceof BitBrowserAddressError ||
      error instanceof BitBrowserConnectionError ||
      error instanceof BitBrowserWindowError ||
      error instanceof SavedTotpError ||
      error instanceof MailboxPoolError ||
      error instanceof ManualRenewalError ||
      error instanceof NativeWorkbenchError ||
      error instanceof NativeBrowserError
    )
      return json(response, error.status, { error: error.message });
    return json(response, 500, { error: '本机数据读写失败，请重试' });
  }
}
