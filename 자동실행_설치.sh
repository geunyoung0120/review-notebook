#!/bin/zsh
set -eu

site_dir=$(cd -- "$(dirname -- "$0")" && pwd -P)
python_bin=$(command -v python3)
agent_label=local.review-notebook
agent_dir="$HOME/Library/LaunchAgents"
log_dir="$HOME/Library/Logs/복습 공책"
plist="$agent_dir/$agent_label.plist"
gui_domain="gui/$(id -u)"

mkdir -p -- "$agent_dir" "$log_dir"
"$python_bin" -c '
import os
from pathlib import Path
import plistlib
import sys
import tempfile

plist, label, python, server, log_dir = sys.argv[1:]
path = Path(plist)
with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as file:
    temporary = Path(file.name)
    plistlib.dump({
        "Label": label,
        "ProgramArguments": [python, server],
        "RunAtLoad": True,
        "StandardOutPath": str(Path(log_dir) / "server.log"),
        "StandardErrorPath": str(Path(log_dir) / "server.log"),
    }, file)
try:
    os.replace(temporary, path)
finally:
    temporary.unlink(missing_ok=True)
' "$plist" "$agent_label" "$python_bin" "$site_dir/server.py" "$log_dir"

/usr/bin/plutil -lint "$plist"
if /bin/launchctl print "$gui_domain/$agent_label" >/dev/null 2>&1; then
  /bin/launchctl bootout "$gui_domain/$agent_label"
fi
/bin/launchctl enable "$gui_domain/$agent_label"
if [[ "$(/usr/bin/curl -fsS --max-time 1 http://127.0.0.1:8737/health 2>/dev/null)" == review-site ]]; then
  print -- "복습 사이트가 이미 켜져 있어요. 다음 로그인부터 자동으로 실행됩니다."
else
  /bin/launchctl bootstrap "$gui_domain" "$plist"
  print -- "로그인할 때 복습 사이트가 자동으로 실행됩니다."
fi
