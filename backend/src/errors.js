export class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
export const bad = (message, code = 'invalid_data') => new ApiError(400, code, message);
export const unauthorized = (message = 'Sign in to continue.') => new ApiError(401, 'not_authenticated', message);
export const forbidden = (message = 'You do not have permission to do that.') => new ApiError(403, 'forbidden', message);
export const notFound = (message = 'Not found.') => new ApiError(404, 'not_found', message);
export const conflict = (message, code = 'conflict') => new ApiError(409, code, message);

export function text(value, { name, min = 1, max = 500 }) {
  const s = typeof value === 'string' ? value.trim() : '';
  if (s.length < min) throw bad(min > 1 ? `${name}: use at least ${min} characters.` : `${name}: this field is required.`);
  if (s.length > max) throw bad(`${name}: use at most ${max} characters.`);
  return s;
}
export function integer(value, { name, min, max }) {
  if (!Number.isInteger(value) || value < min || value > max) throw bad(`${name}: enter a number between ${min} e ${max}.`);
  return value;
}