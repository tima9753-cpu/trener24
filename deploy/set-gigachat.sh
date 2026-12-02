#!/bin/bash
# Ввод ключа GigaChat API (Сбер) на сервер. Запуск: bash /opt/trener24/deploy/set-gigachat.sh
# Ключ вводит владелец; на экран и в историю он не попадает.
set -e
ENV=/opt/trener24/server/.env
CA=/opt/trener24-local/russian_trusted_root_ca.pem
[ -f "$CA" ] || { echo "Нет сертификата Минцифры ($CA) — сначала его ставит Claude."; exit 1; }
echo "Вставьте «Ключ авторизации» (Authorization key) из личного кабинета GigaChat API и нажмите Enter:"
read -rs KEY; echo
KEY=$(echo "$KEY" | tr -d '[:space:]')
[ -n "$KEY" ] || { echo "Пустой ключ."; exit 1; }
for SCOPE in GIGACHAT_API_PERS GIGACHAT_API_B2B GIGACHAT_API_CORP; do
  CODE=$(curl -s --cacert "$CA" -o /tmp/giga_oauth.json -w '%{http_code}' -X POST https://ngw.devices.sberbank.ru:9443/api/v2/oauth \
    -H "Authorization: Basic $KEY" -H "RqUID: $(cat /proc/sys/kernel/random/uuid)" \
    -H 'Content-Type: application/x-www-form-urlencoded' -H 'Accept: application/json' --data "scope=$SCOPE")
  if [ "$CODE" = 200 ]; then
    rm -f /tmp/giga_oauth.json
    touch "$ENV"; chmod 600 "$ENV"
    sed -i '/^GIGA_KEY=/d;/^GIGA_SCOPE=/d' "$ENV"
    printf 'GIGA_KEY=%s\nGIGA_SCOPE=%s\n' "$KEY" "$SCOPE" >> "$ENV"
    echo "Готово: ключ GigaChat принят (доступ $SCOPE) и сохранён на сервере. Напишите Claude «ключ ввёл»."
    exit 0
  fi
done
rm -f /tmp/giga_oauth.json
echo "Ключ не подошёл (ответ Сбера: $CODE). Проверьте, что скопирован именно «Ключ авторизации», и запустите ещё раз."
exit 1
