import { randomUUID } from 'crypto';

export type RemittanceReferenceScope = {
  organizationId: string;
  network: string;
};

export type RemittanceTerms = {
  recipient: string;
  amount: string;
};

export type RemittanceReferenceRecord = {
  reference: string;
  organizationId: string;
  network: string;
  recipient: string;
  amount: string;
  streamId?: string;
  createdAt: string;
};

export type ScheduleInstance = {
  id: string;
  organizationId: string;
  network: string;
  recipient: string;
  amount: string;
  remittanceReference?: string;
  status: 'scheduled' | 'created' | 'withdrawn' | 'failed';
  createdAt: string;
};

export type LifecycleEvent = {
  type: 'schedule.created' | 'stream.created' | 'withdrawal.completed' | 'schedule.failed';
  scheduleId: string;
  organizationId: string;
  network: string;
  remittanceReference?: string;
  recipient: string;
  amount: string;
  occurredAt: string;
};

export type AccountingExportRow = {
  scheduleId: string;
  organizationId: string;
  network: string;
  remittanceReference?: string;
  recipient: string;
  amount: string;
  status: ScheduleInstance['status'];
};

export class RemittanceReferenceConflictError extends Error {
  constructor(reference: string) {
    super(`Remittance reference "${reference}" was already used with conflicting terms`);
    this.name = 'RemittanceReferenceConflictError';
  }
}

export class RemittanceReferenceStore {
  private readonly records = new Map<string, RemittanceReferenceRecord>();

  private key(scope: RemittanceReferenceScope, reference: string): string {
    return `${scope.organizationId}:${scope.network}:${reference}`;
  }

  register(
    scope: RemittanceReferenceScope,
    reference: string,
    terms: RemittanceTerms,
  ): RemittanceReferenceRecord {
    const key = this.key(scope, reference);
    const existing = this.records.get(key);

    if (existing) {
      if (existing.recipient !== terms.recipient || existing.amount !== terms.amount) {
        throw new RemittanceReferenceConflictError(reference);
      }
      return existing;
    }

    const record: RemittanceReferenceRecord = {
      reference,
      organizationId: scope.organizationId,
      network: scope.network,
      recipient: terms.recipient,
      amount: terms.amount,
      createdAt: new Date().toISOString(),
    };
    this.records.set(key, record);
    return record;
  }

  attachStream(scope: RemittanceReferenceScope, reference: string, streamId: string): void {
    const record = this.records.get(this.key(scope, reference));
    if (record && !record.streamId) {
      record.streamId = streamId;
    }
  }

  get(scope: RemittanceReferenceScope, reference: string): RemittanceReferenceRecord | undefined {
    return this.records.get(this.key(scope, reference));
  }
}

export class ScheduleService {
  private readonly schedules = new Map<string, ScheduleInstance>();
  private readonly events: LifecycleEvent[] = [];

  constructor(private readonly references: RemittanceReferenceStore = new RemittanceReferenceStore()) {}

  createSchedule(input: {
    organizationId: string;
    network: string;
    recipient: string;
    amount: string;
    remittanceReference?: string;
  }): ScheduleInstance {
    const scope = { organizationId: input.organizationId, network: input.network };

    if (input.remittanceReference) {
      this.references.register(scope, input.remittanceReference, {
        recipient: input.recipient,
        amount: input.amount,
      });
    }

    const schedule: ScheduleInstance = {
      id: randomUUID(),
      organizationId: input.organizationId,
      network: input.network,
      recipient: input.recipient,
      amount: input.amount,
      remittanceReference: input.remittanceReference,
      status: 'scheduled',
      createdAt: new Date().toISOString(),
    };

    this.schedules.set(schedule.id, schedule);
    this.recordEvent('schedule.created', schedule);
    return schedule;
  }

  markStreamCreated(scheduleId: string, streamId: string): ScheduleInstance {
    const schedule = this.requireSchedule(scheduleId);
    schedule.status = 'created';

    if (schedule.remittanceReference) {
      this.references.attachStream(
        { organizationId: schedule.organizationId, network: schedule.network },
        schedule.remittanceReference,
        streamId,
      );
    }

    this.recordEvent('stream.created', schedule);
    return schedule;
  }

  markWithdrawalCompleted(scheduleId: string): ScheduleInstance {
    const schedule = this.requireSchedule(scheduleId);
    schedule.status = 'withdrawn';
    this.recordEvent('withdrawal.completed', schedule);
    return schedule;
  }

  markFailed(scheduleId: string): ScheduleInstance {
    const schedule = this.requireSchedule(scheduleId);
    schedule.status = 'failed';
    this.recordEvent('schedule.failed', schedule);
    return schedule;
  }

  getLifecycleEvents(): LifecycleEvent[] {
    return [...this.events];
  }

  exportAccountingRows(organizationId: string, network: string): AccountingExportRow[] {
    return [...this.schedules.values()]
      .filter((s) => s.organizationId === organizationId && s.network === network)
      .map((s) => ({
        scheduleId: s.id,
        organizationId: s.organizationId,
        network: s.network,
        remittanceReference: s.remittanceReference,
        recipient: s.recipient,
        amount: s.amount,
        status: s.status,
      }));
  }

  private requireSchedule(scheduleId: string): ScheduleInstance {
    const schedule = this.schedules.get(scheduleId);
    if (!schedule) {
      throw new Error(`Schedule ${scheduleId} not found`);
    }
    return schedule;
  }

  private recordEvent(type: LifecycleEvent['type'], schedule: ScheduleInstance): void {
    this.events.push({
      type,
      scheduleId: schedule.id,
      organizationId: schedule.organizationId,
      network: schedule.network,
      remittanceReference: schedule.remittanceReference,
      recipient: schedule.recipient,
      amount: schedule.amount,
      occurredAt: new Date().toISOString(),
    });
  }
}
