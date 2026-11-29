import { createAuthClient } from 'better-auth/react';
import { API_URL } from './config';

/** Better Auth client. Web (:3000) and API (:4000) are same-site, so the session cookie flows. */
export const authClient = createAuthClient({
  baseURL: API_URL,
  fetchOptions: { credentials: 'include' },
});
