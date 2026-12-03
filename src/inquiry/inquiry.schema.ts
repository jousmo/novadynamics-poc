import { z } from 'zod';
import { containsPii } from '../security/sanitizer.ts';

/** 1–64 characters from [A-Za-z0-9._-] (FR-004). */
const USER_ID_PATTERN = /^[\w.-]{1,64}$/;

const requiredString = (field: string) =>
  z.string({
    error: (issue) => (issue.input === undefined ? `${field} is required` : `${field} must be a string`),
  });

/**
 * Body of POST /secure-inquiry (data-model.md › InquiryRequest).
 * Messages are fixed strings: no validation error ever echoes client-supplied values or key names.
 */
export const InquiryRequestSchema = z.strictObject(
  {
    userId: requiredString('userId')
      .regex(USER_ID_PATTERN, { error: 'userId must be 1-64 characters from [A-Za-z0-9._-]' })
      .refine((value) => !containsPii(value), { error: 'userId must not contain personal data' }),
    message: requiredString('message').refine((value) => value.trim().length > 0, {
      error: 'message must not be empty',
    }),
  },
  {
    error: (issue) =>
      issue.code === 'unrecognized_keys' ? 'Unknown fields are not allowed' : 'Request body must be a JSON object',
  },
);

export type InquiryRequest = z.infer<typeof InquiryRequestSchema>;

export interface FieldError {
  readonly field: string;
  readonly message: string;
}

export function formatValidationIssues(error: z.ZodError): FieldError[] {
  return error.issues.map((issue) => ({
    field: issue.path.length > 0 ? issue.path.map(String).join('.') : '(body)',
    message: issue.message,
  }));
}
