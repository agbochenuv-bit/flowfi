import { Router } from 'express';
import type { Request, Response } from 'express';
import {
  requireAuth,
} from '../../middleware/auth.js';
import {
  requireOrganizationMembership,
  requireOrganizationAction,
  OrganizationRole,
  ORGANIZATION_ROLES,
  ORG_ROLE_ACTION_MATRIX,
  type OrganizationAction,
} from '../../middleware/organization.js';
import {
  createOrganization,
  getCurrentOrganizationWorkspace,
  listMembers,
  inviteMember,
  acceptInvitation,
  removeMember,
  changeMemberRole,
  getTreasurySummary,
} from '../../services/organization.service.js';
import { projectTreasuryReport } from '../../services/organization-report-projection.service.js';
import {
  exportOrganizationAuditEvents,
  OrganizationAuditExportError,
  updateOrganizationAuditRetention,
} from '../../services/organization-audit-export.service.js';
import { organizationRepository } from '../../repositories/organization.repository.js';
import { requireRequestNetwork } from '../../middleware/organization.js';
import {
  OrgCredentialError,
  createOrgCredential,
  listOrgCredentials,
  getOrgCredential,
  revokeOrgCredential,
  listOrgCredentialAuditEvents,
} from '../../services/org-credential.service.js';
import {
  exportOrgAuditLog,
  type OrgAuditEventType,
} from '../../services/org-audit-log.service.js';
import { prisma } from '../../lib/prisma.js';

const router = Router();

/**
 * Organization routes.
 *
 * Organizations group wallet-linked members under a shared identity for payroll
 * and subscription workflows (issue #233). Every organization-scoped route is
 * bound to a Stellar network so identical identifiers on different networks
 * cannot collide (issue #236), and authorization is driven by the published
 * role/action matrix rather than ad hoc route decisions (issue #234).
 *
 * The operator-facing treasury summary lives under this resource (issue #235).
 */

// All organization routes require an authenticated wallet.
router.use(requireAuth);

const organizationMutationIdempotency = idempotencyMiddleware({
  wallet: (req) => getAuthenticatedWallet(req) ?? undefined,
});

/**
 * @openapi
 * /organizations/current:
 *   get:
 *     tags: [Organizations]
 *     summary: Get the authenticated wallet's organization workspace
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: header
 *         name: X-Stellar-Network
 *         required: false
 *         schema: { type: string, enum: [testnet, mainnet] }
 *       - in: query
 *         name: network
 *         schema: { type: string, enum: [testnet, mainnet] }
 *         description: Falls back to the server-configured network when omitted
 *     responses:
 *       200:
 *         description: Workspace, members, and invitations for the first organization on this network
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       404:
 *         description: No organization workspace found for this wallet
 */
router.get('/current', async (req: Request, res: Response) => {
  const wallet = getAuthenticatedWallet(req);
  if (!wallet) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }

  try {
    const workspace = await getCurrentOrganizationWorkspace({
      walletAddress: wallet,
      network: requireRequestNetwork(req),
    });
    if (!workspace) {
      res.status(404).json({ error: 'No organization workspace found for this wallet' });
      return;
    }
    res.set('ETag', `"${workspace.revision}"`);
    res.json(workspace);
  } catch (error) {
    if (error instanceof Error && error.name === 'OrganizationNetworkError') {
      const statusCode =
        'statusCode' in error && typeof error.statusCode === 'number'
          ? error.statusCode
          : 400;
      res.status(statusCode).json({ error: error.message });
      return;
    }
    res.status(500).json({ error: 'Failed to load organization workspace' });
  }
});

/**
 * @openapi
 * /organizations/role-matrix:
 *   get:
 *     tags: [Organizations]
 *     summary: Get the server-authoritative role/action matrix
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200:
 *         description: Matrix version and allowed actions for each organization role
 */
router.get('/role-matrix', (_req: Request, res: Response) => {
  const roles = Object.fromEntries(
    ORGANIZATION_ROLES.map((role) => [
      role,
      Array.from(ORG_ROLE_ACTION_MATRIX[role]),
    ]),
  );
  res.json({ version: 'organization-role-matrix-v1', roles });
});

