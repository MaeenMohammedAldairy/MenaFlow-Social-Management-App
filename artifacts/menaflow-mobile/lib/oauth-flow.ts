export type OAuthStrategyName = "oauth_google" | "oauth_facebook";

export interface SignUpStateSnapshot {
  id?: string | null;
  status?: string | null;
  missingFields?: readonly string[];
  unverifiedFields?: readonly string[];
  emailAddress?: string | null;
  username?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  verifications?: {
    externalAccount?: { status?: string | null } | null;
    emailAddress?: { status?: string | null } | null;
  } | null;
}

export function suggestUsernameFromProfile(input: {
  username?: string | null;
  emailAddress?: string | null;
  firstName?: string | null;
  lastName?: string | null;
}): string {
  const existing = input.username?.trim();
  if (existing) return existing;

  const sanitize = (raw: string): string =>
    raw
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "_")
      .replace(/_+/g, "_")
      .replace(/-+/g, "-")
      .replace(/^[_-]+|[_-]+$/g, "")
      .slice(0, 32);

  const emailLocal = input.emailAddress?.split("@")[0] ?? "";
  let candidate = sanitize(emailLocal);

  if (!candidate) {
    candidate = sanitize(`${input.firstName ?? ""}_${input.lastName ?? ""}`);
  }

  if (!candidate) return "";
  if (candidate.length < 4) {
    candidate = `${candidate}_user`.slice(0, 32);
  }
  return candidate;
}

export function isOAuthSignUpMissingRequirements(
  signUp: SignUpStateSnapshot | null | undefined,
): boolean {
  if (!signUp?.id || signUp.status !== "missing_requirements") return false;
  if ((signUp.missingFields?.length ?? 0) === 0) return false;

  const externalVerified =
    signUp.verifications?.externalAccount?.status === "verified";
  const emailAlreadyVerified =
    signUp.verifications?.emailAddress?.status === "verified" &&
    Boolean(signUp.emailAddress) &&
    !(signUp.unverifiedFields ?? []).includes("email_address");

  return externalVerified || emailAlreadyVerified;
}

export interface NativeSsoResultLike {
  createdSessionId?: string | null;
  setActive?: ((params: { session: string }) => Promise<unknown>) | undefined;
  authSessionResult?: { type?: string | null; url?: string | null } | null;
  signIn?: {
    status?: string | null;
    createdSessionId?: string | null;
  } | null;
  signUp?: {
    status?: string | null;
    createdSessionId?: string | null;
    missingFields?: readonly string[];
  } | null;
}

export type NativeSsoOutcome =
  | { kind: "activated" }
  | { kind: "cancelled" }
  | { kind: "not_ready" }
  | { kind: "needs_sign_up_completion" }
  | { kind: "needs_second_factor" }
  | { kind: "needs_new_password" }
  | { kind: "incomplete" };

export async function resolveNativeSsoOutcome(
  result: NativeSsoResultLike,
  callbacks: {
    navigateToApp: () => void;
    navigateToSignUp: () => void;
    navigateToSignIn?: () => void;
  },
): Promise<NativeSsoOutcome> {
  const sessionId =
    result.createdSessionId ??
    result.signUp?.createdSessionId ??
    result.signIn?.createdSessionId ??
    null;

  if (sessionId && result.setActive) {
    await result.setActive({ session: sessionId });
    callbacks.navigateToApp();
    return { kind: "activated" };
  }

  if (!result.authSessionResult) {
    return { kind: "not_ready" };
  }

  const sessionType = result.authSessionResult.type;
  if (sessionType === "cancel" || sessionType === "dismiss") {
    return { kind: "cancelled" };
  }

  if (sessionType !== "success") {
    return { kind: "incomplete" };
  }

  if (result.signUp?.status === "missing_requirements") {
    callbacks.navigateToSignUp();
    return { kind: "needs_sign_up_completion" };
  }

  if (
    result.signIn?.status === "needs_second_factor" ||
    result.signIn?.status === "needs_client_trust"
  ) {
    callbacks.navigateToSignIn?.();
    return { kind: "needs_second_factor" };
  }

  if (result.signIn?.status === "needs_new_password") {
    callbacks.navigateToSignIn?.();
    return { kind: "needs_new_password" };
  }

  return { kind: "incomplete" };
}

export type FinalizeNavigateArg = {
  decorateUrl?: (url: string) => string;
};

export interface WebCallbackSignInLike {
  status: string | null;
  isTransferable: boolean;
  protectCheck?: unknown;
  supportedFirstFactors?: ReadonlyArray<{ strategy: string }>;
  existingSession?: { sessionId: string } | undefined;
  create: (params: { transfer: boolean }) => Promise<{ error: unknown }>;
  finalize: (params?: {
    navigate?: (args: FinalizeNavigateArg) => void | Promise<void>;
  }) => Promise<{ error: unknown }>;
}

export interface WebCallbackSignUpLike extends SignUpStateSnapshot {
  isTransferable: boolean;
  protectCheck?: unknown;
  existingSession?: { sessionId: string } | undefined;
  create: (params: {
    transfer: boolean;
    legalAccepted?: boolean;
  }) => Promise<{ error: unknown }>;
  finalize: (params?: {
    navigate?: (args: FinalizeNavigateArg) => void | Promise<void>;
  }) => Promise<{ error: unknown }>;
}

