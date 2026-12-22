import { prisma } from '../lib/prisma.js';
import { organizationRepository } from '../repositories/organization.repository.js';
import { recordAuditEvent } from './audit.service.js';
import * as crypto from 'crypto';
import {
  isOrganizationActionAuthorized,
  type OrganizationMembershipRecord,
  type OrganizationRole,
} from '../middleware/organization.js';

export type TreasuryReconciliationStatus = 'reconciled' | 'stale' | 'unknown';

export interface TreasuryAssetSummary {
  token: string;
  deposited: string;
  withdrawn: string;
  balance: string;
}

export interface TreasurySummary {
  organizationId: string;
  network: string;
  /** The ledger/checkpoint the summary was computed against (source of truth). */
  sourceLedger: { ledgerSequence: number | null; processedAt: string | null };
  reconciliationStatus: TreasuryReconciliationStatus;
  assets: TreasuryAssetSummary[];
  /** Total fees collected, grouped by token (i128 as string). */
  recordedFees: Record<string, string>;
  /** Outstanding payment liabilities: deposited but not yet withdrawn (i128 as string). */
  outstandingLiabilities: string;
  computedAt: string;
}

/**
 * Create an organization owned by the given wallet on a specific network.
 * The owner is automatically granted the OWNER role.
 */
export async function createOrganization(input: {
  ownerWalletAddress: string;
  name: string;
  slug: string;
  network: string;
}): Promise<{
  id: string;
  slug: string;
  network: string;
  ownerWalletAddress: string;
}> {
  const { ownerWalletAddress, name, slug, network } = input;

  return prisma.$transaction(async (tx) => {
    const organization = await tx.organization.create({
      data: {
        name,
        slug,
        network,
        ownerWalletAddress,
        members: {
          create: {
            walletAddress: ownerWalletAddress,
            role: 'OWNER',
          },
        },
      },
      select: { id: true, slug: true, network: true, ownerWalletAddress: true },
    });
    await recordAuditEvent({
      actor: ownerWalletAddress,
      action: 'organization.created',
      targetType: 'organization',
      targetId: organization.id,
      outcome: 'success',
      after: { slug: organization.slug, network: organization.network },
    }, tx);
    return organization;
  });
}

/**
 * List the members of an organization on a given network.
 */
export async function listMembers(input: {
  organizationId: string;
  network: string;
}): Promise<Array<{
  walletAddress: string;
  role: OrganizationRole;
  invitedBy: string | null;
  joinedAt: string;
}>> {
  const { organizationId, network } = input;

  // Verify the organization exists on this network (multi-network identity).
  await organizationRepository.findOrganizationByIdAndNetwork(organizationId, network);

  const members = await prisma.organizationMember.findMany({
    where: { organizationId, organization: { network } },
    orderBy: { joinedAt: 'asc' },
    select: {
      walletAddress: true,
      role: true,
      invitedBy: true,
      joinedAt: true,
    },
  });

  return members.map((m) => ({
    walletAddress: m.walletAddress,
    role: m.role as OrganizationRole,
    invitedBy: m.invitedBy,
    joinedAt: m.joinedAt.toISOString(),
  }));
}

