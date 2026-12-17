import { randomUUID } from 'crypto';

export type PeriodCloseCapability =
  | 'period_close:prepare'
  | 'period_close:review'
  | 'period_close:approve'
  | 'period_close:reject'
  | 'correction:prepare'
  | 'correction:review'
  | 'correction:approve'
  | 'correction:reject';

export type PeriodCloseAction = 'period_close' | 'correction';

export type PeriodCloseState =
  | 'draft'
  | 'prepared'
  | 'reviewed'
  | 'approved'
  | 'rejected';

export type PeriodCloseDecision = 'prepare' | 'review' | 'approve' | 'reject';

export interface Actor {
  id: string;
  organizationId: string;
  capabilities: PeriodCloseCapability[];
}

export interface PeriodCloseRequest {
  id: string;
  organizationId: string;
  action: PeriodCloseAction;
  periodId: string;
  /** Ledger amounts are kept in exact base units (integer minor units). */
  amountBaseUnits: string;
  highImpact: boolean;
  state: PeriodCloseState;
  preparedBy?: string;
  reviewedBy?: string;
  approvedBy?: string;
  rejectedBy?: string;
  rationale?: string;
  createdAt: string;
  updatedAt: string;
}

export interface AuditEvent {
  id: string;
  organizationId: string;
  requestId: string;
  action: PeriodCloseAction;
  decision: PeriodCloseDecision;
  actorId: string;
  fromState: PeriodCloseState;
  toState: PeriodCloseState;
  rationale?: string;
  occurredAt: string;
}

export interface PeriodCloseStore {
  getRequest(id: string): Promise<PeriodCloseRequest | undefined>;
  saveRequest(request: PeriodCloseRequest): Promise<void>;
  appendAuditEvent(event: AuditEvent): Promise<void>;
}

export interface PeriodCloseConfig {
  /** Actions that require an independent reviewer distinct from the preparer. */
  highImpactActions: PeriodCloseAction[];
  /** Minimum rationale length for high-impact decisions. */
  minRationaleLength: number;
}

export const DEFAULT_PERIOD_CLOSE_CONFIG: PeriodCloseConfig = {
  highImpactActions: ['period_close', 'correction'],
  minRationaleLength: 10,
};

export class PeriodCloseAuthorizationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PeriodCloseAuthorizationError';
  }
}

export class PeriodCloseValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PeriodCloseValidationError';
  }
}

const CAPABILITY_BY_DECISION: Record<
  PeriodCloseAction,
  Record<PeriodCloseDecision, PeriodCloseCapability>
> = {
  period_close: {
    prepare: 'period_close:prepare',
    review: 'period_close:review',
    approve: 'period_close:approve',
    reject: 'period_close:reject',
  },
  correction: {
    prepare: 'correction:prepare',
    review: 'correction:review',
    approve: 'correction:approve',
    reject: 'correction:reject',
  },
};

const ALLOWED_TRANSITIONS: Record<
  PeriodCloseDecision,
  { from: PeriodCloseState[]; to: PeriodCloseState }
> = {
  prepare: { from: ['draft', 'rejected'], to: 'prepared' },
  review: { from: ['prepared'], to: 'reviewed' },
  approve: { from: ['reviewed'], to: 'approved' },
  reject: { from: ['prepared', 'reviewed'], to: 'rejected' },
};

function assertCapability(actor: Actor, action: PeriodCloseAction, decision: PeriodCloseDecision): void {
  const required = CAPABILITY_BY_DECISION[action][decision];
  if (!actor.capabilities.includes(required)) {
    throw new PeriodCloseAuthorizationError(
      `Actor ${actor.id} lacks capability ${required} for ${action}:${decision}`,
    );
  }
}

function assertSameOrganization(actor: Actor, request: PeriodCloseRequest): void {
  if (actor.organizationId !== request.organizationId) {
    throw new PeriodCloseAuthorizationError('Actor does not belong to the request organization');
  }
}