export interface WebCallbackClerkLike {
  __internal_resolvePendingProtectCheck?: (
    flow?: "signIn" | "signUp",
  ) => Promise<unknown>;
  setActive: (params: {
    session: string;
    navigate?: (args: FinalizeNavigateArg) => void | Promise<void>;
  }) => Promise<unknown>;
}

export type WebSsoCallbackOutcome =
  | { kind: "already_signed_in" }
  | { kind: "finalized_sign_in" }
  | { kind: "finalized_sign_up" }
  | { kind: "activated_existing_session" }
  | { kind: "redirect_sign_in" }
  | { kind: "redirect_sign_up" }
  | { kind: "no_active_flow" }
  | { kind: "error"; error: unknown };

export async function completeWebSsoCallback(params: {
  clerk: WebCallbackClerkLike;
  isSignedIn: boolean;
  signIn: WebCallbackSignInLike;
  signUp: WebCallbackSignUpLike;
  search: string;
  navigateToApp: () => void;
  navigateToSignIn: () => void;
  navigateToSignUp: () => void;
  navigateExternalUrl: (url: string) => void;
}): Promise<WebSsoCallbackOutcome> {
  const {
    clerk,
    isSignedIn,
    signIn,
    signUp,
    search,
    navigateToApp,
    navigateToSignIn,
    navigateToSignUp,
    navigateExternalUrl,
  } = params;

  if (isSignedIn) {
    navigateToApp();
    return { kind: "already_signed_in" };
  }

  const searchParams = new URLSearchParams(search);
  const intent = searchParams.get("intent");
  const flow =
    intent === "signIn" || intent === "signUp" ? intent : undefined;

  try {
    await clerk.__internal_resolvePendingProtectCheck?.(flow);
  } catch {
    const targetSignUp = flow
      ? flow === "signUp"
      : !signIn.protectCheck && Boolean(signUp.protectCheck);
    if (targetSignUp) {
      navigateToSignUp();
      return { kind: "redirect_sign_up" };
    }
    navigateToSignIn();
    return { kind: "redirect_sign_in" };
  }

  const handleDecoratedAppNavigation = ({ decorateUrl }: FinalizeNavigateArg) => {
    const destination = decorateUrl ? decorateUrl("/") : "/";
    if (
      destination.startsWith("https://") ||
      destination.startsWith("http://")
    ) {
      navigateExternalUrl(destination);
      return;
    }
    navigateToApp();
  };

  if (signIn.status === "complete") {
    const { error } = await signIn.finalize({
      navigate: handleDecoratedAppNavigation,
    });
    if (error) return { kind: "error", error };
    return { kind: "finalized_sign_in" };
  }

  if (signUp.isTransferable) {
    const created = await signIn.create({ transfer: true });
    if (created.error) return { kind: "error", error: created.error };
    if (signIn.status === "complete") {
      const finalized = await signIn.finalize({
        navigate: handleDecoratedAppNavigation,
      });
      if (finalized.error) return { kind: "error", error: finalized.error };
      return { kind: "finalized_sign_in" };
    }
    navigateToSignIn();
    return { kind: "redirect_sign_in" };
  }

  if (
    signIn.status === "needs_first_factor" &&
    signIn.supportedFirstFactors &&
    signIn.supportedFirstFactors.length > 0 &&
    !signIn.supportedFirstFactors.every((f) => f.strategy === "enterprise_sso")
  ) {
    navigateToSignIn();
    return { kind: "redirect_sign_in" };
  }

  if (signIn.isTransferable) {
    const created = await signUp.create({ transfer: true });
    if (created.error) return { kind: "error", error: created.error };
    if (signUp.status === "complete") {
      const finalized = await signUp.finalize({
        navigate: handleDecoratedAppNavigation,
      });
      if (finalized.error) return { kind: "error", error: finalized.error };
      return { kind: "finalized_sign_up" };
    }
    navigateToSignUp();
    return { kind: "redirect_sign_up" };
  }

  if (signUp.status === "complete") {
    const { error } = await signUp.finalize({
      navigate: handleDecoratedAppNavigation,
    });
    if (error) return { kind: "error", error };
    return { kind: "finalized_sign_up" };
  }

  if (isOAuthSignUpMissingRequirements(signUp)) {
    navigateToSignUp();
    return { kind: "redirect_sign_up" };
  }

  if (
    signIn.status === "needs_second_factor" ||
    signIn.status === "needs_client_trust" ||
    signIn.status === "needs_new_password"
  ) {
    navigateToSignIn();
    return { kind: "redirect_sign_in" };
  }

  const existingSessionId =
    signIn.existingSession?.sessionId ?? signUp.existingSession?.sessionId;
  if (existingSessionId) {
    await clerk.setActive({
      session: existingSessionId,
      navigate: handleDecoratedAppNavigation,
    });
    return { kind: "activated_existing_session" };
  }

  const oauthError = searchParams.get("error");
  if (oauthError) {
    return { kind: "error", error: { code: oauthError } };
  }

  navigateToSignIn();
  return { kind: "no_active_flow" };
}
