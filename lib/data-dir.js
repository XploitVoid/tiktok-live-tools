// lib/data-dir.js — Resolve the writable user-data directory (APP_ROOT by default, or TLR_DATA_DIR when packaged).

const path = require('path');

const APP_ROOT = path.resolve(__dirname, '..');

/**
 * Return the directory where user data (.env, recordings, settings, db, accounts, bin) is stored.
 * Uses TLR_DATA_DIR when provided (e.g. by the single-file portable .exe launcher), otherwise APP_ROOT.
 */
function getDataDir() {
  const override = typeof process.env.TLR_DATA_DIR === 'string' ? process.env.TLR_DATA_DIR.trim() : '';
  return override ? path.resolve(override) : APP_ROOT;
}

/**
 * Resolve path segments relative to the active writable data directory.
 */
function dataPath(...segments) {
  return path.join(getDataDir(), ...segments);
}

module.exports = {
  APP_ROOT,
  getDataDir,
  dataPath,
};
