/**
 * Accounting export service.
 *
 * Exports organization payment records for accounting consumers while
 * preserving stable, caller-supplied remittance references across
 * schedule instances, lifecycle events, and export boundaries.
 *
 * Ledger amounts are kept in exact base units (stringified integers) until
 * a documented display/export boundary. A client submission is never
 * treated as on-chain settlement.
 */

export type RemittanceReferenceScope = {
  organizationId: string;
  network: string;
};

export type RemittanceTerms = {
  recipient: string;
  /** Exact base-unit amount, serialized as a string to avoid precision loss. */
  amountBaseUnits: string;
};

export type RemittanceReferenceRecord = {
  reference: string;
  organizationId: string;
  network: string;
  recipient: string;
  amountBaseUnits: string;
  streamId?: string;
  scheduleInstanceId?: string;
  createdAt: string;
};

export type RemittanceReferenceConflict = {
  code: 'REMITTANCE_REFERENCE_CONFLICT';
  reference: string;
  organizationId: string;
  network: string;
  existing: RemittanceTerms;
  incoming: RemittanceTerms;
};

export type RemittanceReferenceResult =
  | { ok: true; record: RemittanceReferenceRecord; idempotent: boolean }
  | { ok: false; conflict: RemittanceReferenceConflict };

export type LifecycleEvent = {
  type: string;
  occurredAt: string;
  remittanceReference?: string;
  streamId?: string;
  scheduleInstanceId?: string;
};

export type ScheduleInstance = {
  id: string;
  remittanceReference?: string;
  recipient: string;
  amountBaseUnits: string;
};

export type OrganizationPaymentRecord = {
  id: string;
  organizationId: string;
  network: string;
  recipient: string;
  amountBaseUnits: string;
  remittanceReference?: string;
  streamId?: string;
  scheduleInstanceId?: string;
  lifecycleEvents?: LifecycleEvent[];
};

export type AccountingExportRow = {
  paymentId: string;
  organizationId: string;
  network: string;
  remittanceReference?: string;
  streamId?: string;
  scheduleInstanceId?: string;
  recipient: string;
  amountBaseUnits: string;
  lifecycleEventTypes: string[];
  exportedAt: string;
};

function normalizeAmount(amountBaseUnits: string): string {
  const trimmed = amountBaseUnits.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(
      `amountBaseUnits must be an exact non-negative integer string, received: ${amountBaseUnits}`,
    );
  }
  return trimmed;
}

function normalizeRecipient(recipient: string): string {
  return recipient.trim();
}

/**
 * In-memory registry keyed by organization + network + reference.
 * Callers may inject a persistent store in production; this keeps the
 * idempotency and conflict semantics explicit and testable.
 */
export class RemittanceReferenceRegistry {
  private readonly records = new Map<string, RemittanceReferenceRecord>();

  private key(scope: RemittanceReferenceScope, reference: string): string {
    return `${scope.organizationId}::${scope.network}::${reference}`;
  }

  /**
   * Register a caller-supplied remittance reference scoped to organization
   * and network. Identical retries return the existing record; reuse with
   * conflicting recipient or amount terms is rejected.
   */
  register(
    scope: RemittanceReferenceScope,
    reference: string,
    terms: RemittanceTerms,
    linkage?: { streamId?: string; scheduleInstanceId?: string },
  ): RemittanceReferenceResult {
    const normalizedReference = reference.trim();
    if (!normalizedReference) {
      throw new Error('remittance reference must be non-empty');
    }

    const incoming: RemittanceTerms = {
      recipient: normalizeRecipient(terms.recipient),
      amountBaseUnits: normalizeAmount(terms.amountBaseUnits),
    };

    const key = this.key(scope, normalizedReference);
    const existing = this.records.get(key);

    if (existing) {
      const sameTerms =
        existing.recipient === incoming.recipient &&
        existing.amountBaseUnits === incoming.amountBaseUnits;

      if (!sameTerms) {
        return {
          ok: false,
          conflict: {
            code: 'REMITTANCE_REFERENCE_CONFLICT',
            reference: normalizedReference,
            organizationId: scope.organizationId,
            network: scope.network,
            existing: {
              recipient: existing.recipient,
              amountBaseUnits: existing.amountBaseUnits,
            },
            incoming,
          },
        };
      }

      // Preserve linkage discovered on retries without mutating terms.
      if (linkage?.streamId && !existing.streamId) {
        existing.streamId = linkage.streamId;
      }
      if (linkage?.scheduleInstanceId && !existing.scheduleInstanceId) {
        existing.scheduleInstanceId = linkage.scheduleInstanceId;
      }

      return { ok: true, record: existing, idempotent: true };
    }

    const record: RemittanceReferenceRecord = {
      reference: normalizedReference,
      organizationId: scope.organizationId,
      network: scope.network,
      recipient: incoming.recipient,
      amountBaseUnits: incoming.amountBaseUnits,
      streamId: linkage?.streamId,
      scheduleInstanceId: linkage?.scheduleInstanceId,
      createdAt: new Date().toISOString(),
    };

    this.records.set(key, record);
    return { ok: true, record, idempotent: false };
  }

  get(
    scope: RemittanceReferenceScope,
    reference: string,
  ): RemittanceReferenceRecord | undefined {
    return this.records.get(this.key(scope, reference.trim()));
  }
}

/**
 * Propagate a remittance reference onto a schedule instance so it survives
 * through instance creation and retries.
 */
export function attachReferenceToScheduleInstance(
  instance: ScheduleInstance,
  reference: string,
): ScheduleInstance {
  return { ...instance, remittanceReference: reference.trim() };
}

/**
 * Propagate a remittance reference onto lifecycle events so downstream
 * consumers can correlate events with the original obligation.
 */
export function attachReferenceToLifecycleEvents(
  events: LifecycleEvent[],
  reference: string,
): LifecycleEvent[] {
  const normalized = reference.trim();
  return events.map((event) =>
    event.remittanceReference
      ? event
      : { ...event, remittanceReference: normalized },
  );
}

/**
 * Build accounting export rows, preserving the remittance reference and
 * keeping amounts in exact base units. No display conversion is performed
 * here; that boundary is documented and handled by the export consumer.
 */
export function buildAccountingExportRows(
  records: OrganizationPaymentRecord[],
  exportedAt: string = new Date().toISOString(),
): AccountingExportRow[] {
  return records.map((record) => ({
    paymentId: record.id,
    organizationId: record.organizationId,
    network: record.network,
    remittanceReference: record.remittanceReference,
    streamId: record.streamId,
    scheduleInstanceId: record.scheduleInstanceId,
    recipient: normalizeRecipient(record.recipient),
    amountBaseUnits: normalizeAmount(record.amountBaseUnits),
    lifecycleEventTypes: (record.lifecycleEvents ?? []).map((e) => e.type),
    exportedAt,
  }));
}
