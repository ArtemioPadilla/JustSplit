/**
 * Per-user invitation state kept on this device (F10b, ADR 0019). It names another person (the inviter),
 * so it leaves with the session: `clearAuthLogTraces()` removes everything under this prefix. A tiny
 * module with no imports, like `reminder-cooldown`, so sign-out can import it without the data layer.
 */
export const INVITE_LOCAL_PREFIX = 'justsplit:invite-';

/** localStorage: set once the server has answered `claim_app_invite` for this user. */
export const claimedKey = (uid: string): string => `${INVITE_LOCAL_PREFIX}claimed:${uid}`;

/** localStorage: who invited this user, for the one-time dashboard card. */
export const firstJoinKey = (uid: string): string => `${INVITE_LOCAL_PREFIX}welcome:${uid}`;
