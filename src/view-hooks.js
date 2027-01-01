// view composition / hook system (oz steering 2027-01-01): views
// declare slots, other modules inject providers into slots. social,
// chat, and voice are side channels built separately — corebump
// provides the slots and the contract (docs/view-hooks.md), never
// implementations of them, and never a hard dependency on them. an
// absent provider is an empty slot, labeled as empty, not a hole
// that pretends to be filled and not a crash.
//
// broker shape: this module knows views, slots, and providers as
// declarations. it knows nothing about what a provider does inside
// its slot. provider contract: { id, label, mount(element, context)
// -> dispose? }. context is whatever the host view passes (room,
// participants, session handles); corebump defines the room context
// fields in docs/view-hooks.md, side channels may read them and
// must not require fields corebump does not promise.

function viewHookError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

export class ViewHookRegistry {
  constructor() {
    this.views = new Map(); // viewId -> Map(slotId -> slot declaration)
    this.providers = new Map(); // `${viewId} ${slotId}` -> provider
  }

  // a view declares its slots once. redeclaring identical slots is
  // a no-op (shell rebuilds); changing a declared slot set under
  // existing providers is refused by name.
  declareView(viewId, slots) {
    if (!viewId || !Array.isArray(slots)) {
      throw viewHookError('bad-view', 'declareView(viewId, slots[]) required');
    }
    const declared = new Map();
    for (const slot of slots) {
      if (!slot?.id || !slot?.label) {
        throw viewHookError('bad-slot', `slot in view ${viewId} needs id and label`);
      }
      if (declared.has(slot.id)) {
        throw viewHookError('duplicate-slot', `view ${viewId} declares slot ${slot.id} twice`);
      }
      declared.set(slot.id, {
        id: slot.id,
        label: slot.label,
        emptyLabel: slot.emptyLabel ?? `${slot.label}: nothing injected (side channel not present)`,
      });
    }
    const existing = this.views.get(viewId);
    if (existing) {
      const same = existing.size === declared.size
        && [...declared.keys()].every((id) => existing.has(id));
      if (!same) {
        throw viewHookError('view-redeclared', `view ${viewId} already declared with different slots`);
      }
      return this;
    }
    this.views.set(viewId, declared);
    return this;
  }

  // a side channel injects a provider into a declared slot. one
  // provider per slot; a second is refused by name rather than
  // silently replacing (composition conflicts are visible).
  provide(viewId, slotId, provider) {
    const slots = this.views.get(viewId);
    if (!slots) throw viewHookError('unknown-view', `no view declared: ${viewId}`);
    if (!slots.has(slotId)) {
      throw viewHookError('unknown-slot', `view ${viewId} has no slot ${slotId} (declared: ${[...slots.keys()].join(', ')})`);
    }
    if (!provider?.id || typeof provider.mount !== 'function') {
      throw viewHookError('bad-provider', `provider for ${viewId}/${slotId} needs id and mount(element, context)`);
    }
    const key = `${viewId} ${slotId}`;
    const existing = this.providers.get(key);
    if (existing && existing.id !== provider.id) {
      throw viewHookError('slot-occupied', `${viewId}/${slotId} already provided by ${existing.id}; unprovide it first`);
    }
    this.providers.set(key, provider);
    return () => this.unprovide(viewId, slotId, provider.id);
  }

  unprovide(viewId, slotId, providerId) {
    const key = `${viewId} ${slotId}`;
    const existing = this.providers.get(key);
    if (existing && (providerId === undefined || existing.id === providerId)) {
      this.providers.delete(key);
      return true;
    }
    return false;
  }

  // composition state, headless-readable: every declared slot with
  // its provider or its empty label. this is what tests assert and
  // what the shell renders.
  slotStates(viewId) {
    const slots = this.views.get(viewId);
    if (!slots) throw viewHookError('unknown-view', `no view declared: ${viewId}`);
    return [...slots.values()].map((slot) => {
      const provider = this.providers.get(`${viewId} ${slot.id}`) ?? null;
      return {
        slot: slot.id,
        label: slot.label,
        provider: provider ? { id: provider.id, label: provider.label ?? provider.id } : null,
        empty: !provider,
        emptyLabel: provider ? null : slot.emptyLabel,
      };
    });
  }

  // mount providers into host elements keyed by slot id. empty
  // slots get their labeled placeholder. returns dispose() that
  // tears down every mounted provider (provider cleanup first,
  // placeholder text cleared). mounting is the only dom touch;
  // elements just need textContent.
  mount(viewId, elementsBySlot, context = {}) {
    const states = this.slotStates(viewId);
    const disposers = [];
    for (const state of states) {
      const element = elementsBySlot?.[state.slot];
      if (!element) continue;
      if (state.empty) {
        element.textContent = state.emptyLabel;
        disposers.push(() => { element.textContent = ''; });
      } else {
        const provider = this.providers.get(`${viewId} ${state.slot}`);
        const dispose = provider.mount(element, context);
        if (typeof dispose === 'function') disposers.push(dispose);
      }
    }
    let disposed = false;
    return () => {
      if (disposed) return;
      disposed = true;
      for (const dispose of disposers.reverse()) dispose();
    };
  }
}

// the slots corebump itself declares. social/chat/voice slots are
// declared here so side channels have a stable target; corebump
// ships no provider for them (oz correction 2027-01-01: social is
// built into side channels, not core).
export const COREBUMP_VIEWS = {
  'netplay-room': [
    { id: 'social', label: 'social', emptyLabel: 'social: no side channel injected — chat/voice live in social side channels, not corebump core' },
    { id: 'chat', label: 'chat', emptyLabel: 'chat: no side channel injected' },
    { id: 'voice', label: 'voice', emptyLabel: 'voice: no side channel injected (webrtc voice is a side-channel concern)' },
  ],
  'netplay-lobby': [
    { id: 'social', label: 'social', emptyLabel: 'social: no side channel injected — friends/presence live in social side channels, not corebump core' },
  ],
};

export function createViewHookRegistry() {
  const registry = new ViewHookRegistry();
  for (const [viewId, slots] of Object.entries(COREBUMP_VIEWS)) {
    registry.declareView(viewId, slots);
  }
  return registry;
}
