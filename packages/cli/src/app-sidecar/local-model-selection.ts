import { formatLocalModelId, type LocalEndpointProbe } from "@prestyj/core";

/** The desktop must not turn an arbitrary registry default into a local model pick. */
export function chooseStartupLocalModel(
  probes: readonly LocalEndpointProbe[],
  savedLocalModel: string | undefined,
  hasCloudAuth: boolean,
): string | undefined {
  const eligible = new Set(
    probes.flatMap(({ endpoint, reachable, models }) =>
      reachable
        ? models.filter((m) => m.supportsTools).map((m) => formatLocalModelId(endpoint.id, m.rawId))
        : [],
    ),
  );
  if (savedLocalModel && eligible.has(savedLocalModel)) return savedLocalModel;
  if (!hasCloudAuth && eligible.size === 1) return eligible.values().next().value;
  return undefined;
}
