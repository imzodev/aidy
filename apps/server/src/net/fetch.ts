import { Agent, buildConnector, fetch } from 'undici';
import { NetworkGuard, pinnedTo, portOf } from './guard';

/**
 * A `fetch` that only connects where the guard allows it. Every connection is
 * checked, so a public page can't redirect to an internal one.
 */
export function createGuardedFetch(guard: NetworkGuard): typeof fetch {
  const dispatcher = new Agent({
    connect: (options, callback) => {
      guard.resolve(options.hostname, portOf(options)).then(
        (addresses) =>
          buildConnector({ lookup: pinnedTo(addresses) })(options, callback),
        (err: unknown) =>
          callback(err instanceof Error ? err : new Error(String(err)), null),
      );
    },
  });
  return (input, init) => fetch(input, { ...init, dispatcher });
}

export const fetchPublic = createGuardedFetch(
  new NetworkGuard({ allowInternal: false }),
);
