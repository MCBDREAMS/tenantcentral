import { createClient } from '@base44/sdk';
import { appParams } from '@/lib/app-params';

const { appId, token, functionsVersion, appBaseUrl } = appParams;

// Require authentication before the SDK issues entity/function calls.
// registerClientTenant still requires auth.me() server-side; this only
// ensures the SPA does not load as an anonymous client.
export const base44 = createClient({
  appId,
  token,
  functionsVersion,
  serverUrl: '',
  requiresAuth: true,
  appBaseUrl
});
