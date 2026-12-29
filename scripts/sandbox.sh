#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# 로컬 Canton 노드를 띄운다. 종료는 Ctrl+C. 데이터는 메모리에만 있어 끄면 사라진다.
set -euo pipefail
cd "$(dirname "$0")/.."
source env.sh
mkdir -p .local
dpm build --all
sandbox_args=(--ledger-api-port 16865 --admin-api-port 16866 --json-api-port 17575
  --sequencer-public-port 16867 --sequencer-admin-port 16868 --mediator-admin-port 16869)
dpm sandbox "${sandbox_args[@]}" \
  --dar daml/cbt-core/.daml/dist/cbt-core-0.1.0.dar \
  --dar daml/cbt-rules-kr/.daml/dist/cbt-rules-kr-0.1.0.dar \
  --dar daml/cbt-rules-demo/.daml/dist/cbt-rules-demo-0.1.0.dar \
  --dar third_party/dars/splice-test-token-v1-1.0.2.dar
