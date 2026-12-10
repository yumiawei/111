const fs = require('node:fs');
const path = require('node:path');

function embedUpdateAnnouncement(projectRoot, fragmentName, source) {
  if (fragmentName !== 'intro-and-home.html') return source;

  const marker = '<!-- EPhone current update announcement -->';
  const log = fs.readFileSync(path.join(projectRoot, 'update-log.html'), 'utf8').replace(/\r\n/g, '\n');
  const release = log.match(/<article class="version-card" id="(release-\d{8})">([\s\S]*?)<\/article>/);
  if (!source.includes(marker) || !release || !release[2].includes('data-update-section')) {
    throw new Error('Current update announcement is missing from the release log');
  }
  return source.replace(marker, () =>
    `<template id="current-update-announcement" data-release="${release[1]}">${release[2]}</template>`);
}

module.exports = embedUpdateAnnouncement;
