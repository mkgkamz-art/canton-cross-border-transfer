// SPDX-License-Identifier: Apache-2.0
// 실행: CBT_CONNECTOR_TOKEN=... node src/main.mjs [--auto-approve]
import { Ledger } from './ledger.mjs'
import { bootstrap, DemoBeneficiary } from './localnet.mjs'
import { createConnectorServer } from './server.mjs'
import { CORE, TransferService } from './service.mjs'

const ledger = new Ledger(process.env.CBT_LEDGER_URL ?? 'http://127.0.0.1:17575')
const config = await bootstrap(ledger)
const service = new TransferService(ledger, config)
const server = createConnectorServer(service, process.env.CBT_CONNECTOR_TOKEN)
const port = Number(process.env.CBT_CONNECTOR_PORT ?? 17600)
const beneficiary = process.argv.includes('--auto-approve')
  ? new DemoBeneficiary(ledger, config.beneficiary)
  : null

server.listen(port, '127.0.0.1', () => console.log(`connector ready on http://127.0.0.1:${port}`))

let busy = false
setInterval(async () => {
  if (busy) return
  busy = true
  try {
    if (beneficiary) {
      for (const c of await ledger.active(config.beneficiary, [CORE + 'TransferRequest'])) {
        await beneficiary.approve(c.argument.transfer.requestId)
      }
    }
    await service.advanceAll((id, e) => console.error(`advance failed ${id}: ${e.code ?? e.name}`))
  } catch (e) {
    console.error(`tick failed: ${e.code ?? e.name}`)
  } finally {
    busy = false
  }
}, 1000)
