"use client";

import {
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import React, { useEffect } from "react";
import { useNetwork } from "@/context/NetworkContext";
import { useWallet } from "@/context/wallet-context";
import { fingerprintContextScope } from "@/lib/context-scope";

let activeQueryClient: QueryClient | null = null;

export function clearProtectedQueryCache(): void {
  if (!activeQueryClient) return;
  void activeQueryClient.cancelQueries();
  activeQueryClient.clear();
}

function ScopedQueryProvider({ children }: { children: React.ReactNode }) {
  const [queryClient] = React.useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 10_000,
            refetchOnWindowFocus: false,
            retry: 1,
          },
        },
      }),
  );

  useEffect(() => {
    activeQueryClient = queryClient;
    return () => {
      void queryClient.cancelQueries();
      queryClient.clear();
      if (activeQueryClient === queryClient) activeQueryClient = null;
    };
  }, [queryClient]);

  return (
    <QueryClientProvider client={queryClient}>
      {children}
    </QueryClientProvider>
  );
}

export function QueryProvider({ children }: { children: React.ReactNode }) {
  const { session, organization, authToken } = useWallet();
  const { networkId } = useNetwork();
  const scope = JSON.stringify([
    session?.publicKey ?? null,
    networkId,
    organization ?? null,
    authToken ? fingerprintContextScope(authToken) : null,
  ]);

  return <ScopedQueryProvider key={scope}>{children}</ScopedQueryProvider>;
}
