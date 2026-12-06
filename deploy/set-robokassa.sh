#!/bin/bash
# Ввод ключей Robokassa владельцем: идентификатор магазина и пароли попадают только в /opt/trener24/server/.env.
# Запуск с компьютера:  ssh -t root@89.108.79.137 "bash /opt/trener24/deploy/set-robokassa.sh"
# Где взять: кабинет Robokassa → Мои магазины → магазин → Технические настройки.
# Тестовый режим — тестовая пара паролей (деньги не списываются), боевой — боевая.
set -e
ENV=/opt/trener24/server/.env
read -r -p "Режим: 1 — тестовый, 2 — боевой: " MODE
case "$MODE" in 1) TEST=1 ;; 2) TEST=0 ;; *) echo "Нужно 1 или 2 — ничего не изменил"; exit 1 ;; esac
read -r -p "Идентификатор магазина (MerchantLogin): " LOGIN
read -r -s -p "Пароль №1 (вставь, символы не видны, потом Enter): " P1; echo
read -r -s -p "Пароль №2 (вставь, символы не видны, потом Enter): " P2; echo
read -r -p "Алгоритм хеша из тех. настроек (Enter = MD5): " HASH
LOGIN=$(echo "$LOGIN" | tr -d '[:space:]'); P1=$(echo "$P1" | tr -d '[:space:]'); P2=$(echo "$P2" | tr -d '[:space:]')
HASH=$(echo "${HASH:-md5}" | tr -d '[:space:]-' | tr 'A-Z' 'a-z')
case "$HASH" in md5|sha1|sha256|sha384|sha512) ;; *) echo "Алгоритм $HASH не поддерживается — выбери в Robokassa MD5 или SHA256"; exit 1 ;; esac
[ -n "$LOGIN" ] && [ -n "$P1" ] && [ -n "$P2" ] || { echo "Пусто — ничего не изменил"; exit 1; }
if [ "$TEST" = 0 ]; then
  # проверка логина и пароля №2: запрос состояния несуществующего счёта. 3 — «счёт не найден» = ключи верные
  SIG=$(printf '%s' "$LOGIN:1:$P2" | openssl dgst -"$HASH" -r | cut -d' ' -f1)
  ANS=$(curl -s -m 20 "https://auth.robokassa.ru/Merchant/WebService/Service.asmx/OpStateExt?MerchantLogin=$LOGIN&InvoiceID=1&Signature=$SIG" || true)
  CODE=$(echo "$ANS" | tr -d '\r\n' | sed -n 's:.*<Result>[[:space:]]*<Code>\([0-9]*\)</Code>.*:\1:p')
  case "$CODE" in
    0|3|4) ;;
    1) echo "Robokassa: неверный пароль №2 или алгоритм хеша. Проверь и запусти ещё раз."; exit 1 ;;
    2) echo "Robokassa: магазин $LOGIN не найден или ещё не активирован."; exit 1 ;;
    *) echo "Robokassa не ответила как ожидалось (код '$CODE'). Попробуй позже."; exit 1 ;;
  esac
fi
sed -i '/^RK_LOGIN=/d;/^RK_PASS1=/d;/^RK_PASS2=/d;/^RK_TEST=/d;/^RK_HASH=/d' "$ENV"
printf 'RK_LOGIN=%s\nRK_PASS1=%s\nRK_PASS2=%s\nRK_TEST=%s\nRK_HASH=%s\n' "$LOGIN" "$P1" "$P2" "$TEST" "$HASH" >> "$ENV"
systemctl restart trener24
if [ "$TEST" = 1 ]; then echo "Готово ✅ Robokassa в ТЕСТОВОМ режиме — деньги не списываются. Пароль №1 проверится на первой оплате.";
else echo "Готово ✅ Robokassa приняла магазин и пароль №2, оплата идёт через Robokassa. Пароль №1 проверится на первой оплате."; fi
echo "Чтобы вернуть ЮKassa: sed -i '/^RK_/d' $ENV && systemctl restart trener24"
