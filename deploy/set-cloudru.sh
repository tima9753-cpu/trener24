#!/bin/bash
# Ввод API-ключа Cloud.ru Foundation Models на сервер. Запуск: bash /opt/trener24/deploy/set-cloudru.sh
# Ключ вводит владелец; на экран и в историю он не попадает.
set -e
ENV=/opt/trener24/server/.env
echo "Вставьте Key Secret (API-ключ Cloud.ru Foundation Models) и нажмите Enter:"
read -rs KEY; echo
KEY=$(echo "$KEY" | tr -d '[:space:]')
[ -n "$KEY" ] || { echo "Пустой ключ."; exit 1; }
CODE=$(curl -s -o /tmp/cr_models.json -w '%{http_code}' https://foundation-models.api.cloud.ru/v1/models -H "Authorization: Bearer $KEY")
if [ "$CODE" = 200 ]; then
  touch "$ENV"; chmod 600 "$ENV"
  sed -i '/^CLOUDRU_KEY=/d' "$ENV"
  printf 'CLOUDRU_KEY=%s\n' "$KEY" >> "$ENV"
  N=$(grep -o '"id"' /tmp/cr_models.json | wc -l); rm -f /tmp/cr_models.json
  echo "Готово: ключ Cloud.ru принят (моделей доступно: $N) и сохранён на сервере. Напишите Claude «ключ ввёл»."
  exit 0
fi
rm -f /tmp/cr_models.json
echo "Ключ не подошёл (ответ Cloud.ru: $CODE). Проверьте, что скопирован Key Secret, и запустите ещё раз."
exit 1
