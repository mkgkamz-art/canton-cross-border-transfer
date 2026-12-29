// SPDX-License-Identifier: Apache-2.0
// 송금 사업자 쪽 업무. 수취 사업자의 승인은 여기서 대신하지 않는다.
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { RequestError, decimalToAtomic, parseCreate, reasonOf, stateOf, toReport } from './model.mjs'

export const CORE = '#cbt-core:CrossBorder.Transfer:'
const STAGES = ['TransferRequest', 'ApprovedTransfer', 'AssessedTransfer', 'TransferReceipt', 'ClosedTransfer']
const FACTORY = '#splice-api-token-allocation-instruction-v1:Splice.Api.Token.AllocationInstructionV1:AllocationFactory'
const TOKEN = '#splice-test-token-v1:Splice.Testing.Tokens.TestTokenV1:'
const NO_EXTRA = { context: { values: {} }, meta: { values: {} } }
const MINUTE = 60_000
/** 단계마다 넘기면 만료되는 기한 */
const DEADLINE = {
  TransferRequest: 'respondBefore',
  ApprovedTransfer: 'allocateBefore',
  AssessedTransfer: 'settleBefore',
}

export class TransferService {
  /** config: { originator, admin, corridorCid, corridor, assets, stepMs? } stepMs는 단계별 기한 간격이다 */
  constructor(ledger, config) {
    this.ledger = ledger
    this.config = config
    this.locks = new Map()
  }

  /** 같은 건을 두 요청이 동시에 바꾸지 못하게 순서를 세운다. */
  async exclusive(requestId, work) {
    const previous = this.locks.get(requestId) ?? Promise.resolve()
    const current = previous.catch(() => {}).then(work)
    this.locks.set(requestId, current)
    try {
      return await current
    } finally {
      if (this.locks.get(requestId) === current) this.locks.delete(requestId)
    }
  }

  async all() {
    const rows = await this.ledger.active(this.config.originator, STAGES.map((s) => CORE + s))
    // 남이 만든 계약도 우리를 관찰자로 적으면 조회된다. 우리가 서명한, 우리 협약의 건만 쓴다.
    return rows.filter((c) => c.signatories.includes(this.config.originator)
      && isDeepStrictEqual(c.argument.corridor, this.config.corridor))
  }

  async find(requestId) {
    const matches = (await this.all()).filter((c) => c.argument.transfer.requestId === requestId)
    if (matches.length > 1) throw new RequestError(409, 'AMBIGUOUS_REQUEST')
    return matches[0] ?? null
  }

  async summary(found) {
    const state = stateOf(found.template, found.argument)
    const settled = state === 'CONFIRMED'
    return {
      requestId: found.argument.transfer.requestId,
      state,
      stage: found.template,
      reason: found.template === 'ClosedTransfer' ? reasonOf(found.argument) : null,
      occurredAt: settled ? found.createdAt : null,
      ledgerUpdateId: settled ? await this.ledger.updateIdAt(this.config.originator, found.offset) : null,
      sender: settled ? this.config.originator : null,
    }
  }

  async get(requestId) {
    const found = await this.find(requestId)
    if (!found) throw new RequestError(404, 'NOT_FOUND')
    return this.summary(found)
  }

  create(body) {
    const input = parseCreate(body, this.config.assets)
    return this.exclusive(input.requestId, async () => {
      const existing = await this.find(input.requestId)
      if (existing) {
        const t = existing.argument.transfer
        const same = decimalToAtomic(t.amount, 10) === decimalToAtomic(input.amount, 10) && t.purpose === input.purpose
          && t.instrumentId.id === input.instrumentId.id && t.instrumentId.admin === input.instrumentId.admin
        if (!same) throw new RequestError(409, 'IDEMPOTENCY_KEY_REUSED')
        return this.summary(existing)
      }
      // 원장 시각이 이 PC보다 조금 늦어도 "미래 요청"으로 거부되지 않게 여유를 둔다.
      const now = Date.now()
      const stepMs = this.config.stepMs ?? 60 * MINUTE
      const at = (step) => new Date(now + step * stepMs).toISOString()
      const result = await this.ledger.exercise(
        this.config.originator, CORE + 'Corridor', this.config.corridorCid, 'Corridor_RequestTransfer',
        {
          transfer: {
            requestId: input.requestId,
            originatorCustomerRef: randomUUID(),
            beneficiaryCustomerRef: randomUUID(),
            evidenceRef: randomUUID(),
            purpose: input.purpose,
            instrumentId: input.instrumentId,
            amount: input.amount,
            requestedAt: new Date(now - 5_000).toISOString(),
            respondBefore: at(1),
            allocateBefore: at(2),
            settleBefore: at(3),
          },
          valuations: input.valuations,
          originatorFacts: input.facts,
        },
        { commandId: `create-${input.requestId}` },
      )
      return this.summary(result.created.find((c) => c.template === 'TransferRequest'))
    })
  }

  /** 수취 사업자의 승인 이후 송금 사업자가 할 일을 한 단계씩 진행한다. */
  advance(requestId) {
    return this.exclusive(requestId, async () => {
      let found = await this.find(requestId)
      if (!found) throw new RequestError(404, 'NOT_FOUND')
      const { originator } = this.config
      if (this.isOverdue(found)) return this.summary(await this.expire(found))
      if (found.template === 'ApprovedTransfer') {
        await this.ledger.exercise(originator, CORE + 'ApprovedTransfer', found.contractId,
          'ApprovedTransfer_Assess', { actor: originator })
        found = await this.find(requestId)
      }
      if (found.template === 'AssessedTransfer') {
        const allocationCid = await this.findAllocation(requestId) ?? await this.allocate(found)
        await this.ledger.exercise(originator, CORE + 'AssessedTransfer', found.contractId,
          'AssessedTransfer_Execute', { allocationCid, extraArgs: NO_EXTRA })
        found = await this.find(requestId)
      }
      return this.summary(found)
    })
  }