/**
 * @openapi
 * /organizations:
 *   post:
 *     tags: [Organizations]
 *     summary: Create an organization
 *     description: >-
 *       Creates a new organization scoped to a Stellar network. The caller
 *       becomes the organization owner (OWNER role). The network is taken from
 *       the `X-Stellar-Network` header or `network` query parameter, falling
 *       back to the server-configured network (issue #236).
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: network
 *         schema: { type: string, enum: [testnet, mainnet] }
 *         description: Stellar network the organization is scoped to
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [name, slug]
 *             properties:
 *               name:
 *                 type: string
 *                 example: Acme Payroll
 *               slug:
 *                 type: string
 *                 example: acme-payroll
 *               network:
 *                 type: string
 *                 description: >-
 *                   Overrides the header-resolved network for this request.
 *                 example: testnet
 *     responses:
 *       201:
 *         description: Organization created
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 id: { type: string }
 *                 slug: { type: string }
 *                 network: { type: string }
 *                 ownerWalletAddress: { type: string }
 *       400:
 *         description: Missing or invalid name/slug/network
 *       401:
 *         description: Unauthenticated
 *       409:
 *         description: Organization slug already exists on this network
 *       429:
 *         description: Too many requests
 */
router.post('/', async (req: Request, res: Response) => {
  const { name, slug, network: bodyNetwork } = req.body as {
    name?: string;
    slug?: string;
    network?: string;
  };

  if (!name || typeof name !== 'string' || name.trim() === '') {
    res.status(400).json({ error: 'name is required' });
    return;
  }
  if (!slug || typeof slug !== 'string' || slug.trim() === '') {
    res.status(400).json({ error: 'slug is required' });
    return;
  }

  const network = bodyNetwork ?? requireRequestNetwork(req);
  const wallet = getAuthenticatedWallet(req);

  try {
    const organization = await createOrganization({
      ownerWalletAddress: wallet,
      name: name.trim(),
      slug: slug.trim().toLowerCase(),
      network,
    });
    res.status(201).json(organization);
    return;
  } catch (err) {
    if (err instanceof Error && err.message.includes('unique')) {
      res.status(409).json({ error: 'Organization slug already exists on this network' });
      return;
    }
    res.status(500).json({ error: 'Failed to create organization' });
  }
});

function parseRevisionPrecondition(req: Request): number | null {
  const ifMatch = req.get('If-Match');
  const raw = ifMatch?.trim().replace(/^"(.*)"$/, '$1');
  if (!raw || !/^\d+$/.test(raw)) return null;
  return Number(raw);
}

router.patch(
  '/:organizationId',
  requireOrganizationMembership(organizationRepository, ['OWNER', 'ADMIN']),
  requireOrganizationAction('organization:update'),
  async (req: Request, res: Response) => {
    const { organizationId } = req.params;
    const network = requireRequestNetwork(req);
    const revision = parseRevisionPrecondition(req);

    if (revision === null) {
      res.status(428).json({
        error: 'PRECONDITION_REQUIRED',
        message: 'If-Match must contain the organization revision.',
      });
      return;
    }

    const { name, description } = req.body as { name?: unknown; description?: unknown };
    if (name !== undefined && (typeof name !== 'string' || name.trim() === '')) {
      res.status(400).json({ error: 'name must be a non-empty string' });
      return;
    }
    if (description !== undefined && typeof description !== 'string') {
      res.status(400).json({ error: 'description must be a string' });
      return;
    }

    const organization = await prisma.organization.findFirst({
      where: { id: organizationId, network },
      select: { id: true, revision: true },
    });
    if (!organization) {
      res.status(404).json({ error: 'Organization not found on this network' });
      return;
    }
    if (organization.revision !== revision) {
      res.status(409).json({
        error: 'REVISION_CONFLICT',
        message: 'Organization settings changed since this request was prepared.',
        currentRevision: organization.revision,
      });
      return;
    }

    const updatedCount = await prisma.organization.updateMany({
      where: { id: organizationId, network, revision },
      data: {
        ...(name !== undefined ? { name: (name as string).trim() } : {}),
        ...(description !== undefined ? { description: description as string } : {}),
        revision: { increment: 1 },
      },
    });
    if (updatedCount.count !== 1) {
      const current = await prisma.organization.findFirst({
        where: { id: organizationId, network },
        select: { revision: true },
      });
      res.status(409).json({
        error: 'REVISION_CONFLICT',
        message: 'Organization settings changed since this request was prepared.',
        currentRevision: current?.revision,
      });
      return;
    }

    const updated = await prisma.organization.findUniqueOrThrow({
      where: { id: organizationId },
    });
    res.set('ETag', `"${updated.revision}"`);
    res.json(updated);
  },
);

