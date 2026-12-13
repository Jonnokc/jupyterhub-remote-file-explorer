// Jest setup: runs before each test file.

const vscode = require('vscode');
const { disposeLog } = require('../log');

beforeEach(() => {
  jest.clearAllMocks();
  vscode.__setConfiguration({});
  // Start each test with a fresh output channel so log assertions see only its lines.
  disposeLog();
});