  isOverdue({ template, argument }) {
    const deadline = DEADLINE[template]
    return deadline !== undefined && Date.now() > Date.parse(argument.transfer[deadline])
  }

  /** 기한이 지난 건을 닫는다. 예약된 자금이 있으면 같은 거래에서 돌려받는다. */
  async expire(found) {
    const { originator } = this.config
    const { requestId } = found.argument.transfer
    const argument = found.template === 'AssessedTransfer'
      ? { actor: originator, allocationCid: await this.findAllocation(requestId), extraArgs: NO_EXTRA }
      : { actor: originator }
    await this.ledger.exercise(originator, CORE + found.template, found.contractId, `${found.template}_Expire`, argument)
    return this.find(requestId)
  }

  async advanceAll(onError = () => {}) {
    for (const c of await this.all()) {
      if (!['ApprovedTransfer', 'AssessedTransfer'].includes(c.template) && !this.isOverdue(c)) continue
      const { requestId } = c.argument.transfer
      await this.advance(requestId).catch((e) => onError(requestId, e))
    }
  }

  cancel(requestId) {
    return this.exclusive(requestId, async () => {
      const found = await this.find(requestId)
      if (!found) throw new RequestError(404, 'NOT_FOUND')
      const { originator } = this.config
      if (['TransferRequest', 'ApprovedTransfer', 'AssessedTransfer'].includes(found.template)) {
        const argument = found.template === 'AssessedTransfer'
          ? { allocationCid: await this.findAllocation(requestId), extraArgs: NO_EXTRA }
          : {}
        await this.ledger.exercise(originator, CORE + found.template, found.contractId,
          `${found.template}_Withdraw`, argument)
        return this.summary(await this.find(requestId))
      }
      // 이미 끝난 건은 취소된 척하지 않고 현재 상태를 그대로 알린다.
      return this.summary(found)
    })
  }

  async reports() {
    const done = (await this.all()).filter((c) => ['TransferReceipt', 'ClosedTransfer'].includes(c.template))
    done.sort((a, b) => a.offset - b.offset)
    return Promise.all(done.map(async (c) =>
      toReport(c, await this.ledger.updateIdAt(this.config.originator, c.offset))))
  }

  /** 요청 ID만 같은 다른 예약을 집지 않도록 명세 전체와 발행자 서명을 비교한다. */
  async findAllocation(requestId) {
    const found = await this.find(requestId)
    if (!found) return null
    const expected = allocationFor(found.argument)
    const rows = await this.ledger.active(this.config.originator, [TOKEN + 'TokenAllocation'])
    return rows.find((c) => c.signatories.includes(expected.transferLeg.instrumentId.admin)
      && isDeepStrictEqual(withoutNulls(c.argument.allocation), withoutNulls(expected)))?.contractId ?? null
  }

  // 시험용 토큰 전용. 실제 토큰은 발행자의 레지스트리 API에서 factory와 context를 받아야 한다.
  async allocate(found) {
    const { originator, admin } = this.config
    const { transfer } = found.argument
    const [rules] = await this.ledger.active(admin, [TOKEN + 'TokenRules'], { blobs: true })
    const holdings = (await this.ledger.active(originator, [TOKEN + 'Token']))
      .filter((h) => h.argument.holding.owner === originator
        && h.argument.holding.instrumentId.id === transfer.instrumentId.id
        && h.argument.holding.instrumentId.admin === transfer.instrumentId.admin)
    await this.ledger.exercise(originator, FACTORY, rules.contractId, 'AllocationFactory_Allocate', {
      expectedAdmin: admin,
      allocation: allocationFor(found.argument),
      requestedAt: transfer.requestedAt,
      inputHoldingCids: holdings.map((h) => h.contractId),
      extraArgs: NO_EXTRA,
    }, {
      disclosed: [{
        templateId: rules.templateId,
        contractId: rules.contractId,
        createdEventBlob: rules.blob,
        synchronizerId: rules.synchronizerId,
      }],
    })
    return this.findAllocation(transfer.requestId)
  }
}

/** 원장은 비어 있는 선택 항목을 응답에서 뺀다. 비교할 때만 null을 없앤다. */
const withoutNulls = (value) => JSON.parse(JSON.stringify(value, (_, v) => (v === null ? undefined : v)))

/** Daml의 allocationSpecification과 같은 내용 */
export function allocationFor({ transfer, corridor }) {
  const meta = { values: {} }
  return {
    settlement: {
      executor: corridor.originator,
      settlementRef: { id: transfer.requestId, cid: null },
      requestedAt: transfer.requestedAt,
      allocateBefore: transfer.allocateBefore,
      settleBefore: transfer.settleBefore,
      meta,
    },
    transferLegId: 'cross-border-transfer',
    transferLeg: {
      sender: corridor.originator,
      receiver: corridor.beneficiary,
      amount: transfer.amount,
      instrumentId: transfer.instrumentId,
      meta,
    },
  }
}

export { NO_EXTRA, TOKEN }
