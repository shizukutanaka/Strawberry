// src/db/json/file-permissions.js
// Permission policy for persisted JSON files and their local backup copies.
// These files can contain credentials or revocation state, so they must not be
// readable by other users merely because the process was started with a loose
// umask. Copy sources are tightened before copying; the destination chmod
// then enforces this policy after the copy.
const fs = require('fs');
const path = require('path');
const { randomBytes } = require('crypto');

const PERSISTED_FILE_MODE = 0o600;
const PERSISTED_DIR_MODE = 0o700;

function mkdirPersistedDirSync(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: PERSISTED_DIR_MODE });
}

// Best-effort migration for files written before this policy.
function tightenPersistedFileSync(filePath) {
  try { fs.chmodSync(filePath, PERSISTED_FILE_MODE); } catch (_) {}
}

function fsyncDirBestEffort(dir) {
  let dirFd;
  try {
    dirFd = fs.openSync(dir, 'r');
    fs.fsyncSync(dirFd);
  } catch (_) {
    return;
  } finally {
    if (dirFd !== undefined) {
      try { fs.closeSync(dirFd); } catch (_) {}
    }
  }
}

function copyPersistedFileSync(src, dest) {
  tightenPersistedFileSync(src);
  const dir = path.dirname(dest);
  mkdirPersistedDirSync(dir);
  const tmp = path.join(dir, `.${path.basename(dest)}.${process.pid}.${randomBytes(8).toString('hex')}.tmp`);
  try {
    fs.copyFileSync(src, tmp);
    fs.chmodSync(tmp, PERSISTED_FILE_MODE);
    let fd;
    try {
      fd = fs.openSync(tmp, 'r+');
      fs.fsyncSync(fd);
    } finally {
      if (fd !== undefined) {
        try { fs.closeSync(fd); } catch (_) {}
      }
    }
    fs.renameSync(tmp, dest);
    fsyncDirBestEffort(dir);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch (_) {}
    throw err;
  }
}

module.exports = {
  PERSISTED_FILE_MODE,
  PERSISTED_DIR_MODE,
  mkdirPersistedDirSync,
  tightenPersistedFileSync,
  copyPersistedFileSync,
};
