#!/bin/sh
set -eu
for service in auth product cart inventory checkout; do
  var=$(echo "$service" | tr '[:lower:]' '[:upper:]')_DB
  secret=$(printenv "$var")
  psql -X --username "$POSTGRES_USER" --dbname postgres -v ON_ERROR_STOP=1 -v svc="$service" -v pw="$secret" <<'SQL'
CREATE ROLE :"svc" LOGIN PASSWORD :'pw';
CREATE DATABASE :"svc" OWNER :"svc";
REVOKE CONNECT ON DATABASE :"svc" FROM PUBLIC;
GRANT CONNECT ON DATABASE :"svc" TO :"svc";
SQL
done
