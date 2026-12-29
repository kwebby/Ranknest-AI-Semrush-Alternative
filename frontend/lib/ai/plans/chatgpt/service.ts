/**
 * `chatgptPlanService`: signing in to and out of the ChatGPT plan, for the routes under
 * app/api/ai/plans/chatgpt and lib/ai/plans `planStatuses()`. Every call goes to the server's one
 * instance (runtime.ts).
 *
 *   status()             ChatGptPlanStatus (+ `code` after a failed sign-in, `memoryOnly` when this
 *                        computer cannot encrypt the sign-in). Cheap: the UI polls it while signing in.
 *   startSignIn(method)  "browser" | "device" → the status with `pending` ({method, url, userCode?,
 *                        expiresAt?}); the UI opens `pending.url`. Replaces a pending sign-in.
 *                        Throws PlanError ("port-busy" → offer the code instead).
 *   cancelSignIn()       stops a pending sign-in → the status
 *   signOut()            revokes at OpenAI (best effort) and always forgets the sign-in → { revoked }
 *
 * Nothing returned carries a token. Server-only.
 */

import { chatgptRuntime } from "./runtime";
import type { ChatGptPlanStatusView, SignInMethod } from "./planService";

export type { ChatGptPlanStatusView, SignInMethod } from "./planService";

export interface ChatGptPlanService {
  status(): Promise<ChatGptPlanStatusView>;
  startSignIn(method: SignInMethod): Promise<ChatGptPlanStatusView>;
  cancelSignIn(): Promise<ChatGptPlanStatusView>;
  signOut(): Promise<{ revoked: boolean }>;
}

export const chatgptPlanService: ChatGptPlanService = {
  status: () => chatgptRuntime().service.status(),
  startSignIn: (method) => chatgptRuntime().service.startSignIn(method),
  cancelSignIn: () => chatgptRuntime().service.cancelSignIn(),
  signOut: () => chatgptRuntime().service.signOut(),
};