export async function getCurrentOrganizationWorkspace(input: {
  walletAddress: string;
  network: string;
}): Promise<{
  id: string;
  name: string;
  revision: number;
  members: Array<{ id: string; name: string; wallet: string; role: string }>;
  invitations: Array<{
    id: string;
    email: string;
    role: string;
    status: string;
    invitedBy: string;
    expiresAt: string;
  }>;
} | null> {
  const { walletAddress, network } = input;
  const membership = await prisma.organizationMember.findFirst({
    where: { walletAddress, organization: { network } },
    orderBy: { joinedAt: 'asc' },
    select: {
      organization: {
        select: { id: true, name: true, revision: true },
      },
    },
  });
  if (!membership) return null;

  const organizationId = membership.organization.id;
  const [members, invitations] = await Promise.all([
    prisma.organizationMember.findMany({
      where: { organizationId },
      orderBy: { joinedAt: 'asc' },
      select: { id: true, walletAddress: true, role: true },
    }),
    prisma.organizationInvitation.findMany({
      where: { organizationId },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        walletAddress: true,
        role: true,
        status: true,
        invitedBy: true,
        expiresAt: true,
      },
    }),
  ]);

  return {
    id: organizationId,
    name: membership.organization.name,
    revision: membership.organization.revision,
    members: members.map((member) => ({
      id: member.id,
      name: member.walletAddress,
      wallet: member.walletAddress,
      role: member.role.toLowerCase(),
    })),
    invitations: invitations.map((invitation) => ({
      id: invitation.id,
      email: invitation.walletAddress,
      role: invitation.role.toLowerCase(),
      status: invitation.status.toLowerCase(),
      invitedBy: invitation.invitedBy ?? 'Unknown',
      expiresAt: invitation.expiresAt.toISOString(),
    })),
  };
}

/**
 * Issue a single-use, time-bound invitation for a wallet to join an
 * organization. Returns the acceptance token that the invitee must present to
 * accept the invitation.
 */
export async function inviteMember(input: {
  organizationId: string;
  network: string;
  inviterWalletAddress: string;
  inviteeWalletAddress: string;
  role?: OrganizationRole;
}): Promise<{ token: string; expiresAt: string }> {
  const {
    organizationId,
    network,
    inviterWalletAddress,
    inviteeWalletAddress,
    role = 'MEMBER',
  } = input;

  const organization = await organizationRepository.findOrganizationByIdAndNetwork(
    organizationId,
    network,
  );
  if (!organization) {
    throw new Error('Organization not found on this network');
  }

  const existing = await prisma.organizationMember.findUnique({
    where: {
      organizationId_walletAddress: { organizationId, walletAddress: inviteeWalletAddress },
    },
  });
  if (existing) {
    throw new Error('Wallet is already a member of this organization');
  }

  const existingInvitation = await prisma.organizationInvitation.findFirst({
    where: {
      organizationId,
      walletAddress: inviteeWalletAddress,
      status: 'PENDING',
    },
  });
  if (existingInvitation) {
    throw new Error('A pending invitation already exists for this wallet');
  }

  const token = cryptoRandomToken();
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000); // 7 days

  const invitation = await prisma.$transaction(async (tx) => {
    const created = await tx.organizationInvitation.create({
      data: {
        organizationId,
        walletAddress: inviteeWalletAddress,
        role,
        token,
        status: 'PENDING',
        expiresAt,
        invitedBy: inviterWalletAddress,
      },
      select: { token: true, expiresAt: true },
    });
    await recordAuditEvent({
      actor: inviterWalletAddress,
      action: 'organization.member.invited',
      targetType: 'organization',
      targetId: organizationId,
      outcome: 'success',
      metadata: { role },
    }, tx);
    return created;
  });
  return { token: invitation.token, expiresAt: invitation.expiresAt.toISOString() };
}

/**
 * Accept a pending invitation, creating a membership for the invitee. The
 * invitation is marked ACCEPTED and cannot be reused.
 */
