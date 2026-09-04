type DataMutationListener = () => void;

const mutationListeners = new Set<DataMutationListener>();

export function subscribeDataMutation(listener: DataMutationListener) {
  mutationListeners.add(listener);
  return () => mutationListeners.delete(listener);
}

export function notifyDataMutation() {
  for (const listener of mutationListeners) listener();
}
