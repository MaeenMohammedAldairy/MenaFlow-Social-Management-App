import React, { useEffect, useState } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  MutationCache,
  QueryClient,
  QueryCache,
  QueryClientProvider,
  focusManager,
  useQuery,
} from "@tanstack/react-query";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { KeyboardProvider } from "react-native-keyboard-controller";
import { Pressable, StyleSheet, View } from "react-native";
import {
  SafeAreaProvider,
  useSafeAreaInsets,
} from "react-native-safe-area-context";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import {
  SetupProblemScreen,
  type SetupProblem,
} from "@/components/SetupProblemScreen";
import { describeError } from "@/lib/error-diagnostics";
import { AppFeedbackProvider } from "@/components/AppFeedback";
import {
  useFonts,
  Cairo_400Regular,
  Cairo_500Medium,
  Cairo_600SemiBold,
  Cairo_700Bold,
  Cairo_800ExtraBold,
  Cairo_900Black,
} from "@expo-google-fonts/cairo";
import { router, Stack, usePathname } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import {
  ClerkLoaded,
  ClerkProvider,
  useAuth,
  useClerk,
  useUser,
} from "@clerk/expo";
import { tokenCache } from "@clerk/expo/token-cache";
import {
  getGetSocialConnectionsQueryKey,
  getGetOnboardingStatusQueryKey,
  getOnboardingStatus,
  getOnboardingStatusQueryKey,
  listWorkspaces,
  setAuthTokenGetter,
  setBaseUrl,
  setWorkspaceIdGetter,
} from "@workspace/api-client-react";
import { PostHogProvider } from "posthog-react-native";
import { posthog } from "@/lib/posthog";
import { StudioProvider } from "@/context/StudioContext";
import {
  WorkspaceContext,
  type WorkspaceSummary,
} from "@/context/WorkspaceContext";
import { AppState, Platform, I18nManager } from "react-native";
import { isLocalAuthDisabled } from "@/constants/auth";
import { applyAppearanceMode, readAppearanceMode } from "@/lib/appearance";
import { signOutAndClearQueryCache } from "@/lib/sign-out";
import {
  installAlertRefresh,
  installAlertNavigation,
  installForegroundAlertBehaviour,
  registerDeviceForPush,
  unregisterDeviceForPush,
} from "@/lib/push-notifications";
import { installQueryFocusTracking } from "@/lib/query-focus";
import { onboardingRedirectTarget } from "@/lib/onboarding-guard";
import {
  postsSyncForAlertData,
  queryPrefixesForAlertData,
} from "@/lib/alert-invalidation";
import { requestPostsSync } from "@/lib/posts-sync-signal";
import { workspaceStorageNamespace } from "@/lib/studio-storage-key";
import { workspaceQueryEnabled } from "@/lib/workspace-queries";
import { CairoText as Text } from "@/components/CairoTypography";
import { useColors } from "@/hooks/useColors";
import { WebFocusRing } from "@/components/WebFocusRing";
import { installWebStyleSafety } from "@/lib/web-style-safety";
import { useNetworkStatus } from "@/hooks/useNetworkStatus";
import {
  markNetworkAvailable,
  markNetworkUnavailable,
} from "@/lib/network-status";
import {
  apiErrorNoticeMessage,
  apiErrorStatus,
  buildApiErrorNotice,
  resolveApiErrorNoticeOnSuccess,
  type ApiErrorNotice,
} from "@/lib/api-error-notice";

if (Platform.OS === "web" && typeof document !== "undefined") {
  // Safari throws when a style array reaches a DOM node; install the guard
  // before the first render so a library slip can never take the app down.
  installWebStyleSafety();
  document.documentElement.lang = "ar";
  document.documentElement.dir = "rtl";
}

// Prevent the splash screen from auto-hiding before asset loading is complete.
SplashScreen.preventAutoHideAsync();

let apiErrorListener:
  | ((
      updater:
        | ApiErrorNotice
        | null
        | ((current: ApiErrorNotice | null) => ApiErrorNotice | null),
    ) => void)
  | null = null;