export async function acceptInvitation(input: {
  token: string;
  walletAddress: string;
}): Promise<{
  organizationId: string;
  organizationSlug: string;
  network: string;
  role: OrganizationRole;
}> {
  const { token, walletAddress } = input;

  const result = await prisma.$transaction(async (tx) => {
    const invitation = await tx.organizationInvitation.findUnique({
      where: { token },
      include: { organization: true },
    });

    if (!invitation) throw new Error('Invitation not found');
    if (invitation.status !== 'PENDING') {
      throw new Error(`Invitation is ${invitation.status.toLowerCase()} and cannot be accepted`);
    }
    if (invitation.walletAddress !== walletAddress) {
      throw new Error('Invitation is not addressed to this wallet');
    }
    if (invitation.expiresAt < new Date()) {
      await tx.organizationInvitation.update({
        where: { id: invitation.id },
        data: { status: 'EXPIRED' },
      });
      await recordAuditEvent({
        actor: walletAddress,
        action: 'organization.invitation.expire',
        targetType: 'organization_invitation',
        targetId: invitation.id,
        outcome: 'success',
        before: { status: invitation.status },
        after: { status: 'EXPIRED' },
        metadata: { organizationId: invitation.organizationId, network: invitation.organization.network },
      }, tx);
      return { expired: true as const };
    }

    const existing = await tx.organizationMember.findUnique({
      where: {
        organizationId_walletAddress: {
          organizationId: invitation.organizationId,
          walletAddress,
        },
      },
    });
    const membership = existing ?? await tx.organizationMember.create({
      data: {
        organizationId: invitation.organizationId,
        walletAddress,
        role: invitation.role,
        invitedBy: invitation.invitedBy,
      },
    },
  });
  if (existing) {
    await prisma.$transaction(async (tx) => {
      await tx.organizationInvitation.update({
        where: { id: invitation.id },
        data: { status: 'ACCEPTED', acceptedAt: new Date() },
      });
      await recordAuditEvent({
        actor: walletAddress,
        action: 'organization.member.invitation.accepted',
        targetType: 'organization',
        targetId: invitation.organizationId,
        outcome: 'success',
        metadata: { role: existing.role },
      }, tx);
    });
    if (accepted.count !== 1) {
      throw new Error('Invitation cannot be accepted');
    }
    await recordAuditEvent({
      actor: walletAddress,
      action: 'organization.invitation.accept',
      targetType: 'organization_invitation',
      targetId: invitation.id,
      outcome: 'success',
      after: {
        organizationId: invitation.organizationId,
        walletAddress,
        role: membership.role,
      },
      metadata: { network: invitation.organization.network },
    }, tx);

    return {
      organizationId: membership.organizationId,
      organizationSlug: invitation.organization.slug,
      network: invitation.organization.network,
      role: membership.role as OrganizationRole,
    };
  }

  const membership = await prisma.$transaction(async (tx) => {
    const created = await tx.organizationMember.create({
      data: {
        organizationId: invitation.organizationId,
        walletAddress,
        role: invitation.role,
        invitedBy: invitation.invitedBy,
      },
    });
    await tx.organizationInvitation.update({
      where: { id: invitation.id },
      data: { status: 'ACCEPTED', acceptedAt: new Date() },
    });
    await recordAuditEvent({
      actor: walletAddress,
      action: 'organization.member.invitation.accepted',
      targetType: 'organization',
      targetId: invitation.organizationId,
      outcome: 'success',
      metadata: { role: created.role },
    }, tx);
    return created;
  });

  if ('expired' in result) throw new Error('Invitation has expired');
  return result;
}

/**
 * Remove a member from an organization. The organization owner cannot remove
 * themselves; the last OWNER cannot be removed (ownership must be transferred
 * first).
 */
export async function removeMember(input: {
  organizationId: string;
  network: string;
  actorWalletAddress: string;
  targetWalletAddress: string;
}): Promise<{ removed: boolean }> {
  const {
    organizationId,
    network,
    actorWalletAddress,
    targetWalletAddress,
  } = input;

  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`
      SELECT "id" FROM "Organization"
      WHERE "id" = ${organizationId} AND "network" = ${network}
      FOR UPDATE
    `;
    const organization = await tx.organization.findFirst({
      where: { id: organizationId, network },
      select: { id: true },
    });
    if (!organization) throw new Error('Organization not found on this network');

    const actor = await tx.organizationMember.findUnique({
      where: {
        organizationId_walletAddress: { organizationId, walletAddress: actorWalletAddress },
      },
    });
    if (!actor) throw new Error('Actor is not a member of this organization');
    if (actor.role !== 'OWNER' && actor.role !== 'ADMIN') {
      throw new Error('Only owners and admins can remove members');
    }

    const target = await tx.organizationMember.findUnique({
      where: {
        organizationId_walletAddress: { organizationId, walletAddress: targetWalletAddress },
      },
    });
    if (!target) throw new Error('Target is not a member of this organization');

    if (target.role === 'OWNER') {
      if (actor.role !== 'OWNER') {
        throw new Error('Only an owner can remove an owner');
      }
      const ownerCount = await tx.organizationMember.count({
        where: { organizationId, role: 'OWNER' },
      });
      if (ownerCount <= 1) {
        throw new Error('Cannot remove the last owner; transfer ownership first');
      }
    }

    await tx.organizationMember.delete({
      where: {
        organizationId_walletAddress: {
          organizationId,
          walletAddress: targetWalletAddress,
        },
      },
    });
    await recordAuditEvent({
      actor: actorWalletAddress,
      action: 'organization.member.remove',
      targetType: 'organization_member',
      targetId: `${organizationId}:${targetWalletAddress}`,
      outcome: 'success',
      before: { role: target.role },
      metadata: { network },
    }, tx);

    return { removed: true };
  });
}

