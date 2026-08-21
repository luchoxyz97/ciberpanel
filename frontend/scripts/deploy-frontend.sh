#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
npm run build
rsync -a --delete dist/ /var/www/cibercp-frontend/
chmod -R a+rX /var/www/cibercp-frontend
echo "Deploy listo en /var/www/cibercp-frontend"
