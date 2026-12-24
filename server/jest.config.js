/* eslint-disable @typescript-eslint/no-require-imports */
const { createDefaultPreset } = require("ts-jest");

// Transpile only (tsconfig.jest.json); `pnpm run typecheck` checks types
const tsJestTransformCfg = createDefaultPreset({
  tsconfig: "<rootDir>/tsconfig.jest.json",
}).transform;

// Jest loads CommonJS only. These packages, which react-email's plain-text rendering pulls in,
// ship ES modules only, so they are transpiled too.
const ESM_PACKAGES =
  "(?:domutils|domhandler|domelementtype|dom-serializer|entities)";

/** @type {import(\"jest\").Config} **/
module.exports = {
  testEnvironment: "node",
  transform: {
    ...tsJestTransformCfg,
    [`/node_modules/${ESM_PACKAGES}/.+\\.js$`]: [
      "ts-jest",
      {
        tsconfig: { allowJs: true, module: "commonjs", target: "es2022" },
        isolatedModules: true,
        diagnostics: false,
      },
    ],
  },
  // pnpm paths hold /node_modules/ twice: .pnpm/<name>@<version>/node_modules/<name>
  transformIgnorePatterns: [`/node_modules/(?!\\.pnpm/|${ESM_PACKAGES}/)`],
  // Runs before each test worker process starts, before any module is imported.
  // Sets the minimum env vars required by fail-fast validation in db.ts.
  setupFiles: ["<rootDir>/src/jest.setup.ts"],
  // pnpm run build / benchmark:api 會輸出 dist/，其中的 __mocks__ 會與 src 重複
  modulePathIgnorePatterns: ["<rootDir>/dist/"],
  //* 需要真 MySQL 的測試走 `pnpm run test:db`（jest.db.config.js）
  testPathIgnorePatterns: ["/node_modules/", "\\.db\\.test\\.ts$"],
  forceExit: true,
  // Half the cores: the default (all but one) saturated the machine when the suite ran next
  // to an E2E run or another worktree's hook, and timing-based tests then failed
  maxWorkers: "50%",
};