function assertDistinctReviewer(
  actor: Actor,
  request: PeriodCloseRequest,
  decision: PeriodCloseDecision,
  config: PeriodCloseConfig,
): void {
  const isHighImpact = request.highImpact || config.highImpactActions.includes(request.action);
  if (!isHighImpact) {
    return;
  }
  if (decision === 'approve' || decision === 'review') {
    if (request.preparedBy && request.preparedBy === actor.id) {
      throw new PeriodCloseAuthorizationError(
        'Separation of duties: preparer cannot review or approve their own request',
      );
    }
  }
  if (decision === 'approve' && request.reviewedBy && request.reviewedBy === actor.id) {
    throw new PeriodCloseAuthorizationError(
      'Separation of duties: reviewer cannot approve the same request',
    );
  }
}

function assertRationale(
  rationale: string | undefined,
  decision: PeriodCloseDecision,
  request: PeriodCloseRequest,
  config: PeriodCloseConfig,
): void {
  const isHighImpact = request.highImpact || config.highImpactActions.includes(request.action);
  const requiresRationale =
    decision === 'reject' || (isHighImpact && (decision === 'review' || decision === 'approve'));
  if (!requiresRationale) {
    return;
  }
  const trimmed = (rationale ?? '').trim();
  if (trimmed.length < config.minRationaleLength) {
    throw new PeriodCloseValidationError(
      `Rationale of at least ${config.minRationaleLength} characters is required for ${decision}`,
    );
  }
}

function assertValidAmount(amountBaseUnits: string): void {
  if (!/^\d+$/.test(amountBaseUnits)) {
    throw new PeriodCloseValidationError(
      'Ledger amount must be an exact non-negative integer in base units',
    );
  }
}

export class PeriodCloseService {
  constructor(
    private readonly store: PeriodCloseStore,
    private readonly config: PeriodCloseConfig = DEFAULT_PERIOD_CLOSE_CONFIG,
  ) {}

  async createRequest(input: {
    organizationId: string;
    action: PeriodCloseAction;
    periodId: string;
    amountBaseUnits: string;
    highImpact?: boolean;
  }): Promise<PeriodCloseRequest> {
    assertValidAmount(input.amountBaseUnits);
    const now = new Date().toISOString();
    const request: PeriodCloseRequest = {
      id: randomUUID(),
      organizationId: input.organizationId,
      action: input.action,
      periodId: input.periodId,
      amountBaseUnits: input.amountBaseUnits,
      highImpact: input.highImpact ?? this.config.highImpactActions.includes(input.action),
      state: 'draft',
      createdAt: now,
      updatedAt: now,
    };
    await this.store.saveRequest(request);
    return request;
  }

  async transition(input: {
    requestId: string;
    actor: Actor;
    decision: PeriodCloseDecision;
    rationale?: string;
  }): Promise<PeriodCloseRequest> {
    const request = await this.store.getRequest(input.requestId);
    if (!request) {
      throw new PeriodCloseValidationError(`Period close request ${input.requestId} not found`);
    }

    assertSameOrganization(input.actor, request);
    assertCapability(input.actor, request.action, input.decision);

    const transition = ALLOWED_TRANSITIONS[input.decision];
    if (!transition.from.includes(request.state)) {
      throw new PeriodCloseValidationError(
        `Cannot ${input.decision} request in state ${request.state}`,
      );
    }

    assertDistinctReviewer(input.actor, request, input.decision, this.config);
    assertRationale(input.rationale, input.decision, request, this.config);

    const fromState = request.state;
    const now = new Date().toISOString();
    const updated: PeriodCloseRequest = {
      ...request,
      state: transition.to,
      updatedAt: now,
    };

    switch (input.decision) {
      case 'prepare':
        updated.preparedBy = input.actor.id;
        break;
      case 'review':
        updated.reviewedBy = input.actor.id;
        break;
      case 'approve':
        updated.approvedBy = input.actor.id;
        break;
      case 'reject':
        updated.rejectedBy = input.actor.id;
        break;
    }
    if (input.rationale !== undefined) {
      updated.rationale = input.rationale.trim();
    }

    await this.store.saveRequest(updated);
    await this.store.appendAuditEvent({
      id: randomUUID(),
      organizationId: request.organizationId,
      requestId: request.id,
      action: request.action,
      decision: input.decision,
      actorId: input.actor.id,
      fromState,
      toState: transition.to,
      rationale: updated.rationale,
      occurredAt: now,
    });

    return updated;
  }
}
