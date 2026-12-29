# 외부 구성요소와 라이선스

이 저장소의 자체 코드는 Apache License 2.0이다([LICENSE](LICENSE)).

## 저장소에 포함된 외부 파일

`third_party/dars/`의 DAR 파일은 [Splice](https://github.com/hyperledger-labs/splice) 0.10.6 배포본이며 Apache License 2.0이다. 내용은 고치지 않았고, 라이선스 원문은 [third_party/dars/LICENSE](third_party/dars/LICENSE)에 있다.

| 파일 | SHA-256 |
|---|---|
| `splice-api-token-allocation-instruction-v1-1.0.0.dar` | `e2607ca3a1d735a82d3066b78132aa8f94b1886c99a5f14148742d252c7220a2` |
| `splice-api-token-allocation-request-v1-1.0.0.dar` | `5aed3f7e69a2c84b2be9d2033c07029fcde375d5041db264e58f44c8c7538303` |
| `splice-api-token-allocation-v1-1.0.0.dar` | `c3f3b447142577ea4fa7d912ca11cd6821de7588e324e8877425932a02fccaa1` |
| `splice-api-token-holding-v1-1.0.0.dar` | `ef75f8eb41a65810221784fdb78bb9dfac7cb22245aba14fa7cb7f69c34e0175` |
| `splice-api-token-metadata-v1-1.0.0.dar` | `455eb160cb5abd4ae9918a6fbb9dad471f721adda39f0e5c76feef08d05637fc` |
| `splice-api-token-transfer-instruction-v1-1.0.0.dar` | `e4c73aa7ae73fb2fc330b938ffb99f568792321640ba4b9472902aa8d742c994` |
| `splice-test-token-v1-1.0.2.dar` | `78f63c5c1b2c5f955d96f121dbf36d66adef222c6cc7e7bf4e36d742877fee65` |

## 실행할 때만 쓰는 도구 (저장소에 포함하지 않음)

| 도구 | 버전 | 용도 |
|---|---|---|
| Daml SDK (dpm) | 3.7.7 | 빌드, 테스트, 로컬 노드 |
| Eclipse Temurin JDK | 17 | Daml SDK 실행 |
| Node.js | 22 이상 | 연결기. 내장 모듈만 쓰며 npm 패키지는 없다 |

도구의 라이선스는 각 배포처의 조건을 따른다. 이 저장소를 배포할 때 도구를 함께 묶는다면 그 조건을 따로 확인해야 한다.
