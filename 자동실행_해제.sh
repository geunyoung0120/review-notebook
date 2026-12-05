#!/bin/zsh
set -eu

agent_label=local.review-notebook
agent="gui/$(id -u)/$agent_label"
plist="$HOME/Library/LaunchAgents/$agent_label.plist"

if /bin/launchctl print "$agent" >/dev/null 2>&1; then
  /bin/launchctl bootout "$agent"
fi
rm -f -- "$plist"
print -- "복습 사이트의 로그인 자동 실행을 해제했어요."
