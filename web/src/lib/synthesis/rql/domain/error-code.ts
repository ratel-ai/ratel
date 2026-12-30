/**
 * The attributes that hold the class or the code of an error. With no content access, a value reads
 * only in the form of a code: a short word with no white space. Any other value reads as
 * `WITHHELD_VALUE`, in RQL text, in the steps of a funnel and in the results of the tools.
 */
export const ERROR_CODE_KEYS: readonly string[] = ["error.type", "exception.type"];

/** What reads in place of a value that is not a code. */
export const WITHHELD_VALUE = "(withheld)";

/** The form of a code. JavaScript and ClickHouse (RE2) read this pattern the same way. */
export const ERROR_CODE_PATTERN = "^[A-Za-z0-9_.:$*-]{1,100}$";

const CODE = new RegExp(ERROR_CODE_PATTERN);

/** An error type for a reader with no content access. */
export function codeOrWithheld(value: string): string {
  return isErrorCode(value) ? value : WITHHELD_VALUE;
}

/** Whether a value has the form of a code. */
export function isErrorCode(value: string): boolean {
  return CODE.test(value);
}
