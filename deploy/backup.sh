#!/bin/sh
# Consistent online SQLite backup for one ClassAmigo stack. No sudo needed.
# Usage: deploy/backup.sh classamigo|classamigo-rdhs [backup-root]
set -eu
STACK="${1:?usage: backup.sh classamigo|classamigo-rdhs [backup-root]}"
case "$STACK" in
  classamigo) CONTAINER=classamigo-app ;;
  classamigo-rdhs) CONTAINER=classamigo-rdhs-app ;;
  *) echo "unknown stack: $STACK" >&2; exit 2 ;;
esac
ROOT="${2:-/opt/classamigo/backups}"
KEEP="${KEEP:-14}"
STAMP="$(date -u +%Y%m%d-%H%M%S)"
NAME="community-$STAMP.sqlite"
mkdir -p "$ROOT/$STACK"
chmod 700 "$ROOT" "$ROOT/$STACK"

# VACUUM INTO writes a transactionally consistent copy (includes WAL content)
# inside the data volume (the only writable persistent path), then the copy
# is integrity-checked in place before it leaves the container.
docker exec "$CONTAINER" node -e "
const {DatabaseSync}=require('node:sqlite');
const db=new DatabaseSync('/app/data/community.sqlite');
db.exec('PRAGMA busy_timeout=10000');
db.exec(\"VACUUM INTO '/app/data/$NAME'\");
db.close();
const copy=new DatabaseSync('/app/data/$NAME',{readOnly:true});
const r=copy.prepare('PRAGMA integrity_check').get();copy.close();
if(Object.values(r)[0]!=='ok'){console.error('integrity_check failed');process.exit(1);}"
docker cp "$CONTAINER:/app/data/$NAME" "$ROOT/$STACK/$NAME"
docker exec "$CONTAINER" rm -f "/app/data/$NAME"
chmod 600 "$ROOT/$STACK/$NAME"

# Retention: keep the newest $KEEP backups for this stack.
ls -1t "$ROOT/$STACK"/community-*.sqlite 2>/dev/null | tail -n +"$((KEEP + 1))" | while read -r old; do rm -f "$old"; done
echo "backup ok: $ROOT/$STACK/$NAME"
