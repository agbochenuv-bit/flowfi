import { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';

/**
 * Stable resource validators for conditional stream reads.
 *
 * ETags are derived from the canonical resource version and checkpoint
 * identity (never timestamps), so polling clients can safely revalidate
 * unchanged stream representations and receive 304 Not Modified only when
 * the representation is byte-for-byte identical.
 */

export interface StreamValidatorInput {
  /** Canonical resource version (e.g. ledger sequence / snapshot version). */
  resourceVersion: string | number;
  /** Checkpoint identity the representation was read at. */
  checkpointId: string;
  /** Optional canonical payload used to guarantee representation identity. */
  payload?: unknown;
}

/**
 * Derive a strong ETag from canonical resource version + checkpoint identity.
 * If a payload is supplied it is included so that two different
 * representations can never share a validator.
 */
export function deriveStreamEtag(input: StreamValidatorInput): string {
  const hash = crypto.createHash('sha256');
  hash.update(String(input.resourceVersion));
  hash.update('\u0000');
  hash.update(String(input.checkpointId));
  if (input.payload !== undefined) {
    hash.update('\u0000');
    hash.update(stableStringify(input.payload));
  }
  return `"${hash.digest('hex')}"`;
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'null';
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys
    .map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`)
    .join(',')}}`;
}

/**
 * Parse an If-None-Match header into a list of entity tags.
 * Supports weak comparison prefixes and the wildcard `*`.
 */
export function parseIfNoneMatch(header: string | undefined): string[] {
  if (!header) return [];
  return header
    .split(',')
    .map((tag) => tag.trim())
    .filter((tag) => tag.length > 0);
}

function normalizeTag(tag: string): string {
  return tag.startsWith('W/') ? tag.slice(2) : tag;
}

/**
 * Determine whether the client's conditional request matches the current
 * representation validator. Uses weak comparison per RFC 7232 for
 * If-None-Match.
 */
export function matchesIfNoneMatch(
  header: string | undefined,
  etag: string,
): boolean {
  const tags = parseIfNoneMatch(header);
  if (tags.length === 0) return false;
  const normalized = normalizeTag(etag);
  return tags.some((tag) => tag === '*' || normalizeTag(tag) === normalized);
}

/**
 * Express middleware that attaches a stable ETag to a stream response and
 * short-circuits with 304 Not Modified when the client already holds the
 * identical representation.
 *
 * IMPORTANT: This middleware must be mounted AFTER authorization and
 * freshness/ledger checks have run, so that conditional requests are only
 * honored once authorization and freshness requirements are satisfied.
 *
 * The validator is computed from the response body produced by the handler,
 * combined with the canonical resource version and checkpoint identity
 * supplied via `res.locals`. If those are absent, no ETag is emitted and the
 * response is passed through untouched (never presenting partial results as
 * canonical).
 */
export function streamConditionalRead(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const originalJson = res.json.bind(res);

  res.json = ((body: unknown) => {
    const resourceVersion = res.locals?.resourceVersion;
    const checkpointId = res.locals?.checkpointId;

    // Only emit validators when canonical provenance is available.
    if (
      resourceVersion === undefined ||
      resourceVersion === null ||
      checkpointId === undefined ||
      checkpointId === null
    ) {
      return originalJson(body);
    }

    const etag = deriveStreamEtag({
      resourceVersion,
      checkpointId,
      payload: body,
    });

    res.setHeader('ETag', etag);
    res.setHeader('Cache-Control', 'private, no-cache');

    if (matchesIfNoneMatch(req.headers['if-none-match'], etag)) {
      res.status(304);
      res.removeHeader('Content-Type');
      res.removeHeader('Content-Length');
      return res.end();
    }

    return originalJson(body);
  }) as Response['json'];

  next();
}

export default streamConditionalRead;
