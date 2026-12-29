// SPDX-License-Identifier: Apache-2.0
// 실제 로컬 Canton 노드에 붙어서 확인한다. 먼저 scripts/sandbox.sh를 실행해야 한다.
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { Ledger } from '../src/ledger.mjs'
import { bootstrap, DemoBeneficiary } from '../src/localnet.mjs'
import { requestIdFromKey } from '../src/model.mjs'
import { createConnectorServer } from '../src/server.mjs'
import { CORE, TOKEN, TransferService } from '../src/service.mjs'

const token = 'local-test-token-'.repeat(3)
let ledger, config, service, beneficiary, server, base

const api = async (method, path, body, auth = token) => {
  const res = await fetch(base + path, {
    method,
    headers: { authorization: `Bearer ${auth}`, 'content-type': 'application/json' },
    body: body && JSON.stringify(body),
  })
  const text = await res.text()
  return { status: res.status, text, json: res.headers.get('content-type').includes('json') ? JSON.parse(text) : null }
}
const ok = 'FactConfirmed'
const transfer = (key, extra = {}) => ({
  idempotencyKey: key, asset: 'USDC', amountAtomic: '25500000', decimals: 6, purpose: 'FamilySupport',
  facts: { customerIdentified: ok, sanctionsClear: ok, travelRuleData: ok, counterpartyConfirmed: ok, businessRegistered: ok },
  valuations: [{ currency: 'KRW', value: '1400000', valuedAt: new Date(Date.now() - 60_000).toISOString() }],
  ...extra,
})
const balance = async (party) => (await ledger.active(party, [TOKEN + 'Token']))
  .filter((c) => c.argument.holding.owner === party)
  .reduce((sum, c) => sum + Number(c.argument.holding.amount), 0)

