#!/usr/bin/env bash
set -euo pipefail

# Generate an iOS/Android/macOS-compliant private Root CA + LAN IP server certificate.
# Usage: ./scripts/gen-lan-cert.sh [IP] [OUT_DIR]
# If ca.key and ca.crt already exist in OUT_DIR, they are reused so devices don't need to re-trust the CA.

LAN_IP="${1:-127.0.0.1}"
OUT_DIR="${2:-./certs}"

mkdir -p "$OUT_DIR"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

# 1. Root CA (10 years) — reuse if already exists
if [[ ! -f "${OUT_DIR}/ca.key" || ! -f "${OUT_DIR}/ca.crt" ]]; then
  cat > "${TMP_DIR}/ca.cnf" <<EOF
[req]
distinguished_name = dn
x509_extensions = v3_ca
prompt = no

[dn]
C = CN
O = PartDesk
CN = PartDesk LAN Root CA

[v3_ca]
subjectKeyIdentifier = hash
authorityKeyIdentifier = keyid:always,issuer
basicConstraints = critical, CA:TRUE
keyUsage = critical, digitalSignature, cRLSign, keyCertSign
EOF

  openssl genrsa -out "${OUT_DIR}/ca.key" 2048 >/dev/null 2>&1
  openssl req -x509 -new -nodes -key "${OUT_DIR}/ca.key" -sha256 -days 3650 \
    -out "${OUT_DIR}/ca.crt" -config "${TMP_DIR}/ca.cnf"
  echo "Generated new Root CA: ${OUT_DIR}/ca.crt"
else
  echo "Reusing existing Root CA: ${OUT_DIR}/ca.crt"
fi

# 2. Leaf Server Certificate (820 days — within Apple's 825-day maximum for trusted local CAs)
cat > "${TMP_DIR}/server.cnf" <<EOF
[req]
distinguished_name = dn
req_extensions = v3_req
prompt = no

[dn]
C = CN
O = PartDesk
CN = ${LAN_IP}

[v3_req]
basicConstraints = critical, CA:FALSE
keyUsage = critical, digitalSignature, keyEncipherment
extendedKeyUsage = serverAuth
subjectAltName = @alt_names

[alt_names]
IP.1 = ${LAN_IP}
IP.2 = 127.0.0.1
DNS.1 = localhost
EOF

openssl genrsa -out "${OUT_DIR}/server.key" 2048 >/dev/null 2>&1
openssl req -new -key "${OUT_DIR}/server.key" -out "${TMP_DIR}/server.csr" -config "${TMP_DIR}/server.cnf"
openssl x509 -req -in "${TMP_DIR}/server.csr" \
  -CA "${OUT_DIR}/ca.crt" -CAkey "${OUT_DIR}/ca.key" -CAcreateserial -CAserial "${TMP_DIR}/ca.srl" \
  -out "${OUT_DIR}/server.crt" -days 820 -sha256 \
  -extfile "${TMP_DIR}/server.cnf" -extensions v3_req

chmod 600 "${OUT_DIR}/ca.key" "${OUT_DIR}/server.key"
chmod 644 "${OUT_DIR}/ca.crt" "${OUT_DIR}/server.crt"

echo "Generated Server Cert for IP ${LAN_IP}: ${OUT_DIR}/server.crt"
openssl x509 -in "${OUT_DIR}/server.crt" -noout -subject -issuer -dates -ext subjectAltName