export async function revokeInvitation(input: {
  organizationId: string;
  network: string;
  actorWalletAddress: string;
  invitationId: string;
}): Promise<{ revoked: boolean }> {
  const { organizationId, network, actorWalletAddress, invitationId } = input;

  return prisma.$transaction(async (tx) => {
    const invitation = await tx.organizationInvitation.findFirst({
      where: { id: invitationId, organizationId, organization: { network } },
      include: { organization: true },
    });
    if (!invitation) throw new Error('Invitation not found on this network');
    if (invitation.status !== 'PENDING') {
      throw new Error(`Invitation is ${invitation.status.toLowerCase()} and cannot be revoked`);
    }

  await prisma.$transaction(async (tx) => {
    await tx.organizationMember.delete({
      where: {
        organizationId_walletAddress: {
          organizationId,
          walletAddress: targetWalletAddress,
        },
      },
    });
    await recordAuditEvent({
      actor: actorWalletAddress,
      action: 'organization.member.removed',
      targetType: 'organization',
      targetId: organizationId,
      outcome: 'success',
      metadata: { removedRole: target.role },
    }, tx);
  });
}

export async function changeMemberRole(input: {
  organizationId: string;
  network: string;
  actorWalletAddress: string;
  targetWalletAddress: string;
  role: OrganizationRole;
}): Promise<{ walletAddress: string; role: OrganizationRole }> {
  const {
    organizationId,
    network,
    actorWalletAddress,
    targetWalletAddress,
    role,
  } = input;

  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`
      SELECT "id" FROM "Organization"
      WHERE "id" = ${organizationId} AND "network" = ${network}
      FOR UPDATE
    `;
    const organization = await tx.organization.findFirst({
      where: { id: organizationId, network },
      select: { id: true },
    });
    if (!organization) throw new Error('Organization not found on this network');

    const actor = await tx.organizationMember.findUnique({
      where: {
        organizationId_walletAddress: { organizationId, walletAddress: actorWalletAddress },
      },
    });
    if (!actor || (actor.role !== 'OWNER' && actor.role !== 'ADMIN')) {
      throw new Error('Only owners and admins can change member roles');
    }

    const target = await tx.organizationMember.findUnique({
      where: {
        organizationId_walletAddress: { organizationId, walletAddress: targetWalletAddress },
      },
    });
    if (!target) throw new Error('Target is not a member of this organization');
    if (target.role === 'OWNER' && actor.role !== 'OWNER') {
      throw new Error('Only an owner can change an owner role');
    }
    if (role === 'OWNER' && actor.role !== 'OWNER') {
      throw new Error('Only an owner can assign the OWNER role');
    }
    if (target.role === 'OWNER' && role !== 'OWNER') {
      const ownerCount = await tx.organizationMember.count({
        where: { organizationId, role: 'OWNER' },
      });
      if (ownerCount <= 1) {
        throw new Error('Cannot demote the last owner; transfer ownership first');
      }
    }

    const updated = await tx.organizationMember.update({
      where: {
        organizationId_walletAddress: {
          organizationId,
          walletAddress: targetWalletAddress,
        },
      },
      data: { role },
      select: { walletAddress: true, role: true },
    });
    await recordAuditEvent({
      actor: actorWalletAddress,
      action: 'organization.member.role_change',
      targetType: 'organization_member',
      targetId: `${organizationId}:${targetWalletAddress}`,
      outcome: 'success',
      before: { role: target.role },
      after: { role: updated.role },
      metadata: { network },
    }, tx);

    return { walletAddress: updated.walletAddress, role: updated.role as OrganizationRole };
  });
}

