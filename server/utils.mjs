import { randomUUID } from 'node:crypto';

/** Stable public error shape: router maps error.status -> {error: message}. */
export function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  error.expose = true;
  return error;
}

export function id() {
  return randomUUID();
}

export function now() {
  return new Date().toISOString();
}

/**
 * Trim a string and enforce size/required rules.
 * Non-strings (including numbers) are treated as empty so that a JSON boolean
 * or number can never be silently stored as a name or username.
 */
export function str(value, max = 200, required = true) {
  if (value === undefined || value === null) {
    if (required) throw fail(400, 'A required text value is missing.');
    return '';
  }
  if (typeof value !== 'string') {
    if (required) throw fail(400, 'A required text value must be text.');
    return '';
  }
  const trimmed = value.trim();
  if (!trimmed) {
    if (required) throw fail(400, 'A required text value cannot be empty.');
    return '';
  }
  if (trimmed.length > max) throw fail(400, `Text must be at most ${max} characters.`);
  return trimmed;
}

export function oneOf(value, values) {
  if (!values.includes(value)) throw fail(400, `Must be one of: ${values.join(', ')}.`);
  return value;
}

/** Whitelist DTO. Never add password, recovery, age or consent fields here. */
export function publicUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    role: user.role,
    campus: user.campus,
    verified: Boolean(user.verified),
    leaderboardOptIn: Boolean(user.leaderboardOptIn)
  };
}
