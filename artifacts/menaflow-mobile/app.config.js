// Static config lives in app.json; Expo passes it in as `config`. This file only
// adds the PostHog values read from the environment at build time (exposed to
// the app via expo-constants).
module.exports = ({ config }) => ({
  ...config,
  extra: {
    ...config.extra,
    posthogProjectToken: process.env.POSTHOG_PROJECT_TOKEN,
    posthogHost: process.env.POSTHOG_HOST || "https://us.i.posthog.com",
  },
});
