/** @type {import('jest').Config} */
module.exports = {
  testEnvironment: 'node',
  moduleFileExtensions: ['ts', 'js'],
  transform: {
    '^.+\\.ts$': ['ts-jest', { tsconfig: 'tsconfig.json' }],
  },
  roots: ['<rootDir>/src'],
  testMatch: ['**/test/**/*.test.ts'],
  coverageReporters: ['json', 'lcov', 'text', 'cobertura'],
  collectCoverageFrom: ['src/**/*.ts', '!src/test/**/*.ts'],
  // VS Code's API only exists inside the extension host, so tests use a mock
  moduleNameMapper: {
    '^vscode$': '<rootDir>/src/test/vscode-mock.ts',
  },
  setupFilesAfterEnv: ['<rootDir>/src/test/setup.js'],
};
