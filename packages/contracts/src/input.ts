import type { RequirementInput } from "./types.ts";

export class InputValidationError extends Error {
  readonly code = "INPUT_INVALID";

  constructor(message: string) {
    super(message);
    this.name = "InputValidationError";
  }
}

function codePointLength(value: string): number {
  return [...value].length;
}

export function validateRequirementInput(input: RequirementInput): RequirementInput {
  const requirementText = input.requirementText.trim();
  const styleText = input.styleText.trim();

  if (codePointLength(requirementText) === 0 || codePointLength(requirementText) > 100) {
    throw new InputValidationError("requirementText must contain 1 to 100 Unicode characters");
  }
  if (codePointLength(styleText) === 0 || codePointLength(styleText) > 200) {
    throw new InputValidationError("styleText must contain 1 to 200 Unicode characters");
  }

  return { requirementText, styleText };
}