before(async () => {
  ledger = new Ledger(process.env.CBT_LEDGER_URL ?? 'http://127.0.0.1:17575')
  config = await bootstrap(ledger)
  service = new TransferService(ledger, config)
  beneficiary = new DemoBeneficiary(ledger, config.beneficiary)
  server = createConnectorServer(service, token)
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${server.address().port}`
})
after(() => server?.close())

describe('connector against a real Canton node', () => {
  test('completes a transfer, reports it, and exports one stable import file', async () => {
    const created = await api('POST', '/v1/transfers', transfer('happy'))
    assert.equal(created.status, 200, created.text)
    assert.equal(created.json.state, 'SUBMITTED')
    const id = created.json.requestId
    assert.equal((await service.advance(id)).state, 'SUBMITTED', 'must wait for the beneficiary')
    await beneficiary.approve(id)
    assert.equal((await service.advance(id)).state, 'CONFIRMED')
    const got = (await api('GET', '/v1/transfers?idempotencyKey=happy')).json
    assert.equal(got.state, 'CONFIRMED')
    assert.ok(got.ledgerUpdateId)
    assert.equal(await balance(config.beneficiary), 25.5)

    const report = (await api('GET', '/v1/reports')).json.find((r) => r.requestId === id)
    assert.equal(report.status, 'COMPLETED')
    assert.equal(report.ledgerUpdateId, got.ledgerUpdateId)
    assert.deepEqual(report.assessments.map((a) => a.outcome), ['Satisfied', 'Satisfied'])
    const csv = await api('GET', `/v1/reports/import-csv?requestId=${id}`)
    assert.match(csv.text, /,out,USDC,6,25500000,CANTON,/)
    assert.equal(csv.text, (await api('GET', `/v1/reports/import-csv?requestId=${id}`)).text)
  })

  test('repeating a request, even concurrently, creates one transfer', async () => {
    const results = await Promise.all([1, 2, 3].map(() => api('POST', '/v1/transfers', transfer('repeat'))))
    assert.deepEqual(new Set(results.map((r) => r.status)), new Set([200]))
    const id = requestIdFromKey('repeat')
    const rows = await ledger.active(config.originator, [CORE + 'TransferRequest'])
    assert.equal(rows.filter((c) => c.argument.transfer.requestId === id).length, 1)
    const changed = await api('POST', '/v1/transfers', transfer('repeat', { amountAtomic: '1000000' }))
    assert.equal(changed.status, 409)
  })

  test('rejection, unmet rules and missing facts never move funds', async () => {
    const before = await balance(config.beneficiary)
    await api('POST', '/v1/transfers', transfer('reject'))
    await beneficiary.reject(requestIdFromKey('reject'))
    assert.equal((await api('GET', '/v1/transfers?idempotencyKey=reject')).json.state, 'FAILED')

    await api('POST', '/v1/transfers', transfer('limit', { amountAtomic: '500000001' }))
    await beneficiary.approve(requestIdFromKey('limit'))
    assert.equal((await service.advance(requestIdFromKey('limit'))).reason, 'RulesNotSatisfied')

    await api('POST', '/v1/transfers', transfer('unknown', { facts: {} }))
    await beneficiary.approve(requestIdFromKey('unknown'))
    assert.equal((await service.advance(requestIdFromKey('unknown'))).reason, 'RulesIndeterminate')
    assert.equal(await balance(config.beneficiary), before)
  })

  test('an overdue transfer closes as failed and its reserved funds come back', async () => {
    const quick = new TransferService(ledger, { ...config, stepMs: 2_500 })
    const start = await balance(config.originator)
    const { requestId: unanswered } = await quick.create(transfer('unanswered'))
    const { requestId: reserved } = await quick.create(transfer('reserved'))
    await beneficiary.approve(reserved)
    // 예약까지만 하고 실행하지 않은 상태를 만든다
    const approved = await quick.find(reserved)
    await ledger.exercise(config.originator, CORE + 'ApprovedTransfer', approved.contractId,
      'ApprovedTransfer_Assess', { actor: config.originator })
    await quick.allocate(await quick.find(reserved))
    assert.ok(await quick.findAllocation(reserved))
    const settleBefore = Date.parse((await quick.find(reserved)).argument.transfer.settleBefore)
    await new Promise((r) => setTimeout(r, settleBefore - Date.now() + 500))
    await quick.advanceAll((id, e) => { throw e })
    for (const id of [unanswered, reserved]) {
      const { state, reason } = await quick.get(id)
      assert.deepEqual({ state, reason }, { state: 'FAILED', reason: 'Expired' })
    }
    assert.equal(await quick.findAllocation(reserved), null)
    assert.equal(await balance(config.originator), start)
  })

  test('records and allocations made by others are ignored', async () => {
    const { requestId } = await service.create(transfer('forged'))
    const real = await service.find(requestId)
    const forged = (corridor, attestedBy) => ledger.create(config.beneficiary, CORE + 'ClosedTransfer', {
      corridor, transfer: real.argument.transfer, assessments: [], reason: { tag: 'Expired', value: {} }, attestedBy,
    })
    // 우리 협약을 사칭한 기록은 원장이 거부한다
    await assert.rejects(forged(config.corridor, [config.beneficiary]), /ledger request failed/)
    // 역할을 뒤집어 자기가 송금 사업자라고 적은 기록은 원장에 남지만 연결기가 무시한다
    await forged({ ...config.corridor, originator: config.beneficiary, beneficiary: config.originator }, [config.beneficiary])
    assert.equal((await service.get(requestId)).state, 'SUBMITTED')
    assert.ok(!(await service.reports()).some((r) => r.requestId === requestId))
  })

  test('cancel works before settlement and never pretends afterwards', async () => {
    await api('POST', '/v1/transfers', transfer('cancel'))
    const body = { idempotencyKey: 'cancel' }
    assert.equal((await api('POST', '/v1/transfers/cancel', body)).json.state, 'CANCELLED')
    assert.equal((await api('POST', '/v1/transfers/cancel', { idempotencyKey: 'happy' })).json.state, 'CONFIRMED')
  })

  test('refuses bad tokens, unknown routes and unknown transfers', async () => {
    assert.equal((await api('GET', '/v1/reports', undefined, 'wrong')).status, 401)
    assert.equal((await api('GET', '/v1/nope')).status, 404)
    assert.equal((await api('GET', '/v1/transfers?idempotencyKey=never')).status, 404)
  })

  test('reports carry no key text and CSV covers closed transfers', async () => {
    const csv = (await api('GET', '/v1/reports?format=csv')).text
    assert.match(csv, /RulesIndeterminate/)
    assert.match(csv, /RejectedByBeneficiary,CounterpartyMismatch/)
    assert.doesNotMatch(csv, /happy|repeat/)
  })
})
