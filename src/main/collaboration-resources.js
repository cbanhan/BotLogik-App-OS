// Cooperative leases only: external CLI actions are not filesystem-sandboxed
// by this registry. Providers must isolate browser profiles independently.
export function createCollaborationResources() {
  const leases = new Map();
  return {
    acquire(owner, resources = []) {
      const blocked = resources.find(key => leases.has(key) && leases.get(key) !== owner);
      if (blocked) return { acquired: false, resource: blocked, owner: leases.get(blocked) };
      for (const key of resources) leases.set(key, owner);
      return { acquired: true };
    },
    release(owner) { for (const [key, value] of leases) if (value === owner) leases.delete(key); },
    snapshot() { return [...leases].map(([resource, owner]) => ({ resource, owner })); }
  };
}
