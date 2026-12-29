const path = require("node:path");
const { getDefaultConfig } = require("expo/metro-config");

const config = getDefaultConfig(__dirname);
// The app shows the web client's own translations (src/i18n/index.tsx), which live outside
// this project.
config.watchFolders = [
  ...(config.watchFolders ?? []),
  path.resolve(__dirname, "../client/messages"),
];

module.exports = config;
