#!/bin/bash
# Local KRaft broker + controller. Keep all binaries, logs and data outside git.
set -euo pipefail
cd "$(dirname "$0")/../.."
mkdir -p .local/kafka-dev
cd .local/kafka-dev
version=4.2.2
dist=kafka_2.13-$version
runtime=zulu21.54.201-ca-jre21.0.13.1-macosx_aarch64

unpack() {
  local archive=$1 url=$2 algorithm=$3 digest=$4
  if [[ ! -f "$archive" ]]; then
    curl -fLSs --retry 2 "$url" -o "$archive.part"
    mv "$archive.part" "$archive"
  fi
  printf '%s  %s\n' "$digest" "$archive" | shasum -a "$algorithm" -c -
  tar -xzf "$archive"
}

if [[ "$(uname -sm)" == "Darwin arm64" && -z "${JAVA_HOME:-}" ]]; then
  if [[ ! -x "$runtime/Contents/Home/bin/java" ]]; then
    unpack jre.tar.gz "https://cdn.azul.com/zulu/bin/$runtime.tar.gz" 256 \
      2fe02aa720d3b3e4ed5f87f013a5ebd9e5a26159380192d01d7a908591e0b04d
  fi
  export JAVA_HOME="$PWD/$runtime/Contents/Home"
fi
if [[ ! -x "$dist/bin/kafka-server-start.sh" ]]; then
  unpack "$dist.tgz" "https://downloads.apache.org/kafka/$version/$dist.tgz" 512 \
    acb9961f7ec72f5ff1544afdfbcca39030f2c9ca0d80e8466cf961bd83ae2030bafc28d2577f3f1a099b39c06e6252b8886c1eaf6477f2a2aca8be8b68c0b25e
fi
export KAFKA_HEAP_OPTS="-Xms128m -Xmx384m"
export LOG_DIR="$PWD/logs"
if [[ "${1:-}" == status ]]; then
  "$dist/bin/kafka-topics.sh" --bootstrap-server 127.0.0.1:9092 --describe --topic commerce.orders
  exec "$dist/bin/kafka-consumer-groups.sh" --bootstrap-server 127.0.0.1:9092 --describe --group cart-orders-v1
fi
config="$PWD/server.properties"
cat > "$config" <<PROPERTIES
process.roles=broker,controller
node.id=1
controller.quorum.bootstrap.servers=127.0.0.1:9093
listeners=PLAINTEXT://127.0.0.1:9092,CONTROLLER://127.0.0.1:9093
advertised.listeners=PLAINTEXT://127.0.0.1:9092,CONTROLLER://127.0.0.1:9093
controller.listener.names=CONTROLLER
inter.broker.listener.name=PLAINTEXT
listener.security.protocol.map=CONTROLLER:PLAINTEXT,PLAINTEXT:PLAINTEXT
log.dirs=$PWD/data
num.partitions=3
auto.create.topics.enable=false
log.retention.hours=168
offsets.topic.replication.factor=1
transaction.state.log.replication.factor=1
transaction.state.log.min.isr=1
group.initial.rebalance.delay.ms=200
PROPERTIES
if [[ ! -e data/meta.properties ]]; then
  id=$("$dist/bin/kafka-storage.sh" random-uuid)
  "$dist/bin/kafka-storage.sh" format --standalone -t "$id" -c "$config"
fi
exec "$dist/bin/kafka-server-start.sh" "$config"