let queryClient: QueryClient;

function reportApiError(
  error: unknown,
  options: {
    retry?: () => Promise<void>;
    queryKeyHash?: string;
    suppressServerError?: boolean;
  } = {},
): void {
  const notice = buildApiErrorNotice(error, options);
  if (notice) {
    apiErrorListener?.(notice);
    return;
  }
  if (apiErrorStatus(error) === null && error instanceof TypeError) {
    markNetworkUnavailable();
  }
}

function clearRecoveredServerNotice(): void {
  apiErrorListener?.((current) => resolveApiErrorNoticeOnSuccess(current));
}

function isWorkspaceSummary(value: unknown): value is WorkspaceSummary {
  if (!value || typeof value !== "object") return false;
  const workspace = value as Record<string, unknown>;
  return (
    typeof workspace.id === "string" &&
    typeof workspace.name === "string" &&
    typeof workspace.role === "string" &&
    // Optional: null/absent until the merchant completes the concise setup.
    (workspace.businessType === undefined ||
      workspace.businessType === null ||
      typeof workspace.businessType === "string") &&
    (workspace.country === undefined ||
      workspace.country === null ||
      typeof workspace.country === "string")
  );
}

queryClient = new QueryClient({
  queryCache: new QueryCache({
    onSuccess: () => {
      markNetworkAvailable();
      clearRecoveredServerNotice();
    },
    onError: (error, query) => {
      const meta = query.meta as
        | {
            suppressGlobalApiError?: boolean;
            suppressGlobalServerError?: boolean;
          }
        | undefined;
      // Screens that render their own contextual error state opt out of the
      // app-wide banner here. Without this, an optional background comparison
      // query could raise "حدث خطأ في الخادم" over a perfectly usable screen,
      // and a screen with an inline retry showed the same error twice.
      if (meta?.suppressGlobalApiError === true) {
        if (apiErrorStatus(error) === null && error instanceof TypeError) {
          markNetworkUnavailable();
        }
        return;
      }
      const suppressServerError = Boolean(meta?.suppressGlobalServerError);
      reportApiError(error, {
        queryKeyHash: query.queryHash,
        suppressServerError,
        retry: () =>
          queryClient.refetchQueries({
            queryKey: query.queryKey,
            exact: true,
          }),
      });
    },
  }),
  mutationCache: new MutationCache({
    onSuccess: () => {
      markNetworkAvailable();
      clearRecoveredServerNotice();
    },
    onError: (error, _variables, _context, mutation) => {
      const suppressServerError = Boolean(
        (mutation.meta as { suppressGlobalServerError?: boolean } | undefined)
          ?.suppressGlobalServerError,
      );
      reportApiError(error, { suppressServerError });
    },
  }),
  defaultOptions: {
    queries: {
      // Avoid refetching identical queries on every screen remount/navigation.
      staleTime: 30_000,
      // Never poll in the background across web tabs or backgrounded native apps.
      refetchIntervalInBackground: false,
      retry: (failureCount, error) => {
        const status = apiErrorStatus(error);
        if (status !== null && status >= 400 && status < 500) return false;
        // A deadline expiring means twenty seconds already went by; three of those
        // in a row is a minute of spinner before the merchant is told anything.
        if (error instanceof Error && error.name === "TimeoutError") {
          return failureCount < 1;
        }
        return failureCount < 2;
      },
    },
  },
});
queryClient.setQueryDefaults(getGetSocialConnectionsQueryKey(), {
  staleTime: 30_000,
});
queryClient.setQueryDefaults(getGetOnboardingStatusQueryKey(), {
  staleTime: 5 * 60_000,
  refetchOnWindowFocus: false,
});
// Configuration problems are captured instead of thrown: a throw at module
// scope is not caught by our ErrorBoundary, so the app used to die with a blank
// screen and no explanation. RootLayout renders a setup screen instead.
let configProblem: SetupProblem | null = null;
const configuredPublicDomain = process.env.EXPO_PUBLIC_DOMAIN?.trim();
const isPreviewBuild = process.env.EXPO_PUBLIC_APP_VARIANT === "preview";
if (!__DEV__ && !configuredPublicDomain) {
  configProblem = {
    title: "إعداد الاتصال بالخادم غير مكتمل",
    detail:
      "هذا البناء لا يعرف عنوان خادم MenaFlow، لذلك لا يستطيع التطبيق تحميل أي بيانات.",
    hints: ["EXPO_PUBLIC_DOMAIN — العنوان العام (HTTPS) لواجهة الـAPI"],
  };
}
const publicDomain = configuredPublicDomain || "localhost:5000";
if (publicDomain && !configProblem) {
  const hasProtocol = /^https?:\/\//i.test(publicDomain);
  try {
    const apiUrl = new URL(
      hasProtocol ? publicDomain : `https://${publicDomain}`,
    );
    if (
      !__DEV__ &&
      !isPreviewBuild &&
      (apiUrl.protocol !== "https:" ||
        ["localhost", "127.0.0.1", "[::1]"].includes(apiUrl.hostname))
    ) {
      configProblem = {
        title: "عنوان الخادم غير صالح لهذا البناء",
        detail:
          "بناء الإنتاج يحتاج عنوان API عامًا عبر HTTPS، والعنوان الحالي يشير إلى localhost أو إلى بروتوكول غير مشفّر.",
        hints: [
          "EXPO_PUBLIC_DOMAIN — يجب أن يبدأ بـ https:// ويشير إلى نطاق عام",
        ],
      };
    }

    if (
      !hasProtocol &&
      (apiUrl.hostname === "localhost" ||
        apiUrl.hostname === "127.0.0.1" ||
        apiUrl.hostname === "[::1]")
    ) {
      apiUrl.protocol = "http:";
    }
    if (!configProblem) setBaseUrl(apiUrl.origin);
  } catch {
    configProblem = {
      title: "تعذّر قراءة عنوان الخادم",
      detail:
        "قيمة EXPO_PUBLIC_DOMAIN ليست عنوانًا صالحًا، لذلك لا يمكن بناء روابط الـAPI.",
      hints: ["EXPO_PUBLIC_DOMAIN — مثال: https://api.example.com"],
    };
  }
}

