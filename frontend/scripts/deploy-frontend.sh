#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
npm run build
rsync -a --delete dist/ /var/www/vpscp-frontend/
chmod -R a+rX /var/www/vpscp-frontend
echo "Deploy listo en /var/www/vpscp-frontend"
