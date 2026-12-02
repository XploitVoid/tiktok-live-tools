// get-stream.js — Print HLS / FLV pull URLs for a live TikTok user.
// Usage: node get-stream.js <username>
//   e.g. node get-stream.js tv_asahi_news
//
// Output is JSON on stdout. Exits non-zero if user is not live.

const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env'), quiet: true });
if (!process.env.QUIET_LOGS) process.env.QUIET_LOGS = '1';
const { getProvider, parseChannelInput } = require('./lib/providers');
const stealth = require('./lib/stealth');
const { safeError } = require('./lib/utils');

async function main() {
  const { platform, username } = parseChannelInput(process.argv[2], 'tiktok');
  if (!username) {
    console.error('Usage: node get-stream.js <channel_or_url>');
    process.exit(2);
  }

  try {
    stealth.assertStealthTransportAllowed(platform);
    const provider = getProvider(platform);
    const apiData = await provider.fetchLiveStatus(username);
    if (!provider.isLive(apiData)) {
      console.error(`${platform}:${username} is not live right now.`);
      process.exit(1);
    }
    const streams = provider.extractStreamUrls(apiData);
    const out = provider.buildSummary(username, apiData, streams);
    console.log(JSON.stringify(out, null, 2));
  } catch (err) {
    console.error('Error:', safeError(err));
    process.exit(2);
  }
}

main();
