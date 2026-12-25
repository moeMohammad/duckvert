import assert from 'node:assert/strict';
import { ConvertError, type ErrorCode } from '../../src/shared/jobs.ts';

/** Asserts that a promise rejects with a `ConvertError` of this code, and returns the error. */
export async function rejectsWith(
  promise: Promise<unknown>,
  code: ErrorCode,
): Promise<ConvertError> {
  try {
    await promise;
  } catch (err) {
    assert.ok(err instanceof ConvertError, `expected ConvertError, got ${String(err)}`);
    assert.equal(err.code, code, err.message);
    return err;
  }
  assert.fail(`expected rejection with ${code}`);
}
