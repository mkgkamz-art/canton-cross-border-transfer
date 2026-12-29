# 국경 간 이전 규제 표준 (시제품)

[English](README.md)

서로 다른 나라의 두 사업자가 토큰을 이전할 때, **상대 확인과 양쪽 국가의 조건을 모두 충족한 경우에만** 이전이 실행되게 하는 Canton용 Daml 시제품이다.

> 로컬 실행과 가상 데이터 전용이다. 법률 자문이 아니며, 보안 감사와 법률 검토를 받지 않았다.

## 기능

| 기능 | 위치 |
|---|---|
| 송금 사업자가 이전 요청 생성 (송금인, 수취인, 사유) | `Corridor_RequestTransfer` |
| 수취 사업자가 상대 확인 후 승인 또는 거절 | `TransferRequest_Approve`, `TransferRequest_Reject` |
| 국가별 조건 심사 (한국, 가상 국가 XA) | `cbt-rules-kr`, `cbt-rules-demo` |
| 조건 충족 시에만 실행 | `AssessedTransfer_Execute` |
| 규제 보고용 자료 추출 | 연결기 `GET /v1/reports` |

```
Corridor(협약) ─ TransferRequest ─ ApprovedTransfer ─ AssessedTransfer ─ TransferReceipt
                      └─ 거절·철회·만료·조건 미충족은 ClosedTransfer로 기록
```

버전: Daml SDK 3.7.7, 토큰 표준 [CIP-0056](https://docs.canton.network/overview/reference/cip-0056) V1.

## 실행

Windows는 Git Bash에서 실행한다. JDK 17과 Daml SDK 3.7.7이 필요하다.

```bash
source env.sh
dpm build --all
(cd daml/cbt-tests && dpm test)          # 계약 테스트

bash scripts/sandbox.sh                  # 창 1: 로컬 노드
cd connector && npm test                 # 창 2: 연결기 단위 테스트
npm run test:e2e                         #       실제 노드 종단 테스트
```

연결기를 직접 띄우려면 32자 이상의 임의 토큰을 정한다.

```bash
CBT_CONNECTOR_TOKEN=<임의 문자열> node connector/src/main.mjs --auto-approve
```

`--auto-approve`는 수취 사업자 역할을 자동으로 대신하는 시연용 옵션이다. 연결기는 켤 때마다 새 가상 사업자를 만들기 때문에, 다시 켜면 이전 실행의 거래는 조회되지 않는다.

## 연결기 API

`127.0.0.1`에서만 열리고 모든 요청에 `Authorization: Bearer <토큰>`이 필요하다.

| 요청 | 설명 |
|---|---|
| `POST /v1/transfers` | 이전 요청. 같은 멱등키로 다시 보내면 기존 건을 돌려준다 |
| `GET /v1/transfers?requestId=` 또는 `?idempotencyKey=` | 상태 조회 |
| `POST /v1/transfers/cancel` | 실행 전 철회. 이미 끝난 건은 현재 상태를 돌려준다 |
| `GET /v1/reports` (`?format=csv`) | 완료·종료된 모든 건의 보고 자료 |
| `GET /v1/reports/import-csv?requestId=` | 완료된 한 건의 거래 가져오기용 CSV |

상태: `SUBMITTED`(승인 대기), `PENDING`(승인됨, 실행 전), `CONFIRMED`(이전 완료), `FAILED`(거절·만료·조건 미충족), `CANCELLED`(철회)

## 문서

- [설계 결정과 이유](docs/design-decisions.md)
- [당사자별 공개 범위](docs/visibility.md)
- [외부 구성요소와 라이선스](THIRD_PARTY_NOTICES.md)

## 실제 사용 전에 필요한 일

- 한국 규칙의 법률 검토. 현재 기준은 공개 보도와 발표를 참고한 예시이고 법령 원문과 대조하지 않았다.
- Daml 계약과 연결기의 외부 보안 감사
- 시험용 토큰을 실제 토큰으로 교체. 발행자의 레지스트리 API에서 예약에 필요한 정보를 받아야 한다.
- 노드 인증(JWT)과 TLS, 키 보관, 장애 대응
- 규칙과 계약의 버전 교체 절차
