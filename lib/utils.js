// lib/utils.js — Backward-compatible facade re-exporting domain utility modules under lib/utils/.

module.exports = {
  ...require('./utils/paths'),
  ...require('./utils/network'),
  ...require('./utils/cdn-registry'),
  ...require('./utils/cookies'),
  ...require('./utils/events'),
};
