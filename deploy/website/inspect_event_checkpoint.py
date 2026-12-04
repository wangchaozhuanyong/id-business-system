"""One read-only comparison in the formal app, using the existing event reader identity."""
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys

CHECKPOINT = Path('/state/recharge-events.checkpoint.json')
DATABASE = 'id_redesign_codexdaichong_prod'
CREDENTIAL = 'independent-recharge-events'
BINLOG = re.compile(r'[A-Za-z0-9_.-]{1,160}\Z')
EVENT_NAMES = {'Format_desc', 'Previous_gtids', 'Gtid', 'Anonymous_Gtid', 'Rotate', 'Table_map',
               'Write_rows', 'Update_rows', 'Delete_rows', 'Xid', 'Query', 'Rows_query', 'Transaction_payload'}


def load_checkpoint():
    try:
        with open(CHECKPOINT, 'rb', opener=lambda path, flags: os.open(path, flags | os.O_NOFOLLOW)) as stream:
            info = os.fstat(stream.fileno())
            if not stat.S_ISREG(info.st_mode) or info.st_mode & 0o077 or info.st_uid != os.getuid():
                return None
            raw = stream.read(4097)
        return json.loads(raw) if len(raw) <= 4096 else None
    except (FileNotFoundError, ValueError, PermissionError):
        return None


def compare(connection, saved):
    if not isinstance(saved, dict) or not isinstance(saved.get('source'), str) or not saved['source'] or \
            not isinstance(saved.get('database'), str) or type(saved.get('snapshotDone')) is not bool:
        return {'status': 'checkpoint_invalid_or_missing'}
    position = saved.get('position')
    if not isinstance(position, dict):
        return {'status': 'checkpoint_invalid_or_missing'}
    file, offset = position.get('file'), position.get('position')
    if not isinstance(file, str) or not BINLOG.fullmatch(file) or type(offset) is not int or offset < 4:
        return {'status': 'checkpoint_invalid_or_missing'}
    with connection.cursor() as cursor:
        cursor.execute('SELECT @@server_uuid, DATABASE(), @@binlog_format, @@binlog_row_image, @@binlog_row_metadata')
        source, database, format_, image, metadata = cursor.fetchone()
        report = {'sourceMatches': saved['source'] == source, 'databaseMatches': saved['database'] == database,
                  'rowMetadataMatches': (format_, image, metadata) == ('ROW', 'FULL', 'FULL'),
                  'snapshotAcknowledged': saved['snapshotDone'], 'file': file, 'position': offset}
        if not report['sourceMatches'] or not report['databaseMatches']:
            return {**report, 'status': 'source_mismatch'}
        cursor.execute('SHOW BINARY LOGS')
        logs = {row[0]: row[1] for row in cursor.fetchall()}
        if file not in logs or offset > logs[file]:
            return {**report, 'status': 'position_unavailable'}
        if offset == logs[file]:
            return {**report, 'status': 'at_file_end', 'newerFileExists': list(logs)[-1] != file}
        cursor.execute('SHOW BINLOG EVENTS IN %s FROM %s LIMIT 16', (file, offset))
        # MySQL also supplies a raw Info column. Never return SQL, row contents or identifiers from it.
        rows = cursor.fetchall()
        if not rows or rows[0][0] != file or rows[0][1] != offset:
            return {**report, 'status': 'event_boundary_unconfirmed'}
        events = [{'position': int(row[1]), 'type': row[2] if row[2] in EVENT_NAMES else 'Other'}
                  for row in rows]
        return {**report, 'status': 'position_available', 'nextEvents': events}


def in_app():
    import pymysql
    before = load_checkpoint()
    if not before:
        return {'status': 'checkpoint_invalid_or_missing'}
    password = sys.stdin.buffer.readline(256).strip().decode('ascii')
    if not re.fullmatch('[0-9a-f]{64}', password):
        return {'status': 'credential_unavailable'}
    try:
        with pymysql.connect(host='127.0.0.1', port=44576, user='id_recharge_events', password=password,
                             database=DATABASE, ssl_ca='/run/recharge-mysql-ca.pem', ssl_verify_cert=True,
                             connect_timeout=5, read_timeout=6, write_timeout=5, autocommit=True) as connection:
            report = compare(connection, before)
    except pymysql.MySQLError as error:
        if error.args and error.args[0] in (1044, 1045, 1142, 1227):
            return {'status': 'reader_access_denied'}
        return {'status': 'mysql_read_unavailable'}
    if before != load_checkpoint():
        return {'status': 'checkpoint_changed_during_read'}
    return report


def from_host():
    # The existing service credential travels only through a private pipe to the existing app container.
    with subprocess.Popen(['systemd-creds', 'decrypt', '--name=' + CREDENTIAL,
                           '/opt/id-business-independent/formal/private/' + CREDENTIAL + '.cred', '-'],
                          stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as secret:
        run = subprocess.run(['docker', 'exec', '-i', '-e', 'PYTHONPATH=/external-events-runtime',
                              'id-business-independent-app', 'python3', '-B', '-c',
                              Path(__file__).read_text(), '--in-app'],
                             stdin=secret.stdout, capture_output=True, timeout=25)
        secret.stdout.close()
        if secret.wait(timeout=5) or run.returncode:
            return {'status': 'inspection_unavailable'}
        return json.loads(run.stdout)


if __name__ == '__main__':
    try:
        if sys.argv[1:] == ['--in-app']:
            report = in_app()
        elif not sys.argv[1:]:
            report = from_host()
        else:
            raise ValueError('unexpected arguments')
    except Exception:
        report = {'status': 'inspection_unavailable'}
    print(json.dumps(report))
