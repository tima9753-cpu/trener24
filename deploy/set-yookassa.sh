#!/bin/bash
# Ввод ключей ЮKassa владельцем: shopId и секретный ключ попадают только в /opt/trener24/server/.env.
# Запуск с компьютера:  ssh -t root@89.108.79.137 "bash /opt/trener24/deploy/set-yookassa.sh"
set -e
ENV=/opt/trener24/server/.env
read -r -p "shopId (цифры из кабинета ЮKassa): " SHOP
read -r -s -p "Секретный ключ (вставь, символы не видны, потом Enter): " KEY; echo
SHOP=$(echo "$SHOP" | tr -cd '0-9'); KEY=$(echo "$KEY" | tr -d '[:space:]')
[ -n "$SHOP" ] && [ -n "$KEY" ] || { echo "Пусто — ничего не изменил"; exit 1; }
CODE=$(curl -s -o /tmp/yk_me.json -w '%{http_code}' -m 20 -u "$SHOP:$KEY" https://api.yookassa.ru/v3/me || true)
if [ "$CODE" != "200" ]; then echo "ЮKassa не приняла ключ (код $CODE). Проверь shopId и ключ и запусти ещё раз."; rm -f /tmp/yk_me.json; exit 1; fi
TEST=$(grep -o '"test":[a-z]*' /tmp/yk_me.json | cut -d: -f2); rm -f /tmp/yk_me.json
sed -i '/^YK_SHOP_ID=/d;/^YK_SECRET=/d' "$ENV"
printf 'YK_SHOP_ID=%s\nYK_SECRET=%s\n' "$SHOP" "$KEY" >> "$ENV"
systemctl restart trener24
echo "Готово ✅ Ключ принят ЮKassa$( [ "$TEST" = true ] && echo ' (ТЕСТОВЫЙ магазин — деньги не списываются)')."
