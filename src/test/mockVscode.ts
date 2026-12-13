import * as vscode from 'vscode';
import type * as mock from './vscode-mock';

/**
 * The `vscode` module as tests see it. jest.config.js maps `vscode` to
 * vscode-mock.ts, so this is the mock, typed as such: tests can queue answers
 * with mockResolvedValueOnce without fighting @types/vscode's overloads.
 */
export const mockVscode = vscode as unknown as typeof mock;
