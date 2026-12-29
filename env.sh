# 로컬 도구 경로. 사용법: source env.sh
# Windows Git Bash에서는 dpm이 dpm.cmd로 설치되므로 같은 이름으로 부를 수 있게 한다.
if command -v cygpath >/dev/null 2>&1; then
  export JAVA_HOME="${JAVA_HOME:-$(ls -d "$(cygpath -u "$USERPROFILE")"/.jdks/jdk-17* 2>/dev/null | tail -1)}"
  export PATH="$(cygpath -u "$JAVA_HOME")/bin:$(cygpath -u "$APPDATA")/dpm/bin:$PATH"
  if ! command -v dpm >/dev/null 2>&1; then dpm() { dpm.cmd "$@"; }; export -f dpm; fi
else
  export PATH="$HOME/.dpm/bin:$PATH"
fi
