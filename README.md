# Conditional cross-border transfer for Canton (prototype)

[한국어](README.ko.md)

An open-source Daml workflow for two regulated providers in different countries. A token transfer settles **only if both providers approve it and both countries' rule packages pass**, in the same transaction as the token movement.

> Prototype for local use with synthetic data. It is not legal advice, and it has had no legal review or security audit.

## How it works

```
Corridor ── TransferRequest ── ApprovedTransfer ── AssessedTransfer ── TransferReceipt
                 └─ rejected, withdrawn, expired or rules not met: ClosedTransfer
```

| Step | Where |
|---|---|
| Originating provider requests a transfer | `Corridor_RequestTransfer` |
| Beneficiary provider checks the counterparty, then approves or rejects | `TransferRequest_Approve`, `TransferRequest_Reject` |
| Both countries' rules are assessed | `cbt-rules-kr` (Korea, example), `cbt-rules-demo` (fictional country XA) |
| Rules are assessed again and the token moves, atomically | `AssessedTransfer_Execute` |
| Records are exported for reporting | connector, `GET /v1/reports` |

Design points:

- **Fail closed.** Missing facts, stale valuations and expired rules are indeterminate, and block settlement.
- **Rules are pinned by contract ID.** Neither side can swap in a weaker package with the same name.
- **No personal data on ledger.** Contracts hold random UUID references, purpose codes and signed statements.
- **Existing tokens.** It uses [CIP-0056](https://docs.canton.network/overview/reference/cip-0056) V1 allocations and does not change the token.

Known limits: it governs only transfers that use it, it records who made a statement but cannot prove the statement is true, and provider statements are not refreshed between approval and settlement.

## Run it

You need JDK 17, Daml SDK 3.7.7 (`dpm`) and Node.js 22 or later. On Windows, use Git Bash.

```bash
source env.sh
dpm build --all
(cd daml/cbt-tests && dpm test)      # ledger tests

bash scripts/sandbox.sh              # terminal 1: local Canton node
cd connector && npm test             # terminal 2: connector unit tests
npm run test:e2e                     #             end-to-end tests on the local node
```

The connector has no npm dependencies. It listens on `127.0.0.1` only and refuses non-loopback ledger addresses.

## Layout

| Path | Contents |
|---|---|
| `daml/cbt-rules-api` | `RulePack` interface for country rules |
| `daml/cbt-core` | Corridor, request, approval, assessment and settlement |
| `daml/cbt-rules-kr`, `daml/cbt-rules-demo` | Example rule packages |
| `daml/cbt-tests` | Daml Script tests |
| `connector/` | Local HTTP connector and report export |

The Korean rule package is an example based on public announcements and press reports. It has not been checked against the text of the law.

Design decisions and the visibility table are in Korean for now: [design decisions](docs/design-decisions.md), [visibility by party](docs/visibility.md). Code comments are also in Korean.

## License

[Apache-2.0](LICENSE). Bundled third-party files are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
