import PostHog from "posthog-react-native";
import Constants from "expo-constants";

// Read the project token optionally from app.config.js extras and never construct
// PostHog with a placeholder token when POSTHOG_PROJECT_TOKEN is unset.
const rawProjectToken = Constants.expoConfig?.extra?.posthogProjectToken as
  | string
  | undefined;
const token = rawProjectToken?.trim() || undefined;
const rawHost = Constants.expoConfig?.extra?.posthogHost as string | undefined;
const host = rawHost?.trim() || "https://us.i.posthog.com";

if (!token && __DEV__) {
  console.error(
    "POSTHOG_PROJECT_TOKEN variable required by PostHog is missing or un-configured, this causes events to be silently missed. This error stops appearing once POSTHOG_PROJECT_TOKEN is configured",
  );
}

/**
 * PostHog client for the app. `null` when POSTHOG_PROJECT_TOKEN is unset, so call
 * sites use `posthog?.capture(...)`.
 *
 * @see https://posthog.com/docs/libraries/react-native
 */
export const posthog: PostHog | null = token
  ? new PostHog(token, {
      host,
      captureAppLifecycleEvents: true,
      // Native log capture: only lines emitted via `posthog.logger` are exported.
      // The app's own console output is not forwarded.
      // @see https://posthog.com/docs/logs/installation/react-native
      logs: {
        serviceName: "menaflow-mobile",
        serviceVersion: Constants.expoConfig?.version,
        environment: __DEV__ ? "development" : "production",
      },
      // Global exception autocapture: uncaught JS errors and unhandled promise rejections.
      // @see https://posthog.com/docs/error-tracking/installation/react-native
      errorTracking: {
        autocapture: {
          uncaughtExceptions: true,
          unhandledRejections: true,
        },
      },
    })
  : null;

if (posthog && __DEV__) {
  posthog.debug(true);
}
