export function createMemoryStore() {
  let items = new Map();
  let edges = new Map();
  const listeners = new Set();
  const emit = () => listeners.forEach((fn) => fn());
  return {
    getItems: () => items,
    getEdges: () => edges,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    async apply(writes) {
      for (const write of writes) {
        const map = write.coll === "edges" ? edges : items;
        if (write.data == null) map.delete(write.id);
        else map.set(write.id, { ...write.data, id: write.id });
      }
      emit();
    },
  };
}
