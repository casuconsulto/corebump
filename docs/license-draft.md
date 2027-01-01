# corebump license — draft text, not adopted

**status: draft, 2027-01-01. not the license. pending lawyer read.**
tacitus is not a lawyer; this draft records the settled construction
in clause shape so a lawyer has something concrete to correct. until
oz adopts final text after that read, `LICENSE.md` (declaration of
intent) is the only governing statement in this repo, and nothing
here grants or withholds any right.

settled construction being drafted: mpl-2.0 base + network clause +
copyleft-list ratchet. adaptations sharealike (the CC-SA analogy);
separate works built on top and not part of the core are not
captured. core code must remain an open source offering when
redistributed — the ratchet requires it, not merely allows it.

---

## draft clauses

### 1. definitions

- **core code**: the corebump platform code — runtime, shell,
  library, first-party cores, tools, and any modification or
  adaptation of them. data packs, specs, and atlas data are covered
  by section 7, not this section.
- **separate work**: a work built on top of core code through its
  public interfaces — plugins, control surfaces, contributed cores,
  embeds, applications — that does not contain core code or a
  modification of it. separate works are not captured by this
  license; their authors license them as they choose.
- **redistribute**: convey core code, modified or not, to anyone
  else, in source or executable form.
- **network interaction**: making the functionality of core code
  available to users interacting with it remotely over a network.

### 2. base grant

core code is licensed under the mozilla public license 2.0
(mpl-2.0), incorporated by reference, except where sections 3-6
add conditions. where mpl-2.0 and this draft conflict, the stricter
copyleft condition is intended to govern. [lawyer: confirm this
layering is coherent, or whether a standalone text is required.]

### 3. copyleft ratchet

redistribution of core code is permitted only under a qualifying
license (section 4). a qualifying license must **require** that
further redistribution remain an open source offering under a
qualifying license. a license that merely permits open source
redistribution — mit, bsd, apache-2.0, and similar permissive
licenses — does not qualify, because it allows the next
redistributor to close the code.

### 4. qualifying licenses

safe harbor — these qualify without further analysis:

- this license, and later versions of it published by the project
- mpl-2.0
- lgpl-2.1 or later
- gpl-2.0 or later
- agpl-3.0 or later
- cc by-sa 4.0, for non-code material only

unlisted licenses qualify only if they pass the property test:
(1) they require source availability for redistributed core code,
(2) they require further redistribution under a license passing
this same test, and (3) they impose no condition that prevents
compliance with sections 5 and 6. the burden of showing an
unlisted license qualifies is on the redistributor.

### 5. network clause

if you modify core code and make the modified version's
functionality available through network interaction, you must offer
the corresponding source of the modified core code to those users,
under a qualifying license, at no charge beyond reasonable
distribution cost. running unmodified core code as a network
service triggers no obligation under this section beyond mpl-2.0's
own terms. [lawyer: this is the agpl-shaped clause scoped to core
code; check interaction with mpl-2.0 section 3 and with separate
works hosted alongside.]

### 6. separate works not captured

building a separate work on top of core code — including shipping
it in the same bundle, registry, or product — does not subject the
separate work to this license, and does not make it core code.
including core code itself in that bundle still requires compliance
for the core code portion. plugins are never required to join the
core project or its registry.

### 7. specs and data

specifications, atlas data, and data packs: instrument not settled
(parked as bikeshedding until it has weight). working lean, not
adopted: cc by-sa 4.0. until settled, no rights are granted in
spec/data material beyond what the repo's declaration states.
[lawyer: database-rights and adaptation questions live here.]

### 8. no warranty, liability

as mpl-2.0 sections 6-7, incorporated by reference.

---

## open items for the lawyer read

- mpl-2.0 layering vs standalone text (section 2)
- ratchet enforceability: condition on the grant vs covenant, and
  what happens on breach (termination shape)
- network clause scope and trigger definition (section 5)
- safe-harbor list compatibility: e.g. redistributing mpl-2.0 code
  under gpl — mpl-2.0's own secondary-license mechanics
- specs/data instrument (section 7)
- trademark/name: corebump name use by forks — unaddressed here