/**
 * @openapi
 * /organizations/{organizationId}/members:
 *   get:
 *     tags: [Organizations]
 *     summary: List organization members
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: organizationId
 *         required: true
 *         schema: { type: string }
 *       - in: query
 *         name: network
 *         schema: { type: string, enum: [testnet, mainnet] }
 *     responses:
 *       200:
 *         description: Organization members
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *       404:
 *         $ref: '#/components/responses/NotFound'
 */
router.get(
  '/:organizationId/members',
  requireOrganizationMembership(organizationRepository, ['OWNER', 'ADMIN', 'MEMBER']),
  async (req: Request, res: Response) => {
    const { organizationId } = req.params;
    const network = requireRequestNetwork(req);

    try {
      const members = await listMembers({ organizationId, network });
      res.json({ members });
    } catch {
      res.status(404).json({ error: 'Organization not found on this network' });
    }
  },
);

/**
 * @openapi
 * /organizations/{organizationId}/invitations:
 *   post:
 *     tags: [Organizations]
 *     summary: Invite a wallet to join an organization
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: organizationId
 *         required: true
 *         schema: { type: string }
 *       - in: query
 *         name: network
 *         schema: { type: string, enum: [testnet, mainnet] }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [walletAddress]
 *             properties:
 *               walletAddress:
 *                 type: string
 *                 example: GABC123...
 *               role:
 *                 type: string
 *                 enum: [OWNER, ADMIN, MEMBER]
 *                 default: MEMBER
 *     responses:
 *       201:
 *         description: Invitation issued
 *       400:
 *         description: Invitee wallet already a member or has a pending invitation
 *       403:
 *         description: Caller not authorized to invite
 *       404:
 *         description: Organization not found on this network
 */
router.post(
  '/:organizationId/invitations',
  organizationMutationIdempotency,
  requireOrganizationMembership(organizationRepository, ['OWNER', 'ADMIN']),
  requireOrganizationAction('member:invite'),
  async (req: Request, res: Response) => {
    const { organizationId } = req.params;
    const network = requireRequestNetwork(req);
    const actor = getAuthenticatedWallet(req)!;
    const { walletAddress, role } = req.body as {
      walletAddress?: string;
      role?: OrganizationRole;
    };

    if (!walletAddress) {
      res.status(400).json({ error: 'walletAddress is required' });
      return;
    }

    try {
      const result = await inviteMember({
        organizationId,
        network,
        inviterWalletAddress: actor,
        inviteeWalletAddress: walletAddress,
        role,
      });
      res.status(201).json(result);
    } catch (err) {
      if (err instanceof Error) {
        if (err.message.includes('already a member')) {
          res.status(400).json({ error: err.message });
          return;
        }
        if (err.message.includes('pending invitation')) {
          res.status(400).json({ error: err.message });
          return;
        }
        if (err.message.includes('not found')) {
          res.status(404).json({ error: err.message });
          return;
        }
      }
      res.status(500).json({ error: 'Failed to issue invitation' });
    }
  },
);

/**
 * @openapi
 * /organizations/invitations/{token}/accept:
 *   post:
 *     tags: [Organizations]
 *     summary: Accept an organization invitation
 *     description: >-
 *       Accepts a single-use, time-bound invitation, creating a membership for
 *       the authenticated wallet. Idempotent when a membership already exists.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: token
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200:
 *         description: Invitation accepted
 *       400:
 *         description: Invitation expired, already used, or not for this wallet
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 */
router.post(
  '/invitations/:token/accept',
  organizationMutationIdempotency,
  async (req: Request, res: Response) => {
    const { token } = req.params;
    const wallet = getAuthenticatedWallet(req);

    if (!token) {
      res.status(400).json({ error: 'Missing invitation token' });
      return;
    }
    if (!wallet) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }

    try {
      const result = await acceptInvitation({ token, walletAddress: wallet });
      res.json(result);
    } catch (err) {
      if (err instanceof Error) {
        if (
          err.message.includes('not found') ||
          err.message.includes('expired') ||
          err.message.includes('not addressed') ||
          err.message.includes('cannot be accepted')
        ) {
          res.status(400).json({ error: err.message });
          return;
        }
      }
      res.status(500).json({ error: 'Failed to accept invitation' });
    }
  },
);

