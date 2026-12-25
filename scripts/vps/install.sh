#!/bin/bash
set -euo pipefail
umask 077
cd -- "$(dirname -- "$0")"
agent=/opt/lvt-agent/lvt-agent.py
case "$1" in
init)
  install -d -m 700 /opt/lvt-agent /etc/lvt-agent /var/lib/lvt-agent
  install -m 700 lvt-agent.py "$agent"
  install -m 644 lvt-agent.service /etc/systemd/system/lvt-agent.service
  python3 -I "$agent" --init
  install -d -m 755 /etc/systemd/system/xray.service.d
  printf '%s\n' '[Unit]' 'ConditionPathExists=!/var/lib/lvt-agent/proxy-paused' > /etc/systemd/system/xray.service.d/lvt-pause.conf
  chmod 644 /etc/systemd/system/xray.service.d/lvt-pause.conf
  systemctl daemon-reload
  ;;
stats)
  python3 -I "$agent" --stats
  ;;
start)
  nginx -t
  systemctl enable lvt-agent
  systemctl restart lvt-agent
  sleep 2
  systemctl is-active lvt-agent
  ;;
recover)
  systemctl stop lvt-agent
  python3 -I "$agent" --recover
  ;;
*) exit 2 ;;
esac
