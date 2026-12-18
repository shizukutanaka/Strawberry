// src/db/json/file-permissions.js
// Permission policy for persisted JSON files and their local backup copies.
// These files can contain credentials or revocation state, so they must not be
// readable by other users merely because the process was started with a loose
// umask. Copy sources are tightened before copying; the destination chmod
// then enforces this policy after the copy.
const fs = require('fs');

const PERSISTED_FILE_MODE = 0o600;
const PERSISTED_DIR_MODE = 0o700;

function mkdirPersistedDirSync(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: PERSISTED_DIR_MODE });
}

// Best-effort migration for files written before this policy.
function tightenPersistedFileSync(filePath) {
  try { fs.chmodSync(filePath, PERSISTED_FILE_MODE); } catch (_) {}
}

function copyPersistedFileSync(src, dest) {
  tightenPersistedFileSync(src);
  fs.copyFileSync(src, dest);
  fs.chmodSync(dest, PERSISTED_FILE_MODE);
}

module.exports = {
  PERSISTED_FILE_MODE,
  PERSISTED_DIR_MODE,
  mkdirPersistedDirSync,
  tightenPersistedFileSync,
  copyPersistedFileSync,
};