/**
 * @openapi
 * /organizations/{organizationId}/members/{walletAddress}:
 *   delete:
 *     tags: [Organizations]
 *     summary: Remove a member from an organization
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: organizationId
 *         required: true
 *         schema: { type: string }
 *       - in: path
 *         name: walletAddress
 *         required: true
 *         schema: { type: string }
 *       - in: query
 *         name: network
 *         schema: { type: string, enum: [testnet, mainnet] }
 *     responses:
 *       200:
 *         description: Member removed
 *       403:
 *         description: Caller not authorized or last-owner guard
 *       404:
 *         description: Organization or member not found on this network
 */
router.delete(
  '/:organizationId/members/:walletAddress',
  organizationMutationIdempotency,
  requireOrganizationMembership(organizationRepository, ['OWNER', 'ADMIN']),
  requireOrganizationAction('member:remove'),
  async (req: Request, res: Response) => {
    const { organizationId, walletAddress } = req.params;
    const network = requireRequestNetwork(req);
    const actor = getAuthenticatedWallet(req)!;

    try {
      const result = await removeMember({
        organizationId,
        network,
        actorWalletAddress: actor,
        targetWalletAddress: walletAddress,
      });
      res.json(result);
    } catch (err) {
      if (err instanceof Error) {
        if (err.message.includes('not found')) {
          res.status(404).json({ error: err.message });
          return;
        }
        if (
          err.message.includes('not a member') ||
          err.message.includes('not authorized') ||
          err.message.includes('last owner') ||
          err.message.includes('Only an owner')
        ) {
          res.status(403).json({ error: err.message });
          return;
        }
      }
      res.status(500).json({ error: 'Failed to remove member' });
    }
  },
);

/**
 * Revoke a pending invitation. Retries with the same Idempotency-Key replay
 * the original response instead of repeating the privileged mutation.
 */
router.delete(
  '/:organizationId/invitations/:invitationId',
  organizationMutationIdempotency,
  requireOrganizationMembership(organizationRepository, ['OWNER', 'ADMIN']),
  requireOrganizationAction('invitation:revoke'),
  async (req: Request, res: Response) => {
    const { organizationId, invitationId } = req.params;
    const network = requireRequestNetwork(req);
    const actor = getAuthenticatedWallet(req)!;

    try {
      const result = await revokeInvitation({
        organizationId,
        network,
        actorWalletAddress: actor,
        invitationId,
      });
      res.json(result);
    } catch (err) {
      if (err instanceof Error) {
        if (err.message.includes('not found')) {
          res.status(404).json({ error: err.message });
          return;
        }
        if (err.message.includes('Only owners') || err.message.includes('not authorized')) {
          res.status(403).json({ error: err.message });
          return;
        }
        if (err.message.includes('cannot be revoked')) {
          res.status(409).json({ error: err.message });
          return;
        }
      }
      res.status(500).json({ error: 'Failed to revoke invitation' });
    }
  },
);

/**
 * Change an existing member's role. OWNER assignment and changes to OWNER
 * memberships are owner-only; the last owner cannot be demoted.
 */
router.patch(
  '/:organizationId/members/:walletAddress/role',
  organizationMutationIdempotency,
  requireOrganizationMembership(organizationRepository, ['OWNER', 'ADMIN']),
  requireOrganizationAction('role:change'),
  async (req: Request, res: Response) => {
    const { organizationId, walletAddress } = req.params;
    const network = requireRequestNetwork(req);
    const actor = getAuthenticatedWallet(req)!;
    const role = (req.body as { role?: OrganizationRole } | undefined)?.role;

    if (role !== 'OWNER' && role !== 'ADMIN' && role !== 'MEMBER') {
      res.status(400).json({ error: 'role must be OWNER, ADMIN, or MEMBER' });
      return;
    }

    try {
      const result = await changeMemberRole({
        organizationId,
        network,
        actorWalletAddress: actor,
        targetWalletAddress: walletAddress,
        role,
      });
      res.json(result);
    } catch (err) {
      if (err instanceof Error) {
        if (err.message.includes('not found')) {
          res.status(404).json({ error: err.message });
          return;
        }
        if (
          err.message.includes('Only owners') ||
          err.message.includes('Only an owner') ||
          err.message.includes('last owner')
        ) {
          res.status(403).json({ error: err.message });
          return;
        }
      }
      res.status(500).json({ error: 'Failed to change member role' });
    }
  },
);

