/**
 * Runtime error overlay: message extraction and noise filtering.
 * Run with: npx tsx tests/runtime-error-overlay.test.ts
 */
import assert from 'node:assert/strict';
import { describeRuntimeError, isIgnorableRuntimeError } from '../src/ui/runtime-error-overlay.ts';

assert.equal(describeRuntimeError(new Error('chunk failed')), 'chunk failed');
assert.equal(describeRuntimeError(new TypeError('')), 'TypeError');
assert.equal(describeRuntimeError('plain'), 'plain');
assert.equal(describeRuntimeError({ a: 1 }), '{"a":1}');
assert.equal(describeRuntimeError(undefined), 'undefined');
assert.ok(isIgnorableRuntimeError('ResizeObserver loop completed with undelivered notifications.'));
assert.ok(isIgnorableRuntimeError('AbortError: The operation was aborted'));
assert.ok(!isIgnorableRuntimeError('Failed to fetch dynamically imported module: chunks/net-abc.js'));
console.log('✅ runtime-error-overlay: 8 checks passed');
