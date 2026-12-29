// SPDX-License-Identifier: Apache-2.0
// Canton JSON Ledger API 중 이 시제품이 쓰는 부분만 감싼다.
import { requireLoopback } from './model.mjs'

export class LedgerError extends Error {
  constructor(status, code) {
    super(`ledger request failed: ${status} ${code}`)
    this.status = status
    this.code = code
  }
}

export class Ledger {
  constructor(baseUrl) {
    this.baseUrl = requireLoopback(baseUrl)
  }

  async call(method, path, body) {
    const res = await fetch(this.baseUrl + path, {
      method,
      headers: body ? { 'content-type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20_000),
    })
    const text = await res.text()
    if (!res.ok) {
      let parsed = {}
      try { parsed = JSON.parse(text) } catch { /* 본문이 JSON이 아니면 상태 코드만 쓴다 */ }
      const error = new LedgerError(res.status, parsed.code ?? 'UNKNOWN')
      error.detail = parsed.cause ?? text
      throw error
    }
    return JSON.parse(text)
  }

  async allocateParty(hint) {
    const res = await this.call('POST', '/v2/parties', { partyIdHint: hint, identityProviderId: '' })
    return res.partyDetails.party
  }

  /** 명령을 제출하고 생성된 계약과 실행 결과를 돌려준다. */
  async submit(actAs, command, { commandId = crypto.randomUUID(), disclosed = [] } = {}) {
    const parties = [actAs].flat()
    const res = await this.call('POST', '/v2/commands/submit-and-wait-for-transaction', {
      commands: {
        commands: [command],
        commandId,
        actAs: parties,
        userId: 'cbt-connector',
        disclosedContracts: disclosed,
      },
      transactionFormat: {
        transactionShape: 'TRANSACTION_SHAPE_LEDGER_EFFECTS',
        eventFormat: {
          filtersByParty: Object.fromEntries(parties.map((p) => [p, wildcard()])),
          verbose: false,
        },
      },
    })
    const { updateId, events } = res.transaction
    return {
      updateId,
      created: events.filter((e) => e.CreatedEvent).map((e) => simplify(e.CreatedEvent)),
      exercised: events.filter((e) => e.ExercisedEvent).map((e) => e.ExercisedEvent),
    }
  }

  create(actAs, templateId, createArguments, options) {
    return this.submit(actAs, { CreateCommand: { templateId, createArguments } }, options)
  }

  exercise(actAs, templateId, contractId, choice, choiceArgument, options) {
    return this.submit(actAs, { ExerciseCommand: { templateId, contractId, choice, choiceArgument } }, options)
  }

  async active(party, templateIds, { blobs = false } = {}) {
    const { offset } = await this.call('GET', '/v2/state/ledger-end')
    const rows = await this.call('POST', '/v2/state/active-contracts', {
      activeAtOffset: offset,
      eventFormat: {
        filtersByParty: {
          [party]: {
            cumulative: templateIds.map((templateId) => ({
              identifierFilter: { TemplateFilter: { value: { templateId, includeCreatedEventBlob: blobs } } },
            })),
          },
        },
        verbose: false,
      },
    })
    return rows.flatMap((row) => {
      const entry = row.contractEntry.JsActiveContract
      return entry ? [{ ...simplify(entry.createdEvent), synchronizerId: entry.synchronizerId }] : []
    })
  }

  async updateIdAt(party, offset) {
    const res = await this.call('POST', '/v2/updates/update-by-offset', {
      offset,
      updateFormat: {
        includeTransactions: {
          transactionShape: 'TRANSACTION_SHAPE_ACS_DELTA',
          eventFormat: { filtersByParty: { [party]: wildcard() }, verbose: false },
        },
      },
    })
    return res.update.Transaction.value.updateId
  }
}

function wildcard() {
  return { cumulative: [{ identifierFilter: { WildcardFilter: { value: { includeCreatedEventBlob: false } } } }] }
}

function simplify(event) {
  return {
    contractId: event.contractId,
    templateId: event.templateId,
    template: event.templateId.split(':').at(-1),
    argument: event.createArgument,
    signatories: event.signatories,
    createdAt: event.createdAt,
    offset: event.offset,
    blob: event.createdEventBlob,
  }
}