/**
 * @openapi
 * /organizations/{organizationId}/members/{walletAddress}/role:
 *   patch:
 *     tags: [Organizations]
 *     summary: Change a member's organization role
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: organizationId
 *         required: true
 *         schema: { type: string }
 *       - in: path
 *         name: walletAddress
 *         required: true
 *         schema: { type: string }
 *       - in: header
 *         name: X-Stellar-Network
 *         required: false
 *         schema: { type: string, enum: [testnet, mainnet] }
 *       - in: query
 *         name: network
 *         schema: { type: string, enum: [testnet, mainnet] }
 *         description: Falls back to the server-configured network when omitted
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [role]
 *             properties:
 *               role:
 *                 type: string
 *                 enum: [OWNER, ADMIN, MEMBER]
 *     responses:
 *       200:
 *         description: Updated member role
 *       400:
 *         description: Invalid role
 *       403:
 *         description: Caller is not authorized to change the role
 *       404:
 *         description: Organization or member not found on this network
 *       409:
 *         description: The last owner cannot be demoted
 */
router.patch(
  '/:organizationId/members/:walletAddress/role',
  requireOrganizationMembership(organizationRepository, ['OWNER', 'ADMIN']),
  requireOrganizationAction('role:change'),
  async (req: Request, res: Response) => {
    const { organizationId, walletAddress } = req.params;
    const network = requireRequestNetwork(req);
    const actor = getAuthenticatedWallet(req);
    const { role } = req.body as { role?: OrganizationRole };

    if (!role || !ORGANIZATION_ROLES.includes(role)) {
      res.status(400).json({ error: 'role must be one of OWNER, ADMIN, or MEMBER' });
      return;
    }
    if (!actor) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }

    try {
      const result = await changeMemberRole({
        organizationId,
        network,
        actorWalletAddress: actor,
        targetWalletAddress: walletAddress,
        role,
      });
      res.json(result);
    } catch (err) {
      if (err instanceof Error) {
        if (err.message.includes('not found') || err.message.includes('not a member')) {
          res.status(404).json({ error: err.message });
          return;
        }
        if (err.message.includes('last owner')) {
          res.status(409).json({ error: err.message });
          return;
        }
        if (err.message.includes('not authorized') || err.message.includes('owner role')) {
          res.status(403).json({ error: err.message });
          return;
        }
      }
      res.status(500).json({ error: 'Failed to change member role' });
    }
  },
);

/**
 * @openapi
 * /organizations/{organizationId}/treasury/summary:
 *   get:
 *     tags: [Organizations]
 *     summary: Get treasury balance and liability summary
 *     description: >-
 *       Operator-facing view reconciling configured treasury assets, recorded
 *       fees, and outstanding payment liabilities against the source ledger.
 *       Restricted to organization owners and admins (issue #235).
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: organizationId
 *         required: true
 *         schema: { type: string }
 *       - in: query
 *         name: network
 *         schema: { type: string, enum: [testnet, mainnet] }
 *     responses:
 *       200:
 *         description: Treasury summary
 *       403:
 *         description: Caller not authorized to read the treasury
 *       404:
 *         description: Organization not found on this network
 */
router.get(
  '/:organizationId/treasury/summary',
  requireOrganizationMembership(organizationRepository),
  requireOrganizationAction('treasury:read'),
  async (req: Request, res: Response) => {
    const { organizationId } = req.params;
    const network = requireRequestNetwork(req);
    const actor = getAuthenticatedWallet(req)!;

    try {
      const summary = await getTreasurySummary({
        organizationId,
        network,
        actorWalletAddress: actor,
      });
      const membership = res.locals.organizationMembership as { role: OrganizationRole };
      res.json(projectTreasuryReport(summary, membership.role));
    } catch (err) {
      if (err instanceof Error) {
        if (err.message.includes('not found') || err.message.includes('not a member')) {
          res.status(404).json({ error: err.message });
          return;
        }
        if (err.message.includes('restricted')) {
          res.status(403).json({ error: err.message });
          return;
        }
      }
      res.status(500).json({ error: 'Failed to compute treasury summary' });
    }
  },
);

