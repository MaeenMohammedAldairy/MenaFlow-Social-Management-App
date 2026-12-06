const clerkErrorMessages: Record<string, string> = {
  form_password_incorrect: "كلمة المرور غير صحيحة. تحقق منها ثم حاول مرة أخرى.",
  // Deliberately does not confirm whether the address has an account:
  // "no account with this email" turns the sign-in form into an account
  // oracle for anyone who can type. The reset flow answers the same question
  // more privately (it says "if an account exists, we sent a code"), so point
  // there instead of toward sign-up.
  form_identifier_not_found:
    "البريد الإلكتروني أو كلمة المرور غير صحيحة. تحقق منهما، أو استخدم «نسيت كلمة المرور» لإعادة التعيين.",
  // Sign-up sends no username unless the Clerk instance requires one, so an
  // unlabelled duplicate identifier is the email in every default setup.
  form_identifier_exists:
    "هذا البريد الإلكتروني مستخدم بالفعل. سجّل الدخول إذا كان الحساب لك، أو استخدم بريداً آخر.",
  form_identifier_exists__email_address:
    "هذا البريد الإلكتروني مرتبط بحساب بالفعل. جرّب تسجيل الدخول.",
  form_identifier_exists__username:
    "اسم المستخدم مستخدم بالفعل. اختر اسماً آخر.",
  form_identifier_exists__phone_number:
    "رقم الهاتف مرتبط بحساب بالفعل. جرّب تسجيل الدخول.",
  form_email_address_exists:
    "هذا البريد الإلكتروني مرتبط بحساب بالفعل. جرّب تسجيل الدخول.",
  form_identifier_invalid:
    "تحقق من البريد الإلكتروني أو رقم الهاتف ثم حاول مجدداً.",
  form_code_incorrect: "رمز التحقق غير صحيح. راجعه ثم حاول مرة أخرى.",
  form_code_expired: "انتهت صلاحية رمز التحقق. اطلب رمزاً جديداً.",
  form_password_validation_failed:
    "كلمة المرور لا تستوفي متطلبات الأمان. اختر كلمة مرور أخرى.",
  verification_expired: "انتهت صلاحية رمز التحقق. اطلب رمزاً جديداً.",
  verification_attempt_exceeded:
    "تجاوزت عدد محاولات التحقق. اطلب رمزاً جديداً وحاول لاحقاً.",
  form_password_length_too_short:
    "كلمة المرور قصيرة جداً. استخدم كلمة مرور أطول.",
  form_password_pwned: "كلمة المرور هذه غير آمنة. اختر كلمة مرور مختلفة.",
  form_password_not_strong_enough: "كلمة المرور ضعيفة. اختر كلمة مرور أقوى.",
  form_password_size_in_bytes_exceeded:
    "كلمة المرور طويلة جداً. استخدم كلمة مرور أقصر.",
  // Field-neutral on purpose: this code covers a bad username as well as a bad
  // email, and the old wording sent users to fix the wrong field.
  form_param_format_invalid:
    "تحقق من صحة البيانات المدخلة في الحقول ثم أعد المحاولة.",
  form_email_address_invalid:
    "عنوان البريد الإلكتروني غير صالح. أدخل بريداً إلكترونياً صحيحاً.",
  form_phone_number_invalid:
    "رقم الهاتف غير صالح. أدخل رقمًا صحيحًا مع مفتاح الدولة.",
  form_username_exists: "اسم المستخدم مستخدم بالفعل. اختر اسماً آخر.",
  form_username_invalid_character: "اسم المستخدم يحتوي على رموز غير مسموح بها.",
  form_username_invalid_length:
    "طول اسم المستخدم غير صالح. استخدم من 4 إلى 64 حرفاً أو رقماً.",
  form_param_nil: "يرجى استكمال جميع الحقول المطلوبة قبل المتابعة.",
  form_data_missing: "يرجى استكمال جميع البيانات المطلوبة لإنشاء الحساب.",
  form_param_unknown: "أحد الحقول المرسلة غير مفعّل في إعدادات خدمة الحسابات.",
  too_many_requests: "حاولت عدة مرات خلال وقت قصير. انتظر قليلاً ثم حاول مجدداً.",
  ERR_WEB_BROWSER_BLOCKED:
    "حظر المتصفح نافذة تسجيل الدخول المنبثقة. اسمح بالنوافذ المنبثقة لهذا الموقع أو أعد المحاولة.",
  ERR_WEB_BROWSER_REDIRECT:
    "تعذر إكمال العودة من نافذة تسجيل الدخول. أعد المحاولة من صفحة تسجيل الدخول.",
  oauth_access_denied:
    "تم إلغاء الموافقة لدى مزود الحساب الخارجي. يمكنك المحاولة مرة أخرى.",
  access_denied:
    "تم إلغاء الموافقة لدى مزود الحساب الخارجي. يمكنك المحاولة مرة أخرى.",
  external_account_not_found:
    "لا يوجد حساب مرتبط بهذا المزود بعد. أكمل إنشاء الحساب للمتابعة.",
  external_account_email_address_verification_required:
    "يجب أن يكون البريد الإلكتروني موثقاً لدى مزود الحساب الخارجي للمتابعة.",
  strategy_for_user_invalid:
    "طريقة الدخول هذه غير مفعلة لهذا الحساب. جرّب البريد وكلمة المرور أو المزود المرتبط بحسابك.",
  session_exists:
    "أنت مسجل الدخول بالفعل في هذا المتصفح. جاري نقلك إلى حسابك أو حدّث الصفحة.",
  identifier_already_signed_in: "هذا الحساب مسجل الدخول بالفعل في هذه الجلسة.",
  // Bot-protection codes. They fell through to the generic fallback, so the
  // merchant saw "تعذر إكمال العملية" for something only they could fix.
  captcha_invalid: "فشل التحقق الأمني. أعد تحميل الصفحة ثم حاول مرة أخرى.",
  captcha_invalid_token:
    "انتهت صلاحية التحقق الأمني. أعد تحميل الصفحة ثم حاول مجدداً.",
  captcha_missing:
    "تعذر تحميل التحقق الأمني. تحقق من اتصالك وحاول مرة أخرى، أو جرّب إيقاف مانع الإعلانات لهذا الموقع.",
  captcha_unavailable: "خدمة التحقق الأمني غير متاحة الآن. حاول بعد قليل.",
  captcha_failed: "فشل التحقق الأمني. أعد تحميل الصفحة ثم حاول مرة أخرى.",
  captcha_verification_failed:
    "فشل التحقق الأمني. أعد تحميل الصفحة ثم حاول مرة أخرى.",
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function collectErrorCandidates(error: unknown): unknown[] {
  if (!isRecord(error)) return [error];

  const candidates: unknown[] = [];
  if (Array.isArray(error.errors)) candidates.push(...error.errors);
  candidates.push(error);

  if (isRecord(error.cause)) {
    if (Array.isArray(error.cause.errors))
      candidates.push(...error.cause.errors);
    candidates.push(error.cause);
  }

  return candidates;
}

export function getAuthErrorMessage(error: unknown, fallback: string): string {
  const errors = collectErrorCandidates(error);

  for (const item of errors) {
    if (!isRecord(item) || typeof item.code !== "string") continue;
    if (item.code === "form_identifier_exists" && isRecord(item.meta)) {
      // Clerk returns the field as meta.paramName; raw API errors may use
      // param_name. Do not assume a duplicate identifier is always an email.
      const field = item.meta.paramName ?? item.meta.param_name;
      if (field === "username")
        return clerkErrorMessages.form_identifier_exists__username;
      if (field === "email_address" || field === "emailAddress")
        return clerkErrorMessages.form_identifier_exists__email_address;
      if (field === "phone_number" || field === "phoneNumber")
        return clerkErrorMessages.form_identifier_exists__phone_number;
    }
    const message = clerkErrorMessages[item.code];
    if (message) return message;
    // Clerk rotates the captcha code suffixes; a prefix match keeps a new one
    // from regressing to "تعذر إكمال العملية", which gives no way forward.
    if (item.code.startsWith("captcha_")) {
      return clerkErrorMessages.captcha_failed;
    }
  }

  if (
    error instanceof Error &&
    /network|fetch|offline|internet|timeout/i.test(error.message)
  ) {
    return "تعذر الاتصال بالخدمة. تحقق من اتصالك بالإنترنت ثم حاول مرة أخرى.";
  }

  return fallback;
}
