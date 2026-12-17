# Indexer Operations

## Network-Scoped Closeout Totals

Treasury closeout requests must identify both the network and the contract deployment being closed out. A closeout request without an explicit network identity or contract identity is rejected; the service never infers either from token symbols, passphrases, or previously cached state.

### Closeout Identity Model

A closeout identity is the tuple:

- `network` — the chain network (for example `testnet` or `mainnet`), including its passphrase context.
- `contractId` — the specific contract deployment address/identifier on that network.

Totals are only comparable when both elements of the identity match. The same token symbol can be issued by different issuers, deployed on different networks, or redeployed at a different contract address, so symbol-based aggregation is not safe. Testnet and mainnet balances are always isolated, and multiple contract configurations on the same network are tracked independently rather than combined.

### Response Sections

Each closeout response returns four separate sections:

- `assetTotals` — exact balances per asset, expressed in base units.
- `activeLiabilities` — outstanding liabilities, expressed in base units.
- `fees` — accrued fees, expressed in base units.
- `freshnessCheckpoint` — the ledger/indexer checkpoint the totals were computed against, so operators can detect stale data.

All amounts remain in exact base units (integer strings) until a documented display/export boundary. Client submissions are never treated as equivalent to on-chain settlement.

### Cross-Identity Aggregation

Requests that would combine totals across incompatible network or contract identities are rejected by default. A caller may only aggregate across identities when it explicitly requests a comparison view; comparison responses keep each identity's sections separate and never sum them into a single interchangeable total.

### Stale Checkpoints

If the freshness checkpoint is behind the expected indexer position, the response surfaces the checkpoint so operators can decide whether to retry. Closeout totals are not silently recomputed against a different identity or checkpoint.
