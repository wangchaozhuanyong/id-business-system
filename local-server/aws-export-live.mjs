import { generateKeyPairSync } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ensureDataDirectories, PATHS, PROJECT_ROOT } from './config.mjs';

ensureDataDirectories();

const INSTANCE_ID = 'i-0838cebf64f0e2a89';
const REGION = 'ap-northeast-1';
const BUCKET = 'id-business-v2-backups-098208446664-ap-northeast-1';
const S3_KEY = 'mysql/daily/local-migration/aws-live-bundle.enc';

const privPath = join(PATHS.privateDir, 'migration-transfer-private.pem');
const pubPath = join(PATHS.privateDir, 'migration-transfer-public.pem');

if (!existsSync(privPath) || !existsSync(pubPath)) {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
  });
  writeFileSync(privPath, privateKey);
  writeFileSync(pubPath, publicKey);
  console.log('✅ 已在本地生成一次性迁移密钥对（私钥绝不离开本机 D:\\IDBusinessData\\private\\）');
}

const pubPemB64 = Buffer.from(readFileSync(pubPath, 'utf8'), 'utf8').toString('base64');

// Python script that runs on EC2 via SSM: collects live consistent SQLite + MySQL + Drive config + secrets,
// encrypts in RAM/tmp with AES-256-GCM + our local RSA public key, uploads ciphertext to private S3, and cleans tmp.
const remotePy = `
import base64, hashlib, json, os, shutil, subprocess, tarfile, tempfile
from pathlib import Path

ROOT = Path('/opt/id-business-independent/formal')
PUB_PEM = base64.b64decode('${pubPemB64}').decode('utf-8')
BUCKET = '${BUCKET}'
S3_KEY = '${S3_KEY}'

tmp = Path(tempfile.mkdtemp(prefix='id-local-mig-'))
try:
    stage = tmp / 'stage'
    (stage / 'sqlite').mkdir(parents=True)
    (stage / 'secrets').mkdir(parents=True)
    (stage / 'google-drive-backup' / 'outbox').mkdir(parents=True)
    (stage / 'recharge-data').mkdir(parents=True)

    # 1. WAL-safe SQLite snapshot via the running Node image
    image = (ROOT / 'node-image-id').read_text().strip()
    sqlite_src = ROOT / 'data/local-business.sqlite'
    owner = sqlite_src.stat()
    snap_js = """
import { DatabaseSync, backup } from 'node:sqlite';
import { readFile } from 'node:fs/promises';
const db = new DatabaseSync('/source/local-business.sqlite', { readOnly: true, timeout: 5000 });
try { await backup(db, '/snapshot/local-business.sqlite'); } finally { db.close(); }
process.stdout.write(await readFile('/snapshot/local-business.sqlite'));
"""
    snap = subprocess.check_output([
        'docker', 'run', '--rm', '--pull=never', '--network', 'none', '--read-only',
        '--user', f'{owner.st_uid}:{owner.st_gid}',
        '--tmpfs', '/snapshot:rw,nosuid,nodev,size=128m,mode=1777',
        '--mount', f'type=bind,src={sqlite_src.parent},dst=/source,readonly',
        '--entrypoint', 'node', image, '--input-type=module', '-e', snap_js
    ], timeout=45)
    (stage / 'sqlite' / 'local-business.sqlite').write_bytes(snap)
    for name in ('local-business.sqlite.key', 'local-auth.json', 'local-auth.json.security.json', 'local-apple-relay.json'):
        p = ROOT / 'data' / name
        if p.is_file():
            shutil.copy2(p, stage / 'sqlite' / name)

    # 2. Live transaction-consistent mysqldump
    mysql_pwd = subprocess.check_output([
        'systemd-creds', 'decrypt', '--name=independent-mysql-app',
        str(ROOT / 'private/independent-mysql-app.cred'), '-'
    ]).decode().strip()
    dump = subprocess.run([
        'docker', 'exec', '-i', 'id-business-independent-formal-mysql',
        'bash', '-ec',
        'IFS= read -r MYSQL_PWD; export MYSQL_PWD; exec mysqldump --host=127.0.0.1 --user=id_redesign_recharge '
        '--single-transaction --skip-lock-tables --no-tablespaces --set-gtid-purged=OFF --databases id_redesign_codexdaichong_prod'
    ], input=(mysql_pwd + '\\n').encode(), capture_output=True, check=True, timeout=90)
    (stage / 'mysql.sql').write_bytes(dump.stdout)

    # 3. Decrypt .cred files & Google Drive live config
    for cred in sorted((ROOT / 'private').glob('*.cred')):
        try:
            val = subprocess.check_output(['systemd-creds', 'decrypt', f'--name={cred.stem}', str(cred), '-'])
            (stage / 'secrets' / f'{cred.stem}.txt').write_bytes(val)
        except Exception:
            pass
    run_drive_cfg = Path('/run/id-business-independent-drive-backup/config.json')
    if run_drive_cfg.is_file():
        shutil.copy2(run_drive_cfg, stage / 'secrets' / 'google-drive-backup-config.json')
    for rel in ('recipient.pem', 'settings.json', 'outbox/checkpoint.json'):
        p = ROOT / 'google-drive-backup' / rel
        if p.is_file():
            dst = stage / 'google-drive-backup' / rel
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(p, dst)

    # 4. Copy recharge-data (excluding browser-pool cache)
    for sub in ('product_files', 'data'):
        src_dir = ROOT / 'recharge-data' / sub
        if src_dir.is_dir():
            for root_dir, dirs, files in os.walk(src_dir):
                rel_root = Path(root_dir).relative_to(ROOT / 'recharge-data')
                if rel_root.parts[:2] == ('data', 'browser-pool'):
                    dirs[:] = []
                    continue
                for fname in files:
                    fp = Path(root_dir) / fname
                    if fp.is_file() and not fp.is_symlink():
                        dst = stage / 'recharge-data' / rel_root / fname
                        dst.parent.mkdir(parents=True, exist_ok=True)
                        shutil.copy2(fp, dst)

    # 5. Pack tar.gz
    tar_path = tmp / 'bundle.tar.gz'
    with tarfile.open(tar_path, 'w:gz') as tf:
        for item in stage.iterdir():
            tf.add(item, arcname=item.name)

    # 6. Encrypt tar.gz with AES-256-GCM + our local RSA public key using Node inside pinned image
    (tmp / 'pub.pem').write_text(PUB_PEM)
    seal_js = """
import { createCipheriv, createHash, publicEncrypt, randomBytes, constants } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
const plain = readFileSync('/work/bundle.tar.gz');
const pub = readFileSync('/work/pub.pem', 'utf8');
const key = randomBytes(32);
const iv = randomBytes(12);
const cipher = createCipheriv('aes-256-gcm', key, iv);
const enc = Buffer.concat([cipher.update(plain), cipher.final()]);
const tag = cipher.getAuthTag();
const wrappedKey = publicEncrypt({ key: pub, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, key);
const header = Buffer.from(JSON.stringify({
  version: 1,
  plainBytes: plain.length,
  plainSha256: createHash('sha256').update(plain).digest('hex'),
  iv: iv.toString('base64'),
  tag: tag.toString('base64'),
  wrappedKey: wrappedKey.toString('base64')
}));
const len = Buffer.alloc(4);
len.writeUInt32BE(header.length, 0);
writeFileSync('/work/bundle.enc', Buffer.concat([Buffer.from('IDMG', 'ascii'), len, header, enc]));
console.log(JSON.stringify({ plainBytes: plain.length, encBytes: 8 + header.length + enc.length }));
"""
    sealed_out = subprocess.check_output([
        'docker', 'run', '--rm', '--pull=never', '--network', 'none',
        '--mount', f'type=bind,src={tmp},dst=/work',
        '--entrypoint', 'node', image, '--input-type=module', '-e', seal_js
    ], timeout=45).decode().strip()

    # 7. Upload ciphertext to private S3 using EC2 instance role
    env = {k: v for k, v in os.environ.items() if not k.startswith('AWS_')}
    subprocess.check_call([
        'aws', '--region', 'ap-northeast-1', 's3api', 'put-object',
        '--bucket', BUCKET, '--key', S3_KEY,
        '--body', str(tmp / 'bundle.enc'),
        '--server-side-encryption', 'AES256'
    ], env=env, stdout=subprocess.DEVNULL)
    print('EXPORT_OK', sealed_out, f's3://{BUCKET}/{S3_KEY}')
finally:
    shutil.rmtree(tmp, ignore_errors=True)
`;

