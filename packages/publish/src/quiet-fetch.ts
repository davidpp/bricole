// Every request bricole sends. Bun prints each request's headers, an Authorization header in full
// included, when BUN_CONFIG_VERBOSE_FETCH is set, and the .env Bun loads from the working folder
// can set it; verbose: false turns that off for the request, an exported value's too. Bun's own
// options, such as proxy: false for a request that must reach this computer directly, pass through.

export const quietFetch = (
  input: string | URL,
  init: Omit<BunFetchRequestInit, "verbose">,
): Promise<Response> => fetch(input, { ...init, verbose: false });
