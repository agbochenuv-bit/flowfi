import { Router } from 'express';
import authRoutes from './auth.routes.js';
import credentialsRoutes from './credentials.routes.js';
import streamRoutes from './stream.routes.js';
import eventsRoutes from './events.routes.js';
import webhookRoutes from './webhook.routes.js';
import privacyRoutes from './privacy.routes.js';
import userRoutes from './user.routes.js';
import analyticsRoutes from './analytics.routes.js';
import tokenRoutes from './token.routes.js';
import organizationRoutes from './organizations.routes.js';
import adminRoutes from './admin.routes.js';
import exportRoutes from './export.routes.js';
import exportAcknowledgementRoutes from './export-acknowledgement.routes.js';
import accountingRoutes from './accounting.routes.js';
import payrollReconciliationRoutes from './payroll-reconciliation.routes.js';
import financeRoutes from './finance.routes.js';

const router = Router();

/**
 * V1 API route registration.
 *
 * The version prefix (/v1) is stripped by apiVersionMiddleware before these
 * routes are matched, so all paths here are relative (e.g. /streams not
 * /v1/streams).
 */

// Authentication — wallet challenge / verify flow
router.use('/auth', authRoutes);

// Wallet-scoped API credentials for integrations (requires wallet JWT session)
router.use('/credentials', credentialsRoutes);

// Organizations — wallet-linked membership, invitations, and treasury summary
router.use('/organizations', organizationRoutes);

// Payment streams — create, query, lifecycle actions
router.use('/streams', streamRoutes);

// Server-Sent Events — ticket issuance and SSE subscription
router.use('/events', eventsRoutes);

// Webhooks — CRUD and delivery management
router.use('/webhooks', webhookRoutes);
router.use('/privacy', privacyRoutes);

// Users — per-wallet aggregates
router.use('/users', userRoutes);

// Analytics — TVL, historical time-series, DefiLlama adapter
router.use('/analytics', analyticsRoutes);

// Verified token metadata
router.use('/tokens', tokenRoutes);

// Exports — resumable async statement exports (activity / payments).
// Ownership is enforced by the export router's auth middleware; do not
// mount this before authentication is applied.
router.use('/exports', exportRoutes);
router.use('/exports', exportAcknowledgementRoutes);

// Accounting — journal-vs-ledger reconciliation controls
router.use('/accounting', accountingRoutes);

// Payroll — settlement reconciliation reports
router.use('/payroll', payrollReconciliationRoutes);

// Finance — realized cash-flow statements & treasury liability aging
router.use('/finance', financeRoutes);

// Admin — indexer management, backfill, dead-letter (requires admin JWT)
router.use('/admin', adminRoutes);

export default router;