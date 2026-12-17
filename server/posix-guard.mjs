export const isPosix = process.platform !== 'win32' && typeof process.getuid === 'function';

export function hasPosixOwner(stat, uid = isPosix ? process.getuid() : undefined) {
  return !isPosix || stat.uid === uid;
}

export function hasPosixGroup(stat, gid = isPosix ? process.getgid?.() : undefined) {
  return !isPosix || gid === undefined || stat.gid === gid;
}

export function hasPosixMode(stat, mode) {
  return !isPosix || (stat.mode & 0o777) === mode;
}

export function isPosixPrivate(stat) {
  return !isPosix || (stat.mode & 0o077) === 0;
}
