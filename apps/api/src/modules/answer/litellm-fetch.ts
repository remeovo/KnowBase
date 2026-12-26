import { fetchWithModelDiagnostics } from './model-fetch';

// LiteLLM prefixes provider headers. Preserve the supplier's recovery delay for
// the existing classifier; do not retry here or copy error bodies into logs.
export const fetchWithGatewayDiagnostics: typeof fetch = async (
  input,
  init,
) => {
  const response = await fetchWithModelDiagnostics(input, {
    ...init,
    redirect: 'manual',
  });
  const retryAfter = response.headers.get('llm_provider-retry-after');
  if (response.ok || response.headers.has('retry-after') || !retryAfter)
    return response;
  const headers = new Headers(response.headers);
  headers.set('retry-after', retryAfter);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
};