const remotePyB64 = Buffer.from(remotePy, 'utf8').toString('base64');
const ssmCommand = `echo ${remotePyB64} | base64 -d | python3 -B -`;

if (process.argv.includes('--print-cloudshell')) {
  const params = JSON.stringify({ commands: [ssmCommand] });
  const scriptPath = join(PATHS.backupsDir, 'run-in-cloudshell.sh');
  const cloudshellScript = [
    `set -e`,
    `CMD_ID=$(aws ssm send-command --region ${REGION} --instance-ids ${INSTANCE_ID} --document-name AWS-RunShellScript --comment "Encrypted live export to local PC" --parameters '${params.replace(/'/g, "'\\''")}' --query Command.CommandId --output text)`,
    `echo "SSM Command ID: $CMD_ID"`,
    `aws ssm wait command-executed --region ${REGION} --command-id "$CMD_ID" --instance-id ${INSTANCE_ID}`,
    `aws ssm get-command-invocation --region ${REGION} --command-id "$CMD_ID" --instance-id ${INSTANCE_ID} --query "[Status,StandardOutputContent,StandardErrorContent]" --output text`
  ].join('\n');
  writeFileSync(scriptPath, cloudshellScript + '\n');
  console.log('CloudShell 脚本已写入：' + scriptPath);
  process.exit(0);
}

