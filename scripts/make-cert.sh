#!/usr/bin/env bash
# Self-signed HTTPS certificate for using Grok Studio from an iPad on your Wi-Fi.
# Safari needs a secure context (https) for the microphone / voice dictation.
# For a warning-free setup, prefer mkcert (see README) — this script is the zero-install fallback.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p certs
HOST_SHORT="$(hostname -s 2>/dev/null || hostname)"
SAN="DNS:localhost,DNS:${HOST_SHORT}.local,IP:127.0.0.1"
if command -v ipconfig >/dev/null 2>&1; then # macOS
  for i in en0 en1 en2; do ip=$(ipconfig getifaddr "$i" 2>/dev/null || true); [ -n "$ip" ] && SAN="$SAN,IP:$ip"; done
else
  for ip in $(hostname -I 2>/dev/null || true); do case "$ip" in *:*) ;; *) SAN="$SAN,IP:$ip";; esac; done
fi
openssl req -x509 -newkey rsa:2048 -nodes -sha256 -days 825 \
  -keyout certs/key.pem -out certs/cert.pem \
  -subj "/CN=Grok Studio (${HOST_SHORT})" \
  -addext "subjectAltName=${SAN}" -addext "extendedKeyUsage=serverAuth" >/dev/null 2>&1
echo "Created certs/cert.pem and certs/key.pem for: ${SAN}"
echo "Start with: npm run start:lan   (HTTPS on port 7318)"
