#!/bin/zsh
# Open this checkout's local dashboard from Finder.
set -eu
cd -- "${0:A:h}"
if [[ ! -x .venv/bin/loopforge ]]; then
  print -u2 '请先按 README 在项目根目录创建 .venv 并安装 LoopForge。'
  exit 1
fi
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"
source .venv/bin/activate
export PYTHONDONTWRITEBYTECODE=1
url=http://127.0.0.1:8848

function loopforge_ready() {
  local result
  result=$(curl --noproxy '*' -fs --max-time 2 "$url/health") || return 1
  [[ "$result" == *'"status":"ok"'* ]] || return 1
  [[ "$(curl --noproxy '*' -s --max-time 2 "$url/api/v1/auth/me")" == *'"Sign in to LoopForge."'* ]]
}

if loopforge_ready; then
  exec loopforge open
fi
if lsof -nP -iTCP:8848 -sTCP:LISTEN >/dev/null 2>&1; then
  print -u2 '8848 端口已被占用，请检查本机服务。'
  exit 1
fi

print '正在启动 LoopForge。请保留此窗口，按 Control+C 停止服务。'
(
  for attempt in {1..40}; do
    sleep 0.5
    if loopforge_ready; then
      exec loopforge open
    fi
  done
  print -u2 '工作台还未就绪。请检查上方启动日志。'
) &
exec loopforge serve --host 127.0.0.1 --port 8848