// Direct local AWS CLI mode (when aws login / credentials are active locally)
try {
  execFileSync('aws', ['sts', 'get-caller-identity', '--region', REGION], { stdio: 'pipe' });
} catch {
  console.error('AWS_NOT_LOGGED_IN');
  process.exit(2);
}

console.log('1/4 正在向 AWS EC2 发送加密实时导出指令…');
const cmdId = execFileSync('aws', [
  'ssm', 'send-command',
  '--region', REGION,
  '--instance-ids', INSTANCE_ID,
  '--document-name', 'AWS-RunShellScript',
  '--comment', 'Encrypted live export to local PC',
  '--parameters', JSON.stringify({ commands: [ssmCommand] }),
  '--query', 'Command.CommandId',
  '--output', 'text'
], { encoding: 'utf8' }).trim();
console.log('  SSM CommandId:', cmdId);

console.log('2/4 等待 EC2 打包加密并上传至私有 S3…');
execFileSync('aws', [
  'ssm', 'wait', 'command-executed',
  '--region', REGION,
  '--command-id', cmdId,
  '--instance-id', INSTANCE_ID
], { stdio: 'inherit' });

const output = execFileSync('aws', [
  'ssm', 'get-command-invocation',
  '--region', REGION,
  '--command-id', cmdId,
  '--instance-id', INSTANCE_ID,
  '--query', '[Status,StandardOutputContent,StandardErrorContent]',
  '--output', 'text'
], { encoding: 'utf8' });
console.log(output.trim());

const localBundle = join(PATHS.backupsDir, 'aws-live-bundle.enc');
console.log('3/4 正在将加密迁移包下载到 ' + localBundle + ' …');
execFileSync('aws', [
  's3', 'cp', `s3://${BUCKET}/${S3_KEY}`, localBundle, '--region', REGION
], { stdio: 'inherit' });

console.log('4/4 正在清理 S3 临时迁移文件并导入到本地 D:\\IDBusinessData …');
execFileSync('aws', [
  's3', 'rm', `s3://${BUCKET}/${S3_KEY}`, '--region', REGION
], { stdio: 'inherit' });

execFileSync(process.execPath, [join(PROJECT_ROOT, 'local-server', 'import-live-bundle.mjs'), localBundle], {
  stdio: 'inherit'
});
