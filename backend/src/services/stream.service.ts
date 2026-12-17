import { createHash } from 'crypto';
import { Request, Response } from 'express';

/**
 * Canonical identity of a stream representation.
 *
 * The validator is derived from the canonical resource version and the
 * checkpoint identity (ledger sequence + checkpoint hash) that the
 * representation was built from. Timestamps are intentionally excluded:
 * they do not prove which canonical data version was read.
 */
export interface StreamCheckpointIdentity {
  ledgerSequence: number;
  checkpointHash: string;
}

export interface StreamResourceVersion {
  resourceVersion: string;
  checkpoint: StreamCheckpointIdentity;
}

export interface StreamReadResult<T> {
  /** Canonical payload. Only present when the read is canonical and fresh. */
  data: T;
  /** Canonical resource version + checkpoint identity used to build `data`. */
  version: StreamResourceVersion;
  /** True only when the result is canonical (not partial/best-effort). */
  canonical: boolean;
}

export interface StreamReadOptions {
  /** Minimum ledger sequence the caller requires; stale reads are rejected. */
  minLedgerSequence?: number;
  /** Maximum ledger sequence the caller will accept as fresh. */
  maxLedgerSequence?: number;
}

export interface StreamReadContext {
  /** Authorization check evaluated before any conditional handling. */
  authorize: () => Promise<boolean> | boolean;
  /** Bounded loader returning the canonical representation for a checkpoint. */
  load: (options: StreamReadOptions) => Promise<StreamReadResult<unknown>>;
}

/**
 * Derive a stable ETag from the canonical resource version and checkpoint
 * identity. Deterministic for identical canonical data; changes whenever the
 * resource version or checkpoint moves.
 */
export function deriveStreamEtag(version: StreamResourceVersion): string {
  const canonical = [
    'v1',
    version.resourceVersion,
    String(version.checkpoint.ledgerSequence),
    version.checkpoint.checkpointHash,
  ].join('|');
  const digest = createHash('sha256').update(canonical).digest('base64url');
  return `"${digest}"`;
}

/**
 * Parse an If-None-Match header into a list of entity-tags.
 * Supports comma-separated lists and the weak prefix; weak tags are compared
 * using weak comparison per RFC 9110 for If-None-Match.
 */
export function parseIfNoneMatch(header: string | undefined): string[] {
  if (!header) return [];
  return header
    .split(',')
    .map((tag) => tag.trim())
    .filter((tag) => tag.length > 0)
    .map((tag) => (tag.startsWith('W/') ? tag.slice(2) : tag));
}

function etagMatches(ifNoneMatch: string[], etag: string): boolean {
  if (ifNoneMatch.includes('*')) return true;
  const normalized = etag.startsWith('W/') ? etag.slice(2) : etag;
  return ifNoneMatch.includes(normalized);
}

function isFresh(
  checkpoint: StreamCheckpointIdentity,
  options: StreamReadOptions,
): boolean {
  if (
    options.minLedgerSequence !== undefined &&
    checkpoint.ledgerSequence < options.minLedgerSequence
  ) {
    return false;
  }
  if (
    options.maxLedgerSequence !== undefined &&
    checkpoint.ledgerSequence > options.maxLedgerSequence
  ) {
    return false;
  }
  return true;
}

/**
 * Handle a conditional stream read.
 *
 * Order of evaluation is deliberate:
 *   1. Authorization is checked first; unauthorized callers never learn
 *      whether a representation exists or matches a validator.
 *   2. Freshness requirements are evaluated against the canonical checkpoint;
 *      stale or non-canonical results are never presented as canonical and
 *      never produce a 304.
 *   3. Only then is If-None-Match honored, and only when the derived ETag
 *      matches the identical canonical representation.
 */
export async function handleConditionalStreamRead(
  req: Request,
  res: Response,
  context: StreamReadContext,
  options: StreamReadOptions = {},
): Promise<void> {
  const authorized = await context.authorize();
  if (!authorized) {
    res.status(403).json({ error: 'forbidden' });
    return;
  }

  const result = await context.load(options);

  // Never present partial or best-effort results as canonical.
  if (!result.canonical) {
    res.status(503).json({ error: 'canonical representation unavailable' });
    return;
  }

  // Freshness must be satisfied before any conditional handling.
  if (!isFresh(result.version.checkpoint, options)) {
    res.status(409).json({ error: 'stale checkpoint' });
    return;
  }

  const etag = deriveStreamEtag(result.version);
  res.setHeader('ETag', etag);
  res.setHeader('Cache-Control', 'private, no-cache');

  const ifNoneMatch = parseIfNoneMatch(req.header('If-None-Match'));
  if (etagMatches(ifNoneMatch, etag)) {
    res.status(304).end();
    return;
  }

  res.status(200).json({
    data: result.data,
    resourceVersion: result.version.resourceVersion,
    checkpoint: result.version.checkpoint,
  });
}
