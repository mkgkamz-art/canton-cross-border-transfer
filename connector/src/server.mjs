// SPDX-License-Identifier: Apache-2.0
import { createServer } from 'node:http'
import { createHash, timingSafeEqual } from 'node:crypto'
import { RequestError, reportsToCsv, requestIdFromKey, toImportCsv } from './model.mjs'
import { LedgerError } from './ledger.mjs'

const MAX_BODY = 16_384
const digest = (text) => createHash('sha256').update(text).digest()

export function createConnectorServer(service, token) {
  if (typeof token !== 'string' || token.length < 32) throw new Error('CONNECTOR_TOKEN_TOO_SHORT')
  const expected = digest(`Bearer ${token}`)

  return createServer(async (req, res) => {
    const send = (status, body, type = 'application/json') => {
      res.writeHead(status, { 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store' })
      res.end(type === 'application/json' ? JSON.stringify(body) : body)
    }
    try {
      if (!timingSafeEqual(digest(req.headers.authorization ?? ''), expected)) {
        throw new RequestError(401, 'UNAUTHORIZED')
      }
      const url = new URL(req.url, 'http://127.0.0.1')
      const route = `${req.method} ${url.pathname}`
      if (route === 'POST /v1/transfers') return send(200, await service.create(await readJson(req)))
      if (route === 'GET /v1/transfers') {
        return send(200, await service.get(requestIdFrom(url)))
      }
      if (route === 'POST /v1/transfers/cancel') {
        const { idempotencyKey } = await readJson(req)
        return send(200, await service.cancel(requestIdFromKey(idempotencyKey)))
      }
      if (route === 'GET /v1/reports') {
        const reports = await service.reports()
        return url.searchParams.get('format') === 'csv'
          ? send(200, reportsToCsv(reports), 'text/csv')
          : send(200, reports)
      }
      if (route === 'GET /v1/reports/import-csv') {
        const report = (await service.reports()).find((r) => r.requestId === requestIdFrom(url))
        if (!report || report.status !== 'COMPLETED') throw new RequestError(404, 'NOT_FOUND')
        const [symbol, asset] = Object.entries(service.config.assets).find(([, a]) =>
          a.instrumentId.id === report.instrumentId && a.instrumentId.admin === report.instrumentAdmin)
        return send(200, toImportCsv(report, {
          symbol, decimals: asset.decimals, viewpoint: service.config.originator,
        }), 'text/csv')
      }
      throw new RequestError(404, 'NO_SUCH_ROUTE')
    } catch (e) {
      if (e instanceof RequestError) return send(e.status, { error: e.code })
      // 원장 오류 원문에는 계약 내용이 섞일 수 있어 코드만 내보낸다.
      if (e instanceof LedgerError) return send(502, { error: 'LEDGER_ERROR', code: e.code })
      return send(500, { error: 'INTERNAL' })
    }
  })
}

function requestIdFrom(url) {
  const id = url.searchParams.get('requestId')
  if (id !== null) {
    if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) throw new RequestError(400, 'INVALID_REQUEST_ID')
    return id
  }
  return requestIdFromKey(url.searchParams.get('idempotencyKey') ?? '')
}

async function readJson(req) {
  let size = 0
  const chunks = []
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY) throw new RequestError(413, 'BODY_TOO_LARGE')
    chunks.push(chunk)
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (body && typeof body === 'object') return body
  } catch { /* 아래에서 같은 오류로 처리한다 */ }
  throw new RequestError(400, 'INVALID_JSON')
}