/**
 * Change a member's organization role after checking the authoritative
 * organization action matrix. The last owner cannot be demoted.
 */
export async function changeMemberRole(input: {
  organizationId: string;
  network: string;
  actorWalletAddress: string;
  targetWalletAddress: string;
  role: OrganizationRole;
}): Promise<{ walletAddress: string; role: OrganizationRole }> {
  const {
    organizationId,
    network,
    actorWalletAddress,
    targetWalletAddress,
    role,
  } = input;

  const organization = await organizationRepository.findOrganizationByIdAndNetwork(
    organizationId,
    network,
  );
  if (!organization) {
    throw new Error('Organization not found on this network');
  }

  return prisma.$transaction(async (transaction) => {
    const actor = await transaction.organizationMember.findUnique({
      where: {
        organizationId_walletAddress: {
          organizationId,
          walletAddress: actorWalletAddress,
        },
      },
    });
    if (!actor || !isOrganizationActionAuthorized(actor.role as OrganizationRole, 'role:change')) {
      throw new Error('Actor is not authorized to change organization roles');
    }
    if (role === 'OWNER' && actor.role !== 'OWNER') {
      throw new Error('Only an owner may assign the owner role');
    }

    const target = await transaction.organizationMember.findUnique({
      where: {
        organizationId_walletAddress: {
          organizationId,
          walletAddress: targetWalletAddress,
        },
      },
    });
    if (!target) {
      throw new Error('Target is not a member of this organization');
    }
    if (target.role === 'OWNER' && actor.role !== 'OWNER') {
      throw new Error('Only an owner may change an owner role');
    }

    if (target.role === 'OWNER' && role !== 'OWNER') {
      const ownerCount = await transaction.organizationMember.count({
        where: { organizationId, role: 'OWNER' },
      });
      if (ownerCount <= 1) {
        throw new Error('Cannot demote the last owner; transfer ownership first');
      }
    }

    const updated = await transaction.organizationMember.update({
      where: {
        organizationId_walletAddress: {
          organizationId,
          walletAddress: targetWalletAddress,
        },
      },
      data: { role },
      select: { walletAddress: true, role: true },
    });

    return {
      walletAddress: updated.walletAddress,
      role: updated.role as OrganizationRole,
    };
  }, { isolationLevel: 'Serializable' });
}

/**
 * Compute an operator-facing treasury balance and liability summary for an
 * organization on a given network (issue #235).
 *
 * The summary reconciles configured treasury assets (deposited amounts),
 * recorded fees, and outstanding payment liabilities (deposited but not yet
 * withdrawn) against the source ledger. The route applies a role-based field
 * projection before serializing the summary.
 */
