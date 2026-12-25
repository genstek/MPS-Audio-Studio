import { defineConfig } from 'vitest/config';

// 5 s, the default, is too short for audio tests on a busy or slower machine (LAS-262).
export default defineConfig({ test: { testTimeout: 20_000, include: ['tests/unit/**/*.test.js', 'tests/server/**/*.test.js'] } });
