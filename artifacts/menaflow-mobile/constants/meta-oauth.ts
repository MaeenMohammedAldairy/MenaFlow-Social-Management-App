export const META_OAUTH_RETURN_CONTEXT_KEY =
  "menaflow.meta.oauth.return-context";

/** Where `/oauth/meta` sends the merchant after a same-tab Meta redirect. */
export function metaOAuthReturnHref(
  returnContext: string | null | undefined,
): "/(tabs)/more/accounts" | "/(tabs)/more/sources" | "/connect-accounts" {
  if (returnContext === "publishing") return "/(tabs)/more/accounts";
  if (returnContext === "sources") return "/(tabs)/more/sources";
  return "/connect-accounts";
}

export function metaOAuthErrorMessage(
  reason?: string,
  detail?: string,
): string {
  switch (reason) {
    case "no_manageable_page":
      return detail
        ? `لم تُرجع ميتا أي صفحة فيسبوك قابلة للإدارة. ${detail}`
        : "لم تُرجع ميتا أي صفحة فيسبوك يمكنك إدارتها. تأكد من اختيار الحساب الذي يملك وصولاً إلى الصفحة، ثم أعد الربط. لا يلزم وجود حساب إنستغرام.";
    case "missing_pages_permission":
      return detail
        ? `لم تُمنح صلاحية عرض صفحات فيسبوك. ${detail}`
        : "لم تُمنح صلاحية عرض صفحات فيسبوك. أعد الربط ووافق على هذه الصلاحية.";
    case "authorization_denied":
      return detail
        ? `لم تكتمل الموافقة على الصلاحيات المطلوبة. ${detail}`
        : "لم تكتمل الموافقة على الصلاحيات المطلوبة. أعد الربط ووافق على جميع الصلاحيات.";
    case "instagram_account_required":
      return (
        detail ||
        "لم نعثر على حساب إنستغرام احترافي مرتبط بصفحة فيسبوك المختارة. حوّل الحساب إلى حساب تجاري أو صانع محتوى واربطه بصفحة فيسبوك ثم أعد المحاولة."
      );
    case "instagram_permissions_missing":
      return (
        detail ||
        "لم تُمنح صلاحيات إنستغرام المطلوبة. أعد الربط ووافق على صلاحيات إدارة إنستغرام."
      );
    case "invalid_page_token":
    case "expired_page_token":
    case "meta_verify_page_token":
      return detail || "تعذّر التحقق من صلاحية صفحة ميتا. أعد ربط الحساب.";
    case "expired_state":
      return "انتهت صلاحية جلسة الربط. ابدأ الربط من جديد.";
    case "subscription_limit":
      return (
        detail ||
        "بلغت الحد الأقصى لقنوات خطتك الحالية. يمكنك الترقية لإضافة قنوات أخرى."
      );
    case "connection_failed":
      return "تعذّر إكمال الاتصال بخدمات ميتا. حاول مرة أخرى بعد قليل.";
    case "meta_graph_unreachable":
      return "تعذّر الوصول إلى خدمات ميتا حاليًا. حاول مرة أخرى بعد قليل.";
    case "meta_exchange_short_token":
    case "meta_exchange_long_token":
      return "تعذّر تأكيد رمز الدخول مع ميتا. أعد بدء الربط وحاول مجددًا.";
    case "meta_credentials_missing":
      return "خدمة الربط مع ميتا غير متاحة حاليًا. تواصل مع الدعم الفني أو حاول لاحقًا.";
    case "meta_list_pages":
      return detail
        ? `تعذّر جلب صفحات فيسبوك من ميتا: ${detail}`
        : "تعذّر تحميل صفحات فيسبوك من ميتا. أعد الربط وتأكد من الموافقة على صلاحية عرض الصفحات.";
    case "meta_selected_page":
      return detail
        ? `تعذّر التحقق من الصفحة المختارة: ${detail}`
        : "تعذّر التحقق من الصفحة التي اخترتها. راجع صلاحيات الوصول إلى الصفحة وحاول مرة أخرى.";
    case "meta_list_permissions":
      return detail
        ? `تعذّر التحقق من صلاحيات فيسبوك: ${detail}`
        : "تعذّر التحقق من صلاحية عرض صفحات فيسبوك. أعد الربط وحاول مرة أخرى.";
    default:
      return detail || "تعذّر إكمال ربط حساب ميتا. حاول مرة أخرى بعد قليل.";
  }
}
