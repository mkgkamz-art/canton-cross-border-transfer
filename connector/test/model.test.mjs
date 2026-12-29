// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  atomicToDecimal, csvCell, decimalToAtomic, parseCreate, parseFacts, requestIdFromKey, requireLoopback, stateOf,
} from '../src/model.mjs'

const assets = { USDC: { decimals: 6, instrumentId: { admin: 'a', id: 'TEST-USD' } } }
const body = { idempotencyKey: 'k', asset: 'USDC', amountAtomic: '1500000', decimals: 6, purpose: 'FamilySupport' }
const code = (c) => (e) => e.code === c

test('amounts convert exactly and never round', () => {
  assert.equal(atomicToDecimal('1500000', 6), '1.5')
  assert.equal(atomicToDecimal('1', 6), '0.000001')
  assert.equal(atomicToDecimal('123456789012345678901234', 6), '123456789012345678.901234')
  assert.equal(atomicToDecimal('1000000000000000000', 18), '1.0')
  assert.equal(decimalToAtomic('1.5000000000', 6), '1500000')
  assert.throws(() => atomicToDecimal('1', 18), code('AMOUNT_NOT_REPRESENTABLE'))
  assert.throws(() => decimalToAtomic('0.0000001', 6), code('AMOUNT_NOT_REPRESENTABLE'))
  for (const bad of ['0', '-1', '1.5', '1e6', '', 5]) assert.throws(() => atomicToDecimal(bad, 6), code('INVALID_AMOUNT'))
  assert.throws(() => atomicToDecimal('1' + '0'.repeat(28), 0), code('AMOUNT_TOO_LARGE'))
})

test('request ids are stable lowercase UUIDs that hide the key', () => {
  const id = requestIdFromKey('ORD-1:LEG-1:CREATE')
  assert.equal(id, requestIdFromKey('ORD-1:LEG-1:CREATE'))
  assert.notEqual(id, requestIdFromKey('ORD-1:LEG-2:CREATE'))
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
})

test('missing facts become unknown, and unexpected fields are refused', () => {
  assert.equal(parseFacts({}).sanctionsClear, 'FactUnknown')
  assert.throws(() => parseFacts({ sanctionsClear: true }), code('INVALID_FACTS'))
  assert.throws(() => parseCreate({ ...body, customerName: 'x' }, assets), code('UNKNOWN_FIELD:customerName'))
  assert.throws(() => parseCreate({ ...body, asset: 'constructor' }, assets), code('UNSUPPORTED_ASSET'))
  assert.throws(() => parseCreate({ ...body, decimals: 18 }, assets), code('DECIMALS_MISMATCH'))
  assert.equal(parseCreate(body, assets).amount, '1.5')
})

test('states and CSV cells', () => {
  assert.equal(stateOf('ClosedTransfer', { reason: { tag: 'WithdrawnByOriginator', value: {} } }), 'CANCELLED')
  assert.equal(stateOf('ClosedTransfer', { reason: { tag: 'Expired', value: {} } }), 'FAILED')
  assert.equal(csvCell('a,"b"'), '"a,""b"""')
  assert.equal(csvCell('=1+1'), "'=1+1")
})

test('only loopback ledgers are accepted', () => {
  assert.equal(requireLoopback('http://127.0.0.1:1/'), 'http://127.0.0.1:1')
  for (const bad of ['http://10.0.0.1', 'https://example.com', 'http://127.0.0.1.example.com']) {
    assert.throws(() => requireLoopback(bad), /LOCAL_ONLY/)
  }
})
