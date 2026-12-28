//* The token from the link in a password reset email (/reset-password#token=…). It is enough to
//* get into the account, so it leaves the address before anything can report the page's URL:
//* instrumentation-client.ts takes it before Sentry starts. Kept in memory only, so after a
//* reload the link has to be opened again.
const FRAGMENT = /^#token=([0-9a-f]+)$/;

let token: string | undefined;

/** Moves the token out of the address, if there is one, and returns the last one taken. */
export function takeResetToken(): string | undefined {
  const { hash, pathname, search } = window.location;
  const found = FRAGMENT.exec(hash)?.[1];
  if (found && /\/reset-password\/?$/.test(pathname)) {
    token = found;
    window.history.replaceState(window.history.state, "", pathname + search);
  }
  return token;
}
