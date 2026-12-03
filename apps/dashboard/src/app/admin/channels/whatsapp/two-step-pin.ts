/** A two-step verification PIN as Meta takes it on `/register`: exactly six digits. */
export function isValidTwoStepPin(value: string): boolean {
    return /^\d{6}$/.test(value);
}