router.get(
  '/:organizationId/audit-events/export',
  requireOrganizationMembership(organizationRepository, ['OWNER', 'ADMIN']),
  requireOrganizationAction('audit:export'),
  async (req: Request, res: Response) => {
    const principal = getAuthenticatedWallet(req);
    if (!principal) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }

    const rawLimit = req.query.limit;
    const limit = rawLimit === undefined ? 100 : Number(rawLimit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
      res.status(400).json({ error: 'limit must be an integer from 1 to 200' });
      return;
    }
    if (req.query.cursor !== undefined && typeof req.query.cursor !== 'string') {
      res.status(400).json({ error: 'cursor must be a single string value' });
      return;
    }

    try {
      const artifact = await exportOrganizationAuditEvents({
        organizationId: req.params.organizationId,
        principal,
        limit,
        cursor: req.query.cursor as string | undefined,
      });
      res
        .attachment(`organization-audit-${artifact.exportId}.json`)
        .json(artifact);
    } catch (error) {
      if (error instanceof OrganizationAuditExportError) {
        res.status(error.statusCode).json({ error: error.message });
        return;
      }
      logger.error('[Organizations] Audit export failed:', error);
      res.status(503).json({ error: 'Audit export failed; retry the request' });
    }
  },
);

router.put(
  '/:organizationId/audit-retention',
  requireOrganizationMembership(organizationRepository, ['OWNER']),
  requireOrganizationAction('audit:retention:update'),
  async (req: Request, res: Response) => {
    const principal = getAuthenticatedWallet(req);
    const { retentionDays, legalHold } = req.body ?? {};
    if (
      !principal ||
      typeof retentionDays !== 'number' ||
      typeof legalHold !== 'boolean'
    ) {
      res.status(400).json({
        error: 'retentionDays (number) and legalHold (boolean) are required',
      });
      return;
    }
    try {
      const policy = await updateOrganizationAuditRetention({
        organizationId: req.params.organizationId,
        principal,
        retentionDays,
        legalHold,
      });
      res.json(policy);
    } catch (error) {
      if (error instanceof OrganizationAuditExportError) {
        res.status(error.statusCode).json({ error: error.message });
        return;
      }
      logger.error('[Organizations] Audit retention update failed:', error);
      res.status(503).json({ error: 'Audit retention update failed; retry the request' });
    }
  },
);

function getAuthenticatedWallet(req: Request): string | null {
  const user = (req as Request & { user?: { walletAddress?: string; publicKey?: string } }).user;
  return user?.walletAddress ?? user?.publicKey ?? null;
}

// ─── Organization-scoped API credentials (#445) ───────────────────────────────

function handleOrgCredentialError(res: Response, err: unknown): void {
  if (err instanceof OrgCredentialError) {
    res.status(err.status).json({
      error: { code: err.code, message: err.message, recoveryHint: err.recoveryHint },
    });
    return;
  }
  res.status(500).json({ error: 'An unexpected error occurred managing org credentials.' });
}

function getOrgAuditMeta(req: Request): {
  requestId?: string;
  ip?: string;
  userAgent?: string;
} {
  const header = (name: string) => {
    const v = req.headers[name];
    return typeof v === 'string' ? v : Array.isArray(v) ? v[0] : undefined;
  };
  return {
    ...(header('x-request-id') ? { requestId: header('x-request-id') } : {}),
    ...(req.ip ? { ip: req.ip } : {}),
    ...(header('user-agent') ? { userAgent: header('user-agent') } : {}),
  };
}

/**
 * @openapi
 * /organizations/{organizationId}/credentials:
 *   post:
 *     tags: [Organizations, Credentials]
 *     summary: Issue a capability-scoped API credential for the organization
 *     description: |
 *       Creates an organization-scoped API credential with an explicit,
 *       server-enforced capability set. The issuing wallet's role determines the
 *       maximum scope set the credential may carry (privilege-escalation guard:
 *       MEMBER credentials are read-only). The plaintext `secret` is returned
 *       **once** and never stored or displayed again.
 *
 *       Requires OWNER or ADMIN role to issue write-capable credentials.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: organizationId
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [name, scopes]
 *             properties:
 *               name: { type: string, maxLength: 100 }
 *               scopes:
 *                 type: array
 *                 items: { type: string }
 *               expiresInSeconds: { type: integer, minimum: 60, maximum: 31536000 }
 *     responses:
 *       201:
 *         description: Credential created with one-time plaintext secret
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *       409:
 *         $ref: '#/components/responses/Conflict'
 */
