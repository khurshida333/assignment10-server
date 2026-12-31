// server/src/config/transactions.js
import mongoose from "mongoose";

const SNAPSHOT_READ_CONCERN = Object.freeze({ level: "snapshot" });
const MAJORITY_WRITE_CONCERN = Object.freeze({ w: "majority" });
const UNKNOWN_COMMIT_LABEL = "UnknownTransactionCommitResult";
const TRANSIENT_TRANSACTION_LABEL = "TransientTransactionError";

export const DEFAULT_TRANSACTION_OPTIONS = Object.freeze({
  readConcern: SNAPSHOT_READ_CONCERN,
  writeConcern: MAJORITY_WRITE_CONCERN,
  readPreference: "primary",
});

export const TRANSACTION_COMMIT_OUTCOMES = Object.freeze({
  FAILED: "failed",
  UNKNOWN: "unknown",
});

export class TransactionCommitError extends Error {
  constructor(
    message = "The transaction commit outcome could not be confirmed.",
    { outcome = TRANSACTION_COMMIT_OUTCOMES.UNKNOWN, cause } = {},
  ) {
    super(message);
    this.name = "TransactionCommitError";
    this.outcome = outcome;
    this.cause = cause;
  }
}

function hasErrorLabel(error, label) {
  if (!error || typeof error !== "object") {
    return false;
  }

  if (Array.isArray(error.errorLabels) && error.errorLabels.includes(label)) {
    return true;
  }

  if (typeof error.hasErrorLabel === "function") {
    try {
      return error.hasErrorLabel(label) === true;
    } catch {
      return false;
    }
  }

  return false;
}

function classifyCommitError(error) {
  if (hasErrorLabel(error, UNKNOWN_COMMIT_LABEL)) {
    return TRANSACTION_COMMIT_OUTCOMES.UNKNOWN;
  }

  const { MongoServerError, MongoTransactionError, MongoWriteConcernError } =
    mongoose.mongo ?? {};

  if (
    typeof MongoWriteConcernError === "function" &&
    error instanceof MongoWriteConcernError
  ) {
    return TRANSACTION_COMMIT_OUTCOMES.UNKNOWN;
  }

  if (
    typeof MongoTransactionError === "function" &&
    error instanceof MongoTransactionError
  ) {
    return TRANSACTION_COMMIT_OUTCOMES.FAILED;
  }

  if (hasErrorLabel(error, TRANSIENT_TRANSACTION_LABEL)) {
    return TRANSACTION_COMMIT_OUTCOMES.FAILED;
  }

  if (
    typeof MongoServerError === "function" &&
    error instanceof MongoServerError
  ) {
    return TRANSACTION_COMMIT_OUTCOMES.FAILED;
  }

  // Network, timeout, topology, and unrecognized commit failures cannot
  // establish whether MongoDB committed the transaction.
  return TRANSACTION_COMMIT_OUTCOMES.UNKNOWN;
}

async function abortSafely(session) {
  try {
    if (session.inTransaction()) {
      await session.abortTransaction();
    }
  } catch {
    // Abort attempts are best-effort cleanup. They never prove the outcome of
    // an ambiguous commit and must not replace the primary error.
  }
}

/**
 * Runs an asynchronous callback inside a MongoDB transaction.
 *
 * MongoDB transactions require a replica set or sharded cluster (including
 * MongoDB Atlas clusters). Standalone MongoDB deployments reject transaction
 * operations; this helper propagates that error and never falls back to a
 * non-transactional write.
 *
 * Do not perform external network calls inside the callback. Keep transactions
 * limited to database work so locks are held briefly.
 */
export async function runInTransaction(work, transactionOptions = {}) {
  if (typeof work !== "function") {
    throw new TypeError("Transaction callback must be a function.");
  }

  const session = await mongoose.startSession();

  try {
    session.startTransaction({
      ...DEFAULT_TRANSACTION_OPTIONS,
      ...transactionOptions,
      readConcern:
        transactionOptions.readConcern ??
        DEFAULT_TRANSACTION_OPTIONS.readConcern,
      writeConcern:
        transactionOptions.writeConcern ??
        DEFAULT_TRANSACTION_OPTIONS.writeConcern,
    });

    let result;

    try {
      result = await work(session);
    } catch (error) {
      await abortSafely(session);
      throw error;
    }

    try {
      await session.commitTransaction();
    } catch (error) {
      const outcome = classifyCommitError(error);

      await abortSafely(session);

      throw new TransactionCommitError(
        outcome === TRANSACTION_COMMIT_OUTCOMES.UNKNOWN
          ? "The transaction commit outcome could not be confirmed."
          : "The transaction commit failed.",
        { outcome, cause: error },
      );
    }

    return result;
  } finally {
    try {
      await session.endSession();
    } catch {
      // A cleanup failure after a confirmed commit, callback error, or commit
      // error must not replace the outcome already established above.
    }
  }
}
