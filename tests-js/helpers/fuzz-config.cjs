'use strict';

// PRAW's replay names and a deterministic CI default; no random-seeded regressions.
function fuzzConfig({ defaultSeed, defaultRuns = 100 }) {
  const seed = Number(process.env.HAX_FUZZ_SEED || defaultSeed);
  const numRuns = Number(process.env.HAX_FUZZ_RUNS || defaultRuns);
  if (!Number.isSafeInteger(seed) || !Number.isSafeInteger(numRuns) || numRuns < 1) {
    throw new Error('HAX_FUZZ_SEED must be an integer and HAX_FUZZ_RUNS must be a positive integer.');
  }
  return { seed, numRuns, ...(process.env.HAX_FUZZ_PATH ? { path: process.env.HAX_FUZZ_PATH } : {}) };
}

module.exports = { fuzzConfig };