router.post(
  '/:organizationId/credentials',
  requireOrganizationMembership(organizationRepository, ['OWNER', 'ADMIN', 'MEMBER']),
  async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const { organizationId } = req.params;
    const actor = getAuthenticatedWallet(req)!;
    const membership = res.locals.organizationMembership as { role: OrganizationRole; network: string };
    const network = requireRequestNetwork(req);
    const body =
      req.body !== null && typeof req.body === 'object'
        ? (req.body as Record<string, unknown>)
        : {};

    try {
      const result = createOrgCredential({
        organizationId,
        network,
        issuedBy: actor,
        issuerRole: membership.role,
        name: body['name'],
        scopes: body['scopes'],
        expiresInSeconds: body['expiresInSeconds'],
        ...getOrgAuditMeta(req),
      });
      res.status(201).json(result);
    } catch (err) {
      handleOrgCredentialError(res, err);
    }
  },
);

/**
 * @openapi
 * /organizations/{organizationId}/credentials:
 *   get:
 *     tags: [Organizations, Credentials]
 *     summary: List API credentials for the organization
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: organizationId
 *         required: true
 *         schema: { type: string }
 *       - in: query
 *         name: includeInactive
 *         schema: { type: boolean, default: true }
 *     responses:
 *       200:
 *         description: Organization credential metadata list
 */
router.get(
  '/:organizationId/credentials',
  requireOrganizationMembership(organizationRepository, ['OWNER', 'ADMIN', 'MEMBER']),
  (req: Request, res: Response) => {
    const { organizationId } = req.params;
    const network = requireRequestNetwork(req);
    const includeInactive = req.query['includeInactive'] !== 'false';
    const credentials = listOrgCredentials(organizationId, network, { includeInactive });
    res.json({ credentials });
  },
);

/**
 * @openapi
 * /organizations/{organizationId}/credentials/{credentialId}:
 *   get:
 *     tags: [Organizations, Credentials]
 *     summary: Get metadata for a single org-scoped API credential
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: organizationId
 *         required: true
 *         schema: { type: string }
 *       - in: path
 *         name: credentialId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200:
 *         description: Credential metadata (no secret)
 *       404:
 *         $ref: '#/components/responses/NotFound'
 */
router.get(
  '/:organizationId/credentials/:credentialId',
  requireOrganizationMembership(organizationRepository, ['OWNER', 'ADMIN', 'MEMBER']),
  (req: Request, res: Response) => {
    const { organizationId, credentialId } = req.params;
    const network = requireRequestNetwork(req);
    const credential = getOrgCredential(credentialId!, organizationId!, network);
    if (!credential) {
      res.status(404).json({ error: { code: 'CREDENTIAL_NOT_FOUND', message: 'Organization credential not found' } });
      return;
    }
    res.json({ credential });
  },
);

/**
 * @openapi
 * /organizations/{organizationId}/credentials/{credentialId}:
 *   delete:
 *     tags: [Organizations, Credentials]
 *     summary: Revoke an org-scoped API credential immediately
 *     description: |
 *       Immediately revokes the specified credential. Idempotent for already-
 *       revoked credentials. OWNER or ADMIN role required.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: organizationId
 *         required: true
 *         schema: { type: string }
 *       - in: path
 *         name: credentialId
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200:
 *         description: Credential revoked
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *       404:
 *         $ref: '#/components/responses/NotFound'
 */
router.delete(
  '/:organizationId/credentials/:credentialId',
  requireOrganizationMembership(organizationRepository, ['OWNER', 'ADMIN']),
  (req: Request, res: Response) => {
    const { organizationId, credentialId } = req.params;
    const network = requireRequestNetwork(req);
    const actor = getAuthenticatedWallet(req)!;
    const rawReason =
      req.body !== null &&
      typeof req.body === 'object' &&
      typeof (req.body as Record<string, unknown>)['reason'] === 'string'
        ? ((req.body as Record<string, unknown>)['reason'] as string)
        : undefined;

    try {
      const result = revokeOrgCredential({
        credentialId: credentialId!,
        organizationId: organizationId!,
        network,
        revokedBy: actor,
        ...(rawReason !== undefined ? { reason: rawReason } : {}),
        ...getOrgAuditMeta(req),
      });
      res.json(result);
    } catch (err) {
      handleOrgCredentialError(res, err);
    }
  },
);

/**
 * @openapi
 * /organizations/{organizationId}/credentials/{credentialId}/audit:
 *   get:
 *     tags: [Organizations, Credentials]
 *     summary: List audit events for an org-scoped API credential
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: organizationId
 *         required: true
 *         schema: { type: string }
 *       - in: path
 *         name: credentialId
 *         required: true
 *         schema: { type: string }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, minimum: 1, maximum: 200, default: 50 }
 *     responses:
 *       200:
 *         description: Audit events for the credential
 *       404:
 *         $ref: '#/components/responses/NotFound'
 */
