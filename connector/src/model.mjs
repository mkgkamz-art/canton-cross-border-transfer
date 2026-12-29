// SPDX-License-Identifier: Apache-2.0
// 원장이나 네트워크를 모르는 순수 함수만 둔다.
import { createHash } from 'node:crypto'

export class RequestError extends Error {
  constructor(status, code) {
    super(code)
    this.status = status
    this.code = code
  }
}

const invalid = (code) => { throw new RequestError(400, code) }

/** 같은 멱등키는 언제나 같은 요청 ID가 된다. 키 원문은 원장에 남지 않는다. */
export function requestIdFromKey(key) {
  if (typeof key !== 'string' || key.length < 1 || key.length > 256) invalid('INVALID_IDEMPOTENCY_KEY')
  const h = createHash('sha256').update('cbt-request:' + key).digest('hex')
  const variant = ((parseInt(h[16], 16) & 0x3) | 0x8).toString(16)
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`
}

const DAML_SCALE = 10
const DAML_INTEGER_DIGITS = 28

/** 정수 문자열 -> Daml Decimal. 표현할 수 없으면 반올림하지 않고 거부한다. */
export function atomicToDecimal(atomic, decimals) {
  if (typeof atomic !== 'string' || !/^\d{1,78}$/.test(atomic)) invalid('INVALID_AMOUNT')
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 30) invalid('INVALID_DECIMALS')
  const digits = atomic.padStart(decimals + 1, '0')
  const whole = digits.slice(0, digits.length - decimals).replace(/^0+(?=\d)/, '')
  const fraction = digits.slice(digits.length - decimals).replace(/0+$/, '')
  if (fraction.length > DAML_SCALE) invalid('AMOUNT_NOT_REPRESENTABLE')
  if (whole.length > DAML_INTEGER_DIGITS) invalid('AMOUNT_TOO_LARGE')
  if (whole === '0' && fraction === '') invalid('INVALID_AMOUNT')
  return fraction === '' ? `${whole}.0` : `${whole}.${fraction}`
}

/** Daml Decimal -> 정수 문자열. 자릿수가 모자라면 버리지 않고 거부한다. */
export function decimalToAtomic(decimal, decimals) {
  const m = /^(\d+)(?:\.(\d+))?$/.exec(decimal)
  if (!m) invalid('INVALID_AMOUNT')
  const fraction = (m[2] ?? '').replace(/0+$/, '')
  if (fraction.length > decimals) invalid('AMOUNT_NOT_REPRESENTABLE')
  return (m[1] + fraction.padEnd(decimals, '0')).replace(/^0+(?=\d)/, '')
}

export const PURPOSES = [
  'GoodsPayment', 'ServicePayment', 'FamilySupport', 'EducationExpense',
  'OwnAccountTransfer', 'InvestmentTransfer', 'OtherPurpose',
]
const FACT_FIELDS = [
  'customerIdentified', 'sanctionsClear', 'travelRuleData',
  'counterpartyConfirmed', 'businessRegistered',
]
const FACT_VALUES = ['FactConfirmed', 'FactDenied', 'FactUnknown']

function onlyKeys(object, allowed, code) {
  if (object === null || typeof object !== 'object' || Array.isArray(object)) invalid(code)
  // 모르는 항목을 조용히 버리면 개인정보가 들어와도 알 수 없으므로 거부한다.
  for (const key of Object.keys(object)) if (!allowed.includes(key)) invalid(`UNKNOWN_FIELD:${key.slice(0, 40)}`)
  return object
}

/** 빠진 사실은 확인된 것으로 보지 않고 FactUnknown으로 채운다. */
export function parseFacts(input) {
  onlyKeys(input, FACT_FIELDS, 'INVALID_FACTS')
  return Object.fromEntries(FACT_FIELDS.map((field) => {
    const value = input[field] ?? 'FactUnknown'
    if (!FACT_VALUES.includes(value)) invalid('INVALID_FACTS')
    return [field, value]
  }))
}

export function parseCreate(body, assets) {
  onlyKeys(body, ['idempotencyKey', 'asset', 'amountAtomic', 'decimals', 'purpose', 'facts', 'valuations'], 'INVALID_BODY')
  const asset = Object.hasOwn(assets, body.asset) ? assets[body.asset] : invalid('UNSUPPORTED_ASSET')
  if (body.decimals !== asset.decimals) invalid('DECIMALS_MISMATCH')
  if (!PURPOSES.includes(body.purpose)) invalid('INVALID_PURPOSE')
  if (!Array.isArray(body.valuations ?? [])) invalid('INVALID_VALUATIONS')
  const valuations = (body.valuations ?? []).map((v) => {
    onlyKeys(v, ['currency', 'value', 'valuedAt'], 'INVALID_VALUATIONS')
    if (!/^[A-Z]{3}$/.test(v.currency) || typeof v.value !== 'string'
      || !/^\d{1,28}(\.\d{1,10})?$/.test(v.value) || Number.isNaN(Date.parse(v.valuedAt))) invalid('INVALID_VALUATIONS')
    return { currency: v.currency, value: v.value, valuedAt: new Date(v.valuedAt).toISOString() }
  })
  return {
    requestId: requestIdFromKey(body.idempotencyKey),
    amount: atomicToDecimal(body.amountAtomic, body.decimals),
    instrumentId: asset.instrumentId,
    purpose: body.purpose,
    facts: parseFacts(body.facts ?? {}),
    valuations,
  }
}

/** 원장 계약 종류 -> 외부에 알리는 상태 */
export function stateOf(template, argument) {
  switch (template) {
    case 'TransferRequest': return 'SUBMITTED'
    case 'ApprovedTransfer':
    case 'AssessedTransfer': return 'PENDING'
    case 'TransferReceipt': return 'CONFIRMED'
    case 'ClosedTransfer':
      return reasonOf(argument) === 'WithdrawnByOriginator' ? 'CANCELLED' : 'FAILED'
    default: throw new Error(`unexpected template ${template}`)
  }
}

export function reasonOf(argument) {
  const reason = argument.reason
  return typeof reason === 'string' ? reason : reason.tag
}

/** 규제 보고용 중립 자료. 특정 기관의 서식이 아니다. */
export function toReport(found, updateId) {
  const { corridor, transfer, assessments } = found.argument
  const completed = found.template === 'TransferReceipt'
  return {
    schemaVersion: '1.0',
    requestId: transfer.requestId,
    status: completed ? 'COMPLETED' : 'CLOSED',
    closeReason: completed ? null : reasonOf(found.argument),
    rejectCode: completed ? null : (found.argument.reason.value ?? null),
    attestedBy: completed ? [corridor.originator, corridor.beneficiary] : found.argument.attestedBy,
    occurredAt: found.createdAt,
    ledgerUpdateId: updateId,
    corridorId: corridor.corridorId,
    corridorVersion: Number(corridor.version),
    originCountry: corridor.originCountry,
    destinationCountry: corridor.destinationCountry,
    originatorProvider: corridor.originator,
    beneficiaryProvider: corridor.beneficiary,
    originatorCustomerRef: transfer.originatorCustomerRef,
    beneficiaryCustomerRef: transfer.beneficiaryCustomerRef,
    evidenceRef: transfer.evidenceRef,
    purpose: transfer.purpose,
    instrumentAdmin: transfer.instrumentId.admin,
    instrumentId: transfer.instrumentId.id,
    amount: transfer.amount,
    assessments: assessments.map((a) => ({
      side: a.side,
      jurisdiction: a.jurisdiction,
      rulePack: `${a.packId}@${a.packVersion}`,
      outcome: a.outcome,
      findings: a.findings.map((f) => ({ ruleId: f.ruleId, outcome: f.outcome, basis: f.basis })),
    })),
  }
}

/** 쉼표, 따옴표, 줄바꿈을 감싸고 스프레드시트 수식으로 해석될 값은 무력화한다. */
export function csvCell(value) {
  let text = value === null || value === undefined ? '' : String(value)
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
}

const csv = (rows) => rows.map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n'

export function reportsToCsv(reports) {
  const columns = [
    'schemaVersion', 'requestId', 'status', 'closeReason', 'rejectCode', 'occurredAt', 'ledgerUpdateId',
    'corridorId', 'corridorVersion', 'originCountry', 'destinationCountry',
    'originatorProvider', 'beneficiaryProvider', 'originatorCustomerRef', 'beneficiaryCustomerRef',
    'evidenceRef', 'purpose', 'instrumentAdmin', 'instrumentId', 'amount',
  ]
  const rows = reports.map((r) => [
    ...columns.map((c) => r[c]),
    r.attestedBy.join(' | '),
    r.assessments.map((a) => `${a.jurisdiction}:${a.rulePack}:${a.outcome}`).join(' | '),
  ])
  return csv([[...columns, 'attestedBy', 'assessments'], ...rows])
}

/**
 * 완료 건 하나를 거래 가져오기용 CSV 한 파일로 만든다.
 * 받는 쪽이 파일 해시와 행번호로 중복을 가리므로, 여러 건을 한 파일에 묶으면
 * 다음 추출 때 같은 거래가 새 거래로 들어갈 수 있다.
 */
export function toImportCsv(report, { symbol, decimals, viewpoint }) {
  if (report.status !== 'COMPLETED') throw new Error('only completed transfers can be exported')
  const outgoing = viewpoint === report.originatorProvider
  if (!outgoing && viewpoint !== report.beneficiaryProvider) throw new Error('not a participant')
  return csv([
    ['occurred_at', 'direction', 'asset_symbol', 'asset_decimals', 'raw_amount_atomic', 'network',
      'from_address', 'to_address', 'tx_hash', 'status', 'customer_ref'],
    [report.occurredAt, outgoing ? 'out' : 'in', symbol, decimals, decimalToAtomic(report.amount, decimals),
      'CANTON', report.originatorProvider, report.beneficiaryProvider, report.ledgerUpdateId, 'confirmed',
      outgoing ? report.originatorCustomerRef : report.beneficiaryCustomerRef],
  ])
}

/** 로컬 전용 시제품이므로 루프백이 아닌 주소는 받지 않는다. */
export function requireLoopback(url) {
  const { hostname, protocol } = new URL(url)
  if (protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(hostname)) {
    throw new Error(`LOCAL_ONLY: ${hostname}`)
  }
  return url.replace(/\/$/, '')
}
