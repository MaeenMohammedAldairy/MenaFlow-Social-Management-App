export interface ClerkAttributeSetting {
  enabled?: boolean;
  required?: boolean;
}

export interface ClerkEnvironmentLike {
  userSettings?: {
    attributes?: {
      username?: ClerkAttributeSetting;
      first_name?: ClerkAttributeSetting;
      last_name?: ClerkAttributeSetting;
      email_address?: ClerkAttributeSetting;
      phone_number?: ClerkAttributeSetting;
      password?: ClerkAttributeSetting;
    } | null;
    usernameSettings?: {
      min_length?: number;
      max_length?: number;
    } | null;
    passwordSettings?: {
      min_length?: number;
      max_length?: number;
    } | null;
    signUp?: {
      legal_consent_enabled?: boolean;
    } | null;
  } | null;
}

export interface SignUpFieldsLike {
  requiredFields?: readonly string[];
  optionalFields?: readonly string[];
  missingFields?: readonly string[];
}

export interface SignUpRequirements {
  usernameEnabled: boolean;
  usernameRequired: boolean;
  usernameMinLength: number;
  usernameMaxLength: number;
  firstNameEnabled: boolean;
  firstNameRequired: boolean;
  lastNameEnabled: boolean;
  lastNameRequired: boolean;
  phoneNumberEnabled: boolean;
  phoneNumberRequired: boolean;
  passwordMinLength: number;
  clerkLegalConsentEnabled: boolean;
}

/**
 * Clerk's default username charset: letters, digits and `.` `_` `-`.
 *
 * The dot was missing here while `lib/signup-identity.ts` allowed it. A
 * username containing `.` therefore passed the identity check, reached Clerk,
 * and came back as `form_param_format_invalid` — or, worse, was rejected by
 * this validator with "the only symbols are _ and -" while the other screen
 * had just accepted it. One pattern, Clerk's.
 */
const CLERK_USERNAME_PATTERN = /^[a-zA-Z0-9._-]+$/;

export function resolveSignUpRequirements(
  environment: ClerkEnvironmentLike | null | undefined,
  signUp: SignUpFieldsLike | null | undefined,
): SignUpRequirements {
  const attrs = environment?.userSettings?.attributes;
  const required = signUp?.requiredFields ?? [];
  const optional = signUp?.optionalFields ?? [];
  const missing = signUp?.missingFields ?? [];

  const hasField = (name: string) =>
    required.includes(name) ||
    optional.includes(name) ||
    missing.includes(name);
  const isRequiredField = (name: string) =>
    required.includes(name) || missing.includes(name);

  return {
    usernameEnabled: Boolean(attrs?.username?.enabled) || hasField("username"),
    usernameRequired:
      Boolean(attrs?.username?.required) || isRequiredField("username"),
    usernameMinLength: Math.max(
      environment?.userSettings?.usernameSettings?.min_length ?? 4,
      1,
    ),
    usernameMaxLength: Math.min(
      environment?.userSettings?.usernameSettings?.max_length ?? 64,
      64,
    ),
    firstNameEnabled:
      Boolean(attrs?.first_name?.enabled) || hasField("first_name"),
    firstNameRequired:
      Boolean(attrs?.first_name?.required) || isRequiredField("first_name"),
    lastNameEnabled:
      Boolean(attrs?.last_name?.enabled) || hasField("last_name"),
    lastNameRequired:
      Boolean(attrs?.last_name?.required) || isRequiredField("last_name"),
    phoneNumberEnabled:
      Boolean(attrs?.phone_number?.enabled) || hasField("phone_number"),
    phoneNumberRequired:
      Boolean(attrs?.phone_number?.required) || isRequiredField("phone_number"),
    passwordMinLength: Math.max(
      environment?.userSettings?.passwordSettings?.min_length ?? 8,
      8,
    ),
    clerkLegalConsentEnabled:
      Boolean(environment?.userSettings?.signUp?.legal_consent_enabled) ||
      hasField("legal_accepted"),
  };
}

