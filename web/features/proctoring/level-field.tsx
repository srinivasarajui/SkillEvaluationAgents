import { useQuery } from "@tanstack/react-query";
import type { UseFormRegisterReturn } from "react-hook-form";
import { Field } from "@/components/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { testQuery } from "@/lib/queries";
import { defaultLevelFor, LEVEL_HINTS, LEVEL_LABELS, PROCTORING_LEVELS, type ProctoringLevel } from "./labels";

/** Test form: Off / Browser / Camera. On a new test, "" means the default for the purpose. */
export function ProctoringLevelField({
  register,
  value,
  purpose,
  allowDefault,
  error,
}: {
  register: UseFormRegisterReturn;
  value: string;
  purpose: string;
  allowDefault: boolean;
  error?: string;
}) {
  const fallback = defaultLevelFor(purpose);
  const shown = (value || fallback) as ProctoringLevel;
  return (
    <Field label="Proctoring" hint={LEVEL_HINTS[shown]} error={error}>
      <NativeSelect {...register}>
        {allowDefault && <option value="">Default for the purpose ({LEVEL_LABELS[fallback]})</option>}
        {PROCTORING_LEVELS.map((l) => (
          <option key={l} value={l}>
            {LEVEL_LABELS[l]}
          </option>
        ))}
      </NativeSelect>
    </Field>
  );
}

/**
 * Invite form: optional per-invitation override of the test's level (for example, an accessibility
 * accommodation), with a required reason.
 */
export function ProctoringOverrideFields({
  testId,
  level,
  levelField,
  reasonField,
  reasonError,
}: {
  testId: string;
  level: string;
  levelField: UseFormRegisterReturn;
  reasonField: UseFormRegisterReturn;
  reasonError?: string;
}) {
  const test = useQuery(testQuery(testId));
  const testLevel = ((test.data?.test as { proctoring_level?: string } | undefined)?.proctoring_level ?? "off") as ProctoringLevel;
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <Field label="Proctoring for this person" hint={level ? LEVEL_HINTS[level as ProctoringLevel] : "The test's setting applies."}>
        <NativeSelect {...levelField}>
          <option value="">Same as the test ({LEVEL_LABELS[testLevel]})</option>
          {PROCTORING_LEVELS.filter((l) => l !== testLevel).map((l) => (
            <option key={l} value={l}>
              {LEVEL_LABELS[l]}
            </option>
          ))}
        </NativeSelect>
      </Field>
      {level && (
        <Field label="Reason for the change" hint="For example, an accessibility accommodation. Staff can see this." error={reasonError}>
          <Input autoComplete="off" {...reasonField} />
        </Field>
      )}
    </div>
  );
}
