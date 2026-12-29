// SPDX-License-Identifier: Apache-2.0
// 로컬 시연 환경을 만든다. 등장하는 사업자, 고객, 토큰은 모두 가상이다.
import { CORE, TOKEN } from './service.mjs'

const PACKAGES = ['cbt-core', 'cbt-rules-kr', 'cbt-rules-demo', 'splice-test-token-v1']

/** 노드는 API를 먼저 열고 동기화 연결과 패키지 등록을 나중에 끝낸다. 둘 다 끝날 때까지 기다린다. */
export async function waitUntilReady(ledger, timeoutMs = 90_000) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    try {
      const { connectedSynchronizers } = await ledger.call('GET', '/v2/state/connected-synchronizers')
      const { vettedPackages = [] } = await ledger.call('POST', '/v2/package-vetting/list', {
        packageMetadataFilter: { packageIds: [], packageNamePrefixes: PACKAGES },
      })
      const names = new Set(vettedPackages.flatMap((v) => v.packages.map((q) => q.packageName)))
      if (connectedSynchronizers.length > 0 && PACKAGES.every((n) => names.has(n))) return
    } catch (e) {
      if (Date.now() > deadline) throw e
    }
    if (Date.now() > deadline) throw new Error('LEDGER_NOT_READY')
    await new Promise((r) => setTimeout(r, 500))
  }
}

export async function bootstrap(ledger, { balance = '1000.0' } = {}) {
  await waitUntilReady(ledger)
  const suffix = Math.random().toString(36).slice(2, 8)
  const [originator, beneficiary, admin] = await Promise.all(
    ['OriginVasp', 'DestinationVasp', 'TokenAdmin'].map((n) => ledger.allocateParty(`${n}-${suffix}`)))
  const instrumentId = { admin, id: 'TEST-USD' }
  const validFrom = new Date(Date.now() - 3_600_000).toISOString()

  await ledger.create(admin, TOKEN + 'TokenRules', { admin })
  await ledger.create([admin, originator], TOKEN + 'Token', {
    holding: { owner: originator, instrumentId, amount: balance, lock: null, meta: { values: {} } },
  })
  const korea = await ledger.create(originator, '#cbt-rules-kr:CrossBorder.Rules.Korea:KoreaRulePack', {
    publisher: originator,
    readers: [beneficiary],
    packVersion: '2026-threshold',
    validFrom,
    validUntil: '2027-02-19T15:00:00Z',
    parameters: {
      travelRuleThresholdKrw: '1000000.0',
      travelRuleBasis: 'KR AML decree, travel rule (threshold)',
      registrationBasis: 'KR foreign exchange act, virtual asset transfer registration',
      purposesNeedingReview: ['OtherPurpose'],
    },
  })
  const demo = await ledger.create(beneficiary, '#cbt-rules-demo:CrossBorder.Rules.DemoCountry:DemoRulePack', {
    publisher: beneficiary,
    readers: [originator],
    packVersion: '1',
    validFrom,
    validUntil: null,
    allowedPurposes: ['FamilySupport', 'GoodsPayment'],
    maxAmount: '500.0',
  })
  const corridor = {
    corridorId: 'KR-XA-LOCAL',
    version: '1',
    originator,
    beneficiary,
    originCountry: 'KR',
    destinationCountry: 'XA',
    originRuleCid: korea.created[0].contractId,
    destinationRuleCid: demo.created[0].contractId,
    instruments: [instrumentId],
    maxValuationAge: { microseconds: '86400000000' },
  }
  const proposal = await ledger.create(originator, CORE + 'CorridorProposal', { terms: corridor })
  const accepted = await ledger.exercise(beneficiary, CORE + 'CorridorProposal',
    proposal.created[0].contractId, 'CorridorProposal_Accept', {})
  const agreed = accepted.created.find((c) => c.template === 'Corridor')
  return {
    originator,
    beneficiary,
    admin,
    corridorCid: agreed.contractId,
    corridor: agreed.argument.terms,
    assets: { USDC: { instrumentId, decimals: 6 } },
  }
}

/** 수취 사업자 역할의 시연용 응답기. 실제로는 상대 사업자가 자기 시스템에서 처리한다. */
export class DemoBeneficiary {
  constructor(ledger, beneficiary) {
    this.ledger = ledger
    this.beneficiary = beneficiary
  }

  async pending(requestId) {
    const rows = await this.ledger.active(this.beneficiary, [CORE + 'TransferRequest'])
    return rows.find((c) => c.argument.transfer.requestId === requestId)
  }

  async approve(requestId, facts = {}) {
    const found = await this.pending(requestId)
    await this.ledger.exercise(this.beneficiary, CORE + 'TransferRequest', found.contractId,
      'TransferRequest_Approve', {
        beneficiaryFacts: {
          customerIdentified: 'FactConfirmed',
          sanctionsClear: 'FactConfirmed',
          travelRuleData: 'FactConfirmed',
          counterpartyConfirmed: 'FactConfirmed',
          businessRegistered: 'FactConfirmed',
          ...facts,
        },
      })
  }

  async reject(requestId, code = 'CounterpartyMismatch') {
    const found = await this.pending(requestId)
    await this.ledger.exercise(this.beneficiary, CORE + 'TransferRequest', found.contractId,
      'TransferRequest_Reject', { code })
  }
}
