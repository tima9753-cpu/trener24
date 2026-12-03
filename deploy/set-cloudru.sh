#!/bin/bash
# Ввод API-ключа Cloud.ru Foundation Models на сервер. Запуск: bash /opt/trener24/deploy/set-cloudru.sh
# Ключ вводит владелец; на экран и в историю он не попадает.
set -e
ENV=/opt/trener24/server/.env
echo "Вставьте Key Secret (API-ключ Cloud.ru Foundation Models) и нажмите Enter:"
read -rs KEY; echo
KEY=$(echo "$KEY" | tr -d '[:space:]')
[ -n "$KEY" ] || { echo "Пустой ключ."; exit 1; }
# список моделей открыт без ключа, поэтому проверяем ключ крошечным запросом к самой дешёвой модели
curl -s -o /tmp/cr_models.json https://foundation-models.api.cloud.ru/v1/models
CODE=$(curl -s -o /tmp/cr_test.json -w '%{http_code}' https://foundation-models.api.cloud.ru/v1/chat/completions \
  -H "Authorization: Bearer $KEY" -H 'Content-Type: application/json' \
  --data '{"model":"ai-sage/GigaChat3-10B-A1.8B","max_tokens":1,"messages":[{"role":"user","content":"ok"}]}')
[ "$CODE" = 200 ] || { echo "Ответ Cloud.ru: $(head -c 300 /tmp/cr_test.json)"; }
rm -f /tmp/cr_test.json
if [ "$CODE" = 402 ]; then
  # 402 = ключ верный, но на счёте нет денег/бонусов
  touch "$ENV"; chmod 600 "$ENV"
  sed -i '/^CLOUDRU_KEY=/d' "$ENV"
  printf 'CLOUDRU_KEY=%s\n' "$KEY" >> "$ENV"
  rm -f /tmp/cr_models.json
  echo "Ключ верный и сохранён на сервере, но на счёте Cloud.ru нет средств (ответ 402)."
  echo "Привяжите карту в кабинете Cloud.ru (дают 4 000 бонусов) и напишите Claude «карту привязал»."
  exit 0
fi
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
