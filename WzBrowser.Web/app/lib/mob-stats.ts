// What a monster's info node can hold.

/** A stat the "Add a stat" menu offers, and what it's added as. Folders ("sub") have no value. */
export interface MobStat {
    name: string;
    label: string;
    type: "int" | "float" | "string" | "sub";
    value?: string;
}

/** The stats known by name, in the order the menu lists them. A flag is added switched on. */
export const MOB_STATS: readonly MobStat[] = [
    { name: "level", label: "Level", type: "int", value: "1" },
    { name: "maxHP", label: "HP", type: "int", value: "1" },
    { name: "maxMP", label: "MP", type: "int", value: "0" },
    { name: "exp", label: "EXP", type: "int", value: "0" },
    { name: "PADamage", label: "Physical attack", type: "int", value: "0" },
    { name: "MADamage", label: "Magic attack", type: "int", value: "0" },
    { name: "PDDamage", label: "Physical defense", type: "int", value: "0" },
    { name: "MDDamage", label: "Magic defense", type: "int", value: "0" },
    { name: "PDRate", label: "Physical defense %", type: "int", value: "0" },
    { name: "MDRate", label: "Magic defense %", type: "int", value: "0" },
    { name: "acc", label: "Accuracy", type: "int", value: "0" },
    { name: "eva", label: "Avoid", type: "int", value: "0" },
    { name: "speed", label: "Speed", type: "int", value: "0" },
    { name: "flySpeed", label: "Flying speed", type: "int", value: "0" },
    { name: "chaseSpeed", label: "Chasing speed", type: "int", value: "0" },
    { name: "fs", label: "Friction", type: "float", value: "10" },
    { name: "pushed", label: "Knockback damage", type: "int", value: "1" },
    { name: "hpRecovery", label: "HP recovery", type: "int", value: "0" },
    { name: "mpRecovery", label: "MP recovery", type: "int", value: "0" },
    { name: "elemAttr", label: "Elements", type: "string", value: "F2" },
    { name: "fixedDamage", label: "Fixed damage", type: "int", value: "1" },
    { name: "coolDamage", label: "Cool damage", type: "int", value: "0" },
    { name: "coolDamageProb", label: "Cool damage chance", type: "int", value: "0" },
    { name: "boss", label: "Boss", type: "int", value: "1" },
    { name: "undead", label: "Undead", type: "int", value: "1" },
    { name: "bodyAttack", label: "Touch damage", type: "int", value: "1" },
    { name: "firstAttack", label: "Attacks first", type: "int", value: "1" },
    { name: "notAttack", label: "Never attacks", type: "int", value: "1" },
    { name: "onlyNormalAttack", label: "Only normal attacks hurt it", type: "int", value: "1" },
    { name: "damagedByMob", label: "Damaged by monsters", type: "int", value: "1" },
    { name: "invincible", label: "Invincible", type: "int", value: "1" },
    { name: "noregen", label: "No regeneration", type: "int", value: "1" },
    { name: "noDoom", label: "Immune to Doom", type: "int", value: "1" },
    { name: "noFlip", label: "Never turns around", type: "int", value: "1" },
    { name: "removeOnMiss", label: "Removed on a miss", type: "int", value: "1" },
    { name: "removeAfter", label: "Removed after (seconds)", type: "int", value: "60" },
    { name: "ignoreFieldOut", label: "Ignores leaving the map", type: "int", value: "1" },
    { name: "explosiveReward", label: "Drops burst out", type: "int", value: "1" },
    { name: "publicReward", label: "Drops are for everyone", type: "int", value: "1" },
    { name: "rareItemDropLevel", label: "Rare item drop level", type: "int", value: "1" },
    { name: "dropItemPeriod", label: "Drops items every", type: "int", value: "10" },
    { name: "getCP", label: "Carnival points", type: "int", value: "1" },
    { name: "point", label: "Points", type: "int", value: "1" },
    { name: "charismaEXP", label: "Charisma EXP", type: "int", value: "0" },
    { name: "partyBonusMob", label: "Party bonus", type: "int", value: "1" },
    { name: "escort", label: "Escort", type: "int", value: "1" },
    { name: "hpTagColor", label: "HP bar color", type: "int", value: "1" },
    { name: "hpTagBgcolor", label: "HP bar background", type: "int", value: "5" },
    { name: "HPgaugeHide", label: "Hides the HP bar", type: "int", value: "1" },
    { name: "hideHP", label: "Hides its HP", type: "int", value: "1" },
    { name: "hideName", label: "Hides its name", type: "int", value: "1" },
    { name: "AngerGauge", label: "Anger gauge", type: "int", value: "1" },
    { name: "ChargeCount", label: "Anger charges", type: "int", value: "1" },
    { name: "buff", label: "Buff on death", type: "string", value: "0" },
    { name: "category", label: "Category", type: "int", value: "1" },
    { name: "summonType", label: "Summon type", type: "int", value: "1" },
    { name: "skill", label: "Skills", type: "sub" },
    { name: "attack", label: "Attacks", type: "sub" },
    { name: "revive", label: "Turns into on death", type: "sub" },
    { name: "ban", label: "Banishes players", type: "sub" },
    { name: "selfDestruction", label: "Self-destruction", type: "sub" },
    { name: "damagedBySelectedMob", label: "Monsters that damage it", type: "sub" },
];

/** The known stats not among `names`; a file's names are matched whatever their case. */
export function missingStats(names: string[]) {
    const taken = new Set(names.map((name) => name.toLowerCase()));
    return MOB_STATS.filter((stat) => !taken.has(stat.name.toLowerCase()));
}
