/**
 * domain/errors.js — 领域层错误码。
 *
 * 纯常量与一个轻量 Error 子类；零 IO，方便上层（application/adapters）复用。
 */
export const ERROR_CODES = Object.freeze({
  INVALID_TRUST: 'invalid-trust',
  INVALID_ID: 'invalid-id',
  INVALID_TYPE: 'invalid-type',
  INVALID_STATUS: 'invalid-status',
  INVALID_FIELD: 'invalid-field',
  MISSING_FIELD: 'missing-field',
  BAD_TIME: 'bad-time',
  DUPLICATE_KEY: 'duplicate-key',
  UNSUPPORTED_MULTILINE: 'unsupported-multiline-block',
  UNSUPPORTED_SCHEMA: 'unsupported-schema',
  SCHEMA_TOO_NEW: 'SCHEMA_TOO_NEW',
  MISSING_SCHEMA: 'missing-schema',
  SUSPICIOUS_MEMORY_FILE: 'suspicious-memory-file',
  DIR_MISMATCH: 'dir-mismatch',
  INBOX_TRUST: 'inbox-trust',
  ARCHIVE_LIFECYCLE: 'archive-lifecycle',
  EMPTY_BODY: 'empty-body',
  RELATION_CYCLE: 'relation-cycle',
  RELATION_TOO_DEEP: 'relation-too-deep',
});

export class DomainError extends Error {
  constructor(code, message, details = {}) {
    super(message || code);
    this.name = 'DomainError';
    this.code = code;
    this.details = details;
  }
}