const clerkPublishableKey = process.env.EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY ?? "";
const clerkProxyUrl = process.env.EXPO_PUBLIC_CLERK_PROXY_URL || undefined;

function AppNavigator({ isSignedIn }: { isSignedIn: boolean }) {
  return (
    <Stack screenOptions={{ headerBackTitle: "رجوع" }}>
      <Stack.Protected guard={!isSignedIn} redirectTo="/">
        <Stack.Screen name="(auth)" options={{ headerShown: false }} />
      </Stack.Protected>
      <Stack.Protected guard={isSignedIn} redirectTo="/(auth)/sign-in">
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        <Stack.Screen name="product-catalog" options={{ headerShown: false }} />
        <Stack.Screen name="product-review" options={{ headerShown: false }} />
        <Stack.Screen name="activities" options={{ headerShown: false }} />
        <Stack.Screen name="setup" options={{ headerShown: false }} />
        <Stack.Screen
          name="connect-accounts"
          options={{ headerShown: false }}
        />
        <Stack.Screen name="whatsapp-setup" options={{ headerShown: false }} />
        <Stack.Screen
          name="publishing-settings"
          options={{ headerShown: false }}
        />
        <Stack.Screen
          name="inbox/reply-settings"
          options={{ headerShown: false }}
        />
        <Stack.Screen name="inbox/whatsapp" options={{ headerShown: false }} />
        <Stack.Screen
          name="inbox/[conversationId]"
          options={{ headerShown: false }}
        />
        <Stack.Screen
          name="compose"
          options={{ headerShown: false, presentation: "modal" }}
        />
        <Stack.Screen name="account/profile" options={{ headerShown: false }} />
        <Stack.Screen
          name="account/[platform]"
          options={{ headerShown: false }}
        />
        <Stack.Screen name="product/[id]" options={{ headerShown: false }} />
        <Stack.Screen name="product/new" options={{ headerShown: false }} />
        <Stack.Screen name="post/[id]" options={{ headerShown: false }} />
        <Stack.Screen name="oauth/meta" options={{ headerShown: false }} />
      </Stack.Protected>
      <Stack.Screen name="index" options={{ headerShown: false }} />
      <Stack.Screen name="sso-callback" options={{ headerShown: false }} />
      {/* Outside both guards on purpose: the legal pages must open signed out
          (landing page, sign-up consent row) *and* signed in (Settings →
          "الدعم والأمان"). While they lived under `(auth)` — which is wrapped
          in `guard={!isSignedIn}` — every Settings link was redirected to the
          dashboard, so a merchant could not read the policy they had accepted
          or the deletion instructions at the one moment they needed them. */}
      <Stack.Screen name="legal/privacy" options={{ headerShown: false }} />
      <Stack.Screen name="legal/terms" options={{ headerShown: false }} />
      <Stack.Screen
        name="legal/data-deletion"
        options={{ headerShown: false }}
      />
    </Stack>
  );
}

