import { Request, Response, NextFunction } from 'express';

/**
 * Role-separated approval capabilities for accounting period close and
 * material corrections (issue #425).
 *
 * Separation of duties: the operator who prepares a close/correction must not
 * be the one who approves it. Each transition is authorized server-side and
 * emits an auditable event carrying the actor, decision and rationale.
 */

export type AccountingCapability =
  | 'accounting:close:prepare'
  | 'accounting:close:review'
  | 'accounting:close:approve'
  | 'accounting:close:reject'
  | 'accounting:correction:prepare'
  | 'accounting:correction:review'
  | 'accounting:correction:approve'
  | 'accounting:correction:reject';

export type AccountingAction = 'close' | 'correction';
export type AccountingTransition = 'prepare' | 'review' | 'approve' | 'reject';

export interface AuthenticatedActor {
  id: string;
  roles: string[];
}

export interface AccountingApprovalRequest extends Request {
  actor?: AuthenticatedActor;
  accountingDecision?: {
    action: AccountingAction;
    transition: AccountingTransition;
    targetId: string;
    rationale?: string;
    preparedBy?: string;
  };
}

/** Role -> capabilities mapping. Distinct roles keep prepare/review/approve/reject separate. */
export const ROLE_CAPABILITIES: Record<string, AccountingCapability[]> = {
  'accounting-preparer': [
    'accounting:close:prepare',
    'accounting:correction:prepare',
  ],
  'accounting-reviewer': [
    'accounting:close:review',
    'accounting:correction:review',
  ],
  'accounting-approver': [
    'accounting:close:approve',
    'accounting:close:reject',
    'accounting:correction:approve',
    'accounting:correction:reject',
  ],
};

/** High-impact transitions that require a distinct reviewer and a rationale. */
const HIGH_IMPACT_TRANSITIONS: AccountingTransition[] = ['approve', 'reject'];

function capabilityFor(
  action: AccountingAction,
  transition: AccountingTransition,
): AccountingCapability {
  return `accounting:${action}:${transition}` as AccountingCapability;
}

function actorHasCapability(
  actor: AuthenticatedActor,
  capability: AccountingCapability,
): boolean {
  return actor.roles.some((role) =>
    (ROLE_CAPABILITIES[role] ?? []).includes(capability),
  );
}

/** Emit an auditable event for every accounting approval transition. */
function emitAuditEvent(
  actor: AuthenticatedActor,
  decision: NonNullable<AccountingApprovalRequest['accountingDecision']>,
  outcome: 'allowed' | 'denied',
  reason?: string,
): void {
  // Structured audit log; downstream sinks (SIEM, audit trail) consume this.
  // eslint-disable-next-line no-console
  console.info(
    JSON.stringify({
      event: 'accounting.approval.transition',
      outcome,
      actorId: actor.id,
      actorRoles: actor.roles,
      action: decision.action,
      transition: decision.transition,
      targetId: decision.targetId,
      preparedBy: decision.preparedBy ?? null,
      rationale: decision.rationale ?? null,
      reason: reason ?? null,
      timestamp: new Date().toISOString(),
    }),
  );
}

/**
 * Express middleware enforcing role-separated authorization for a single
 * accounting transition. Must be applied to every close/correction route.
 */
export function requireAccountingTransition(
  action: AccountingAction,
  transition: AccountingTransition,
) {
  const capability = capabilityFor(action, transition);
  const isHighImpact = HIGH_IMPACT_TRANSITIONS.includes(transition);

  return (req: AccountingApprovalRequest, res: Response, next: NextFunction) => {
    const actor = req.actor;
    const decision = req.accountingDecision;

    if (!actor) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    if (!decision || decision.action !== action || decision.transition !== transition) {
      return res.status(400).json({ error: 'Invalid accounting transition request' });
    }

    if (!actorHasCapability(actor, capability)) {
      emitAuditEvent(actor, decision, 'denied', 'missing_capability');
      return res.status(403).json({ error: 'Insufficient capability for transition' });
    }

    if (isHighImpact) {
      // Separation of duties: approver/rejecter must differ from preparer.
      if (decision.preparedBy && decision.preparedBy === actor.id) {
        emitAuditEvent(actor, decision, 'denied', 'self_approval');
        return res
          .status(403)
          .json({ error: 'Self-approval is not permitted for high-impact changes' });
      }

      // Rationale must be persisted with the decision.
      if (!decision.rationale || decision.rationale.trim().length === 0) {
        emitAuditEvent(actor, decision, 'denied', 'missing_rationale');
        return res
          .status(400)
          .json({ error: 'A rationale is required for this decision' });
      }
    }

    emitAuditEvent(actor, decision, 'allowed');
    return next();
  };
}
