#!/bin/bash
set -eu
for s in api-gateway frontend auth-service product-service cart-service inventory-service checkout-service; do
  npm --prefix "$s" ci
done
npm --prefix auth-service run db:start
for s in auth-service product-service cart-service inventory-service checkout-service; do
  if [[ "$s" != auth-service ]]; then npm --prefix "$s" run db:setup; fi
  npm --prefix "$s" run db:generate
  npm --prefix "$s" run db:migrate
done
npm --prefix checkout-service run holds:setup
node checkout-service/setup-payments.js
if [[ ! -f api-gateway/.env ]]; then cp api-gateway/.env.example api-gateway/.env; fi
if ! grep -q '^REDIS_URL=' product-service/.env; then
  printf '\nREDIS_URL=redis://127.0.0.1:6379\n' >> product-service/.env
fi
npm run build