function AuthenticatedAppNavigator() {
  const { getToken, isSignedIn, userId } = useAuth();
  const { signOut } = useClerk();
  const { user } = useUser();
  const getTokenRef = React.useRef(getToken);
  const [authTokenGetterReady, setAuthTokenGetterReady] = useState(false);
  getTokenRef.current = getToken;

  // PostHog identity: the Clerk user id is the stable distinct id; email and
  // name travel as person properties only. Identify when a user is known and
  // reset when the session ends (sign-out from any path, including a rejected
  // session) so the next user starts from a clean anonymous identity.
  const identifiedUserIdRef = React.useRef<string | null>(null);
  const personEmail = user?.primaryEmailAddress?.emailAddress;
  const personName = user?.fullName;
  useEffect(() => {
    if (!posthog) return;
    if (userId) {
      const properties: Record<string, string> = {};
      if (personEmail) properties.email = personEmail;
      if (personName) properties.name = personName;
      posthog.identify(userId, properties);
      identifiedUserIdRef.current = userId;
    } else if (identifiedUserIdRef.current) {
      posthog.reset();
      identifiedUserIdRef.current = null;
    }
  }, [userId, personEmail, personName]);

  useEffect(() => {
    setAuthTokenGetter(() => getTokenRef.current());
    setAuthTokenGetterReady(true);
    return () => setAuthTokenGetter(null);
  }, []);

  return (
    <SessionAppNavigator
      isSignedIn={Boolean(isSignedIn)}
      userId={userId ?? null}
      storageUserKey={userId ?? null}
      authReady={authTokenGetterReady}
      signOut={signOut}
      enableClerkFeatures
    />
  );
}

function LocalAppNavigator() {
  useEffect(() => {
    setAuthTokenGetter(null);
  }, []);

  return (
    <SessionAppNavigator
      isSignedIn
      userId={null}
      storageUserKey="local"
      authReady
      signOut={async () => {}}
      enableClerkFeatures={false}
    />
  );
}