router.get(
  '/:organizationId/credentials/:credentialId/audit',
  requireOrganizationMembership(organizationRepository, ['OWNER', 'ADMIN']),
  (req: Request, res: Response) => {
    const { organizationId, credentialId } = req.params;
    const network = requireRequestNetwork(req);
    const rawLimit = req.query['limit'];
    const limit =
      typeof rawLimit === 'string' && /^\d+$/.test(rawLimit)
        ? Number.parseInt(rawLimit, 10)
        : undefined;

    try {
      const events = listOrgCredentialAuditEvents(organizationId!, network, {
        credentialId: credentialId!,
        ...(limit !== undefined ? { limit } : {}),
      });
      res.json({ events });
    } catch (err) {
      handleOrgCredentialError(res, err);
    }
  },
);

// ─── Organization audit-log export (#444) ─────────────────────────────────────

/**
 * @openapi
 * /organizations/{organizationId}/audit-log:
 *   get:
 *     tags: [Organizations]
 *     summary: Export the organization membership and policy audit log
 *     description: |
 *       Returns a stable, append-only page of membership, invitation, role,
 *       and policy events. Pages are ordered by (occurredAt, eventId) so
 *       concurrent events never collapse. The `nextCursor` is an HMAC-signed,
 *       query-bound token; replaying it against a different query returns
 *       `CURSOR_MISMATCH`.
 *
 *       Role isolation:
 *         - OWNER / ADMIN: all events in the organization.
 *         - MEMBER: only events where they are the actor or the subject.
 *
 *       Invitation secrets and unrelated personal data are excluded from every
 *       exported record.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: organizationId
 *         required: true
 *         schema: { type: string }
 *       - in: query
 *         name: network
 *         schema: { type: string, enum: [testnet, mainnet] }
 *       - in: query
 *         name: cursor
 *         schema: { type: string }
 *         description: Signed page cursor from a previous response
 *       - in: query
 *         name: limit
 *         schema: { type: integer, minimum: 1, maximum: 200, default: 50 }
 *       - in: query
 *         name: eventType
 *         schema: { type: string }
 *         description: Optional event-type filter
 *     responses:
 *       200:
 *         description: Paginated audit events
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 events:
 *                   type: array
 *                 nextCursor:
 *                   type: string
 *                   nullable: true
 *                 redacted:
 *                   type: boolean
 *       400:
 *         description: Malformed, tampered, expired, or mismatched cursor
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       403:
 *         $ref: '#/components/responses/Forbidden'
 *       404:
 *         $ref: '#/components/responses/NotFound'
 */
router.get(
  '/:organizationId/audit-log',
  requireOrganizationMembership(organizationRepository, ['OWNER', 'ADMIN', 'MEMBER']),
  (req: Request, res: Response) => {
    const { organizationId } = req.params;
    const network = requireRequestNetwork(req);
    const actor = getAuthenticatedWallet(req)!;
    const membership = res.locals.organizationMembership as { role: OrganizationRole };

    const rawCursor = typeof req.query['cursor'] === 'string' ? req.query['cursor'] : undefined;
    const rawLimit = req.query['limit'];
    const limit =
      typeof rawLimit === 'string' && /^\d+$/.test(rawLimit)
        ? Number.parseInt(rawLimit, 10)
        : undefined;
    const rawEventType = req.query['eventType'];
    const eventTypeFilter =
      typeof rawEventType === 'string' ? (rawEventType as OrgAuditEventType) : undefined;

    try {
      const page = exportOrgAuditLog({
        organizationId: organizationId!,
        network,
        callerWalletAddress: actor,
        callerRole: membership.role,
        cursor: rawCursor,
        ...(limit !== undefined ? { limit } : {}),
        ...(eventTypeFilter ? { eventTypeFilter } : {}),
      });
      res.json(page);
    } catch (err: unknown) {
      if (
        err instanceof Error &&
        (err as Error & { isCursorError?: boolean }).isCursorError
      ) {
        const cursorErr = err as Error & { code?: string };
        res.status(400).json({
          error: { code: cursorErr.code ?? 'CURSOR_INVALID', message: err.message },
        });
        return;
      }
      res.status(500).json({ error: 'Failed to export audit log' });
    }
  },
);

export default router;
