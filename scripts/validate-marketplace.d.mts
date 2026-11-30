export function validateMarketplace(root: string): {
  readonly ok: boolean;
  readonly runtimePlugins: readonly string[];
  readonly harnesses: readonly string[];
};
