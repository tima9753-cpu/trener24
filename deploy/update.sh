#!/usr/bin/env bash
# Обновить код и перезапустить: bash /opt/trener24/deploy/update.sh
set -euo pipefail
cd /opt/trener24
sudo -u trener24 git pull --ff-only
cd server && sudo -u trener24 npm install --omit=dev --no-audit --no-fund
# копия открытой базы упражнений (картинки и описания) — чтобы не зависеть от GitHub на телефонах в РФ
F=/var/lib/trener24/fedb
if [ -d "$F/.git" ]; then sudo -u trener24 git -C "$F" pull -q --ff-only || true
else sudo -u trener24 git clone -q --depth 1 https://github.com/yuhonas/free-exercise-db.git "$F" || true; fi
systemctl restart trener24
sleep 2 && curl -fsS http://127.0.0.1:3000/health && echo
