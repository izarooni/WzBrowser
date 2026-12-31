import type { Npc, NpcProperty, NpcQuest } from "./api";
import { npcId } from "./game-ids";

/** One alternative of a property search. `name` and `value` are set for "name=value". */
interface PropertyTerm { text: string; name: string | null; value: string }

/** An NPC a search found. `quests` and `properties` are the ones it matched by, empty when it didn't go by those. */
export interface NpcMatch { npc: Npc; quests: Set<NpcQuest>; properties: Set<NpcProperty> }

/** "trunkGet | n0=storage" -> its alternatives, in lowercase. */
function parsePropertySearch(search: string): PropertyTerm[] {
    const terms: PropertyTerm[] = [];
    for (const part of search.toLowerCase().split("|")) {
        const text = part.trim();
        if (!text) continue;
        const equals = text.indexOf("=");
        if (equals < 0) terms.push({ text, name: null, value: "" });
        else terms.push({ text, name: text.slice(0, equals).trim(), value: text.slice(equals + 1).trim() });
    }
    return terms;
}

function matchesTerm(property: NpcProperty, term: PropertyTerm) {
    const path = property.path.toLowerCase();
    const value = property.value.toLowerCase();
    if (path.includes(term.text) || value.includes(term.text)) return true;
    return term.name !== null && path.includes(term.name) && value.includes(term.value);
}

function matchingProperties(npc: Npc, terms: PropertyTerm[]) {
    const matches = new Set<NpcProperty>();
    for (const property of [...npc.texts, ...npc.properties])
        if (terms.some((term) => matchesTerm(property, term))) matches.add(property);
    return matches;
}

function isNamed(npc: Npc, needle: string) {
    return npcId(npc.id).includes(needle)
        || !!npc.name?.toLowerCase().includes(needle)
        || !!npc.func?.toLowerCase().includes(needle);
}

function matchingQuests(npc: Npc, needle: string) {
    return new Set(npc.quests.filter(function isMatch(quest) {
        return String(quest.id).includes(needle) || quest.name.toLowerCase().includes(needle);
    }));
}

/**
 * The NPCs both searches find. `named` is in the NPC's id, name or func, else in its quests' ids or names; `property` is
 * in the name or value of something it holds: "trunkPut", "storage", "n0=storage", or several of those split by "|".
 */
export function searchNpcs(npcs: Npc[], named: string, property: string): NpcMatch[] {
    const needle = named.trim().toLowerCase();
    const terms = parsePropertySearch(property);
    const found: NpcMatch[] = [];
    for (const npc of npcs) {
        const properties = matchingProperties(npc, terms);
        if (terms.length > 0 && properties.size === 0) continue;
        let quests = new Set<NpcQuest>();
        if (needle && !isNamed(npc, needle)) {
            quests = matchingQuests(npc, needle);
            if (quests.size === 0) continue;
        }
        found.push({ npc, quests, properties });
    }
    return found;
}
