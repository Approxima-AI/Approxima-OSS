interface TypeGuardValidator<T> {
  (val: any, ...args: any[]): val is T;
  error?: string;
}

export const isNonEmptyString: TypeGuardValidator<string> = (
  val: any,
  maxLength = 500,
): val is string => {
  if (typeof val !== "string" || val.trim() === "") {
    isNonEmptyString.error = "must be a non-empty string";
    return false;
  }
  if (val.length > maxLength) {
    isNonEmptyString.error = `must be at most ${maxLength} characters`;
    return false;
  }
  return true;
};

export type UpdateAppBody = {
  name?: string;
  icon?: string;
  url?: string | null;
};

// Fields that map directly to DB columns with no side effects
export const UPDATE_APP_SIMPLE_FIELDS: (keyof UpdateAppBody)[] = [
  "name", "icon", "url",
];

type FieldRule =
  | { type: "string" }
  | { type: "boolean" }
  | { type: "number" }
  | { type: "array" }
  | { type: "string"; nullable: true }
  | { type: "number"; nullable: true }
  | { type: "regex"; nullable: true }
  | { type: "enum"; values: readonly string[] };

const UPDATE_APP_FIELD_RULES: Record<string, FieldRule> = {
  name:                  { type: "string" },
  icon:                  { type: "string" },
  url:                   { type: "string", nullable: true },
};

function checkField(val: unknown, rule: FieldRule, field: string): string | null {
  if (val === undefined) return null;
  if ("nullable" in rule && val === null) return null;
  if (rule.type === "enum") {
    if (!(rule.values as readonly string[]).includes(val as string))
      return `${field} must be one of: ${rule.values.join(", ")}`;
  } else if (rule.type === "array") {
    if (!Array.isArray(val)) return `${field} must be an array`;
  } else if (rule.type === "regex") {
    if (typeof val !== "string") return `${field} must be a string or null`;
    try {
      new RegExp(val);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return `${field} is not a valid regex: ${msg}`;
    }
  } else if (typeof val !== rule.type) {
    const suffix = "nullable" in rule ? " or null" : "";
    return `${field} must be a ${rule.type}${suffix}`;
  }
  return null;
}

export const isValidUpdateAppBody: TypeGuardValidator<UpdateAppBody> = (
  body: any,
): body is UpdateAppBody => {
  if (!body || typeof body !== "object") {
    isValidUpdateAppBody.error = "Request body must be a JSON object";
    return false;
  }
  for (const [field, rule] of Object.entries(UPDATE_APP_FIELD_RULES)) {
    const err = checkField(body[field], rule, field);
    if (err) {
      isValidUpdateAppBody.error = err;
      return false;
    }
  }
  return true;
};
