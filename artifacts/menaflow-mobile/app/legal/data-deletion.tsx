import { LegalDocumentScreen } from "@/components/LegalDocumentScreen";

/**
 * Public legal route.
 *
 * These pages used to live under `(auth)`, which the root navigator wraps in
 * `Stack.Protected guard={!isSignedIn}` — so every link from the signed-in
 * Settings screen ("سياسة الخصوصية" / "الشروط والأحكام" / "حذف بياناتي") was
 * bounced to the dashboard by the guard, and a merchant could not read the
 * policy they were being asked to accept. They are top-level routes now:
 * reachable signed out (from the landing page and the sign-up consent row) and
 * signed in (from Settings).
 */
export default function DataDeletionDocumentScreen() {
  return <LegalDocumentScreen document="deletion" />;
}
