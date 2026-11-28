// Values the standalone bundle (scripts/bundle.mjs) bakes in at build time.
// A source checkout runs the tsc output, where these globals do not exist, and
// falls back to reading the migrations folder and reporting a dev version.

declare const __STARCALL_VERSION__: string | undefined;
declare const __STARCALL_MIGRATIONS__: readonly string[] | undefined;

// The StarcallOS release this server was built from. Null in a checkout.
export const RELEASE_VERSION: string | null =
  typeof __STARCALL_VERSION__ !== 'undefined' ? __STARCALL_VERSION__ : null;

// The migration file names this server's code was written against. Undefined
// in a checkout, which makes the schema check read the migrations folder.
export const SHIPPED_MIGRATIONS: readonly string[] | undefined =
  typeof __STARCALL_MIGRATIONS__ !== 'undefined' ? __STARCALL_MIGRATIONS__ : undefined;