export function validateClerkUsername(
  value: string,
  minLength = 4,
  maxLength = 64,
): string | null {
  const trimmed = value.trim();
  if (!trimmed) {
    return "يرجى إدخال اسم المستخدم.";
  }
  if (!CLERK_USERNAME_PATTERN.test(trimmed)) {
    return "اسم المستخدم يقبل الأحرف الإنجليزية والأرقام والنقطة (.) والشرطة (_) أو (-) فقط بدون مسافات.";
  }
  if (trimmed.length < minLength || trimmed.length > maxLength) {
    return `يجب أن يكون طول اسم المستخدم بين ${minLength} و${maxLength} حرفاً.`;
  }
  return null;
}

export function splitDisplayName(displayName: string): {
  firstName: string;
  lastName: string;
} {
  const parts = displayName.trim().split(/\s+/).filter(Boolean);
  return {
    firstName: parts[0] ?? "",
    lastName: parts.slice(1).join(" "),
  };
}

export function buildPasswordSignUpParams(input: {
  emailAddress: string;
  password: string;
  usernameOrName: string;
  firstName?: string;
  lastName?: string;
  phoneNumber?: string;
  requirements: SignUpRequirements;
}): {
  params?: {
    emailAddress: string;
    password: string;
    username?: string;
    firstName?: string;
    lastName?: string;
    phoneNumber?: string;
    legalAccepted?: boolean;
    unsafeMetadata?: { displayName: string };
  };
  validationError?: string;
} {
  const trimmedEmail = input.emailAddress.trim();
  const trimmedUser = input.usernameOrName.trim();
  const { requirements } = input;

  if (requirements.usernameRequired) {
    const usernameError = validateClerkUsername(
      trimmedUser,
      requirements.usernameMinLength,
      requirements.usernameMaxLength,
    );
    if (usernameError) {
      return { validationError: usernameError };
    }
  }

  // Only an instance that *requires* a username gets one.
  //
  // `usernameEnabled` (allowed, not required) is not a reason to send it: sign-in
  // is by email, no route or mention carries a handle, and there is no unique
  // column for it — so sending it turns a free-text display name into a unique
  // identifier. That rejects a second «محمد الشامي» for a value the product never
  // reads, and silently makes any ASCII name (e.g. `mohammed`) an identifier that
  // a previous sign-up may already own. See lib/signup-identity.ts and PR #133.
  const shouldSendUsername = requirements.usernameRequired;

  const derivedNames = splitDisplayName(trimmedUser);
  const resolvedFirstName = input.firstName?.trim() || derivedNames.firstName;
  const resolvedLastName = input.lastName?.trim() || derivedNames.lastName;

  if (requirements.firstNameRequired && !resolvedFirstName) {
    return { validationError: "يرجى إدخال الاسم الأول." };
  }
  if (requirements.lastNameRequired && !resolvedLastName) {
    return { validationError: "يرجى إدخال اسم العائلة." };
  }
  if (requirements.phoneNumberRequired && !input.phoneNumber?.trim()) {
    return { validationError: "يرجى إدخال رقم الهاتف مع مفتاح الدولة." };
  }

  return {
    params: {
      emailAddress: trimmedEmail,
      password: input.password,
      ...(shouldSendUsername ? { username: trimmedUser } : {}),
      ...(requirements.firstNameEnabled && resolvedFirstName
        ? { firstName: resolvedFirstName }
        : {}),
      ...(requirements.lastNameEnabled && resolvedLastName
        ? { lastName: resolvedLastName }
        : {}),
      ...(requirements.phoneNumberEnabled && input.phoneNumber?.trim()
        ? { phoneNumber: input.phoneNumber.trim() }
        : {}),
      ...(requirements.clerkLegalConsentEnabled ? { legalAccepted: true } : {}),
      ...(trimmedUser ? { unsafeMetadata: { displayName: trimmedUser } } : {}),
    },
  };
}