function SessionAppNavigator({
  isSignedIn,
  userId,
  storageUserKey,
  authReady,
  signOut,
  enableClerkFeatures,
}: {
  isSignedIn: boolean;
  userId: string | null;
  storageUserKey: string | null;
  authReady: boolean;
  signOut: () => Promise<void>;
  enableClerkFeatures: boolean;
}) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const pathname = usePathname();
  const [apiErrorNotice, setApiErrorNotice] = useState<ApiErrorNotice | null>(
    null,
  );
  const [workspaceSelection, setWorkspaceSelection] = useState<{
    userId: string;
    workspaceId: string | null;
  } | null>(null);
  const activeWorkspaceId =
    workspaceSelection && workspaceSelection.userId === storageUserKey
      ? workspaceSelection.workspaceId
      : null;
  const activeWorkspaceIdRef = React.useRef<string | null>(null);
  activeWorkspaceIdRef.current = activeWorkspaceId;
  const offline = useNetworkStatus();
  React.useEffect(() => {
    if (offline) return;
    void queryClient.refetchQueries({ type: "active" });
  }, [offline]);

  const workspaceListQuery = useQuery({
    queryKey: ["workspace-list", storageUserKey ?? null],
    // Through the generated client so a refusal arrives as an `ApiError`: the
    // cache-level `reportApiError` raises the session banner on 401 and the
    // retryable notice on 5xx, which a bare `Error("WORKSPACE_LIST_LOAD_FAILED")`
    // never did. The filter stays: the client types the payload but does not
    // validate it, and a malformed entry must not become the active workspace.
    queryFn: async (): Promise<WorkspaceSummary[]> =>
      (await listWorkspaces()).workspaces.filter(isWorkspaceSummary),
    enabled: Boolean(isSignedIn && storageUserKey && authReady),
    retry: false,
  });

  const onboarding = useQuery({
    queryKey: getOnboardingStatusQueryKey(userId),
    queryFn: () => getOnboardingStatus(),
    enabled: Boolean(enableClerkFeatures && isSignedIn && userId && authReady),
    retry: false,
  });

  useEffect(() => {
    if (!storageUserKey || !onboarding.data) return;
    void queryClient.invalidateQueries({
      queryKey: ["workspace-list", storageUserKey],
    });
  }, [onboarding.data, storageUserKey]);

  useEffect(() => {
    let active = true;
    if (!storageUserKey) {
      setWorkspaceSelection(null);
      return () => {
        active = false;
      };
    }

    setWorkspaceSelection(null);
    void AsyncStorage.getItem(`menaflow.active-workspace:${storageUserKey}`)
      .then((workspaceId) => {
        if (active) {
          setWorkspaceSelection({ userId: storageUserKey, workspaceId });
        }
      })
      .catch((error) => {
        console.error("Unable to load active workspace:", error);
        if (active) {
          setWorkspaceSelection({ userId: storageUserKey, workspaceId: null });
        }
      });
    return () => {
      active = false;
    };
  }, [storageUserKey]);

  useEffect(() => {
    if (
      !storageUserKey ||
      workspaceSelection?.userId !== storageUserKey ||
      !workspaceListQuery.data
    ) {
      return;
    }
    if (workspaceListQuery.data.length === 0) {
      if (workspaceSelection.workspaceId !== null) {
        setWorkspaceSelection({ userId: storageUserKey, workspaceId: null });
        void AsyncStorage.removeItem(
          `menaflow.active-workspace:${storageUserKey}`,
        ).catch((error) => {
          console.error("Unable to clear active workspace:", error);
        });
      }
      return;
    }
    const savedWorkspaceExists = workspaceListQuery.data.some(
      (workspace) => workspace.id === workspaceSelection.workspaceId,
    );
    if (savedWorkspaceExists) return;

    const firstWorkspaceId = workspaceListQuery.data[0]?.id ?? null;
    if (workspaceSelection.workspaceId === firstWorkspaceId) return;
    setWorkspaceSelection({
      userId: storageUserKey,
      workspaceId: firstWorkspaceId,
    });
    if (firstWorkspaceId) {
      void AsyncStorage.setItem(
        `menaflow.active-workspace:${storageUserKey}`,
        firstWorkspaceId,
      ).catch((error) => {
        console.error("Unable to save active workspace:", error);
      });
    }
  }, [storageUserKey, workspaceSelection, workspaceListQuery.data]);

  // The single answer to "may a workspace-scoped request go out yet", shared by
  // every screen through the context rather than re-derived per query.
  const workspaceScopeReady = workspaceQueryEnabled({
    isLocalAuthDisabled,
    activeWorkspaceId,
    selectionApplied:
      Boolean(storageUserKey) && workspaceSelection?.userId === storageUserKey,
    workspaceListSettled: workspaceListQuery.isFetched,
    workspaceListFailed: workspaceListQuery.isError,
  });

  const previousWorkspaceIdRef = React.useRef<string | null>(null);
  useEffect(() => {
    const previousWorkspaceId = previousWorkspaceIdRef.current;
    if (previousWorkspaceId === activeWorkspaceId) return;
    previousWorkspaceIdRef.current = activeWorkspaceId;
    if (previousWorkspaceId) {
      queryClient.clear();
    } else if (activeWorkspaceId) {
      void queryClient.invalidateQueries();
    }
  }, [activeWorkspaceId]);

  const selectWorkspace = async (workspaceId: string): Promise<void> => {
    if (
      !storageUserKey ||
      !workspaceListQuery.data?.some(
        (workspace) => workspace.id === workspaceId,
      )
    ) {
      return;
    }
    await AsyncStorage.setItem(
      `menaflow.active-workspace:${storageUserKey}`,
      workspaceId,
    );
    queryClient.clear();
    setWorkspaceSelection({ userId: storageUserKey, workspaceId });
  };

  // expo-router does not emit screen views on its own, so record each route change.
  useEffect(() => {
    if (!pathname) return;
    posthog?.screen(pathname);
  }, [pathname]);

  useEffect(() => {
    if (!enableClerkFeatures || !isSignedIn || !onboarding.data) return;
    if (pathname === "/sso-callback" || pathname === "/oauth/meta") return;

    // The funnel rules live in one tested pure function rather than inline:
    // the "أكمل لاحقًا" skip button navigates to the dashboard, and while the
    // dashboard was absent from the social-setup allowlist the guard bounced
    // every tap straight back, which read as a dead button.
    const redirect = onboardingRedirectTarget(pathname, onboarding.data);
    if (redirect) router.replace(redirect);
  }, [enableClerkFeatures, isSignedIn, onboarding.data, pathname]);

  useEffect(() => {
    setWorkspaceIdGetter(() => activeWorkspaceIdRef.current);
    return () => setWorkspaceIdGetter(null);
  }, []);

  // React Query decides whether an interval timer may fire, and whether to refetch
  // on return, by asking its focus manager — which on React Native reports
  // "focused" permanently because it falls back to a `document` that does not
  // exist here. Left alone that means polls keep running in the background and the
  // thirteen `refetchOnWindowFocus: true` declarations never fire. Wiring the host
  // app state in is what makes the long polling periods in `lib/poll-intervals.ts`
  // safe: timers pause when the merchant is not looking, and everything mounted
  // refreshes the moment they come back.
  //
  // Web is excluded because there the manager's own `visibilitychange` listener is
  // correct, and replacing it would be a regression.
  useEffect(() => {
    if (Platform.OS === "web") return;
    installQueryFocusTracking({
      setEventListener: (setup) => focusManager.setEventListener(setup),
      subscribeToHost: (listener) => {
        const subscription = AppState.addEventListener("change", listener);
        return () => subscription.remove();
      },
      getCurrentStatus: () => AppState.currentState,
    });
  }, []);

  // Alerts must display and navigate even while the app is already open, and a
  // tap that cold-starts it is read from the stored last response, so both are
  // installed once for the whole app rather than per screen. Invalidation is
  // installed alongside them because an alert that shows a banner over a stale
  // list has told the merchant something the screen then contradicts.
  useEffect(() => {
    installForegroundAlertBehaviour();
    const unsubscribeNavigation = installAlertNavigation();
    const unsubscribeInvalidation = installAlertRefresh((data) => {
      for (const prefix of queryPrefixesForAlertData(data)) {
        void queryClient.invalidateQueries({ queryKey: [...prefix] });
      }
      // The post list is not a query, so invalidation cannot reach it — and a
      // publish-failure alert is precisely the event the dashboard hero and the
      // header bell are computed from.
      if (postsSyncForAlertData(data)) requestPostsSync();
    });
    return () => {
      unsubscribeNavigation();
      unsubscribeInvalidation();
    };
  }, []);

  // Registers this device once per sign-in. Deliberately best-effort:
  // `registerDeviceForPush` never throws, because push is an enhancement and a
  // device that cannot receive notifications must still sign in normally.
  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    void registerDeviceForPush().then((outcome) => {
      if (cancelled) return;
      if (outcome.status === "registered") {
        console.log("Push notifications registered for this device");
      } else if (outcome.status === "failed") {
        // Offline at launch is the common cause; the next cold start retries.
        console.error("Push registration failed:", outcome.reason);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [userId]);

  useEffect(() => {
    apiErrorListener = setApiErrorNotice;
    return () => {
      apiErrorListener = null;
    };
  }, []);

  const reauthenticate = async () => {
    try {
      await signOutAndClearQueryCache(
        queryClient,
        signOut,
        unregisterDeviceForPush,
      );
      router.replace("/(auth)/sign-in");
    } catch (error) {
      console.error("Unable to end the rejected session:", error);
      setApiErrorNotice((current) =>
        current?.kind === "unauthorized"
          ? { ...current, signOutFailed: true }
          : current,
      );
    }
  };

  if (!authReady) return null;

  return (
    <WorkspaceContext.Provider
      value={{
        workspaces: workspaceListQuery.data ?? [],
        activeWorkspaceId,
        isLoading: workspaceListQuery.isLoading,
        isError: workspaceListQuery.isError,
        scopeReady: workspaceScopeReady,
        selectWorkspace,
      }}
    >
      <StudioProvider
        key={storageUserKey ?? "signed-out"}
        storageNamespace={
          // Scoped by workspace as well as by user: the cached page of posts and
          // the auto-publish settings belong to one workspace, and the switcher in
          // settings is reachable, so a user-scoped key showed the previous
          // workspace's posts until a manual pull-to-refresh. Null while the
          // active workspace is still being resolved (except in local-auth mode
          // when no workspace list exists yet, which uses `"local"`).
          enableClerkFeatures
            ? workspaceStorageNamespace(userId, activeWorkspaceId)
            : activeWorkspaceId
              ? workspaceStorageNamespace("local", activeWorkspaceId)
              : "local"
        }
      >
        <AppFeedbackProvider>
          <View style={styles.navigator}>
            <AppNavigator isSignedIn={isSignedIn} />
            {apiErrorNotice ? (
              <View
                accessibilityRole="alert"
                accessibilityLiveRegion="assertive"
                style={[
                  styles.apiErrorNotice,
                  {
                    top: insets.top + 12,
                    backgroundColor: colors.card,
                    borderColor: colors.border,
                    shadowColor: colors.shadow,
                  },
                ]}
              >
                <Text
                  style={[styles.apiErrorText, { color: colors.foreground }]}
                >
                  {apiErrorNoticeMessage(apiErrorNotice)}
                </Text>
                <View style={styles.apiErrorActions}>
                  {apiErrorNotice.kind === "unauthorized" ? (
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => void reauthenticate()}
                      style={[
                        styles.apiErrorButton,
                        { backgroundColor: colors.primary },
                      ]}
                    >
                      <Text
                        style={[
                          styles.apiErrorButtonText,
                          { color: colors.primaryForeground },
                        ]}
                      >
                        تسجيل الدخول مجددًا
                      </Text>
                    </Pressable>
                  ) : null}
                  {apiErrorNotice.retry ? (
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => {
                        const retry = apiErrorNotice.retry;
                        setApiErrorNotice(null);
                        if (retry) void retry();
                      }}
                      style={[
                        styles.apiErrorButton,
                        { backgroundColor: colors.primary },
                      ]}
                    >
                      <Text
                        style={[
                          styles.apiErrorButtonText,
                          { color: colors.primaryForeground },
                        ]}
                      >
                        إعادة المحاولة
                      </Text>
                    </Pressable>
                  ) : null}
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="إغلاق رسالة الخطأ"
                    onPress={() => setApiErrorNotice(null)}
                    style={styles.apiErrorDismiss}
                  >
                    <Text style={{ color: colors.mutedForeground }}>إغلاق</Text>
                  </Pressable>
                </View>
              </View>
            ) : null}
          </View>
        </AppFeedbackProvider>
      </StudioProvider>
    </WorkspaceContext.Provider>
  );
}

