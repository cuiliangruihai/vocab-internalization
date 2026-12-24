type DataMutationSource = "local" | "sync";
type DataMutationListener = (source: DataMutationSource) => void;

const mutationListeners = new Set<DataMutationListener>();

export function subscribeDataMutation(listener: DataMutationListener) {
  mutationListeners.add(listener);
  return () => mutationListeners.delete(listener);
}

export function notifyDataMutation(source: DataMutationSource = "local") {
  for (const listener of mutationListeners) listener(source);
}
