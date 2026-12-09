// Imported first by every test that builds throwaway git repos. A git hook (the pre-commit
// jobs run these tests) exports GIT_DIR, GIT_INDEX_FILE and the author variables, and git
// commands run in a temp directory follow them back to the repository being committed to:
// they commit into it and rewrite its config (core.bare, user.*). Dropping every GIT_*
// variable keeps each temp repo on its own.
for (const key of Object.keys(process.env)) {
  if (key.startsWith("GIT_")) delete process.env[key];
}
