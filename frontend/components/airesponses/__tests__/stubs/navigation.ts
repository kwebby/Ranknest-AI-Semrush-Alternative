// next/navigation for the page tests. The address is window.location (AI Visibility's pageRunner makes
// it), and router.push and replace change it, as Next does.
import { useMemo, useSyncExternalStore } from "react";
import { address, go, onAddress } from "@/components/aivis/__tests__/pageRunner";

export const usePathname = (): string => useSyncExternalStore(onAddress, () => address().pathname, () => address().pathname);
export function useSearchParams(): URLSearchParams {
  const search = useSyncExternalStore(onAddress, () => address().search, () => address().search);
  return useMemo(() => new URLSearchParams(search), [search]);
}
const router = { push: go, replace: go, prefetch: () => {}, refresh: () => {}, back: () => {}, forward: () => {} };
export const useRouter = () => router;
