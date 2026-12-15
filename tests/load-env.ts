// Loads .env.local for integration tests. Never logs or returns values (D-07).
try {
  process.loadEnvFile(".env.local");
} catch {
  // No .env.local (for example CI): integration tests that need secrets will fail by name.
}
