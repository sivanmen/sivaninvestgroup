"""Daily online snapshot of the HARMONY SQLite database (safe while the app runs), kept 30 days.
Usage: python3 -I backup_db.py <PRIVATE_DIR>. Snapshots stay inside PRIVATE_DIR/backups (chmod 600), outside the web root.
Signed documents in PRIVATE_DIR/store are immutable files and are covered by the host's account backup."""
import glob, os, sqlite3, sys, time
priv = sys.argv[1]
src = sorted(glob.glob(os.path.join(priv, 'db', '*.db')))
if not src: sys.exit('no database')
out_dir = os.path.join(priv, 'backups'); os.makedirs(out_dir, mode=0o700, exist_ok=True)
os.umask(0o077)
out = os.path.join(out_dir, time.strftime('harmony-%Y%m%d.db'))
tmp = out + '.tmp'
with sqlite3.connect(src[0]) as a, sqlite3.connect(tmp) as b:
    a.backup(b)
    ok = b.execute('PRAGMA integrity_check').fetchone()[0]
if ok != 'ok': os.remove(tmp); sys.exit('integrity check failed')
os.replace(tmp, out)
cut = time.time() - 30 * 86400
for f in glob.glob(os.path.join(out_dir, 'harmony-*.db')):
    if os.path.getmtime(f) < cut: os.remove(f)
print('backup', os.path.basename(out), os.path.getsize(out))
