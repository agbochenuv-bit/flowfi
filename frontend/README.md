# FlowFi Frontend

This is the Next.js frontend for FlowFi, providing the user interface for creating and managing continuous payment streams and recurring subscriptions.

## Purpose

The frontend connects to the FlowFi backend API and interacts with the Freighter wallet to allow users to sign transactions and manage their streams.

## Layout

- `src/app/`: Next.js App Router pages and layouts.
- `src/components/`: Reusable React components.
- `src/hooks/`: Custom React hooks for API and wallet integration.
- `src/lib/`: Utility functions and shared logic.

## Environment Variables

Create a `.env.local` file with the following variables:

```env
NEXT_PUBLIC_API_URL=http://localhost:3001
NEXT_PUBLIC_NETWORK_PASSPHRASE="Test SDF Network ; September 2015"
NEXT_PUBLIC_RPC_URL=https://soroban-testnet.stellar.org
```

## Scripts

- `npm run dev`: Starts the development server.
- `npm run build`: Builds the app for production.
- `npm start`: Runs the production server.
- `npm run lint`: Runs ESLint to check for code issues.

### Financial view accessibility verification

Enable reduced motion with an active stream open. The balance should update in
one-second steps without a flash or spinner. Switch the preference while the
page is open. Enable increased contrast or Windows forced colors and check
that chart lines and focus outlines remain visible against the canvas.
Tab through the chart horizon controls and inspect projection days with the
arrow keys. With a screen reader, verify the selected horizon, date, balance
and rate, then follow a transaction from signing to its final status by text.

Expand each financial chart's accessible data table and verify that it exposes
the selected date range, asset filter, exact values, and units. Change the
horizon and asset filter, sort by date, and export the table; the displayed
rows and exported CSV should match. Verify that every value identifies its
source observation and checkpoint where available, and that stale data offers
a refresh action. Treat projections as estimates only: a write still requires
a fresh on-chain simulation before the wallet is asked to sign.

For recurring payments, review the first run, every displayed occurrence
amount, the maximum funded obligation, and the selected network/contract's
missed-run policy before signing. Verify missed occurrences are labeled with
their actual handling, catch-up never exceeds the displayed limit, and an
unsupported policy or insufficient balance blocks confirmation. Repeat with a
fixed clock around a daylight-saving transition and with insufficient funding.
