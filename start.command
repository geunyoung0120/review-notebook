#!/bin/zsh
set -eu

site_dir=$(cd -- "$(dirname -- "$0")" && pwd -P)
site_url=http://127.0.0.1:8737
log_dir="$HOME/Library/Logs/복습 공책"

is_ready() {
  [[ "$(/usr/bin/curl -fsS --max-time 1 "$site_url/health" 2>/dev/null)" == review-site ]]
}

if ! is_ready; then
  python_bin=$(command -v python3) || {
    print -u2 -- "python3를 찾지 못했어요."
    exit 1
  }
  mkdir -p -- "$log_dir"
  nohup "$python_bin" "$site_dir/server.py" >> "$log_dir/server.log" 2>&1 < /dev/null &!
  for attempt in {1..40}; do
    if is_ready; then
      break
    fi
    sleep 0.15
  done
fi

if ! is_ready; then
  print -u2 -- "복습 사이트를 켜지 못했어요. 8737 포트와 서버 로그를 확인해 주세요."
  print -u2 -- "$log_dir/server.log"
  exit 1
fi

/usr/bin/open "$site_url"
