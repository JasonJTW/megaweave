/* eslint-disable @typescript-eslint/no-require-imports */
//* `pnpm run test:db`：*.db.test.ts 對真的 MySQL 跑（schema.sql 建庫），一次一個檔案
//* 連線設定見 src/testUtils/db/connection.ts；`make test` 會先跑 scripts/ensure-test-db.sh 起 mysql-test；單獨跑時先執行它，或用 `make test-db`
const base = require("./jest.config.js");

/** @type {import("jest").Config} **/
module.exports = {
  ...base,
  testMatch: ["<rootDir>/src/**/*.db.test.ts"],
  testPathIgnorePatterns: [],
  globalSetup: "<rootDir>/src/testUtils/db/globalSetup.ts",
  setupFiles: [...base.setupFiles, "<rootDir>/src/testUtils/db/env.ts"],
  maxWorkers: 1,
};