export async function getTreasurySummary(input: {
  organizationId: string;
  network: string;
  actorWalletAddress: string;
}): Promise<TreasurySummary> {
  const { organizationId, network, actorWalletAddress } = input;

  const membership = await organizationRepository.findMembershipByWalletAndOrganization(
    actorWalletAddress,
    organizationId,
    network,
  );
  if (!membership) {
    throw new Error('Actor is not a member of this organization');
  }
  // Source ledger: the latest non-reverted checkpoint, falling back to the
  // indexer state when no checkpoint exists.
  const checkpoint = await prisma.ledgerCheckpoint.findFirst({
    where: { isReverted: false },
    orderBy: { ledgerSequence: 'desc' },
    select: { ledgerSequence: true, processedAt: true },
  });

  const indexerState = await prisma.indexerState.findUnique({
    where: { id: 'singleton' },
    select: { lastLedger: true, updatedAt: true },
  });

  const sourceLedger = checkpoint
    ? { ledgerSequence: checkpoint.ledgerSequence, processedAt: checkpoint.processedAt?.toISOString() ?? null }
    : {
        ledgerSequence: indexerState?.lastLedger ?? null,
        processedAt: indexerState?.updatedAt?.toISOString() ?? null,
      };

  const reconciliationStatus: TreasuryReconciliationStatus = checkpoint
    ? 'reconciled'
    : indexerState
      ? 'stale'
      : 'unknown';

  // Aggregate stream balances per token. Streams are not network-scoped in the
  // legacy schema, so we summarize all streams and tag the network in the
  // response for operator awareness (issue #236 migration note).
  const canViewFinancialFields = membership.role === 'OWNER' || membership.role === 'ADMIN';
  const streams = canViewFinancialFields ? await prisma.stream.findMany({
    where: {},
    select: {
      tokenAddress: true,
      depositedAmount: true,
      withdrawnAmount: true,
      isActive: true,
    },
  }) : [];

  const assetsByToken = new Map<string, { deposited: bigint; withdrawn: bigint }>();
  let outstandingLiabilities = 0n;

  for (const stream of streams) {
    const token = stream.tokenAddress;
    const entry = assetsByToken.get(token) ?? { deposited: 0n, withdrawn: 0n };
    entry.deposited += BigInt(stream.depositedAmount ?? '0');
    entry.withdrawn += BigInt(stream.withdrawnAmount ?? '0');
    assetsByToken.set(token, entry);

    if (stream.isActive) {
      outstandingLiabilities +=
        BigInt(stream.depositedAmount ?? '0') - BigInt(stream.withdrawnAmount ?? '0');
    }
  }

  const assets: TreasuryAssetSummary[] = [];
  const recordedFees: Record<string, string> = {};

  for (const [token, { deposited, withdrawn }] of assetsByToken) {
    const balance = deposited - withdrawn;
    assets.push({
      token,
      deposited: deposited.toString(),
      withdrawn: withdrawn.toString(),
      balance: balance.toString(),
    });
  }

  // Recorded fees from FEE_COLLECTED events (grouped in SQL by the admin
  // metrics endpoint pattern). Here we aggregate in Node over the event table.
  const feeEvents = canViewFinancialFields ? await prisma.streamEvent.findMany({
    where: { eventType: 'FEE_COLLECTED' },
    select: { amount: true, metadata: true },
  }) : [];

  for (const event of feeEvents) {
    let token = 'unknown';
    try {
      const meta = event.metadata ? JSON.parse(event.metadata) : {};
      if (meta && typeof meta === 'object' && 'token' in meta) {
        token = String((meta as Record<string, unknown>).token);
      }
    } catch {
      token = 'unknown';
    }
    recordedFees[token] = (BigInt(recordedFees[token] ?? '0') + BigInt(event.amount ?? '0')).toString();
  }

  assets.sort((a, b) => a.token.localeCompare(b.token));

  return {
    organizationId,
    network,
    sourceLedger,
    reconciliationStatus,
    assets,
    recordedFees,
    outstandingLiabilities: outstandingLiabilities.toString(),
    computedAt: new Date().toISOString(),
  };
}

function cryptoRandomToken(): string {
  return crypto.randomBytes(24).toString('hex');
}
