import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  findOrganizationByIdAndNetwork: vi.fn(),
  transaction: vi.fn(),
}));

vi.mock('../src/lib/prisma.js', () => ({
  prisma: {
    $transaction: mocks.transaction,
  },
}));

vi.mock('../src/repositories/organization.repository.js', () => ({
  organizationRepository: {
    findOrganizationByIdAndNetwork: mocks.findOrganizationByIdAndNetwork,
  },
}));

import { changeMemberRole } from '../src/services/organization.service.js';

describe('changeMemberRole', () => {
  const memberStore = {
    findUnique: vi.fn(),
    count: vi.fn(),
    update: vi.fn(),
  };
  const transaction = { organizationMember: memberStore };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.findOrganizationByIdAndNetwork.mockResolvedValue({ id: 'org-1' });
    mocks.transaction.mockImplementation(
      async (callback: (tx: typeof transaction) => Promise<unknown>) =>
        callback(transaction),
    );
  });

  it('does not allow an admin to assign the owner role', async () => {
    memberStore.findUnique.mockResolvedValueOnce({ role: 'ADMIN' });

    await expect(
      changeMemberRole({
        organizationId: 'org-1',
        network: 'testnet',
        actorWalletAddress: 'admin-wallet',
        targetWalletAddress: 'member-wallet',
        role: 'OWNER',
      }),
    ).rejects.toThrow('Only an owner may assign the owner role');

    expect(memberStore.update).not.toHaveBeenCalled();
  });

  it('does not allow the last owner to be demoted', async () => {
    memberStore.findUnique
      .mockResolvedValueOnce({ role: 'OWNER' })
      .mockResolvedValueOnce({ role: 'OWNER' });
    memberStore.count.mockResolvedValue(1);

    await expect(
      changeMemberRole({
        organizationId: 'org-1',
        network: 'testnet',
        actorWalletAddress: 'owner-wallet',
        targetWalletAddress: 'owner-wallet',
        role: 'ADMIN',
      }),
    ).rejects.toThrow('Cannot demote the last owner');

    expect(memberStore.update).not.toHaveBeenCalled();
  });

  it('updates an authorized role inside a serializable transaction', async () => {
    memberStore.findUnique
      .mockResolvedValueOnce({ role: 'ADMIN' })
      .mockResolvedValueOnce({ role: 'MEMBER' });
    memberStore.update.mockResolvedValue({
      walletAddress: 'member-wallet',
      role: 'ADMIN',
    });

    await expect(
      changeMemberRole({
        organizationId: 'org-1',
        network: 'testnet',
        actorWalletAddress: 'admin-wallet',
        targetWalletAddress: 'member-wallet',
        role: 'ADMIN',
      }),
    ).resolves.toEqual({ walletAddress: 'member-wallet', role: 'ADMIN' });

    expect(mocks.transaction).toHaveBeenCalledWith(
      expect.any(Function),
      { isolationLevel: 'Serializable' },
    );
  });
});
