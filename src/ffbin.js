'use strict';

function pick(envKey) {
  const v = String(process.env[envKey] || '').trim();
  return v || null;
}

const FFMPEG = pick('JZ_FFMPEG') || 'ffmpeg';
const FFPROBE = pick('JZ_FFPROBE') || 'ffprobe';

module.exports = { FFMPEG, FFPROBE };