export default function RootLayout() {
  const [fontsLoaded, fontError] = useFonts({
    Cairo_400Regular,
    Cairo_500Medium,
    Cairo_600SemiBold,
    Cairo_700Bold,
    Cairo_800ExtraBold,
    Cairo_900Black,
  });

  useEffect(() => {
    if (fontsLoaded || fontError) {
      SplashScreen.hideAsync();
    }
  }, [fontsLoaded, fontError]);

  useEffect(() => {
    if (Platform.OS === "web") return;
    if (!I18nManager.isRTL) {
      I18nManager.allowRTL(true);
      I18nManager.forceRTL(true);
    }
  }, []);

  useEffect(() => {
    let active = true;
    readAppearanceMode()
      .then((mode) => {
        if (active) {
          applyAppearanceMode(mode);
        }
      })
      .catch((error) => {
        console.error("Unable to load appearance preference:", error);
      });
    return () => {
      active = false;
    };
  }, []);

  if (!fontsLoaded && !fontError) return null;

  const activeProblem: SetupProblem | null =
    configProblem ??
    (!isLocalAuthDisabled && !clerkPublishableKey
      ? {
          title: "إعداد المصادقة غير مكتمل",
          detail:
            "لا يستطيع التطبيق عرض شاشة الدخول لأن مفتاح Clerk العام غير موجود في بيئة هذا البناء.",
          hints: [
            "EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY — المفتاح العام من لوحة Clerk",
          ],
        }
      : null);

  if (activeProblem) {
    return (
      <SafeAreaProvider>
        <SetupProblemScreen problem={activeProblem} />
      </SafeAreaProvider>
    );
  }

  const appTree = (
    <SafeAreaProvider>
      <ErrorBoundary
        onError={(error, stackTrace) => {
          const { code } = describeError(error);
          console.error(`[MenaFlow] render error ${code}`, error, stackTrace);
        }}
      >
        <QueryClientProvider client={queryClient}>
          <GestureHandlerRootView style={{ flex: 1, direction: "rtl" }}>
            <WebFocusRing />
            <KeyboardProvider>
              {isLocalAuthDisabled ? (
                <LocalAppNavigator />
              ) : (
                <ClerkProvider
                  publishableKey={clerkPublishableKey}
                  tokenCache={tokenCache}
                  proxyUrl={clerkProxyUrl}
                >
                  <ClerkLoaded>
                    <AuthenticatedAppNavigator />
                  </ClerkLoaded>
                </ClerkProvider>
              )}
            </KeyboardProvider>
          </GestureHandlerRootView>
        </QueryClientProvider>
      </ErrorBoundary>
    </SafeAreaProvider>
  );

  return posthog ? (
    <PostHogProvider client={posthog}>{appTree}</PostHogProvider>
  ) : (
    appTree
  );
}

const styles = StyleSheet.create({
  navigator: { flex: 1 },
  apiErrorNotice: {
    position: "absolute",
    left: 12,
    right: 12,
    zIndex: 1000,
    borderWidth: 1,
    borderRadius: 16,
    padding: 14,
    gap: 12,
    elevation: 8,
    shadowOpacity: 0.16,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
  },
  apiErrorText: {
    fontSize: 14,
    lineHeight: 21,
    textAlign: "right",
  },
  apiErrorActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    flexWrap: "wrap",
  },
  apiErrorButton: {
    minHeight: 44,
    borderRadius: 11,
    paddingHorizontal: 14,
    alignItems: "center",
    justifyContent: "center",
  },
  apiErrorButtonText: {
    fontSize: 14,
    fontWeight: "700",
  },
  apiErrorDismiss: {
    minHeight: 44,
    paddingHorizontal: 12,
    justifyContent: "center",
  },
});
