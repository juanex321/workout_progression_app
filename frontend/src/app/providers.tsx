"use client";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { startOfflineSync } from "@/lib/offline";

// Silently pings /api/health every 4 minutes to keep Neon compute from auto-suspending.
// This prevents mid-session connection drops when the user rests between sets.
function KeepAlive() {
  useQuery({
    queryKey: ["keep-alive"],
    queryFn: () => fetch("/api/health").then((r) => r.json()),
    refetchInterval: 4 * 60 * 1000,
    refetchIntervalInBackground: false,
    staleTime: Infinity,
    retry: 0,
  });
  return null;
}

// Keeps the app shell on the phone so it opens with no signal (public/sw.js).
// Production only: in development it would serve stale builds.
function ServiceWorker() {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production" || !("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register("/sw.js").catch(() => {
      // Not fatal: the app still works online, and logged data is safe either way.
    });
  }, []);
  return null;
}

export function Providers({ children }: { children: React.ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            retry: 5,
            retryDelay: (attempt) => Math.min(2000 * 2 ** attempt, 15000),
            refetchOnWindowFocus: false,
          },
          mutations: {
            retry: 3,
            retryDelay: (attempt) => Math.min(2000 * 2 ** attempt, 10000),
          },
        },
      })
  );

  useEffect(() => startOfflineSync(queryClient), [queryClient]);

  return (
    <QueryClientProvider client={queryClient}>
      <ServiceWorker />
      <KeepAlive />
      {children}
    </QueryClientProvider>
  );
}
